-- La cuenta del titular se cobra una vez. Cada inscripción mantiene su propio saldo.
create function public.mp_cuenta_colonia_group_quote(p_member uuid,p_enrollments uuid[],p_scope text,p_items jsonb,p_day date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  ids uuid[];
  pupil uuid;
  family text;
  season uuid;
  proof jsonb;
  snapshot jsonb;
  pupils jsonb:='[]';
  lines jsonb:='[]';
  total numeric:=0;
  interest numeric:=0;
begin
  select array_agg(distinct id order by id) into ids from unnest(p_enrollments) id where id is not null;
  if coalesce(cardinality(ids),0) not between 1 and 4 or cardinality(ids)<>cardinality(p_enrollments) then
    raise exception 'Elegí de una a cuatro inscripciones diferentes.' using errcode='JC001';
  end if;
  if cardinality(ids)=1 then return public.mp_cuenta_colonia_quote(p_member,ids[1],p_scope,p_items,p_day); end if;
  select e.season_id,app_private.colonia_payment_family(e.id) into season,family from public.colonia_enrollments e where e.id=ids[1];
  foreach pupil in array ids loop
    if not exists(select 1 from public.colonia_enrollments e where e.id=pupil and e.season_id=season and app_private.colonia_payment_family(e.id)=family) then
      raise exception 'Las inscripciones deben pertenecer a la misma familia y temporada.' using errcode='JC001';
    end if;
    snapshot:=public.mp_cuenta_colonia_quote(p_member,pupil,p_scope,p_items,p_day);
    if proof is null then proof:=snapshot; end if;
    pupils:=pupils||jsonb_build_object('student',snapshot->'student','colonia',snapshot->'colonia');
    select lines||jsonb_agg(item||jsonb_build_object('student',snapshot->'student','enrollment',pupil) order by ord)
      into lines from jsonb_array_elements(snapshot#>'{colonia,items}') with ordinality as x(item,ord);
    total:=total+(snapshot#>>'{colonia,amount}')::numeric;
    interest:=interest+(snapshot#>>'{colonia,interest}')::numeric;
  end loop;
  return proof||jsonb_build_object('pupils',pupils,'student',null,'colonia',(proof->'colonia')||
    jsonb_build_object('amount',total,'interest',interest,'items',lines));
end $$;
revoke all on function public.mp_cuenta_colonia_group_quote(uuid,uuid[],text,jsonb,date) from public,anon,authenticated;
grant execute on function public.mp_cuenta_colonia_group_quote(uuid,uuid[],text,jsonb,date) to service_role;

create function public.mp_colonia_account_students(p_member uuid,p_enrollment uuid,p_scope text,p_desk boolean default false)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  details jsonb;
  payer uuid;
  account jsonb;
  season uuid;
  family text;
  pupils jsonb;
  business_day date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if auth.uid() is null then raise exception 'Ingresá para consultar el pago conjunto.'; end if;
  if (p_desk or not exists(select 1 from public.members m where m.id=p_member and
    (m.profile_id=auth.uid() or m.meta->>'profileId'=auth.uid()::text))) and not coalesce(
      public.has_capability('payments.collect') and (public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate')),false)
    then raise exception 'Sin permiso para consultar la cuenta del titular.'; end if;
  details:=public.colonia_checkout_details(p_member,p_enrollment,p_scope);
  payer:=(details->>'payer')::uuid;
  select jsonb_build_object('id',m.id,'memberId',m.member_number,'name',m.full_name)
    into account from public.members m where m.id=payer and public.member_is_operational(m);
  if account is null then return null; end if;
  select e.season_id,app_private.colonia_payment_family(e.id) into season,family from public.colonia_enrollments e where e.id=p_enrollment;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',s.full_name,'amount',q.amount) order by s.full_name,e.id),'[]')
    into pupils from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
    cross join lateral (select (app_private.colonia_charge_quote(e.id,business_day,p_scope)->>'amount')::numeric as amount) q
    where e.season_id=season and e.status<>'cancelada' and app_private.colonia_payment_family(e.id)=family
      and app_private.colonia_may_pay(payer,e.id) and q.amount>0 and app_private.colonia_family_hold(e.id) is null
      and not exists(select 1 from public.mp_intents m where m.kind='colonia' and m.status='approved' and m.applied_at is null
        and m.meta->>'enrollmentId'=e.id::text and m.meta->>'reconciliationState'='pending');
  if not exists(select 1 from jsonb_array_elements(pupils) x where x->>'id'=p_enrollment::text) then return null; end if;
  return jsonb_build_object('member',account,'students',pupils);
end $$;
revoke all on function public.mp_colonia_account_students(uuid,uuid,text,boolean) from public,anon;
grant execute on function public.mp_colonia_account_students(uuid,uuid,text,boolean) to authenticated;

create or replace function app_private.colonia_family_hold(p_enrollment uuid) returns uuid
language sql stable set search_path=pg_catalog,public as $$
  select m.id from public.mp_intents m where m.status='approved' and m.applied_at is null and m.meta->>'reconciliationState'='pending'
    and ((m.kind='dues' and m.meta->>'chargeScope'='cuenta_colonia' and
      (m.meta->>'enrollmentId'=p_enrollment::text or (m.meta->'enrollmentIds') ? p_enrollment::text))
      or (m.kind='colonia' and exists(select 1 from app_private.colonia_family_items i
        where i.enrollment_id=p_enrollment and i.order_id::text=m.meta->>'coloniaFamilyId'))) order by m.id limit 1
$$;

create function app_private.mp_colonia_pupil_quotes(proof jsonb) returns setof jsonb
language sql immutable set search_path=pg_catalog as $$
  select pupil->'colonia' from jsonb_array_elements(coalesce(proof->'pupils',jsonb_build_array(proof))) pupil
$$;
revoke all on function app_private.mp_colonia_pupil_quotes(jsonb) from public,anon,authenticated;

create or replace function app_private.mp_record_colonia_share(mp public.mp_intents,entry_id uuid) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare
  enrollment public.colonia_enrollments;
  q jsonb;
  interest numeric;
  targets jsonb;
  payment uuid;
  payment_key text;
begin
  perform set_config('jc.colonia_tx','on',true);
  for q in select * from app_private.mp_colonia_pupil_quotes(mp.meta->'accountColoniaProof') loop
    select * into strict enrollment from public.colonia_enrollments where id=(q->>'enrollment')::uuid;
    interest:=(q->>'interest')::numeric;
    select jsonb_agg(x->>'id' order by ord) into targets from jsonb_array_elements(q->'items') with ordinality as t(x,ord);
    if interest>0 then targets:=targets||jsonb_build_array('colonia_interes'); end if;
    payment_key:='mp:'||mp.id;
    if mp.meta->'accountColoniaProof' ? 'pupils' then payment_key:=payment_key||':'||enrollment.id; end if;
    insert into public.colonia_payments(season_id,enrollment_id,student_id,guardian_id,method,amount,status,external_reference,
      idempotency_key,operator_name,confirmed_at,income_class,journal_entry_id,meta)
      values(enrollment.season_id,enrollment.id,enrollment.student_id,enrollment.guardian_id,'mercadopago',(q->>'amount')::numeric,
      'confirmed',mp.provider_payment_id,payment_key,'Mercado Pago',now(),'COLONIA',entry_id,
      jsonb_build_object('mp_intent_id',mp.id,'accountReceiptId',mp.id,'appliesTo',targets,'interestAmount',interest,'interestRate',0.15,
        'chargeScope','colonia','affects_member_balance',false,'affects_social_dues',false))
      returning id into payment;
    perform public.colonia_post_cuota_interest(payment);
    insert into public.colonia_audit_logs(actor_name,action,entity_type,entity_id,payload)
      values('Mercado Pago','colonia_account_payment','colonia_payments',payment,
        jsonb_build_object('intent',mp.id,'journal_entry_id',entry_id,'amount',(q->>'amount')::numeric));
  end loop;
end $$;

do $integracion$
declare def text; old text;
begin
  def:=pg_get_functiondef('public.colonia_payment_matches_tariff()'::regprocedure);
  old:=$was$and m.meta->>'enrollmentId'=new.enrollment_id::text and new.journal_entry_id is not null
        and (m.meta#>>'{accountColoniaProof,colonia,amount}')::numeric=new.amount
        and (m.meta#>>'{accountColoniaProof,colonia,interest}')::numeric=v_interest$was$;
  if position(old in def)=0 then raise exception 'Versión inesperada del control de tarifa de Colonia.'; end if;
  execute replace(def,old,$now$and exists(select 1 from public.journal_entries j where j.id=new.journal_entry_id and j.source_id=m.id)
        and exists(select 1 from app_private.mp_colonia_pupil_quotes(m.meta->'accountColoniaProof') q
          where q->>'enrollment'=new.enrollment_id::text and (q->>'amount')::numeric=new.amount and (q->>'interest')::numeric=v_interest)$now$);

  def:=pg_get_functiondef('app_private.apply_mp_combined_charge(uuid,text,numeric)'::regprocedure);
  old:=$was$perform id from public.colonia_enrollments where id=(v_intent.meta->>'enrollmentId')::uuid for update;$was$;
  if position(old in def)=0 then raise exception 'Versión inesperada del bloqueo de Colonia.'; end if;
  def:=replace(def,old,$now$select array_agg(value::uuid order by value::uuid) into enrollment_ids from jsonb_array_elements_text(
      coalesce(v_intent.meta->'enrollmentIds',jsonb_build_array(v_intent.meta->>'enrollmentId')));
    perform e.id from public.colonia_enrollments e where e.id=any(enrollment_ids) order by e.id for update;$now$);
  def:=replace(def,'  col_amount numeric:=0;',E'  enrollment_ids uuid[];\n  col_amount numeric:=0;');
  old:=$was$public.mp_cuenta_colonia_quote(v_member.id,(v_intent.meta->>'enrollmentId')::uuid,$was$;
  if position(old in def)=0 then raise exception 'Versión inesperada de la acreditación mixta.'; end if;
  execute replace(def,old,'public.mp_cuenta_colonia_group_quote(v_member.id,enrollment_ids,');
end $integracion$;

-- Clave estable para reintentos desde distintas cajas. El proveedor confirma el vencimiento antes de rotarla.
create table app_private.mp_colonia_desk_sessions (
  quote_key uuid primary key,
  ticket uuid not null unique default gen_random_uuid()
);
revoke all on app_private.mp_colonia_desk_sessions from public,anon,authenticated;
create function public.mp_colonia_desk_ticket(p_key uuid,p_previous uuid default null,p_provider_order text default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
declare current_ticket uuid; prior public.mp_intents;
begin
  insert into app_private.mp_colonia_desk_sessions(quote_key) values(p_key) on conflict do nothing;
  select ticket into strict current_ticket from app_private.mp_colonia_desk_sessions where quote_key=p_key for update;
  if p_previous is null or current_ticket<>p_previous then return current_ticket; end if;
  select * into strict prior from public.mp_intents where id=p_previous and kind='dues' and meta->>'channel'='onsite'
    and meta->>'chargeScope'='cuenta_colonia' and preference_id=p_provider_order for update;
  if prior.status='approved' or prior.applied_at is not null then raise exception 'El pago requiere verificación.'; end if;
  update public.mp_intents set status='cancelled',updated_at=now() where id=p_previous;
  update app_private.mp_colonia_desk_sessions set ticket=gen_random_uuid() where quote_key=p_key returning ticket into current_ticket;
  return current_ticket;
end $$;
revoke all on function public.mp_colonia_desk_ticket(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.mp_colonia_desk_ticket(uuid,uuid,text) to service_role;

create or replace function public.colonia_store_family_qr(p_intent uuid,p_provider_order text,p_qr text) returns void
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if nullif(p_qr,'') is null or nullif(p_provider_order,'') is null then raise exception 'Orden QR incompleta.'; end if;
  update public.mp_intents set preference_id=p_provider_order,updated_at=now(),
    meta=meta||jsonb_build_object('qr_data',p_qr,'order_id',p_provider_order)
    where id=p_intent and ((kind='colonia' and meta ? 'coloniaFamilyId') or
      (kind='dues' and meta->>'channel'='onsite' and meta->>'chargeScope'='cuenta_colonia'))
      and (preference_id is null or preference_id=p_provider_order);
  if not found then raise exception 'La intención no corresponde a la orden QR.'; end if;
end $$;
