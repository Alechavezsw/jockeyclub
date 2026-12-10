-- Fiestas: entradas sin nombre y comprobante con QR.
--
-- 1. Un socio puede comprar varias entradas sin dar el nombre de cada invitado.
--    Un invitado sin nombre se guarda como { "kind": "invitado", "name": null } y
--    ocupa un lugar igual que los demás. Si se escribe el nombre, se sigue pidiendo
--    nombre y apellido. El cobro sigue el mismo circuito: cupo, asiento y caja.
-- 2. Cada venta tiene un código secreto único (ticket_code). El comprobante lleva
--    un QR "JCF1.<venta>.<código>"; en portería, validar_entrada_fiesta lo controla
--    contra la base y marca el ingreso. Un QR inventado, anulado, de otro día o ya
--    usado no pasa.

alter table public.event_registrations
  add column if not exists ticket_code text,
  add column if not exists checked_in_at timestamptz,
  add column if not exists checked_in_by uuid references public.profiles (id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'event_registrations_ticket_code_format') then
    alter table public.event_registrations
      add constraint event_registrations_ticket_code_format check (ticket_code is null or ticket_code ~ '^[0-9a-f]{64}$');
  end if;
end $$;
create unique index if not exists event_registrations_ticket_code_uidx
  on public.event_registrations (ticket_code) where ticket_code is not null;

-- Ventas hechas antes de este cambio: también reciben su código.
update public.event_registrations
  set ticket_code = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')
  where zone_id is not null and ticket_code is null;

create or replace function public.vender_lugares_fiesta(
  p_request_id uuid,
  p_event uuid,
  p_zone uuid,
  p_titular uuid,
  p_attendees jsonb,
  p_payment_method text,
  p_total numeric
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  person public.members;
  previous public.event_registrations;
  reg public.event_registrations;
  a jsonb;
  clean jsonb := '[]'::jsonb;
  seen uuid[] := '{}';
  seats integer;
  sold integer;
  total numeric;
  guest text;
  method text := lower(coalesce(p_payment_method, ''));
  account_code text;
  debit_account uuid;
  income_id uuid;
  period_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement_id uuid;
  description text;
  v_ticket text;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para vender lugares.' using errcode = '42501';
  end if;
  if p_request_id is null or p_event is null or p_zone is null or p_titular is null then
    raise exception 'Faltan datos de la venta.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fiesta:' || p_request_id::text, 0));
  select * into previous from public.event_registrations where request_id = p_request_id;
  if found then
    if previous.registered_by is distinct from actor or previous.event_id <> p_event
       or previous.zone_id is distinct from p_zone or previous.member_id is distinct from p_titular then
      raise exception 'Esta operación ya se usó con otros datos.' using errcode = '23505';
    end if;
    return to_jsonb(previous) || jsonb_build_object('alreadyApplied', true);
  end if;

  select * into ev from public.club_events where id = p_event for share;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if ev.status <> 'published' then
    raise exception 'El evento no está abierto a la venta.' using errcode = '22023';
  end if;
  -- El bloqueo de la zona ordena las ventas simultáneas del último lugar.
  select * into zone from public.club_event_zones where id = p_zone and event_id = ev.id for update;
  if not found then raise exception 'La zona no pertenece a este evento.' using errcode = '22023'; end if;

  select * into titular from public.members where id = p_titular;
  if not found or not public.member_is_operational(titular, day) then
    raise exception 'El socio que compra tiene que estar activo.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_attendees) is distinct from 'array' or jsonb_array_length(p_attendees) not between 1 and 40 then
    raise exception 'Anotá entre 1 y 40 personas.' using errcode = '22023';
  end if;
  for a in select value from jsonb_array_elements(p_attendees) loop
    if a->>'kind' = 'socio' then
      select * into person from public.members where id = (a->>'memberId')::uuid;
      if not found then raise exception 'Uno de los socios anotados no existe en el padrón.' using errcode = '22023'; end if;
      if person.id = any(seen) then
        raise exception '% está anotado dos veces.', person.full_name using errcode = '22023';
      end if;
      if exists (
        select 1 from public.event_registrations r
        where r.event_id = ev.id and r.status = 'active'
          and r.attendees @> jsonb_build_array(jsonb_build_object('memberId', person.id::text))
      ) then
        raise exception '% ya tiene lugar en este evento.', person.full_name using errcode = '22023';
      end if;
      seen := array_append(seen, person.id);
      clean := clean || jsonb_build_array(jsonb_build_object(
        'kind', 'socio', 'memberId', person.id::text, 'memberNumber', person.member_number, 'name', person.full_name));
    elsif a->>'kind' = 'invitado' then
      -- El nombre del invitado es opcional: sin nombre, igual ocupa un lugar.
      guest := nullif(regexp_replace(btrim(coalesce(a->>'name', '')), '\s+', ' ', 'g'), '');
      if guest is not null and length(guest) not between 3 and 80 then
        raise exception 'Escribí nombre y apellido del invitado, o dejalo sin nombre.' using errcode = '22023';
      end if;
      clean := clean || jsonb_build_array(jsonb_build_object('kind', 'invitado', 'name', guest));
    else
      raise exception 'Cada persona tiene que ser socio o invitado.' using errcode = '22023';
    end if;
  end loop;

  seats := jsonb_array_length(clean);
  select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
    where r.zone_id = zone.id and r.status = 'active';
  if sold + seats > zone.capacity then
    raise exception '%', case
        when zone.capacity - sold <= 0 then format('La %s está completa.', zone.name)
        when zone.capacity - sold = 1 then format('En la %s queda 1 lugar.', zone.name)
        else format('En la %s quedan %s lugares.', zone.name, zone.capacity - sold) end
      using errcode = '22023';
  end if;

  total := seats * zone.price;
  if p_total is distinct from total then
    raise exception 'El importe cambió: son % lugares a % = %. Revisá antes de cobrar.', seats, zone.price, total
      using errcode = '40001';
  end if;

  description := left(format('Fiesta %s · %s · %s %s · %s', ev.title, zone.name, seats,
    case when seats = 1 then 'lugar' else 'lugares' end, titular.full_name), 240);

  if total > 0 then
    account_code := case method
      when 'efectivo' then '1.1.01'
      when 'mercadopago' then '1.1.08'
      when 'transferencia' then '1.1.03'
      when 'tarjeta' then '1.1.09'
    end;
    if account_code is null then raise exception 'Elegí el medio de pago.' using errcode = '22023'; end if;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
    select id into strict debit_account from public.chart_of_accounts where code = account_code and is_active and is_postable;
    select coalesce(
      (select c.id from public.chart_of_accounts c where c.id = ev.income_account_id and c.is_active and c.is_postable),
      (select c.id from public.chart_of_accounts c where c.code = '4.1.03' and c.is_active and c.is_postable)
    ) into income_id;
    if income_id is null then raise exception 'Falta la cuenta contable de Eventos y Fiestas.'; end if;

    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, description, 'draft', 'eventos', p_request_id, actor) returning * into journal;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (journal.id, debit_account, 1, total, 0, method),
             (journal.id, income_id, 2, 0, total, zone.name || ' · ' || seats || ' lugares');
    if method = 'efectivo' then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja del día antes de cobrar en efectivo.'; end if;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'income', total, description, income_id, titular.id, actor, journal.id) returning id into movement_id;
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor
      where id = journal.id returning * into journal;
  else
    method := 'sin_cargo';
  end if;

  -- Código secreto del comprobante: 64 caracteres al azar, uno por venta.
  v_ticket := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, journal_entry_id, status, request_id, registered_by, notes, ticket_code)
    values (ev.id, titular.id, zone.id, clean, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, journal.id, 'active', p_request_id, actor,
      description, v_ticket)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_vendidos', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'total', total, 'method', method,
        'attendees', clean, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $$;

-- -----------------------------------------------------------------------------
-- Portería: valida el QR del comprobante y registra el ingreso del grupo.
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
  -- Mismo resultado si la venta no existe o el código no coincide: no se da pista.
  if not found or reg.ticket_code is null or reg.ticket_code <> parts[2] then
    return jsonb_build_object('valid', false, 'reason', 'no_reconocida');
  end if;

  select * into ev from public.club_events where id = reg.event_id;
  select * into zone from public.club_event_zones where id = reg.zone_id;
  select * into titular from public.members where id = reg.member_id;
  info := jsonb_build_object(
    'registrationId', reg.id, 'eventTitle', ev.title, 'eventStartsAt', ev.starts_at,
    'zoneName', zone.name, 'zoneColor', zone.color, 'seats', reg.guests_count,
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
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', reg.guests_count));
  return info || jsonb_build_object('valid', true, 'checkedInAt', reg.checked_in_at);
end $$;

revoke all on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, text, numeric) from public, anon;
revoke all on function public.validar_entrada_fiesta(text) from public, anon;
grant execute on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, text, numeric) to authenticated;
grant execute on function public.validar_entrada_fiesta(text) to authenticated;

notify pgrst, 'reload schema';
