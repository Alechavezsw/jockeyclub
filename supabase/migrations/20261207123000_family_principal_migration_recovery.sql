-- Corrección excepcional de una identidad familiar afectada por migración.
-- No reemplaza el trámite normal de reincorporación ni regulariza deuda.
-- No ejecuta ninguna recuperación al instalarse.
create or replace function public.recuperar_titular_migracion(
  p_member_id uuid,
  p_action text,
  p_reason text,
  p_evidence text,
  p_expected_balance numeric,
  p_expected_updated_at timestamptz,
  p_request_id text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_before public.members;
  v_after public.members;
  v_action text;
  v_existing jsonb;
  v_meta jsonb;
  v_today date := public.club_today();
  v_dependents integer;
begin
  if v_actor is null or not coalesce(public.can_operate_inactive_reinstatement(),false)
     or not coalesce(public.user_has_role('superadmin') or public.current_role()::text = 'superadmin',false) then
    raise exception 'Solo superadministración puede recuperar titulares por migración.' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('recover','finish')
     or length(btrim(coalesce(p_reason,''))) < 8
     or length(btrim(coalesce(p_evidence,''))) < 8
     or coalesce(p_request_id,'') !~ '^[A-Za-z0-9._:-]{8,80}$'
     or p_expected_balance is null or p_expected_updated_at is null then
    raise exception 'Faltan datos de autorización, evidencia o versión de la ficha.' using errcode='22023';
  end if;
  v_action := case p_action when 'recover' then 'family_migration_recover' else 'family_migration_finish' end;
  select * into strict v_before from public.members where id=p_member_id for update;
  select payload into v_existing from public.audit_logs
    where entity_id=p_member_id and action in ('family_migration_recover','family_migration_finish')
      and payload->>'request_id'=p_request_id order by created_at desc limit 1;
  if found then
    if v_existing->>'operation' is distinct from v_action
       or v_existing->>'actor_id' is distinct from v_actor::text
       or v_existing->>'reason' is distinct from btrim(p_reason)
       or v_existing->>'evidence' is distinct from btrim(p_evidence) then
      raise exception 'La solicitud ya se utilizó con otros datos.';
    end if;
    return v_existing || jsonb_build_object('already_applied',true);
  end if;
  if v_before.updated_at is distinct from p_expected_updated_at
     or v_before.outstanding_balance is distinct from p_expected_balance
     or public.member_dues_balance(p_member_id) is distinct from v_before.outstanding_balance then
    raise exception 'La ficha o el saldo cambió. Volvé a revisar.';
  end if;
  if v_before.meta->>'familyPrincipalNumber' is distinct from v_before.member_number
     or v_before.tier not in ('socio_individual','socio_familiar','socio_familiar_amet','grupo_familiar_familiar') then
    raise exception 'No es un titular familiar elegible para esta corrección.';
  end if;
  if nullif(btrim(v_before.meta->>'bajaFecha'),'') is not null
     or nullif(btrim(v_before.meta->>'bajaMotivo'),'') is not null
     or nullif(btrim(v_before.meta->>'bajaRegistradaAt'),'') is not null
     or lower(coalesce(v_before.meta->>'pendingBaja','')) in ('true','t','1')
     or exists (select 1 from public.lila_grupo_familiar l where l.member_number=v_before.member_number
          and (l.fecha_baja is not null or nullif(btrim(l.motivo_baja),'') is not null))
     or exists (select 1 from public.audit_logs a where a.entity_id=p_member_id
          and (a.action in ('member.delete','member.administrative_inactivation_20261120')
            or (a.action='cambiar_estado' and a.payload#>>'{new,status}'='inactive'))) then
    raise exception 'Hay antecedentes de baja: corresponde el trámite normal.';
  end if;
  select count(*) into v_dependents from public.members m
    where m.id<>p_member_id and m.meta->>'familyPrincipalNumber'=v_before.member_number
      and m.tier like 'grupo_familiar_%' and public.member_is_operational(m,v_today);
  if v_dependents=0 then raise exception 'No hay integrantes familiares operativos.'; end if;
  if p_action='recover' then
    if v_before.status::text<>'inactive' or public.member_is_operational(v_before,v_today)
      or v_before.meta->'socialBillingExcluded'='true'::jsonb
      or not exists (select 1 from public.lila_grupo_familiar l where l.member_number=v_before.member_number) then
      raise exception 'La ficha no corresponde a una recuperación de migración.';
    end if;
    v_meta := coalesce(v_before.meta,'{}'::jsonb) || jsonb_build_object('socialBillingExcluded',true);
    update public.members set status='active',meta=v_meta where id=p_member_id returning * into v_after;
  else
    if not public.member_is_operational(v_before,v_today)
       or v_before.meta->'socialBillingExcluded' is distinct from 'true'::jsonb
       or not exists (select 1 from public.audit_logs a where a.entity_id=p_member_id and a.action='family_migration_recover') then
      raise exception 'No hay recuperación administrativa abierta.';
    end if;
    -- El cierre devuelve al circuito habitual; conserva las condiciones de deuda del trámite normal.
    if v_before.outstanding_balance>0.01 and not exists (
      select 1 from public.inactive_reinstatement_agreements a where a.member_id=p_member_id
        and a.status in ('aprobado','vigente') and length(btrim(coalesce(a.document_ref,'')))>0
        and lower(btrim(a.document_ref))<>lower(btrim(a.reference_code))
        and (a.valid_from is null or a.valid_from<=v_today)
        and (a.valid_to is null or a.valid_to>=v_today)
    ) then raise exception 'Para volver al circuito normal falta un acuerdo vigente o regularización.'; end if;
    v_meta := v_before.meta || jsonb_build_object('socialBillingExcluded',false);
    update public.members set meta=v_meta where id=p_member_id returning * into v_after;
    if coalesce(v_after.meta->>'socialBillingResumeFrom','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       or v_after.meta->>'socialBillingResumeFrom'<to_char(date_trunc('month',v_today)+interval '1 month','YYYY-MM') then
      raise exception 'Falta protección de períodos anteriores. Se canceló el cierre.';
    end if;
  end if;
  if not public.member_is_operational(v_after,v_today)
     or (to_jsonb(v_after)-array['status','meta','updated_at']) is distinct from (to_jsonb(v_before)-array['status','meta','updated_at'])
     or (coalesce(v_after.meta,'{}'::jsonb)-array['socialBillingExcluded','socialBillingResumeFrom'])
         is distinct from (coalesce(v_before.meta,'{}'::jsonb)-array['socialBillingExcluded','socialBillingResumeFrom'])
     or public.member_dues_balance(p_member_id) is distinct from v_before.outstanding_balance then
    raise exception 'La operación alteraría la ficha o su saldo. Se canceló.';
  end if;
  v_existing := jsonb_build_object(
    'operation',v_action,'request_id',p_request_id,'actor_id',v_actor,'reason',btrim(p_reason),
    'evidence',btrim(p_evidence),'member_number',v_before.member_number,'previous_status',v_before.status,
    'status',v_after.status,'balance_before',v_before.outstanding_balance,'balance_after',v_after.outstanding_balance,
    'active_dependents',v_dependents,'resume_from',v_after.meta->>'socialBillingResumeFrom',
    'social_billing_excluded',v_after.meta->'socialBillingExcluded','payments_created',0,'updated_at',v_after.updated_at
  );
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
    values(v_actor,v_action,'members',p_member_id,v_existing);
  return v_existing || jsonb_build_object('already_applied',false);
end;
$function$;
revoke all on function public.recuperar_titular_migracion(uuid,text,text,text,numeric,timestamptz,text) from public,anon,authenticated;
grant execute on function public.recuperar_titular_migracion(uuid,text,text,text,numeric,timestamptz,text) to authenticated;

-- Cola de revisión: solo candidatos, no afirma que la migración haya sido errónea.
create or replace function public.list_family_migration_recovery_candidates()
returns table(id uuid, member_number text, full_name text, status text, tier text,
  outstanding_balance numeric, updated_at timestamptz, active_dependents integer, operation text)
language plpgsql stable security definer set search_path = ''
as $function$
begin
  if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false)
    or not coalesce(public.user_has_role('superadmin') or public.current_role()::text='superadmin',false) then
    raise exception 'Sin permiso para revisar recuperación por migración.' using errcode='42501';
  end if;
  return query
  select m.id,m.member_number,m.full_name,m.status::text,m.tier,m.outstanding_balance,m.updated_at,
    d.n,case when m.status::text='inactive' then 'recover' else 'finish' end
  from public.members m
  cross join lateral (select count(*)::integer n from public.members x
    where x.id<>m.id and x.meta->>'familyPrincipalNumber'=m.member_number
      and x.tier like 'grupo_familiar_%' and public.member_is_operational(x,public.club_today())) d
  where d.n>0 and m.meta->>'familyPrincipalNumber'=m.member_number
    and m.tier in ('socio_individual','socio_familiar','socio_familiar_amet','grupo_familiar_familiar')
    and nullif(btrim(m.meta->>'bajaFecha'),'') is null
    and nullif(btrim(m.meta->>'bajaMotivo'),'') is null
    and nullif(btrim(m.meta->>'bajaRegistradaAt'),'') is null
    and lower(coalesce(m.meta->>'pendingBaja','')) not in ('true','t','1')
    and not exists (select 1 from public.lila_grupo_familiar l where l.member_number=m.member_number
      and (l.fecha_baja is not null or nullif(btrim(l.motivo_baja),'') is not null))
    and not exists (select 1 from public.audit_logs a where a.entity_id=m.id
      and (a.action in ('member.delete','member.administrative_inactivation_20261120')
      or (a.action='cambiar_estado' and a.payload#>>'{new,status}'='inactive')))
    and ( (m.status::text='inactive' and not public.member_is_operational(m,public.club_today())
           and m.meta->'socialBillingExcluded' is distinct from 'true'::jsonb
           and exists (select 1 from public.lila_grupo_familiar l where l.member_number=m.member_number))
       or (public.member_is_operational(m,public.club_today()) and m.meta->'socialBillingExcluded'='true'::jsonb
           and exists (select 1 from public.audit_logs a where a.entity_id=m.id and a.action='family_migration_recover')))
  order by m.member_number;
end;
$function$;
revoke all on function public.list_family_migration_recovery_candidates() from public,anon,authenticated;
grant execute on function public.list_family_migration_recovery_candidates() to authenticated;
