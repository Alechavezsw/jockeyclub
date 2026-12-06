-- El histórico es evidencia de Administración. Los permisos de hogar siguen leyendo members.
create schema if not exists app_private;

create table app_private.family_audit_events (
  id bigint generated always as identity primary key,
  member_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  actor_id uuid,
  kind text not null check (kind in ('baja','cambio','conservar','corregir')),
  previous_principal text,
  next_principal text,
  reason text,
  case_version text
);
alter table app_private.family_audit_events enable row level security;
revoke all on app_private.family_audit_events from public, anon, authenticated;
create index family_audit_member_idx on app_private.family_audit_events (member_id, id desc);

-- Captura el vínculo anterior incluso si la baja llega desde otro cliente.
create function app_private.record_family_link_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  old_link text := nullif(btrim(old.meta->>'familyPrincipalNumber'), '');
  new_link text := nullif(btrim(new.meta->>'familyPrincipalNumber'), '');
  is_baja boolean := new_link is null and old_link is distinct from old.member_number
    and (new.meta->'lastLifecycle'->>'action' = 'delete' or new.status::text = 'inactive')
    and (new.meta->'lastLifecycle' is distinct from old.meta->'lastLifecycle'
      or new.status is distinct from old.status or new.meta->>'bajaRegistradaAt' is distinct from old.meta->>'bajaRegistradaAt');
begin
  insert into app_private.family_audit_events(member_id, actor_id, kind, previous_principal, next_principal)
  values (new.id, auth.uid(), case when is_baja then 'baja' else 'cambio' end, old_link, new_link);
  return null;
end;
$$;
revoke all on function app_private.record_family_link_change() from public, anon, authenticated;
create trigger family_audit_link_changed after update of meta on public.members
for each row when (nullif(btrim(old.meta->>'familyPrincipalNumber'),'')
  is distinct from nullif(btrim(new.meta->>'familyPrincipalNumber'),''))
execute function app_private.record_family_link_change();

create view app_private.family_audit_cases as
with manual as (
  select distinct on (a.entity_id) a.entity_id, a.action, a.created_at, a.id
  from public.audit_logs a
  where a.entity_type in ('member','members') and a.entity_id is not null
    and (a.action ~* '(famil|household|titularidad)'
      or (a.action = 'member.profile_update' and a.payload->>'source' ~* '^(famil|titularidad)'))
  order by a.entity_id, a.created_at desc, a.id desc
), last_link as (
  select distinct on (member_id) * from app_private.family_audit_events
  where kind in ('baja','cambio') order by member_id, id desc
), roster as materialized (
  select m.id, m.member_number, m.full_name, m.status::text, m.tier::text,
    public.member_is_operational(m) as operational,
    nullif(btrim(m.meta->>'familyPrincipalNumber'),'') as principal,
    nullif(btrim(m.meta->>'familyGroupName'),'') as group_name,
    public.member_calendar_date(m.meta->>'bajaFecha') as baja,
    coalesce(a.action, case when e.kind = 'cambio' then 'Cambio de vínculo registrado'
      when nullif(m.meta->'familyGroupCorrection','null'::jsonb) is not null
        or (jsonb_typeof(m.meta->'familyGroupHistory') = 'array' and m.meta->'familyGroupHistory' <> '[]'::jsonb)
        or m.meta->'lastProfileEdit'->>'source' ~* '^(famil|titularidad)' then 'Decisión en la ficha' end) as decision,
    a.id as decision_id, a.created_at as decision_at, e.id as link_event_id,
    case when e.kind = 'baja' then e.previous_principal end as prior
  from public.members m left join manual a on a.entity_id = m.id
  left join last_link e on e.member_id = m.id
), dependents as (
  select principal, count(*) as children from roster where principal <> member_number group by principal
), evidence as (
  select m.*, old.full_name as current_name, old.operational as current_operational,
    l.corte, nullif(btrim(l.principal_number),'') as lila,
    coalesce(m.prior,nullif(btrim(l.principal_number),'')) as candidate,
    coalesce(d.children,0) as children,
    old.decision as current_decision, old.decision_id as current_decision_id,
    array_remove(array[
      case when not m.operational and nullif(btrim(l.principal_number),'') <> coalesce(m.principal,m.member_number) then 'lila' end,
      case when m.prior is not null and m.prior <> coalesce(m.principal,m.member_number) then 'baja_con_vinculo' end,
      case when m.principal <> m.member_number and old.id is null then 'titular_ausente' end,
      case when m.principal <> m.member_number and old.principal <> old.member_number then 'cadena' end,
      case when m.operational and m.principal <> m.member_number and not old.operational then 'titular_inactivo' end,
      case when not m.operational and m.tier like 'grupo_familiar%' and coalesce(m.principal,m.member_number) = m.member_number then 'integrante_sin_titular' end,
      case when not m.operational and m.tier = 'socio_individual' and m.principal <> m.member_number then 'categoria' end,
      case when not m.operational and m.status = 'active' and m.baja is not null then 'baja_vigente' end,
      case when not m.operational and m.baja is null then 'sin_fecha' end
    ],null) as signals
  from roster m left join roster old on old.member_number=m.principal
  left join public.lila_grupo_familiar l on l.member_number=m.member_number
  left join dependents d on d.principal=m.member_number
), checked as (
  select e.*, t.id as target_id, t.full_name as target_name, t.group_name as target_group,
    t.operational as target_operational, t.principal as target_principal, t.decision_id as target_decision_id,
    case
      when e.decision is not null then 'La ficha tiene una decisión administrativa registrada.'
      when e.current_decision is not null or t.decision is not null then 'El grupo de origen o destino tiene una decisión registrada.'
      when e.prior is not null and e.lila is not null and e.prior <> e.lila then 'El historial de baja y LILA indican titulares distintos.'
      when e.candidate is null then 'Falta un titular documentado.'
      when e.candidate = coalesce(e.principal,e.member_number) then 'El titular documentado coincide con Connect.'
      when e.candidate = e.member_number or e.children > 0 then 'El cambio requiere revisar la titularidad del grupo completo.'
      when t.id is null then 'El titular documentado no tiene ficha en Connect.'
      when t.principal is not null and t.principal <> t.member_number then 'El titular documentado figura como integrante de otro grupo.'
      when e.operational and not t.operational then 'Un integrante operativo quedaría a cargo de un titular de baja.'
    end as block_reason
  from evidence e left join roster t on t.member_number=e.candidate
), versioned as (
  select c.*, md5(jsonb_build_array(c.id,c.member_number,c.full_name,c.principal,c.group_name,c.status,c.tier,c.baja,
    c.operational,c.corte,c.lila,c.link_event_id,c.decision,c.decision_id,c.current_decision_id,c.current_name,
    c.current_operational,c.children,c.signals,c.target_id,c.target_principal,c.target_name,
    c.target_group,c.target_operational,c.target_decision_id,c.block_reason)::text) as version
  from checked c
)
select v.*, last_review.case_version=v.version as review_current, last_review.kind as review, last_review.reason as review_reason,
  last_review.created_at as reviewed_at, last_review.previous_principal as reviewed_from,
  last_review.next_principal as reviewed_to, last_review.actor_id as reviewed_by
from versioned v left join lateral (
  select r.kind,r.reason,r.created_at,r.case_version,r.previous_principal,r.next_principal,r.actor_id from app_private.family_audit_events r
  where r.member_id=v.id and r.kind in ('conservar','corregir') order by r.id desc limit 1
) last_review on true;
revoke all on app_private.family_audit_cases from public, anon, authenticated;

create function app_private.require_family_auditor() returns void
language plpgsql stable set search_path = '' as $$
begin
  if auth.uid() is null or not coalesce(public.current_role() in ('admin','superadmin')
      or public.user_has_role('admin') or public.user_has_role('superadmin'), false) then
    raise exception 'Solo Administración y Superadmin pueden revisar estos vínculos.' using errcode='42501';
  end if;
end;
$$;
revoke all on function app_private.require_family_auditor() from public, anon, authenticated;

create function public.auditar_familias(p_estado text default 'pendientes', p_buscar text default '', p_pagina integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare resultado jsonb;
begin
  perform app_private.require_family_auditor();
  if p_estado is null or p_estado not in ('pendientes','administrativos','revisados','todos') then
    raise exception 'Filtro de revisión inválido.';
  end if;
  with matched as materialized (
    select c.* from app_private.family_audit_cases c
    where (cardinality(c.signals)>0 or c.review is not null or c.decision is not null)
      and (p_estado='todos'
        or (p_estado='pendientes' and cardinality(c.signals)>0 and c.review is null and c.decision is null)
        or (p_estado='administrativos' and c.decision is not null and c.review is null)
        or (p_estado='revisados' and c.review is not null))
      and (coalesce(btrim(p_buscar),'')='' or btrim(p_buscar) in (c.member_number,c.principal,c.candidate,c.lila)
        or position(lower(btrim(p_buscar)) in lower(c.full_name))>0)
  ), totals as (select count(*) as n from matched), page as (
    select n, least(greatest(coalesce(p_pagina,1),1),greatest(1,(n+19)/20)) as p from totals
  ), picked as (
    select id,member_number,full_name,principal,current_name,operational,lila,corte,prior,candidate,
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

create function public.resolver_auditoria_familiar(p_socio uuid,p_version text,p_accion text,p_titular text,p_motivo text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caso app_private.family_audit_cases%rowtype;
  antes public.members;
  despues public.members;
  motivo text := btrim(p_motivo);
  permitidas text[] := array['familyPrincipalNumber','familyGroupName'];
begin
  perform app_private.require_family_auditor();
  if p_accion is null or p_accion not in ('conservar','corregir') or coalesce(length(motivo),0) not between 8 and 1000 then
    raise exception 'Indicá la decisión y un motivo de entre 8 y 1.000 caracteres.';
  end if;
  -- Los dos operadores toman las mismas fichas en el mismo orden.
  perform m.id from public.members m where m.id=p_socio or m.member_number=p_titular
    or m.member_number=(select s.meta->>'familyPrincipalNumber' from public.members s where s.id=p_socio)
  order by m.id for update;
  select * into caso from app_private.family_audit_cases where id=p_socio;
  if not found or caso.version is distinct from p_version or caso.review is not null then
    raise exception 'La revisión cambió o ya fue resuelta. Actualizá la lista.';
  end if;
  if cardinality(caso.signals)=0 or caso.decision is not null then
    raise exception 'Esta ficha no tiene un caso pendiente para resolver.';
  end if;
  if p_accion='corregir' then
    if caso.block_reason is not null or p_titular is distinct from caso.candidate then
      raise exception 'El vínculo no se puede corregir con esta evidencia.';
    end if;
    select * into strict antes from public.members where id=p_socio;
    update public.members set meta=coalesce(meta,'{}'::jsonb) || jsonb_build_object(
      'familyPrincipalNumber',p_titular,'familyGroupName',coalesce(caso.target_group,'Grupo '||p_titular))
    where id=p_socio returning * into despues;
    -- Contempla también cambios colaterales que pudieran hacer otros triggers.
    if ((to_jsonb(antes)-'meta'-'updated_at') is distinct from (to_jsonb(despues)-'meta'-'updated_at'))
      or (coalesce(antes.meta,'{}'::jsonb)-permitidas) is distinct from (despues.meta-permitidas) then
      raise exception 'La corrección afectaría otros datos de la ficha. Se canceló completa.';
    end if;
    select version into caso.version from app_private.family_audit_cases where id=p_socio;
  end if;
  insert into app_private.family_audit_events(member_id,actor_id,kind,previous_principal,next_principal,reason,case_version)
    values(p_socio,auth.uid(),p_accion,caso.principal,case when p_accion='corregir' then p_titular else caso.principal end,motivo,caso.version);
  return jsonb_build_object('id',p_socio,'principal',despues.meta->>'familyPrincipalNumber','groupName',despues.meta->>'familyGroupName');
end;
$$;
revoke all on function public.resolver_auditoria_familiar(uuid,text,text,text,text) from public, anon, authenticated;
grant execute on function public.resolver_auditoria_familiar(uuid,text,text,text,text) to authenticated;
