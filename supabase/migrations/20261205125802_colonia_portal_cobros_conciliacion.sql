-- Catálogo público del club para cuentas autenticadas. La ficha médica,
-- los datos de contacto y la configuración interna nunca salen en esta lectura.
create or replace function public.colonia_portal_catalog()
returns jsonb language sql stable security definer set search_path = pg_catalog,public as $$
  select jsonb_build_object('seasons',coalesce((select jsonb_agg(to_jsonb(s) order by s.enrollment_opens_on desc)
    from (select id,name,enrollment_opens_on,enrollment_closes_on,activities_start_on,activities_end_on,
                 age_min,age_max,promotion_periodicity from public.colonia_seasons) s),'[]'),
    'tariffs',coalesce((select jsonb_agg(to_jsonb(t)) from (
      select distinct on (season_id,member_kind,plan_key) season_id,member_kind,plan_key,concept,amount,version
      from public.colonia_tariffs where effective_from<=current_date and (effective_to is null or effective_to>=current_date)
      order by season_id,member_kind,plan_key,version desc,effective_from desc) t),'[]'))
$$;
revoke all on function public.colonia_portal_catalog() from public,anon;
grant execute on function public.colonia_portal_catalog() to authenticated;

-- Un rol de reportes puede consultar la temporada. Sólo operaciones puede editarla.
drop policy if exists colonia_seasons_all on public.colonia_seasons;
drop policy if exists colonia_seasons_read on public.colonia_seasons;
create policy colonia_seasons_read on public.colonia_seasons for select to authenticated
using (public.colonia_has_cap('colonia.operate') or public.colonia_has_cap('colonia.report') or public.colonia_has_cap('colonia.collect'));
create policy colonia_seasons_all on public.colonia_seasons for all to authenticated
using (public.colonia_has_cap('colonia.operate')) with check (public.colonia_has_cap('colonia.operate'));

create schema if not exists app_private;

-- Reconstruir el remanente por cargo. Los pagos pendientes reservan capital,
-- los anulados se omiten y el interés cobrado no adelanta capital de otro mes.
create or replace function app_private.colonia_open_items(p_enrollment uuid,p_date date,p_exclude uuid default null)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare
  rows_due jsonb;
  pay record;
  item jsonb;
  idx int;
  remainder numeric;
  taken numeric;
  targets jsonb;
  season_start date;
begin
  select s.activities_start_on into season_start from public.colonia_enrollments e
    join public.colonia_seasons s on s.id=e.season_id where e.id=p_enrollment;
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'concept',c.concept,'open',c.amount,
      'month',public.colonia_charge_month(c.note,c.created_at))
    order by (c.concept='colonia_inscripcion') desc,public.colonia_charge_month(c.note,c.created_at),c.created_at,c.id),'[]')
    into rows_due from public.colonia_charges c
    where c.enrollment_id=p_enrollment and c.status='posted' and c.concept<>'colonia_interes';
  for pay in select * from public.colonia_payments where enrollment_id=p_enrollment
    and status in ('confirmed','pending') and id is distinct from p_exclude order by created_at,id loop
    remainder:=pay.amount-coalesce((pay.meta->>'interestAmount')::numeric,0);
    targets:=nullif(pay.meta->'appliesTo','[]'::jsonb);
    for idx in 0..jsonb_array_length(rows_due)-1 loop
      exit when remainder<=0;
      item:=rows_due->idx;
      if targets is not null and not (targets ? (item->>'concept') or targets ? (item->>'id')) then continue; end if;
      taken:=least(remainder,(item->>'open')::numeric);
      rows_due:=jsonb_set(rows_due,array[idx::text,'open'],to_jsonb((item->>'open')::numeric-taken));
      remainder:=remainder-taken;
    end loop;
    if remainder>0 then raise exception 'Colonia requiere conciliar un pago anterior con sus cargos.' using errcode='JC001'; end if;
  end loop;
  select coalesce(jsonb_agg(x || jsonb_build_object('late',x->>'concept'='colonia_cuota'
      and (x->>'month') >= (to_char(season_start,'YYYY')||'-12') and ((x->>'month')||'-10') < to_char(p_date,'YYYY-MM-DD'))
      order by n),'[]') into rows_due from jsonb_array_elements(rows_due) with ordinality as j(x,n) where (x->>'open')::numeric>0;
  return rows_due;
end $$;
revoke all on function app_private.colonia_open_items(uuid,date,uuid) from public,anon,authenticated;

create or replace function app_private.colonia_charge_quote(p_enrollment uuid,p_date date,p_scope text,p_amount numeric default null)
returns jsonb language plpgsql stable security invoker set search_path=pg_catalog,public as $$
declare
  item jsonb;
  lines jsonb:='[]';
  total numeric:=0;
  interest numeric:=0;
  cap numeric;
  fee numeric;
  requested numeric;
begin
  if p_scope is null or p_scope not in ('todo','inscripcion','plan') then raise exception 'Concepto de Colonia inválido.'; end if;
  for item in select value from jsonb_array_elements(app_private.colonia_open_items(p_enrollment,p_date)) loop
    if (p_scope='inscripcion' and item->>'concept'<>'colonia_inscripcion') or
       (p_scope='plan' and item->>'concept'='colonia_inscripcion') then continue; end if;
    cap:=(item->>'open')::numeric;
    fee:=case when (item->>'late')::boolean then round(cap*0.15,2) else 0 end;
    requested:=case when p_amount is null then cap+fee else greatest(0,p_amount-total) end;
    if requested=0 then continue; end if;
    if requested<cap+fee then
      if fee>0 then raise exception 'Seleccioná la cuota vencida completa, con su interés.' using errcode='JC001'; end if;
      cap:=requested;
    end if;
    lines:=lines||jsonb_build_array(item||jsonb_build_object('capital',cap,'interest',fee));
    total:=total+cap+fee;
    interest:=interest+fee;
  end loop;
  if p_amount is not null and (p_amount<=0 or p_amount<>round(p_amount,2) or p_amount<>total) then
    raise exception 'El importe supera el saldo disponible de Colonia.' using errcode='JC001'; end if;
  return jsonb_build_object('items',lines,'amount',total,'interest',interest,'scope',p_scope,'date',p_date,'enrollment',p_enrollment);
end $$;
revoke all on function app_private.colonia_charge_quote(uuid,date,text,numeric) from public,anon,authenticated;

create or replace function app_private.colonia_may_pay(p_member uuid,p_enrollment uuid)
returns boolean language sql stable security invoker set search_path=pg_catalog,public as $$
  select exists(select 1 from public.colonia_enrollments e
    join public.colonia_guardians g on g.id=e.guardian_id join public.colonia_students s on s.id=e.student_id
    where e.id=p_enrollment and not exists(select 1 from public.colonia_guardian_authorizations a
      where a.student_id=s.id and a.member_id=p_member and (a.revoked_at is not null or not a.can_pay))
    and (g.member_id=p_member or s.member_id=p_member or e.submitted_by_member_id=p_member
      or exists(select 1 from public.colonia_guardian_authorizations a where a.student_id=s.id and a.member_id=p_member
        and a.can_pay and a.revoked_at is null)))
$$;
revoke all on function app_private.colonia_may_pay(uuid,uuid) from public,anon,authenticated;

-- La relación se comprueba incluso en Caja. Una inscripción sin ficha se cobra
-- en el mostrador con sus propios datos, sin asignarla a la cuenta del operador.
create or replace function public.colonia_checkout_details(p_member_id uuid,p_enrollment_id uuid,p_scope text default 'todo',p_amount numeric default null)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  enroll public.colonia_enrollments;
  payer uuid:=p_member_id;
  staff boolean;
  linked boolean;
  held uuid;
  quote jsonb;
begin
  if auth.uid() is null then raise exception 'Ingresá para consultar Colonia.'; end if;
  staff:=coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false);
  if not staff and not exists(select 1 from public.members where id=payer
      and (profile_id=auth.uid() or meta->>'profileId'=auth.uid()::text)) then raise exception 'Sin acceso a esta cuenta.'; end if;
  select * into strict enroll from public.colonia_enrollments where id=p_enrollment_id;
  if staff and payer is null then
    select coalesce(g.member_id,enroll.submitted_by_member_id,s.member_id) into payer
    from public.colonia_guardians g,public.colonia_students s where g.id=enroll.guardian_id and s.id=enroll.student_id;
  end if;
  linked:=app_private.colonia_may_pay(payer,enroll.id);
  if not linked and not (staff and payer is null) then raise exception 'Sin permiso de pago para esta inscripción.'; end if;
  if enroll.status='cancelada' and p_amount is not null then raise exception 'Inscripción cancelada.'; end if;
  select id into held from public.mp_intents where kind='colonia' and status='approved' and applied_at is null
    and meta->>'enrollmentId'=enroll.id::text and meta->>'reconciliationState'='pending' order by id limit 1;
  if enroll.status<>'cancelada' and held is null then
    quote:=app_private.colonia_charge_quote(enroll.id,(now() at time zone 'America/Argentina/Buenos_Aires')::date,p_scope,p_amount);
  end if;
  return jsonb_build_object('payer',payer,'held',held,'quote',quote,
    'charges',coalesce((select jsonb_agg(jsonb_build_object('id',id,'concept',concept,'amount',amount,'status',status) order by created_at,id)
      from public.colonia_charges where enrollment_id=enroll.id),'[]'),
    'payments',coalesce((select jsonb_agg(jsonb_build_object('id',id,'method',method,'amount',amount,'status',status) order by created_at,id)
      from public.colonia_payments where enrollment_id=enroll.id),'[]'));
end $$;
revoke all on function public.colonia_checkout_details(uuid,uuid,text,numeric) from public,anon;
grant execute on function public.colonia_checkout_details(uuid,uuid,text,numeric) to authenticated;

-- Un comprobante de MP sólo nace después de verificar el pago oficial en el
-- liquidador general. Este paso aplica el mismo reparto que aprobó el cliente.
create or replace function public.colonia_apply_mp_intent(p_intent_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  mp public.mp_intents;
  enroll public.colonia_enrollments;
  pay public.colonia_payments;
  quote jsonb;
  saved jsonb;
  treasury jsonb;
  targets jsonb;
  interest numeric;
begin
  perform set_config('jc.colonia_tx','on',true);
  select * into strict mp from public.mp_intents where id=p_intent_id for update;
  if mp.kind is distinct from 'colonia' or lower(mp.status) is distinct from 'approved'
     or upper(mp.currency) is distinct from 'ARS' or nullif(trim(mp.provider_payment_id),'') is null or mp.amount<=0 then
    raise exception 'El pago de Colonia no está aprobado en ARS.';
  end if;
  if mp.applied_at is not null then return jsonb_build_object('ok',true,'already',true,'applied',false); end if;
  if mp.meta->>'reconciliationState'='pending' then return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true); end if;
  saved:=mp.meta->'coloniaQuote';
  begin
    select * into enroll from public.colonia_enrollments where id::text=mp.meta->>'enrollmentId' for update;
    if not found or enroll.status='cancelada' then raise exception 'Inscripción inexistente o cancelada.' using errcode='JC001'; end if;
    quote:=app_private.colonia_charge_quote(enroll.id,coalesce((saved->>'date')::date,(mp.created_at at time zone 'America/Argentina/Buenos_Aires')::date),
      coalesce(saved->>'scope','todo'),mp.amount);
    if (saved is not null and saved is distinct from quote) or (saved is null and (quote->>'interest')::numeric>0) then
      raise exception 'Cambió la liquidación de Colonia desde la emisión del cobro.' using errcode='JC001';
    end if;
    interest:=(quote->>'interest')::numeric;
    select jsonb_agg(item->>'id') into targets from jsonb_array_elements(quote->'items') item;
    if interest>0 then targets:=targets||jsonb_build_array('colonia_interes'); end if;
    insert into public.colonia_payments(season_id,enrollment_id,student_id,guardian_id,method,amount,status,external_reference,
      idempotency_key,operator_name,confirmed_at,income_class,meta)
    values(enroll.season_id,enroll.id,enroll.student_id,enroll.guardian_id,'mercadopago',mp.amount,'confirmed',mp.provider_payment_id,
      'mp:'||mp.id,'Mercado Pago',now(),'COLONIA',jsonb_build_object('mp_intent_id',mp.id,'chargeScope','colonia',
      'affects_social_dues',false,'affects_member_balance',false,'appliesTo',targets,'interestAmount',interest,'interestRate',0.15))
    returning * into pay;
    perform public.colonia_post_cuota_interest(pay.id);
    treasury:=public.colonia_post_treasury(pay.id,false);
    select * into strict pay from public.colonia_payments where id=pay.id;
    if pay.journal_entry_id is null then raise exception 'Falta el asiento de Colonia.'; end if;
    update public.mp_intents set applied_at=now(),updated_at=now(),meta=meta||jsonb_build_object('colonia_payment_id',pay.id,
      'journal_entry_id',pay.journal_entry_id,'chargeScope','colonia','coloniaQuote',quote) where id=mp.id;
    insert into public.colonia_audit_logs(actor_id,actor_name,action,entity_type,entity_id,payload)
    values(auth.uid(),'Mercado Pago','colonia_mp_applied','colonia_payments',pay.id,jsonb_build_object('intent_id',mp.id,
      'amount',mp.amount,'journal_entry_id',pay.journal_entry_id,'affects_social_dues',false,'affects_member_balance',false));
    return jsonb_build_object('ok',true,'applied',true,'intent_id',mp.id,'payment_id',pay.id,'journal_entry_id',pay.journal_entry_id,'treasury',treasury);
  exception when sqlstate 'JC001' then
    update public.mp_intents set meta=meta||jsonb_build_object('reconciliationState','pending','reconciliationReason',sqlerrm,
      'reconciliationAt',now()),updated_at=now() where id=mp.id;
    insert into public.colonia_audit_logs(actor_id,actor_name,action,entity_type,entity_id,payload)
    values(auth.uid(),'Mercado Pago','colonia_mp_reconciliation','mp_intents',mp.id,
      jsonb_build_object('amount',mp.amount,'providerPaymentId',mp.provider_payment_id,'reason',sqlerrm));
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',mp.id);
  end;
end $$;
revoke all on function public.colonia_apply_mp_intent(uuid) from public,anon,authenticated;
grant execute on function public.colonia_apply_mp_intent(uuid) to service_role;

-- En cobros con desglose se valida el interés de los cargos elegidos. Se
-- conserva también el control de capital disponible de la función anterior.
do $patch$
declare
  def text:=pg_get_functiondef('public.colonia_payment_matches_tariff()'::regprocedure);
  old_amount text:='v_interest := round(';
  new_amount text:=$guard$if exists(select 1 from public.mp_intents where kind='colonia' and status='approved' and applied_at is null
    and meta->>'enrollmentId'=new.enrollment_id::text and meta->>'reconciliationState'='pending') then
    raise exception 'Ya hay un pago de esta inscripción en conciliación.' using errcode='JC001';
  end if;
  v_interest := round($guard$;
  original text:='if v_tariff is null';
  updated text:=$check$if new.method='mercadopago' and new.meta ? 'mp_intent_id' then
      if v_interest is distinct from (select (app_private.colonia_charge_quote(new.enrollment_id,
        coalesce((i.meta#>>'{coloniaQuote,date}')::date,(i.created_at at time zone 'America/Argentina/Buenos_Aires')::date),
        coalesce(i.meta#>>'{coloniaQuote,scope}','todo'),i.amount)->>'interest')::numeric from public.mp_intents i
        where i.id::text=new.meta->>'mp_intent_id' and i.kind='colonia' and i.status='approved') then
        raise exception 'El interés difiere de la cotización de Mercado Pago.';
      end if;
    elsif new.meta ? 'coloniaTransferQuote' then
      if v_interest is distinct from (new.meta#>>'{coloniaTransferQuote,interest}')::numeric
         or new.amount is distinct from (new.meta#>>'{coloniaTransferQuote,amount}')::numeric then
        raise exception 'El aviso no coincide con la liquidación de la transferencia.';
      end if;
    elsif nullif(current_setting('jc.colonia_payment_scope',true),'') is not null then
      if v_interest<>(app_private.colonia_charge_quote(new.enrollment_id,
        (now() at time zone 'America/Argentina/Buenos_Aires')::date,current_setting('jc.colonia_payment_scope'),new.amount)->>'interest')::numeric then
        raise exception 'El interés difiere de las cuotas vencidas seleccionadas.';
      end if;
    elsif v_tariff is null$check$;
begin
  if position(updated in def)>0 then return; end if;
  if position(original in def)=0 or position(old_amount in def)=0 then raise exception 'Revisar validador de capital de Colonia.'; end if;
  execute replace(replace(def,original,updated),old_amount,new_amount);
end $patch$;

-- El destino contable y el cobro de mostrador se guardan en la misma transacción.
create or replace function public.colonia_record_targeted_payment(p_enrollment_id uuid,p_method text,p_amount numeric,
 p_status text,p_external_reference text,p_idempotency_key text,p_operator_name text,p_bank_id text,
 p_pos jsonb,p_interest numeric,p_targets jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare result jsonb; payment public.colonia_payments; targets jsonb:=nullif(p_targets,'[]'::jsonb);
begin
  if auth.uid() is null or not (public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate')) then
    raise exception 'Sin permiso para cobrar Colonia.'; end if;
  if targets is not null and (jsonb_typeof(targets)<>'array' or exists(select 1 from jsonb_array_elements_text(targets) t
     where t not in ('colonia_inscripcion','colonia_temporada','colonia_cuota','colonia_promocion','colonia_interes'))) then
    raise exception 'Concepto de cobro no válido.'; end if;
  perform 1 from public.colonia_enrollments where id=p_enrollment_id for update;
  perform set_config('jc.colonia_payment_scope',case when targets is null then 'todo'
    when targets ? 'colonia_inscripcion' then 'inscripcion' else 'plan' end,true);
  if not exists(select 1 from public.colonia_payments where idempotency_key=p_idempotency_key) then
    if exists(select 1 from public.mp_intents where kind='colonia' and status='approved' and applied_at is null
      and meta->>'enrollmentId'=p_enrollment_id::text and meta->>'reconciliationState'='pending') then
      raise exception 'Ya hay un pago de esta inscripción en conciliación.';
    end if;
    if coalesce(p_interest,0) is distinct from (app_private.colonia_charge_quote(p_enrollment_id,
      (now() at time zone 'America/Argentina/Buenos_Aires')::date,current_setting('jc.colonia_payment_scope'),p_amount)->>'interest')::numeric then
      raise exception 'Revisá el importe del interés de los cargos seleccionados.';
    end if;
  end if;
  result:=public.colonia_record_payment(p_enrollment_id,p_method,p_amount,p_status,p_external_reference,
    p_idempotency_key,p_operator_name,p_bank_id,p_pos,p_interest);
  select * into strict payment from public.colonia_payments where id=(result#>>'{payment,id}')::uuid;
  if payment.enrollment_id<>p_enrollment_id or payment.amount<>p_amount then raise exception 'La referencia pertenece a otro cobro.'; end if;
  if (result->>'duplicate')::boolean is true then
    if payment.meta->'appliesTo' is distinct from targets or payment.method<>p_method then raise exception 'La referencia tiene otra imputación.'; end if;
  elsif targets is not null then
    update public.colonia_payments set meta=meta||jsonb_build_object('appliesTo',targets)
      where id=payment.id returning * into strict payment;
    perform app_private.colonia_open_items(p_enrollment_id,current_date);
    result:=jsonb_set(result,'{payment}',to_jsonb(payment));
  end if;
  perform set_config('jc.colonia_payment_scope','',true);
  return result;
end $$;
revoke all on function public.colonia_record_targeted_payment(uuid,text,numeric,text,text,text,text,text,jsonb,numeric,jsonb) from public,anon;
grant execute on function public.colonia_record_targeted_payment(uuid,text,numeric,text,text,text,text,text,jsonb,numeric,jsonb) to authenticated;

-- El aviso de transferencia usa el mismo permiso financiero y la misma
-- inscripción que el checkout. Un reintento devuelve únicamente su propio aviso.
create or replace function public.colonia_report_portal_transfer(
  p_enrollment_id uuid,
  p_amount numeric,
  p_external_reference text,
  p_receipt_url text default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog,public
as $$
declare
  v_enroll public.colonia_enrollments;
  v_pay public.colonia_payments;
  v_quote jsonb;
  v_targets jsonb;
  v_amount numeric := round(coalesce(p_amount, 0)::numeric, 2);
begin
  perform set_config('jc.colonia_tx', 'on', true);
  if auth.uid() is null then raise exception 'Tenés que estar logueado.'; end if;
  if v_amount <= 0 then raise exception 'Importe inválido.'; end if;
  if nullif(btrim(coalesce(p_external_reference, '')), '') is null then
    raise exception 'Indicá la referencia de la transferencia.';
  end if;

  select * into v_enroll from public.colonia_enrollments where id = p_enrollment_id for update;
  if not found then raise exception 'Inscripción no encontrada.'; end if;
  if not exists(select 1 from public.members m where
    (m.profile_id=auth.uid() or m.meta->>'profileId'=auth.uid()::text) and app_private.colonia_may_pay(m.id,v_enroll.id))
    and not (coalesce(public.colonia_has_cap('colonia.collect'),false) or coalesce(public.colonia_has_cap('colonia.operate'),false)) then
    raise exception 'Sin autorización sobre este alumno.';
  end if;
  if v_enroll.status = 'cancelada' then raise exception 'Inscripción cancelada.'; end if;

  if p_idempotency_key is not null then
    select * into v_pay from public.colonia_payments where idempotency_key = p_idempotency_key;
    if found then
      if v_pay.enrollment_id<>v_enroll.id or v_pay.amount<>v_amount or v_pay.method<>'transferencia'
        or v_pay.external_reference is distinct from btrim(p_external_reference) then
        raise exception 'La referencia ya corresponde a otro aviso.';
      end if;
      return jsonb_build_object('ok', true, 'duplicate', true, 'payment', to_jsonb(v_pay));
    end if;
  end if;

  v_quote := app_private.colonia_charge_quote(v_enroll.id,(now() at time zone 'America/Argentina/Buenos_Aires')::date,'todo',v_amount);
  select jsonb_agg(item->>'id') into v_targets from jsonb_array_elements(v_quote->'items') item;
  if (v_quote->>'interest')::numeric>0 then v_targets:=v_targets||jsonb_build_array('colonia_interes'); end if;

  insert into public.colonia_payments (
    season_id, enrollment_id, student_id, guardian_id,
    method, amount, status, external_reference, receipt_url, idempotency_key,
    operator_id, income_class, meta
  ) values (
    v_enroll.season_id, v_enroll.id, v_enroll.student_id, v_enroll.guardian_id,
    'transferencia', v_amount, 'pending',
    btrim(p_external_reference), p_receipt_url, p_idempotency_key,
    auth.uid(), 'COLONIA',
    jsonb_build_object('source','portal','affects_social_dues',false,'appliesTo',v_targets,
      'coloniaTransferQuote',v_quote,'interestRate',0.15,'interestAmount',(v_quote->>'interest')::numeric)
  ) returning * into v_pay;

  update public.colonia_enrollments
  set updated_at = now()
  where id = v_enroll.id;

  return jsonb_build_object('ok', true, 'payment', to_jsonb(v_pay));
end;
$$;

-- La confirmación por saldo es interna. Se evalúa al final de la transacción,
-- después de contabilizar el interés. Las observaciones y validaciones de alta
-- siguen a cargo de Administración.
revoke execute on function public.colonia_sync_enrollment_status(uuid) from public,anon,authenticated;
create or replace function app_private.colonia_after_confirmed_payment()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_op='UPDATE' and old.status='confirmed' then return null; end if;
  if exists(select 1 from public.colonia_enrollments where id=new.enrollment_id and status='pendiente_pago')
    and exists(select 1 from public.colonia_charges where enrollment_id=new.enrollment_id and status='posted' and amount>0) then
    perform public.colonia_sync_enrollment_status(new.enrollment_id);
  end if;
  return null;
end $$;
revoke all on function app_private.colonia_after_confirmed_payment() from public,anon,authenticated;
drop trigger if exists colonia_confirm_after_settlement on public.colonia_payments;
create constraint trigger colonia_confirm_after_settlement after insert or update on public.colonia_payments
deferrable initially deferred for each row when (new.status='confirmed')
execute function app_private.colonia_after_confirmed_payment();

-- Alta y cobro de mostrador. Un plan individual admite alumnos de distintos
-- hogares en la misma operación, conservando la cuenta propia de cada uno.
create or replace function public.colonia_counter_enroll(p_request uuid,p_form jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  pupils jsonb:=p_form->'students';
  tenders jsonb:=p_form->'tenders';
  plan text:=p_form->>'plan';
  scope text:=p_form->>'scope';
  method text:=p_form->>'method';
  season uuid:=(p_form->>'season')::uuid;
  day_ar date:=(now() at time zone 'America/Argentina/Buenos_Aires')::date;
  fingerprint text:=md5(p_form::text);
  existing public.colonia_audit_logs;
  enrolled jsonb:='[]';
  child jsonb;
  rec jsonb;
  quote jsonb;
  tender jsonb;
  targets jsonb;
  idx integer;
  amount numeric;
  capital numeric;
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.operate'),false) then
    raise exception 'Sin permiso de alta y cobro de Colonia.';
  end if;
  if p_request is null or jsonb_typeof(pupils) is distinct from 'array' or jsonb_typeof(tenders) is distinct from 'array' then
    raise exception 'Faltan los alumnos o el detalle del cobro.';
  end if;
  if jsonb_array_length(pupils) not between 1 and 4 or jsonb_array_length(pupils)<>jsonb_array_length(tenders)
    or (method='mercadopago' and jsonb_array_length(pupils)<>1) then raise exception 'Cantidad de alumnos inválida para este cobro.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request::text,0));
  select * into existing from public.colonia_audit_logs where action='colonia_counter_enroll' and entity_id=p_request;
  if found then
    if existing.actor_id is distinct from auth.uid() or existing.payload->>'fingerprint' is distinct from fingerprint then
      raise exception 'La referencia corresponde a otra alta.'; end if;
    return existing.payload->'enrollments';
  end if;

  if plan in ('cuota','temporada') then
    for child in select value from jsonb_array_elements(pupils) loop
      rec:=public.colonia_enroll_family(season,plan,p_form->'guardian',jsonb_build_array(child),null);
      enrolled:=enrolled||(rec->'enrollments');
    end loop;
  else
    rec:=public.colonia_enroll_family(season,plan,p_form->'guardian',pupils,null);
    enrolled:=rec->'enrollments';
  end if;
  if jsonb_array_length(enrolled) is distinct from jsonb_array_length(pupils) then raise exception 'Alta incompleta.'; end if;
  for idx in 0..jsonb_array_length(enrolled)-1 loop
    rec:=enrolled->idx;
    tender:=tenders->idx;
    quote:=app_private.colonia_charge_quote((rec->>'id')::uuid,day_ar,scope);
    amount:=(quote->>'amount')::numeric;
    select sum(c.amount) into capital from public.colonia_charges c where c.enrollment_id=(rec->>'id')::uuid and c.status='posted' and c.concept<>'colonia_interes';
    if coalesce(capital,0) is distinct from (tender->>'capital')::numeric then
      raise exception 'Los cargos publicados para el alumno % difieren del total presupuestado. Revisá la tarifa antes de cobrar.',idx+1;
    end if;
    if amount is distinct from (tender->>'amount')::numeric then
      raise exception 'El total mostrado para el alumno % difiere de los cargos publicados. Revisá el tarifario antes de cobrar.',idx+1;
    end if;
    if amount=0 or method='mercadopago' then continue; end if;
    targets:=case scope when 'inscripcion' then '["colonia_inscripcion"]'::jsonb
      when 'plan' then '["colonia_temporada","colonia_cuota","colonia_promocion"]'::jsonb else null end;
    if targets is not null and (quote->>'interest')::numeric>0 then targets:=targets||jsonb_build_array('colonia_interes'); end if;
    perform public.colonia_record_targeted_payment((rec->>'id')::uuid,method,amount,p_form->>'status',p_form->>'reference',
      p_request::text||':'||idx,'Mostrador Colonia',p_form->>'bank',nullif(tender->'pos','null'),(quote->>'interest')::numeric,targets);
  end loop;
  insert into public.colonia_audit_logs(actor_id,action,entity_type,entity_id,payload) values(auth.uid(),
    'colonia_counter_enroll','colonia_enrollments',p_request,jsonb_build_object('fingerprint',fingerprint,'enrollments',enrolled));
  return enrolled;
end $$;
revoke all on function public.colonia_counter_enroll(uuid,jsonb) from public,anon;
grant execute on function public.colonia_counter_enroll(uuid,jsonb) to authenticated;

-- Folleto 2026/27: mes y temporada individual por alumno. La promoción por
-- hermanos es un precio familiar, también para no socios. Las inscripciones
-- individuales y el historial conservan sus cargos originales.
do $promo$
declare
  definition text:=pg_get_functiondef('public.colonia_enroll_family(uuid,text,jsonb,jsonb,uuid)'::regprocedure);
  original text:='v_per_pupil := v_plan in (''cuota'', ''temporada'') or (v_group_kind = ''no_socio'' and v_plan in (''promo_2'', ''promo_3''));';
  corrected text:=$rule$v_per_pupil := v_plan in ('cuota', 'temporada') or
      (v_group_kind = 'no_socio' and v_plan in ('promo_2', 'promo_3') and not exists
        (select 1 from public.colonia_seasons where id=p_season_id and code='2026-2027'));$rule$;
begin
  if position(corrected in definition)>0 then return; end if;
  if position(original in definition)=0 then raise exception 'Revisar la versión del alta de Colonia antes de aplicar el tarifario.'; end if;
  execute replace(definition,original,corrected);
end $promo$;

create or replace function app_private.colonia_one_family_promotion()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  family text;
begin
  if not exists(select 1 from public.colonia_seasons where id=new.season_id and code='2026-2027') then return new; end if;
  select public.colonia_canonical_family_key(coalesce(s.member_id,e.submitted_by_member_id,g.member_id),
    g.document_number,e.family_key,e.guardian_id) into strict family
    from public.colonia_enrollments e join public.colonia_guardians g on g.id=e.guardian_id
    join public.colonia_students s on s.id=e.student_id where e.id=new.enrollment_id;
  perform public.colonia_lock_family(new.season_id,family);
  if exists(select 1 from public.colonia_charges c join public.colonia_enrollments e on e.id=c.enrollment_id
    join public.colonia_guardians g on g.id=e.guardian_id join public.colonia_students s on s.id=e.student_id
    where c.season_id=new.season_id and c.concept='colonia_promocion' and c.status='posted'
      and c.id is distinct from new.id and public.colonia_canonical_family_key(
        coalesce(s.member_id,e.submitted_by_member_id,g.member_id),g.document_number,e.family_key,e.guardian_id)=family) then
    raise exception 'La familia ya tiene una promoción de hermanos en esta temporada.';
  end if;
  return new;
end $$;
revoke all on function app_private.colonia_one_family_promotion() from public,anon,authenticated;
drop trigger if exists colonia_one_family_promotion on public.colonia_charges;
create trigger colonia_one_family_promotion before insert or update of status,concept,enrollment_id,season_id on public.colonia_charges
for each row when (new.status='posted' and new.concept='colonia_promocion')
execute function app_private.colonia_one_family_promotion();
