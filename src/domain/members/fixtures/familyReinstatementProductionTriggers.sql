-- Funciones y triggers reales; no contiene datos de personas.
-- app_private.guard_social_billing_exclusion()
CREATE OR REPLACE FUNCTION app_private.guard_social_billing_exclusion()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_old jsonb := 'false'::jsonb;
  v_new jsonb;
  v_previous_resume jsonb;
  v_resume text;
begin
  if tg_op = 'UPDATE' then
    v_old := coalesce(old.meta->'socialBillingExcluded', 'false'::jsonb);
    v_previous_resume := old.meta->'socialBillingResumeFrom';
    if old.meta ? 'socialBillingExcluded'
      and not (coalesce(new.meta, '{}'::jsonb) ? 'socialBillingExcluded') then
      new.meta := coalesce(new.meta, '{}'::jsonb) ||
        jsonb_build_object('socialBillingExcluded', v_old);
    end if;
  end if;
  v_new := coalesce(new.meta->'socialBillingExcluded', 'false'::jsonb);
  if v_new not in ('true'::jsonb, 'false'::jsonb) then
    raise exception 'socialBillingExcluded debe ser booleano';
  end if;
  if v_new is distinct from v_old and not (
    (auth.uid() is not null and (
      public.user_has_role('superadmin') or public.current_role() = 'superadmin'
    ))
    or (auth.uid() is null and (
      coalesce(auth.role(), '') = 'service_role'
      or session_user in ('postgres', 'supabase_admin')
    ))
  ) then
    raise exception 'Solo un superadministrador puede cambiar la exclusión de cuota social.'
      using errcode = '42501';
  end if;
  -- Una transición autorizada abre el circuito desde el mes siguiente.
  if v_old = 'true'::jsonb and v_new = 'false'::jsonb then
    v_resume := to_char(date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires') + interval '1 month', 'YYYY-MM');
    if coalesce(v_previous_resume #>> '{}', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      v_resume := greatest(v_resume, v_previous_resume #>> '{}');
    end if;
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('socialBillingResumeFrom', v_resume);
  elsif v_previous_resume is not null then
    if new.meta ? 'socialBillingResumeFrom' and new.meta->'socialBillingResumeFrom' is distinct from v_previous_resume then
      raise exception 'No se puede alterar el período de retorno social.';
    end if;
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('socialBillingResumeFrom', v_previous_resume);
  elsif new.meta ? 'socialBillingResumeFrom' then
    raise exception 'El período de retorno social se establece al cerrar la recuperación.';
  end if;
  return new;
end;
$function$;


-- app_private.preparar_integrantes_alta()
CREATE OR REPLACE FUNCTION app_private.preparar_integrantes_alta()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  solicitud jsonb := new.meta->'solicitudAltaFamiliar';
  persona jsonb;
  doc text;
  documentos text[] := array[regexp_replace(coalesce(new.document_number,''),'[^0-9]','','g')];
begin
  for persona in select value from jsonb_array_elements(solicitud->'integrantes') loop
    if nullif(btrim(persona->>'name'),'') is null or (persona->>'id')::uuid is null then
      raise exception 'Completá el nombre y la identificación de cada integrante.';
    end if;
    perform nullif(persona->>'birthDate','')::date;
    doc := nullif(regexp_replace(coalesce(persona->>'documentNumber',''),'[^0-9]','','g'),'');
    if doc is not null then
      if doc=any(documentos) or exists(select 1 from public.members m
          where regexp_replace(coalesce(m.document_number,''),'[^0-9]','','g')=doc) then
        raise exception 'El DNI de % está repetido o ya tiene ficha. Revisalo antes del alta.',persona->>'name';
      end if;
      documentos := array_append(documentos,doc);
    end if;
  end loop;
  insert into public.alta_familia_pendiente(titular_id,integrantes,requiere_cobro)
    values(new.id,solicitud->'integrantes',(solicitud->>'requiereCobro')::boolean);
  new.meta := new.meta - 'solicitudAltaFamiliar';
  return new;
end $function$;


-- app_private.proteger_recibo_mp_acreditado()
CREATE OR REPLACE FUNCTION app_private.proteger_recibo_mp_acreditado()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if app_private.acreditacion_mp_del_recibo(old) is not null then
    raise exception 'Mercado Pago ya acreditó este cobro. Actualizá Connect y solicitá la revisión de la devolución en Conciliación.';
  end if;
  return new;
end $function$;


-- app_private.record_family_link_change()
CREATE OR REPLACE FUNCTION app_private.record_family_link_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  old_link text := nullif(btrim(old.meta->>'familyPrincipalNumber'), '');
  new_link text := nullif(btrim(new.meta->>'familyPrincipalNumber'), '');
  is_baja boolean := new_link is null and old_link is distinct from old.member_number
    and (new.meta->'lastLifecycle'->>'action' = 'delete' or new.status::text = 'inactive')
    and (new.meta->'lastLifecycle' is distinct from old.meta->'lastLifecycle'
      or new.status is distinct from old.status or new.meta->>'bajaRegistradaAt' is distinct from old.meta->>'bajaRegistradaAt');
begin
  insert into app_private.family_audit_events(member_id, actor_id, kind, previous_principal, next_principal)
  values (new.id, auth.uid(), case when is_baja then 'baja' else 'cambio' end, old_link, new_link);
  return null;
end;
$function$;


-- app_private.stamp_member_frozen_agreement_summary()
CREATE OR REPLACE FUNCTION app_private.stamp_member_frozen_agreement_summary()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare resumen jsonb;
begin
  select jsonb_build_object('id',v.id,'status',v.status,'original_amount',v.original_amount,
    'remaining_amount',v.remaining_amount,'paid_amount',v.paid_amount,'no_repricing',v.no_repricing,
    'no_surcharge',v.no_surcharge,'periods',v.periods)
    into resumen from public.member_dues_frozen_agreement_balances v where v.member_id=new.id and v.status='active';
  new.meta:=jsonb_set(coalesce(new.meta,'{}'::jsonb),'{frozenDuesAgreement}',coalesce(resumen,'null'::jsonb));
  return new;
end $function$;


-- app_private.sync_member_dates_from_receipt()
CREATE OR REPLACE FUNCTION app_private.sync_member_dates_from_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_period date;
  v_next date;
  v_balance numeric;
  v_open numeric;
  v_due numeric;
  v_member_number text;
BEGIN
  IF NEW.member_id IS NULL OR coalesce(NEW.amount,0) <= 0 THEN RETURN NEW; END IF;
  IF lower(coalesce(NEW.meta->>'status','')) IN ('void','rejected','cancelled','refunded') THEN RETURN NEW; END IF;
  IF NEW.concept ILIKE '%tenis%' OR NEW.concept ILIKE '%abono deportivo%' OR NEW.concept ILIKE '%reserva%' OR NEW.concept ILIKE '%pileta%'
     OR coalesce(NEW.meta->>'discountDetail','') ILIKE '%tenis%' THEN RETURN NEW; END IF;
  IF NOT (NEW.concept ILIKE '%cuota%' OR NEW.concept ILIKE '%socio familiar%'
       OR NEW.concept ILIKE '%socio individual%' OR NEW.meta->>'importKind'='Cuotas') THEN RETURN NEW; END IF;

  -- Los descuentos deben validarse en el flujo de cobro original; nunca aquí.
  IF coalesce(NEW.meta->>'discount','') ~ '^[0-9]+([.][0-9]+)?$'
     AND (NEW.meta->>'discount')::numeric > 0 THEN RETURN NEW; END IF;

  IF NEW.period_label ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    v_period := make_date(split_part(NEW.period_label,'-',1)::int,split_part(NEW.period_label,'-',2)::int,1);
  ELSIF NEW.period_label ~ '^(0[1-9]|1[0-2])/[0-9]{4}$' THEN
    v_period := make_date(split_part(NEW.period_label,'/',2)::int,split_part(NEW.period_label,'/',1)::int,1);
  ELSE RETURN NEW; END IF;

  SELECT member_number INTO v_member_number FROM public.members WHERE id=NEW.member_id AND status='active';
  IF v_member_number IS NULL THEN RETURN NEW; END IF;

  SELECT greatest(
    coalesce((SELECT max(d.capital) FROM public.member_dues_periods d
              WHERE d.member_id=NEW.member_id AND date_trunc('month',d.due_on)=v_period),0),
    coalesce((SELECT max(l.amount) FROM public.fee_ledger_lines l
              WHERE l.member_number=v_member_number AND l.account_id IN ('fca-31','fca-33','fca-socio_familiar_amet','fca-socio_individual_amet')
                AND date_trunc('month',l.line_date)=v_period),0)
  ) INTO v_due;

  -- Sin una cuota/documento base para el período no se deduce cobertura.
  IF v_due < 0.01 OR NEW.amount + 0.01 < v_due THEN RETURN NEW; END IF;

  SELECT public.member_dues_balance(NEW.member_id) INTO v_balance;
  SELECT coalesce(sum(capital_open),0) INTO v_open
  FROM public.member_dues_periods WHERE member_id=NEW.member_id;
  IF coalesce(v_balance,0) > 0.01 OR coalesce(v_open,0) > 0.01 THEN RETURN NEW; END IF;

  v_next := (v_period + interval '1 month' + interval '9 days')::date;
  UPDATE public.members m
  SET next_due_date=greatest(coalesce(m.next_due_date,v_next),v_next),overdue_since=NULL
  WHERE m.id=NEW.member_id AND m.status='active' AND m.outstanding_balance <= 0.01
  AND (m.next_due_date IS NULL OR m.next_due_date < v_next OR m.overdue_since IS NOT NULL);

  RETURN NEW;
END;
$function$;


-- assert_entry_balanced_on_post()
CREATE OR REPLACE FUNCTION public.assert_entry_balanced_on_post()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare v_debit numeric(14,2); v_credit numeric(14,2); v_closed boolean;
begin
  if new.status = 'posted' and old.status is distinct from 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0) into v_debit, v_credit
    from public.journal_lines where journal_entry_id = new.id;
    if v_debit = 0 or v_debit <> v_credit then
      raise exception 'No se puede publicar un asiento desbalanceado (debe %, haber %)', v_debit, v_credit;
    end if;
    select is_closed into v_closed from public.fiscal_periods where id = new.fiscal_period_id;
    if v_closed then raise exception 'El período fiscal está cerrado'; end if;
    new.posted_at := coalesce(new.posted_at, now());
  end if;
  if old.status = 'posted' and new.status = 'draft' then
    raise exception 'Un asiento publicado no puede volver a borrador; anúlelo (void)';
  end if;
  return new;
end; $function$;


-- assert_journal_balanced()
CREATE OR REPLACE FUNCTION public.assert_journal_balanced()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare v_debit numeric(14,2); v_credit numeric(14,2); v_status public.entry_status;
begin
  select status into v_status from public.journal_entries where id = coalesce(new.journal_entry_id, old.journal_entry_id);
  select coalesce(sum(debit),0), coalesce(sum(credit),0) into v_debit, v_credit
  from public.journal_lines where journal_entry_id = coalesce(new.journal_entry_id, old.journal_entry_id);
  if v_status = 'posted' and v_debit <> v_credit then
    raise exception 'Asiento desbalanceado: debe % != haber %', v_debit, v_credit;
  end if;
  if v_status = 'posted' and v_debit = 0 then
    raise exception 'Asiento publicado sin importes';
  end if;
  return coalesce(new, old);
end; $function$;


-- colonia_forbid_member_balance_touch()
CREATE OR REPLACE FUNCTION public.colonia_forbid_member_balance_touch()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if tg_op = 'UPDATE'
     and coalesce(new.outstanding_balance, 0) is distinct from coalesce(old.outstanding_balance, 0)
     and coalesce(current_setting('jc.colonia_tx', true), 'off') = 'on'
  then
    raise exception 'Abortado: un movimiento de Colonia no puede modificar members.outstanding_balance.';
  end if;
  return new;
end;
$function$;


-- guard_member_profile_identity()
CREATE OR REPLACE FUNCTION public.guard_member_profile_identity()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_reason text;
begin
  if new.profile_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.profile_id is not distinct from old.profile_id then
    return new;
  end if;

  v_reason := public.portal_identity_block_reason(new.id, null, null, new.profile_id);
  if v_reason is not null then
    raise exception '%', v_reason
      using errcode = '23514';
  end if;
  return new;
end;
$function$;


-- keep_member_dues_balance()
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
$function$;


-- member_payment_attach_period_adjustments()
CREATE OR REPLACE FUNCTION public.member_payment_attach_period_adjustments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_dues text[];
  v_list jsonb;
begin
  if new.meta is null or jsonb_typeof(new.meta->'periodDueOns') is distinct from 'array' then
    return new;
  end if;
  if coalesce(new.meta->>'status', 'paid') in ('void', 'cancelled') then
    return new;
  end if;

  select coalesce(array_agg(distinct left(coalesce(e->>'dueOn', trim(both '"' from e::text)), 7)), '{}')
    into v_dues
  from jsonb_array_elements(new.meta->'periodDueOns') e;

  if cardinality(v_dues) = 0 then
    return new;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id,
      'dueOn', to_char(a.due_on, 'YYYY-MM-DD'),
      'action', a.action,
      'capital', a.capital,
      'previousCapitalOpen', a.previous_capital_open,
      'reason', a.reason,
      'by', a.created_by_name,
      'byId', a.created_by,
      'at', a.created_at
    ) order by a.due_on), '[]'::jsonb)
    into v_list
  from public.dues_period_adjustments a
  where a.member_id = new.member_id
    and a.voided_at is null
    and a.action = 'set'
    and to_char(a.due_on, 'YYYY-MM') = any (v_dues);

  if jsonb_array_length(v_list) > 0 then
    new.meta := new.meta || jsonb_build_object('periodAdjustments', v_list);
  elsif new.meta ? 'periodAdjustments' and tg_op = 'INSERT' then
    -- El navegador no puede inventar un ajuste.
    new.meta := new.meta - 'periodAdjustments';
  end if;
  return new;
end;
$function$;


-- member_payment_mark_period_adjustments()
CREATE OR REPLACE FUNCTION public.member_payment_mark_period_adjustments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if new.meta is null or jsonb_typeof(new.meta->'periodAdjustments') is distinct from 'array' then
    return new;
  end if;
  update public.dues_period_adjustments a
  set applied_payment_ids = array_append(a.applied_payment_ids, new.id)
  where a.id in (
      select (e->>'id')::uuid
      from jsonb_array_elements(new.meta->'periodAdjustments') e
      where (e->>'id') ~ '^[0-9a-f-]{36}$'
    )
    and not (new.id = any (a.applied_payment_ids));
  return new;
end;
$function$;


-- member_payment_posts_dues()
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
$function$;


-- member_payments_stamp_idempotency_key()
CREATE OR REPLACE FUNCTION public.member_payments_stamp_idempotency_key()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if coalesce(btrim(new.idempotency_key), '') = '' then
    new.idempotency_key := nullif(btrim(new.meta->>'idempotencyKey'), '');
  elsif coalesce(btrim(new.meta->>'idempotencyKey'), '') = '' then
    new.meta := coalesce(new.meta, '{}'::jsonb)
      || jsonb_build_object('idempotencyKey', new.idempotency_key);
  end if;
  return new;
end;
$function$;


-- member_payments_stamp_tenis_scope()
CREATE OR REPLACE FUNCTION public.member_payments_stamp_tenis_scope()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if new.concept is not null
     and lower(left(btrim(new.concept), 11)) = 'abono tenis'
     and coalesce(new.meta->>'chargeScope', '') = '' then
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('chargeScope', 'abono_tenis');
  end if;
  if coalesce(new.meta->>'chargeScope', '') in ('abono_tenis', 'tenis')
     and coalesce(new.meta->>'chargeScope', '') <> 'abono_tenis' then
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('chargeScope', 'abono_tenis');
  end if;
  return new;
end;
$function$;


-- preserve_verified_member_tenure()
CREATE OR REPLACE FUNCTION public.preserve_verified_member_tenure()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  k text;
  verified integer;
begin
  new.meta := coalesce(new.meta, '{}'::jsonb);
  if old.meta is not null then
    foreach k in array array[
      'verifiedTenureYears',
      'verifiedTenureAsOf',
      'verifiedTenureSource',
      'tenureOriginalJoinDatePendingReview',
      'duesCoveredThrough',
      'duesCoveredThroughSource'
    ] loop
      if old.meta ? k and not (new.meta ? k) then
        new.meta := jsonb_set(new.meta, array[k], old.meta -> k, true);
      end if;
    end loop;
  end if;

  if new.meta ? 'verifiedTenureYears'
     and jsonb_typeof(new.meta -> 'verifiedTenureYears') = 'number'
     and (new.meta ->> 'verifiedTenureYears') ~ '^([0-9]|[1-9][0-9]|1[01][0-9]|120)$'
  then
    verified := (new.meta ->> 'verifiedTenureYears')::integer;
    new.years_active := verified;
  end if;
  return new;
end;
$function$;


-- reject_member_privileged_columns()
CREATE OR REPLACE FUNCTION public.reject_member_privileged_columns()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if current_user in ('authenticated', 'anon') then
    if new.tier is distinct from old.tier
       or new.status is distinct from old.status
       or new.meta is distinct from old.meta then
      raise exception 'tier, status y meta no se editan por la API.';
    end if;
  end if;
  return new;
end;
$function$;


-- reject_nonoperational_member_write()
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
$function$;


-- reject_waived_surcharge()
CREATE OR REPLACE FUNCTION public.reject_waived_surcharge()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if coalesce(new.meta->>'waiveSurcharge', '') in ('true', 't', '1')
     or coalesce(nullif(new.meta->>'waivedSurcharge', '')::numeric, 0) > 0 then
    raise exception 'El recargo no se perdona al cobrar.';
  end if;
  return new;
end;
$function$;


-- set_updated_at()
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;


-- stash_member_card_number()
CREATE OR REPLACE FUNCTION public.stash_member_card_number()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  digits text := regexp_replace(coalesce(new.card_number, ''), '\D', '', 'g');
begin
  if length(digits) >= 13 then
    if auth.uid() is not null
       and coalesce(current_setting('jockey.card_write', true), '') is distinct from '1'
       and not public.can_read_member_cards() then
      raise exception 'Sin permiso para ver el numero de tarjeta.' using errcode = '42501';
    end if;
    insert into public.member_card_vault (member_id, card_number)
    values (new.id, digits)
    on conflict (member_id) do update
      set card_number = excluded.card_number,
          updated_at = now();
    new.card_last4 := right(digits, 4);
    new.card_number := null;
    return new;
  end if;

  if length(digits) > 0 then
    new.card_number := null;
    if new.card_last4 is null or new.card_last4 = '' then
      new.card_last4 := right(digits, 4);
    end if;
  end if;
  return new;
end;
$function$;


-- sync_dues_open_snapshot()
CREATE OR REPLACE FUNCTION public.sync_dues_open_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member uuid;
  v_rows jsonb;
  v_capital numeric;
begin
  v_member := coalesce(new.member_id, old.member_id);
  if v_member is null then
    return coalesce(new, old);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', to_char(due_on, 'YYYY-MM-DD'),
      'capital', capital_open,
      'lateBase', late_base
    ) order by due_on), '[]'::jsonb),
    coalesce(sum(capital_open), 0)
  into v_rows, v_capital
  from public.member_dues_periods
  where member_id = v_member
    and capital_open > 0
    and due_on > date '1900-01-10';

  update public.members
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
    'duesOpenPeriods', v_rows,
    'unpaidCapital', round(v_capital, 2)
  )
  where id = v_member;

  return coalesce(new, old);
end;
$function$;


-- zero_exempt_member_dues()
CREATE OR REPLACE FUNCTION public.zero_exempt_member_dues()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if public.member_is_dues_exempt(new) then
    new.overdue_since := null;
    -- No pisar deuda de tenis: el saldo lo fija keep_member_dues_balance vía entries.
    new.outstanding_balance := public.member_dues_balance(new.id);
  end if;
  return new;
end;
$function$;


CREATE TRIGGER journal_entries_post_trg BEFORE UPDATE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION assert_entry_balanced_on_post();
CREATE TRIGGER journal_updated_at BEFORE UPDATE ON public.journal_entries FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER journal_lines_balance_trg AFTER INSERT OR DELETE OR UPDATE ON public.journal_lines FOR EACH ROW EXECUTE FUNCTION assert_journal_balanced();
CREATE TRIGGER trg_sync_dues_open_snapshot AFTER INSERT OR DELETE OR UPDATE ON public.member_dues_periods FOR EACH ROW EXECUTE FUNCTION sync_dues_open_snapshot();
CREATE TRIGGER member_payments_stamp_tenis_scope BEFORE INSERT OR UPDATE OF concept, meta ON public.member_payments FOR EACH ROW EXECUTE FUNCTION member_payments_stamp_tenis_scope();
CREATE TRIGGER proteger_anulacion_mp BEFORE UPDATE OF meta ON public.member_payments FOR EACH ROW WHEN ((((lower(COALESCE((new.meta ->> 'status'::text), ''::text)) = ANY (ARRAY['void'::text, 'anulado'::text, 'cancelled'::text, 'refunded'::text])) OR (NULLIF((new.meta ->> 'voidedAt'::text), ''::text) IS NOT NULL)) AND (((new.meta ->> 'status'::text) IS DISTINCT FROM (old.meta ->> 'status'::text)) OR ((new.meta ->> 'voidedAt'::text) IS DISTINCT FROM (old.meta ->> 'voidedAt'::text))))) EXECUTE FUNCTION app_private.proteger_recibo_mp_acreditado();
CREATE TRIGGER trg_member_payment_attach_period_adjustments BEFORE INSERT OR UPDATE OF meta ON public.member_payments FOR EACH ROW EXECUTE FUNCTION member_payment_attach_period_adjustments();
CREATE TRIGGER trg_member_payment_mark_period_adjustments AFTER INSERT OR UPDATE OF meta ON public.member_payments FOR EACH ROW EXECUTE FUNCTION member_payment_mark_period_adjustments();
CREATE TRIGGER trg_member_payment_posts_dues AFTER INSERT ON public.member_payments FOR EACH ROW EXECUTE FUNCTION member_payment_posts_dues();
CREATE TRIGGER trg_member_payments_idempotency_key BEFORE INSERT OR UPDATE ON public.member_payments FOR EACH ROW EXECUTE FUNCTION member_payments_stamp_idempotency_key();
CREATE TRIGGER trg_reject_inactive_member_payment BEFORE INSERT ON public.member_payments FOR EACH ROW EXECUTE FUNCTION reject_nonoperational_member_write();
CREATE TRIGGER trg_reject_waived_surcharge BEFORE INSERT OR UPDATE ON public.member_payments FOR EACH ROW EXECUTE FUNCTION reject_waived_surcharge();
CREATE TRIGGER trg_zz_sync_member_due_dates_from_receipt AFTER INSERT ON public.member_payments FOR EACH ROW EXECUTE FUNCTION app_private.sync_member_dates_from_receipt();
CREATE TRIGGER family_audit_link_changed AFTER UPDATE OF meta ON public.members FOR EACH ROW WHEN ((NULLIF(btrim((old.meta ->> 'familyPrincipalNumber'::text)), ''::text) IS DISTINCT FROM NULLIF(btrim((new.meta ->> 'familyPrincipalNumber'::text)), ''::text))) EXECUTE FUNCTION app_private.record_family_link_change();
CREATE TRIGGER members_profile_identity_guard BEFORE INSERT OR UPDATE OF profile_id ON public.members FOR EACH ROW EXECUTE FUNCTION guard_member_profile_identity();
CREATE TRIGGER members_updated_at BEFORE UPDATE ON public.members FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER preparar_integrantes_alta BEFORE INSERT ON public.members FOR EACH ROW WHEN ((new.meta ? 'solicitudAltaFamiliar'::text)) EXECUTE FUNCTION app_private.preparar_integrantes_alta();
CREATE TRIGGER trg_colonia_forbid_member_balance BEFORE UPDATE OF outstanding_balance ON public.members FOR EACH ROW EXECUTE FUNCTION colonia_forbid_member_balance_touch();
CREATE TRIGGER trg_guard_social_billing_exclusion BEFORE INSERT OR UPDATE OF meta ON public.members FOR EACH ROW EXECUTE FUNCTION app_private.guard_social_billing_exclusion();
CREATE TRIGGER trg_member_dues_balance BEFORE INSERT OR UPDATE ON public.members FOR EACH ROW EXECUTE FUNCTION keep_member_dues_balance();
CREATE TRIGGER trg_preserve_verified_member_tenure BEFORE UPDATE OF meta, years_active ON public.members FOR EACH ROW EXECUTE FUNCTION preserve_verified_member_tenure();
CREATE TRIGGER trg_reject_member_privileged_columns BEFORE UPDATE OF tier, status, meta ON public.members FOR EACH ROW EXECUTE FUNCTION reject_member_privileged_columns();
CREATE TRIGGER trg_stash_member_card_number BEFORE INSERT OR UPDATE OF card_number ON public.members FOR EACH ROW EXECUTE FUNCTION stash_member_card_number();
CREATE TRIGGER trg_zero_exempt_member_dues BEFORE INSERT OR UPDATE OF outstanding_balance, overdue_since, tier, meta ON public.members FOR EACH ROW EXECUTE FUNCTION zero_exempt_member_dues();
CREATE TRIGGER trg_zz_stamp_member_frozen_agreement_summary BEFORE UPDATE OF meta ON public.members FOR EACH ROW WHEN (((old.meta ? 'frozenDuesAgreement'::text) OR (new.meta ? 'frozenDuesAgreement'::text))) EXECUTE FUNCTION app_private.stamp_member_frozen_agreement_summary();

