-- El cambio de titularidad lo hace administración o el superadministrador.
-- El empleado de administración, caja y contador siguen guardando la ficha
-- cuando el grupo no cambia.

create or replace function public.guardar_meta_socio(
  p_member_id uuid,
  p_meta jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.members;
  v_new public.members;
  v_group_changed boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (
    public.has_admin_access()
    or public.user_has_role('accountant')
    or public.current_role() = 'accountant'
    or exists (
      select 1
      from public.members m
      where m.id = p_member_id
        and m.profile_id = auth.uid()
    )
  ) then
    raise exception 'Sin permiso para editar la ficha.';
  end if;

  select * into v_old
  from public.members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  v_group_changed := (
    (
      p_meta ? 'familyPrincipalNumber'
      and regexp_replace(coalesce(v_old.meta->>'familyPrincipalNumber', ''), '\D', '', 'g')
        is distinct from regexp_replace(coalesce(p_meta->>'familyPrincipalNumber', ''), '\D', '', 'g')
    )
    or (
      p_meta ? 'familyGroupName'
      and btrim(coalesce(v_old.meta->>'familyGroupName', ''))
        is distinct from btrim(coalesce(p_meta->>'familyGroupName', ''))
    )
    or (
      p_meta ? 'familyGroupHistory'
      and coalesce(v_old.meta->'familyGroupHistory', '[]'::jsonb)
        is distinct from coalesce(p_meta->'familyGroupHistory', '[]'::jsonb)
    )
    or (
      p_meta ? 'familyGroupCorrection'
      and coalesce(v_old.meta->'familyGroupCorrection', 'null'::jsonb)
        is distinct from coalesce(p_meta->'familyGroupCorrection', 'null'::jsonb)
    )
  );

  if v_group_changed and not (
    public.current_role() in ('admin', 'superadmin')
    or public.user_has_role('admin')
    or public.user_has_role('superadmin')
  ) then
    raise exception 'El cambio de titularidad lo hace administración o el superadministrador.';
  end if;

  v_new := v_old;
  v_new.meta := public.stamp_dues_open_snapshot(
    p_member_id,
    coalesce(p_meta, '{}'::jsonb),
    v_old.outstanding_balance
  );
  if public.member_is_dues_exempt(v_new) and not public.member_is_dues_exempt(v_old) then
    raise exception 'La exención de cuota solo la hace un superadmin, con motivo.';
  end if;

  update public.members
  set meta = v_new.meta,
      updated_at = now()
  where id = p_member_id;

  return v_new.meta;
end;
$$;
