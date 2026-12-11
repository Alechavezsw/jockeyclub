-- Débitos recurrentes: acreditar únicamente una obligación mensual completa
-- y verificable. Un approved sin destino seguro queda visible en Conciliación;
-- no se convierte en otro mes, un saldo a favor inventado ni un recibo ficticio.

create or replace function app_private.mp_subscription_insert_dates()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $fn$
declare i public.mp_intents; target uuid; paid date;
begin
  if tg_table_name='member_payments' then
    if coalesce(new.meta->>'mp_intent_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return new; end if;
    target:=(new.meta->>'mp_intent_id')::uuid;
  else
    if new.source_module is distinct from 'cuotas' then return new; end if;
    target:=new.source_id;
  end if;
  select * into i from public.mp_intents where id=target;
  if not found or nullif(i.meta->>'from_subscription','') is null then return new; end if;
  if coalesce(current_setting('jockey.mp_subscription_settlement',true),'')<>i.id::text
     or i.kind<>'dues' or i.meta->>'subscriptionSettlementVersion' is distinct from '1' then
    raise exception 'El débito recurrente necesita conciliación mensual validada.' using errcode='22023';
  end if;
  paid:=((i.meta->>'providerPaidAt')::timestamptz at time zone 'America/Argentina/Buenos_Aires')::date;
  if tg_table_name='member_payments' then
    if new.member_id is distinct from i.member_id or new.amount is distinct from i.amount then
      raise exception 'El recibo no coincide con el débito recurrente.' using errcode='22023';
    end if;
    new.paid_at:=paid;
    new.period_label:=to_char((i.meta->>'periodDueOn')::date,'MM/YYYY');
    new.meta:=coalesce(new.meta,'{}'::jsonb)||jsonb_build_object(
      'periodDueOns',jsonb_build_array(i.meta->>'periodDueOn'),
      'periodDueOn',i.meta->>'periodDueOn','providerPaidAt',i.meta->>'providerPaidAt',
      'providerDebitAt',i.meta->>'providerDebitAt','from_subscription',i.meta->>'from_subscription',
      'authorized_payment_id',i.meta->>'authorized_payment_id','subscriptionSettlementVersion','1');
  else
    new.entry_date:=paid;
    new.fiscal_period_id:=(i.meta->>'subscriptionFiscalPeriodId')::uuid;
  end if;
  return new;
end $fn$;
revoke all on function app_private.mp_subscription_insert_dates() from public,anon,authenticated;

drop trigger if exists mp_subscription_insert_dates on public.member_payments;
create trigger mp_subscription_insert_dates before insert on public.member_payments
for each row execute function app_private.mp_subscription_insert_dates();
drop trigger if exists mp_subscription_insert_dates on public.journal_entries;
create trigger mp_subscription_insert_dates before insert on public.journal_entries
for each row execute function app_private.mp_subscription_insert_dates();

create or replace function public.apply_mp_subscription_charge(
  p_intent_id uuid,p_provider_payment_id text,p_status text,p_paid_amount numeric,
  p_notifications boolean default true
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $fn$
declare
  i public.mp_intents; adhesion public.mp_intents; m public.members; dp public.member_dues_periods;
  reason text; detail text; provider text:=nullif(btrim(p_provider_payment_id),'');
  due date; debit_at timestamptz; paid_at timestamptz; paid_date date; fiscal uuid;
  n integer; total numeric; original numeric; collected numeric; ids text[];
  result jsonb; payment uuid; journal uuid; standing jsonb; conflict uuid;
  previous_context text:=coalesce(current_setting('jockey.mp_subscription_settlement',true),'');
begin
  select * into i from public.mp_intents where id=p_intent_id for update;
  if not found then raise exception 'Intent de débito inexistente.' using errcode='22023'; end if;
  if i.kind is distinct from 'dues' or coalesce(i.meta->>'from_subscription','') !~*
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or i.meta->>'channel' is distinct from 'subscription'
    or i.meta->>'chargeScope' is distinct from 'cuota_social' then
    raise exception 'La operación no es un débito mensual de cuota social.' using errcode='22023';
  end if;
  if i.applied_at is not null then return jsonb_build_object('ok',true,'already',true,'applied',false); end if;
  if lower(btrim(coalesce(p_status,'')))<>'approved' then
    return public.apply_mp_approved_payment(i.id,provider,p_status,p_paid_amount);
  end if;
  if i.meta->>'reconciliationState'='pending' then
    if coalesce(i.meta->>'providerPaymentId',i.provider_payment_id) is distinct from provider
      or coalesce(nullif(i.meta->>'providerPaidAmount','')::numeric,i.amount) is distinct from p_paid_amount then
      raise exception 'Otro pago aprobado no puede reemplazar el débito en conciliación.' using errcode='22023';
    end if;
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,
      'reason',i.meta->>'reconciliationReason','intentId',i.id);
  end if;
  -- El bloqueo por pago serializa también dos facturas distintas que traen el
  -- mismo payment_id. No se transfiere un vínculo histórico automáticamente.
  if provider is not null then
    perform pg_advisory_xact_lock(hashtextextended('mp-payment:'||provider,0));
    select id into conflict from public.mp_intents where id<>i.id and provider_payment_id=provider limit 1;
  end if;
  select * into adhesion from public.mp_intents where id=(i.meta->>'from_subscription')::uuid for update;
  select * into m from public.members where id=i.member_id for update;
  if provider is null then reason:='missing_provider_payment';
  elsif conflict is not null then reason:='provider_payment_already_linked';
  elsif adhesion.id is null or adhesion.kind is distinct from 'subscription'
    or adhesion.member_id is distinct from i.member_id
    or nullif(i.preapproval_id,'') is null or adhesion.preapproval_id is distinct from i.preapproval_id then reason:='subscription_identity_mismatch';
  elsif adhesion.status not in ('authorized','approved') then reason:='subscription_not_authorized';
  elsif m.id is null or m.status is distinct from 'active'
    or public.member_is_operational(m,public.club_today()) is not true then reason:='member_not_operational';
  elsif nullif(btrim(m.meta->>'familyPrincipalNumber'),'') is not null
    and btrim(m.meta->>'familyPrincipalNumber') is distinct from btrim(m.member_number) then reason:='member_not_billing_holder';
  elsif public.member_id_is_dues_exempt(m.id) then reason:='member_dues_exempt';
  elsif upper(coalesce(i.currency,''))<>'ARS' or p_paid_amount is null or p_paid_amount<=0
    or p_paid_amount<>round(p_paid_amount,2) or i.amount is distinct from p_paid_amount
    or adhesion.amount is distinct from p_paid_amount then reason:='subscription_amount_mismatch';
  elsif coalesce(nullif(i.meta->>'discount','')::numeric,0)<>0 then reason:='subscription_discount_not_allowed';
  elsif nullif(i.meta->>'subscriptionSettlementIssue','') is not null then reason:=i.meta->>'subscriptionSettlementIssue';
  end if;
  if reason is null then
    begin
      if coalesce(i.meta->>'periodDueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-(10|18)$'
        or coalesce(i.meta->>'providerDebitAt','')='' or coalesce(i.meta->>'providerPaidAt','')
          !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$' then
        reason:='missing_or_invalid_provider_dates';
      else
        due:=(i.meta->>'periodDueOn')::date;
        paid_at:=(i.meta->>'providerPaidAt')::timestamptz;
        debit_at:=case when (i.meta->>'providerDebitAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          then ((i.meta->>'providerDebitAt')||'T12:00:00-03:00')::timestamptz
          else (i.meta->>'providerDebitAt')::timestamptz end;
        paid_date:=(paid_at at time zone 'America/Argentina/Buenos_Aires')::date;
        if date_trunc('month',debit_at at time zone 'America/Argentina/Buenos_Aires')<>date_trunc('month',due)
          then reason:='invoice_period_changed';
        elsif due<=date '1900-01-10' or paid_date>public.club_today()
          or date_trunc('month',due)>date_trunc('month',paid_date)
          or date_trunc('month',due)>date_trunc('month',public.club_today()) then reason:='provider_dates_out_of_range'; end if;
      end if;
    exception when invalid_datetime_format or datetime_field_overflow then reason:='missing_or_invalid_provider_dates'; end;
  end if;
  if reason is null then
    perform 1 from public.member_dues_periods where member_id=m.id order by due_on for update;
    perform 1 from public.fee_ledger_lines where member_number=m.member_number order by id for update;
    if public.member_social_month_fully_covered(m.id,to_char(due,'YYYY-MM')) then reason:='period_already_covered';
    elsif public.cobro_due_is_frozen(m.id,due) or app_private.reinstatement_period_financed(m.id,due)
      or app_private.reinstatement_remaining(m.id)>0.009 then reason:='period_in_agreement';
    else
      select count(*) into n from public.member_dues_periods where member_id=m.id and date_trunc('month',due_on)=date_trunc('month',due);
      if n<>1 then reason:='missing_or_ambiguous_monthly_obligation';
      else
        select * into dp from public.member_dues_periods where member_id=m.id and date_trunc('month',due_on)=date_trunc('month',due);
        due:=dp.due_on;
        if public.cobro_due_is_frozen(m.id,due) or app_private.reinstatement_period_financed(m.id,due)
          then reason:='period_in_agreement';
        elsif dp.capital_open<=0 or dp.capital_open is distinct from p_paid_amount or dp.capital is distinct from dp.capital_open
          then reason:='period_partial_or_amount_changed';
        elsif exists(select 1 from public.dues_imputations x join public.member_payments p on p.id=x.payment_id
          where x.member_id=m.id and x.due_on=due and x.voided_at is null and x.capital>0.009
            and nullif(p.meta->>'voidedAt','') is null and coalesce(p.meta->>'status','paid') not in ('void','cancelled'))
          then reason:='period_has_prior_payment';
        elsif exists(select 1 from public.member_dues_periods where member_id=m.id and due_on<>due and capital_open>0.009)
          then reason:='other_open_periods';
        elsif m.outstanding_balance is distinct from p_paid_amount or public.member_dues_balance(m.id) is distinct from p_paid_amount
          then reason:='balance_requires_reconciliation';
        end if;
      end if;
    end if;
  end if;
  if reason is null then
    select count(*),coalesce(sum(l.pending),0),coalesce(sum(l.amount),0),coalesce(sum(l.collected),0),array_agg(l.id order by l.id)
      into n,total,original,collected,ids from public.fee_ledger_lines l
      where l.member_number=m.member_number and date_trunc('month',l.line_date)=date_trunc('month',due)
        and app_private.caja_social_fee(l);
    if n=0 or total is distinct from p_paid_amount or original is distinct from p_paid_amount or collected<>0
      then reason:='auxiliary_partial_or_unreconciled';
    elsif exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number
      and abs(coalesce(l.pending,0))>0.009 and not (l.id=any(ids))) then reason:='other_auxiliary_obligations';
    elsif exists(select 1 from public.fee_ledger_lines l where l.id=any(ids) and (l.pending<0 or l.collected<>0))
      then reason:='auxiliary_partial_or_unreconciled';
    end if;
  end if;
  if reason is null then
    select count(*),(array_agg(id))[1] into n,fiscal from public.fiscal_periods
      where paid_date between starts_on and ends_on and is_closed=false;
    if n<>1 then reason:='payment_fiscal_period_unavailable'; end if;
  end if;
  -- La decisión proviene del parámetro de servicio, nunca de un flag heredado
  -- del intent. El contexto sólo está presente mientras este wrapper aplica.
  update public.mp_intents set meta=meta||jsonb_build_object('suppressPaymentNotifications',not coalesce(p_notifications,true),
    'subscriptionNotificationPolicy',jsonb_build_object('requestedAt',now(),'source','service_reconciliation',
      'notifications',coalesce(p_notifications,true))) where id=i.id;
  if reason is null then
    begin
      update public.mp_intents set meta=meta||jsonb_build_object(
        'periodDueOn',due,'subscriptionSettlementVersion','1','subscriptionFiscalPeriodId',fiscal,
        'schedule',jsonb_build_array(jsonb_build_object('dueOn',due,'capital',p_paid_amount,'lateBase',0))) where id=i.id;
      perform set_config('jockey.mp_subscription_settlement',i.id::text,true);
      result:=public.apply_mp_approved_payment(i.id,provider,'approved',p_paid_amount);
      if coalesce((result->>'reconciliationPending')::boolean,false) then
        perform set_config('jockey.mp_subscription_settlement',previous_context,true);
        return result;
      end if;
      if not coalesce((result->>'applied')::boolean,false) then raise exception 'El liquidador no acreditó el débito validado.'; end if;
      select p.id,p.journal_entry_id into strict payment,journal from public.member_payments p
        where p.member_id=m.id and p.meta->>'mp_intent_id'=i.id::text;
      select count(*) into n from public.dues_imputations where payment_id=payment and voided_at is null;
      if n<>1 or not exists(select 1 from public.dues_imputations where payment_id=payment and member_id=m.id
        and due_on=due and capital=p_paid_amount and surcharge=0 and capital_open=0 and voided_at is null)
        or public.member_dues_balance(m.id)<>0 then
        raise exception 'La imputación no cerró exclusivamente el mes facturado.';
      end if;
      if not exists(select 1 from public.journal_entries where id=journal and source_id=i.id and status='posted'
        and entry_date=paid_date and fiscal_period_id=fiscal)
        or not exists(select 1 from public.journal_lines where journal_entry_id=journal
          group by journal_entry_id having sum(debit)=p_paid_amount and sum(credit)=p_paid_amount)
        or not exists(select 1 from public.member_payments p where p.id=payment and p.amount=p_paid_amount
          and p.paid_at=paid_date and p.period_label=to_char(due,'MM/YYYY')) then
        raise exception 'El asiento o recibo no coincide con el cobro verificado.';
      end if;
      update public.fee_ledger_lines l set collected=coalesce(l.collected,0)+l.pending,pending=0,
        collected_at=paid_date,collected_at_label=to_char(paid_date,'DD/MM/YYYY') where l.id=any(ids);
      -- El liquidador antiguo usa current_date para la proyección. Recalcularla
      -- desde los meses efectivamente cubiertos, sin alterar recibos protegidos.
      update public.members set next_due_date=m.next_due_date,
        meta=meta||jsonb_build_object('lastPaymentDate',greatest(paid_date,
          coalesce(nullif(m.meta->>'lastPaymentDate','')::date,paid_date))) where id=m.id;
      standing:=public.member_social_standing(m.id);
      update public.members set next_due_date=(standing->>'nextDue')::date,
        overdue_since=(standing->>'overdueSince')::date where id=m.id;
      update public.mp_intents set meta=meta||jsonb_build_object('subscriptionSettlementState','applied',
        'subscriptionPeriodDueOn',due,'subscriptionLedgerIds',to_jsonb(ids),'providerPaidAt',paid_at) where id=i.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values
        ('mp.subscription_charge_applied','mp_intents',i.id,jsonb_build_object('memberId',m.id,'subscriptionId',adhesion.id,
          'authorizedPaymentId',i.meta->>'authorized_payment_id','providerPaymentId',provider,'periodDueOn',due,
          'paidAt',paid_at,'amount',p_paid_amount,'paymentId',payment,'journalId',journal,'ledgerIds',to_jsonb(ids),
          'notifications',coalesce(p_notifications,true)));
      perform set_config('jockey.mp_subscription_settlement',previous_context,true);
      return result||jsonb_build_object('periodDueOn',due,'paidAt',paid_at);
    exception when others then
      -- Todo asiento/recibo/imputación del subbloque se revierte juntos. El
      -- approved verificado permanece registrado abajo para revisión humana.
      get stacked diagnostics detail=message_text;
      reason:='monthly_settlement_guard';
    end;
  end if;
  perform set_config('jockey.mp_subscription_settlement',previous_context,true);
  update public.mp_intents set status='approved',
    provider_payment_id=case when conflict is null then provider else provider_payment_id end,
    meta=meta||jsonb_build_object('reconciliationState','pending','reconciliationReason',reason,
      'reconciliationDetail',detail,'reconciliationRequestedAt',now(),'providerPaymentId',provider,
      'providerPaidAmount',p_paid_amount,'subscriptionSettlementState','review',
      'providerOwnershipConflict',conflict,'approvedWithoutApplication',true),updated_at=now() where id=i.id;
  insert into public.audit_logs(action,entity_type,entity_id,payload) values
    ('mp.subscription_charge_reconciliation_pending','mp_intents',i.id,jsonb_build_object('memberId',i.member_id,
      'subscriptionId',i.meta->>'from_subscription','providerPaymentId',provider,'amount',p_paid_amount,
      'periodDueOn',due,'reason',reason,'detail',detail,'providerOwnershipConflict',conflict,
      'notifications',coalesce(p_notifications,true)));
  return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intentId',i.id,'reason',reason);
end $fn$;
revoke all on function public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean) from public,anon,authenticated;
grant execute on function public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean) to service_role;
comment on function public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean) is
  'Débito MP verificado: mes exacto, fecha real, dos libros y recibo/asiento atómicos; los conflictos permanecen approved en Conciliación.';
