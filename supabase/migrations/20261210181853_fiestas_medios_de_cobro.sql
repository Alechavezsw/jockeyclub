-- Fiestas: mismos medios de cobro que la pileta y la cuota en mostrador.
--
-- La venta recibe la lista de medios (p_tenders), igual que record_pool_guest_sale:
--   efectivo → Caja General (1.1.01) y movimiento de la caja abierta
--   transferencia / débito → banco elegido: Macro (1.1.03) o Mercado Pago (1.1.08)
--   Pago POS (tarjeta) → Tarjetas a cobrar (1.1.09), con su plan; si el club se queda
--     con la financiación, va a Financiación POS (4.1.05)
--   mixto → varios medios que tienen que sumar el total
-- Los medios quedan en payment_splits; al anular se devuelve en caja sólo la parte
-- en efectivo. Reemplaza a la versión que recibía un único medio (p_payment_method).

alter table public.event_registrations
  add column if not exists payment_splits jsonb not null default '[]'::jsonb;

update public.event_registrations
  set payment_splits = jsonb_build_array(jsonb_build_object('method', payment_method, 'amount', amount_paid))
  where zone_id is not null and amount_paid > 0 and payment_splits = '[]'::jsonb
    and payment_method in ('efectivo', 'transferencia', 'tarjeta', 'mercadopago');

drop function if exists public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, text, numeric);

create or replace function public.vender_lugares_fiesta(
  p_request_id uuid,
  p_event uuid,
  p_zone uuid,
  p_titular uuid,
  p_attendees jsonb,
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

  -- Medios de cobro: los mismos que la pileta y la cuota en mostrador (efectivo,
  -- transferencia o débito al banco elegido, Pago POS con su plan y mixto).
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
      values (journal.id, income_id, line_no + 1, 0, total, zone.name || ' · ' || seats || ' lugares');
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

  -- Código secreto del comprobante: 64 caracteres al azar, uno por venta.
  v_ticket := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, payment_splits, journal_entry_id, status, request_id, registered_by, notes, ticket_code)
    values (ev.id, titular.id, zone.id, clean, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, tenders, journal.id, 'active', p_request_id, actor,
      description, v_ticket)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_vendidos', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'total', total, 'method', method, 'tenders', tenders,
        'attendees', clean, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $$;

create or replace function public.anular_lugares_fiesta(p_registration uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  reg public.event_registrations;
  original public.journal_entries;
  reversal public.journal_entries;
  why text := btrim(coalesce(p_reason, ''));
  period_id uuid;
  session_id uuid;
  income_id uuid;
  cash_back numeric;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) or coalesce(public.is_cashier_desk(), false) then
    raise exception 'Sin permiso para anular ventas de la fiesta.' using errcode = '42501';
  end if;
  if length(why) not between 5 and 500 then
    raise exception 'Indicá el motivo de la anulación.' using errcode = '22023';
  end if;
  select * into reg from public.event_registrations where id = p_registration for update;
  if not found or reg.zone_id is null then raise exception 'No se encontró la venta.'; end if;
  if reg.status = 'revoked' then return to_jsonb(reg) || jsonb_build_object('alreadyApplied', true); end if;

  if reg.journal_entry_id is not null and reg.amount_paid > 0 then
    select * into strict original from public.journal_entries where id = reg.journal_entry_id;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para registrar la anulación.'; end if;
    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, left('Anulación · ' || original.concept, 240), 'draft', 'eventos', reg.id, actor)
      returning * into reversal;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      select reversal.id, l.account_id, l.line_order, l.credit, l.debit, 'Anulación: ' || why
      from public.journal_lines l where l.journal_entry_id = original.id;
    -- Se devuelve en caja sólo lo que entró en efectivo (en un mixto, esa parte).
    cash_back := case
      when jsonb_typeof(reg.payment_splits) = 'array' and jsonb_array_length(reg.payment_splits) > 0 then
        (select coalesce(sum((t->>'amount')::numeric), 0) from jsonb_array_elements(reg.payment_splits) t
          where t->>'method' = 'efectivo')
      when reg.payment_method = 'efectivo' then reg.amount_paid
      else 0 end;
    if cash_back > 0 then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja para devolver el efectivo.'; end if;
      select l.account_id into income_id from public.journal_lines l
        where l.journal_entry_id = original.id and l.credit > 0 order by l.line_order limit 1;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'expense', cash_back, left('Devolución · ' || original.concept, 240), income_id,
          reg.member_id, actor, reversal.id);
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor where id = reversal.id;
  end if;

  update public.event_registrations
    set status = 'revoked', revoked_at = now(), revoked_by = actor, revoke_reason = why,
        payment_status = case when amount_paid > 0 then 'refunded' else payment_status end,
        reversal_entry_id = reversal.id
    where id = reg.id returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_anulados', 'event_registrations', reg.id,
      jsonb_build_object('reason', why, 'reversal', reversal.id, 'seats', reg.guests_count, 'amount', reg.amount_paid));
  return to_jsonb(reg);
end $$;

revoke all on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, jsonb, numeric) from public, anon;
grant execute on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, jsonb, numeric) to authenticated;
revoke all on function public.anular_lugares_fiesta(uuid, text) from public, anon;
grant execute on function public.anular_lugares_fiesta(uuid, text) to authenticated;

notify pgrst, 'reload schema';
