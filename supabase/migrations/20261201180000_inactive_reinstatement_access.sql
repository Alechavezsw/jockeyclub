-- Inactivos y reincorporaciones: administrador y superadministrador,
-- el mismo alcance, y solo en este circuito.
-- No abre contabilidad, liquidación, perfiles ni el padrón activo.

insert into public.role_capabilities (capability, role_key)
select v.capability, v.role_key
from (values
  ('members.reinstatement', 'admin'),
  ('members.reinstatement', 'superadmin')
) as v(capability, role_key)
where not exists (
  select 1
  from public.role_capabilities c
  where c.capability = v.capability
    and c.role_key = v.role_key
);

create or replace function public.can_operate_inactive_reinstatement()
returns boolean
language sql
stable
security definer
set search_path to 'public'
as $$
  select public.current_role() in ('admin', 'superadmin')
    or public.user_has_role('admin')
    or public.user_has_role('superadmin')
    or public.has_capability('members.reinstatement');
$$;

revoke all on function public.can_operate_inactive_reinstatement() from public, anon;
grant execute on function public.can_operate_inactive_reinstatement() to authenticated, service_role;

-- Grupo histórico, con bajas. El listado vivo no se toca.
create or replace function public.list_household_history(p_principal text)
returns table (
  id uuid,
  profile_id uuid,
  member_number text,
  card_number text,
  full_name text,
  phone text,
  email text,
  tier text,
  status text,
  outstanding_balance numeric,
  next_due_date date,
  overdue_since date,
  document_number text,
  document_type text,
  joined_at date,
  birth_date date,
  photo_url text,
  disciplines text[],
  family_principal text,
  family_group_name text,
  cuota_categories jsonb,
  last_payment_date text,
  current_account_as_of text,
  unpaid_capital numeric,
  fecha_alta_raw text
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  key text := regexp_replace(coalesce(p_principal, ''), '\D', '', 'g');
begin
  if key = '' or auth.uid() is null or not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para el grupo histórico de inactivos.' using errcode = '42501';
  end if;

  return query
  select
    m.id,
    m.profile_id,
    m.member_number::text,
    m.card_number::text,
    m.full_name::text,
    m.phone::text,
    m.email::text,
    m.tier::text,
    m.status::text,
    m.outstanding_balance,
    m.next_due_date,
    m.overdue_since,
    m.document_number::text,
    m.document_type::text,
    m.joined_at,
    m.birth_date,
    m.photo_url::text,
    m.disciplines,
    m.meta->>'familyPrincipalNumber',
    m.meta->>'familyGroupName',
    m.meta->'cuotaCategories',
    m.meta->>'lastPaymentDate',
    m.meta->>'currentAccountAsOf',
    nullif(m.meta->>'unpaidCapital', '')::numeric,
    m.meta->>'fechaAltaRaw'
  from public.members m
  where regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g') = key
     or regexp_replace(coalesce(m.meta->>'familyPrincipalNumber', ''), '\D', '', 'g') = key
  order by
    case when regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g') = key then 0 else 1 end,
    m.member_number;
end;
$$;

revoke all on function public.list_household_history(text) from public, anon;
grant execute on function public.list_household_history(text) to authenticated, service_role;

-- Auditoría de este circuito. No abre el resto del libro de auditoría.
create or replace function public.list_reinstatement_audit(p_member_id uuid)
returns table (
  id uuid,
  action text,
  entity_type text,
  created_at timestamptz,
  payload jsonb
)
language plpgsql
stable
security definer
set search_path to 'public'
as $$
begin
  if auth.uid() is null or not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la auditoría de reincorporaciones.' using errcode = '42501';
  end if;
  if p_member_id is null then
    return;
  end if;

  return query
  select a.id, a.action, a.entity_type, a.created_at, a.payload
  from public.audit_logs a
  where a.entity_id = p_member_id
    and (
      a.action ilike '%reactiv%'
      or a.action ilike '%baja%'
      or a.action ilike '%estado_socio%'
      or a.action ilike '%reinstatement%'
      or a.action ilike '%household%'
    )
  order by a.created_at desc
  limit 50;
end;
$$;

revoke all on function public.list_reinstatement_audit(uuid) from public, anon;
grant execute on function public.list_reinstatement_audit(uuid) to authenticated, service_role;

do $$
declare
  v_def text;
  v_next text;
begin
  v_def := pg_get_functiondef('public.search_members_reactivate(text, integer)'::regprocedure);
  if position('can_operate_inactive_reinstatement' in v_def) = 0 then
    v_next := replace(
      v_def,
      'if auth.uid() is null or coalesce(public.has_staff_access(), false) is not true then',
      'if auth.uid() is null or not public.can_operate_inactive_reinstatement() then'
    );
    if v_next = v_def then
      raise exception 'No se encontró el permiso de búsqueda de inactivos.';
    end if;
    execute v_next;
  end if;

  v_def := pg_get_functiondef('public.list_members_padron(text)'::regprocedure);
  if position('can_operate_inactive_reinstatement' in v_def) = 0 then
    v_next := replace(
      v_def,
      $old$if auth.uid() is null or not public.has_staff_access() then
    raise exception 'not allowed' using errcode = '42501';
  end if;$old$,
      $new$if auth.uid() is null or not public.has_staff_access() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if want_inactive and not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para socios inactivos.' using errcode = '42501';
  end if;$new$
    );
    if v_next = v_def then
      raise exception 'No se encontró el permiso del padrón de inactivos.';
    end if;
    execute v_next;
  end if;
end $$;
