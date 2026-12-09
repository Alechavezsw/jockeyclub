-- Reincorporación general de familias: familiar ordinario, AMET, vitalicio y
-- fundador. Sólo se corrige evidencia inequívoca al cerrar el trámite; no se
-- reconstruyen vínculos ni se activan fichas por aplicar esta migración.

create or replace function app_private.reinstatement_category_token(value text)
returns text language sql immutable set search_path='' as $$
 select btrim(regexp_replace(translate(lower(coalesce(value,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]+','_','g'),'_')
$$;

create or replace function app_private.reinstatement_family_member_tier(principal_tier text)
returns text language sql immutable set search_path='' as $$
 select case principal_tier
  when 'socio_familiar' then 'grupo_familiar_familiar'
  when 'socio_familiar_amet' then 'grupo_familiar_amet'
  when 'socio_vitalicio' then 'grupo_familiar_vitalicio'
  when 'fundador' then 'grupo_familiar_fundador' end
$$;

create or replace function app_private.reinstatement_has_nonsocial_evidence(m public.members)
returns boolean language sql immutable set search_path='' as $$
 select exists(select 1 from jsonb_array_elements(case when jsonb_typeof(m.meta->'cuotaCategories')='array'
  then m.meta->'cuotaCategories' else '[]'::jsonb end) c
  where jsonb_typeof(c)='string'
    and app_private.reinstatement_category_token(c#>>'{}') ~ '(^|_)no_socios?[0-9]*(_|$)')
$$;

create or replace function app_private.reinstatement_family_quota_evidence(m public.members)
returns text language plpgsql stable set search_path='' as $$
declare category jsonb; normalized text; social text; candidate text; amet_component boolean:=false;
begin
 if jsonb_typeof(m.meta->'cuotaCategories') is distinct from 'array' then return null; end if;
 for category in select value from jsonb_array_elements(m.meta->'cuotaCategories') loop
  if jsonb_typeof(category) is distinct from 'string' then return null; end if;
  normalized:=app_private.reinstatement_category_token(category#>>'{}');
  if normalized ~ '(^|_)no_socios?[0-9]*(_|$)' then return null; end if;
  candidate:=case
   when normalized in ('socio_familiar','socio_familiar_titular') then 'socio_familiar'
   when normalized in ('socio_familiar_amet','socio_familiar_amet_titular') then 'socio_familiar_amet'
   when normalized in ('socio_vitalicio','vitalicio') then 'socio_vitalicio'
   when normalized in ('fundador','socio_fundador') then 'fundador'
   when normalized in ('grupo_familiar','grupo_familiar_familiar') then 'grupo_familiar_familiar'
   when normalized='grupo_familiar_amet' then 'grupo_familiar_amet'
   when normalized='grupo_familiar_vitalicio' then 'grupo_familiar_vitalicio'
   when normalized='grupo_familiar_fundador' then 'grupo_familiar_fundador' end;
  if candidate is not null then
   if social is not null and social<>candidate then return null; end if;
   social:=candidate; continue;
  end if;
  -- Etiquetas de servicios documentadas en el padrón. Se conservan intactas;
  -- aquí sólo se evita confundirlas con una segunda categoría social.
  if normalized in ('abono_tenis','turf','escuela_tenis_socio','voleibol_socio') then continue; end if;
  -- Otros servicios requieren correspondencia exacta con el catálogo activo y
  -- la indicación explícita «Socio». No se ignoran categorías desconocidas.
  if normalized ~ '_socio$' and exists(
   select 1 from public.app_settings s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end)t
   where s.key='member_tiers' and t->>'isActive'='true'
    and normalized in (app_private.reinstatement_category_token(t->>'id'),app_private.reinstatement_category_token(t->>'name'))
    and concat_ws('_',app_private.reinstatement_category_token(t->>'id'),app_private.reinstatement_category_token(t->>'name')) !~ '(no_socio|grupo_familiar|socio_familiar|socio_individual|vitalicio|fundador|comision)'
  ) then continue; end if;
  -- En LILA este componente documenta AMET; no es otra cuota ni autoriza AMET
  -- por sí solo. Debe acompañar a una categoría familiar AMET inequívoca.
  if normalized in ('interes_por_transaccion_2_5_grupo_familiar_amet','interes_por_transaccion_25_grupo_familiar_amet') then
   amet_component:=true; continue;
  end if;
  return null;
 end loop;
 if amet_component and social is distinct from 'socio_familiar_amet' and social is distinct from 'grupo_familiar_amet' then return null; end if;
 return social;
end $$;

create or replace function app_private.reinstatement_has_family_member_evidence(m public.members)
returns boolean language sql immutable set search_path='' as $$
 select coalesce(m.tier like 'grupo_familiar_%',false) or exists(
  select 1 from jsonb_array_elements(case when jsonb_typeof(m.meta->'cuotaCategories')='array'
   then m.meta->'cuotaCategories' else '[]'::jsonb end)c
  where jsonb_typeof(c)='string' and app_private.reinstatement_category_token(c#>>'{}') in
   ('grupo_familiar','grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador'))
$$;

create or replace function app_private.reinstatement_needs_family_review(m public.members)
returns boolean language plpgsql stable set search_path='' as $$
declare principal text:=nullif(btrim(m.meta->>'familyPrincipalNumber'),''); holder public.members;
begin
 if principal is null or principal=m.member_number then return app_private.reinstatement_has_family_member_evidence(m); end if;
 select * into holder from public.members where member_number=principal;
 return not found or coalesce(nullif(btrim(holder.meta->>'familyPrincipalNumber'),''),holder.member_number) is distinct from principal;
end $$;

create or replace function app_private.reinstatement_category_correction(m public.members, principal text)
returns jsonb language plpgsql stable set search_path='' as $$
declare target text; holder_tier text; target_label text; source_label text; holder public.members;
begin
 if public.member_is_operational(m,public.club_today()) or m.tier is distinct from 'socio_individual'
  or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number) is distinct from principal
  or lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
  or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
  or concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
  or app_private.reinstatement_needs_family_review(m) then return null; end if;
 target:=app_private.reinstatement_family_quota_evidence(m);
 if m.member_number=principal then
  if app_private.reinstatement_family_member_tier(target) is null then return null; end if;
  -- Una exención vigente nunca se convierte en una categoría que cobra cuota.
  if public.member_is_dues_exempt(m) and target not in ('socio_vitalicio','fundador') then return null; end if;
 else
  if target not in ('grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador') or target is null
   or abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009) then return null; end if;
  select * into holder from public.members where member_number=principal;
  if not found or coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)<>principal then return null; end if;
  holder_tier:=holder.tier;
  if app_private.reinstatement_family_member_tier(holder_tier) is null then
   holder_tier:=app_private.reinstatement_category_correction(holder,principal)->>'toTier';
  end if;
  if app_private.reinstatement_family_member_tier(holder_tier) is distinct from target then return null; end if;
  if not exists(select 1 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
   where s.key='member_tiers' and t->>'id'=holder_tier and t->>'isActive'='true') then return null; end if;
 end if;
 select nullif(t->>'name','') into target_label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id'=target and t->>'isActive'='true';
 if target_label is null then return null; end if;
 select nullif(t->>'name','') into source_label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id'=m.tier;
 return jsonb_build_object('fromTier',m.tier,'toTier',target,'fromLabel',coalesce(source_label,'SOCIO INDIVIDUAL'),
  'toLabel',target_label,'reason','La categoría de cuota guardada y el vínculo familiar verifican esta categoría.');
end $$;

-- Sólo integrantes reales de un titular catalogado, sin deuda ni crédito propio.
-- El titular puede estar todavía inactivo: el cierre ya creó su acuerdo/plan y
-- la activación del hogar es una sola transacción, independientemente del orden.
create or replace function app_private.reinstatement_valid_family_member(m public.members, principal text, allow_proposed boolean default false)
returns boolean language plpgsql stable set search_path='' as $$
declare holder public.members; holder_tier text;
begin
 if m.member_number=principal or m.meta->>'familyPrincipalNumber' is distinct from principal
  or m.tier not in ('grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador') or m.tier is null
  or lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
  or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
  or concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
  or app_private.reinstatement_has_nonsocial_evidence(m)
  or abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009
  or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
  or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009) then return false; end if;
 select * into holder from public.members where member_number=principal;
 if not found or coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)<>principal then return false; end if;
 holder_tier:=holder.tier;
 if allow_proposed and app_private.reinstatement_family_member_tier(holder_tier) is null then
  holder_tier:=app_private.reinstatement_category_correction(holder,principal)->>'toTier';
 end if;
 if app_private.reinstatement_family_member_tier(holder_tier) is distinct from m.tier then return false; end if;
 return (select count(distinct t->>'id')=2 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id' in (m.tier,holder_tier) and t->>'isActive'='true');
end $$;

-- Un titular ya operativo conserva su cuenta: para sumar integrantes debe estar
-- sin deuda exigible o con un plan vigente al día que cubra todo el saldo.
create or replace function app_private.reinstatement_family_account_clear(holder public.members)
returns boolean language plpgsql stable set search_path='' as $$
declare plan jsonb;
begin
 if public.member_dues_balance(holder.id) is distinct from holder.outstanding_balance then return false; end if;
 if holder.outstanding_balance<=0.009 then return true; end if;
 plan:=app_private.reinstatement_plan_json(holder.id);
 return coalesce(plan->>'status'='active'
  and coalesce((plan->>'overdueAmount')::numeric,0)<=0.009
  and holder.outstanding_balance<=coalesce((plan->>'remainingFinanced')::numeric,0)+0.009,false);
end $$;

create or replace function app_private.reinstatement_block_reason(m public.members, principal text)
returns text language sql stable set search_path='' as $$
 select case
  when coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>principal then 'El socio pertenece a otro grupo.'
  when lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
   or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
   then 'Ficha histórica duplicada: requiere revisión.'
  when concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)' then 'Baja por fallecimiento.'
  when m.tier ilike '%no_socio%' or (not public.member_is_operational(m,public.club_today()) and app_private.reinstatement_has_nonsocial_evidence(m))
   then 'La ficha no corresponde al circuito social.'
  when app_private.reinstatement_needs_family_review(m)
   then 'El integrante no tiene un titular familiar válido. Revisá Socios → Revisión vínculos y después retomá la reincorporación.'
  when m.member_number<>principal and (abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009)
   then 'El integrante tiene saldo propio: debe conciliarse en su ficha.'
  when m.member_number<>principal and (
   exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009))
   then 'El integrante tiene conceptos propios pendientes: debe conciliarse en su ficha.'
  when m.member_number<>principal and not app_private.reinstatement_valid_family_member(m,principal,true)
   and app_private.reinstatement_category_correction(m,principal) is null
   then 'Revisar categoría del integrante antes de reincorporarlo.'
  when m.member_number=principal and m.tier='socio_individual' and not public.member_is_operational(m,public.club_today())
   and app_private.reinstatement_family_member_tier(app_private.reinstatement_family_quota_evidence(m)) is not null
   and app_private.reinstatement_category_correction(m,principal) is null
   then 'Revisar categoría familiar del titular antes de reincorporarlo.'
  else null end
$$;

-- Los contratos monetarios, permisos, snapshot e idempotencia de PR179/180/181
-- permanecen intactos. Las marcas del parche permiten reaplicar la migración.
do $patch$
declare definition text; needle text;
begin
 definition:=pg_get_functiondef('public.preparar_reincorporacion_familiar(uuid)'::regprocedure);
 if position('''needsFamilyReview''' in definition)=0 then
  needle:='''requestedMemberId'',requested.id,''member'',jsonb_build_object';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra el resultado de preparación esperado.'; end if;
  definition:=replace(definition,needle,'''requestedMemberId'',requested.id,''needsFamilyReview'',app_private.reinstatement_needs_family_review(requested) or app_private.reinstatement_needs_family_review(m),''member'',jsonb_build_object');
  needle:='current_plan:=app_private.reinstatement_plan_json(m.id);';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la revisión familiar esperada.'; end if;
  definition:=replace(definition,needle,needle||E'\n if app_private.reinstatement_needs_family_review(requested) or app_private.reinstatement_needs_family_review(m) then\n   problems:=array_append(problems,''El vínculo familiar requiere revisión. Abrí Socios → Revisión vínculos y después retomá la reincorporación.'');\n end if;');
  needle:='if not found then raise exception ''No se encuentra el titular de este grupo. Revisá el vínculo familiar.'' using errcode=''22023''; end if;';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la resolución de titular esperada.'; end if;
  definition:=replace(definition,needle,'if not found or app_private.reinstatement_needs_family_review(requested) then m:=requested; end if;');
  execute definition;
 end if;

 definition:=pg_get_functiondef('public.reincorporar_socio(uuid,uuid[],text)'::regprocedure);
 if position('v_family_member boolean' in definition)=0 then
  needle:='v_join date;';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la declaración de activación esperada.'; end if;
  definition:=replace(definition,needle,needle||E'\n  v_family_member boolean;\n  v_principal_was_operational boolean;');
  needle:='foreach v_id in array p_household_ids loop';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra el inicio de la activación del grupo.'; end if;
  definition:=replace(definition,needle,E'v_principal_was_operational := coalesce((select public.member_is_operational(holder,v_today) from public.members holder where holder.id=p_member_id),false);\n  '||needle);
  needle:='v_balance := round(public.member_dues_balance(v_id), 2);';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la validación de saldo esperada.'; end if;
  definition:=replace(definition,needle,E'if app_private.reinstatement_needs_family_review(v_member) then\n      raise exception ''El integrante no tiene un titular familiar válido. Revisá Socios → Revisión vínculos.'' using errcode=''22023'';\n    end if;\n    if v_id<>p_member_id and v_principal_was_operational and not exists(\n      select 1 from public.members holder where holder.id=p_member_id\n        and holder.member_number=v_principal and app_private.reinstatement_family_account_clear(holder)) then\n      raise exception ''El titular activo tiene deuda exigible: regularizala antes de reincorporar integrantes.'' using errcode=''22023'';\n    end if;\n    v_family_member := v_id<>p_member_id\n      and exists(select 1 from public.members holder where holder.id=p_member_id\n        and holder.member_number=v_principal\n        and coalesce(nullif(holder.meta->>''familyPrincipalNumber'',''''),holder.member_number)=v_principal\n        and (not v_principal_was_operational or app_private.reinstatement_family_account_clear(holder)))\n      and app_private.reinstatement_valid_family_member(v_member,v_principal);\n    '||needle);
  needle:='v_member.tier is distinct from ''grupo_familiar_familiar''';
  if cardinality(string_to_array(definition,needle))<>3 then raise exception 'No se encuentran las dos guardas de acuerdo individual esperadas.'; end if;
  definition:=replace(definition,needle,'not v_family_member');
  needle:='v_member.tier = ''grupo_familiar_familiar''';
  if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la guarda de saldo familiar esperada.'; end if;
  definition:=replace(definition,needle,'v_family_member');
  execute definition;
 end if;

 -- Mantiene exactamente el tipo compuesto de la auditoría. La evidencia se
 -- consulta por id sin añadir columnas a roster/evidence/select v.*.
 if to_regprocedure('app_private.family_audit_cases_for(uuid[])') is not null then
  definition:=pg_get_functiondef('app_private.family_audit_cases_for(uuid[])'::regprocedure);
  if position('app_private.reinstatement_needs_family_review(' in definition)=0 then
   needle:='not m.operational and m.tier like ''grupo_familiar%'' and coalesce(m.principal,m.member_number) = m.member_number';
   if cardinality(string_to_array(definition,needle))<>2 then raise exception 'No se encuentra la detección de integrantes sin titular en auditoría.'; end if;
   definition:=replace(definition,needle,'not m.operational and app_private.reinstatement_needs_family_review((select source from public.members source where source.id=m.id))');
   execute definition;
  end if;
  alter function app_private.family_audit_cases_for(uuid[]) set search_path='';
 end if;
end $patch$;

revoke all on function app_private.reinstatement_category_token(text),
 app_private.reinstatement_family_member_tier(text),app_private.reinstatement_has_nonsocial_evidence(public.members),
 app_private.reinstatement_family_quota_evidence(public.members),app_private.reinstatement_has_family_member_evidence(public.members),
 app_private.reinstatement_needs_family_review(public.members),app_private.reinstatement_category_correction(public.members,text),
 app_private.reinstatement_valid_family_member(public.members,text,boolean),app_private.reinstatement_family_account_clear(public.members),
 app_private.reinstatement_block_reason(public.members,text)
 from public,anon,authenticated;
revoke all on function public.preparar_reincorporacion_familiar(uuid),public.reincorporar_socio(uuid,uuid[],text) from public,anon;
grant execute on function public.preparar_reincorporacion_familiar(uuid),public.reincorporar_socio(uuid,uuid[],text) to authenticated;
notify pgrst,'reload schema';
