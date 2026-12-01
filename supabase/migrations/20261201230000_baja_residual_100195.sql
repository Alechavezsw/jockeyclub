-- Quita la fecha de baja que quedó después de la reincorporación confirmada de 100195.
-- No cambia estado, saldo, categoría ni grupo. El historial sigue en audit_logs.

do $$
declare
  v_member public.members;
  v_balance numeric;
  v_updated int;
begin
  select m.*
  into v_member
  from public.members m
  where ltrim(regexp_replace(m.member_number, '\D', '', 'g'), '0') = '100195'
  for update;

  if not found then
    raise exception 'No está la ficha 100195.';
  end if;

  if v_member.status::text is distinct from 'active'
     or v_member.tier::text is distinct from 'socio_individual'
     or v_member.meta->>'bajaFecha' is distinct from '2026-09-21'
     or coalesce(v_member.meta->>'familyPrincipalNumber', '') <> '100195' then
    raise exception '100195 no está en la condición esperada para limpiar la fecha residual.';
  end if;

  if not exists (
    select 1
    from public.audit_logs a
    where a.entity_id = v_member.id
      and a.action = 'member.activate'
      and a.created_at >= timestamp '2026-11-30 00:00:00+00'
      and a.created_at < timestamp '2026-12-01 00:00:00+00'
  ) then
    raise exception 'No hay reincorporación confirmada el 2026-11-30.';
  end if;

  if exists (
    select 1
    from public.audit_logs a
    where a.entity_id = v_member.id
      and a.created_at > timestamp '2026-11-30 18:26:32+00'
      and a.action in ('member.delete', 'cambiar_estado', 'member.activate')
  ) then
    raise exception 'Hay un cambio de estado posterior a la reincorporación.';
  end if;

  v_balance := public.member_dues_balance(v_member.id);
  if v_member.outstanding_balance is distinct from v_balance then
    raise exception 'El saldo de 100195 no coincide con sus movimientos.';
  end if;

  update public.members
  set meta = meta - 'bajaFecha'
  where id = v_member.id
    and status::text = 'active'
    and tier::text = 'socio_individual'
    and outstanding_balance = v_balance
    and meta->>'bajaFecha' = '2026-09-21';
  get diagnostics v_updated = row_count;

  if v_updated <> 1 then
    raise exception 'No se limpió la fecha residual de 100195.';
  end if;

  if (
    select outstanding_balance = v_balance
       and tier::text = 'socio_individual'
       and status::text = 'active'
       and meta->>'familyPrincipalNumber' = '100195'
       and meta->>'bajaFecha' is null
       and public.member_is_operational(members, current_date)
    from public.members
    where id = v_member.id
  ) is not true then
    raise exception 'La ficha 100195 quedó distinta de lo autorizado.';
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    null,
    'admin_limpia_baja_residual_reincorporacion',
    'member',
    v_member.id,
    jsonb_build_object(
      'member_number', '100195',
      'previous_bajaFecha', '2026-09-21',
      'bajaFecha', null,
      'reincorporacion', '2026-11-30',
      'status_unchanged', 'active',
      'tier_unchanged', 'socio_individual',
      'principal_unchanged', '100195',
      'balance_unchanged', v_balance
    )
  );
end $$;
