-- La reincorporación (volver a activo a quien ya no opera) exige el permiso
-- del módulo. La baja y el resto de los cambios de estado siguen como estaban.
-- La auditoría de este circuito incluye los cambios de estado ya registrados.
-- El grupo histórico compara el número sin ceros a la izquierda.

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
  key text := nullif(
    ltrim(regexp_replace(coalesce(p_principal, ''), '\D', '', 'g'), '0'),
    ''
  );
begin
  if auth.uid() is null or not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para el grupo histórico de inactivos.' using errcode = '42501';
  end if;
  if key is null then
    return;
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
  where nullif(ltrim(regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g'), '0'), '') = key
     or nullif(ltrim(regexp_replace(coalesce(m.meta->>'familyPrincipalNumber', ''), '\D', '', 'g'), '0'), '') = key
  order by
    case
      when nullif(ltrim(regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g'), '0'), '') = key then 0
      else 1
    end,
    m.member_number;
end;
$$;

revoke all on function public.list_household_history(text) from public, anon;
grant execute on function public.list_household_history(text) to authenticated, service_role;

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
      a.action = 'cambiar_estado'
      or a.action = 'baja'
      or a.action = 'member.delete'
      or a.action like 'member.activate%'
      or a.action like 'admin_reactivation%'
      or a.action like 'admin_member_reactivation%'
      or a.action like 'member.reactivated%'
      or a.action like 'member.administrative_inactivation%'
      or a.action like 'member.family_membership_deactivated%'
      or a.action ilike '%reinstatement%'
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
  v_old text := $old$
  if not found then
    raise exception 'No se encontró el socio.';
  end if;$old$;
  v_new text := $new$
  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  if v_status::text = 'active' and public.member_is_reactivatable(v_old) then
    if not public.can_operate_inactive_reinstatement() then
      raise exception 'Sin permiso para reincorporar socios.' using errcode = '42501';
    end if;
  end if;$new$;
begin
  v_def := pg_get_functiondef('public.cambiar_estado_socio(uuid, text, text, jsonb)'::regprocedure);
  if position('member_is_reactivatable(v_old)' in v_def) = 0 then
    v_next := replace(v_def, v_old, v_new);
    if v_next = v_def then
      raise exception 'No se encontró el alta de estado para proteger la reincorporación.';
    end if;
    execute v_next;
  end if;

  -- La ficha no puede volver operativo a un socio inactivo cambiando solo la meta.
  v_def := pg_get_functiondef('public.guardar_meta_socio(uuid, jsonb)'::regprocedure);
  if position('member_is_operational(v_new)' in v_def) = 0 then
    v_next := replace(
      v_def,
      $meta$if public.member_is_dues_exempt(v_new) and not public.member_is_dues_exempt(v_old) then
    raise exception 'La exención de cuota solo la hace un superadmin, con motivo.';
  end if;$meta$,
      $meta$if public.member_is_dues_exempt(v_new) and not public.member_is_dues_exempt(v_old) then
    raise exception 'La exención de cuota solo la hace un superadmin, con motivo.';
  end if;
  if not public.member_is_operational(v_old)
     and public.member_is_operational(v_new)
     and not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para reincorporar socios.' using errcode = '42501';
  end if;$meta$
    );
    if v_next = v_def then
      raise exception 'No se encontró el guard de la ficha.';
    end if;
    execute v_next;
  end if;
end $$;
