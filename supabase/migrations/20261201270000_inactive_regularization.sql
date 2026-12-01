-- Regularización individual de un inactivo.
-- No cobra, no reactiva, no toca caja ni los convenios congelados de socios activos.

create table if not exists public.inactive_reinstatement_runs (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  idempotency_key text not null,
  modality text not null,
  agreement_id uuid,
  periods text[] not null default '{}',
  original_capital numeric(14, 2) not null,
  updated_capital numeric(14, 2) not null,
  waived_surcharge numeric(14, 2) not null,
  credits_applied numeric(14, 2) not null,
  adjustment numeric(14, 2) not null,
  balance_before numeric(14, 2) not null,
  balance_after numeric(14, 2) not null,
  residual numeric(14, 2) not null,
  entry_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (member_id, idempotency_key)
);

create table if not exists public.inactive_reinstatement_periods (
  member_id uuid not null references public.members (id),
  period text not null,
  run_id uuid not null references public.inactive_reinstatement_runs (id),
  original_capital numeric(14, 2) not null,
  updated_capital numeric(14, 2) not null,
  primary key (member_id, period)
);

alter table public.inactive_reinstatement_runs enable row level security;
alter table public.inactive_reinstatement_periods enable row level security;
revoke all on public.inactive_reinstatement_runs from public, anon, authenticated;
revoke all on public.inactive_reinstatement_periods from public, anon, authenticated;

create or replace function public.cobro_period_surcharge_open(
  p_member_id uuid,
  p_due date,
  p_late_base numeric,
  p_capital_open numeric,
  p_today date
)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
    when public.cobro_due_is_frozen(p_member_id, p_due) then 0
    when exists (
      select 1 from public.inactive_reinstatement_periods r
      where r.member_id = p_member_id
        and r.period = to_char(p_due, 'YYYY-MM')
    ) then 0
    when p_today > p_due and p_due > date '1900-01-10' then round(
      coalesce(
        nullif(p_late_base, 0),
        case when p_due >= date '2026-10-10' then p_capital_open else 0 end
      ) * 0.10,
      2
    )
    else 0
  end;
$$;

drop function if exists public.list_inactive_debt_plan(text, text);

create function public.list_inactive_debt_plan(
  p_klass text default null,
  p_number text default null
)
returns table (
  member_id uuid,
  member_number text,
  klass text,
  month_count integer,
  original_capital numeric,
  original_surcharge numeric,
  simulated_capital numeric,
  credits_applied numeric,
  simulated_total numeric,
  blocked_amount numeric,
  block_reason text,
  flags text[],
  periods jsonb,
  modality text,
  built_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  want text := nullif(upper(btrim(coalesce(p_klass, ''))), '');
  num text := nullif(ltrim(regexp_replace(coalesce(p_number, ''), '\D', '', 'g'), '0'), '');
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la deuda histórica de inactivos.' using errcode = '42501';
  end if;
  return query
  select d.member_id, d.member_number, d.klass, d.month_count,
    d.original_capital, d.original_surcharge, d.simulated_capital,
    d.credits_applied, d.simulated_total, d.blocked_amount,
    d.block_reason, d.flags, d.periods, d.modality, d.built_at
  from public.inactive_debt_plan d
  where (want is null or d.klass = want)
    and (num is null or d.member_number = num)
  order by d.member_number;
end;
$$;

create or replace function public.list_inactive_reinstatement_runs(p_member_id uuid)
returns table (
  id uuid,
  modality text,
  periods text[],
  original_capital numeric,
  updated_capital numeric,
  waived_surcharge numeric,
  credits_applied numeric,
  adjustment numeric,
  balance_before numeric,
  balance_after numeric,
  residual numeric,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la reincorporación.' using errcode = '42501';
  end if;
  return query
  select r.id, r.modality, r.periods, r.original_capital, r.updated_capital,
    r.waived_surcharge, r.credits_applied, r.adjustment, r.balance_before,
    r.balance_after, r.residual, r.created_at
  from public.inactive_reinstatement_runs r
  where r.member_id = p_member_id
  order by r.created_at desc;
end;
$$;

create or replace function public.regularizar_socio_inactivo(
  p_member_id uuid,
  p_periods text[] default '{}',
  p_modality text default 'ordinaria',
  p_expected_balance numeric default null,
  p_built_at timestamptz default null,
  p_idempotency_key text default null,
  p_confirm boolean default false,
  p_agreement_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.list_inactive_debt_plan(text, text) from public, anon;
revoke all on function public.list_inactive_reinstatement_runs(uuid) from public, anon;
revoke all on function public.regularizar_socio_inactivo(uuid, text[], text, numeric, timestamptz, text, boolean, uuid) from public, anon;
grant execute on function public.list_inactive_debt_plan(text, text) to authenticated, service_role;
grant execute on function public.list_inactive_reinstatement_runs(uuid) to authenticated, service_role;
grant execute on function public.regularizar_socio_inactivo(uuid, text[], text, numeric, timestamptz, text, boolean, uuid) to authenticated, service_role;
