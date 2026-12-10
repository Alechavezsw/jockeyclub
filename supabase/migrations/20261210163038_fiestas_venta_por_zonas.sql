-- Fiestas: venta de lugares por zona (mapa de mesas alrededor de la pileta).
--
-- Cada evento puede tener zonas con nombre, color, cupo (lugares) y precio por lugar.
-- Una venta anota el socio titular que paga y la lista de personas que lleva
-- (socios del padrón o invitados con nombre). Cada persona ocupa un lugar.
-- El cupo se controla en el servidor bajo bloqueo de la zona, así dos cajas no
-- pueden vender el mismo último lugar. El cobro genera su asiento (y el
-- movimiento de caja si es en efectivo) en la misma transacción.
--
-- Las inscripciones viejas (sin zona) siguen funcionando igual.

create table if not exists public.club_event_zones (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.club_events (id) on delete cascade,
  code smallint not null check (code between 1 and 20),
  name text not null check (length(btrim(name)) between 1 and 40),
  color text not null check (color ~ '^#[0-9a-fA-F]{6}$'),
  capacity integer not null check (capacity > 0 and capacity <= 5000),
  price numeric(14, 2) not null default 0 check (price >= 0 and price = round(price, 2)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, code)
);
create index if not exists club_event_zones_event_idx on public.club_event_zones (event_id);

alter table public.club_event_zones enable row level security;
drop policy if exists "event_zones_select" on public.club_event_zones;
create policy "event_zones_select" on public.club_event_zones for select
  using (
    (select public.has_staff_access())
    or exists (select 1 from public.club_events e where e.id = event_id and e.status = 'published')
  );
-- Sin políticas de escritura: las zonas se guardan con guardar_zonas_fiesta.
revoke insert, update, delete on public.club_event_zones from anon, authenticated;

alter table public.event_registrations
  add column if not exists zone_id uuid references public.club_event_zones (id) on delete restrict,
  add column if not exists attendees jsonb not null default '[]'::jsonb,
  add column if not exists payment_method text,
  add column if not exists status text not null default 'active',
  add column if not exists revoked_at timestamptz,
  add column if not exists revoked_by uuid references public.profiles (id),
  add column if not exists revoke_reason text,
  add column if not exists request_id uuid,
  add column if not exists registered_by uuid references public.profiles (id),
  add column if not exists reversal_entry_id uuid references public.journal_entries (id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'event_registrations_status_check') then
    alter table public.event_registrations
      add constraint event_registrations_status_check check (status in ('active', 'revoked'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'event_registrations_attendees_array') then
    alter table public.event_registrations
      add constraint event_registrations_attendees_array check (jsonb_typeof(attendees) = 'array');
  end if;
end $$;

create unique index if not exists event_registrations_request_uidx
  on public.event_registrations (request_id) where request_id is not null;
create index if not exists event_registrations_zone_active_idx
  on public.event_registrations (zone_id) where status = 'active';

-- Un socio puede seguir anotándose solo a eventos sin zona: las ventas por zona
-- pasan siempre por la función, que controla el cupo.
alter policy "event_reg_insert_member" on public.event_registrations
  with check (
    zone_id is null
    and (
      (select public.has_staff_access())
      or exists (select 1 from public.members m where m.id = member_id and m.profile_id = (select auth.uid()))
    )
  );

-- -----------------------------------------------------------------------------
-- Zonas de un evento: alta y edición. No deja bajar el cupo por debajo de lo
-- vendido, cambiar el precio de una zona con ventas ni borrar una zona vendida.
-- -----------------------------------------------------------------------------
create or replace function public.guardar_zonas_fiesta(p_event uuid, p_zones jsonb)
returns setof public.club_event_zones
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  ev public.club_events;
  z jsonb;
  existing public.club_event_zones;
  sold integer;
  codes smallint[] := '{}';
  v_code smallint;
  v_capacity integer;
  v_price numeric;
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
    v_capacity := (z->>'capacity')::integer;
    v_price := round((z->>'price')::numeric, 2);
    if v_code is null or v_code = any(codes) then
      raise exception 'Cada zona necesita un número distinto.' using errcode = '22023';
    end if;
    if v_capacity is null or v_capacity <= 0 then
      raise exception 'Indicá cuántos lugares tiene la zona %.', v_code using errcode = '22023';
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
      update public.club_event_zones
        set name = btrim(z->>'name'), color = z->>'color', capacity = v_capacity, price = v_price, updated_at = now()
        where id = existing.id;
    else
      insert into public.club_event_zones (event_id, code, name, color, capacity, price)
        values (ev.id, v_code, btrim(z->>'name'), z->>'color', v_capacity, v_price);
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

  -- El cupo total del evento es la suma de sus zonas.
  update public.club_events
    set capacity = (select sum(capacity) from public.club_event_zones where event_id = ev.id), updated_at = now()
    where id = ev.id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_zonas_guardadas', 'club_events', ev.id, jsonb_build_object('zones', p_zones));

  return query select * from public.club_event_zones where event_id = ev.id order by code;
end $$;

-- -----------------------------------------------------------------------------
-- Venta de lugares en una zona.
--   p_attendees: [{ "kind": "socio", "memberId": uuid } | { "kind": "invitado", "name": text }]
--   p_payment_method: efectivo | mercadopago | transferencia | tarjeta (sin cargo si el precio es 0)
--   p_total: lo que vio el cajero; si no coincide con lugares x precio, se rechaza.
-- -----------------------------------------------------------------------------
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
      guest := regexp_replace(btrim(coalesce(a->>'name', '')), '\s+', ' ', 'g');
      if length(guest) not between 3 and 80 then
        raise exception 'Escribí nombre y apellido de cada invitado.' using errcode = '22023';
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

  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, journal_entry_id, status, request_id, registered_by, notes)
    values (ev.id, titular.id, zone.id, clean, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, journal.id, 'active', p_request_id, actor,
      description)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_vendidos', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'total', total, 'method', method,
        'attendees', clean, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $$;

-- -----------------------------------------------------------------------------
-- Anular una venta: libera los lugares, hace el contraasiento y, si fue en
-- efectivo, registra la devolución en la caja abierta.
-- -----------------------------------------------------------------------------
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
    if reg.payment_method = 'efectivo' then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja para devolver el efectivo.'; end if;
      select l.account_id into income_id from public.journal_lines l
        where l.journal_entry_id = original.id and l.credit > 0 order by l.line_order limit 1;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'expense', reg.amount_paid, left('Devolución · ' || original.concept, 240), income_id,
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

revoke all on function public.guardar_zonas_fiesta(uuid, jsonb) from public, anon;
revoke all on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, text, numeric) from public, anon;
revoke all on function public.anular_lugares_fiesta(uuid, text) from public, anon;
grant execute on function public.guardar_zonas_fiesta(uuid, jsonb) to authenticated;
grant execute on function public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, text, numeric) to authenticated;
grant execute on function public.anular_lugares_fiesta(uuid, text) to authenticated;
grant select on public.club_event_zones to authenticated;

notify pgrst, 'reload schema';
