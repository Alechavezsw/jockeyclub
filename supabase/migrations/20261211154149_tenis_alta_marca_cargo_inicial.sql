-- El cargo inicial de tenis ya está liquidado en el auxiliar y en el libro.
-- Guardar la evidencia en la marca permite excluir solo ese abono del mismo
-- mes en la liquidación posterior; no exime cuota social ni períodos futuros.
-- Los reintentos y altas sin nuevo cargo conservan una marca previa. Una
-- re-alta que sí crea deuda nueva marca su período; la auditoría guarda el antes.
-- Preflight del 11/12/2026: cero auditorías tennis.enroll y cero marcas antiguas.
-- No hay datos históricos para completar ni se alteran importes existentes.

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
      -- Una promoción pendiente conserva su paquete original. No crear otro
      -- cargo si ese mismo abono ya espera ser imputado desde el paquete.
      if exists (
        select 1 from public.fee_period_closures c
        cross join lateral jsonb_array_elements(case
          when jsonb_typeof(c.pack->'charges') = 'array' then c.pack->'charges'
          else '[]'::jsonb end) charge
        where c.status = 'pending'
          and c.year = extract(year from v_month)::integer
          and c.month = extract(month from v_month)::integer
          and charge->>'memberId' = v_member.member_number
          and charge->>'tierId' = 'abono_tenis'
          and case when btrim(coalesce(charge->>'addAmount', ''))
            ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
            then (charge->>'addAmount')::numeric else 0 end > 0
      ) then
        raise exception 'El abono de tenis de este mes ya está incluido en una liquidación pendiente. Procesala o corregila antes de agregar el abono.'
          using errcode = '22023';
      end if;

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
          || case when v_created or not (coalesce(m.meta, '{}'::jsonb) ? 'tennisEnrollment') then
            jsonb_build_object('tennisEnrollment', jsonb_build_object(
              'period', to_char(v_month, 'YYYY-MM'), 'at', now(), 'by', auth.uid(),
              'idempotencyKey', v_key, 'createdCharge', v_created)) else '{}'::jsonb end,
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

notify pgrst, 'reload schema';
