-- Autorización de lectura para el auxiliar Visa y el informe de deuda.
-- Las decisiones de conciliación conservan el circuito transaccional del servidor.
create or replace function app_private.puede_consultar_conciliacion()
returns boolean
language sql stable security invoker
set search_path = ''
as $$
  select current_user in ('postgres', 'service_role') or exists (
    select 1
    from public.profiles p
    cross join (values ('superadmin'), ('admin'), ('accountant'), ('admin_employee')) as permitido(rol)
    where p.id = (select auth.uid()) and p.is_active is true
      and (
        exists (select 1 from public.profile_roles r
          where r.profile_id = p.id and r.kind = 'system'
            and r.role_key = permitido.rol and r.revoked_at is null)
        or (p.role::text = permitido.rol and not exists (
          select 1 from public.profile_roles r
          where r.profile_id = p.id and r.kind = 'system' and r.role_key = permitido.rol
        ))
      )
  );
$$;
revoke all on function app_private.puede_consultar_conciliacion() from public, anon, authenticated;
grant execute on function app_private.puede_consultar_conciliacion() to authenticated, service_role;

-- Estos dos auxiliares son propios de la importación de diciembre y pueden
-- no existir en una instalación nueva. El informe sí existe en todas.
do $$
declare
  tabla text;
begin
  foreach tabla in array array['_visa_122026','_visa_sql'] loop
    if to_regclass(format('public.%I', tabla)) is null then continue; end if;
    execute format('alter table public.%I enable row level security', tabla);
    execute format('revoke all privileges on public.%I from public, anon, authenticated', tabla);
    execute format('grant select on public.%I to authenticated', tabla);
    execute format('drop policy if exists conciliacion_consulta on public.%I', tabla);
    execute format('create policy conciliacion_consulta on public.%I for select to authenticated using ((select app_private.puede_consultar_conciliacion()))', tabla);
  end loop;
end $$;

-- Las tres rutinas de importación del lote sólo se ejecutan desde el servidor.
do $$
declare
  rutina regprocedure;
begin
  for rutina in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prokind='f' and p.proname in
      ('_visa_122026_apply_dec','_visa_122026_post','_visa_122026_run')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', rutina);
    execute format('grant execute on function %s to service_role', rutina);
  end loop;
end $$;

create or replace view public.dues_balance_anomalies
with (security_invoker = true, security_barrier = true) as
select
  m.id as member_id,
  m.member_number,
  m.full_name,
  m.tier,
  m.status,
  round(coalesce(m.outstanding_balance, 0), 2) as outstanding_balance,
  round(coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0), 2) as unpaid_capital,
  round(
    coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0)
    - coalesce(m.outstanding_balance, 0),
    2
  ) as gap,
  case
    when coalesce(m.outstanding_balance, 0) <= 0.01
      and coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0) > 0.01
      then 'stale_unpaid_while_clear'
    when coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0)
      > coalesce(m.outstanding_balance, 0) + 0.01
      then 'unpaid_above_outstanding'
    when coalesce(m.outstanding_balance, 0) > 0.01
      and coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0)
        < coalesce(m.outstanding_balance, 0) - 0.01
      and m.meta ? 'unpaidCapital'
      then 'unpaid_below_outstanding'
    else 'other'
  end as anomaly_code,
  case
    when abs(
      coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0)
      - coalesce(m.outstanding_balance, 0)
    ) >= 1000 then 'high'
    else 'medium'
  end as severity,
  m.next_due_date,
  m.meta->>'lastPaymentDate' as last_payment_date,
  round(coalesce(nullif(m.meta->>'creditBalance', '')::numeric, 0), 2) as credit_balance,
  'Revisar movimientos; no imputar la diferencia como saldo a favor'::text as recommended_action
from public.members m
where (select app_private.puede_consultar_conciliacion())
  and m.status = 'active'
  and m.meta ? 'unpaidCapital'
  and abs(
    coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0)
    - coalesce(m.outstanding_balance, 0)
  ) > 0.01
  and not (
    coalesce(m.outstanding_balance, 0) > 0.01
    and coalesce(nullif(m.meta->>'unpaidCapital', '')::numeric, 0) <= 0.01
  );

revoke all privileges on public.dues_balance_anomalies from public, anon, authenticated;
grant select on public.dues_balance_anomalies to authenticated, service_role;
