-- Indicadores de la simulación y registro de acuerdos de reincorporación.
-- No escribe saldos, cuotas ni pagos.

alter table public.inactive_debt_plan
  add column if not exists blocked_amount numeric(14, 2) not null default 0,
  add column if not exists flags text[] not null default '{}';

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
    d.credits_applied, d.simulated_total, d.blocked_amount,
    d.block_reason, d.flags, d.periods
  from public.inactive_debt_plan d
  where (want is null or d.klass = want)
    and (num is null or d.member_number = num)
  order by d.member_number;
end;
$$;

revoke all on function public.list_inactive_debt_plan(text, text) from public, anon;
grant execute on function public.list_inactive_debt_plan(text, text) to authenticated, service_role;

create table if not exists public.inactive_reinstatement_agreements (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id) on delete cascade,
  principal_number text,
  reference_code text not null,
  approved_on date,
  status text not null default 'pendiente',
  original_amount numeric(14, 2),
  authorized_amount numeric(14, 2),
  waived_surcharge numeric(14, 2) not null default 0,
  authorized_discount numeric(14, 2) not null default 0,
  installments integer,
  conditions text not null default '',
  valid_from date,
  valid_to date,
  created_at timestamptz not null default now(),
  constraint inactive_reinstatement_agreements_status
    check (status in ('pendiente', 'aprobado', 'vigente', 'cumplido', 'incumplido', 'revocado', 'vencido')),
  constraint inactive_reinstatement_agreements_reference unique (member_id, reference_code)
);

alter table public.inactive_reinstatement_agreements enable row level security;
revoke all on public.inactive_reinstatement_agreements from public, anon, authenticated;

create or replace function public.register_inactive_reinstatement_agreement(
  p_member_id uuid,
  p_reference text,
  p_status text default 'pendiente',
  p_authorized_amount numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_status text := lower(btrim(coalesce(p_status, 'pendiente')));
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para acuerdos de reincorporación.' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_reference, '')), '') is null then
    raise exception 'El acuerdo necesita la referencia del acta.' using errcode = '22023';
  end if;
  if v_status not in ('pendiente', 'aprobado', 'vigente', 'cumplido', 'incumplido', 'revocado', 'vencido') then
    raise exception 'Estado de acuerdo desconocido.' using errcode = '22023';
  end if;
  insert into public.inactive_reinstatement_agreements (
    member_id, reference_code, status, authorized_amount
  ) values (
    p_member_id, btrim(p_reference), v_status, p_authorized_amount
  )
  on conflict (member_id, reference_code) do update
    set status = excluded.status,
        authorized_amount = excluded.authorized_amount
  returning id into v_id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(),
    'admin_reinstatement_agreement',
    'member',
    p_member_id,
    jsonb_build_object('reference', btrim(p_reference), 'status', v_status, 'agreement_id', v_id)
  );
  return v_id;
end;
$$;

revoke all on function public.register_inactive_reinstatement_agreement(uuid, text, text, numeric) from public, anon;
grant execute on function public.register_inactive_reinstatement_agreement(uuid, text, text, numeric) to authenticated, service_role;
