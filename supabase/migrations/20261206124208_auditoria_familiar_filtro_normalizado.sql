-- Conserva el filtro por defecto de Administración también en la búsqueda optimizada.
create or replace function public.auditar_familias(p_estado text default 'pendientes', p_buscar text default '', p_pagina integer default 1)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  resultado jsonb;
  needle text := btrim(coalesce(p_buscar,''));
  candidates uuid[];
begin
  perform app_private.require_family_auditor();
  p_estado := coalesce(nullif(btrim(p_estado), ''), 'pendientes');
  if p_estado not in ('pendientes','administrativos','revisados','todos','inactivos') then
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
