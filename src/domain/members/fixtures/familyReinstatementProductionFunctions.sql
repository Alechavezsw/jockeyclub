-- Definiciones de funciones vigentes, sin datos ni identidades. Solo fixture local PostgreSQL.
CREATE OR REPLACE FUNCTION public.can_operate_inactive_reinstatement()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_role() in ('admin', 'superadmin')
    or public.user_has_role('admin')
    or public.user_has_role('superadmin')
    or public.has_capability('members.reinstatement');
$function$
;

CREATE OR REPLACE FUNCTION public.apply_mp_approved_payment(p_intent_id uuid, p_provider_payment_id text, p_status text, p_paid_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_intent public.mp_intents%rowtype;
  v_member public.members%rowtype;
  v_status text;
  v_amount numeric(14, 2);
  v_remaining numeric(14, 2);
  v_bank uuid;
  v_income uuid;
  v_period uuid;
  v_entry uuid;
  v_payment uuid;
  v_access uuid;
  v_reservation uuid;
  v_concept text;
  v_due date;
  v_is_facility boolean;
  v_source_module text;
  v_booking jsonb;
  v_facility text;
  v_date date;
  v_slot text;
  v_discount numeric(14, 2) := 0;
  v_cover numeric(14, 2);
  v_discount_account uuid;
begin
  v_status := lower(coalesce(nullif(btrim(p_status), ''), 'pending'));

  select * into v_intent
  from public.mp_intents
  where id = p_intent_id
  for update;

  if v_intent.id is null then
    raise exception 'No está el cobro de Mercado Pago.';
  end if;

  if v_intent.applied_at is not null then
    return jsonb_build_object('ok', true, 'already', true, 'intent_id', v_intent.id);
  end if;

  -- Un pago recibido en revisión conserva su identidad aunque lleguen avisos atrasados.
  if v_intent.meta->>'reconciliationState'='pending' then
    if v_status='approved' and round(p_paid_amount,2) is distinct from v_intent.amount then
      raise exception 'Importe acreditado no coincide con el cobro en conciliación.';
    end if;
    if v_status='approved' and v_intent.provider_payment_id is distinct from p_provider_payment_id then
      raise exception 'La intención ya tiene otro pago aprobado en conciliación.';
    end if;
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
  end if;

  if nullif(btrim(p_provider_payment_id), '') is not null then
    if exists (
      select 1 from public.mp_intents o
      where o.provider_payment_id = btrim(p_provider_payment_id)
        and o.id <> v_intent.id
        and (o.applied_at is not null or o.meta->>'reconciliationState'='pending')
    ) then
      return jsonb_build_object(
        'ok', true,
        'already', true,
        'reason', 'provider_payment_taken',
        'intent_id', v_intent.id
      );
    end if;
  end if;

  update public.mp_intents
  set status = case
        when v_status in ('approved', 'authorized', 'rejected', 'cancelled', 'in_process', 'pending')
          then v_status
        else status
      end,
      provider_payment_id = coalesce(nullif(p_provider_payment_id, ''), provider_payment_id),
      updated_at = now()
  where id = v_intent.id;

  if v_status <> 'approved' then
    return jsonb_build_object('ok', true, 'applied', false, 'status', v_status);
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and lower(coalesce(v_intent.concept, '') || ' ' || coalesce(v_intent.meta->>'chargeScope', ''))
         ~* '(abono[_ -]*tenis|(^|[^a-z])tenis([^a-z]|$))'
     and not (
       v_intent.kind='dues'
       and v_intent.meta->>'chargeScope' in ('social_tenis','abono_tenis','cuenta_colonia','cuenta_pileta')
       and v_intent.meta->>'combinedQuoteValidated'='true'
     ) then
    raise exception 'El cobro de tenis no se imputa como cuota social.';
  end if;

  if nullif(btrim(coalesce(v_intent.meta->>'from_subscription', '')), '') is not null then
    declare
      v_sub_member uuid;
      v_sub_pre text;
    begin
      select s.member_id, s.preapproval_id into v_sub_member, v_sub_pre
      from public.mp_intents s
      where s.id = (v_intent.meta->>'from_subscription')::uuid
        and s.kind = 'subscription';
      if v_sub_member is null
         or v_sub_member is distinct from v_intent.member_id
         or coalesce(v_intent.preapproval_id, '') <> coalesce(v_sub_pre, '') then
        raise exception 'El débito no corresponde al socio de la suscripción.';
      end if;
    end;
  end if;

  if upper(coalesce(btrim(v_intent.currency), '')) <> 'ARS' then
    raise exception 'Moneda de Mercado Pago inválida';
  end if;

  v_amount := round(coalesce(p_paid_amount, 0), 2);
  if v_amount <= 0 then
    raise exception 'Importe de Mercado Pago inválido.';
  end if;
  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;

  -- recovery_mp_approved_v1: preservar la acreditación y derivar a conciliación.
  if v_intent.kind in ('dues','subscription') and v_intent.member_id is not null then
    select * into v_member from public.members where id=v_intent.member_id for update;
    if found and app_private.social_recovery_approved_conflict(v_member.meta,v_intent.kind,v_intent.meta,v_member.id) then
      update public.mp_intents set meta=coalesce(meta,'{}'::jsonb)||jsonb_build_object(
        'reconciliationState','pending','reconciliationReason','Período social en recuperación; verificar destino de pago acreditado',
        'socialRecoveryConflict',true,'reconciliationAt',now())
      where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload)
      values('mp_social_recovery_reconciliation_pending','mp_intents',v_intent.id,jsonb_build_object(
        'providerPaymentId',p_provider_payment_id,'amount',v_amount,'member',v_intent.member_number,'currency','ARS'));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end if;
  end if;

  if v_intent.kind='pool' and (v_intent.meta ? 'poolQuote' or
    (nullif(btrim(v_intent.meta->>'guestName'),'') is null and v_intent.concept ilike '%temporada%')) then
    perform id from public.members where id=v_intent.member_id for update;
    begin
      if not (v_intent.meta ? 'poolQuote') then
        raise exception 'QR de temporada anterior al desglose por beneficiario. Verificá el destino del pago.' using errcode='JC001';
      end if;
      if public.mp_pool_checkout_quote(v_intent.member_id,array(select jsonb_array_elements_text(v_intent.meta->'poolNumbers')))
          is distinct from v_intent.meta->'poolQuote' or (v_intent.meta#>>'{poolQuote,amount}')::numeric is distinct from v_amount then
        raise exception 'Cambió el derecho de pileta desde la emisión.' using errcode='JC001';
      end if;
    exception when sqlstate 'JC001' then
      update public.mp_intents set meta=meta||jsonb_build_object('reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values('mp_pool_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;
  -- MP_COMBINED_ATOMIC_V1: el cargo aprobado se aplica íntegramente en un solo commit.
  -- No entra al imputador social genérico, que no distingue cuota y tenis.
  -- MP_TENNIS_ONLY_V1
  if v_intent.kind='dues'
     and coalesce(v_intent.meta->>'chargeScope','') in ('social_tenis','abono_tenis','cuenta_colonia','cuenta_pileta') then
    begin
      return app_private.apply_mp_combined_charge(v_intent.id,p_provider_payment_id,p_paid_amount);
    exception when sqlstate 'JC001' then
      -- El subbloque revierte hasta la última imputación antes de registrar el caso.
      update public.mp_intents
      set meta=meta || jsonb_build_object('reconciliationState','pending',
        'reconciliationReason',sqlerrm,'reconciliationAt',now())
      where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload)
      values ('mp_combined_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,
          'currency','ARS','member',v_intent.member_number,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;

  if v_intent.kind = 'colonia' then
    return public.colonia_apply_mp_intent(v_intent.id);
  end if;

  if v_intent.kind in ('booking','reservation') then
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
  v_discount := 0;
  if v_intent.kind in ('dues', 'subscription') then
    begin
      v_discount := round(coalesce(nullif(v_intent.meta->>'discount', ''), '0')::numeric, 2);
    exception when others then
      v_discount := 0;
    end;
    if v_discount < 0 then
      v_discount := 0;
    end if;
  end if;
  v_cover := round(v_amount + v_discount, 2);

  if v_intent.member_id is not null then
    select * into v_member from public.members where id = v_intent.member_id;
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and v_member.id is not null
     and public.member_is_dues_exempt(v_member) then
    update public.mp_intents
    set status = 'cancelled',
        updated_at = now(),
        meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('skipped', 'exempt')
    where id = v_intent.id;
    return jsonb_build_object('ok', true, 'applied', false, 'reason', 'exempt');
  end if;

  select id into v_bank
  from public.chart_of_accounts
  where is_active is true
    and (code = '1.1.08' or name = 'Mercado Pago' or code = '1.1.03' or name = 'Banco Macro')
  order by case
    when code = '1.1.08' or name = 'Mercado Pago' then 0
    when code = '1.1.03' or name = 'Banco Macro' then 1
    else 2
  end
  limit 1;

  v_is_facility := v_intent.kind in ('pool', 'booking', 'reservation');
  v_source_module := case
    when v_intent.kind = 'pool' then 'pileta'
    when v_intent.kind in ('booking', 'reservation') then 'reservas'
    else 'cuotas'
  end;

  if v_is_facility then
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.02' or name = 'Reservas e Instalaciones')
    order by case when code = '4.1.02' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(
      nullif(btrim(v_intent.concept), ''),
      case when v_intent.kind = 'pool' then 'Canon pileta · Mercado Pago' else 'Seña reserva · Mercado Pago' end
    ), 240);
  else
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.01' or name = 'Cuotas Sociales')
    order by case when code = '4.1.01' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(nullif(btrim(v_intent.concept), ''), 'Cuota social · Mercado Pago'), 240);
  end if;

  if v_bank is null or v_income is null then
    raise exception 'Faltan las cuentas Mercado Pago o de ingreso en el plan.';
  end if;

  select id into v_period
  from public.fiscal_periods
  where current_date between starts_on and ends_on
  order by starts_on desc
  limit 1;

  if v_period is null then
    select id into v_period
    from public.fiscal_periods
    order by starts_on desc
    limit 1;
  end if;

  if v_period is null then
    raise exception 'No hay ejercicio contable abierto.';
  end if;

  select id into v_entry
  from public.journal_entries
  where source_module = v_source_module
    and source_id = v_intent.id
  limit 1;

  if v_entry is null then
    insert into public.journal_entries (
      fiscal_period_id, entry_date, concept, status, source_module, source_id
    ) values (
      v_period,
      current_date,
      v_concept,
      'draft',
      v_source_module,
      v_intent.id
    )
    returning id into v_entry;

  if v_discount > 0 then
    select id into v_discount_account
    from public.chart_of_accounts
    where is_active is true and (code = '5.1.07' or name = 'Descuentos sobre cuotas')
    order by case when code = '5.1.07' then 0 else 1 end
    limit 1;
    if v_discount_account is null then
      raise exception 'Falta la cuenta Descuentos sobre cuotas.';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_discount_account, 2, v_discount, 0, left('Descuento · ' || coalesce(nullif(btrim(v_intent.meta->>'discountDetail'), ''), 'mostrador'), 240)),
      (v_entry, v_income, 3, 0, v_cover, v_concept);
  else
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_income, 2, 0, v_amount, v_concept);
  end if;

  update public.journal_entries
  set status = 'posted', posted_at = now()
  where id = v_entry;
  end if;

  if v_intent.kind='pool' and v_intent.meta ? 'poolQuote' then
    v_access:=app_private.mp_record_pool_passes(v_intent,v_entry);
  elsif v_intent.kind = 'pool' then
    select id into v_access
    from public.pool_accesses
    where meta->>'mp_intent_id' = v_intent.id::text
    limit 1;

    if v_access is null then
      insert into public.pool_accesses (
        access_date, kind, member_id, member_number, member_name,
        guest_name, host_member_number, payment_amount, payment_method,
        payment_concept, status, source, journal_entry_id, meta
      ) values (
        current_date,
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then 'guest' else 'member' end,
        v_intent.member_id,
        v_intent.member_number,
        v_member.full_name,
        nullif(v_intent.meta->>'guestName', ''),
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then v_intent.member_number else null end,
        v_amount,
        'mercadopago',
        v_concept,
        'active',
        'mercadopago',
        v_entry,
        jsonb_build_object('mp_intent_id', v_intent.id)
      )
      returning id into v_access;
    end if;
  elsif v_intent.kind in ('dues', 'subscription') and v_member.id is not null then
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label,
      receipt_number, journal_entry_id, meta
    ) values (
      v_member.id,
      v_amount,
      current_date,
      'mercadopago',
      v_concept,
      to_char(current_date, 'MM/YYYY'),
      'MP-' || substr(v_intent.id::text, 1, 8),
      v_entry,
      jsonb_build_object(
        'mp_intent_id', v_intent.id,
        'chargeScope', nullif(btrim(coalesce(v_intent.meta->>'chargeScope', '')), ''),
        'provider_payment_id', p_provider_payment_id,
        'discount', case when v_discount > 0 then v_discount else null end,
        'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(v_intent.meta->>'discountDetail', '')), '') else null end,
        'schedule', case when jsonb_typeof(v_intent.meta->'schedule') = 'array' then v_intent.meta->'schedule' else null end
      )
    )
    returning id into v_payment;

    if v_discount > 0 then
      declare
        v_open numeric(14, 2);
        v_extra numeric(14, 2);
      begin
        v_open := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
        v_extra := least(v_open, v_discount);
        if v_extra > 0.009 then
          insert into public.member_dues_entries (member_id, amount, kind, source)
          values (v_member.id, round(-v_extra, 2), 'payment', 'discount:' || v_payment::text)
          on conflict (source) where source <> '' do nothing;
        end if;
      end;
    end if;

    v_remaining := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
    if v_remaining <= 0.01 then
      v_due := public.mp_next_dues_date(greatest(coalesce(v_member.next_due_date, current_date), current_date));
      update public.members
      set outstanding_balance = 0,
          overdue_since = null,
          next_due_date = v_due,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    else
      update public.members
      set outstanding_balance = v_remaining,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    end if;

    if v_intent.kind = 'subscription' then
      update public.members
      set payment_method = 'debito',
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('mpAdhesion', 'authorized')
      where id = v_member.id;
    end if;
  end if;

  update public.mp_intents
  set status = 'approved',
      applied_at = now(),
      updated_at = now(),
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'journal_entry_id', v_entry,
        'member_payment_id', v_payment,
        'pool_access_id', v_access,
        'reservation_id', v_reservation
      )
  where id = v_intent.id;

  return jsonb_build_object(
    'ok', true,
    'applied', true,
    'intent_id', v_intent.id,
    'journal_entry_id', v_entry,
    'reservation_id', v_reservation
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.sync_own_dues_standing()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  m public.members%rowtype;
  v_stand jsonb;
  v_next date;
  v_overdue date;
  v_months int := 0;
  v_surcharge numeric := 0;
  v_outstanding numeric := 0;
  v_day int := 10;
  v_last date;
begin
  if auth.uid() is null then
    return null;
  end if;

  select * into m
  from public.members
  where profile_id = auth.uid()
  limit 1;

  if not found then
    return null;
  end if;

  v_outstanding := coalesce(m.outstanding_balance, 0);
  if public.member_is_amet_dues(m) then
    v_day := 18;
  end if;

  select max(p.paid_at)::date into v_last
  from public.member_payments p
  where p.member_id = m.id
    and coalesce(p.meta->>'status', '') not in ('void', 'anulled', 'cancelled');

  if public.member_is_dues_exempt(m) then
    return jsonb_build_object(
      'outstanding', 0,
      'monthsBehind', 0,
      'nextDue', null,
      'overdueSince', null,
      'lastPaymentDate', m.meta->>'lastPaymentDate',
      'monthly', 0,
      'surcharge', 0,
      'payable', 0,
      'dueDay', v_day
    );
  end if;

  v_stand := public.member_social_standing(m.id);
  if coalesce((v_stand->>'hold')::boolean, false) then
    return jsonb_build_object(
      'outstanding', v_outstanding,
      'monthsBehind', 0,
      'nextDue', m.next_due_date,
      'overdueSince', m.overdue_since,
      'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
      'monthly', 0,
      'surcharge', 0,
      'payable', v_outstanding,
      'dueDay', v_day
    );
  end if;

  v_next := (v_stand->>'nextDue')::date;
  v_overdue := nullif(v_stand->>'overdueSince', '')::date;
  v_months := coalesce((v_stand->>'monthsBehind')::int, 0);

  if not public.member_is_amet_dues(m) and v_months > 0 then
    select coalesce(sum(round(p.late_base * 0.10, 2)), 0)
      into v_surcharge
    from public.member_dues_periods p
    where p.member_id = m.id
      and p.capital_open > 0.009
      and p.due_on > date '1900-01-10'
      and p.due_on < public.club_today()
      and not exists (
        select 1
        from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
        where fp.member_id = m.id
          and fp.due_on = p.due_on
          and fa.status = 'active'
      );
  end if;

  update public.members
  set next_due_date = v_next,
      overdue_since = v_overdue,
      updated_at = now()
  where id = m.id
    and (
      next_due_date is distinct from v_next
      or overdue_since is distinct from v_overdue
    );

  return jsonb_build_object(
    'outstanding', v_outstanding,
    'monthsBehind', v_months,
    'nextDue', v_next,
    'overdueSince', v_overdue,
    'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
    'monthly', 0,
    'surcharge', coalesce(v_surcharge, 0),
    'payable', round(v_outstanding + coalesce(v_surcharge, 0), 2),
    'dueDay', v_day
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.assert_social_recovery_checkout(p_member_id uuid, p_items jsonb, p_subscription boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  item jsonb;
  d date;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select * into strict m from public.members where id=p_member_id;
  if not app_private.social_recovery_tracked(m.meta) then return; end if;
  if p_subscription and app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
    raise exception 'La cuota social todavía está en recuperación.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then
    if app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
      raise exception 'Seleccioná obligaciones sociales registradas, no un nuevo adelanto.';
    end if;
    return;
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if coalesce(item->>'scope','cuota_social') <> 'cuota_social' then continue; end if;
    d := (item->>'dueOn')::date;
    if app_private.social_recovery_period_blocked(m.meta,d)
      and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=d and g.capital>0.009) then
      raise exception 'El período seleccionado no está habilitado para nueva cuota social.';
    end if;
  end loop;
end;
$function$

;

CREATE OR REPLACE FUNCTION public.cobro_assert_due_ons_collectable(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb DEFAULT '{}'::jsonb, p_importe numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_open numeric;
  v_uncovered numeric;
  v_sched_cap numeric;
  v_clear_budget jsonb := '{}'::jsonb;
  v_unc jsonb;
  v_meta jsonb;
  v_has_open_row boolean;
  v_other_open int;
  v_sum_uncovered numeric := 0;
  v_sum_sched numeric := 0;
  v_sum_advance numeric := 0;
  v_adelanto boolean := false;
  v_clear_covers boolean;
  v_effective jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_imputed numeric;
  v_allow_unallocated boolean := false;
  v_uncovered_open int := 0;
begin
  if p_member_id is null then
    return;
  end if;

  -- Nunca confiar en concept/concepto/chargeScope del cliente para saltear controles.
  -- Solo modos explícitos de servidor (método / paymentMode / kind) habilitan cobro
  -- sin períodos cuando no hay deuda exigible abierta.
  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  v_allow_unallocated :=
    lower(coalesce(p_periodos->>'method', p_periodos->>'medio', '')) in ('a_cuenta', 'on_account')
    or lower(coalesce(p_periodos->>'paymentMode', '')) in (
      'a_cuenta', 'on_account', 'unallocated', 'unallocated_credit'
    )
    or lower(coalesce(p_periodos->>'kind', '')) in (
      'pago_a_cuenta', 'a_cuenta', 'on_account'
    );

  select coalesce(meta, '{}'::jsonb) into v_meta
  from public.members
  where id = p_member_id;

  -- Períodos efectivos: dueOns → schedule → filas abiertas con capital_open > 0.
  if jsonb_typeof(p_due_ons) = 'array' and jsonb_array_length(p_due_ons) > 0 then
    v_effective := p_due_ons;
  elsif jsonb_typeof(coalesce(p_periodos->'schedule', 'null'::jsonb)) = 'array'
        and jsonb_array_length(p_periodos->'schedule') > 0 then
    select coalesce(jsonb_agg(to_jsonb(left(coalesce(s.value->>'dueOn', ''), 10))), '[]'::jsonb)
      into v_effective
    from jsonb_array_elements(p_periodos->'schedule') s
    where length(left(coalesce(s.value->>'dueOn', ''), 10)) = 10;
  else
    select coalesce(
      jsonb_agg(to_jsonb(to_char(dp.due_on, 'YYYY-MM-DD')) order by dp.due_on),
      '[]'::jsonb
    )
      into v_effective
    from public.member_dues_periods dp
    where dp.member_id = p_member_id
      and coalesce(dp.capital_open, 0) > 0.01
      and dp.due_on > date '1900-01-10';
  end if;

  if jsonb_typeof(v_effective) is distinct from 'array'
     or jsonb_array_length(v_effective) = 0 then
    if v_adelanto then
      raise exception
        'Anticipo ambiguo: indique dueOns o schedule del período a adelantar.';
    end if;

    if round(coalesce(p_importe, 0), 2) > 0.01 then
      if not v_allow_unallocated then
        raise exception
          'Cobro ambiguo: indique dueOns o schedule. El concepto no autoriza omitir períodos.';
      end if;
      -- Pago a cuenta sin períodos: solo si no hay capital exigible abierto.
      select count(*)::int
        into v_uncovered_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and coalesce(dp.capital_open, 0) > 0.01
        and dp.due_on > date '1900-01-10'
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;
      if coalesce(v_uncovered_open, 0) > 0 then
        raise exception
          'Hay deuda exigible abierta; indique dueOns o schedule para imputar el cobro.';
      end if;
    end if;
    return;
  end if;

  for v_item in select value from jsonb_array_elements(v_effective)
  loop
    begin
      v_due_text := left(coalesce(
        v_item->>'dueOn',
        v_item->>'date',
        trim(both '"' from v_item::text)
      ), 10);
      v_due := v_due_text::date;
    exception when others then
      raise exception 'Período de cobro inválido.';
    end;

    if v_due <= date '1900-01-10' then
      continue;
    end if;
    if v_due_text = any (v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_due_text);

    select coalesce(capital_open, 0)
      into v_open
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on = v_due;
    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);
    -- recovery_collection_v1: permite deuda registrada; no un mes nuevo durante recuperación.
    if app_private.social_recovery_period_blocked(v_meta,v_due) and v_open <= 0.009
      and not exists(select 1 from public.members m cross join lateral app_private.gate_social_periods(m) g
        where m.id=p_member_id and g.due_on=v_due and g.capital>0.009) then
      raise exception 'Ese período no está habilitado para generar cuota social. Seleccioná deuda existente o pago a cuenta.';
    end if;

    -- Totalmente saldado (evidencia + sin remanente): rechazar.
    if v_open > 0.009
       and lower(coalesce(p_periodos->>'chargeScope','social')) not in ('abono_tenis','tenis','addon')
       and public.member_social_month_fully_covered(p_member_id,to_char(v_due,'YYYY-MM')) then
      raise exception 'La cuota social de ese mes ya está cubierta.';
    end if;
    if public.cobro_due_already_paid(p_member_id, v_due) then
      raise exception
        'Ese período ya está pago y no se puede volver a cobrar.';
    end if;
    perform public.cobro_reject_settled_tennis(
      p_member_id,
      v_due,
      coalesce((
        select round(coalesce(sum(coalesce(nullif(s.value->>'capital', '')::numeric, 0)), 0), 2)
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0),
      p_importe
    );

    -- Clear admin que cubre el due aunque no haya fila abierta.
    select exists (
      select 1
      from public.cobro_admin_clear_rows(v_meta) c
      where public.cobro_clear_covers_due(v_due, c.due_on, c.through_due, c.period_due_ons)
    ) into v_clear_covers;

    if v_has_open_row then
      if v_open <= 0.01 then
        raise exception
          'Ese período ya está pago o cerrado y no se puede volver a cobrar.';
      end if;

      v_unc := public.cobro_due_uncovered_capital(p_member_id, v_due, v_clear_budget);
      v_uncovered := round(coalesce((v_unc->>'uncovered')::numeric, 0), 2);
      v_clear_budget := coalesce(v_unc->'budget', v_clear_budget);
      if v_uncovered <= 0.01 then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;

      -- Capital ya imputado: el schedule no puede pedir más que remanente (ni la cuota entera).
      select round(coalesce(sum(coalesce(i.capital, 0)), 0), 2)
        into v_imputed
      from public.dues_imputations i
      join public.member_payments p on p.id = i.payment_id
      where i.member_id = p_member_id
        and i.due_on = v_due
        and i.voided_at is null
        and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled');

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);

      if v_sched_cap > v_uncovered + 0.01 then
        raise exception
          'El capital pedido (%) supera el exigible (%) del período.',
          v_sched_cap, v_uncovered;
      end if;
      -- Defensa extra: si piden capital >= (open + ya imputado) = cuota completa tras parcial → no.
      if v_imputed > 0.01
         and v_sched_cap > 0.01
         and v_sched_cap > v_open + 0.01 then
        raise exception
          'El capital pedido (%) supera el remanente abierto (%) del período.',
          v_sched_cap, v_open;
      end if;

      v_sum_uncovered := round(v_sum_uncovered + v_uncovered, 2);
      if v_sched_cap > 0.01 then
        v_sum_sched := round(v_sum_sched + v_sched_cap, 2);
      else
        v_sum_sched := round(v_sum_sched + v_uncovered, 2);
      end if;
    else
      -- Sin fila abierta: solo adelanto de mes nuevo (no clear, no pago, no sustituir).
      if v_clear_covers then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;
      if public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM')) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;

      select count(*)::int
        into v_other_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and dp.capital_open > 0.01
        and dp.due_on > date '1900-01-10'
        and dp.due_on is distinct from v_due
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);
      if date_trunc('month', v_due) > date_trunc('month', (timezone('America/Argentina/San_Juan', now()))::date) then
        if v_sched_cap <= 0.01 then
          raise exception 'Adelanto de cuota social: indique el capital del mes.';
        end if;
        v_sum_advance := round(v_sum_advance + v_sched_cap, 2);
      elsif exists (
        select 1
        from public.member_dues_periods dp
        where dp.member_id = p_member_id
          and dp.capital_open > 0.01
          and dp.due_on > date '1900-01-10'
          and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
      ) then
        if not exists (
          select 1
          from unnest(v_seen) s
          where left(s, 7) = to_char(v_due, 'YYYY-MM')
            and s is distinct from v_due_text
        ) then
          v_sum_uncovered := round(v_sum_uncovered + coalesce((
            select sum(round(dp.capital_open, 2))
            from public.member_dues_periods dp
            where dp.member_id = p_member_id
              and dp.capital_open > 0.01
              and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
          ), 0), 2);
        end if;
      elsif coalesce(v_other_open, 0) > 0 and not v_adelanto then
        raise exception
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';
      elsif coalesce(v_other_open, 0) > 0 and v_adelanto then
        raise exception
          'Hay deuda exigible abierta; no se registra adelanto de otro período.';
      end if;
    end if;
  end loop;

  perform public.cobro_reject_frozen_manipulation(p_member_id, v_seen, p_periodos, p_importe);
  -- Tope de importe: no cobrar más que el capital exigible (+10 % mora máx.).
  if (v_sum_uncovered > 0.01 or v_sum_advance > 0.01) and p_importe is not null then
    declare
      v_allowed numeric;
    begin
      v_allowed := case
        when v_sum_sched > 0.01 then least(v_sum_sched, v_sum_uncovered)
        else v_sum_uncovered
      end;
      v_allowed := round(v_allowed * 1.10, 2) + v_sum_advance;
      if round(p_importe, 2) > v_allowed + 0.01 then
        raise exception
          'El importe supera el capital exigible de los períodos solicitados.';
      end if;
    end;
  end if;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.impute_dues_account_payment(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date, p_skip_surcharge boolean DEFAULT false)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_old numeric;
  v_left numeric;
  v_sched numeric := 0;
  v_open numeric := 0;
  v_item jsonb;
  v_due_text text;
  v_due date;
  v_cap numeric;
  v_late numeric;
  v_period public.member_dues_periods%rowtype;
  v_capital_open numeric;
  v_late_base numeric;
  v_surcharge_open numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_applied numeric := 0;
  v_skip_surcharge boolean := coalesce(p_skip_surcharge, false);
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin
  if p_member_id is null or p_payment_id is null or v_cash <= 0 then
    return null;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = p_member_id
  for update;
  if not found then
    return null;
  end if;
  if exists (
    select 1 from public.dues_imputations
    where payment_id = p_payment_id and voided_at is null
  ) then
    return 0;
  end if;
  v_old := round(coalesce(v_old, 0), 2);

  select coalesce(sum(capital_open), 0) into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0
    and due_on > date '1900-01-10';

  if v_open > 0.009 then
    if v_old > 0.009 and abs(v_open - v_old) > 0.01 then
      return null;
    end if;
  else
    select coalesce(sum(round((value->>'capital')::numeric, 2)), 0) into v_sched
    from jsonb_array_elements(v_schedule)
    where left(coalesce(value->>'dueOn', ''), 10) > '1900-01-10'
      and coalesce(value->>'capital', '') ~ '^[0-9]+(\.[0-9]+)?$';
    if v_old > 0.009 and v_sched + 0.01 < v_old then
      return null;
    end if;

    v_left := greatest(v_old, 0);
    for v_item in
      select value
      from jsonb_array_elements(v_schedule)
      order by left(coalesce(value->>'dueOn', ''), 10)
    loop
      exit when v_left <= 0.009;
      v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
        continue;
      end if;
      if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
        continue;
      end if;
      v_due := v_due_text::date;
      if date_trunc('month', v_due) > date_trunc('month', coalesce(p_paid, current_date)) then
        continue;
      end if;
      -- recovery_imputation_v1: el dinero aprobado sigue su circuito, sin inventar meses excluidos.
      if exists(select 1 from public.members m where m.id=p_member_id and app_private.social_recovery_period_blocked(m.meta,v_due)
        and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=v_due and g.capital>0.009)) then
        continue;
      end if;
      v_cap := least(round((v_item->>'capital')::numeric, 2), v_left);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := v_cap;
      if coalesce(v_item->>'lateBase', '') ~ '^[0-9]+(\.[0-9]+)?$' then
        v_late := least(v_cap, round((v_item->>'lateBase')::numeric, 2));
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due, v_cap, v_cap, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
        set capital = public.member_dues_periods.capital + excluded.capital,
            capital_open = public.member_dues_periods.capital_open + excluded.capital,
            late_base = public.member_dues_periods.late_base + excluded.late_base
        where public.member_dues_periods.capital_open <= 0;
      v_left := round(v_left - v_cap, 2);
    end loop;
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id, p_payment_id, v_cash, v_schedule, p_paid
  );

  for v_period in
    select *
    from public.member_dues_periods
    where member_id = p_member_id
      and capital_open > 0
      and due_on > date '1900-01-10'
    order by due_on
    for update
  loop
    exit when v_cash <= 0.009;
    v_capital_open := round(v_period.capital_open, 2);
    v_late_base := round(coalesce(
      nullif(v_period.late_base, 0),
      case when v_period.due_on >= date '2026-10-10' then v_capital_open else 0 end
    ), 2);
    v_surcharge_open := case
      when v_skip_surcharge then 0
      when p_paid > v_period.due_on then round(v_late_base * 0.10, 2)
      else 0
    end;
    v_capital_take := least(v_cash, v_capital_open);
    v_surcharge_take := least(greatest(0, round(v_cash - v_capital_take, 2)), greatest(v_surcharge_open, 0));
    if v_capital_take <= 0 and v_surcharge_take <= 0 then
      continue;
    end if;
    v_next_capital := greatest(0, round(v_capital_open - v_capital_take, 2));
    v_next_late := case
      when v_capital_open > 0 then round(v_late_base * v_next_capital / v_capital_open, 2)
      else 0
    end;
    update public.member_dues_periods
    set capital_open = v_next_capital,
        late_base = greatest(0, v_next_late)
    where member_id = p_member_id
      and due_on = v_period.due_on;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id,
      p_member_id,
      v_period.due_on,
      v_capital_take,
      v_surcharge_take,
      v_next_capital,
      case
        when v_skip_surcharge then 0
        when p_paid > v_period.due_on then round(greatest(v_next_late, 0) * 0.10, 2)
        else 0
      end,
      greatest(0, round(v_late_base - v_next_late, 2)),
      'payment'
    );
    v_cash := round(v_cash - v_capital_take - v_surcharge_take, 2);
    v_applied := round(v_applied + v_capital_take, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_applied;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.keep_member_dues_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Exentos: saldo = deuda en entries (abono tenis). Sin entries → 0.
  new.outstanding_balance := public.member_dues_balance(new.id);
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.member_calendar_date(p_raw text)
 RETURNS date
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
declare
  v text := left(btrim(coalesce(p_raw, '')), 10);
  y int;
  m int;
  d int;
  leap boolean;
begin
  if v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  y := substr(v, 1, 4)::int;
  m := substr(v, 6, 2)::int;
  d := substr(v, 9, 2)::int;
  if m < 1 or m > 12 or d < 1 then
    return null;
  end if;
  if m in (1, 3, 5, 7, 8, 10, 12) then
    if d > 31 then
      return null;
    end if;
  elsif m in (4, 6, 9, 11) then
    if d > 30 then
      return null;
    end if;
  else
    leap := (y % 4 = 0 and y % 100 <> 0) or (y % 400 = 0);
    if d > 29 or (d = 29 and not leap) then
      return null;
    end if;
  end if;
  return make_date(y, m, d);
exception
  when others then
    return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.member_dues_balance(p_member_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select round(coalesce(sum(amount), 0), 2)
  from public.member_dues_entries
  where member_id = p_member_id;
$function$
;

CREATE OR REPLACE FUNCTION public.member_is_operational(p_member members, p_today date DEFAULT NULL::date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  v_today date := coalesce(
    p_today,
    (now() at time zone 'America/Argentina/Buenos_Aires')::date
  );
  v_status text := lower(coalesce(p_member.status::text, ''));
  v_baja date := public.member_calendar_date(p_member.meta->>'bajaFecha');
begin
  if p_member.id is null then
    return false;
  end if;
  if v_status in ('suspended', 'pending', 'baja') then
    return false;
  end if;
  if v_status = 'inactive' then
    return v_baja is not null and v_baja > v_today;
  end if;
  if v_status = 'active' then
    return v_baja is null or v_baja > v_today;
  end if;
  return false;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.member_payment_posts_dues()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old numeric;
  v_delta numeric;
  v_key text;
  v_schedule jsonb;
  v_capital numeric;
  v_paid date;
  v_scope text;
  v_social numeric;
  v_skip_surcharge boolean := false;
  v_intent_id text;
begin
  if coalesce(new.amount, 0) <= 0 then
    return new;
  end if;
  if public.member_id_is_dues_exempt(new.member_id) then
    return new;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = new.member_id
  for update;

  if not found then
    return new;
  end if;

  v_key := coalesce(new.idempotency_key, new.meta->>'idempotencyKey', '');
  v_schedule := case
    when jsonb_typeof(new.meta->'schedule') = 'array' then new.meta->'schedule'
    else '[]'::jsonb
  end;
  v_paid := coalesce(new.paid_at, current_date);
  v_scope := lower(btrim(coalesce(new.meta->>'chargeScope', '')));
  -- MP_TENNIS_POSTING_V1
  if v_scope in ('social_tenis','cuenta_colonia','cuenta_pileta') or (v_scope='abono_tenis' and new.meta ? 'mp_intent_id') then
    -- Sólo la función de MP autorizada puede posponer la imputación automática.
    if coalesce(current_setting('jockey.internal_mp_combined',true),'')<>'1'
       or coalesce(new.meta->>'mp_intent_id','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not exists(
         select 1 from public.mp_intents m
         where m.id=(new.meta->>'mp_intent_id')::uuid
           and m.member_id=new.member_id and m.kind='dues'
           and m.meta->>'chargeScope'=v_scope
           and m.meta->>'combinedQuoteValidated'='true'
           and abs(m.amount-new.amount)<0.01
       ) then
       raise exception 'Un pago multiconcepto debe pasar por la acreditación atómica validada.';
    end if;
    return new;
  end if;
  v_intent_id := nullif(btrim(coalesce(new.meta->>'mp_intent_id', '')), '');
  if v_intent_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select exists (
      select 1
      from public.mp_intents charge
      join public.mp_intents adhesion
        on lower(adhesion.id::text) = lower(charge.meta->>'from_subscription')
      where charge.id = v_intent_id::uuid
        and charge.member_id = new.member_id
        and charge.kind = 'dues'
        and coalesce(charge.meta->>'channel', '') = 'subscription'
        and coalesce(charge.meta->>'chargeScope', '') = 'cuota_social'
        and adhesion.kind = 'subscription'
        and adhesion.member_id = new.member_id
        and adhesion.status in ('authorized', 'approved')
        and round(coalesce(charge.amount, 0), 2) = round(coalesce(new.amount, 0), 2)
    ) into v_skip_surcharge;
  end if;
  if v_scope = 'cuota_social' and coalesce(v_old, 0) > 0 then
    select round(coalesce(sum(amount), 0), 2) into v_social
    from public.member_dues_entries
    where member_id = new.member_id
      and coalesce(charge_scope, '') <> 'abono_tenis';
    v_old := least(v_old, greatest(coalesce(v_social, 0), 0));
  end if;
  if v_key not like 'cobro:%' then
    v_capital := public.impute_dues_account_payment(
      new.member_id,
      new.id,
      new.amount,
      v_schedule,
      v_paid,
      v_skip_surcharge
    );
  end if;

  if v_old > 0 then
    if v_capital is not null then
      v_delta := -least(v_old, v_capital);
    else
      v_delta := -least(v_old, new.amount);
    end if;
  else
    v_delta := 0;
  end if;

  if v_delta = 0 then
    return new;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
  values (
    new.member_id,
    round(v_delta, 2),
    'payment',
    'payment:' || new.id::text,
    case when v_scope in ('cuota_social', 'abono_tenis') then v_scope else null end
  )
  on conflict (source) where source <> '' do nothing;

  update public.members
  set updated_at = now()
  where id = new.member_id;

  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.member_social_standing(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members%rowtype;
  v_today date := public.club_today();
  v_day int := 10;
  v_anchor date;
  v_cursor date;
  v_guard int := 0;
  v_months int := 0;
  v_free text;
  v_cov text;
begin
  if p_member_id is null then
    return null;
  end if;

  select * into v_member from public.members where id = p_member_id;
  if not found then
    return null;
  end if;

  if public.member_is_dues_exempt(v_member) or v_member.status is distinct from 'active' then
    return jsonb_build_object(
      'nextDue', case when v_member.status is distinct from 'active' then v_member.next_due_date else null end,
      'overdueSince', null,
      'monthsBehind', 0,
      'hold', v_member.status is distinct from 'active'
    );
  end if;

  if public.member_is_amet_dues(v_member) then
    v_day := 18;
  end if;

  -- recovery_standing_v1: solo obligaciones existentes; nunca inferir un mes excluido.
  if app_private.social_recovery_tracked(v_member.meta) then
    select min(g.due_on), count(*) filter (where g.due_on < v_today)::int
      into v_cursor, v_months
    from app_private.gate_social_periods(v_member) g
    where v_member.outstanding_balance > 0.009 and g.capital > 0.009
      and not exists (
        select 1 from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id=fp.agreement_id
        where fp.member_id=v_member.id and fp.due_on=g.due_on and fa.status='active'
      );
    if v_cursor is null and coalesce(v_member.meta->'socialBillingExcluded','false'::jsonb) <> 'true'::jsonb
       and coalesce(v_member.meta->>'socialBillingResumeFrom','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       and left(v_member.meta->>'socialBillingResumeFrom',4) <> '0000' then
      v_cursor := greatest(date_trunc('month',v_today)::date,(v_member.meta->>'socialBillingResumeFrom'||'-01')::date) + (v_day-1);
      if v_cursor < v_today then
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
      end if;
      while v_guard < 36 and public.member_social_month_fully_covered(p_member_id,to_char(v_cursor,'YYYY-MM')) loop
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
        v_guard := v_guard+1;
      end loop;
    end if;
    return jsonb_build_object('nextDue',v_cursor,'overdueSince',case when v_cursor<v_today then v_cursor end,
      'monthsBehind',coalesce(v_months,0),'hold',false);
  end if;

  select least(p.min_due, a.min_due)
    into v_anchor
  from (
    select min(due_on) as min_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10'
  ) p
  cross join (
    select min(make_date(
      left(r->>'period', 4)::int,
      right(left(r->>'period', 7), 2)::int,
      v_day
    )) as min_due
    from jsonb_array_elements(coalesce(v_member.meta->'feeLedgerAdminReconcile', '[]'::jsonb)) r
    where coalesce(r->>'period', '') ~ '^\d{4}-\d{2}'
  ) a;

  if v_anchor is null then
    v_anchor := make_date(
      extract(year from v_today)::int,
      extract(month from v_today)::int,
      v_day
    );
  end if;

  v_cursor := v_anchor;
  while v_guard < 36 loop
    exit when not public.member_social_month_fully_covered(
      p_member_id,
      to_char(v_cursor, 'YYYY-MM')
    );
    v_cursor := (date_trunc('month', v_cursor) + interval '1 month')::date + (v_day - 1);
    v_guard := v_guard + 1;
  end loop;

  v_free := left(coalesce(v_member.meta->>'duesFreeThrough', ''), 7);
  v_cov := left(coalesce(v_member.meta->>'duesCoveredThrough', ''), 7);
  if v_free ~ '^\d{4}-\d{2}$'
     and v_cov ~ '^\d{4}-\d{2}$'
     and v_free is distinct from v_cov
     and v_member.next_due_date is not null
     and v_member.next_due_date > v_cursor
     and to_char(v_cursor, 'YYYY-MM') > least(v_free, v_cov)
     and to_char(v_cursor, 'YYYY-MM') <= greatest(v_free, v_cov)
  then
    v_cursor := v_member.next_due_date;
  end if;

  if v_member.outstanding_balance <= 0 and v_member.next_due_date > v_cursor
    and not exists (select 1 from public.member_dues_periods p where p.member_id=v_member.id
      and p.capital_open>0.009)
    and exists (select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=v_member.id and p.member_id=i.member_id and i.voided_at is null and i.capital>0
        and i.due_on >= date_trunc('month',least(v_cursor,v_today))::date and i.due_on < v_member.next_due_date
        and nullif(p.meta->>'voidedAt','') is null
      and lower(coalesce(p.meta->>'status','paid')) in ('paid','approved','confirmed','')
        and public.member_social_month_fully_covered(v_member.id,to_char(i.due_on,'YYYY-MM'))
    ) then
    v_cursor := v_member.next_due_date;
  end if;
  if v_cursor < v_today then
    v_months := (
      select count(*)::int
      from public.member_dues_periods p
      where p.member_id = p_member_id
        and p.due_on > date '1900-01-10'
        and p.due_on < v_today
        and coalesce(p.capital_open, 0) > 0.009
        and not exists (
          select 1
          from public.member_dues_frozen_periods fp
          join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
          where fp.member_id = p_member_id
            and fp.due_on = p.due_on
            and fa.status = 'active'
        )
    );
  end if;

  return jsonb_build_object(
    'nextDue', v_cursor,
    'overdueSince', case when v_cursor < v_today then v_cursor else null end,
    'monthsBehind', coalesce(v_months, 0),
    'hold', false
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.register_inactive_reinstatement_agreement(p_member_id uuid, p_reference text, p_status text DEFAULT 'pendiente'::text, p_authorized_amount numeric DEFAULT NULL::numeric, p_document_ref text DEFAULT NULL::text, p_approved_on date DEFAULT NULL::date, p_conditions text DEFAULT NULL::text, p_covered_periods text[] DEFAULT NULL::text[], p_principal_number text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members;
  v_id uuid;
  v_status text := lower(btrim(coalesce(p_status, 'pendiente')));
  v_reference text := btrim(coalesce(p_reference, ''));
  v_document text := nullif(btrim(coalesce(p_document_ref, '')), '');
  v_conditions text := btrim(coalesce(p_conditions, ''));
  v_periods text[] := coalesce(p_covered_periods, '{}');
  v_existing_status text;
  v_existing_amount numeric;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para acuerdos de reincorporación.' using errcode = '42501';
  end if;
  if v_reference = '' then
    raise exception 'El acuerdo necesita la referencia del acta.' using errcode = '22023';
  end if;
  if v_status not in ('pendiente', 'aprobado', 'vigente', 'cumplido', 'incumplido', 'revocado', 'vencido') then
    raise exception 'Estado de acuerdo desconocido.' using errcode = '22023';
  end if;
  select * into v_member from public.members where id = p_member_id;
  if not found then
    raise exception 'Socio inexistente.' using errcode = 'P0002';
  end if;
  if public.member_is_operational(v_member, current_date) then
    raise exception 'Un socio operativo no entra en los acuerdos de reincorporación.' using errcode = '42501';
  end if;
  if v_status in ('aprobado', 'vigente') then
    if v_document is null or lower(v_document) = lower(v_reference) or p_approved_on is null then
      raise exception 'El acta sola no autoriza el acuerdo. Falta el respaldo documental.' using errcode = '22023';
    end if;
    if coalesce(cardinality(v_periods), 0) = 0
      and (p_authorized_amount is null or v_conditions = '') then
      raise exception 'Un importe global necesita las condiciones documentadas.' using errcode = '22023';
    end if;
  end if;
  select status, authorized_amount
    into v_existing_status, v_existing_amount
  from public.inactive_reinstatement_agreements
  where member_id = p_member_id and reference_code = v_reference;
  if v_existing_status in ('aprobado', 'vigente')
    and v_status in ('aprobado', 'vigente')
    and v_existing_amount is distinct from p_authorized_amount then
    raise exception 'No se pisa el importe de un acuerdo vigente.' using errcode = '23505';
  end if;
  insert into public.inactive_reinstatement_agreements (
    member_id, principal_number, reference_code, approved_on, status,
    authorized_amount, conditions, document_ref, covered_periods, recorded_by
  ) values (
    p_member_id, nullif(btrim(coalesce(p_principal_number, '')), ''), v_reference,
    p_approved_on, v_status, p_authorized_amount, v_conditions, v_document, v_periods, auth.uid()
  )
  on conflict (member_id, reference_code) do update
    set status = excluded.status,
        approved_on = excluded.approved_on,
        authorized_amount = excluded.authorized_amount,
        conditions = excluded.conditions,
        document_ref = excluded.document_ref,
        covered_periods = excluded.covered_periods,
        principal_number = excluded.principal_number,
        recorded_by = auth.uid()
  returning id into v_id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(),
    'admin_reinstatement_agreement',
    'member',
    p_member_id,
    jsonb_build_object(
      'reference', v_reference,
      'status', v_status,
      'previous_status', v_existing_status,
      'agreement_id', v_id
    )
  );
  return v_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.regularizar_deuda_administrativa(p_member_id uuid, p_amount numeric, p_expected_balance numeric, p_expected_auxiliary numeric, p_reason text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_amount numeric := round(p_amount, 2);
  v_source text;
  v_number text;
  v_meta jsonb;
  v_balance numeric;
  v_aux numeric;
  v_new_balance numeric;
  v_new_aux numeric;
  v_left numeric;
  v_take numeric;
  v_entry_id uuid;
  v_owner uuid;
  v_existing_amount numeric;
  v_line record;
  v_period record;
  v_item jsonb;
  v_cap numeric;
  v_periods jsonb := '[]'::jsonb;
  v_ledger jsonb := '[]'::jsonb;
  v_periods_audit jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que entrar con tu usuario para regularizar deuda.';
  end if;

  if not (
    public.user_has_role('superadmin')
    or public.user_has_role('accountant')
    or public.current_role() in ('superadmin', 'accountant')
  ) then
    raise exception 'Solo superadmin o contador pueden regularizar deuda.';
  end if;

  if char_length(v_reason) < 8 then
    raise exception 'Falta el motivo de la regularización (mínimo 8 caracteres).';
  end if;

  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.';
  end if;

  if p_amount is null or v_amount >= 0 then
    raise exception 'La regularización tiene que bajar deuda. No carga saldo ni genera un crédito.';
  end if;

  if p_expected_balance is null or p_expected_auxiliary is null then
    raise exception 'Falta el saldo anterior para controlar la operación.';
  end if;

  v_source := 'regularizacion:' || v_key;

  select m.member_number, coalesce(m.meta, '{}'::jsonb)
    into v_number, v_meta
  from public.members m
  where m.id = p_member_id
  for update;

  if not found then
    raise exception 'No está ese socio.';
  end if;

  if coalesce(v_number, '') = '' then
    raise exception 'El socio no tiene número de padrón.';
  end if;

  select e.id, e.member_id, e.amount
    into v_entry_id, v_owner, v_existing_amount
  from public.member_dues_entries e
  where e.source = v_source;

  if found then
    if v_owner is distinct from p_member_id then
      raise exception 'Esa clave ya se usó en otro socio.';
    end if;
    if round(v_existing_amount, 2) is distinct from v_amount then
      raise exception 'Esa clave ya se usó con otro importe.';
    end if;

    select m.outstanding_balance into v_new_balance
    from public.members m
    where m.id = p_member_id;

    select coalesce(round(sum(l.pending)::numeric, 2), 0)
      into v_new_aux
    from public.fee_ledger_lines l
    where l.member_number = v_number;

    return jsonb_build_object(
      'already_applied', true,
      'member_id', p_member_id,
      'outstanding_balance', v_new_balance,
      'auxiliary_balance', v_new_aux,
      'amount', v_amount,
      'entry_id', v_entry_id
    );
  end if;

  perform 1
  from public.fee_ledger_lines l
  where l.member_number = v_number
  for update;

  perform 1
  from public.member_dues_periods p
  where p.member_id = p_member_id
  for update;

  v_balance := round(public.member_dues_balance(p_member_id), 2);
  if v_balance is distinct from round(p_expected_balance, 2) then
    raise exception 'El saldo de la ficha cambió. Volvé a abrirla. Saldo actual: %', v_balance;
  end if;

  select coalesce(round(sum(l.pending)::numeric, 2), 0)
    into v_aux
  from public.fee_ledger_lines l
  where l.member_number = v_number;

  if v_aux is distinct from round(p_expected_auxiliary, 2) then
    raise exception 'El saldo del libro cambió. Volvé a abrir la ficha. Libro actual: %', v_aux;
  end if;

  if round(v_balance + v_amount, 2) < 0 then
    raise exception 'La regularización no puede dejar saldo a favor.';
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
  values (p_member_id, v_amount, 'regularizacion_administrativa', v_source, null)
  on conflict (source) where source <> '' do nothing
  returning id into v_entry_id;

  if v_entry_id is null then
    select e.id, e.member_id, e.amount
      into v_entry_id, v_owner, v_existing_amount
    from public.member_dues_entries e
    where e.source = v_source;

    if v_owner is distinct from p_member_id then
      raise exception 'Esa clave ya se usó en otro socio.';
    end if;
    if round(v_existing_amount, 2) is distinct from v_amount then
      raise exception 'Esa clave ya se usó con otro importe.';
    end if;

    select m.outstanding_balance into v_new_balance
    from public.members m where m.id = p_member_id;
    select coalesce(round(sum(l.pending)::numeric, 2), 0) into v_new_aux
    from public.fee_ledger_lines l where l.member_number = v_number;

    return jsonb_build_object(
      'already_applied', true,
      'member_id', p_member_id,
      'outstanding_balance', v_new_balance,
      'auxiliary_balance', v_new_aux,
      'amount', v_amount,
      'entry_id', v_entry_id
    );
  end if;

  v_left := abs(v_amount);
  for v_line in
    select l.id, l.pending
    from public.fee_ledger_lines l
    where l.member_number = v_number
      and l.pending > 0
    order by l.line_date nulls last, l.id
    for update
  loop
    exit when v_left <= 0.009;
    v_take := least(v_line.pending, v_left);
    update public.fee_ledger_lines
    set pending = round(pending - v_take, 2)
    where id = v_line.id;
    v_ledger := v_ledger || jsonb_build_array(jsonb_build_object(
      'id', v_line.id,
      'pending_before', v_line.pending,
      'pending_after', round(v_line.pending - v_take, 2)
    ));
    v_left := round(v_left - v_take, 2);
  end loop;

  v_left := abs(v_amount);
  for v_period in
    select p.due_on, p.capital_open, p.late_base
    from public.member_dues_periods p
    where p.member_id = p_member_id
      and p.capital_open > 0
    order by p.due_on
    for update
  loop
    exit when v_left <= 0.009;
    v_take := least(v_period.capital_open, v_left);
    update public.member_dues_periods
    set capital_open = round(capital_open - v_take, 2),
        late_base = round(greatest(0, coalesce(late_base, 0) - v_take), 2)
    where member_id = p_member_id
      and due_on = v_period.due_on;
    v_periods_audit := v_periods_audit || jsonb_build_array(jsonb_build_object(
      'due_on', v_period.due_on,
      'capital_open_before', v_period.capital_open,
      'capital_open_after', round(v_period.capital_open - v_take, 2)
    ));
    v_left := round(v_left - v_take, 2);
  end loop;

  if jsonb_typeof(v_meta -> 'duesOpenPeriods') = 'array' then
    v_left := abs(v_amount);
    for v_item in
      select value
      from jsonb_array_elements(v_meta -> 'duesOpenPeriods')
    loop
      if (v_item ? 'capital') or (v_item ? 'capitalOpen') then
        v_cap := coalesce((v_item ->> 'capitalOpen')::numeric, (v_item ->> 'capital')::numeric, 0);
        if v_left > 0.009 and v_cap > 0 then
          v_take := least(v_cap, v_left);
          v_cap := round(v_cap - v_take, 2);
          v_left := round(v_left - v_take, 2);
          v_item := v_item || jsonb_build_object('capital', v_cap, 'capitalOpen', v_cap);
        end if;
        if v_cap > 0.009 then
          v_periods := v_periods || jsonb_build_array(v_item);
        end if;
      else
        v_periods := v_periods || jsonb_build_array(v_item);
      end if;
    end loop;
    v_meta := v_meta || jsonb_build_object('duesOpenPeriods', v_periods);
  end if;

  v_new_balance := round(public.member_dues_balance(p_member_id), 2);
  v_meta := v_meta || jsonb_build_object(
    'unpaidCapital', v_new_balance,
    'lastAdminRegularization', jsonb_build_object(
      'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'amount', v_amount,
      'reason', v_reason,
      'actor_id', v_uid,
      'idempotency_key', v_key,
      'payments_created', 0
    )
  );

  update public.members
  set meta = v_meta,
      updated_at = now()
  where id = p_member_id
  returning outstanding_balance into v_new_balance;

  select coalesce(round(sum(l.pending)::numeric, 2), 0)
    into v_new_aux
  from public.fee_ledger_lines l
  where l.member_number = v_number;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    v_uid,
    'regularizacion_administrativa',
    'members',
    p_member_id,
    jsonb_build_object(
      'member_number', v_number,
      'amount', v_amount,
      'reason', v_reason,
      'idempotency_key', v_key,
      'source', v_source,
      'entry_id', v_entry_id,
      'old_outstanding_balance', v_balance,
      'new_outstanding_balance', v_new_balance,
      'old_auxiliary_balance', v_aux,
      'new_auxiliary_balance', v_new_aux,
      'ledger', v_ledger,
      'periods', v_periods_audit,
      'payments_created', 0,
      'cash_movements_created', 0,
      'actor_id', v_uid
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'member_id', p_member_id,
    'outstanding_balance', v_new_balance,
    'auxiliary_balance', v_new_aux,
    'amount', v_amount,
    'entry_id', v_entry_id
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.regularizar_socio_inactivo(p_member_id uuid, p_periods text[] DEFAULT '{}'::text[], p_modality text DEFAULT 'ordinaria'::text, p_expected_balance numeric DEFAULT NULL::numeric, p_built_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_idempotency_key text DEFAULT NULL::text, p_confirm boolean DEFAULT false, p_agreement_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members;
  v_plan public.inactive_debt_plan;
  v_mode text := lower(btrim(coalesce(p_modality, '')));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_balance numeric;
  v_line jsonb;
  v_period text;
  v_wanted text[] := '{}';
  v_verified int := 0;
  v_chosen int := 0;
  v_original numeric := 0;
  v_line_surcharge numeric := 0;
  v_waived numeric := 0;
  v_updated numeric := 0;
  v_credits numeric := 0;
  v_residual numeric := 0;
  v_after numeric := 0;
  v_adjustment numeric := 0;
  v_agreement public.inactive_reinstatement_agreements;
  v_agreement_count int := 0;
  v_run public.inactive_reinstatement_runs;
  v_entry uuid;
  v_source text;
  v_global boolean := false;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para regularizar un inactivo.' using errcode = '42501';
  end if;
  if v_mode not in ('ordinaria', 'acuerdo') then
    raise exception 'Esta modalidad no confirma una regularización.' using errcode = '22023';
  end if;

  if p_confirm then
    if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
      raise exception 'La clave de la operación no es válida.' using errcode = '22023';
    end if;
    select * into v_member from public.members where id = p_member_id for update;
  else
    select * into v_member from public.members where id = p_member_id;
  end if;
  if not found then
    raise exception 'Socio inexistente.' using errcode = 'P0002';
  end if;
  if p_confirm then
    select * into v_plan from public.inactive_debt_plan where member_id = p_member_id for update;
  else
    select * into v_plan from public.inactive_debt_plan where member_id = p_member_id;
  end if;
  if not found then
    raise exception 'No hay lectura histórica de este socio.' using errcode = 'P0002';
  end if;
  if public.member_is_operational(v_member, current_date) then
    raise exception 'Un socio operativo no se regulariza por reincorporación.' using errcode = '42501';
  end if;

  v_balance := round(public.member_dues_balance(p_member_id), 2);
  if p_expected_balance is null or v_balance is distinct from round(p_expected_balance, 2) then
    raise exception 'El saldo cambió después de la simulación.' using errcode = '40001';
  end if;
  if v_plan.built_at is distinct from p_built_at then
    raise exception 'La propuesta quedó vieja. Volvé a abrir la ficha.' using errcode = '40001';
  end if;

  if p_confirm then
    select * into v_run
    from public.inactive_reinstatement_runs
    where member_id = p_member_id and idempotency_key = v_key;
    if found then
      return jsonb_build_object(
        'already_applied', true,
        'balance_before', v_run.balance_before,
        'balance_after', v_run.balance_after,
        'residual', v_run.residual,
        'adjustment', v_run.adjustment,
        'updated_capital', v_run.updated_capital,
        'original_capital', v_run.original_capital,
        'waived_surcharge', v_run.waived_surcharge,
        'credits_applied', v_run.credits_applied,
        'periods', v_run.periods,
        'payments_created', 0,
        'reactivates', false
      );
    end if;
  end if;

  if exists (
    select 1 from public.inactive_reinstatement_runs
    where member_id = p_member_id and modality = 'acuerdo' and cardinality(periods) = 0
  ) then
    raise exception 'Ya se aplicó un importe global.' using errcode = '23505';
  end if;

  select count(*) into v_verified
  from jsonb_array_elements(coalesce(v_plan.periods, '[]'::jsonb)) line
  where line->>'lineKind' = 'monthly'
    and coalesce((line->>'blocked')::boolean, false) = false;

  if v_mode = 'acuerdo' then
    select count(*) into v_agreement_count
    from public.inactive_reinstatement_agreements a
    where a.member_id = p_member_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
      and a.approved_on is not null
      and (
        coalesce(cardinality(a.covered_periods), 0) > 0
        or (a.authorized_amount is not null and length(btrim(coalesce(a.conditions, ''))) > 0)
      )
      and (p_agreement_id is null or a.id = p_agreement_id);
    if v_agreement_count <> 1 then
      raise exception 'El acuerdo no tiene respaldo documental.' using errcode = '22023';
    end if;
    select * into v_agreement
    from public.inactive_reinstatement_agreements a
    where a.member_id = p_member_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
      and a.approved_on is not null
      and (
        coalesce(cardinality(a.covered_periods), 0) > 0
        or (a.authorized_amount is not null and length(btrim(coalesce(a.conditions, ''))) > 0)
      )
      and (p_agreement_id is null or a.id = p_agreement_id)
    order by a.created_at desc
    limit 1;
    if coalesce(cardinality(v_agreement.covered_periods), 0) = 0 then
      if v_balance < -0.01 then
        raise exception 'Hay un crédito histórico. No se reemplaza.' using errcode = '22023';
      end if;
      v_global := true;
      v_original := round(greatest(v_balance, 0), 2);
      v_updated := round(coalesce(v_agreement.authorized_amount, 0), 2);
      v_waived := round(greatest(0, v_original - v_updated), 2);
      v_credits := 0;
      v_residual := 0;
      v_after := v_updated;
      v_adjustment := round(v_after - v_balance, 2);
    else
      v_wanted := v_agreement.covered_periods;
    end if;
  else
    if v_plan.klass in ('D', 'E') or 'contradictory_category' = any (v_plan.flags) then
      raise exception 'La categoría o el grupo familiar no permiten la tarifa ordinaria.' using errcode = '22023';
    end if;
    v_wanted := coalesce(p_periods, '{}');
  end if;

  if not v_global then
    if coalesce(cardinality(v_wanted), 0) = 0 then
      raise exception 'No hay períodos seleccionados.' using errcode = '22023';
    end if;
    if (select count(*) from unnest(v_wanted)) <> (select count(distinct period) from unnest(v_wanted) period) then
      raise exception 'Hay un período repetido.' using errcode = '22023';
    end if;
    foreach v_period in array v_wanted loop
      if exists (
        select 1 from public.inactive_reinstatement_periods
        where member_id = p_member_id and period = v_period
      ) then
        raise exception 'Ese período ya fue regularizado.' using errcode = '23505';
      end if;
      if exists (
        select 1 from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
        where fa.member_id = p_member_id
          and fa.status = 'active'
          and to_char(fp.due_on, 'YYYY-MM') = v_period
      ) then
        raise exception 'Ese período está protegido por un convenio vigente.' using errcode = '23505';
      end if;
      select line into v_line
      from jsonb_array_elements(coalesce(v_plan.periods, '[]'::jsonb)) line
      where line->>'period' = v_period
        and line->>'lineKind' = 'monthly'
        and coalesce((line->>'blocked')::boolean, false) = false
      limit 1;
      if v_line is null then
        raise exception 'Hay un período que no está comprobado.' using errcode = '22023';
      end if;
      v_chosen := v_chosen + 1;
      v_original := round(v_original + coalesce((v_line->>'capital')::numeric, 0), 2);
      v_line_surcharge := round(v_line_surcharge + coalesce((v_line->>'surcharge')::numeric, 0), 2);
    end loop;
    if v_chosen = v_verified and 'surcharge_explained' = any (v_plan.flags) then
      v_waived := round(coalesce(v_plan.original_surcharge, 0), 2);
    else
      v_waived := v_line_surcharge;
    end if;
    if round(v_original + v_waived, 2) > round(greatest(v_balance, 0), 2) + 0.01 then
      raise exception 'El capital seleccionado supera el saldo.' using errcode = '22023';
    end if;
    if v_mode = 'acuerdo' then
      v_updated := round(coalesce(v_agreement.authorized_amount, 0), 2);
      v_credits := 0;
    else
      v_updated := round(v_chosen * 70000, 2);
      v_credits := least(
        greatest(0, coalesce(v_plan.credits_applied, 0) - coalesce((
          select sum(r.credits_applied)
          from public.inactive_reinstatement_runs r
          where r.member_id = p_member_id
        ), 0)),
        v_updated
      );
    end if;
    v_residual := round(greatest(v_balance, 0) - v_original - v_waived, 2);
    v_after := round(v_residual + v_updated - v_credits, 2);
    v_adjustment := round(v_after - v_balance, 2);
  end if;

  if not p_confirm then
    return jsonb_build_object(
      'already_applied', false,
      'posts', false,
      'reactivates', false,
      'payments_created', 0,
      'modality', v_mode,
      'periods', case when v_global then '[]'::jsonb else to_jsonb(v_wanted) end,
      'original_capital', v_original,
      'updated_capital', v_updated,
      'waived_surcharge', v_waived,
      'credits_applied', v_credits,
      'adjustment', v_adjustment,
      'balance_before', v_balance,
      'balance_after', v_after,
      'residual', v_residual,
      'surcharge_after', 0
    );
  end if;

  v_source := 'reincorporacion:' || v_key;
  if v_adjustment <> 0 then
    insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
    values (p_member_id, v_adjustment, 'reincorporacion', v_source, 'cuota_social')
    returning id into v_entry;
  end if;

  insert into public.inactive_reinstatement_runs (
    member_id, idempotency_key, modality, agreement_id, periods,
    original_capital, updated_capital, waived_surcharge, credits_applied,
    adjustment, balance_before, balance_after, residual, entry_id, created_by
  ) values (
    p_member_id, v_key, v_mode, v_agreement.id, case when v_global then '{}' else v_wanted end,
    v_original, v_updated, v_waived, v_credits,
    v_adjustment, v_balance, v_after, v_residual, v_entry, auth.uid()
  ) returning * into v_run;

  if not v_global then
    foreach v_period in array v_wanted loop
      insert into public.inactive_reinstatement_periods (
        member_id, period, run_id, original_capital, updated_capital
      )
      select p_member_id, v_period, v_run.id,
        coalesce((line->>'capital')::numeric, 0),
        case when v_mode = 'acuerdo' then v_updated else 70000 end
      from jsonb_array_elements(v_plan.periods) line
      where line->>'period' = v_period
      limit 1;
    end loop;
  end if;

  update public.members
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastInactiveRegularization', v_run.id),
      updated_at = now()
  where id = p_member_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(),
    'admin_inactive_regularization',
    'member',
    p_member_id,
    jsonb_build_object(
      'run_id', v_run.id,
      'modality', v_mode,
      'periods', v_wanted,
      'adjustment', v_adjustment,
      'balance_before', v_balance,
      'balance_after', v_after,
      'residual', v_residual,
      'payments_created', 0,
      'cash_created', 0,
      'reactivated', false
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'posts', true,
    'reactivates', false,
    'payments_created', 0,
    'modality', v_mode,
    'periods', case when v_global then '[]'::jsonb else to_jsonb(v_wanted) end,
    'original_capital', v_original,
    'updated_capital', v_updated,
    'waived_surcharge', v_waived,
    'credits_applied', v_credits,
    'adjustment', v_adjustment,
    'balance_before', v_balance,
    'balance_after', v_after,
    'residual', v_residual,
    'surcharge_after', 0,
    'entry_id', v_entry
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reincorporar_socio(p_member_id uuid, p_household_ids uuid[], p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_today date := public.club_today();
  v_act public.inactive_reinstatement_acts;
  v_id uuid;
  v_member public.members;
  v_balance numeric;
  v_agreement uuid;
  v_principal_agreement uuid;
  v_principal text;
  v_next date;
  v_month text;
  v_join date;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para reincorporar.' using errcode = '42501';
  end if;
  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.' using errcode = '22023';
  end if;
  if p_household_ids is null or cardinality(p_household_ids) = 0 or not (p_member_id = any (p_household_ids)) then
    raise exception 'La reincorporación tiene que incluir al socio elegido.' using errcode = '22023';
  end if;

  select * into v_act
  from public.inactive_reinstatement_acts
  where member_id = p_member_id and idempotency_key = v_key;
  if found then
    return jsonb_build_object(
      'already_applied', true,
      'next_due', v_act.next_due,
      'balance_at', v_act.balance_at,
      'household_ids', v_act.household_ids
    );
  end if;

  select coalesce(nullif(meta->>'familyPrincipalNumber', ''), member_number)
    into v_principal
  from public.members where id = p_member_id;
  foreach v_id in array p_household_ids loop
    select * into v_member from public.members where id = v_id for update;
    if not found then
      raise exception 'Hay un integrante que no existe.' using errcode = 'P0002';
    end if;
    if coalesce(nullif(v_member.meta->>'familyPrincipalNumber', ''), v_member.member_number) is distinct from v_principal
       and v_member.id is distinct from p_member_id then
      raise exception 'Ese integrante no pertenece a este grupo.' using errcode = '22023';
    end if;
    if public.member_is_operational(v_member, v_today) then
      continue;
    end if;
    if v_member.tier ilike '%no_socio%' then
      raise exception 'Un no socio no se reincorpora al circuito social.' using errcode = '22023';
    end if;
    v_balance := round(public.member_dues_balance(v_id), 2);
    select a.id into v_agreement
    from public.inactive_reinstatement_agreements a
    where a.member_id = v_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
    order by a.created_at desc
    limit 1;
    if v_id = p_member_id then
      v_principal_agreement := v_agreement;
    end if;
    if v_balance > 0.01 and v_agreement is null
       and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Queda saldo social sin un acuerdo que autorice la reincorporación.' using errcode = '22023';
    end if;
    if v_member.tier = 'grupo_familiar_familiar' and v_balance > 0.01 and v_agreement is null then
      raise exception 'El integrante tiene saldo propio sin un acuerdo.' using errcode = '22023';
    end if;
    if v_agreement is null and not exists (
      select 1 from public.inactive_reinstatement_runs where member_id = v_id
    ) and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Falta la regularización o un acuerdo vigente.' using errcode = '22023';
    end if;

    v_month := to_char(v_today, 'YYYY-MM');
    if extract(day from v_today) > 10 or exists (
      select 1 from public.inactive_reinstatement_periods p
      where p.member_id = v_id and p.period = v_month
    ) then
      v_next := (date_trunc('month', v_today) + interval '1 month' + interval '9 days')::date;
    else
      v_next := (date_trunc('month', v_today) + interval '9 days')::date;
    end if;
    -- Mantener el vencimiento ya liquidado cuando el acuerdo cubre los meses previos.
    if v_member.next_due_date > v_next and exists (
      select 1 from public.inactive_reinstatement_agreements a
      where a.id = v_agreement and a.covered_concept = 'cuota_social'
        and a.approved_on <= v_today and a.valid_from <= v_today
        and a.valid_to >= (date_trunc('month', v_member.next_due_date) - interval '1 day')::date
        and not exists (
          select 1 from generate_series(date_trunc('month', v_next::timestamp),
            date_trunc('month', v_member.next_due_date::timestamp) - interval '1 month', interval '1 month') month_start
          where not (to_char(month_start, 'YYYY-MM') = any(a.covered_periods))
        )
    ) then
      v_next := v_member.next_due_date;
    end if;
    v_join := public.member_calendar_date(v_member.meta->>'fechaAltaRaw');

    update public.members
    set status = 'active',
        next_due_date = v_next,
        meta = (coalesce(meta, '{}'::jsonb) - 'bajaFecha') || jsonb_build_object(
          'reincorporatedOn', v_today,
          'reinstatementHistory', coalesce(meta->'reinstatementHistory', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'bajaFecha', meta->>'bajaFecha',
            'bajaMotivo', meta->>'bajaMotivo',
            'at', now(),
            'by', auth.uid()
          ))
        ),
        updated_at = now()
    where id = v_id;
    if v_join is not null and public.member_calendar_date((select meta->>'fechaAltaRaw' from public.members where id = v_id)) is distinct from v_join then
      raise exception 'La antigüedad no se puede reiniciar.' using errcode = 'P0001';
    end if;
  end loop;

  select round(public.member_dues_balance(p_member_id), 2) into v_balance;
  insert into public.inactive_reinstatement_acts (
    member_id, idempotency_key, household_ids, agreement_id, balance_at, next_due, created_by
  ) values (
    p_member_id, v_key, p_household_ids, v_principal_agreement, v_balance, v_next, auth.uid()
  ) returning * into v_act;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'admin_reinstatement_activate', 'member', p_member_id,
    jsonb_build_object(
      'household_ids', p_household_ids,
      'balance_at', v_balance,
      'next_due', v_next,
      'payments_created', 0
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'next_due', v_next,
    'balance_at', v_balance,
    'household_ids', p_household_ids,
    'operational', public.member_is_operational((select m from public.members m where m.id = p_member_id), v_today),
    'payments_created', 0
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.reinstatement_cash_account(p_method text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case lower(btrim(coalesce(p_method, '')))
    when 'efectivo' then 'Caja General'
    when 'transferencia' then 'Banco Macro'
    when 'mercadopago' then 'Mercado Pago'
    when 'debito' then 'Tarjetas a cobrar'
    when 'credito' then 'Tarjetas a cobrar'
    when 'pos' then 'Tarjetas a cobrar'
    else ''
  end;
$function$
;

CREATE OR REPLACE FUNCTION public.reject_nonoperational_member_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members;
begin
  if new.member_id is null then
    return new;
  end if;
  select * into v_member from public.members where id = new.member_id;
  if not found or public.member_is_operational(v_member) then
    return new;
  end if;
  if tg_table_name = 'member_payments'
     and current_setting('app.reinstatement_collect', true) = new.member_id::text
     and coalesce(new.meta->>'circuit', '') = 'reincorporacion'
     and public.can_operate_inactive_reinstatement() then
    return new;
  end if;
  raise exception 'El socio está inactivo y no entra en los circuitos operativos.'
    using errcode = 'P0001';
end;
$function$
;

CREATE OR REPLACE FUNCTION app_private.gate_social_periods(holder members)
 RETURNS TABLE(due_on date, capital numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  obligation record;
  clearance record;
  budget jsonb := '{}';
  available numeric;
  applied numeric;
begin
  if public.member_id_is_dues_exempt(holder.id) then return; end if;
  for obligation in
  with lines as (
    select date_trunc('month', line_date)::date as month, greatest(0,pending) as pending, greatest(0,amount,pending) as billed,
      case when upper(trim(type_label))='CUOTA' then upper(trim(description)) else upper(trim(type_label)) end ~ '^(CUOTA([ _]+SOCIAL|[ (]+(SOCIO[ _(]+(FAMILIAR|INDIVIDUAL)|AMET|FAMILIAR|INDIVIDUAL))|SOCIO[ _(]+(FAMILIAR|INDIVIDUAL)|AMET([ (]|$)|FAMILIAR$|INDIVIDUAL$)'
        and concat_ws(' ',type_label,description) !~* '(tenis|tennis|pileta|colonia|reserva|actividad|invitado|inscrip|recargo)' as social,
      type_label ~* '(tenis|tennis)' as tennis
    from public.fee_ledger_lines
    where member_number = holder.member_number and line_date > date '1900-01-10'
  ), fees as (
    select month, bool_or(social) as has_social,
      coalesce(sum(pending) filter (where social),0) as social,
      coalesce(sum(pending) filter (where tennis),0) as tennis,
      coalesce(sum(billed) filter (where social or tennis),0) as billed,
      coalesce(sum(pending) filter (where not social),0) as other
    from lines group by month
  ), periods as (
    select date_trunc('month',p.due_on)::date as month, sum(p.capital_open) as opened, sum(p.capital) as original, min(p.due_on) as recorded_due,
      -- Una liquidación puede incluir tenis. Solo la base social documentada o el
      -- acuerdo social vigente identifican capital cuando falta la línea auxiliar.
      sum(greatest(0, p.capital_open - greatest(0, p.capital -
        greatest(coalesce(p.late_base,0), coalesce(frozen.capital_authorized,0))))) as social
    from public.member_dues_periods p
    left join lateral (
      select max(f.capital_authorized) as capital_authorized
      from public.member_dues_frozen_periods f
      join public.member_dues_frozen_agreements a on a.id=f.agreement_id and a.status='active'
      where f.member_id=p.member_id and f.due_on=p.due_on
    ) frozen on true
    where p.member_id=holder.id and p.due_on > date '1900-01-10'
    group by date_trunc('month',p.due_on)::date
  ), amounts as (
    select month, periods.recorded_due,
      case when fees.has_social then least(fees.social,
        case when periods.opened is null then greatest(0,holder.outstanding_balance)
        when periods.original >= fees.billed then greatest(0,periods.opened-fees.tennis)
        else periods.opened end)
      when periods.opened is not null then least(periods.social,greatest(0,periods.opened-coalesce(fees.other,0)))
      else 0 end as capital
    from fees full join periods using (month)
  )
  select month + case when public.member_is_amet_dues(holder) then 17 else 9 end as deadline,
    amounts.recorded_due, amounts.capital
  from amounts
  where amounts.capital > 0.009
    and not public.member_social_month_fully_covered(holder.id,to_char(month,'YYYY-MM'))
  order by month
  loop
    due_on := obligation.deadline;
    capital := obligation.capital;
    if holder.meta ?| array['adminOperationalClear','adminOperationalClears'] then
      for clearance in select * from public.cobro_admin_clear_rows(holder.meta) order by clear_key loop
        if public.cobro_clear_covers_due(coalesce(obligation.recorded_due,due_on),
             clearance.due_on,clearance.through_due,clearance.period_due_ons) then
          available := coalesce((budget->>clearance.clear_key)::numeric,clearance.amount);
          applied := least(available,capital);
          budget := jsonb_set(budget,array[clearance.clear_key],to_jsonb(available-applied));
          capital := capital-applied;
        end if;
      end loop;
    end if;
    if capital > 0.009 then return next; end if;
  end loop;
end $function$
;


CREATE OR REPLACE FUNCTION public.revert_dues_payment(p_payment_id uuid, p_reason text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_entry public.member_dues_entries%rowtype;
  v_balance numeric;
  v_key text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_meta jsonb;
  v_member_id uuid;
  v_member public.members%rowtype;
  v_next date;
  v_last text;
  v_open_capital numeric := 0;
  v_imp record;
  v_left numeric;
  v_take numeric;
  v_line record;
  v_month text;
  v_member_number text;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (
    public.has_capability('payments.void')
    or public.has_capability('members.write')
    or public.user_has_role('tesorero')
  ) then
    raise exception 'Sin permiso para anular el cobro.';
  end if;
  if char_length(v_reason) < 8 then
    raise exception 'Falta el motivo de la anulación (mínimo 8 caracteres).';
  end if;

  select meta, member_id into v_meta, v_member_id
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No se encontró el cobro.';
  end if;
  if coalesce(v_meta->>'status', '') = 'void' or coalesce(v_meta->>'voidedAt', '') <> '' then
    raise exception 'Ese cobro ya está anulado.';
  end if;

  select * into v_member
  from public.members
  where id = v_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio del cobro.';
  end if;

  v_member_number := coalesce(v_member.member_number::text, '');

  if exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    perform app_private.caja_revertir_conceptos(p_payment_id,v_member,v_reason);
  else
  update public.member_dues_periods p
  set capital_open = round(p.capital_open + i.capital, 2),
      late_base = round(p.late_base + i.late_base_taken, 2)
  from public.dues_imputations i
  where i.payment_id = p_payment_id
    and i.voided_at is null
    and p.member_id = i.member_id
    and p.due_on = i.due_on;

  for v_imp in
    select due_on,
           round(coalesce(capital, 0) + coalesce(surcharge, 0), 2) as cover
    from public.dues_imputations
    where payment_id = p_payment_id
      and voided_at is null
      and due_on > date '1900-01-10'
    order by due_on
  loop
    v_left := greatest(v_imp.cover, 0);
    v_month := to_char(v_imp.due_on, 'YYYY-MM');
    if v_left <= 0.009 or v_member_number = '' then
      continue;
    end if;
    for v_line in
      select id, collected, pending
      from public.fee_ledger_lines
      where member_number = v_member_number
        and collected > 0.009
        and to_char(line_date, 'YYYY-MM') = v_month
      order by line_date desc, id desc
      for update
    loop
      exit when v_left <= 0.009;
      v_take := least(v_line.collected, v_left);
      update public.fee_ledger_lines
      set collected = round(collected - v_take, 2),
          pending = round(pending + v_take, 2),
          collected_at = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at
          end,
          collected_at_label = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at_label
          end
      where id = v_line.id;
      v_left := round(v_left - v_take, 2);
    end loop;
  end loop;

  end if;
  update public.dues_imputations
  set voided_at = now()
  where payment_id = p_payment_id
    and voided_at is null;

  update public.member_payments
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
    'status', 'void',
    'voidReason', v_reason,
    'voidedAt', now(),
    'voidedBy', auth.uid()
  )
  where id = p_payment_id;

  select * into v_entry
  from public.member_dues_entries
  where source = 'payment:' || p_payment_id::text;

  if found and not exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (v_entry.member_id, round(-v_entry.amount, 2), 'void', 'void:' || p_payment_id::text)
    on conflict (source) where source <> '' do nothing;

    select meta->>'idempotencyKey' into v_key
    from public.member_payments
    where id = p_payment_id;

    if coalesce(v_key, '') <> '' and exists (
      select 1 from public.member_dues_entries
      where source = 'impute:' || v_key
    ) and not exists (
      select 1 from public.member_dues_entries
      where source = 'void-impute:' || p_payment_id::text
    ) then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      select member_id, round(-amount, 2), 'void', 'void-impute:' || p_payment_id::text
      from public.member_dues_entries
      where source = 'impute:' || v_key;
    end if;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source)
  select member_id, round(-amount, 2), 'void', 'void-adelanto:' || p_payment_id::text
  from public.member_dues_entries
  where source = 'adelanto:' || p_payment_id::text
  on conflict (source) where source <> '' do nothing;

  select outstanding_balance into v_balance
  from public.members
  where id = v_member_id;

  select coalesce(sum(capital_open), 0)
    into v_open_capital
  from public.member_dues_periods
  where member_id = v_member_id
    and capital_open > 0.009;

  begin
    if coalesce(nullif(v_meta->>'nextDueBefore', ''), '') ~ '^\d{4}-\d{2}-\d{2}$' then
      v_next := (v_meta->>'nextDueBefore')::date;
    end if;
  exception when others then
    v_next := null;
  end;

  if v_next is null then
    select min(due_on) into v_next
    from public.member_dues_periods
    where member_id = v_member_id
      and capital_open > 0.009
      and due_on > date '1900-01-10';
  end if;

  v_last := nullif(btrim(coalesce(v_meta->>'lastPaymentBefore', '')), '');
  if v_last is null or v_last = '' then
    select to_char(
      (timezone('America/Argentina/Buenos_Aires', p.paid_at))::date,
      'YYYY-MM-DD'
    )
      into v_last
    from public.member_payments p
    where p.member_id = v_member_id
      and p.id <> p_payment_id
      and coalesce(p.meta->>'status', '') <> 'void'
      and coalesce(p.meta->>'voidedAt', '') = ''
    order by p.paid_at desc nulls last
    limit 1;
  end if;

  update public.members
  set next_due_date = v_next,
      overdue_since = case
        when coalesce(v_balance, 0) <= 0.01 then null
        when v_next is not null and v_next < public.club_today() then v_next
        else overdue_since
      end,
      meta = (coalesce(meta, '{}'::jsonb) - 'lastPaymentDate')
        || case
          when v_last is null then '{}'::jsonb
          else jsonb_build_object('lastPaymentDate', v_last)
        end
        || jsonb_build_object(
          'unpaidCapital', round(greatest(v_open_capital, 0), 2)
        ),
      updated_at = now()
  where id = v_member_id
  returning outstanding_balance into v_balance;

  return coalesce(v_balance, 0);
end;
$function$;

-- app_private.acreditacion_mp_del_recibo(member_payments)
CREATE OR REPLACE FUNCTION app_private.acreditacion_mp_del_recibo(p member_payments)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select (select i.id from public.mp_intents i
    where i.member_id=p.member_id and i.kind='dues' and i.applied_at is not null and (
      i.meta->>'member_payment_id'=p.id::text or i.id::text=p.meta->>'mp_intent_id'
      or i.provider_payment_id=nullif(p.meta->>'provider_payment_id','')
    ))
$function$;


-- solicitar_anulacion_cobros(uuid[],text)
CREATE OR REPLACE FUNCTION public.solicitar_anulacion_cobros(p_payment_ids uuid[], p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  pago public.member_payments%rowtype;
  intencion uuid;
  motivo text := btrim(p_reason);
  solicitante uuid := auth.uid();
  revisiones integer := 0;
  bloqueados integer := 0;
  saldos jsonb := '{}'::jsonb;
  recibo uuid;
begin
  if solicitante is null or (public.has_capability('payments.void') or public.has_capability('members.write')
      or public.user_has_role('tesorero')) is not true then
    raise exception 'Sin permiso para solicitar la anulación.' using errcode='42501';
  end if;
  if motivo is null or length(motivo)<8 then raise exception 'Indicá un motivo de al menos 8 caracteres.'; end if;
  if coalesce(cardinality(p_payment_ids),0)=0 or cardinality(p_payment_ids)<>(select count(distinct id) from unnest(p_payment_ids) id)
    then raise exception 'Seleccioná comprobantes válidos sin repetir.'; end if;
  for pago in select p.* from public.member_payments p where p.id=any(p_payment_ids) order by p.id for update loop
    bloqueados:=bloqueados+1;
    if pago.meta->>'status'='void' or nullif(pago.meta->>'voidedAt','') is not null then
      raise exception 'Ese cobro ya está anulado.';
    end if;
    intencion:=app_private.acreditacion_mp_del_recibo(pago);
    if intencion is not null then
      insert into public.mp_dues_void_reviews(payment_id,intent_id,member_number,provider_payment_id,amount,reason,requested_by)
        select pago.id,i.id,m.member_number,i.provider_payment_id,pago.amount,motivo,solicitante
        from public.mp_intents i join public.members m on m.id=i.member_id where i.id=intencion
        on conflict (payment_id) do nothing;
      revisiones:=revisiones+1;
    end if;
  end loop;
  if bloqueados<>cardinality(p_payment_ids) then raise exception 'No se encontró uno de los comprobantes.'; end if;
  if revisiones>0 then
    return jsonb_build_object('status','pending_review','count',revisiones);
  end if;
  foreach recibo in array p_payment_ids loop
    saldos:=saldos || jsonb_build_object(recibo::text,public.revert_dues_payment(recibo,motivo));
  end loop;
  return jsonb_build_object('status','voided','balances',saldos);
end $function$;

