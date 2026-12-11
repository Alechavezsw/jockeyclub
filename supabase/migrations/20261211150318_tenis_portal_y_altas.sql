-- El portal lee únicamente el auxiliar de su propia ficha. El alta de tenis
-- conserva la cuenta social y genera, una sola vez, el abono del mes actual.
-- Las funciones con privilegios quedan fuera de los esquemas de la Data API.
create schema if not exists member_api_private;
revoke all on schema member_api_private from public, anon;
grant usage on schema member_api_private to authenticated, service_role;

create or replace function member_api_private.list_member_fee_ledger_lines(p_member_number text)
returns setof public.fee_ledger_lines
language plpgsql stable security definer set search_path = ''
as $read_ledger$
declare
  v_number text := btrim(coalesce(p_member_number, ''));
begin
  if auth.uid() is null then
    raise exception 'Tenés que iniciar sesión para consultar la cuenta.' using errcode = '42501';
  end if;
  if v_number = '' or length(v_number) > 80 or not exists (
    select 1 from public.members m
    where m.member_number = v_number
      and (m.profile_id = auth.uid() or public.has_capability('members.read'))
  ) then
    raise exception 'No tenés permiso para consultar esta cuenta.' using errcode = '42501';
  end if;
  -- Los ceros y las filas cerradas también son información vigente. No usar
  -- aquí un filtro de pendiente: impediría probar que un abono ya fue pagado.
  return query select f.* from public.fee_ledger_lines f
    where f.member_number = v_number order by f.line_date, f.id;
end;
$read_ledger$;

create or replace function public.list_member_fee_ledger_lines(p_member_number text)
returns setof public.fee_ledger_lines
language sql stable security invoker set search_path = ''
as $$ select * from member_api_private.list_member_fee_ledger_lines(p_member_number) $$;

create or replace function member_api_private.list_tennis_member_accounts()
returns table(member_id uuid, member_number text, tennis_billing_owner text, fee_ledger_lines jsonb)
language plpgsql stable security definer set search_path = ''
as $tennis_accounts$
begin
  if auth.uid() is null or not public.has_capability('members.read') then
    raise exception 'No tenés permiso para consultar el padrón de tenis.' using errcode = '42501';
  end if;
  return query
  select m.id, m.member_number, m.meta->>'tennisBillingOwner', coalesce(f.lines, '[]'::jsonb)
  from public.members m
  left join lateral (
    select jsonb_agg(to_jsonb(l) order by l.line_date, l.id) lines
    from public.fee_ledger_lines l
    where l.member_number = m.member_number and public.mp_is_tennis_fee(l.type_label)
  ) f on true
  where public.member_is_operational(m, public.club_today())
    and (public.member_has_tennis_abono(m) or jsonb_array_length(coalesce(f.lines, '[]'::jsonb)) > 0)
  order by m.member_number;
end;
$tennis_accounts$;

create or replace function public.list_tennis_member_accounts()
returns table(member_id uuid, member_number text, tennis_billing_owner text, fee_ledger_lines jsonb)
language sql stable security invoker set search_path = ''
as $$ select * from member_api_private.list_tennis_member_accounts() $$;

create or replace function member_api_private.enroll_tennis_member(
  p_member_id uuid,
  p_idempotency_key text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $enroll_tennis$
declare
  v_member public.members%rowtype;
  v_period public.member_dues_periods%rowtype;
  v_previous_member jsonb;
  v_previous_request public.audit_logs%rowtype;
  v_today date := public.club_today();
  v_month date := date_trunc('month', v_today)::date;
  v_due date := date_trunc('month', v_today)::date + 9;
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_categories jsonb;
  v_enrolled boolean;
  v_existing_month boolean;
  v_paid_month boolean;
  v_replayed boolean := false;
  v_created boolean := false;
  v_tariff numeric;
  v_tariff_count integer;
  v_period_count integer;
  v_social_pending numeric;
  v_pending numeric;
  v_lines jsonb;
  v_source text;
  v_line_id text;
begin
  if auth.uid() is null or not public.has_capability('members.write') then
    raise exception 'No tenés permiso para agregar socios al abono de tenis.' using errcode = '42501';
  end if;
  if p_member_id is null or length(v_key) not between 8 and 160 then
    raise exception 'Falta el socio o la identificación del alta.' using errcode = '22023';
  end if;

  -- La misma solicitud nunca puede afectar dos fichas. El bloqueo de la ficha
  -- también serializa altas simultáneas realizadas desde distintas pantallas.
  perform pg_advisory_xact_lock(hashtextextended('tennis-enroll:' || v_key, 0));
  select * into v_previous_request from public.audit_logs
    where action = 'tennis.enroll' and payload->>'idempotencyKey' = v_key
    order by created_at limit 1;
  if found then
    if v_previous_request.entity_id is distinct from p_member_id then
      raise exception 'La solicitud de alta ya corresponde a otro socio.' using errcode = '22023';
    end if;
    v_replayed := true;
  end if;

  select * into v_member from public.members where id = p_member_id for update;
  if not found then
    raise exception 'No se encontró el socio.' using errcode = '22023';
  end if;
  if not public.member_is_operational(v_member, v_today)
     or v_member.status::text <> 'active' then
    raise exception 'El socio debe estar activo. Revisá su reincorporación antes de agregar tenis.' using errcode = '22023';
  end if;
  if lower(coalesce(v_member.tier::text, '')) ~ '(^|_)no_socio($|_)' then
    raise exception 'Primero completá el alta como socio en el padrón.' using errcode = '22023';
  end if;

  v_previous_member := jsonb_build_object(
    'meta', v_member.meta, 'disciplines', v_member.disciplines,
    'outstanding_balance', v_member.outstanding_balance,
    'next_due_date', v_member.next_due_date, 'overdue_since', v_member.overdue_since
  );
  v_enrolled := public.member_has_tennis_abono(v_member);
  select exists (
    select 1 from public.fee_ledger_lines f
    where f.member_number = v_member.member_number
      and f.line_date >= v_month and f.line_date < v_month + interval '1 month'
      and public.mp_is_tennis_fee(f.type_label)
  ) into v_existing_month;
  select exists (
    select 1 from public.member_payments p
    where p.member_id = p_member_id
      and lower(coalesce(p.meta->>'status', 'paid')) not in ('void', 'voided', 'anulado', 'cancelled', 'refunded')
      and nullif(p.meta->>'voidedAt', '') is null
      and (
        (p.meta->>'chargeScope' = 'abono_tenis'
          and (p.meta->'addonPeriodDueOns' @> jsonb_build_array(v_due::text)
            or p.meta->'periodDueOns' @> jsonb_build_array(v_due::text)))
        or exists (
          select 1 from jsonb_array_elements(case
            when jsonb_typeof(p.meta#>'{chargeBreakdown,items}') = 'array'
              then p.meta#>'{chargeBreakdown,items}' else '[]'::jsonb end) item
          where item->>'scope' = 'abono_tenis'
            and left(item->>'dueOn', 7) = to_char(v_month, 'YYYY-MM')
        )
      )
  ) into v_paid_month;

  if not v_replayed then
    if not v_enrolled and not v_existing_month and not v_paid_month then
      select count(*), max((tier->>'monthlyDues')::numeric)
        into v_tariff_count, v_tariff
      from public.app_settings s
      cross join lateral jsonb_array_elements(case
        when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) tier
      where s.key = 'member_tiers' and tier->>'id' = 'abono_tenis'
        and tier->>'isActive' = 'true'
        and coalesce(tier->>'monthlyDues', '') ~ '^[0-9]+([.][0-9]{1,2})?$';
      if v_tariff_count <> 1 or v_tariff is null or v_tariff <= 0 then
        raise exception 'Falta una tarifa activa de abono tenis. Revisá el catálogo antes de dar el alta.' using errcode = '22023';
      end if;
      if not exists (select 1 from public.fee_ledger_accounts
        where id = 'fca-abono_tenis' and is_active) then
        raise exception 'La cuenta de abonos de tenis no está disponible.' using errcode = '22023';
      end if;

      v_source := 'tennis-enrollment:' || p_member_id::text || ':' || to_char(v_month, 'YYYY-MM');
      v_line_id := 'fll-' || v_source;
      if exists (select 1 from public.member_dues_entries where source = v_source) then
        raise exception 'Existe un alta de tenis sin su detalle. Revisá el abono antes de repetirlo.' using errcode = '22023';
      end if;

      select count(*) into v_period_count from public.member_dues_periods
        where member_id = p_member_id and due_on >= v_month and due_on < v_month + interval '1 month';
      if v_period_count > 1 then
        raise exception 'El mes tiene más de un vencimiento. Revisá el desglose antes de agregar el abono.' using errcode = '22023';
      end if;
      select coalesce(sum(greatest(f.pending, 0)), 0) into v_social_pending
      from public.fee_ledger_lines f
      where f.member_number = v_member.member_number
        and f.line_date >= v_month and f.line_date < v_month + interval '1 month'
        and f.type_label ~* '(cuota social|socio|amet|individual|familiar)'
        and f.type_label !~* '(tenis|tennis|recargo|inter[eé]s|inscrip|ajuste)';
      if v_period_count = 1 then
        select * into strict v_period from public.member_dues_periods
          where member_id = p_member_id and due_on >= v_month and due_on < v_month + interval '1 month'
          for update;
        if abs(v_period.capital_open - v_social_pending) > 0.009 then
          raise exception 'Revisá el desglose de la cuota del mes antes de agregar el abono de tenis.' using errcode = '22023';
        end if;
      end if;

      insert into public.member_dues_entries(member_id, amount, kind, source, charge_scope)
        values (p_member_id, v_tariff, 'debt', v_source, 'abono_tenis');
      insert into public.fee_ledger_lines(
        id, account_id, member_number, member_name, dni, line_date, date_label,
        type_label, description, amount, collected, pending, source
      ) values (
        v_line_id, 'fca-abono_tenis', v_member.member_number, v_member.full_name,
        coalesce(v_member.document_number, ''), v_month, to_char(v_month, 'MM/YYYY'),
        'Cuota (ABONO TENIS)', 'Alta de abono tenis · ' || to_char(v_month, 'MM/YYYY'),
        v_tariff, 0, v_tariff, 'tennis_enrollment'
      );
      if v_period_count = 1 then
        -- Solo se agrega capital deportivo; la base social y su fecha se conservan.
        update public.member_dues_periods
          set capital = capital + v_tariff, capital_open = capital_open + v_tariff
          where member_id = p_member_id and due_on = v_period.due_on;
      elsif v_social_pending = 0 then
        insert into public.member_dues_periods(member_id, due_on, capital, capital_open, late_base)
          values (p_member_id, v_due, v_tariff, v_tariff, 0);
      end if;
      -- Si una deuda social previa solo tiene auxiliar, no se reconstruye desde
      -- el alta deportiva. La cotización de tenis admite ese modelo del libro.
      update public.fee_ledger_accounts set balance = coalesce(balance, 0) + v_tariff,
        updated_at = now() where id = 'fca-abono_tenis';
      v_created := true;
    end if;

    v_categories := case jsonb_typeof(v_member.meta->'cuotaCategories')
      when 'array' then v_member.meta->'cuotaCategories'
      when 'string' then jsonb_build_array(v_member.meta->>'cuotaCategories')
      else '[]'::jsonb end;
    if not exists (select 1 from jsonb_array_elements_text(v_categories) category
      where category ~* 'abono[_ ]?tenis') then
      v_categories := v_categories || jsonb_build_array('ABONO TENIS');
    end if;
    update public.members m
    set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('cuotaCategories', v_categories)
          || case when not v_enrolled or v_existing_month then
            jsonb_build_object('tennisBillingOwner', 'member') else '{}'::jsonb end
          || case when not (coalesce(m.meta, '{}'::jsonb) ? 'tennisEnrollment') then
            jsonb_build_object('tennisEnrollment', jsonb_build_object(
              'period', to_char(v_month, 'YYYY-MM'), 'at', now(), 'by', auth.uid(),
              'idempotencyKey', v_key)) else '{}'::jsonb end,
        disciplines = case when exists (
          select 1 from unnest(coalesce(m.disciplines, '{}'::text[])) d where d ~* '^tenn?is$'
        ) then m.disciplines else array_append(coalesce(m.disciplines, '{}'::text[]), 'Tenis') end,
        updated_at = now()
    where m.id = p_member_id;
  end if;

  select coalesce(jsonb_agg(to_jsonb(f) order by f.line_date, f.id), '[]'::jsonb)
    into v_lines from public.fee_ledger_lines f where f.member_number = v_member.member_number;
  select coalesce(sum(greatest(pending, 0)), 0) into v_pending from public.fee_ledger_lines
    where member_number = v_member.member_number and public.mp_is_tennis_fee(type_label)
      and line_date >= v_month and line_date < v_month + interval '1 month';
  -- El trigger mantiene el saldo desde el libro. Se actualiza además la copia
  -- del auxiliar para los consumidores que aún la reciben junto con la ficha.
  update public.members set meta = coalesce(meta, '{}'::jsonb)
    || jsonb_build_object('feeLedgerLines', v_lines), updated_at = now()
    where id = p_member_id returning * into v_member;

  if not v_replayed then
    insert into public.audit_logs(actor_id, action, entity_type, entity_id, payload)
    values (auth.uid(), 'tennis.enroll', 'members', p_member_id, jsonb_build_object(
      'idempotencyKey', v_key, 'periodDueOn', v_due, 'createdCharge', v_created,
      'amount', case when v_created then v_tariff else 0 end,
      'alreadyEnrolled', v_enrolled or v_existing_month or v_paid_month,
      'chargeSource', case when v_created then v_source end,
      'before', v_previous_member,
      'after', jsonb_build_object('meta', v_member.meta, 'disciplines', v_member.disciplines,
        'outstanding_balance', v_member.outstanding_balance,
        'next_due_date', v_member.next_due_date, 'overdue_since', v_member.overdue_since)
    ));
  end if;

  return jsonb_build_object(
    'member', to_jsonb(v_member) - 'card_number' - 'credential_token',
    'feeLedgerLines', v_lines,
    'amount', case when v_created then v_tariff else 0 end,
    'pendingAmount', v_pending, 'periodDueOn', v_due,
    'alreadyEnrolled', v_enrolled or v_existing_month or v_paid_month or v_replayed,
    'createdCharge', v_created, 'idempotent', v_replayed
  );
end;
$enroll_tennis$;

create or replace function public.enroll_tennis_member(p_member_id uuid, p_idempotency_key text)
returns jsonb language sql security invoker set search_path = ''
as $$ select member_api_private.enroll_tennis_member(p_member_id, p_idempotency_key) $$;

revoke all on function member_api_private.list_member_fee_ledger_lines(text) from public, anon;
revoke all on function member_api_private.enroll_tennis_member(uuid, text) from public, anon;
revoke all on function member_api_private.list_tennis_member_accounts() from public, anon;
revoke all on function public.list_member_fee_ledger_lines(text) from public, anon;
revoke all on function public.enroll_tennis_member(uuid, text) from public, anon;
revoke all on function public.list_tennis_member_accounts() from public, anon;
grant execute on function member_api_private.list_member_fee_ledger_lines(text) to authenticated, service_role;
grant execute on function member_api_private.enroll_tennis_member(uuid, text) to authenticated, service_role;
grant execute on function member_api_private.list_tennis_member_accounts() to authenticated, service_role;
grant execute on function public.list_member_fee_ledger_lines(text) to authenticated, service_role;
grant execute on function public.enroll_tennis_member(uuid, text) to authenticated, service_role;
grant execute on function public.list_tennis_member_accounts() to authenticated, service_role;

-- Un reintento POS de tenis debe recuperar el mismo recibo. Definición
-- completa para preservar todas las validaciones de importes, plan, cupón,
-- descuentos y tramos; solo cambia la selección de meses deportivos.
CREATE OR REPLACE FUNCTION public.assert_pos_idempotent_snapshot(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_pay jsonb := coalesce(p_payment, '{}'::jsonb);
  v_meta jsonb := case
    when jsonb_typeof(v_pay->'meta') = 'object' then v_pay->'meta'
    else '{}'::jsonb
  end;
  v_fin jsonb := case when jsonb_typeof(v_meta->'cardFinancing') = 'object'
    then v_meta->'cardFinancing' else '{}'::jsonb end;
  v_req jsonb := coalesce(p_periodos, '{}'::jsonb);
  v_method text := lower(nullif(btrim(coalesce(v_req->>'method', v_pay->>'method', '')), ''));
  v_stored_plan text;
  v_req_plan text;
  v_stored_pct numeric;
  v_req_pct numeric;
  v_stored_fin numeric;
  v_req_fin numeric;
  v_stored_mode text;
  v_req_mode text;
  v_stored_voucher numeric;
  v_req_voucher numeric;
  v_stored_ref text;
  v_req_ref text;
  v_stored_periods jsonb;
  v_req_periods jsonb;
  v_stored_splits jsonb;
  v_req_splits jsonb;
  v_s jsonb;
  v_r jsonb;
  v_i int;
  v_n int;
begin
  if abs(round(coalesce(nullif(v_pay->>'amount', '')::numeric, 0), 2) - round(p_importe, 2)) > 0.01 then
    raise exception 'Conflicto de idempotencia: el importe no coincide con el cobro original.';
  end if;
  if nullif(v_pay->>'member_id', '')::uuid is distinct from p_member_id then
    raise exception 'Conflicto de idempotencia: el socio no coincide con el cobro original.';
  end if;
  if lower(coalesce(v_pay->>'method', '')) is distinct from v_method then
    raise exception 'Conflicto de idempotencia: el medio no coincide con el cobro original.';
  end if;

  -- POS_DISCOUNT_IDEMPOTENCY_V1
  if round(coalesce(nullif(v_meta->>'discount', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'discount', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el descuento no coincide con el cobro original.';
  end if;
  if round(coalesce(nullif(v_meta->>'creditApplied', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'creditApplied', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el crédito no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'quota', '') is not null and nullif(v_meta->>'quota', '') is not null
     and abs((v_req->>'quota')::numeric - (v_meta->>'quota')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: el capital no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surcharge', '') is not null and nullif(v_meta->>'surcharge', '') is not null
     and abs((v_req->>'surcharge')::numeric - (v_meta->>'surcharge')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'financingBase', '') is not null
     and coalesce(nullif(v_fin->>'financingBase', ''), nullif(v_meta->>'financingBase', '')) is not null
     and abs((v_req->>'financingBase')::numeric -
       coalesce(nullif(v_fin->>'financingBase', '')::numeric, nullif(v_meta->>'financingBase', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la base financiable no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surchargeAmount', '') is not null
     and coalesce(nullif(v_fin->>'surchargeAmount', ''), nullif(v_meta->>'surchargeAmount', '')) is not null
     and abs((v_req->>'surchargeAmount')::numeric -
       coalesce(nullif(v_fin->>'surchargeAmount', '')::numeric, nullif(v_meta->>'surchargeAmount', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora del cupón no coincide con el cobro original.';
  end if;

  -- POS_TENNIS_IDEMPOTENCY_V1: el recibo deportivo conserva sus meses
  -- en addonPeriodDueOns; nunca tratarlos como meses de cuota social.
  if lower(coalesce(v_meta->>'chargeScope', '')) = 'abono_tenis'
     or lower(coalesce(v_req->>'chargeScope', '')) = 'abono_tenis' then
    if lower(coalesce(v_meta->>'chargeScope', ''))
       is distinct from lower(coalesce(v_req->>'chargeScope', '')) then
      raise exception 'Conflicto de idempotencia: el concepto no coincide con el cobro original.';
    end if;
    v_stored_periods := public.pos_normalize_due_ons(v_meta->'addonPeriodDueOns');
    if v_stored_periods = '[]'::jsonb then
      raise exception 'Conflicto de idempotencia: faltan los períodos del abono original.';
    end if;
  else
    -- B18: dueOns (cobroPeriods) ≡ periodDueOns persistidos de cuota social.
    v_stored_periods := public.pos_normalize_due_ons(v_meta);
  end if;
  v_req_periods := public.pos_normalize_due_ons(v_req);
  if v_stored_periods is distinct from v_req_periods then
    raise exception 'Conflicto de idempotencia: los períodos no coinciden con el cobro original.';
  end if;

  if v_method in ('tarjeta', 'pos') then
    v_stored_plan := lower(coalesce(
      nullif(v_meta->>'paymentPlanId', ''),
      nullif(v_fin->>'planId', ''),
      nullif(v_meta->'paymentPlanSnapshot'->>'id', ''),
      ''
    ));
    v_req_plan := lower(coalesce(nullif(v_req->>'paymentPlanId', ''), ''));
    if v_req_plan is distinct from v_stored_plan then
      raise exception 'Conflicto de idempotencia: el plan POS no coincide con el cobro original.';
    end if;

    v_stored_pct := coalesce(
      nullif(v_fin->>'percent', '')::numeric,
      nullif(v_fin->>'appliedPercent', '')::numeric,
      nullif(v_meta->'paymentPlanSnapshot'->>'financingPercent', '')::numeric
    );
    v_req_pct := coalesce(
      nullif(v_req->>'financingPercent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'percent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'appliedPercent', '')::numeric
    );
    -- Si el cliente omite el %, igual exige igualdad con lo persistido cuando hay tasa guardada:
    -- un reintento que cambie el interés vía otro canal se detecta por plan/importe financiero.
    if v_req_pct is not null and v_stored_pct is not null
       and abs(v_req_pct - v_stored_pct) > 0.0001 then
      raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
    end if;
    if v_req_pct is null and v_stored_pct is not null
       and nullif(v_req->>'paymentPlanId', '') is not null then
      -- Reintento sin cardFinancing pero con financingPercent omitido: contrastar plan snapshot.
      if abs(coalesce(nullif(v_req->>'financingPercent', '')::numeric, v_stored_pct) - v_stored_pct) > 0.0001 then
        raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
      end if;
    end if;

    v_stored_fin := coalesce(nullif(v_fin->>'financingAmount', '')::numeric, -1);
    v_req_fin := coalesce(
      nullif(v_req->'cardFinancing'->>'financingAmount', '')::numeric,
      nullif(v_req->>'financingFixed', '')::numeric
    );
    if v_req_fin is not null and v_stored_fin >= 0
       and abs(v_req_fin - v_stored_fin) > 0.01 then
      raise exception 'Conflicto de idempotencia: la financiación no coincide con el cobro original.';
    end if;

    v_stored_mode := coalesce(nullif(v_fin->>'mode', ''), nullif(v_meta->'paymentPlanSnapshot'->>'financingMode', ''), '');
    v_req_mode := coalesce(
      nullif(v_req->'cardFinancing'->>'mode', ''),
      nullif(v_req->>'financingMode', ''),
      v_stored_mode
    );
    if v_stored_mode <> '' and v_req_mode is distinct from v_stored_mode then
      raise exception 'Conflicto de idempotencia: la modalidad POS no coincide con el cobro original.';
    end if;

    v_stored_voucher := coalesce(
      nullif(v_meta->>'voucherAmount', '')::numeric,
      nullif(v_fin->>'voucherTotal', '')::numeric,
      nullif(v_fin->>'receiptVoucher', '')::numeric
    );
    v_req_voucher := coalesce(
      nullif(v_req->>'voucherAmount', '')::numeric,
      nullif(v_req->'receiptParse'->>'amount', '')::numeric,
      nullif(v_req->'cardFinancing'->>'voucherTotal', '')::numeric
    );
    if v_req_voucher is not null and v_stored_voucher is not null
       and abs(v_req_voucher - v_stored_voucher) > 0.01 then
      raise exception 'Conflicto de idempotencia: el cupón no coincide con el cobro original.';
    end if;

    v_stored_ref := lower(coalesce(
      nullif(btrim(coalesce(v_fin->>'authReference', '')), ''),
      nullif(btrim(coalesce(v_meta->'receiptParse'->>'reference', '')), ''),
      ''
    ));
    v_req_ref := lower(coalesce(
      nullif(btrim(coalesce(v_req->'receiptParse'->>'reference', '')), ''),
      nullif(btrim(coalesce(v_req->>'authReference', '')), ''),
      ''
    ));
    if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
      raise exception 'Conflicto de idempotencia: la referencia del comprobante no coincide.';
    end if;
  end if;

  if v_method = 'mixto' then
    v_stored_splits := case
      when jsonb_typeof(v_meta->'paymentSplits') = 'array' then v_meta->'paymentSplits'
      else '[]'::jsonb
    end;
    v_req_splits := case
      when jsonb_typeof(v_req->'paymentSplits') = 'array' then v_req->'paymentSplits'
      else '[]'::jsonb
    end;
    if jsonb_array_length(v_stored_splits) is distinct from jsonb_array_length(v_req_splits) then
      raise exception 'Conflicto de idempotencia: los tramos del mixto no coinciden.';
    end if;
    v_n := coalesce(jsonb_array_length(v_stored_splits), 0);
    for v_i in 0 .. greatest(v_n - 1, 0) loop
      exit when v_n = 0;
      v_s := v_stored_splits->v_i;
      v_r := v_req_splits->v_i;
      if lower(coalesce(v_s->>'method', '')) is distinct from lower(coalesce(v_r->>'method', '')) then
        raise exception 'Conflicto de idempotencia: el medio del tramo % no coincide.', v_i + 1;
      end if;
      if abs(coalesce(nullif(v_s->>'amount', '')::numeric, 0)
            - coalesce(nullif(v_r->>'amount', '')::numeric, 0)) > 0.01 then
        raise exception 'Conflicto de idempotencia: el importe del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'capitalAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'capitalAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'capitalAmount')::numeric - (v_r->>'capitalAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'surchargeAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'surchargeAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'surchargeAmount')::numeric - (v_r->>'surchargeAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      -- Si el original tiene capital/mora y el reintento los omite → conflicto.
      if (nullif(v_s->>'capitalAmount', '') is not null or nullif(v_s->>'surchargeAmount', '') is not null)
         and (nullif(v_r->>'capitalAmount', '') is null and nullif(v_r->>'surchargeAmount', '') is null) then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if lower(coalesce(v_s->>'method', '')) in ('tarjeta', 'pos') then
        if lower(coalesce(nullif(v_s->>'paymentPlanId', ''), nullif(v_s->'cardFinancing'->>'planId', ''), ''))
           is distinct from
           lower(coalesce(nullif(v_r->>'paymentPlanId', ''), nullif(v_r->'cardFinancing'->>'planId', ''), ''))
        then
          raise exception 'Conflicto de idempotencia: el plan POS del tramo % no coincide.', v_i + 1;
        end if;
        if coalesce(nullif(v_s->'cardFinancing'->>'mode', ''), '') <> ''
           and coalesce(nullif(v_r->'cardFinancing'->>'mode', ''), v_s->'cardFinancing'->>'mode')
             is distinct from (v_s->'cardFinancing'->>'mode') then
          raise exception 'Conflicto de idempotencia: la modalidad del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_pct := coalesce(
          nullif(v_s->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_s->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        v_req_pct := coalesce(
          nullif(v_r->>'financingPercent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        if v_req_pct is not null and v_stored_pct is not null
           and abs(v_req_pct - v_stored_pct) > 0.0001 then
          raise exception 'Conflicto de idempotencia: el interés del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_fin := coalesce(nullif(v_s->'cardFinancing'->>'financingAmount', '')::numeric, -1);
        v_req_fin := nullif(v_r->'cardFinancing'->>'financingAmount', '')::numeric;
        if v_req_fin is not null and v_stored_fin >= 0
           and abs(v_req_fin - v_stored_fin) > 0.01 then
          raise exception 'Conflicto de idempotencia: la financiación del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_voucher := coalesce(
          nullif(v_s->>'voucherAmount', '')::numeric,
          nullif(v_s->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        v_req_voucher := coalesce(
          nullif(v_r->>'voucherAmount', '')::numeric,
          nullif(v_r->'receiptParse'->>'amount', '')::numeric,
          nullif(v_r->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        if v_req_voucher is not null and v_stored_voucher is not null
           and abs(v_req_voucher - v_stored_voucher) > 0.01 then
          raise exception 'Conflicto de idempotencia: el cupón del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_ref := lower(coalesce(
          nullif(btrim(coalesce(v_s->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_s->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        v_req_ref := lower(coalesce(
          nullif(btrim(coalesce(v_r->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_r->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
          raise exception 'Conflicto de idempotencia: la referencia del tramo % no coincide.', v_i + 1;
        end if;
      end if;
    end loop;
  end if;
end;
$function$;

notify pgrst, 'reload schema';
