-- Un cobro que deja la ficha en 0 no puede reescribir un mes ya cerrado.
-- La pileta lee meta.duesOpenPeriods sin el historial de pagos: si el cliente
-- guarda el snapshot viejo, el socio figura en mora y no puede pagar el canon.

create or replace function public.stamp_dues_open_snapshot(
  p_member_id uuid,
  p_meta jsonb,
  p_outstanding numeric
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_open numeric;
  v_rows jsonb;
  v_meta jsonb := coalesce(p_meta, '{}'::jsonb);
begin
  select coalesce(sum(capital_open), 0)
  into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0.009
    and due_on > date '1900-01-10';

  if v_open > 0.009 then
    select coalesce(jsonb_agg(jsonb_build_object(
        'dueOn', to_char(due_on, 'YYYY-MM-DD'),
        'capital', capital_open,
        'lateBase', late_base
      ) order by due_on), '[]'::jsonb)
    into v_rows
    from public.member_dues_periods
    where member_id = p_member_id
      and capital_open > 0.009
      and due_on > date '1900-01-10';

    return v_meta || jsonb_build_object(
      'duesOpenPeriods', v_rows,
      'unpaidCapital', round(v_open, 2)
    );
  end if;

  -- Sin capital abierto y ficha saldada: el cliente no puede revivir un mes.
  if coalesce(p_outstanding, 0) <= 0.009 then
    return v_meta || jsonb_build_object(
      'duesOpenPeriods', '[]'::jsonb,
      'unpaidCapital', 0
    );
  end if;

  return v_meta;
end;
$$;

revoke all on function public.stamp_dues_open_snapshot(uuid, jsonb, numeric) from public, anon, authenticated;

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

-- Socios ya saldados cuya ficha sigue mostrando un mes abierto.
update public.members m
set
  meta = public.stamp_dues_open_snapshot(m.id, m.meta, m.outstanding_balance),
  updated_at = now()
where coalesce(m.outstanding_balance, 0) <= 0.009
  and not exists (
    select 1
    from public.member_dues_periods d
    where d.member_id = m.id
      and d.capital_open > 0.009
  )
  and (
    coalesce(nullif(m.meta->>'unpaidCapital', ''), '0')::numeric > 0.009
    or exists (
      select 1
      from jsonb_array_elements(coalesce(m.meta->'duesOpenPeriods', '[]'::jsonb)) p
      where coalesce(
        nullif(p->>'capitalOpen', ''),
        nullif(p->>'capital', ''),
        '0'
      )::numeric > 0.009
    )
  );
