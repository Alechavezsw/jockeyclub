-- Un cobro de Mercado Pago en la cuenta del titular puede incluir una inscripción
-- autorizada de Colonia. La participación de Colonia se registra contra el asiento
-- del cobro original, sin pasar por un segundo publicador de Tesorería.
create or replace function public.mp_cuenta_colonia_quote(p_member uuid,p_enrollment uuid,p_scope text,p_items jsonb,p_day date)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  student text;
  colony jsonb;
  sports jsonb;
  tennis_items jsonb;
  item jsonb;
  due date;
  ledger jsonb;
  periods jsonb:='[]';
  account public.member_dues_periods;
  member_no text;
begin
  if not app_private.colonia_may_pay(p_member,p_enrollment) then
    raise exception 'El titular no tiene autorización para pagar esta inscripción.' using errcode='JC001';
  end if;
  select s.full_name into student from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
    where e.id=p_enrollment and e.status<>'cancelada';
  if not found or app_private.colonia_family_hold(p_enrollment) is not null or exists(
    select 1 from public.mp_intents where kind='colonia' and status='approved' and applied_at is null
      and meta->>'enrollmentId'=p_enrollment::text and meta->>'reconciliationState'='pending') then
    raise exception 'La inscripción está cancelada o tiene un pago en conciliación.' using errcode='JC001';
  end if;
  if not exists(select 1 from public.chart_of_accounts where code='4.1.06' and is_active and is_postable)
    or not public.mp_combined_reconciliation_ready()
    or position('cuenta_colonia' in pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure))=0
    or position('cuenta_colonia' in pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure))=0
    or position('mp_record_colonia_share' in pg_get_functiondef('app_private.apply_mp_combined_charge(uuid,text,numeric)'::regprocedure))=0
    or position('4.1.06' in pg_get_functiondef('app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)'::regprocedure))=0
    then raise exception 'Falta configurar la acreditación de Colonia.'; end if;
  colony:=app_private.colonia_charge_quote(p_enrollment,p_day,p_scope);
  if (colony->>'amount')::numeric<=0 then raise exception 'La inscripción ya no tiene saldo.' using errcode='JC001'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 24
    then raise exception 'Seleccioná períodos vigentes de cuota o tenis.' using errcode='JC001'; end if;
  select member_number into strict member_no from public.members where id=p_member;
  select jsonb_agg(x order by x->>'dueOn') into tennis_items from jsonb_array_elements(p_items) x where x->>'scope'='abono_tenis';
  if tennis_items is not null then sports:=public.mp_tennis_checkout_quote(p_member,tennis_items); end if;
  for item in select value from jsonb_array_elements(p_items) order by value->>'dueOn',value->>'scope' loop
    due:=(item->>'dueOn')::date;
    if due is null or date_trunc('month',due)>date_trunc('month',p_day) or item->>'scope' not in ('cuota_social','abono_tenis')
      then raise exception 'El período o concepto no es exigible.' using errcode='JC001'; end if;
    select jsonb_agg(jsonb_build_object('id',id,'pending',pending) order by id) into ledger from public.fee_ledger_lines
      where member_number=member_no and pending>0 and line_date>=date_trunc('month',due) and line_date<date_trunc('month',due)+interval '1 month'
      and case when item->>'scope'='abono_tenis' then public.mp_is_tennis_fee(type_label)
        else type_label not ilike '%TENIS%' and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL'
          or type_label ilike '%AMET%' or type_label ilike '%FAMILIAR%' or type_label ilike '%INDIVIDUAL%') end;
    if (select sum((x->>'pending')::numeric) from jsonb_array_elements(ledger) x) is distinct from (item->>'capital')::numeric
      then raise exception 'El capital del período cambió.' using errcode='JC001'; end if;
    if item->>'scope'='cuota_social' then
      select * into account from public.member_dues_periods where member_id=p_member and due_on=due;
      if not found or account.capital_open<(item->>'capital')::numeric or public.member_id_is_dues_exempt(p_member)
        or public.cobro_period_surcharge_open(p_member,due,(item->>'capital')::numeric,(item->>'capital')::numeric,p_day)
          is distinct from (item->>'surcharge')::numeric then
        raise exception 'La cuota o su recargo cambió.' using errcode='JC001'; end if;
    end if;
    periods:=periods||jsonb_build_object('scope',item->>'scope','dueOn',due,'ledger',ledger,
      'periodCapital',case when item->>'scope'='cuota_social' then account.capital_open end);
  end loop;
  return jsonb_build_object('colonia',colony,'student',student,'periods',periods,'tennis',sports);
end $$;
revoke all on function public.mp_cuenta_colonia_quote(uuid,uuid,text,jsonb,date) from public,anon,authenticated;
grant execute on function public.mp_cuenta_colonia_quote(uuid,uuid,text,jsonb,date) to service_role;

-- El asiento ya contabiliza el importe completo del banco y el haber de Colonia.
create function app_private.mp_record_colonia_share(mp public.mp_intents,entry_id uuid) returns void
language plpgsql set search_path=pg_catalog,public as $$
declare
  enrollment public.colonia_enrollments;
  q jsonb:=mp.meta#>'{accountColoniaProof,colonia}';
  interest numeric:=(q->>'interest')::numeric;
  targets jsonb;
  payment uuid;
begin
  perform set_config('jc.colonia_tx','on',true);
  select * into strict enrollment from public.colonia_enrollments where id=(q->>'enrollment')::uuid;
  select jsonb_agg(x->>'id') into targets from jsonb_array_elements(q->'items') x;
  if interest>0 then targets:=targets||jsonb_build_array('colonia_interes'); end if;
  insert into public.colonia_payments(season_id,enrollment_id,student_id,guardian_id,method,amount,status,external_reference,
    idempotency_key,operator_name,confirmed_at,income_class,journal_entry_id,meta)
    values(enrollment.season_id,enrollment.id,enrollment.student_id,enrollment.guardian_id,'mercadopago',(q->>'amount')::numeric,
    'confirmed',mp.provider_payment_id,'mp:'||mp.id,'Mercado Pago',now(),'COLONIA',entry_id,
    jsonb_build_object('mp_intent_id',mp.id,'accountReceiptId',mp.id,'appliesTo',targets,'interestAmount',interest,'interestRate',0.15,
      'chargeScope','colonia','affects_member_balance',false,'affects_social_dues',false))
    returning id into payment;
  perform public.colonia_post_cuota_interest(payment);
  insert into public.colonia_audit_logs(actor_name,action,entity_type,entity_id,payload)
    values('Mercado Pago','colonia_account_payment','colonia_payments',payment,
      jsonb_build_object('intent',mp.id,'journal_entry_id',entry_id,'amount',(q->>'amount')::numeric));
end $$;
revoke all on function app_private.mp_record_colonia_share(public.mp_intents,uuid) from public,anon,authenticated;

-- Cobros individuales y familiares consultan también los pagos mixtos retenidos.
create or replace function app_private.colonia_family_hold(p_enrollment uuid) returns uuid
language sql stable set search_path=pg_catalog,public as $$
  select m.id from public.mp_intents m where m.status='approved' and m.applied_at is null and m.meta->>'reconciliationState'='pending'
    and ((m.kind='dues' and m.meta->>'chargeScope'='cuenta_colonia' and m.meta->>'enrollmentId'=p_enrollment::text)
      or (m.kind='colonia' and exists(select 1 from app_private.colonia_family_items i
        where i.enrollment_id=p_enrollment and i.order_id::text=m.meta->>'coloniaFamilyId'))) order by m.id limit 1
$$;

-- Preservar la versión instalada de los imputadores y detener la migración
-- completa si cambió cualquiera de los puntos de extensión.
create function pg_temp.colonia_edit(def text,anchor text,replacement text) returns text
language plpgsql as $$begin
  if position(anchor in def)=0 then raise exception 'Versión incompatible del imputador en %',left(anchor,75); end if;
  return replace(def,anchor,replacement);
end $$;
do $integracion$
declare def text;
begin
  def:=pg_get_functiondef('public.colonia_payment_matches_tariff()'::regprocedure);
  def:=pg_temp.colonia_edit(def,$was$if new.method='mercadopago' and new.meta ? 'familyOperationId' then$was$,$now$if new.method='mercadopago' and new.meta ? 'mp_intent_id' and exists(
      select 1 from public.mp_intents m where m.id::text=new.meta->>'mp_intent_id' and m.meta->>'chargeScope'='cuenta_colonia') then
      if not exists(select 1 from public.mp_intents m where m.id::text=new.meta->>'mp_intent_id' and m.kind='dues' and m.status='approved'
        and m.meta->>'enrollmentId'=new.enrollment_id::text and new.journal_entry_id is not null
        and (m.meta#>>'{accountColoniaProof,colonia,amount}')::numeric=new.amount
        and (m.meta#>>'{accountColoniaProof,colonia,interest}')::numeric=v_interest) then
        raise exception 'La imputación de Colonia no coincide con el comprobante.';
      end if;
    elsif new.method='mercadopago' and new.meta ? 'familyOperationId' then$now$);
  execute def;

  def:=pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  def:=pg_temp.colonia_edit(def,$was$in ('social_tenis','abono_tenis')$was$,$now$in ('social_tenis','abono_tenis','cuenta_colonia')$now$);
  execute def;

  def:=pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure);
  def:=pg_temp.colonia_edit(def,$was$if v_scope='social_tenis' or$was$,$now$if v_scope in ('social_tenis','cuenta_colonia') or$now$);
  execute def;

  def:=pg_get_functiondef('app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)'::regprocedure);
  def:=pg_temp.colonia_edit(def,$was$  v_items jsonb;$was$,$now$  mixed boolean:=coalesce(p_breakdown->>'chargeScope','')='cuenta_colonia';
  colony numeric:=coalesce((p_breakdown->>'coloniaAmount')::numeric,0);
  v_items jsonb;$now$);
  def:=pg_temp.colonia_edit(def,$was$case when v_tennis_only then 1 else 2 end$was$,$now$case when mixed or v_tennis_only then 1 else 2 end$now$);
  def:=pg_temp.colonia_edit(def,$was$or (v_tennis_only and v_social<>0) or (not v_tennis_only and v_social<=0) or v_tennis<=0$was$,$now$or (mixed and (colony<=0 or greatest(v_social,v_tennis)<=0 or least(v_social,v_tennis)<0))
    or (not mixed and (colony<>0 or (v_tennis_only and v_social<>0) or (not v_tennis_only and v_social<=0) or v_tennis<=0))$now$);
  def:=pg_temp.colonia_edit(def,$was$<> v_social + v_tennis$was$,$now$<> v_social + v_tennis + colony$now$);
  def:=pg_temp.colonia_edit(def,$was$  v_rows := v_rows || jsonb_build_array(
    jsonb_build_object('code','4.1.07','type','credit','amount',v_tennis)
  );$was$,$now$  if v_tennis>0 then v_rows:=v_rows||jsonb_build_array(jsonb_build_object('code','4.1.07','type','credit','amount',v_tennis)); end if;
  if mixed then v_rows:=v_rows||jsonb_build_array(jsonb_build_object('code','4.1.06','type','credit','amount',colony)); end if;$now$);
  execute def;

  def:=pg_get_functiondef('app_private.apply_mp_combined_charge(uuid,text,numeric)'::regprocedure);
  def:=pg_temp.colonia_edit(def,$was$  v_tennis_only boolean;$was$,$now$  mixed boolean;
  col_amount numeric:=0;
  proof jsonb;
  period_items jsonb;
  v_tennis_only boolean;$now$);
  def:=pg_temp.colonia_edit(def,$was$  v_tennis_only := coalesce(v_intent.meta->>'chargeScope','')='abono_tenis';$was$,$now$  mixed:=coalesce(v_intent.meta->>'chargeScope','')='cuenta_colonia';
  v_tennis_only := v_intent.meta->>'chargeScope'='abono_tenis' or (mixed and (v_intent.meta->>'socialAmount')::numeric=0);$now$);
  def:=pg_temp.colonia_edit(def,$was$not in ('social_tenis','abono_tenis')$was$,$now$not in ('social_tenis','abono_tenis','cuenta_colonia')$now$);
  def:=pg_temp.colonia_edit(def,$was$case when v_tennis_only then 1 else 2 end$was$,$now$case when v_tennis_only or mixed then 1 else 2 end$now$);
  def:=pg_temp.colonia_edit(def,$was$  v_discount := round($was$,$now$  period_items:=v_items;
  if mixed then
    perform id from public.colonia_enrollments where id=(v_intent.meta->>'enrollmentId')::uuid for update;
    perform p.due_on from public.member_dues_periods p where p.member_id=v_member.id order by due_on for update;
    perform l.id from public.fee_ledger_lines l where l.member_number=v_member.member_number and l.pending>0 order by line_date,id for update;
    proof:=public.mp_cuenta_colonia_quote(v_member.id,(v_intent.meta->>'enrollmentId')::uuid,
      v_intent.meta#>>'{accountColoniaProof,colonia,scope}',v_items,(v_intent.meta#>>'{accountColoniaProof,colonia,date}')::date);
    if proof is distinct from v_intent.meta->'accountColoniaProof' then
      raise exception 'Cambió la deuda de Colonia, cuota o tenis.' using errcode='JC001'; end if;
    col_amount:=(proof#>>'{colonia,amount}')::numeric;
    if col_amount is distinct from (v_quote->>'coloniaAmount')::numeric then raise exception 'El reparto de Colonia no cuadra.'; end if;
    -- Un abono que sólo vive en el auxiliar nunca absorbe capital del período social.
    select coalesce(jsonb_agg(case when x->>'scope'='abono_tenis' then x||jsonb_build_object('dueOn',t->>'includedDueOn') else x end),'[]')
      into period_items from jsonb_array_elements(v_items) x
      left join jsonb_array_elements(coalesce(nullif(proof#>'{tennis,months}','null'::jsonb),'[]')) t on
        x->>'scope'='abono_tenis' and t->>'month'=left(x->>'dueOn',7)
      where x->>'scope'='cuota_social' or t->>'includedDueOn' is not null;
  end if;
  v_discount := round($now$);
  def:=pg_temp.colonia_edit(def,$was$or v_tennis_total<=0$was$,$now$or (v_tennis_total<=0 and (not mixed or v_social_capital<=0))$now$);
  def:=pg_temp.colonia_edit(def,$was$v_quote->>'chargeScope' is distinct from 'abono_tenis'$was$,$now$(not mixed and v_quote->>'chargeScope' is distinct from 'abono_tenis')$now$);
  def:=pg_temp.colonia_edit(def,$was$v_social_total+v_tennis_total-p_paid_amount$was$,$now$v_social_total+v_tennis_total+col_amount-p_paid_amount$now$);
  def:=pg_temp.colonia_edit(def,$was$if v_tennis_ledger is distinct from v_intent.meta->'tennisLedgerQuote' then$was$,$now$if v_tennis_ledger is distinct from (case when mixed then proof->'tennis' else v_intent.meta->'tennisLedgerQuote' end) then$now$);
  def:=pg_temp.colonia_edit(def,$was$from jsonb_array_elements(v_items) x
      order by 1$was$,$now$from jsonb_array_elements(period_items) x
      order by 1$now$);
  def:=pg_temp.colonia_edit(def,$was$from jsonb_array_elements(v_items) x where (x.value->>'dueOn')::date=v_date$was$,$now$from jsonb_array_elements(period_items) x where (x.value->>'dueOn')::date=v_date$now$);
  def:=pg_temp.colonia_edit(def,$was$case when v_tennis_only then public.mp_is_tennis_fee(type_label)$was$,$now$case when v_tennis_only or mixed then public.mp_is_tennis_fee(type_label)$now$);
  def:=pg_temp.colonia_edit(def,$was$  update public.journal_entries set status='posted'$was$,$now$  if mixed then perform app_private.mp_record_colonia_share(v_intent,v_entry_id); end if;
  update public.journal_entries set status='posted'$now$);
  def:=pg_temp.colonia_edit(def,$was$      'status','paid'
    ),$was$,$now$      'status','paid'
    ) || case when mixed then jsonb_build_object('coloniaAmount',col_amount,'coloniaQuote',proof->'colonia','coloniaStudent',proof->>'student',
      'periodDueOns',(select coalesce(jsonb_agg(x->>'dueOn'),'[]') from jsonb_array_elements(v_items) x where x->>'scope'='cuota_social'),
      'addonPeriodDueOns',(select coalesce(jsonb_agg(x->>'dueOn'),'[]') from jsonb_array_elements(v_items) x where x->>'scope'='abono_tenis')) else '{}'::jsonb end,$now$);
  def:=pg_temp.colonia_edit(def,$was$from jsonb_array_elements(v_items) x order by 1
    loop$was$,$now$from jsonb_array_elements(period_items) x order by 1
    loop$now$);
  def:=pg_temp.colonia_edit(def,$was$    values
      (v_member.id,-v_social_capital,'payment','mp-social:'||v_intent.id::text,'cuota_social'),
      (v_member.id,-v_tennis_total,'payment','mp-tenis:'||v_intent.id::text,'abono_tenis');$was$,$now$    select v_member.id, -part.capital,'payment',part.prefix||v_intent.id::text,part.scope
    from (values (v_social_capital,'mp-social:','cuota_social'),(v_tennis_total,'mp-tenis:','abono_tenis')) part(capital,prefix,scope)
    where part.capital>0;$now$);
  def:=pg_temp.colonia_edit(def,$was$from jsonb_array_elements(v_items) x
      where (x.value->>'dueOn')::date=v_date;$was$,$now$from jsonb_array_elements(period_items) x
      where (x.value->>'dueOn')::date=v_date;$now$);
  def:=pg_temp.colonia_edit(def,$was$v_receipt_no := 'MP-'||substr(v_intent.id::text,1,8);$was$,
    $now$v_receipt_no := 'MP-'||case when mixed then v_intent.id::text else substr(v_intent.id::text,1,8) end;$now$);
  execute def;

  if to_regprocedure('public.mp_intent_notify_ops_payment()') is not null then
    def:=pg_get_functiondef('public.mp_intent_notify_ops_payment()'::regprocedure);
    def:=pg_temp.colonia_edit(def,$was$v_subject := case when new.meta->>'chargeScope'='abono_tenis'$was$,
      $now$v_subject := case when new.meta->>'chargeScope'='cuenta_colonia' then 'Operación Mercado Pago · cuenta y Colonia acreditadas'
      when new.meta->>'chargeScope'='abono_tenis'$now$);
    execute def;
  end if;
end $integracion$;
drop function pg_temp.colonia_edit(text,text,text);


create function public.mp_colonia_receipt(p_intent uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare receipt jsonb;
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate') or public.colonia_has_cap('colonia.report'),false)
    then raise exception 'Sin permiso para reimprimir este comprobante.'; end if;
  select jsonb_build_object('member',jsonb_build_object('name',m.full_name,'memberId',m.member_number),
    'payment',jsonb_build_object('id',p.id,'paid_at',p.paid_at,'amount',p.amount,'method',p.method,'concept',p.concept,
      'receipt_number',p.receipt_number,'period_label',p.period_label,'meta',p.meta))
    into strict receipt from public.mp_intents i join public.member_payments p on p.id=(i.meta->>'member_payment_id')::uuid
      and p.member_id=i.member_id join public.members m on m.id=p.member_id
    where i.id=p_intent and i.kind='dues' and i.applied_at is not null and i.meta->>'chargeScope'='cuenta_colonia';
  return receipt;
end $$;
revoke all on function public.mp_colonia_receipt(uuid) from public,anon;
grant execute on function public.mp_colonia_receipt(uuid) to authenticated;
