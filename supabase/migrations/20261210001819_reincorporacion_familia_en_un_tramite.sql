-- Cada búsqueda es de sólo lectura. Los vínculos y el cierre se confirman en la misma transacción.
create or replace function app_private.reinstatement_draft_holder(h public.members, promote boolean)
returns text language plpgsql stable set search_path='' as $$
declare effective text:=coalesce(app_private.reinstatement_category_correction(h,h.member_number)->>'toTier',h.tier);
begin
 if coalesce(nullif(h.meta->>'familyPrincipalNumber',''),h.member_number)<>h.member_number
    or app_private.reinstatement_needs_family_review(h) then
   raise exception 'Elegí una ficha titular válida.' using errcode='22023';
 end if;
 if promote then
   if effective<>'socio_individual' or public.member_is_dues_exempt(h)
      or app_private.reinstatement_has_nonsocial_evidence(h)
      or not exists(select 1 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
        where s.key='member_tiers' and t->>'id'='socio_familiar' and t->>'isActive'='true') then
     raise exception 'La categoría vigente del titular requiere revisión.' using errcode='22023';
   end if;
   effective:='socio_familiar';
 end if;
 if app_private.reinstatement_family_member_tier(effective) is null then
   raise exception 'Elegí pasar al titular a Socio Familiar antes de incorporar integrantes.' using errcode='22023';
 end if;
 return effective;
end $$;

create or replace function public.revisar_integrante_reincorporacion(
 p_member_id uuid,p_integrante_id uuid,p_promover boolean,p_version_historica text
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare h public.members; c public.members; prior text; target text; evidence text; label text;
  a app_private.family_audit_cases%rowtype;
begin
 perform app_private.require_family_auditor();
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict h from public.members where id=p_member_id;
 select * into strict c from public.members where id=p_integrante_id;
 target:=app_private.reinstatement_family_member_tier(app_private.reinstatement_draft_holder(h,p_promover));
 prior:=coalesce(nullif(c.meta->>'familyPrincipalNumber',''),c.member_number);
 if h.id=c.id or prior=h.member_number then raise exception 'Esta ficha ya pertenece al grupo.' using errcode='22023'; end if;
 if exists(select 1 from public.members d where d.id<>c.id and d.meta->>'familyPrincipalNumber'=c.member_number)
    or exists(select 1 from public.member_adherents d where d.member_id=c.id) then
   raise exception 'Esta ficha tiene integrantes a cargo. Revisá su titularidad.' using errcode='22023'; end if;
 if lower(coalesce(c.meta->>'historicalDuplicate','false')) in ('true','1','t')
    or coalesce(nullif(c.meta->>'canonicalMemberNumber',''),c.member_number)<>c.member_number
    or concat_ws(' ',c.meta->>'bajaMotivo',c.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
    or app_private.reinstatement_has_nonsocial_evidence(c) then
   raise exception 'La ficha requiere revisión antes de incorporarla al grupo.' using errcode='22023'; end if;
 if abs(c.outstanding_balance)>0.009 or abs(public.member_dues_balance(c.id))>0.009
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=c.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=c.id and p.capital_open>0.009) then
   raise exception 'El integrante tiene saldo o cuotas propias pendientes. Revisá su cuenta.' using errcode='22023'; end if;
 select * into a from app_private.family_audit_cases_for(array[c.id]);
 if p_version_historica is not null then
   if not found or a.version is distinct from p_version_historica or a.candidate is distinct from h.member_number
     or a.block_reason is not null or a.review is not null or a.decision is not null or cardinality(a.signals)=0 then
     raise exception 'La revisión del vínculo histórico cambió o requiere conciliación.' using errcode='40001'; end if;
 elsif prior<>c.member_number or a.review is not null or a.decision is not null or (a.candidate is not null and a.candidate not in (c.member_number,h.member_number))
    or (a.candidate=h.member_number and (a.review is not null or a.decision is not null or a.block_reason is not null)) then
   raise exception 'El vínculo de esta ficha requiere revisar el grupo anterior.' using errcode='22023';
 end if;
 evidence:=app_private.reinstatement_family_quota_evidence(c);
 if c.tier<>target and (c.tier<>'socio_individual' or (evidence is distinct from target and
    (target<>'grupo_familiar_familiar' or public.member_is_dues_exempt(c) or evidence is not null
     or exists(select 1 from jsonb_array_elements_text(coalesce(nullif(c.meta->'cuotaCategories','null'),'[]')) k
       where app_private.reinstatement_category_token(k) not in ('socio_individual','abono_tenis','turf','escuela_tenis_socio','voleibol_socio'))))) then
   raise exception 'Las categorías del integrante y del titular requieren revisión.' using errcode='22023'; end if;
 select t->>'name' into label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
 where s.key='member_tiers' and t->>'id'=target and t->>'isActive'='true';
 if label is null then raise exception 'La categoría familiar no está vigente en el catálogo.'; end if;
 return jsonb_build_object('id',c.id,'memberNumber',c.member_number,'name',c.full_name,'status',c.status,
   'operational',public.member_is_operational(c,public.club_today()),'eligible',true,'balance',c.outstanding_balance,
   'tier',c.tier,'fromPrincipal',prior,'toTier',target,'toLabel',label,'version',md5(to_jsonb(c)::text),'historyVersion',p_version_historica);
end $$;

create or replace function public.confirmar_reincorporacion_con_vinculos(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 h public.members; c public.members; prior app_private.reinstatement_requests; draft jsonb:=p_payload->'familyDraft';
 links jsonb:=draft->'links'; promote boolean:=coalesce((draft->>'promote')::boolean,false);
 key text:=p_payload->>'requestId'; ids uuid[]; link jsonb; checked jsonb; reviewed jsonb:='[]'; before_quote jsonb;
 why text; saved_result jsonb; inner_payload jsonb; record_changes jsonb:='[]';
begin
 perform app_private.require_family_auditor();
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para reincorporar el grupo.' using errcode='42501'; end if;
 if coalesce(key,'') !~ '^[A-Za-z0-9._:-]{8,80}$' or jsonb_typeof(links) is distinct from 'array'
    or jsonb_typeof(p_payload->'householdIds') is distinct from 'array' or (not promote and jsonb_array_length(links)=0) then
   raise exception 'Falta revisar la selección familiar.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('reincorporacion:'||key,0));
 select * into prior from app_private.reinstatement_requests where request_id=key;
 if found then
   if prior.operation<>'activate' or prior.actor_id is distinct from auth.uid() or not (prior.result ? 'familyChanges')
     or prior.payload->'familyDraftOriginal' is distinct from p_payload then
     raise exception 'La solicitud ya se usó con otros datos.' using errcode='23505'; end if;
   return prior.result||jsonb_build_object('alreadyApplied',true);
 end if;
 select array_agg(x::uuid) into ids from jsonb_array_elements_text(p_payload->'householdIds')x;
 if exists(select 1 from jsonb_array_elements(links) l where l->>'id' is null
      or not ((l->>'id')::uuid=any(coalesce(ids,'{}'::uuid[]))))
   or (select count(distinct l->>'id') from jsonb_array_elements(links)l)<>jsonb_array_length(links) then
   raise exception 'Cada vínculo debe corresponder a una ficha seleccionada una sola vez.' using errcode='22023'; end if;
 perform m.id from public.members m where m.id=any(ids) or m.id=(p_payload->>'memberId')::uuid
   or m.member_number in (select c0.meta->>'familyPrincipalNumber' from public.members c0 where c0.id=any(ids))
   order by m.id for update;
 select * into strict h from public.members where id=(p_payload->>'memberId')::uuid;
 perform 1 from public.fee_ledger_lines where member_number=h.member_number order by id for update;
 perform 1 from public.member_dues_periods where member_id=h.id order by due_on for update;
 perform 1 from public.inactive_debt_plan where member_id=h.id for update;
 if p_payload->>'snapshot' is distinct from app_private.reinstatement_snapshot(h.id)
     or (p_payload->>'expectedBalance')::numeric is distinct from h.outstanding_balance then
   raise exception 'La cuenta o el grupo cambió. Volvé a consultar.' using errcode='40001'; end if;
 perform app_private.reinstatement_draft_holder(h,promote);
 before_quote:=app_private.reinstatement_update_quote(h.id);
 for link in select value from jsonb_array_elements(links) loop
   why:=btrim(coalesce(link->>'reason',''));
   if length(why) not between 8 and 1000 then raise exception 'Indicá el motivo del vínculo familiar.' using errcode='22023'; end if;
   checked:=public.revisar_integrante_reincorporacion(h.id,(link->>'id')::uuid,promote,link->>'historyVersion');
   if checked->>'version' is distinct from link->>'version' then
     raise exception 'La ficha del integrante cambió. Volvé a consultar.' using errcode='40001'; end if;
   reviewed:=reviewed||jsonb_build_array(checked||jsonb_build_object('reason',why));
 end loop;
 -- Primero se aplican las correcciones respaldadas por auditoría con su propia validación de versión.
 for checked in select value from jsonb_array_elements(reviewed) where value->>'historyVersion' is not null loop
   perform public.resolver_auditoria_familiar((checked->>'id')::uuid,checked->>'historyVersion','corregir',h.member_number,checked->>'reason');
 end loop;
 if promote then
   why:=btrim(coalesce(p_payload->>'reason',''));
   if length(why) not between 8 and 1000 then raise exception 'Indicá el motivo de la nueva categoría del titular.'; end if;
   update public.members set tier='socio_familiar' where id=h.id;
   record_changes:=jsonb_build_array(jsonb_build_object('memberId',h.id,'memberNumber',h.member_number,'fromTier',h.tier,'toTier','socio_familiar','reason',why));
 end if;
 for checked in select value from jsonb_array_elements(reviewed) loop
   select * into strict c from public.members where id=(checked->>'id')::uuid;
   update public.members set tier=checked->>'toTier',
     meta=coalesce(meta,'{}')||jsonb_build_object('familyPrincipalNumber',h.member_number,
       'familyGroupName',coalesce(nullif(h.meta->>'familyGroupName',''),'Grupo '||h.member_number))
     where id=c.id;
   if public.member_dues_balance(c.id)<>0 or (select outstanding_balance from public.members where id=c.id)<>0 then
     raise exception 'El vínculo modificaría la cuenta del integrante.'; end if;
   record_changes:=record_changes||jsonb_build_array(jsonb_build_object('memberId',c.id,'memberNumber',c.member_number,
     'fromTier',c.tier,'toTier',checked->>'toTier','fromPrincipal',checked->>'fromPrincipal','toPrincipal',h.member_number,'reason',checked->>'reason'));
 end loop;
 if public.member_dues_balance(h.id) is distinct from h.outstanding_balance or
    app_private.reinstatement_update_quote(h.id) is distinct from before_quote then
   raise exception 'El cambio de grupo alteraría la actualización de deuda revisada.' using errcode='40001'; end if;
 inner_payload:=(p_payload-'familyDraft')||jsonb_build_object('familyDraftOriginal',p_payload,'snapshot',app_private.reinstatement_snapshot(h.id));
 saved_result:=public.confirmar_reincorporacion_familiar(inner_payload)||jsonb_build_object('familyChanges',record_changes);
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   select auth.uid(),'reinstatement_family_link','members',(r->>'memberId')::uuid,r||jsonb_build_object('requestId',key,'principalId',h.id)
     from jsonb_array_elements(record_changes)r;
 update app_private.reinstatement_requests set result=saved_result where request_id=key;
 if not found then raise exception 'No se pudo verificar el cierre del trámite.'; end if;
 return saved_result;
end $$;

revoke all on function app_private.reinstatement_draft_holder(public.members,boolean),
 public.revisar_integrante_reincorporacion(uuid,uuid,boolean,text),public.confirmar_reincorporacion_con_vinculos(jsonb) from public,anon,authenticated;
grant execute on function public.revisar_integrante_reincorporacion(uuid,uuid,boolean,text),public.confirmar_reincorporacion_con_vinculos(jsonb) to authenticated;
notify pgrst,'reload schema';
