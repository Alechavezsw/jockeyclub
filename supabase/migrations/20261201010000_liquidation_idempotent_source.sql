-- La liquidación de un mes no puede sumarse dos veces.
-- La deuda queda con clave liquidacion:{socio}:{vencimiento}.
-- Un período ya saldado no se reabre. Un saldo a favor cubre el mes nuevo
-- antes de dejarlo pendiente.

create or replace function public.apply_member_balance_deltas(p_deltas jsonb)
returns void
language plpgsql
security definer
set search_path to public
as $function$
begin
  if not (
    coalesce(auth.role(), '') = 'service_role'
    or public.has_capability('dues.liquidate')
    or public.has_admin_access()
  ) then
    raise exception 'Sin permiso para imputar cuotas';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    where coalesce((e->>'amount')::numeric, 0) < 0
  ) then
    raise exception 'Un crédito de cuota es una nota de crédito, no un importe libre.';
  end if;

  create temporary table if not exists _liq_prior_credit (
    member_id uuid primary key,
    credit numeric not null
  ) on commit drop;
  truncate _liq_prior_credit;
  insert into _liq_prior_credit (member_id, credit)
  select m.id, greatest(0, -m.outstanding_balance)
  from public.members m
  where m.outstanding_balance < 0;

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
    insert into public.member_dues_entries (member_id, amount, kind, source)
    select
      m.id,
      round(d.amount, 2),
      'debt',
      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento')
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
      p.capital
      - coalesce(pre.prepaid, 0)
      - least(p.capital, coalesce(cr.credit, 0))
    , 2)),
    p.late_base
  from (
    select
      e->>'memberId' as member_number,
      (per->>'dueOn')::date as due_on,
      round(coalesce((per->>'capital')::numeric, 0), 2) as capital,
      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base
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
    ), '[]'::jsonb)
  );

  update public.members m
  set
    meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object(
      'unpaidCapital',
      round(
        case when exists (
          select 1
          from app_private.member_credit_future_allocations a
          where a.member_id = m.id
            and a.status = 'consumed'
        ) then coalesce((
          select sum(dp.capital_open)
          from public.member_dues_periods dp
          where dp.member_id = m.id
            and dp.capital_open > 0
        ), 0)
        else coalesce((m.meta->>'unpaidCapital')::numeric, m.outstanding_balance, 0) + ins.amount
        end
      , 2)
    ),
    updated_at = now()
  from _liq_inserted ins
  where m.id = ins.member_id;
end;
$function$;

revoke all on function public.apply_member_balance_deltas(jsonb) from public, anon;
grant execute on function public.apply_member_balance_deltas(jsonb) to authenticated, service_role;
