-- Ejecutar exclusivamente en Connect Lab rkvjhezmkluimwoazpzo después de
-- 20261211133000 y 20261211133100. Todos los datos nuevos son ficticios.
-- Nunca usar este archivo contra producción. El marcador se comprueba antes
-- de cualquier escritura o claim sintético; ROLLBACK conserva la base intacta.
begin;
do $smoke$
declare
  mid uuid:=gen_random_uuid(); covered_mid uuid:=gen_random_uuid();
  subscription uuid:=gen_random_uuid(); covered_subscription uuid:=gen_random_uuid();
  charge uuid:=gen_random_uuid(); covered_charge uuid:=gen_random_uuid();
  num text:='LABSUB-'||replace(gen_random_uuid()::text,'-','');
  covered_num text:='LABSUB-'||replace(gen_random_uuid()::text,'-','');
  account text:='lab-subscription-'||gen_random_uuid()::text;
  due date:=(date_trunc('month',public.club_today())+interval '9 days')::date;
  paid timestamptz:=now(); result jsonb; n integer; payment uuid;
  before_messages bigint; before_jobs bigint;
begin
  if not exists(select 1 from app_private.connect_lab_environment
    where singleton and project_ref='rkvjhezmkluimwoazpzo'
      and mode='sql_ui_synthetic_external_calls_blocked' and sync_status='ready_for_sql_ui_tests') then
    raise exception 'Smoke permitido sólo en Connect Lab aislado y preparado.';
  end if;
  if to_regprocedure('public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean)') is null then
    raise exception 'Falta la migración de liquidación mensual.';
  end if;
  if position('jockey.mp_subscription_settlement' in pg_get_functiondef('public.mp_intent_notify_ops_payment()'::regprocedure))=0 then
    raise exception 'Falta la guarda de conciliación silenciosa.';
  end if;
  -- Identidad de servicio ficticia, local a esta transacción y sólo en Lab.
  perform set_config('request.jwt.claim.role','service_role',true);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  select count(*) into before_messages from public.messages;
  select count(*) into before_jobs from public.mp_receipt_jobs;

  insert into public.fee_ledger_accounts(id,name,source)
    values(account,'Cuota social ficticia · smoke suscripciones','lab_subscription_smoke');
  insert into public.members(id,member_number,full_name,tier,status,next_due_date,meta) values
    (mid,num,'FICTICIO · mensual exacto','socio_familiar','active',due,'{"labFixture":"subscription_exact_month"}'),
    (covered_mid,covered_num,'FICTICIO · mensual cubierto','socio_familiar','active',due,'{"labFixture":"subscription_exact_month"}');
  insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(mid,70000,'opening','lab-subscription-opening:'||mid,'cuota_social');
  insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values
    (mid,due,70000,70000,70000),(covered_mid,due,70000,0,0);
  insert into public.fee_ledger_lines(id,account_id,member_number,member_name,line_date,type_label,
    amount,collected,pending,source) values
    ('lab:'||mid,account,num,'FICTICIO · mensual exacto',date_trunc('month',due)::date,'Cuota (SOCIO FAMILIAR)',70000,0,70000,'lab_subscription_smoke'),
    ('lab:'||covered_mid,account,covered_num,'FICTICIO · mensual cubierto',date_trunc('month',due)::date,'Cuota (SOCIO FAMILIAR)',70000,70000,0,'lab_subscription_smoke');
  insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,preapproval_id,external_reference,concept) values
    (subscription,mid,num,'subscription','authorized',70000,'ARS','lab-pre:'||subscription,'lab-ref:'||subscription,'Adhesión ficticia'),
    (covered_subscription,covered_mid,covered_num,'subscription','authorized',70000,'ARS','lab-pre:'||covered_subscription,'lab-ref:'||covered_subscription,'Adhesión ficticia');
  insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,preapproval_id,external_reference,concept,meta) values
    (charge,mid,num,'dues','pending',70000,'ARS','lab-pre:'||subscription,'lab-ref:'||charge,'Cuota social · fixture',
      jsonb_build_object('from_subscription',subscription,'authorized_payment_id','lab-invoice:'||charge,
        'channel','subscription','chargeScope','cuota_social','periodDueOn',due,
        'providerDebitAt',due,'providerPaidAt',to_char(paid at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
    (covered_charge,covered_mid,covered_num,'dues','pending',70000,'ARS','lab-pre:'||covered_subscription,'lab-ref:'||covered_charge,'Cuota social · fixture',
      jsonb_build_object('from_subscription',covered_subscription,'authorized_payment_id','lab-invoice:'||covered_charge,
        'channel','subscription','chargeScope','cuota_social','periodDueOn',due,
        'providerDebitAt',due,'providerPaidAt',to_char(paid at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));

  result:=public.apply_mp_subscription_charge(charge,'lab-payment:'||charge,'approved',70000,false);
  if result->>'applied' is distinct from 'true' then
    raise exception 'No acreditó el mes exacto: %, detalle %',result,(select meta from public.mp_intents where id=charge);
  end if;
  result:=public.apply_mp_subscription_charge(charge,'lab-payment:'||charge,'approved',70000,false);
  if result->>'already' is distinct from 'true' then raise exception 'Falló la idempotencia: %',result; end if;
  select count(*) into n from public.member_payments where member_id=mid;
  if n<>1 then raise exception 'Se esperó un recibo: %',n; end if;
  select id into payment from public.member_payments where member_id=mid;
  if not exists(select 1 from public.member_payments p where p.id=payment and p.amount=70000
    and p.paid_at=public.club_today() and p.period_label=to_char(due,'MM/YYYY')) then
    raise exception 'Fecha/período/importe del recibo incorrectos.';
  end if;
  if public.member_dues_balance(mid)<>0 or (select outstanding_balance from public.members where id=mid)<>0
    or (select sum(pending) from public.fee_ledger_lines where member_number=num)<>0
    or (select sum(collected) from public.fee_ledger_lines where member_number=num)<>70000
    or (select capital_open from public.member_dues_periods where member_id=mid and due_on=due)<>0 then
    raise exception 'El cobro no cerró ambos libros y el mes exacto.';
  end if;
  select count(*) into n from public.dues_imputations where payment_id=payment and due_on=due
    and capital=70000 and surcharge=0 and voided_at is null;
  if n<>1 then raise exception 'Imputación incorrecta o recargo indebido.'; end if;
  select count(*) into n from public.journal_entries e where e.source_id=charge and e.status='posted'
    and e.entry_date=public.club_today() and exists(select 1 from public.journal_lines l
      where l.journal_entry_id=e.id group by l.journal_entry_id having sum(l.debit)=70000 and sum(l.credit)=70000);
  if n<>1 then raise exception 'No quedó un único asiento correcto y balanceado.'; end if;

  result:=public.apply_mp_subscription_charge(covered_charge,'lab-payment:'||covered_charge,'approved',70000,false);
  if result->>'reconciliationPending' is distinct from 'true' or result->>'reason' is distinct from 'period_already_covered' then
    raise exception 'Un mes cubierto no quedó en revisión: %',result;
  end if;
  if exists(select 1 from public.member_payments where member_id=covered_mid)
    or exists(select 1 from public.journal_entries where source_id=covered_charge)
    or public.member_dues_balance(covered_mid)<>0
    or not exists(select 1 from public.mp_intents where id=covered_charge and status='approved' and applied_at is null
      and meta->>'reconciliationState'='pending' and provider_payment_id='lab-payment:'||covered_charge) then
    raise exception 'El conflicto alteró libros o perdió el approved.';
  end if;
  if (select count(*) from public.messages)<>before_messages or (select count(*) from public.mp_receipt_jobs)<>before_jobs then
    raise exception 'La conciliación silenciosa generó mensajes o trabajos de recibo.';
  end if;
  if coalesce(current_setting('jockey.mp_subscription_settlement',true),'')<>'' then
    raise exception 'El wrapper no restauró su contexto.';
  end if;
end $smoke$;
rollback;
select 'passed; fixtures rolled back; no messages or receipt jobs' as subscription_smoke;
