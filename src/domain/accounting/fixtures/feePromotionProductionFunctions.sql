-- Funciones vigentes leídas para pruebas aisladas; no contiene filas de producción.
CREATE OR REPLACE FUNCTION public.member_delta_is_add_on_only(p_deltas jsonb, p_member_number text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select coalesce((
    select bool_and(coalesce(lower(e->>'addOnOnly'), '') in ('true', 't', '1'))
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    where e->>'memberId' = p_member_number
  ), false);
$function$;

CREATE OR REPLACE FUNCTION public.member_delta_is_dues_free(p_member members, p_deltas jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    coalesce(p_member.meta->>'duesFreeThrough', '') ~ '^\d{4}-\d{2}'
    and exists (
      select 1
      from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
      cross join lateral jsonb_array_elements(coalesce(e->'periods', '[]'::jsonb)) per
      where e->>'memberId' = p_member.member_number::text
        and (per->>'dueOn') ~ '^\d{4}-\d{2}-\d{2}$'
    )
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
      cross join lateral jsonb_array_elements(coalesce(e->'periods', '[]'::jsonb)) per
      where e->>'memberId' = p_member.member_number::text
        and (per->>'dueOn') ~ '^\d{4}-\d{2}-\d{2}$'
        and left(per->>'dueOn', 7) > left(p_member.meta->>'duesFreeThrough', 7)
    );
$function$;

CREATE OR REPLACE FUNCTION app_private.social_recovery_tracked(p_meta jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select coalesce(p_meta->'socialBillingExcluded'='true'::jsonb,false)
    or coalesce(p_meta ? 'socialBillingResumeFrom',false);
$function$;

CREATE OR REPLACE FUNCTION app_private.recovery_tennis_only(m members, p_deltas jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select app_private.social_recovery_tracked(m.meta)
    and public.member_delta_is_add_on_only(p_deltas,m.member_number);
$function$;

CREATE OR REPLACE FUNCTION app_private.recovery_social_credit(m members)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select greatest(0,-coalesce(m.outstanding_balance,0) +
    case when app_private.social_recovery_tracked(m.meta) then greatest(0,coalesce((
      select sum(e.amount) from public.member_dues_entries e
      where e.member_id=m.id and e.charge_scope='abono_tenis'),0)) else 0 end);
$function$;

CREATE OR REPLACE FUNCTION app_private.consume_future_social_credit_on_liquidation(p_deltas jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app_private', 'public'
AS $function$
declare
  v_inserted int := 0;
begin
  with due_rows as materialized (
    select distinct m.id member_id, (per->>'dueOn')::date due_on
    from jsonb_array_elements(case when jsonb_typeof(p_deltas)='array' then p_deltas else '[]'::jsonb end) e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e->'periods')='array' then e->'periods' else '[]'::jsonb end
    ) per
    join public.members m on m.member_number::text=e->>'memberId'
    where coalesce(per->>'dueOn','') ~ '^\d{4}-\d{2}-\d{2}$'
      and coalesce((per->>'capital')::numeric,0)>0
  ),
  eligible as materialized (
    select a.id,a.member_id,a.amount,a.due_on
    from app_private.member_credit_future_allocations a
    join due_rows d on d.member_id=a.member_id and d.due_on=a.due_on
    where a.status='applied'
      and exists (select 1 from public.dues_imputations i
       where i.member_id=a.member_id and i.due_on=a.due_on
         and i.kind='adelanto' and i.voided_at is null
         and i.capital>=a.amount-0.01)
  ),
  postings as (
    insert into public.member_dues_entries(member_id,amount,kind,source)
    select e.member_id,-e.amount,'payment_adjust','admin-prepaid-liquidated:'||e.id::text
    from eligible e
    on conflict (source) where source<>'' do nothing
    returning member_id,source
  ),
  consumed as (
    update app_private.member_credit_future_allocations a
    set status='consumed',applied_at=now()
    from postings p
    where p.member_id=a.member_id and p.source='admin-prepaid-liquidated:'||a.id::text
    returning a.id
  )
  select count(*) into v_inserted from consumed;
  return v_inserted;
end
$function$;

CREATE OR REPLACE FUNCTION public.apply_member_balance_deltas(p_deltas jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.has_capability('dues.liquidate')
    or public.has_admin_access()
  ) then
    raise exception 'Sin permiso para imputar cuotas';
  end if;

  -- social_billing_exclusion_guard
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    join public.members m on m.member_number = e->>'memberId'
    where coalesce((e->>'amount')::numeric, 0) > 0
      and not public.member_delta_is_add_on_only(p_deltas, m.member_number)
      and (
        m.meta->'socialBillingExcluded' = 'true'::jsonb
        or (m.meta ? 'socialBillingResumeFrom' and (
          coalesce(m.meta->>'socialBillingResumeFrom', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
          or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end) per)
          or exists (
            select 1 from jsonb_array_elements(case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end) per
            where coalesce(per->>'dueOn', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$'
              or left(per->>'dueOn', 7) < m.meta->>'socialBillingResumeFrom'
          )
        ))
      )
  ) then
    raise exception 'El lote incluye cuota social de un titular excluido. Actualice el padrón y vuelva a generar.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    where coalesce((e->>'amount')::numeric, 0) < 0
  ) then
    raise exception 'Un crédito de cuota es una nota de crédito, no un importe libre.';
  end if;

  -- Proteccion: no descontar el mismo credito de dos meses en un solo lote.
  -- Liquidar mes a mes mantiene el remanente disponible para el siguiente periodo.
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end
    ) per
    join public.members m on m.member_number::text = e->>'memberId'
    where app_private.recovery_social_credit(m) > 0.01
      and not app_private.recovery_tennis_only(m,p_deltas)
      and coalesce(per->>'dueOn', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and coalesce((per->>'capital')::numeric, 0) > 0
    group by m.id
    having count(distinct (per->>'dueOn')::date) > 1
  ) then
    raise exception 'El socio tiene saldo a favor: liquide un mes por vez para no usar el mismo credito dos veces.';
  end if;

  create temporary table if not exists _liq_prior_credit (
    member_id uuid primary key,
    credit numeric not null
  ) on commit drop;
  truncate _liq_prior_credit;
  insert into _liq_prior_credit (member_id, credit)
  -- recovery_tennis_liquidation_v1
  select m.id, app_private.recovery_social_credit(m)
  from public.members m
  where app_private.recovery_social_credit(m)>0;

  create temporary table if not exists _liq_inserted (
    member_id uuid primary key,
    member_number text not null,
    amount numeric not null
  ) on commit drop;
  truncate _liq_inserted;

  with parsed as (
    select
      e->>'memberId' as member_number,
      sum(coalesce((e->>'amount')::numeric, 0)) as amount,
      min(per->>'dueOn') filter (
        where (per->>'dueOn') ~ '^\d{4}-\d{2}-\d{2}$'
      ) as due_on
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    left join lateral jsonb_array_elements(coalesce(e->'periods', '[]'::jsonb)) per on true
    where coalesce(e->>'memberId', '') <> ''
    group by e->>'memberId'
  ),
  ins as (
    insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
    select
      m.id,
      round(d.amount, 2),
      'debt',
      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento'),
      case when app_private.recovery_tennis_only(m,p_deltas) then 'abono_tenis' else null end
    from parsed d
    join public.members m on m.member_number::text = d.member_number
    where d.amount <> 0
      and (
        not public.member_is_dues_exempt(m)
        or public.member_delta_is_add_on_only(p_deltas, d.member_number)
      )
      and not public.member_delta_is_dues_free(m, p_deltas)
      and not exists (
        select 1
        from public.member_dues_periods dp
        where dp.member_id = m.id
          and d.due_on is not null
          and dp.due_on = d.due_on::date
          and dp.capital > 0
          and dp.capital_open <= 0
      )
    on conflict (source) where source <> '' do nothing
    returning member_id, amount
  )
  insert into _liq_inserted (member_id, member_number, amount)
  select i.member_id, m.member_number::text, i.amount
  from ins i
  join public.members m on m.id = i.member_id;

  insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
  select
    m.id,
    p.due_on,
    p.capital,
    greatest(0, round(
      case when app_private.recovery_tennis_only(m,p_deltas) then p.capital
      when app_private.social_recovery_tracked(m.meta) then p.capital - least(greatest(0,p.capital-p.tennis_capital),coalesce(pre.prepaid,0)+coalesce(cr.credit,0))
      else p.capital - coalesce(pre.prepaid,0) - least(p.capital,coalesce(cr.credit,0)) end
    , 2)),
    p.late_base
  from (
    select
      e->>'memberId' as member_number,
      (per->>'dueOn')::date as due_on,
      round(coalesce((per->>'capital')::numeric, 0), 2) as capital,
      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base,
      greatest(0,least(round(coalesce((per->>'tennisCapital')::numeric,0),2),round(coalesce((per->>'capital')::numeric,0),2))) as tennis_capital
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    cross join lateral jsonb_array_elements(coalesce(e->'periods', '[]'::jsonb)) per
    where coalesce(e->>'memberId', '') <> ''
      and (per->>'dueOn') ~ '^\d{4}-\d{2}-\d{2}$'
  ) p
  join public.members m on m.member_number::text = p.member_number
  join _liq_inserted ins on ins.member_id = m.id
  left join _liq_prior_credit cr on cr.member_id = m.id
  left join lateral (
    select coalesce(sum(i.capital), 0) as prepaid
    from public.dues_imputations i
    where i.member_id = m.id
      and i.due_on = p.due_on
      and i.voided_at is null
      and i.kind = 'adelanto'
  ) pre on true
  where p.capital > 0
    and (
      not public.member_is_dues_exempt(m)
      or public.member_delta_is_add_on_only(p_deltas, p.member_number)
    )
    and not public.member_delta_is_dues_free(m, p_deltas)
  on conflict (member_id, due_on) do update
  set capital = case
        when public.member_dues_periods.capital > 0
         and public.member_dues_periods.capital_open <= 0
        then public.member_dues_periods.capital
        else public.member_dues_periods.capital + excluded.capital
      end,
      capital_open = case
        when public.member_dues_periods.capital > 0
         and public.member_dues_periods.capital_open <= 0
        then public.member_dues_periods.capital_open
        else greatest(0, round(
          public.member_dues_periods.capital_open
          + excluded.capital
          - least(
              excluded.capital,
              greatest(0, coalesce((
                select sum(i.capital)
                from public.dues_imputations i
                where i.member_id = public.member_dues_periods.member_id
                  and i.due_on = public.member_dues_periods.due_on
                  and i.voided_at is null
                  and i.kind = 'adelanto'
              ), 0) - (public.member_dues_periods.capital - public.member_dues_periods.capital_open))
            )
        , 2))
      end,
      late_base = case
        when public.member_dues_periods.capital > 0
         and public.member_dues_periods.capital_open <= 0
        then public.member_dues_periods.late_base
        else public.member_dues_periods.late_base + excluded.late_base
      end;

  perform app_private.consume_future_social_credit_on_liquidation(
    coalesce((
      select jsonb_agg(e)
      from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
      where e->>'memberId' in (select member_number from _liq_inserted)
      and not exists(select 1 from public.members m2 where m2.member_number=e->>'memberId' and app_private.recovery_tennis_only(m2,p_deltas))
    ), '[]'::jsonb)
  );

  update public.members m
  set
    meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object(
      'unpaidCapital',
      round(coalesce((
        select sum(dp.capital_open)
        from public.member_dues_periods dp
        where dp.member_id = m.id
          and dp.capital_open > 0
          and dp.due_on > date '1900-01-10'
      ), 0), 2)
    ),
    updated_at = now()
  from _liq_inserted ins
  where m.id = ins.member_id;
end;
$function$;

