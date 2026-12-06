create function app_private.mp_reservation_has_held(r public.reservations) returns boolean
language sql stable security invoker set search_path=pg_catalog,public as $$
  select exists(select 1 from public.mp_intents i where (i.member_id=r.member_id or (r.member_id is null and i.member_number=r.member_number)) and i.kind in ('booking','reservation')
    and i.status='approved' and i.applied_at is null and i.meta->>'reconciliationState'='pending' and (
      i.meta#>>'{booking,reservationId}'=r.id::text or (i.meta#>>'{booking,reservationId}' is null
        and i.concept ~* '^resto[[:space:]]+(de[[:space:]]+)?reserva' and i.meta#>>'{booking,facilityId}'=r.facility_id
        and i.meta#>>'{booking,date}'=r.reservation_date::text and i.meta#>>'{booking,time}'=r.time_slot)))
$$;
revoke all on function app_private.mp_reservation_has_held(public.reservations) from public,anon,authenticated;

-- El saldo pertenece a una reserva existente. La misma cotización se vuelve a leer
-- bajo bloqueo al acreditar, antes de asentar el movimiento en Reservas e Instalaciones.
create function public.mp_reservation_balance_quote(p_member uuid, p_reservation uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  r public.reservations; socio public.members; total numeric; cobrado numeric; medio text;
begin
  select * into socio from public.members where id=p_member;
  select * into r from public.reservations where id=p_reservation for update;
  if r.id is null or socio.id is null or not public.member_is_operational(socio)
     or (r.member_id is distinct from p_member and (r.member_id is not null or nullif(r.member_number,'') is null))
     or (r.member_number is not null and r.member_number is distinct from socio.member_number) then
    raise exception 'La reserva no corresponde al socio.' using errcode='JC001';
  end if;
  if r.status is distinct from 'confirmed' or r.meta->>'paidInFull' in ('true','t','1')
     or r.meta->>'rentalWaived' in ('true','t','1') or r.notes ~* 'Pago:[[:space:]]*total alquiler' then
    raise exception 'La reserva ya no tiene un saldo confirmado para cobrar.' using errcode='JC001';
  end if;
  if app_private.mp_reservation_has_held(r) then
    raise exception 'Ya hay un pago recibido por esta reserva en conciliación.' using errcode='JC001';
  end if;
  total:=round(nullif(r.meta->>'estimatedPrice','')::numeric,2);
  cobrado:=round(coalesce(nullif(r.meta->>'chargedPrice','')::numeric,0),2);
  medio:=lower(btrim(coalesce(r.meta->>'paymentMethod','')));
  if cobrado=0 and medio not in ('','cuenta','cuenta_corriente') then
    if nullif(r.meta->>'depositAmount','') is null then
      raise exception 'Verificá la seña anterior antes de cobrar el saldo.' using errcode='JC001';
    end if;
    cobrado:=round((r.meta->>'depositAmount')::numeric,2);
  end if;
  if total is null or cobrado<0 or total<=cobrado then
    raise exception 'La reserva no tiene saldo pendiente verificable.' using errcode='JC001';
  end if;
  return jsonb_build_object('reservationId',r.id,'settleBalance',true,'facilityId',r.facility_id,
    'date',r.reservation_date,'time',r.time_slot,'estimatedPrice',total,'chargedPrice',cobrado,'amount',total-cobrado);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Revisá los importes registrados en la reserva.' using errcode='JC001';
end $$;
revoke all on function public.mp_reservation_balance_quote(uuid,uuid) from public,anon,authenticated;
grant execute on function public.mp_reservation_balance_quote(uuid,uuid) to service_role;

-- Catálogo que usa el portal. Los salones históricos aún tienen los horarios
-- de LILA anteriores en facilities.slots. La configuración editable está en app_settings.
create function app_private.reservation_facility(p_id text) returns jsonb
language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare
  space public.facilities;
  cfg jsonb;
  official boolean := p_id in ('salon_anhelo','salon_bustos','salon_maurin','salon_refugio','espacio_verde');
  turns jsonb;
  base jsonb;
begin
  select * into space from public.facilities where id=p_id and is_active;
  if not found or p_id='salon_eventos' then return null; end if;
  select item into cfg from public.app_settings s,
    lateral jsonb_array_elements(case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end)
      with ordinality as catalog(item, seq)
    where s.key='facility_catalog' and item->>'id'=p_id order by seq desc limit 1;
  if not official and (cfg is null or coalesce(cfg->>'spaceType',cfg->>'category','') not in ('salon','parrilla','social')) then
    return null;
  end if;
  turns := case when p_id='espacio_verde' then '[{"time":"00:00","endTime":"23:59","openDay":true}]'
    when official then '[{"time":"11:00","endTime":"19:00"},{"time":"20:00","endTime":"03:30"}]' else '[]' end;
  base := jsonb_build_object('name',space.name,'turns',turns,'slots',space.slots,'defaultPrice',space.meta->'defaultPrice',
    'rules',jsonb_build_object('createStatus',case when p_id='salon_anhelo' then 'pending' else 'approved' end,
    'slotDurationHours',case when p_id='espacio_verde' then 12 when official then 8 else 1.5 end));
  if official and (cfg->'lilaRulesVersion') is distinct from '2'::jsonb then
    base := base || jsonb_strip_nulls(jsonb_build_object('name',nullif(cfg->>'name','')));
    if jsonb_array_length(coalesce(cfg->'turns','[]'))>0 then base:=jsonb_set(base,'{turns}',cfg->'turns'); end if;
  else
    base := base || coalesce(cfg,'{}');
  end if;
  if p_id='salon_anhelo' or base->>'name' ilike '%anhelo%' then
    base := base || '{"defaultPrice":200000,"pagoTotal":true}';
  end if;
  return base;
end $$;

create function app_private.reservation_turn(f jsonb, t text) returns jsonb
language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare turn jsonb; hours numeric;
begin
  if f is null or t is null or t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
  if jsonb_array_length(coalesce(f->'turns','[]'))>0 then
    select item into turn from jsonb_array_elements(f->'turns') item where item->>'time'=t;
    if turn is null then return null; end if;
  elsif coalesce(f->'slots','[]') ? t then turn:=jsonb_build_object('time',t);
  else return null;
  end if;
  if nullif(turn->>'endTime','') is null then
    hours:=coalesce(nullif(f#>>'{rules,slotDurationHours}','')::numeric,1.5);
    if hours<=0 or hours>24 then return null; end if;
    turn:=turn||jsonb_build_object('endTime',to_char(t::time + hours * interval '1 hour','HH24:MI'));
  end if;
  return turn;
end $$;

-- Intervalos [inicio, fin). Un turno nocturno ocupa también la madrugada siguiente.
create function app_private.reservation_period(d date, t text, e text, f jsonb) returns tsrange
language plpgsql immutable security invoker set search_path=pg_catalog,app_private as $$
declare turn jsonb:=app_private.reservation_turn(f,t); until_time time;
begin
  if t is null or t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or turn->>'openDay'='true' then
    return tsrange(d::timestamp,(d+1)::timestamp,'[)');
  end if;
  e:=coalesce(nullif(e,''),turn->>'endTime');
  if e is null or e !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    -- Un horario histórico sin fin verificable requiere revisión del día.
    return tsrange(d::timestamp,(d+1)::timestamp,'[)');
  end if;
  until_time:=e::time;
  return tsrange(d+t::time,(d+case when until_time<=t::time then 1 else 0 end)+until_time,'[)');
end $$;

create function app_private.assert_reservation_free(p_space text,p_day date,p_time text,p_end text,f jsonb,p_ignore uuid)
returns void language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare requested tsrange:=app_private.reservation_period(p_day,p_time,p_end,f);
begin
  perform pg_advisory_xact_lock(hashtextextended('reservations:'||p_space,0));
  if exists (select 1 from public.reservations r where r.facility_id=p_space
      and r.reservation_date between p_day-1 and p_day+1 and r.id is distinct from p_ignore
      and r.status not in ('cancelled','canceled','rejected')
      and app_private.reservation_period(r.reservation_date,r.time_slot,r.meta->>'endTime',f) && requested) then
    raise exception 'El turno se superpone con otra reserva.' using errcode='JC001';
  end if;
end $$;

create function public.mp_reservation_deposit_quote(p_member uuid,p_facility text,p_day date,p_time text,p_at_checkout boolean default true)
returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,public as $$
declare
  m public.members; f jsonb; turn jsonb; total numeric; deposit numeric;
begin
  perform 1 from public.app_settings where key='facility_catalog' for share;
  perform 1 from public.facilities where id=p_facility for share;
  f:=app_private.reservation_facility(p_facility);
  turn:=app_private.reservation_turn(f,p_time);
  if p_day is null or (p_at_checkout and p_day<public.club_today()) or f is null or turn is null or coalesce(f->>'status','disponible') <> 'disponible' then
    raise exception 'El espacio o el turno ya no está disponible.' using errcode='JC001';
  end if;
  select * into m from public.members where id=p_member;
  if m.id is null or not public.member_is_operational(m) then
    raise exception 'Verificá al titular de la reserva.' using errcode='JC001';
  end if;
  total:=round((f->>'defaultPrice')::numeric);
  if total is null or total<0 then raise exception 'Falta la tarifa del espacio.' using errcode='JC001'; end if;
  if translate(lower(concat_ws(' ',m.tier::text,m.meta->>'cuotaCategories')),'ó','o') like '%comision%' then total:=0; end if;
  deposit:=case when f->>'pagoTotal'='true' then total else round(total/2) end;
  perform app_private.assert_reservation_free(p_facility,p_day,p_time,turn->>'endTime',f,null);
  return jsonb_build_object('facilityId',p_facility,'facilityName',f->>'name','date',p_day,'time',p_time,
    'endTime',turn->>'endTime','estimatedPrice',total,'depositAmount',deposit,
    'status',case when f#>>'{rules,createStatus}'='pending' then 'pending' else 'confirmed' end);
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception 'Revisá la configuración y la tarifa del espacio.' using errcode='JC001';
end $$;

revoke all on function app_private.reservation_facility(text),app_private.reservation_turn(jsonb,text),
  app_private.reservation_period(date,text,text,jsonb),app_private.assert_reservation_free(text,date,text,text,jsonb,uuid),
  public.mp_reservation_deposit_quote(uuid,text,date,text,boolean) from public,anon,authenticated;
grant execute on function public.mp_reservation_deposit_quote(uuid,text,date,text,boolean) to service_role;

-- Incluye altas por mostrador y portal. Una mera imputación de saldo no reabre el turno.
create function app_private.guard_reservation_slot() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f jsonb; turn jsonb; quote jsonb;
begin
  if new.status in ('cancelled','canceled','rejected') then return new; end if;
  if tg_op='UPDATE' then
    if old.status not in ('cancelled','canceled','rejected') and
      (old.facility_id,old.reservation_date,old.time_slot,old.meta->>'endTime') is not distinct from
      (new.facility_id,new.reservation_date,new.time_slot,new.meta->>'endTime') then return new; end if;
  end if;
  f:=app_private.reservation_facility(new.facility_id);
  if tg_op='INSERT' and auth.uid() is not null and (not public.has_staff_access() or new.meta->>'source'='admin') then
    quote:=public.mp_reservation_deposit_quote(new.member_id,new.facility_id,new.reservation_date,new.time_slot);
    if (new.meta->>'estimatedPrice')::numeric is distinct from (quote->>'estimatedPrice')::numeric or
      (new.meta->>'depositAmount')::numeric is distinct from (quote->>'depositAmount')::numeric then
      raise exception 'La tarifa de la reserva cambió. Actualizá la ficha.' using errcode='JC001';
    end if;
    new.meta:=jsonb_set(new.meta,'{endTime}',quote->'endTime');
    if not public.has_staff_access() then new.status:=quote->>'status'; end if;
  else
    if f is null or new.reservation_date < date '2026-11-03' then return new; end if;
    turn:=app_private.reservation_turn(f,new.time_slot);
    if nullif(new.meta->>'endTime','') is null and turn is not null then
      new.meta:=jsonb_set(new.meta,'{endTime}',turn->'endTime');
    end if;
    perform app_private.assert_reservation_free(new.facility_id,new.reservation_date,new.time_slot,new.meta->>'endTime',f,new.id);
  end if;
  return new;
end $$;
revoke all on function app_private.guard_reservation_slot() from public,anon,authenticated;
create trigger guard_reservation_slot before insert or update of facility_id,reservation_date,time_slot,status,meta
  on public.reservations for each row execute function app_private.guard_reservation_slot();

-- Una reserva rechazada o cancelada libera el turno, cualquiera sea el canal.
create unique index reservations_booked_slot_uidx on public.reservations(facility_id,reservation_date,time_slot)
  where status not in ('cancelled','canceled','rejected') and reservation_date>=date '2026-11-03';
drop index if exists public.reservations_active_slot_uidx;

-- La vista existente de portería sólo expone datos de ocupación.
create or replace view public.reservation_occupancy as
  select id,facility_id,reservation_date,time_slot,status,guests,created_at,meta->>'endTime' as end_time
  from public.reservations where coalesce(status,'') is distinct from 'cancelled';

create function app_private.mp_apply_reservation(mp public.mp_intents, paid numeric) returns uuid
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  b jsonb:=mp.meta->'booking'; cotizacion jsonb; turno uuid; total numeric; titular public.members;
begin
  if b ? 'reservationId' or b ? 'settleBalance' or coalesce(mp.concept,'') ~* '^resto[[:space:]]+(de[[:space:]]+)?reserva' then
    if b->>'settleBalance' is distinct from 'true' or nullif(b->>'reservationId','') is null then
      raise exception 'El pago del resto llegó sin identificar la reserva original.' using errcode='JC001';
    end if;
    turno:=(b->>'reservationId')::uuid;
    cotizacion:=public.mp_reservation_balance_quote(mp.member_id,turno);
    if cotizacion is distinct from b or (cotizacion->>'amount')::numeric is distinct from paid then
      raise exception 'El turno, la seña o el saldo de la reserva cambió antes de acreditarse.' using errcode='JC001';
    end if;
    update public.reservations set meta=meta||jsonb_build_object('chargedPrice',(b->>'estimatedPrice')::numeric,
      'paidInFull',true,'balancePaidAt',public.club_today(),'balancePaymentMethod','mercadopago',
      'balanceMpIntentId',mp.id,'balanceAmount',paid), updated_at=now() where id=turno;
    return turno;
  end if;

  -- Los QR históricos de Caja sin turno se completan en el mostrador.
  if mp.meta->>'channel'='onsite' and (b is null or b='null'::jsonb) then return null; end if;
  total:=(b->>'estimatedPrice')::numeric;
  if nullif(b->>'facilityId','') is null or nullif(b->>'date','') is null or nullif(b->>'time','') is null
    or total is null or total<paid or paid<=0 then
    raise exception 'La seña aprobada no identifica el turno y su importe.' using errcode='JC001';
  end if;
  select * into titular from public.members where id=mp.member_id;
  if titular.id is null or not public.member_is_operational(titular) then
    raise exception 'No se pudo confirmar al titular de la reserva.' using errcode='JC001';
  end if;
  select id into turno from public.reservations where meta->>'mpIntentId'=mp.id::text
    and member_id=mp.member_id and facility_id=b->>'facilityId'
    and reservation_date=(b->>'date')::date and time_slot=b->>'time' and status<>'cancelled' for update;
  if found then return turno; end if;
  cotizacion:=public.mp_reservation_deposit_quote(mp.member_id,b->>'facilityId',(b->>'date')::date,b->>'time',false);
  if mp.meta->>'channel'='onsite' then cotizacion:=cotizacion||'{"status":"confirmed"}'; end if;
  if (case when mp.meta->>'channel'='onsite' and b->>'payFull'='true' then total
        else (cotizacion->>'depositAmount')::numeric end) is distinct from paid
     or (b->>'depositAmount')::numeric is distinct from (cotizacion->>'depositAmount')::numeric
     or (cotizacion->>'estimatedPrice')::numeric is distinct from total
     or (nullif(b->>'endTime','') is not null and b->>'endTime' is distinct from cotizacion->>'endTime')
     or (nullif(b->>'status','') is not null and b->>'status' is distinct from cotizacion->>'status') then
    raise exception 'La tarifa o el turno cambió antes de acreditar la seña.' using errcode='JC001';
  end if;
  b:=b||cotizacion;
  insert into public.reservations(facility_id,member_id,member_number,member_name,reservation_date,time_slot,status,guests,notes,meta)
    values(b->>'facilityId',titular.id,titular.member_number,titular.full_name,(b->>'date')::date,b->>'time',
      case when b->>'status'='pending' then 'pending' else 'confirmed' end, greatest(0,coalesce((b->>'guests')::int,0)),
      concat_ws(' · ',b->>'facilityName','Mercado Pago',nullif(b->>'notes','')),jsonb_build_object('mpIntentId',mp.id,'paymentMethod','mercadopago',
        'depositAmount',(cotizacion->>'depositAmount')::numeric,'recordedBy',mp.created_by,'chargedPrice',paid,'paidInFull',paid=total,'estimatedPrice',total,'facilityName',b->>'facilityName',
        'guestNames',b->>'guestNames','endTime',b->>'endTime','source','mercadopago_webhook'))
    returning id into turno;
  return turno;
exception when unique_violation or exclusion_violation then
  raise exception 'El turno ya está ocupado. El pago requiere conciliación.' using errcode='JC001';
when invalid_text_representation or datetime_field_overflow or invalid_datetime_format or foreign_key_violation then
  raise exception 'Revisá el turno y los datos de la reserva pagada.' using errcode='JC001';
end $$;
revoke all on function app_private.mp_apply_reservation(public.mp_intents,numeric) from public,anon,authenticated;

do $migration$
declare
  def text:=pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  inicio text:='  elsif v_intent.kind in (''booking'', ''reservation'') then';
  fin text:='  elsif v_intent.kind in (''dues'', ''subscription'') and v_member.id is not null then';
  antes text:='  v_discount := 0;';
  a int:=strpos(def,inicio); b int:=strpos(def,fin); c int:=strpos(def,antes);
begin
  if c=0 or a<=c or b<=a then raise exception 'No se reconoció el circuito contable de reservas.'; end if;
  def:=substr(def,1,a-1)||substr(def,b);
  execute overlay(def placing $branch$  if v_intent.kind in ('booking','reservation') then
    begin
      v_reservation:=app_private.mp_apply_reservation(v_intent,v_amount);
    exception when sqlstate 'JC001' then
      update public.mp_intents set meta=coalesce(meta,'{}'::jsonb)||jsonb_build_object(
        'reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values('mp_reservation_reconciliation_pending',
        'mp_intents',v_intent.id,jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;
$branch$ from c for 0);
end $migration$;

-- Caja usa la seña efectivamente cargada. Una anotación a cuenta no es un pago.
do $migration$
declare
  def text:=pg_get_functiondef('public.completar_pago_reserva(uuid,text)'::regprocedure);
  viejo text:=$a$elsif coalesce(v_row.meta->>'paymentMethod', '') <> '' and v_deposit > 0 then$a$;
begin
  if strpos(def,viejo)=0 or strpos(def,'v_charged + 0.5 >= v_total')=0 or strpos(def,'v_balance <= 0.01')=0 then
    raise exception 'No se reconoció el cálculo de saldo de Caja.';
  end if;
  def:=replace(def,'  if v_charged > 0 then',$a$  if app_private.mp_reservation_has_held(v_row) then
    raise exception 'Ya hay un pago recibido por esta reserva en conciliación.';
  end if;
  if v_charged=0 and lower(btrim(coalesce(v_row.meta->>'paymentMethod',''))) not in ('','cuenta','cuenta_corriente')
     and nullif(v_row.meta->>'depositAmount','') is null then
    raise exception 'Verificá la seña anterior antes de cobrar el saldo.';
  end if;
  if v_charged > 0 then$a$);
  def:=replace(def,viejo,$a$elsif lower(btrim(coalesce(v_row.meta->>'paymentMethod',''))) not in ('','cuenta','cuenta_corriente')
      and nullif(v_row.meta->>'depositAmount','') is not null and v_deposit>0 then$a$);
  execute replace(replace(def,'v_charged + 0.5 >= v_total','v_charged >= v_total'),'v_balance <= 0.01','v_balance <= 0');
end $migration$;
