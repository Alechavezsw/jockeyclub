-- Fiestas: zonas divididas en mesas, venta por cantidad y recompras.
--
-- 1. Cada zona puede dividirse en mesas iguales (tables_count × seats_per_table).
--    Con mesas, el cupo de la zona es esa cuenta. Las mesas se numeran dentro de
--    la zona: «Zona 1 · Mesa 3».
-- 2. La venta ya no anota a cada persona: el socio compra una cantidad de entradas
--    (vender_entradas_fiesta). Puede volver a comprar las veces que quiera.
-- 3. El servidor asigna la mesa bajo el bloqueo de la zona: la que eligió la caja,
--    o la mesa donde el socio ya tiene entradas si entra la compra entera, o la
--    primera donde entran todas juntas.
--    Si no entran juntas en ninguna, se reparten empezando por la más libre.
--    Queda en table_seats: [{ "table": 3, "seats": 4 }, ...].
-- 4. La venta vieja por lista de personas deja de estar disponible para la app.
-- 5. La portería ve la mesa al leer el QR.

alter table public.club_event_zones
  add column if not exists tables_count integer not null default 0,
  add column if not exists seats_per_table integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'club_event_zones_tables_check') then
    alter table public.club_event_zones
      add constraint club_event_zones_tables_check check (
        tables_count between 0 and 300
        and (tables_count = 0 or (seats_per_table between 1 and 50 and capacity = tables_count * seats_per_table))
      );
  end if;
end $$;

alter table public.event_registrations
  add column if not exists table_seats jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'event_registrations_table_seats_array') then
    alter table public.event_registrations
      add constraint event_registrations_table_seats_array check (jsonb_typeof(table_seats) = 'array');
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- Reparto de mesas. Uso interno: se llama con la zona ya bloqueada.
-- -----------------------------------------------------------------------------
create or replace function public.fiesta_repartir_mesas(p_zone uuid, p_member uuid, p_quantity integer, p_table integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  zone public.club_event_zones;
  free integer[];
  remaining integer := p_quantity;
  result jsonb := '[]'::jsonb;
  preferred integer[] := '{}';
  t integer;
  take integer;
  best integer;
begin
  select * into strict zone from public.club_event_zones where id = p_zone;
  if zone.tables_count = 0 then return '[]'::jsonb; end if;

  free := array_fill(zone.seats_per_table, array[zone.tables_count]);
  for t, take in
    select (s->>'table')::integer, sum((s->>'seats')::integer)::integer
    from public.event_registrations r, jsonb_array_elements(r.table_seats) s
    where r.zone_id = zone.id and r.status = 'active'
    group by 1
  loop
    if t between 1 and zone.tables_count then free[t] := free[t] - take; end if;
  end loop;

  if p_table is not null then
    if p_table not between 1 and zone.tables_count then
      raise exception 'La % no tiene mesa %.', zone.name, p_table using errcode = '22023';
    end if;
    if free[p_table] <= 0 then
      raise exception 'La mesa % de la % está completa.', p_table, zone.name using errcode = '22023';
    end if;
    preferred := array[p_table];
  elsif p_member is not null then
    -- Si vuelve a comprar, primero la mesa donde ya está.
    select coalesce(array_agg(distinct (s->>'table')::integer), '{}') into preferred
      from public.event_registrations r, jsonb_array_elements(r.table_seats) s
      where r.zone_id = zone.id and r.status = 'active' and r.member_id = p_member;
  end if;

  -- La mesa elegida se llena y el resto sigue en otra; la mesa del socio se usa
  -- sólo si entra la compra entera (así cada compra queda junta).
  foreach t in array preferred loop
    exit when remaining = 0;
    take := case when p_table is not null then least(greatest(free[t], 0), remaining)
                 when free[t] >= remaining then remaining else 0 end;
    if take > 0 then
      result := result || jsonb_build_array(jsonb_build_object('table', t, 'seats', take));
      free[t] := free[t] - take;
      remaining := remaining - take;
    end if;
  end loop;

  while remaining > 0 loop
    best := null;
    -- La primera mesa donde entran todas juntas…
    for t in 1..zone.tables_count loop
      if free[t] >= remaining then best := t; exit; end if;
    end loop;
    -- …y si no hay, la más libre.
    if best is null then
      for t in 1..zone.tables_count loop
        if free[t] > 0 and (best is null or free[t] > free[best]) then best := t; end if;
      end loop;
    end if;
    if best is null then
      raise exception 'La % está completa.', zone.name using errcode = '22023';
    end if;
    take := least(free[best], remaining);
    if exists (select 1 from jsonb_array_elements(result) e where (e->>'table')::integer = best) then
      result := (select jsonb_agg(case when (e->>'table')::integer = best
        then jsonb_build_object('table', best, 'seats', (e->>'seats')::integer + take) else e end)
        from jsonb_array_elements(result) e);
    else
      result := result || jsonb_build_array(jsonb_build_object('table', best, 'seats', take));
    end if;
    free[best] := free[best] - take;
    remaining := remaining - take;
  end loop;
  return result;
end $$;

revoke all on function public.fiesta_repartir_mesas(uuid, uuid, integer, integer) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Zonas con mesas. Mismas reglas que antes (no bajar el cupo de lo vendido, no
-- cambiar el precio vendido, no quitar zonas vendidas) y además: no sacar una mesa
-- con entradas ni achicarla por debajo de lo vendido. Si una zona con ventas se
-- divide en mesas por primera vez, esas ventas reciben su mesa.
-- -----------------------------------------------------------------------------
create or replace function public.guardar_zonas_fiesta(p_event uuid, p_zones jsonb)
returns setof public.club_event_zones
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  ev public.club_events;
  z jsonb;
  existing public.club_event_zones;
  saved public.club_event_zones;
  sold integer;
  codes smallint[] := '{}';
  v_code smallint;
  v_capacity integer;
  v_price numeric;
  v_tables integer;
  v_per_table integer;
  t integer;
  used integer;
  pending public.event_registrations;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) or coalesce(public.is_cashier_desk(), false) then
    raise exception 'Sin permiso para armar las zonas del evento.' using errcode = '42501';
  end if;
  select * into ev from public.club_events where id = p_event for update;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if jsonb_typeof(p_zones) is distinct from 'array' or jsonb_array_length(p_zones) not between 1 and 20 then
    raise exception 'Indicá entre 1 y 20 zonas.' using errcode = '22023';
  end if;

  for z in select value from jsonb_array_elements(p_zones) loop
    v_code := (z->>'code')::smallint;
    v_price := round((z->>'price')::numeric, 2);
    v_tables := coalesce(nullif(z->>'tablesCount', '')::integer, 0);
    v_per_table := nullif(z->>'seatsPerTable', '')::integer;
    if v_code is null or v_code = any(codes) then
      raise exception 'Cada zona necesita un número distinto.' using errcode = '22023';
    end if;
    if v_tables < 0 or v_tables > 300 then
      raise exception 'La zona % puede tener hasta 300 mesas.', v_code using errcode = '22023';
    end if;
    if v_tables > 0 then
      if v_per_table is null or v_per_table not between 1 and 50 then
        raise exception 'Indicá cuántas personas entran en cada mesa de la zona % (de 1 a 50).', v_code using errcode = '22023';
      end if;
      v_capacity := v_tables * v_per_table;
    else
      v_per_table := null;
      v_capacity := (z->>'capacity')::integer;
    end if;
    if v_capacity is null or v_capacity <= 0 then
      raise exception 'Indicá cuántos lugares tiene la zona %.', v_code using errcode = '22023';
    end if;
    if v_capacity > 5000 then
      raise exception 'La zona % no puede tener más de 5000 lugares.', v_code using errcode = '22023';
    end if;
    if v_price is null or v_price < 0 then
      raise exception 'Indicá el precio por lugar de la zona %.', v_code using errcode = '22023';
    end if;
    codes := array_append(codes, v_code);

    select * into existing from public.club_event_zones where event_id = ev.id and code = v_code for update;
    if found then
      select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
        where r.zone_id = existing.id and r.status = 'active';
      if v_capacity < sold then
        raise exception 'La zona % ya tiene % lugares vendidos: el cupo no puede ser menor.', v_code, sold using errcode = '22023';
      end if;
      if sold > 0 and v_price <> existing.price then
        raise exception 'La zona % ya tiene ventas: no se puede cambiar su precio.', v_code using errcode = '22023';
      end if;
      if v_tables = 0 and exists (
        select 1 from public.event_registrations r
        where r.zone_id = existing.id and r.status = 'active' and jsonb_array_length(r.table_seats) > 0
      ) then
        raise exception 'La zona % tiene entradas con mesa asignada: no se pueden quitar las mesas.', v_code using errcode = '22023';
      end if;
      for t, used in
        select (s->>'table')::integer, sum((s->>'seats')::integer)::integer
        from public.event_registrations r, jsonb_array_elements(r.table_seats) s
        where r.zone_id = existing.id and r.status = 'active'
        group by 1 order by 1
      loop
        if t > v_tables then
          raise exception 'La mesa % de la zona % tiene % entradas vendidas: no se puede sacar.', t, v_code, used using errcode = '22023';
        end if;
        if used > v_per_table then
          raise exception 'La mesa % de la zona % tiene % entradas vendidas: no puede tener menos lugares.', t, v_code, used using errcode = '22023';
        end if;
      end loop;
      update public.club_event_zones
        set name = btrim(z->>'name'), color = z->>'color', capacity = v_capacity, price = v_price,
            tables_count = v_tables, seats_per_table = v_per_table, updated_at = now()
        where id = existing.id returning * into saved;
    else
      insert into public.club_event_zones (event_id, code, name, color, capacity, price, tables_count, seats_per_table)
        values (ev.id, v_code, btrim(z->>'name'), z->>'color', v_capacity, v_price, v_tables, v_per_table)
        returning * into saved;
    end if;

    -- Ventas de la zona que todavía no tienen mesa: se les asigna, de la más vieja a la más nueva.
    if v_tables > 0 then
      for pending in
        select * from public.event_registrations r
        where r.zone_id = saved.id and r.status = 'active' and jsonb_array_length(r.table_seats) = 0
        order by r.registered_at, r.id
        for update
      loop
        update public.event_registrations
          set table_seats = public.fiesta_repartir_mesas(saved.id, pending.member_id, pending.guests_count, null)
          where id = pending.id;
      end loop;
    end if;
  end loop;

  if exists (
    select 1 from public.club_event_zones zz
    where zz.event_id = ev.id and not (zz.code = any(codes))
      and exists (select 1 from public.event_registrations r where r.zone_id = zz.id)
  ) then
    raise exception 'No se puede quitar una zona que ya tiene ventas.' using errcode = '22023';
  end if;
  delete from public.club_event_zones zz where zz.event_id = ev.id and not (zz.code = any(codes));

  update public.club_events
    set capacity = (select sum(capacity) from public.club_event_zones where event_id = ev.id), updated_at = now()
    where id = ev.id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_zonas_guardadas', 'club_events', ev.id, jsonb_build_object('zones', p_zones));

  return query select * from public.club_event_zones where event_id = ev.id order by code;
end $$;

-- -----------------------------------------------------------------------------
-- Venta de entradas: el socio compra una cantidad y el servidor le asigna mesa.
--   p_table: mesa elegida en la caja (número dentro de la zona) o null para que
--   la asigne el sistema. El socio puede comprar otra vez en el mismo evento.
-- -----------------------------------------------------------------------------
create or replace function public.vender_entradas_fiesta(
  p_request_id uuid,
  p_event uuid,
  p_zone uuid,
  p_titular uuid,
  p_quantity integer,
  p_table integer,
  p_tenders jsonb,
  p_total numeric
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  previous public.event_registrations;
  reg public.event_registrations;
  seats integer := p_quantity;
  sold integer;
  total numeric;
  method text;
  tender jsonb;
  tenders jsonb := '[]'::jsonb;
  t_method text;
  amount numeric;
  paid numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  line_no integer := 0;
  target_account uuid;
  account_code text;
  income_id uuid;
  period_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement_id uuid;
  description text;
  v_ticket text;
  v_tables jsonb := '[]'::jsonb;
  tables_text text;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para vender entradas.' using errcode = '42501';
  end if;
  if p_request_id is null or p_event is null or p_zone is null or p_titular is null then
    raise exception 'Faltan datos de la venta.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fiesta:' || p_request_id::text, 0));
  select * into previous from public.event_registrations where request_id = p_request_id;
  if found then
    if previous.registered_by is distinct from actor or previous.event_id <> p_event
       or previous.zone_id is distinct from p_zone or previous.member_id is distinct from p_titular
       or previous.guests_count is distinct from p_quantity then
      raise exception 'Esta operación ya se usó con otros datos.' using errcode = '23505';
    end if;
    return to_jsonb(previous) || jsonb_build_object('alreadyApplied', true);
  end if;

  if seats is null or seats not between 1 and 100 then
    raise exception 'Indicá entre 1 y 100 entradas.' using errcode = '22023';
  end if;

  select * into ev from public.club_events where id = p_event for share;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if ev.status <> 'published' then
    raise exception 'El evento no está abierto a la venta.' using errcode = '22023';
  end if;
  -- El bloqueo de la zona ordena las ventas simultáneas del último lugar y de cada mesa.
  select * into zone from public.club_event_zones where id = p_zone and event_id = ev.id for update;
  if not found then raise exception 'La zona no pertenece a este evento.' using errcode = '22023'; end if;

  select * into titular from public.members where id = p_titular;
  if not found or not public.member_is_operational(titular, day) then
    raise exception 'El socio que compra tiene que estar activo.' using errcode = '22023';
  end if;

  select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
    where r.zone_id = zone.id and r.status = 'active';
  if sold + seats > zone.capacity then
    raise exception '%', case
        when zone.capacity - sold <= 0 then format('La %s está completa.', zone.name)
        when zone.capacity - sold = 1 then format('En la %s queda 1 entrada.', zone.name)
        else format('En la %s quedan %s entradas.', zone.name, zone.capacity - sold) end
      using errcode = '22023';
  end if;

  if zone.tables_count > 0 then
    v_tables := public.fiesta_repartir_mesas(zone.id, titular.id, seats, p_table);
    select string_agg(format('Mesa %s', e->>'table') || case when jsonb_array_length(v_tables) > 1
        then format(' (%s)', e->>'seats') else '' end, ', ')
      into tables_text from jsonb_array_elements(v_tables) e;
  elsif p_table is not null then
    raise exception 'La % no está dividida en mesas.', zone.name using errcode = '22023';
  end if;

  total := seats * zone.price;
  if p_total is distinct from total then
    raise exception 'El importe cambió: son % entradas a % = %. Revisá antes de cobrar.', seats, zone.price, total
      using errcode = '40001';
  end if;

  description := left(format('Fiesta %s · %s%s · %s %s · %s', ev.title, zone.name,
    coalesce(' · ' || tables_text, ''), seats,
    case when seats = 1 then 'entrada' else 'entradas' end, titular.full_name), 240);

  if total > 0 then
    if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders) = 0 then
      raise exception 'Indicá los medios de pago.' using errcode = '22023';
    end if;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
    select coalesce(
      (select c.id from public.chart_of_accounts c where c.id = ev.income_account_id and c.is_active and c.is_postable),
      (select c.id from public.chart_of_accounts c where c.code = '4.1.03' and c.is_active and c.is_postable)
    ) into income_id;
    if income_id is null then raise exception 'Falta la cuenta contable de Eventos y Fiestas.'; end if;

    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, description, 'draft', 'eventos', p_request_id, actor) returning * into journal;
    for tender in select value from jsonb_array_elements(p_tenders) loop
      t_method := tender->>'method';
      if t_method is distinct from 'tarjeta' and tender ? 'cardFinancing' then
        raise exception 'La financiación sólo corresponde a un medio de tarjeta.' using errcode = '22023';
      end if;
      if jsonb_typeof(tender->'amount') is distinct from 'number' then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      amount := (tender->>'amount')::numeric;
      if amount <= 0 or amount <> round(amount, 2) then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      paid := paid + amount;
      extra := 0;
      if t_method = 'efectivo' then
        account_code := '1.1.01';
        cash_total := cash_total + amount;
      elsif t_method = 'tarjeta' then
        account_code := '1.1.09';
        if nullif(tender->>'planId', '') is not null then
          pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId', tender->>'planId', 'dayISO', day,
            'financingBase', amount, 'clientCardFinancing', tender->'cardFinancing',
            'receiptVoucher', tender#>'{cardFinancing,receiptVoucher}',
            'percent', tender#>'{cardFinancing,percent}', 'fixedAmount', tender#>'{cardFinancing,fixedAmount}'));
          if (pos->>'financingAmount')::numeric > 0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
            raise exception 'Confirmá el importe del cupón con financiación.' using errcode = '22023';
          end if;
          if pos->>'mode' = 'club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
          tender := tender || jsonb_build_object('cardFinancing', pos, 'paymentPlanLabel', pos->>'planLabel');
        elsif jsonb_typeof(tender->'cardFinancing') = 'object' then
          raise exception 'Falta el plan del cupón.' using errcode = '22023';
        end if;
      elsif t_method in ('debito', 'transferencia') and tender->>'bankId' in ('macro', 'mercadopago') then
        account_code := case when tender->>'bankId' = 'macro' then '1.1.03' else '1.1.08' end;
      else
        raise exception 'Revisá el medio de pago y la cuenta de destino.' using errcode = '22023';
      end if;
      financing := financing + extra;
      select id into strict target_account from public.chart_of_accounts where code = account_code and is_active and is_postable;
      line_no := line_no + 1;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no, amount + extra, 0, t_method);
      tender := jsonb_strip_nulls(jsonb_build_object('method', t_method, 'amount', amount,
        'bankId', case when t_method in ('debito', 'transferencia') then tender->>'bankId' end,
        'planId', case when t_method = 'tarjeta' then nullif(tender->>'planId', '') end,
        'cardFinancing', case when t_method = 'tarjeta' and nullif(tender->>'planId', '') is not null then tender->'cardFinancing' end,
        'paymentPlanLabel', case when t_method = 'tarjeta' then tender->>'paymentPlanLabel' end));
      tenders := tenders || jsonb_build_array(tender);
    end loop;
    if paid <> total then
      raise exception 'Los medios de pago no suman el total de la venta.' using errcode = '22023';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (journal.id, income_id, line_no + 1, 0, total, left(zone.name || coalesce(' · ' || tables_text, '') || ' · ' || seats || ' entradas', 240));
    if financing > 0 then
      select id into strict target_account from public.chart_of_accounts where code = '4.1.05' and is_active and is_postable;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no + 2, 0, financing, 'Financiación POS');
    end if;
    if cash_total > 0 then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja del día antes de cobrar en efectivo.'; end if;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'income', cash_total, description, income_id, titular.id, actor, journal.id) returning id into movement_id;
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor
      where id = journal.id returning * into journal;
    method := case when jsonb_array_length(tenders) > 1 then 'mixto' else tenders#>>'{0,method}' end;
  else
    method := 'sin_cargo';
  end if;

  v_ticket := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, payment_splits, journal_entry_id, status, request_id, registered_by, notes,
      ticket_code, table_seats)
    values (ev.id, titular.id, zone.id, '[]'::jsonb, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, tenders, journal.id, 'active', p_request_id, actor,
      description, v_ticket, v_tables)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_entradas_vendidas', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'tables', v_tables, 'total', total,
        'method', method, 'tenders', tenders, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $$;

-- -----------------------------------------------------------------------------
-- Portería: además de la zona, la mesa.
-- -----------------------------------------------------------------------------
create or replace function public.validar_entrada_fiesta(p_payload text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  parts text[];
  reg public.event_registrations;
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  first_day date;
  last_day date;
  info jsonb;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para validar entradas.' using errcode = '42501';
  end if;
  parts := regexp_match(btrim(coalesce(p_payload, '')), '^JCF1\.([0-9a-f-]{36})\.([0-9a-f]{64})$');
  if parts is null then
    return jsonb_build_object('valid', false, 'reason', 'formato');
  end if;

  select * into reg from public.event_registrations where id = parts[1]::uuid for update;
  if not found or reg.ticket_code is null or reg.ticket_code <> parts[2] then
    return jsonb_build_object('valid', false, 'reason', 'no_reconocida');
  end if;

  select * into ev from public.club_events where id = reg.event_id;
  select * into zone from public.club_event_zones where id = reg.zone_id;
  select * into titular from public.members where id = reg.member_id;
  info := jsonb_build_object(
    'registrationId', reg.id, 'eventTitle', ev.title, 'eventStartsAt', ev.starts_at,
    'zoneName', zone.name, 'zoneColor', zone.color, 'seats', reg.guests_count,
    'tables', reg.table_seats,
    'titularName', titular.full_name, 'titularNumber', titular.member_number,
    'attendees', reg.attendees, 'checkedInAt', reg.checked_in_at);

  if reg.status <> 'active' then
    return info || jsonb_build_object('valid', false, 'reason', 'anulada');
  end if;
  first_day := (ev.starts_at at time zone 'America/Argentina/Buenos_Aires')::date;
  last_day := (coalesce(ev.ends_at, ev.starts_at + interval '12 hours') at time zone 'America/Argentina/Buenos_Aires')::date;
  if day < first_day or day > last_day then
    return info || jsonb_build_object('valid', false, 'reason', 'otro_dia');
  end if;
  if reg.checked_in_at is not null then
    return info || jsonb_build_object('valid', false, 'reason', 'usada');
  end if;

  update public.event_registrations set checked_in_at = now(), checked_in_by = actor
    where id = reg.id returning * into reg;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_ingreso', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', reg.guests_count, 'tables', reg.table_seats));
  return info || jsonb_build_object('valid', true, 'checkedInAt', reg.checked_in_at);
end $$;

-- La venta por lista de personas queda sólo para el historial: la app vende por cantidad.
revoke execute on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, jsonb, numeric) from authenticated;

revoke all on function public.vender_entradas_fiesta(uuid, uuid, uuid, uuid, integer, integer, jsonb, numeric) from public, anon;
grant execute on function public.vender_entradas_fiesta(uuid, uuid, uuid, uuid, integer, integer, jsonb, numeric) to authenticated;
revoke all on function public.guardar_zonas_fiesta(uuid, jsonb) from public, anon;
grant execute on function public.guardar_zonas_fiesta(uuid, jsonb) to authenticated;
revoke all on function public.validar_entrada_fiesta(text) from public, anon;
grant execute on function public.validar_entrada_fiesta(text) to authenticated;

notify pgrst, 'reload schema';
