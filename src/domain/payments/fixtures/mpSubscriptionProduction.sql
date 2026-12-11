-- Funciones de producción verificadas el 11/12/2026. Sólo definiciones, sin datos.
-- Fixture local para probar el imputador FIFO y las guardas con socios ficticios.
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
$function$;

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

  -- reinstatement_collection_guard_v1
  if app_private.reinstatement_remaining(p_member_id)>0.009 then
    if exists(select 1 from public.member_payments p where p.id=p_payment_id and p.meta->>'chargeScope'='abono_tenis') then return null; end if;
    select app_private.reinstatement_social_schedule(p,p_schedule) into v_schedule from public.member_payments p where p.id=p_payment_id and p.member_id=p_member_id;
    if not found then raise exception 'Falta el recibo de la imputación social.' using errcode='22023'; end if;
  end if;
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
  -- reinstatement_imputation_sources_v1
  v_old:=greatest(0,v_old-app_private.reinstatement_remaining(p_member_id));

  select coalesce(sum(capital_open), 0) into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0
    and due_on > date '1900-01-10'
    and not app_private.reinstatement_period_financed(p_member_id,due_on);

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
    and not app_private.reinstatement_period_financed(p_member_id,due_on)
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
$function$;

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

  -- reinstatement_balance_floor_v1
  if app_private.reinstatement_remaining(new.member_id)>0.009 and not coalesce(
    current_setting('app.reinstatement_payment_case',true)=new.meta->>'reinstatementCaseId'
    and exists(select 1 from app_private.reinstatement_cases c where c.id::text=new.meta->>'reinstatementCaseId' and c.member_id=new.member_id),false) then
    v_old:=greatest(0,v_old-app_private.reinstatement_remaining(new.member_id));
    if v_scope in ('','cuota_social') then
      v_schedule:=app_private.reinstatement_social_schedule(new,v_schedule);
    end if;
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
$function$;

