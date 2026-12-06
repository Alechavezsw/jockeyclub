-- Instalaciones nuevas y bases que ya tienen el circuito de reincorporación.
-- Solo las estructuras que usa la confirmación. No carga acuerdos ni regularizaciones.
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
alter table public.inactive_reinstatement_agreements add column if not exists document_ref text;

create table if not exists public.inactive_reinstatement_runs (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  idempotency_key text not null,
  modality text not null,
  agreement_id uuid,
  periods text[] not null default '{}',
  original_capital numeric(14, 2) not null,
  updated_capital numeric(14, 2) not null,
  waived_surcharge numeric(14, 2) not null,
  credits_applied numeric(14, 2) not null,
  adjustment numeric(14, 2) not null,
  balance_before numeric(14, 2) not null,
  balance_after numeric(14, 2) not null,
  residual numeric(14, 2) not null,
  entry_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (member_id, idempotency_key)
);

create table if not exists public.inactive_reinstatement_periods (
  member_id uuid not null references public.members (id),
  period text not null,
  run_id uuid not null references public.inactive_reinstatement_runs (id),
  original_capital numeric(14, 2) not null,
  updated_capital numeric(14, 2) not null,
  primary key (member_id, period)
);

alter table public.inactive_reinstatement_runs enable row level security;
alter table public.inactive_reinstatement_periods enable row level security;
revoke all on public.inactive_reinstatement_runs from public, anon, authenticated;
revoke all on public.inactive_reinstatement_periods from public, anon, authenticated;

create table if not exists public.inactive_reinstatement_acts (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  idempotency_key text not null,
  household_ids uuid[] not null default '{}',
  agreement_id uuid,
  balance_at numeric(14, 2) not null default 0,
  next_due date,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (member_id, idempotency_key)
);

alter table public.inactive_reinstatement_acts enable row level security;
revoke all on public.inactive_reinstatement_acts from public, anon, authenticated;

-- En Connect estas funciones ya existen. Se conserva su versión instalada.
do $install$
begin
  if to_regprocedure('public.can_operate_inactive_reinstatement()') is null then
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
  end if;
  if to_regprocedure('public.reincorporar_socio(uuid,uuid[],text)') is null then
create or replace function public.reincorporar_socio(
  p_member_id uuid,
  p_household_ids uuid[],
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_today date := public.club_today();
  v_act public.inactive_reinstatement_acts;
  v_id uuid;
  v_member public.members;
  v_balance numeric;
  v_agreement uuid;
  v_principal_agreement uuid;
  v_principal text;
  v_next date;
  v_month text;
  v_join date;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para reincorporar.' using errcode = '42501';
  end if;
  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.' using errcode = '22023';
  end if;
  if p_household_ids is null or cardinality(p_household_ids) = 0 or not (p_member_id = any (p_household_ids)) then
    raise exception 'La reincorporación tiene que incluir al socio elegido.' using errcode = '22023';
  end if;

  select * into v_act
  from public.inactive_reinstatement_acts
  where member_id = p_member_id and idempotency_key = v_key;
  if found then
    return jsonb_build_object(
      'already_applied', true,
      'next_due', v_act.next_due,
      'balance_at', v_act.balance_at,
      'household_ids', v_act.household_ids
    );
  end if;

  select coalesce(nullif(meta->>'familyPrincipalNumber', ''), member_number)
    into v_principal
  from public.members where id = p_member_id;
  foreach v_id in array p_household_ids loop
    select * into v_member from public.members where id = v_id for update;
    if not found then
      raise exception 'Hay un integrante que no existe.' using errcode = 'P0002';
    end if;
    if coalesce(nullif(v_member.meta->>'familyPrincipalNumber', ''), v_member.member_number) is distinct from v_principal
       and v_member.id is distinct from p_member_id then
      raise exception 'Ese integrante no pertenece a este grupo.' using errcode = '22023';
    end if;
    if public.member_is_operational(v_member, v_today) then
      continue;
    end if;
    if v_member.tier ilike '%no_socio%' then
      raise exception 'Un no socio no se reincorpora al circuito social.' using errcode = '22023';
    end if;
    v_balance := round(public.member_dues_balance(v_id), 2);
    select a.id into v_agreement
    from public.inactive_reinstatement_agreements a
    where a.member_id = v_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
    order by a.created_at desc
    limit 1;
    if v_id = p_member_id then
      v_principal_agreement := v_agreement;
    end if;
    if v_balance > 0.01 and v_agreement is null
       and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Queda saldo social sin un acuerdo que autorice la reincorporación.' using errcode = '22023';
    end if;
    if v_member.tier = 'grupo_familiar_familiar' and v_balance > 0.01 and v_agreement is null then
      raise exception 'El integrante tiene saldo propio sin un acuerdo.' using errcode = '22023';
    end if;
    if v_agreement is null and not exists (
      select 1 from public.inactive_reinstatement_runs where member_id = v_id
    ) and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Falta la regularización o un acuerdo vigente.' using errcode = '22023';
    end if;

    v_month := to_char(v_today, 'YYYY-MM');
    if extract(day from v_today) > 10 or exists (
      select 1 from public.inactive_reinstatement_periods p
      where p.member_id = v_id and p.period = v_month
    ) then
      v_next := (date_trunc('month', v_today) + interval '1 month' + interval '9 days')::date;
    else
      v_next := (date_trunc('month', v_today) + interval '9 days')::date;
    end if;
    v_join := public.member_calendar_date(v_member.meta->>'fechaAltaRaw');

    update public.members
    set status = 'active',
        next_due_date = v_next,
        meta = (coalesce(meta, '{}'::jsonb) - 'bajaFecha') || jsonb_build_object(
          'reincorporatedOn', v_today,
          'reinstatementHistory', coalesce(meta->'reinstatementHistory', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'bajaFecha', meta->>'bajaFecha',
            'bajaMotivo', meta->>'bajaMotivo',
            'at', now(),
            'by', auth.uid()
          ))
        ),
        updated_at = now()
    where id = v_id;
    if v_join is not null and public.member_calendar_date((select meta->>'fechaAltaRaw' from public.members where id = v_id)) is distinct from v_join then
      raise exception 'La antigüedad no se puede reiniciar.' using errcode = 'P0001';
    end if;
  end loop;

  select round(public.member_dues_balance(p_member_id), 2) into v_balance;
  insert into public.inactive_reinstatement_acts (
    member_id, idempotency_key, household_ids, agreement_id, balance_at, next_due, created_by
  ) values (
    p_member_id, v_key, p_household_ids, v_principal_agreement, v_balance, v_next, auth.uid()
  ) returning * into v_act;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'admin_reinstatement_activate', 'member', p_member_id,
    jsonb_build_object(
      'household_ids', p_household_ids,
      'balance_at', v_balance,
      'next_due', v_next,
      'payments_created', 0
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'next_due', v_next,
    'balance_at', v_balance,
    'household_ids', p_household_ids,
    'operational', public.member_is_operational((select m from public.members m where m.id = p_member_id), v_today),
    'payments_created', 0
  );
end;
$$;
revoke all on function public.reincorporar_socio(uuid,uuid[],text) from public, anon;
grant execute on function public.reincorporar_socio(uuid,uuid[],text) to authenticated,service_role;
  end if;
end;
$install$;

-- El cambio de estado ya tomó el bloqueo de members y verificó el motivo y el operador.
create function app_private.confirmar_vuelta_padron(
  anterior public.members, solicitud jsonb, motivo text, firma jsonb
) returns text language plpgsql set search_path = '' as $$
declare
  guardada public.members;
  entrada jsonb := solicitud->'lastLifecycle';
  clave text := coalesce(nullif(entrada->>'requestId',''), gen_random_uuid()::text);
  fecha date := public.member_calendar_date(solicitud->>'reactivateFecha');
  hoy date := public.club_today();
  vigente boolean := public.member_is_operational(anterior,hoy);
  original jsonb := coalesce(anterior.meta,'{}'::jsonb);
  v_meta jsonb;
  detalles jsonb;
  campos_del_tramite constant text[] := array['bajaFecha','reincorporatedOn','reinstatementHistory','pendingBaja','reactivateFecha',
       'reactivateAt','reactivateRegistradaAt','reactivateActorId','reactivateActorName','reactivateActorEmail',
       'reactivateKind','reactivateDetail','reactivateMotivo','reactivateMonto','reactivateCuotas',
       'reactivateDiscount','reactivateDiscountDetail','lastLifecycle','lifecycleHistory'];
begin
  if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
    raise exception 'Sin permiso para reincorporar socios.' using errcode='42501';
  end if;
  if original->'lastLifecycle'->>'requestId'=clave and vigente and anterior.status::text='active'
     and original->'lastLifecycle'->>'action'='activate' and nullif(original->>'bajaFecha','') is null then
    if original->'lastLifecycle'->>'actorId' is distinct from auth.uid()::text
       or original->>'reactivateFecha' is distinct from fecha::text
       or original->>'reactivateKind' is distinct from solicitud->>'reactivateKind'
       or original->>'reactivateDetail' is distinct from solicitud->>'reactivateDetail'
       or original->'reactivateMonto' is distinct from solicitud->'reactivateMonto'
       or original->'reactivateCuotas' is distinct from solicitud->'reactivateCuotas'
       or original->'reactivateDiscount' is distinct from solicitud->'reactivateDiscount'
       or original->>'reactivateDiscountDetail' is distinct from solicitud->>'reactivateDiscountDetail' then
      raise exception 'Esta confirmación ya se registró con otros datos. Volvé a consultar la ficha.';
    end if;
    return 'active';
  end if;
  if coalesce(original->'lifecycleHistory','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('requestId',clave)) then
    raise exception 'Este acto ya se registró. Volvé a consultar la ficha.';
  end if;
  if fecha is null or fecha > hoy then
    raise exception 'La fecha de reincorporación debe ser válida y no posterior a hoy.';
  end if;
  if entrada ? 'expectedStatus' and (
       entrada->>'expectedStatus' is distinct from anterior.status::text
       or nullif(entrada->>'expectedBaja','') is distinct from nullif(original->>'bajaFecha','')
       or (entrada ? 'expectedBajaAt' and nullif(entrada->>'expectedBajaAt','') is distinct from nullif(original->>'bajaRegistradaAt',''))
       or (entrada ? 'expectedBalance' and (entrada->>'expectedBalance')::numeric is distinct from anterior.outstanding_balance)
       or coalesce(nullif(entrada->>'expectedPrincipal',''),anterior.member_number)
          is distinct from coalesce(nullif(original->>'familyPrincipalNumber',''),anterior.member_number)
     ) then
    raise exception 'La ficha cambió. Volvé a abrir la reincorporación.';
  end if;
  if anterior.status::text not in ('inactive','suspended','active') then
    raise exception 'Esta ficha no corresponde al circuito de reincorporación.';
  end if;
  if vigente then
    -- Una baja futura se cancela antes de que empiece. No se vuelve a liquidar.
    if public.member_calendar_date(original->>'bajaFecha') is null
       or public.member_calendar_date(original->>'bajaFecha') <= hoy then
      raise exception 'La ficha ya está operativa.';
    end if;
    v_meta := (original - 'bajaFecha') || jsonb_build_object('reinstatementHistory',
      coalesce(original->'reinstatementHistory','[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'bajaFecha',original->>'bajaFecha','bajaMotivo',original->>'bajaMotivo','at',now(),'by',auth.uid())));
  else
    perform public.reincorporar_socio(anterior.id,array[anterior.id],clave);
    select * into strict guardada from public.members where id=anterior.id;
    if not public.member_is_operational(guardada,hoy) then
      raise exception 'La reincorporación no dejó operativa a la ficha. Revisá el acto anterior.';
    end if;
    v_meta := guardada.meta;
  end if;
  -- Solo se toma del formulario el detalle del acto. El grupo, el saldo y las
  -- decisiones anteriores vienen de la ficha bloqueada, nunca de su copia en pantalla.
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into detalles
    from jsonb_each(solicitud) where key in ('reactivateKind','reactivateDetail','reactivateMotivo',
      'reactivateMonto','reactivateCuotas','reactivateDiscount','reactivateDiscountDetail');
  entrada := (entrada - array['expectedStatus','expectedBaja','expectedPrincipal','expectedBajaAt','expectedBalance']) || firma ||
    jsonb_build_object('at',firma->>'registeredAt','requestId',clave,'presentedOn',fecha,
                       'previousBajaFecha',original->>'bajaFecha');
  v_meta := (v_meta - array['bajaFecha','reactivateDiscount','reactivateDiscountDetail','reactivateMonto','reactivateCuotas'])
    || detalles || jsonb_build_object('pendingBaja',false,'reactivateFecha',fecha,'reactivateAt',firma->>'registeredAt',
      'reactivateRegistradaAt',firma->>'registeredAt','reactivateActorId',auth.uid(),
      'reactivateActorName',firma->>'actorName','reactivateActorEmail',firma->>'actorEmail',
      'lastLifecycle',entrada,'lifecycleHistory',coalesce(original->'lifecycleHistory','[]'::jsonb) || jsonb_build_array(entrada));
  update public.members set status='active',meta=v_meta
    where id=anterior.id returning * into guardada;
  if not public.member_is_operational(guardada,hoy) or nullif(guardada.meta->>'bajaFecha','') is not null then
    raise exception 'La ficha no quedó operativa. Se canceló la reincorporación.';
  end if;
  if (to_jsonb(guardada)-array['updated_at','meta','status','next_due_date'])
       is distinct from (to_jsonb(anterior)-array['updated_at','meta','status','next_due_date'])
    or (guardada.meta - campos_del_tramite) is distinct from (original - campos_del_tramite) then
    raise exception 'El trámite afectaría otros datos de la ficha. Se canceló la reincorporación.';
  end if;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
  values(auth.uid(),'cambiar_estado','members',anterior.id,jsonb_build_object(
    'old',jsonb_build_object('status',anterior.status),'new',jsonb_build_object('status',guardada.status),
    'reason',motivo,'actor_name',firma->>'actorName','registered_at',firma->>'registeredAt',
    'baja_fecha',original->>'bajaFecha','baja_motivo',original->>'bajaMotivo','reactivate_fecha',fecha,'request_id',clave));
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
  values(auth.uid(),'member.activate','members',anterior.id,jsonb_build_object(
    'member_number',anterior.member_number,'status',guardada.status,'reasonId',entrada->>'reasonId',
    'reason',entrada->>'reason','detail',entrada->>'detail','actor_name',firma->>'actorName',
    'actor_email',firma->>'actorEmail','registered_at',firma->>'registeredAt',
    'baja_fecha',original->>'bajaFecha','reactivate_motivo',v_meta->>'reactivateMotivo','reactivate_fecha',fecha));
  return guardada.status::text;
end;
$$;
revoke all on function app_private.confirmar_vuelta_padron(public.members,jsonb,text,jsonb) from public,anon,authenticated;

-- Mantiene las autorizaciones instaladas y el comportamiento de bajas/suspensiones,
-- también en instalaciones donde cambiar_estado_socio ya tiene controles adicionales.
do $patch$
declare
  definicion text := pg_get_functiondef('public.cambiar_estado_socio(uuid,text,text,jsonb)'::regprocedure);
  inicio text := '  v_new := v_old;';
  control text := '  if public.member_is_dues_exempt(v_new)';
begin
  if strpos(definicion,inicio)=0 or strpos(definicion,control)=0 then
    raise exception 'La definición del circuito cambió. Revisá la migración antes de aplicarla.';
  end if;
  definicion := replace(definicion,inicio,$dispatch$
  if v_status::text='active' and p_meta#>>'{lastLifecycle,action}'='activate' then
    return app_private.confirmar_vuelta_padron(v_old,p_meta,v_reason,v_stamp);
  end if;
$dispatch$ || inicio);
  definicion := replace(definicion,control,$guard$
  if v_status::text='active' and not public.member_is_operational(v_old) and public.member_is_operational(v_new) then
    raise exception 'Confirmá el trámite de reincorporación para volver al padrón.';
  end if;
$guard$ || control);
  execute definicion;
end;
$patch$;
create or replace function public.auditar_familias(p_estado text default 'pendientes', p_buscar text default '', p_pagina integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare resultado jsonb;
begin
  perform app_private.require_family_auditor();
  if p_estado is null or p_estado not in ('pendientes','administrativos','revisados','todos','inactivos') then
    raise exception 'Filtro de revisión inválido.';
  end if;
  with matched as materialized (
    select c.* from app_private.family_audit_cases c
    where (cardinality(c.signals)>0 or c.review is not null or c.decision is not null or p_estado='inactivos')
      and (p_estado='todos' or (p_estado='inactivos' and not c.operational)
        or (p_estado='pendientes' and cardinality(c.signals)>0 and c.review is null and c.decision is null)
        or (p_estado='administrativos' and c.decision is not null and c.review is null)
        or (p_estado='revisados' and c.review is not null))
      and (coalesce(btrim(p_buscar),'')='' or btrim(p_buscar) in (c.member_number,c.principal,c.candidate,c.lila)
        or position(lower(btrim(p_buscar)) in lower(c.full_name))>0)
  ), totals as (select count(*) as n from matched), page as (
    select n, least(greatest(coalesce(p_pagina,1),1),greatest(1,(n+19)/20)) as p from totals
  ), picked as (
    select id,member_number,full_name,principal,current_name,status,baja,tier,operational,lila,corte,prior,candidate,
      target_name,target_operational,decision,decision_at,review,review_current,review_reason,reviewed_at,reviewed_from,reviewed_to,reviewed_by,
      (select p.full_name from public.profiles p where p.id=matched.reviewed_by) as reviewer_name,
      signals,version,block_reason
    from matched order by (block_reason is null) desc, ('lila'=any(signals)) desc, member_number,id
    limit 20 offset (select (p-1)*20 from page)
  )
  select jsonb_build_object('total',n,'page',p,'rows',coalesce((select jsonb_agg(to_jsonb(x)) from picked x),'[]'::jsonb))
  into resultado from page;
  return resultado;
end;
$$;
revoke all on function public.auditar_familias(text,text,integer) from public, anon, authenticated;
grant execute on function public.auditar_familias(text,text,integer) to authenticated;

-- El cliente actualizado exige esta versión antes de iniciar una reincorporación.
create function public.confirmar_reactivacion_padron(p_member_id uuid,p_reason text,p_meta jsonb)
returns text language plpgsql security invoker set search_path='' as $$
begin
  if p_meta#>>'{lastLifecycle,action}' is distinct from 'activate' then
    raise exception 'Falta la confirmación de reincorporación.';
  end if;
  return public.cambiar_estado_socio(p_member_id,'active',p_reason,p_meta);
end;
$$;
revoke all on function public.confirmar_reactivacion_padron(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.confirmar_reactivacion_padron(uuid,text,jsonb) to authenticated;
notify pgrst,'reload schema';
