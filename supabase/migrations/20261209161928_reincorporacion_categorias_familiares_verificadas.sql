-- Repara sólo la discrepancia conocida entre tier individual y categorías de
-- cuota familiares explícitas. No cambia vínculos, servicios ni datos en masa.
-- La corrección se ejecuta dentro del cierre, después de pagar o formalizar el
-- plan y antes de activar. Una revisión o un pago fallido no modifica fichas.

create or replace function app_private.reinstatement_family_quota_evidence(m public.members)
returns text language plpgsql immutable set search_path='' as $$
declare category jsonb; normalized text; social text; candidate text;
begin
 if jsonb_typeof(m.meta->'cuotaCategories') is distinct from 'array' then return null; end if;
 for category in select value from jsonb_array_elements(m.meta->'cuotaCategories') loop
   if jsonb_typeof(category) is distinct from 'string' then return null; end if;
   normalized:=btrim(regexp_replace(lower(category#>>'{}'),'[^a-z0-9]+','_','g'),'_');
   -- El abono conserva su circuito y su importe; no es otra cuota social.
   if normalized='abono_tenis' then continue; end if;
   candidate:=case
     when normalized in ('socio_familiar','socio_familiar_titular') then 'socio_familiar'
     when normalized in ('grupo_familiar','grupo_familiar_familiar') then 'grupo_familiar_familiar'
     else null end;
   -- No convertir categorías exentas, AMET, no-socio, ambiguas o desconocidas.
   if candidate is null or (social is not null and social<>candidate) then return null; end if;
   social:=candidate;
 end loop;
 return social;
end $$;

create or replace function app_private.reinstatement_category_correction(m public.members, principal text)
returns jsonb language plpgsql stable set search_path='' as $$
declare target text; target_label text; source_label text; holder public.members; holder_evidence text;
begin
 -- Una categoría administrativa de una ficha operativa nunca se sustituye por
 -- este antecedente. Tampoco se amplía la excepción a otras categorías.
 if public.member_is_operational(m,public.club_today()) or m.tier is distinct from 'socio_individual'
   or public.member_is_dues_exempt(m)
   or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number) is distinct from principal
   or lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
   or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
   or concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)' then return null; end if;
 target:=app_private.reinstatement_family_quota_evidence(m);
 if m.member_number=principal then
   if target is distinct from 'socio_familiar' then return null; end if;
 else
   if target is distinct from 'grupo_familiar_familiar'
     or abs(coalesce(m.outstanding_balance,0))>0.009
     or abs(public.member_dues_balance(m.id))>0.009
     or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
     or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009) then return null; end if;
   select * into holder from public.members where member_number=principal;
   if not found or coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)<>principal
     or public.member_is_dues_exempt(holder) then return null; end if;
   holder_evidence:=app_private.reinstatement_family_quota_evidence(holder);
   if holder.tier='socio_familiar' then
     -- Un titular familiar sin categoría_cuota usa su tier; con categorías
     -- explícitas, éstas también deben ser familiares e inequívocas.
     if holder.meta ? 'cuotaCategories' and holder.meta->'cuotaCategories' not in ('null'::jsonb,'[]'::jsonb)
       and holder_evidence is distinct from 'socio_familiar' then return null; end if;
   elsif app_private.reinstatement_category_correction(holder,principal)->>'toTier' is distinct from 'socio_familiar' then
     return null;
   end if;
 end if;
 select coalesce(nullif(t->>'name',''),case target when 'socio_familiar' then 'SOCIO FAMILIAR (Titular)' else 'GRUPO FAMILIAR (Familiar)' end)
   into target_label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
   where s.key='member_tiers' and t->>'id'=target and t->>'isActive'='true';
 if target_label is null then return null; end if;
 select coalesce(nullif(t->>'name',''),'SOCIO INDIVIDUAL') into source_label
   from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
   where s.key='member_tiers' and t->>'id'=m.tier;
 return jsonb_build_object('fromTier',m.tier,'toTier',target,
   'fromLabel',coalesce(source_label,'SOCIO INDIVIDUAL'),'toLabel',target_label,
   'reason','La categoría de cuota guardada y el vínculo familiar verifican esta categoría.');
end $$;

create or replace function app_private.reinstatement_block_reason(m public.members, principal text)
returns text language sql stable set search_path='' as $$
 select case
  when coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>principal then 'El socio pertenece a otro grupo.'
  when lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
    or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
    then 'Ficha histórica duplicada: requiere revisión.'
  when concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)' then 'Baja por fallecimiento.'
  when m.tier ilike '%no_socio%' then 'La ficha no corresponde al circuito social.'
  when m.member_number<>principal and (abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009)
    then 'El integrante tiene saldo propio: debe conciliarse en su ficha.'
  when m.member_number<>principal and (
    exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
    or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009))
    then 'El integrante tiene conceptos propios pendientes: debe conciliarse en su ficha.'
  when m.member_number<>principal and m.tier not like 'grupo_familiar_%'
    and app_private.reinstatement_category_correction(m,principal) is null
    then 'Revisar categoría del integrante antes de reincorporarlo.'
  when m.member_number=principal and m.tier='socio_individual'
    and not public.member_is_operational(m,public.club_today())
    and app_private.reinstatement_family_quota_evidence(m)='socio_familiar'
    and app_private.reinstatement_category_correction(m,principal) is null
    then 'Revisar categoría familiar del titular antes de reincorporarlo.'
  else null end
$$;

create or replace function app_private.apply_reinstatement_category_corrections(p_principal uuid,p_ids uuid[],p_request text)
returns jsonb language plpgsql set search_path='' as $$
declare holder public.members; member public.members; correction jsonb; corrections jsonb:='[]'; why text; book numeric;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para corregir categorías de reincorporación.' using errcode='42501'; end if;
 select * into strict holder from public.members where id=p_principal for update;
 if p_ids is null or not(p_principal=any(p_ids)) then
   raise exception 'La corrección debe incluir al titular validado.' using errcode='22023'; end if;
 for member in select * from public.members where id=any(p_ids) order by id for update loop
   why:=app_private.reinstatement_block_reason(member,holder.member_number);
   if why is not null then raise exception '%: %',member.full_name,why using errcode='22023'; end if;
   correction:=app_private.reinstatement_category_correction(member,holder.member_number);
   if correction is null then continue; end if;
   book:=public.member_dues_balance(member.id);
   update public.members set tier=correction->>'toTier' where id=member.id;
   if public.member_dues_balance(member.id) is distinct from book
     or (select outstanding_balance from public.members where id=member.id) is distinct from book then
     raise exception 'La corrección de categoría no puede modificar la deuda.' using errcode='22023'; end if;
   correction:=correction||jsonb_build_object('memberId',member.id,'memberNumber',member.member_number);
   corrections:=corrections||jsonb_build_array(correction);
   insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
     values(auth.uid(),'reinstatement_family_category_corrected','members',member.id,
       correction||jsonb_build_object('requestId',p_request,'principalMemberId',p_principal,
         'quotaCategories',member.meta->'cuotaCategories','familyPrincipalNumber',member.meta->>'familyPrincipalNumber',
         'balancePreserved',book));
 end loop;
 return corrections;
end $$;

-- Parche acotado sobre las RPC de PR180: mantiene intactos actualización por
-- mes, crédito, descuento, cobro, plan, snapshot y caché idempotente existente.
do $patch$
declare definition text; needle text;
begin
 definition:=pg_get_functiondef('public.preparar_reincorporacion_familiar(uuid)'::regprocedure);
 if position('''categoryCorrection''' in definition)=0 then
   needle:='''eligible'',why is null,''reason'',why));';
   if cardinality(string_to_array(definition,needle))<>2 then
     raise exception 'No se encuentra la selección familiar esperada para agregar la corrección de categoría.';
   end if;
   definition:=replace(definition,needle,
     '''eligible'',why is null,''reason'',why,''categoryCorrection'',app_private.reinstatement_category_correction(h,m.member_number)));');
   needle:='''name'',m.full_name,''status'',m.status,''tier'',m.tier,''balance'',m.outstanding_balance,';
   if cardinality(string_to_array(definition,needle))<>2 then
     raise exception 'No se encuentra el titular esperado para mostrar la corrección de categoría.';
   end if;
   definition:=replace(definition,needle,needle||E'\n   ''categoryCorrection'',app_private.reinstatement_category_correction(m,m.member_number),');
   execute definition;
 end if;
 definition:=pg_get_functiondef('public.confirmar_reincorporacion_familiar(jsonb)'::regprocedure);
 if position('app_private.apply_reinstatement_category_corrections(' in definition)=0 then
   needle:='document text; activation_only boolean; any_inactive boolean:=false;';
   if cardinality(string_to_array(definition,needle))<>2 then
     raise exception 'No se encuentra el cierre de reincorporación esperado para registrar las categorías.';
   end if;
   definition:=replace(definition,needle,needle||E'\n category_corrections jsonb:=''[]'';');
   needle:='perform public.reincorporar_socio(m.id,ids,request_key);';
   if cardinality(string_to_array(definition,needle))<>3 then
     raise exception 'Deben existir los dos caminos de activación antes de agregar la corrección de categorías.';
   end if;
   definition:=replace(definition,needle,
     E'category_corrections:=app_private.apply_reinstatement_category_corrections(m.id,ids,request_key);\n   '||needle);
   needle:='''operational'',true,''debtUpdate''';
   if cardinality(string_to_array(definition,needle))<>2 then
     raise exception 'No se encuentra el resultado esperado para auditar las categorías del grupo.';
   end if;
   definition:=replace(definition,needle,'''operational'',true,''categoryCorrections'',category_corrections,''debtUpdate''');
   execute definition;
 end if;
end $patch$;

revoke all on function app_private.reinstatement_family_quota_evidence(public.members),
 app_private.reinstatement_category_correction(public.members,text),
 app_private.reinstatement_block_reason(public.members,text),
 app_private.apply_reinstatement_category_corrections(uuid,uuid[],text) from public,anon,authenticated;
revoke all on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb) from public,anon;
grant execute on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb) to authenticated;
notify pgrst,'reload schema';

