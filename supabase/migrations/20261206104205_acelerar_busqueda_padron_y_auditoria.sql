-- Expresiones idénticas a las del buscador. Los DNI y teléfonos admiten separadores.
create index if not exists members_lookup_number_digits_idx on public.members using gin
  ((regexp_replace(coalesce(member_number::text, ''), '\D', '', 'g')) gin_trgm_ops);
create index if not exists members_lookup_document_digits_idx on public.members using gin
  ((regexp_replace(coalesce(document_number, ''), '\D', '', 'g')) gin_trgm_ops);
create index if not exists profiles_lookup_document_digits_idx on public.profiles
  ((regexp_replace(coalesce(document_number, ''), '\D', '', 'g')));
create index if not exists profiles_lookup_email_idx on public.profiles (lower(email));

create index if not exists members_family_principal_audit_idx on public.members
  (nullif(btrim(meta->>'familyPrincipalNumber'),''));
create index if not exists audit_logs_family_decision_idx on public.audit_logs
  (entity_id, created_at desc, id desc) where entity_type in ('member','members') and entity_id is not null
    and (action ~* '(famil|household|titularidad)' or (action='member.profile_update' and payload->>'source' ~* '^(famil|titularidad)'));

create or replace function public.search_members_scoped(
  p_query text,
  p_limit integer,
  p_scope text
)
returns table (
  id uuid,
  member_number text,
  full_name text,
  document_number text,
  status text,
  has_portal boolean,
  tier text,
  outstanding_balance numeric,
  next_due_date date,
  cuota_categories jsonb,
  baja_fecha text,
  pending_baja text
)
language plpgsql
security definer
set search_path to 'public'
set plan_cache_mode to force_custom_plan
as $function$
declare
  q text := left(trim(coalesce(p_query, '')), 80);
  folded text;
  digits text;
  letters text;
  like_email text;
  words text[];
  anchor text;
  cap integer;
  v_staff boolean := public.has_staff_access();
  v_scope text := lower(coalesce(nullif(btrim(p_scope), ''), 'operational'));
  v_key text;
  v_hits integer;
  fold_from constant text := 'áéíóúüñàèìòùäëïö';
  fold_to constant text := 'aeiouunaeiouaeioo';
begin
  if q = '' then
    return;
  end if;
  if v_scope not in ('operational', 'reactivate', 'historical') then
    v_scope := 'operational';
  end if;

  digits := regexp_replace(q, '\D', '', 'g');
  folded := translate(lower(q), fold_from, fold_to);
  letters := regexp_replace(folded, '[^a-z]', '', 'g');

  if v_staff then
    if char_length(q) < 2 and char_length(digits) < 3 then
      return;
    end if;
    cap := least(50, greatest(1, coalesce(p_limit, 8)));
  else
    if v_scope <> 'operational' then
      return;
    end if;
    if char_length(letters) < 3 then
      return;
    end if;
    cap := least(5, greatest(1, coalesce(p_limit, 5)));

    v_key := left(coalesce(auth.uid()::text, public.lookup_client_ip()), 120);
    insert into public.member_lookup_rate as r (client_key, window_start, hits)
    values (v_key, now(), 1)
    on conflict (client_key) do update
      set hits = case
            when r.window_start < now() - interval '10 minutes' then 1
            else r.hits + 1
          end,
          window_start = case
            when r.window_start < now() - interval '10 minutes' then now()
            else r.window_start
          end
    returning r.hits into v_hits;

    if v_hits > 30 then
      raise exception 'Demasiadas búsquedas. Esperá un momento.';
    end if;
  end if;

  select coalesce(array_agg(tok), '{}')
    into words
  from (
    select tok
    from unnest(regexp_split_to_array(folded, '[^a-z0-9]+')) as tok
    where char_length(tok) >= 2
      and tok ~ '[a-z]'
  ) tokens;

  -- El término más largo reduce los candidatos antes de comprobar todas las palabras.
  select tok into anchor from unnest(words) as tok order by length(tok) desc limit 1;
  like_email := '%' || replace(replace(replace(folded, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  select
    m.id,
    m.member_number::text,
    m.full_name,
    case when v_staff then m.document_number::text else null end,
    m.status::text,
    (
      m.profile_id is not null
      or coalesce(m.meta->>'portalProvisionedAt', '') <> ''
      or coalesce(m.meta->>'portalUsername', '') <> ''
      or exists (
        select 1
        from public.profiles p
        where (
          length(regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g')) >= 7
          and regexp_replace(coalesce(p.document_number, ''), '\D', '', 'g')
            = regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g')
        )
        or (
          coalesce(m.email, '') <> ''
          and lower(p.email) = lower(m.email)
        )
      )
    ) as has_portal,
    case when v_staff then m.tier::text else null end,
    case when v_staff then m.outstanding_balance else null end,
    case when v_staff then m.next_due_date else null end,
    case
      when v_staff then coalesce(m.meta->'cuotaCategories', '[]'::jsonb)
      else null
    end as cuota_categories,
    nullif(left(coalesce(m.meta->>'bajaFecha', ''), 10), '') as baja_fecha,
    case
      when coalesce(m.meta->>'pendingBaja', '') in ('true', 't', '1') then 'true'
      else null
    end as pending_baja
  from public.members m
  where
    (
      case v_scope
        when 'reactivate' then public.member_is_reactivatable(m)
        when 'historical' then true
        else public.member_is_operational(m)
      end
    )
    and (
      (
        anchor is not null
        and translate(lower(m.full_name), fold_from, fold_to) like '%' || anchor || '%'
        and not exists (
          select 1
          from unnest(words) as tok
          where translate(lower(m.full_name), fold_from, fold_to) not like '%' || tok || '%'
        )
      )
      or (
        v_staff
        and char_length(digits) >= 3
        and (
          regexp_replace(coalesce(m.member_number::text, ''), '\D', '', 'g') like '%' || digits || '%'
          or regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g') like '%' || digits || '%'
          or (
            char_length(digits) >= 6
            and regexp_replace(coalesce(m.phone, ''), '\D', '', 'g') like '%' || digits || '%'
          )
        )
      )
      or (
        coalesce(m.email, '') <> ''
        and (
          position('@' in q) > 0
          or position('.' in folded) > 0
          or (char_length(folded) >= 5 and folded ~ '[a-z]' and position(' ' in btrim(q)) = 0)
        )
        and translate(lower(coalesce(m.email, '')), fold_from, fold_to) like like_email escape '\'
      )
    )
  order by
    case
      when v_staff and char_length(digits) >= 3
        and regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g') = digits then 0
      when v_staff
        and regexp_replace(coalesce(m.member_number::text, ''), '\D', '', 'g') = digits
        and digits <> '' then 1
      when position('@' in q) > 0
        and translate(lower(coalesce(m.email, '')), fold_from, fold_to) = folded then 2
      when cardinality(words) > 0
        and translate(lower(m.full_name), fold_from, fold_to) like (words[1] || '%') then 3
      else 4
    end,
    m.full_name, m.member_number, m.id
  limit cap;
end;
$function$;

revoke all on function public.search_members_scoped(text, integer, text) from public, anon, authenticated;

-- Construye la evidencia completa del socio, de sus titulares actual y propuesto
-- y de sus dependientes aunque no coincidan con el texto buscado.
create function app_private.family_audit_cases_for(p_ids uuid[])
returns setof app_private.family_audit_cases language sql stable as $audit$
with seed as materialized (
  select m.member_number, nullif(btrim(m.meta->>'familyPrincipalNumber'),'') as principal,
    nullif(btrim(l.principal_number),'') as lila,
    (select e.previous_principal from app_private.family_audit_events e
     where e.member_id=m.id and e.kind in ('cambio','baja') order by id desc limit 1) as prior
  from public.members m left join public.lila_grupo_familiar l on l.member_number=m.member_number
  where m.id=any(p_ids)
), related as (
  select member_number from seed union select principal from seed union select lila from seed union select prior from seed
), manual as (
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
  where p_ids is null or m.member_number in (select member_number from related)
), dependents as (
  select nullif(btrim(meta->>'familyPrincipalNumber'),'') as principal, count(*) as children
  from public.members where nullif(btrim(meta->>'familyPrincipalNumber'),'') <> member_number
  and (p_ids is null or nullif(btrim(meta->>'familyPrincipalNumber'),'') in (select member_number from seed)) group by 1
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
  where p_ids is null or m.id=any(p_ids)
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
$audit$;
revoke all on function app_private.family_audit_cases_for(uuid[]) from public, anon, authenticated;

create or replace view app_private.family_audit_cases as
select * from app_private.family_audit_cases_for(null);
create or replace function public.auditar_familias(p_estado text default 'pendientes', p_buscar text default '', p_pagina integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  resultado jsonb;
  needle text := btrim(coalesce(p_buscar,''));
  candidates uuid[];
begin
  perform app_private.require_family_auditor();
  if p_estado is null or p_estado not in ('pendientes','administrativos','revisados','todos','inactivos') then
    raise exception 'Filtro de revisión inválido.';
  end if;
  if needle <> '' then
    -- Un evento antiguo puede dar un candidato adicional. La comparación de evidencia
    -- vigente de abajo descarta ese caso antes de contar o paginar.
    select coalesce(array_agg(id),'{}'::uuid[]) into candidates from (
      select m.id from public.members m where m.member_number=needle
        or nullif(btrim(m.meta->>'familyPrincipalNumber'),'')=needle
        or position(lower(needle) in lower(m.full_name))>0
      union
      select m.id from public.lila_grupo_familiar l join public.members m on m.member_number=l.member_number
        where btrim(l.principal_number)=needle
      union
      select member_id from app_private.family_audit_events where kind='baja' and previous_principal=needle
    ) hits;
  end if;
  with matched as materialized (
    select c.* from app_private.family_audit_cases_for(candidates) c
    where (cardinality(c.signals)>0 or c.review is not null or c.decision is not null or p_estado='inactivos')
      and (p_estado='todos' or (p_estado='inactivos' and not c.operational)
        or (p_estado='pendientes' and cardinality(c.signals)>0 and c.review is null and c.decision is null)
        or (p_estado='administrativos' and c.decision is not null and c.review is null)
        or (p_estado='revisados' and c.review is not null))
      and (needle='' or needle in (c.member_number,c.principal,c.candidate,c.lila)
        or position(lower(needle) in lower(c.full_name))>0)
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
