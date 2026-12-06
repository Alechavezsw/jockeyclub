-- Una operación de mostrador, con imputaciones individuales y un solo asiento.
create table app_private.colonia_family_orders (
  id uuid primary key,
  season_id uuid not null references public.colonia_seasons,
  created_at timestamptz not null default now(),
  method text not null,
  scope text not null check (scope in ('todo','plan','inscripcion')),
  state text not null check (state in ('open','posting','posted','review','released')),
  amount numeric(14,2) not null check(amount>0),
  qr_ticket uuid not null unique default gen_random_uuid(),
  journal_entry_id uuid references public.journal_entries,
  cash_movement_id uuid references public.cash_movements
);
create table app_private.colonia_family_items (
  order_id uuid not null references app_private.colonia_family_orders,
  enrollment_id uuid not null references public.colonia_enrollments,
  ordinal int not null,
  payment_key text not null unique,
  student_name text not null,
  plan_key text not null,
  member_kind text not null,
  quote jsonb not null,
  primary key(order_id,enrollment_id),
  unique(order_id,ordinal)
);
create index colonia_family_enrollment_idx on app_private.colonia_family_items(enrollment_id);
alter table app_private.colonia_family_orders enable row level security;
alter table app_private.colonia_family_items enable row level security;
revoke all on app_private.colonia_family_orders,app_private.colonia_family_items from public,anon,authenticated;

-- La publicación individual conserva sus cuentas, bancos, POS y período fiscal.
-- Dentro de una operación familiar espera a todas las imputaciones. El asiento
-- utiliza el importe del medio y el total de financiación conservada por el club.
do $treasury$
declare
  def text:=pg_get_functiondef('public.colonia_post_treasury(uuid,boolean)'::regprocedure);
  anchor text:='  select e.id into v_entry';
  grouping text:=$body$
  select o.* into family_order from app_private.colonia_family_items i
    join app_private.colonia_family_orders o on o.id=i.order_id
    where i.payment_key=v_pay.idempotency_key and i.enrollment_id=v_pay.enrollment_id;
  if found then
    if family_order.state='open' then return jsonb_build_object('ok',true,'awaitingFamily',true); end if;
    if family_order.state<>'posting' then raise exception 'Estado de cobro familiar inconsistente.'; end if;
    v_pay.amount:=family_order.amount;
    if v_pay.method='tarjeta' then
      select coalesce(sum((p.meta#>>'{cardFinancing,financingAmount}')::numeric),0) into family_finance
        from app_private.colonia_family_items i join public.colonia_payments p on p.idempotency_key=i.payment_key
        where i.order_id=family_order.id and p.meta#>>'{cardFinancing,mode}'='club_keeps';
      v_pay.meta:=v_pay.meta||jsonb_build_object('cardFinancing',jsonb_build_object('mode','club_keeps','financingAmount',family_finance));
    end if;
  end if;
$body$;
begin
  if position(anchor in def)=0 or position('  v_actor := auth.uid();' in def)=0 then raise exception 'Revisar el publicador contable de Colonia.'; end if;
  def:=replace(def,'  v_student_name text;',E'  family_order app_private.colonia_family_orders;\n  family_finance numeric;\n  v_student_name text;');
  def:=replace(def,anchor,grouping||anchor);
  def:=replace(def,'e.source_id = v_pay.id','e.source_id = coalesce(family_order.id,v_pay.id)');
  def:=replace(def,'v_pay.id::text,', 'coalesce(family_order.id,v_pay.id)::text,');
  def:=replace(def,E'''colonia'',\n    v_pay.id,',E'''colonia'',\n    coalesce(family_order.id,v_pay.id),');
  def:=replace(def,'  v_actor := auth.uid();',$concept$  if family_order.id is not null then
    v_concept:=left('Colonia de Verano · cobro familiar · '||v_memo,240);
    -- El ingreso corresponde a la operación. Los alumnos quedan en sus imputaciones.
    v_member:=null;
  end if;
  v_actor := auth.uid();$concept$);
  execute def;
end $treasury$;

create function app_private.colonia_finish_family(p_order uuid) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare
  family app_private.colonia_family_orders;
  first_payment uuid;
  posted jsonb;
begin
  select * into strict family from app_private.colonia_family_orders where id=p_order for update;
  if family.state='posted' then return; end if;
  if family.state<>'open' or exists(
    select 1 from app_private.colonia_family_items i left join public.colonia_payments p on p.idempotency_key=i.payment_key
    where i.order_id=p_order and (i.quote->>'amount')::numeric>0 and
      (p.id is null or p.status<>'confirmed' or p.journal_entry_id is not null or p.method<>family.method
       or p.enrollment_id<>i.enrollment_id or p.amount<>(i.quote->>'amount')::numeric))
    or family.amount is distinct from (select sum(p.amount) from app_private.colonia_family_items i
      join public.colonia_payments p on p.idempotency_key=i.payment_key where i.order_id=p_order) then
    raise exception 'Las imputaciones de Colonia no cuadran con la operación familiar.';
  end if;
  select p.id into strict first_payment from app_private.colonia_family_items i join public.colonia_payments p
    on p.idempotency_key=i.payment_key where i.order_id=p_order order by i.ordinal limit 1;
  update app_private.colonia_family_orders set state='posting' where id=p_order;
  posted:=public.colonia_post_treasury(first_payment,true);
  if posted->>'journal_entry_id' is null then raise exception 'Falta el asiento familiar de Colonia.'; end if;
  update public.colonia_payments p set journal_entry_id=(posted->>'journal_entry_id')::uuid,
    cash_movement_id=(posted->>'cash_movement_id')::uuid,meta=p.meta||jsonb_build_object('familyOperationId',p_order)
    from app_private.colonia_family_items i where i.order_id=p_order and p.idempotency_key=i.payment_key;
  update app_private.colonia_family_orders set state='posted',journal_entry_id=(posted->>'journal_entry_id')::uuid,
    cash_movement_id=(posted->>'cash_movement_id')::uuid where id=p_order;
end $$;
revoke all on function app_private.colonia_finish_family(uuid) from public,anon,authenticated;

-- Registrar el grupo antes de la primera imputación permite a Tesorería sumar
-- las asignaciones sin crear movimientos transitorios. El alta ya es atómica.
do $counter$
declare
  def text:=pg_get_functiondef('public.colonia_counter_enroll(uuid,jsonb)'::regprocedure);
  start_loop text:='  for idx in 0..jsonb_array_length(enrolled)-1 loop';
  item_check text:='    if amount=0 or method=''mercadopago'' then continue; end if;';
  previous_limit text:='or (method=''mercadopago'' and jsonb_array_length(pupils)<>1)';
begin
  if position(start_loop in def)=0 or position(item_check in def)=0 or position(previous_limit in def)=0 then
    raise exception 'Revisar la versión del alta familiar.';
  end if;
  def:=replace(def,previous_limit,'');
  def:=replace(def,start_loop,$op$  if jsonb_array_length(enrolled)>1 then
    if method<>'mercadopago' and p_form->>'status' is distinct from 'confirmed' then
      raise exception 'Confirmá el medio antes de cobrar al grupo.';
    end if;
    insert into app_private.colonia_family_orders(id,season_id,method,scope,state,amount)
    select p_request,season,method,scope,'open',sum((t->>'amount')::numeric) from jsonb_array_elements(tenders) t;
  end if;
$op$||start_loop);
  def:=replace(def,item_check,$item$    if jsonb_array_length(enrolled)>1 then
      insert into app_private.colonia_family_items(order_id,enrollment_id,ordinal,payment_key,student_name,plan_key,member_kind,quote)
      select p_request,e.id,idx,p_request::text||':'||idx,s.full_name,e.plan_key,s.member_kind,quote
      from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id where e.id=(rec->>'id')::uuid;
    end if;
$item$||item_check);
  def:=replace(def,'  insert into public.colonia_audit_logs',$finish$  if jsonb_array_length(enrolled)>1 and method<>'mercadopago' then
    perform app_private.colonia_finish_family(p_request);
  end if;
  insert into public.colonia_audit_logs$finish$);
  execute def;
end $counter$;

create function app_private.colonia_family_hold(p_enrollment uuid) returns uuid
language sql stable set search_path=pg_catalog,public as $$
  select m.id from app_private.colonia_family_items i join public.mp_intents m on m.meta->>'coloniaFamilyId'=i.order_id::text
  where i.enrollment_id=p_enrollment and m.kind='colonia' and m.status='approved' and m.applied_at is null
    and m.meta->>'reconciliationState'='pending' order by m.id limit 1
$$;
revoke all on function app_private.colonia_family_hold(uuid) from public,anon,authenticated;
create index mp_colonia_family_idx on public.mp_intents((meta->>'coloniaFamilyId')) where kind='colonia' and meta ? 'coloniaFamilyId';

create function public.colonia_family_checkout(p_order uuid,p_enrollment uuid,p_scope text,p_amount numeric)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  family app_private.colonia_family_orders;
  line record;
  current_quote jsonb;
  receipt_lines jsonb:='[]';
  held uuid;
  stale boolean:=false;
  common_guardian uuid;
  common_contact uuid;
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false)
    then raise exception 'Sin permiso de cobro en mostrador.'; end if;
  select * into strict family from app_private.colonia_family_orders where id=p_order and method='mercadopago';
  if p_amount is distinct from family.amount or p_scope is distinct from family.scope or not exists(
    select 1 from app_private.colonia_family_items where order_id=p_order and enrollment_id=p_enrollment and ordinal=0) then
    raise exception 'El cobro difiere de la operación familiar.'; end if;
  select id into held from public.mp_intents where kind='colonia' and meta->>'coloniaFamilyId'=p_order::text
    and status='approved' and (applied_at is not null or meta->>'reconciliationState'='pending')
    order by (applied_at is null) desc limit 1;
  if held is not null then return jsonb_build_object('existing',held,'applied',family.state='posted' and not exists(
    select 1 from public.mp_intents where id=held and applied_at is null)); end if;
  if family.state<>'open' then raise exception 'El cobro familiar ya no está disponible.'; end if;
  for line in select i.*,e.status,e.guardian_id,g.member_id from app_private.colonia_family_items i join public.colonia_enrollments e on e.id=i.enrollment_id
      join public.colonia_guardians g on g.id=e.guardian_id where order_id=p_order order by i.ordinal loop
    if line.status='cancelada' then stale:=true; end if;
    select m.id into held from public.mp_intents m where m.kind='colonia' and m.status='approved' and m.applied_at is null
      and m.meta->>'reconciliationState'='pending' and m.meta->>'enrollmentId'=line.enrollment_id::text limit 1;
    held:=coalesce(held,app_private.colonia_family_hold(line.enrollment_id));
    if held is not null then return jsonb_build_object('existing',held,'applied',false); end if;
    current_quote:=app_private.colonia_charge_quote(line.enrollment_id,(now() at time zone 'America/Argentina/Buenos_Aires')::date,p_scope);
    if current_quote-'date' is distinct from line.quote-'date' then stale:=true; end if;
    if line.ordinal=0 then common_guardian:=line.member_id; common_contact:=line.guardian_id; end if;
    if common_contact is distinct from line.guardian_id then common_contact:=null; end if;
    if common_guardian is distinct from line.member_id or not app_private.colonia_may_pay(common_guardian,line.enrollment_id)
      then common_guardian:=null; end if;
    receipt_lines:=receipt_lines||coalesce((select jsonb_agg(item||jsonb_build_object('student',line.student_name,'enrollment',line.enrollment_id) order by pos)
      from jsonb_array_elements(line.quote->'items') with ordinality j(item,pos)),'[]');
  end loop;
  return jsonb_build_object('ticket',family.qr_ticket,'stale',stale,'payer',common_guardian,'guardianId',common_contact,'quote',jsonb_build_object('amount',family.amount,'items',receipt_lines));
end $$;
revoke all on function public.colonia_family_checkout(uuid,uuid,text,numeric) from public,anon;
grant execute on function public.colonia_family_checkout(uuid,uuid,text,numeric) to authenticated;

create function app_private.colonia_apply_family_mp(p_intent uuid) returns jsonb
language plpgsql set search_path=pg_catalog,public as $$
declare
  mp public.mp_intents;
  family app_private.colonia_family_orders;
  line record;
  proof jsonb;
  targets jsonb;
  alloc uuid;
  interest numeric;
begin
  select * into strict mp from public.mp_intents where id=p_intent for update;
  select * into strict family from app_private.colonia_family_orders where id=(mp.meta->>'coloniaFamilyId')::uuid for update;
  -- Bloquear todos los alumnos en el mismo orden antes de revalidar un solo peso.
  perform e.id from public.colonia_enrollments e join app_private.colonia_family_items i on i.enrollment_id=e.id
    where i.order_id=family.id order by e.id for update of e;
  begin
    if family.state<>'open' or family.method<>'mercadopago' or family.amount<>mp.amount then
      raise exception 'La operación familiar ya se acreditó o cambió de importe.' using errcode='JC001'; end if;
    for line in select i.*,e.status from app_private.colonia_family_items i join public.colonia_enrollments e on e.id=i.enrollment_id
        where i.order_id=family.id order by ordinal loop
      if line.status='cancelada' or app_private.colonia_family_hold(line.enrollment_id) is not null then
        raise exception 'Una inscripción está cancelada o tiene un pago en conciliación.' using errcode='JC001';
      end if;
      proof:=app_private.colonia_charge_quote(line.enrollment_id,(line.quote->>'date')::date,family.scope);
      if proof is distinct from line.quote then raise exception 'Cambió la deuda de un alumno del cobro familiar.' using errcode='JC001'; end if;
      if (proof->>'amount')::numeric=0 then continue; end if;
      interest:=(proof->>'interest')::numeric;
      select jsonb_agg(item->>'id') into targets from jsonb_array_elements(proof->'items') item;
      if interest>0 then targets:=targets||jsonb_build_array('colonia_interes'); end if;
      insert into public.colonia_payments(season_id,enrollment_id,student_id,guardian_id,method,amount,status,
        external_reference,idempotency_key,operator_name,confirmed_at,income_class,meta)
        select e.season_id,e.id,e.student_id,e.guardian_id,'mercadopago',(proof->>'amount')::numeric,'confirmed',
          mp.provider_payment_id,line.payment_key,'Mercado Pago',now(),'COLONIA',
          jsonb_build_object('mp_intent_id',mp.id,'familyOperationId',family.id,'chargeScope','colonia',
            'appliesTo',targets,'interestAmount',interest,'interestRate',0.15,'affects_social_dues',false,'affects_member_balance',false)
        from public.colonia_enrollments e where e.id=line.enrollment_id returning id into alloc;
      perform public.colonia_post_cuota_interest(alloc);
    end loop;
    perform app_private.colonia_finish_family(family.id);
    select * into strict family from app_private.colonia_family_orders where id=family.id;
    update public.mp_intents set applied_at=now(),updated_at=now(),meta=meta||jsonb_build_object(
      'journal_entry_id',family.journal_entry_id,'chargeScope','colonia') where id=mp.id;
    insert into public.colonia_audit_logs(actor_name,action,entity_type,entity_id,payload)
      values('Mercado Pago','colonia_family_mp_applied','mp_intents',mp.id,jsonb_build_object(
        'order',family.id,'amount',mp.amount,'journal_entry_id',family.journal_entry_id));
    return jsonb_build_object('ok',true,'applied',true,'intent_id',mp.id,'journal_entry_id',family.journal_entry_id);
  exception when sqlstate 'JC001' then
    update app_private.colonia_family_orders set state='review' where id=family.id and state='open';
    update public.mp_intents set updated_at=now(),meta=meta||jsonb_build_object(
      'reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=mp.id;
    insert into public.colonia_audit_logs(actor_name,action,entity_type,entity_id,payload)
      values('Mercado Pago','colonia_family_reconciliation','mp_intents',mp.id,jsonb_build_object('order',family.id,'reason',sqlerrm));
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',mp.id);
  end;
end $$;
revoke all on function app_private.colonia_apply_family_mp(uuid) from public,anon,authenticated;

do $routing$
declare
  def text;
  anchor text;
begin
  def:=pg_get_functiondef('public.colonia_apply_mp_intent(uuid)'::regprocedure);
  anchor:='  saved:=mp.meta->''coloniaQuote'';';
  if position(anchor in def)=0 then raise exception 'Revisar el aplicador individual de Colonia.'; end if;
  execute replace(def,anchor,$family$  if mp.meta ? 'coloniaFamilyId' then return app_private.colonia_apply_family_mp(mp.id); end if;
$family$||anchor);

  def:=pg_get_functiondef('public.colonia_payment_matches_tariff()'::regprocedure);
  anchor:='if exists(select 1 from public.mp_intents where kind=''colonia'' and status=''approved''';
  if position(anchor in def)=0 then raise exception 'Falta la protección de cobros en revisión.'; end if;
  def:=replace(def,anchor,replace(anchor,'if exists','if app_private.colonia_family_hold(new.enrollment_id) is not null or exists'));
  anchor:='if new.method=''mercadopago'' and new.meta ? ''mp_intent_id'' then';
  if position(anchor in def)=0 then raise exception 'Falta la validación de interés de Mercado Pago.'; end if;
  execute replace(def,anchor,$guard$if new.method='mercadopago' and new.meta ? 'familyOperationId' then
      if not exists(select 1 from app_private.colonia_family_items i join public.mp_intents m
        on m.meta->>'coloniaFamilyId'=i.order_id::text where i.payment_key=new.idempotency_key
        and i.enrollment_id=new.enrollment_id and m.id::text=new.meta->>'mp_intent_id' and m.status='approved'
        and new.amount=(i.quote->>'amount')::numeric and v_interest=(i.quote->>'interest')::numeric) then
        raise exception 'La imputación difiere del cobro familiar.';
      end if;
    els$guard$||anchor);

  def:=pg_get_functiondef('public.colonia_checkout_details(uuid,uuid,text,numeric)'::regprocedure);
  anchor:='  if enroll.status<>''cancelada'' and held is null then';
  if position(anchor in def)=0 then raise exception 'Revisar la cuenta de Colonia.'; end if;
  execute replace(def,anchor,E'  held:=coalesce(held,app_private.colonia_family_hold(enroll.id));\n'||anchor);
end $routing$;

-- La confirmación del proveedor puede llegar antes que la respuesta con el QR.
-- Este UPDATE conserva la acreditación y las notificaciones ya registradas.
create function public.colonia_store_family_qr(p_intent uuid,p_provider_order text,p_qr text) returns void
language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if nullif(p_qr,'') is null or nullif(p_provider_order,'') is null then raise exception 'Orden QR incompleta.'; end if;
  update public.mp_intents set preference_id=p_provider_order,updated_at=now(),
    meta=meta||jsonb_build_object('qr_data',p_qr,'order_id',p_provider_order)
    where id=p_intent and kind='colonia' and meta ? 'coloniaFamilyId'
      and (preference_id is null or preference_id=p_provider_order);
  if not found then raise exception 'La intención no corresponde a la orden QR.'; end if;
end $$;
revoke all on function public.colonia_store_family_qr(uuid,text,text) from public,anon,authenticated;
grant execute on function public.colonia_store_family_qr(uuid,text,text) to service_role;

-- Sólo la función Edge, tras consultar una orden vencida o cancelada al proveedor.
create function public.colonia_rotate_family_qr(p_order uuid,p_ticket uuid,p_provider_order text) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  family app_private.colonia_family_orders;
  prior public.mp_intents;
begin
  select * into strict prior from public.mp_intents where id=p_ticket and kind='colonia'
    and meta->>'coloniaFamilyId'=p_order::text and preference_id=p_provider_order for update;
  select * into strict family from app_private.colonia_family_orders where id=p_order for update;
  if prior.status='approved' or prior.applied_at is not null or family.state<>'open' then raise exception 'El pago requiere verificación.'; end if;
  if family.qr_ticket=p_ticket then
    update public.mp_intents set status='cancelled',updated_at=now() where id=p_ticket;
    update app_private.colonia_family_orders set qr_ticket=gen_random_uuid() where id=p_order returning * into family;
  end if;
  return family.qr_ticket;
end $$;
revoke all on function public.colonia_rotate_family_qr(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.colonia_rotate_family_qr(uuid,uuid,text) to service_role;

-- Permite retomar el mismo QR o reimprimir el comprobante desde cualquiera de las fichas.
create function public.colonia_family_for_enrollment(p_enrollment uuid,p_order uuid default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate') or public.colonia_has_cap('colonia.report'),false)
    then raise exception 'Sin permiso para consultar cobros de Colonia.'; end if;
  return (select jsonb_build_object('id',o.id,'state',o.state,'method',o.method,'amount',o.amount,'scope',o.scope,
    'primaryId',first_item.enrollment_id,'guardian',case when exists(select 1 from app_private.colonia_family_items j join public.colonia_enrollments pupil on pupil.id=j.enrollment_id where j.order_id=o.id and pupil.guardian_id<>g.id) then 'Varios responsables' else g.full_name end,'memberKind',first_item.member_kind,'plan',first_item.plan_key,
    'date',coalesce(je.entry_date,(first_item.quote->>'date')::date),'receiptNumber','COL-'||o.id,
    'items',(select jsonb_agg(jsonb_build_object('name',j.student_name,'plan',j.plan_key,'memberKind',j.member_kind,'quote',j.quote,'pos',p.meta->'cardFinancing') order by j.ordinal)
      from app_private.colonia_family_items j left join public.colonia_payments p on p.idempotency_key=j.payment_key where j.order_id=o.id))
    from app_private.colonia_family_items i join app_private.colonia_family_orders o on o.id=i.order_id
    join app_private.colonia_family_items first_item on first_item.order_id=o.id and first_item.ordinal=0
    join public.colonia_enrollments e on e.id=first_item.enrollment_id join public.colonia_guardians g on g.id=e.guardian_id
    left join public.journal_entries je on je.id=o.journal_entry_id
    where i.enrollment_id=p_enrollment and o.state<>'released' and (p_order is null or o.id=p_order)
    order by (o.state='review') desc,(o.state='open') desc,o.created_at desc,o.id limit 1);
end $$;
revoke all on function public.colonia_family_for_enrollment(uuid,uuid) from public,anon;
grant execute on function public.colonia_family_for_enrollment(uuid,uuid) to authenticated;

create function app_private.colonia_payment_family(p_enrollment uuid) returns text
language sql stable set search_path=pg_catalog,public as $$
  select public.colonia_canonical_family_key(coalesce(s.member_id,e.submitted_by_member_id,g.member_id),
    g.document_number,e.family_key,e.guardian_id)
  from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
  join public.colonia_guardians g on g.id=e.guardian_id where e.id=p_enrollment
$$;
revoke all on function app_private.colonia_payment_family(uuid) from public,anon,authenticated;

create function public.colonia_family_candidates(p_enrollment uuid,p_scope text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  family text;
  season uuid;
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false)
    then raise exception 'Sin permiso de cobro en mostrador.'; end if;
  select e.season_id,app_private.colonia_payment_family(e.id) into strict season,family
    from public.colonia_enrollments e where e.id=p_enrollment and e.status<>'cancelada';
  return (select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',s.full_name,'amount',(q.data->>'amount')::numeric)
      order by s.full_name,e.id),'[]')
    from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
    cross join lateral (select app_private.colonia_charge_quote(e.id,(now() at time zone 'America/Argentina/Buenos_Aires')::date,p_scope) as data) q
    where e.season_id=season and e.status<>'cancelada' and app_private.colonia_payment_family(e.id)=family
      and (q.data->>'amount')::numeric>0);
end $$;
revoke all on function public.colonia_family_candidates(uuid,text) from public,anon;
grant execute on function public.colonia_family_candidates(uuid,text) to authenticated;

create function public.colonia_prepare_family_qr(p_enrollments uuid[],p_scope text,p_amount numeric)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  ids uuid[];
  enrollment public.colonia_enrollments;
  family_key text;
  season uuid;
  new_order_id uuid;
  selected_id uuid;
  previous app_private.colonia_family_orders;
  snapshot jsonb;
  total numeric:=0;
  day_ar date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  idx int:=0;
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false)
    then raise exception 'Sin permiso de cobro en mostrador.'; end if;
  select array_agg(distinct id order by id) into ids from unnest(p_enrollments) id;
  if coalesce(cardinality(ids),0) not between 2 and 4 or cardinality(ids)<>cardinality(p_enrollments) or array_position(ids,null) is not null
    then raise exception 'Elegí de dos a cuatro inscripciones distintas.'; end if;
  -- Los mismos bloqueos serializan dos cajas que abren la misma selección.
  perform e.id from public.colonia_enrollments e where e.id=any(ids) order by e.id for update;
  select o.* into previous from app_private.colonia_family_orders o join app_private.colonia_family_items i on i.order_id=o.id
    where i.enrollment_id=any(ids) and o.state in ('open','review') order by o.created_at limit 1;
  if found then
    if previous.state='open' and previous.method='mercadopago' and previous.scope=p_scope and previous.amount=p_amount
      and ids=(select array_agg(i.enrollment_id order by i.enrollment_id) from app_private.colonia_family_items i where i.order_id=previous.id) then
      return jsonb_build_object('id',previous.id,'primaryId',(select enrollment_id from app_private.colonia_family_items where order_id=previous.id and ordinal=0),
        'amount',previous.amount,'scope',previous.scope);
    end if;
    raise exception 'Hay un cobro familiar abierto o en revisión. Consultá la operación desde la ficha.';
  end if;
  select e.season_id,app_private.colonia_payment_family(e.id) into strict season,family_key from public.colonia_enrollments e where e.id=ids[1];
  insert into app_private.colonia_family_orders(id,season_id,scope,method,state,amount)
    values(gen_random_uuid(),season,p_scope,'mercadopago','open',p_amount) returning id into new_order_id;
  foreach selected_id in array ids loop
    select * into strict enrollment from public.colonia_enrollments e where e.id=selected_id;
    if enrollment.status='cancelada' or enrollment.season_id<>season or app_private.colonia_payment_family(enrollment.id) is distinct from family_key then
      raise exception 'Las inscripciones deben estar vigentes y corresponder al mismo grupo y temporada.'; end if;
    if app_private.colonia_family_hold(enrollment.id) is not null or exists(select 1 from public.mp_intents m
      where m.kind='colonia' and m.status='approved' and m.applied_at is null and m.meta->>'enrollmentId'=enrollment.id::text and m.meta->>'reconciliationState'='pending')
      then raise exception 'Ya existe un pago en conciliación.'; end if;
    snapshot:=app_private.colonia_charge_quote(enrollment.id,day_ar,p_scope);
    if (snapshot->>'amount')::numeric<=0 then raise exception 'Uno de los alumnos ya no tiene saldo por ese concepto.'; end if;
    insert into app_private.colonia_family_items(order_id,enrollment_id,ordinal,payment_key,student_name,plan_key,member_kind,quote)
      select new_order_id,enrollment.id,idx,new_order_id::text||':'||idx,s.full_name,enrollment.plan_key,s.member_kind,snapshot from public.colonia_students s where s.id=enrollment.student_id;
    idx:=idx+1;
    total:=total+(snapshot->>'amount')::numeric;
  end loop;
  if total is distinct from p_amount then raise exception 'El saldo familiar cambió. Actualizá las cuentas.'; end if;
  return jsonb_build_object('id',new_order_id,'primaryId',ids[1],'amount',total,'scope',p_scope);
end $$;
revoke all on function public.colonia_prepare_family_qr(uuid[],text,numeric) from public,anon;
grant execute on function public.colonia_prepare_family_qr(uuid[],text,numeric) to authenticated;


-- La liberación de una selección y la creación de la intención toman el mismo bloqueo.
create function app_private.colonia_guard_family_ticket() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform o.id from app_private.colonia_family_orders o
    join app_private.colonia_family_items i on i.order_id=o.id and i.ordinal=0
    where o.id=(new.meta->>'coloniaFamilyId')::uuid and o.method='mercadopago'
      and o.state='open' and o.qr_ticket=new.id and o.amount=new.amount and new.currency='ARS'
      and i.enrollment_id::text=new.meta->>'enrollmentId' for update of o;
  if not found then raise exception 'La selección familiar cambió. Actualizá la cuenta.'; end if;
  return new;
end $$;
revoke all on function app_private.colonia_guard_family_ticket() from public,anon,authenticated;
create trigger colonia_guard_family_ticket before insert on public.mp_intents for each row
  when (new.kind='colonia' and new.meta ? 'coloniaFamilyId')
  execute function app_private.colonia_guard_family_ticket();

create function public.colonia_release_family_draft(p_order uuid) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false)
    then raise exception 'Sin permiso de cobro en mostrador.'; end if;
  perform id from app_private.colonia_family_orders where id=p_order and state='open' and method='mercadopago' for update;
  if not found then raise exception 'El cobro familiar ya no está disponible.'; end if;
  if exists(select 1 from public.mp_intents m where m.kind='colonia' and m.meta->>'coloniaFamilyId'=p_order::text
      and m.status not in ('cancelled','canceled','expired')) then
    raise exception 'Consultá el QR familiar. Hay una intención que todavía requiere verificación.';
  end if;
  update app_private.colonia_family_orders set state='released' where id=p_order;
  insert into public.colonia_audit_logs(actor_name,action,entity_type,entity_id,payload)
    values(auth.uid()::text,'colonia_family_released','colonia_family_orders',p_order,'{}');
end $$;
revoke all on function public.colonia_release_family_draft(uuid) from public,anon;
grant execute on function public.colonia_release_family_draft(uuid) to authenticated;
