-- Plan de pagos de la ficha. Uno por socio.
-- Las cuotas y lo cobrado viven acá. No reescribe el saldo de la ficha.

create table if not exists public.member_payment_plans (
  member_id uuid primary key references public.members(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'closed')),
  origin text not null default 'connect' check (origin in ('connect', 'previo')),
  note text not null default '',
  installments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.member_payment_plans is
  'Plan de pagos de la ficha. Uno por socio. No reescribe el saldo.';

alter table public.member_payment_plans enable row level security;

drop policy if exists member_payment_plans_read on public.member_payment_plans;
create policy member_payment_plans_read on public.member_payment_plans
  for select to authenticated
  using (
    public.has_staff_access()
    or member_id in (
      select m.id from public.members m where m.profile_id = (select auth.uid())
    )
  );

drop policy if exists member_payment_plans_write on public.member_payment_plans;
create policy member_payment_plans_write on public.member_payment_plans
  for all to authenticated
  using (public.has_staff_access())
  with check (public.has_staff_access());

grant select, insert, update, delete on public.member_payment_plans to authenticated;
