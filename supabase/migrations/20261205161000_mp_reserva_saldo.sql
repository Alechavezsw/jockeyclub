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
    or total is null or total<paid or (b->>'depositAmount')::numeric is distinct from paid then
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
  insert into public.reservations(facility_id,member_id,member_number,member_name,reservation_date,time_slot,status,guests,notes,meta)
    values(b->>'facilityId',titular.id,titular.member_number,titular.full_name,(b->>'date')::date,b->>'time',
      case when b->>'status'='pending' then 'pending' else 'confirmed' end, greatest(0,coalesce((b->>'guests')::int,0)),
      concat(b->>'facilityName',' · Mercado Pago'),jsonb_build_object('mpIntentId',mp.id,'paymentMethod','mercadopago',
        'depositAmount',paid,'chargedPrice',paid,'paidInFull',paid=total,'estimatedPrice',total,'facilityName',b->>'facilityName',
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
