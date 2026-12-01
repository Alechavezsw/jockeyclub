-- Propuesta de deuda histórica para reincorporar inactivos.
-- No escribe saldos, cuotas, pagos ni asientos.

create table if not exists public.inactive_debt_plan (
  member_id uuid primary key references public.members (id) on delete cascade,
  member_number text not null,
  klass text not null,
  month_count integer not null default 0,
  original_capital numeric(14, 2) not null default 0,
  original_surcharge numeric(14, 2) not null default 0,
  simulated_capital numeric(14, 2) not null default 0,
  credits_applied numeric(14, 2) not null default 0,
  simulated_total numeric(14, 2) not null default 0,
  block_reason text not null default '',
  periods jsonb not null default '[]'::jsonb,
  built_at timestamptz not null default now()
);

alter table public.inactive_debt_plan enable row level security;
revoke all on public.inactive_debt_plan from public, anon, authenticated;

create or replace function public.list_inactive_debt_plan(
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
  block_reason text,
  periods jsonb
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
    d.credits_applied, d.simulated_total, d.block_reason, d.periods
  from public.inactive_debt_plan d
  where (want is null or d.klass = want)
    and (num is null or d.member_number = num)
  order by d.member_number;
end;
$$;

create or replace function public.inactive_debt_plan_summary()
returns table (klass text, socios bigint, meses bigint, historico numeric, simulado numeric)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la deuda histórica de inactivos.' using errcode = '42501';
  end if;
  return query
  select d.klass, count(*)::bigint, coalesce(sum(d.month_count), 0)::bigint,
    coalesce(round(sum(d.original_capital), 2), 0)::numeric,
    coalesce(round(sum(d.simulated_total), 2), 0)::numeric
  from public.inactive_debt_plan d
  group by d.klass
  order by d.klass;
end;
$$;

revoke all on function public.list_inactive_debt_plan(text, text) from public, anon;
revoke all on function public.inactive_debt_plan_summary() from public, anon;
grant execute on function public.list_inactive_debt_plan(text, text) to authenticated, service_role;
grant execute on function public.inactive_debt_plan_summary() to authenticated, service_role;
