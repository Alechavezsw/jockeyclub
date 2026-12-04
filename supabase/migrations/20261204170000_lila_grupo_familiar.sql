-- Grupo familiar del listado LILA al 2026-11-03.
-- No pisa el grupo de la ficha. Sirve para comparar inactivos y bajas.

create table if not exists public.lila_grupo_familiar (
  member_number text primary key,
  principal_number text,
  group_name text,
  categoria text,
  activo text,
  fecha_baja date,
  motivo_baja text,
  corte date not null default date '2026-11-03'
);

comment on table public.lila_grupo_familiar is
  'Grupo familiar del listado LILA al 2026-11-03. No pisa el grupo de la ficha. Sirve para comparar inactivos y bajas.';

alter table public.lila_grupo_familiar enable row level security;

drop policy if exists lila_grupo_familiar_read on public.lila_grupo_familiar;
create policy lila_grupo_familiar_read on public.lila_grupo_familiar
  for select to authenticated
  using (
    public.has_staff_access()
    or member_number in (
      select m.member_number from public.members m where m.profile_id = (select auth.uid())
    )
  );

grant select on public.lila_grupo_familiar to authenticated;
