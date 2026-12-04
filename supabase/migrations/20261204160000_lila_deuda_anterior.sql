-- Deuda del corte LILA 2026-11-03. No se cobra y no pisa el saldo.
-- La actualización de la ficha es la que rige.

create table if not exists public.lila_deuda_anterior (
  member_number text primary key,
  total numeric not null default 0,
  capital numeric not null default 0,
  recargos numeric not null default 0,
  intereses numeric not null default 0,
  sin_imputar numeric not null default 0,
  periodos integer not null default 0,
  corte date not null default date '2026-11-03'
);

comment on table public.lila_deuda_anterior is
  'Deuda del corte LILA 2026-11-03. No se cobra ni pisa el saldo. La actualización de la ficha es la que rige.';

alter table public.lila_deuda_anterior enable row level security;

drop policy if exists lila_deuda_anterior_read on public.lila_deuda_anterior;
create policy lila_deuda_anterior_read on public.lila_deuda_anterior
  for select to authenticated
  using (
    public.has_staff_access()
    or member_number in (
      select m.member_number from public.members m where m.profile_id = (select auth.uid())
    )
  );

grant select on public.lila_deuda_anterior to authenticated;
