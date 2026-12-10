-- El borrador nace en la misma transacción que el titular. Una edición del
-- padrón o un cierre del navegador no borra los integrantes pendientes.
create table public.alta_familia_pendiente (
  titular_id uuid primary key references public.members(id) on delete cascade deferrable initially deferred,
  integrantes jsonb not null check (jsonb_typeof(integrantes)='array'),
  requiere_cobro boolean not null,
  completada_en timestamptz
);
alter table public.alta_familia_pendiente enable row level security;
revoke all on public.alta_familia_pendiente from public, anon, authenticated;
grant select, insert, update on public.alta_familia_pendiente to authenticated;
create policy alta_familia_personal on public.alta_familia_pendiente to authenticated
  using ((select public.has_capability('members.write')))
  with check ((select public.has_capability('members.write')));

create function app_private.preparar_integrantes_alta() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  solicitud jsonb := new.meta->'solicitudAltaFamiliar';
  persona jsonb;
  doc text;
  documentos text[] := array[regexp_replace(coalesce(new.document_number,''),'[^0-9]','','g')];
begin
  for persona in select value from jsonb_array_elements(solicitud->'integrantes') loop
    if nullif(btrim(persona->>'name'),'') is null or (persona->>'id')::uuid is null then
      raise exception 'Completá el nombre y la identificación de cada integrante.';
    end if;
    perform nullif(persona->>'birthDate','')::date;
    doc := nullif(regexp_replace(coalesce(persona->>'documentNumber',''),'[^0-9]','','g'),'');
    if doc is not null then
      if doc=any(documentos) or exists(select 1 from public.members m
          where regexp_replace(coalesce(m.document_number,''),'[^0-9]','','g')=doc) then
        raise exception 'El DNI de % está repetido o ya tiene ficha. Revisalo antes del alta.',persona->>'name';
      end if;
      documentos := array_append(documentos,doc);
    end if;
  end loop;
  insert into public.alta_familia_pendiente(titular_id,integrantes,requiere_cobro)
    values(new.id,solicitud->'integrantes',(solicitud->>'requiereCobro')::boolean);
  new.meta := new.meta - 'solicitudAltaFamiliar';
  return new;
end $$;
revoke all on function app_private.preparar_integrantes_alta() from public, anon, authenticated;
create trigger preparar_integrantes_alta before insert on public.members for each row
  when (new.meta ? 'solicitudAltaFamiliar') execute function app_private.preparar_integrantes_alta();

-- Caja y el alta consultan el mismo recibo cuando vuelve un intento interrumpido.
create function public.alta_familiar_cobrada(p_titular_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select public.has_capability('members.write') and exists (
    select 1 from public.member_payments p
    where p.member_id=p_titular_id and p.amount>0
      and (p.concept ilike '%cuota social%' or p.meta->>'chargeScope' in ('social','cuota_social','social_tenis'))
      and coalesce(p.meta->>'chargeScope','') not in ('abono_tenis','cuenta_colonia','cuenta_pileta')
      and coalesce(p.meta->>'status','') not in ('void','cancelled','refunded')
      and nullif(p.meta->>'voidedAt','') is null
  )
$$;
revoke all on function public.alta_familiar_cobrada(uuid) from public, anon, authenticated;
grant execute on function public.alta_familiar_cobrada(uuid) to authenticated;

-- Sin p_integrante completa o recupera el lote del alta. La ficha existente
-- manda una sola persona con UUID estable aunque se reintente la solicitud.
create function public.sumar_integrantes_familia(p_titular text, p_integrante jsonb default null)
returns setof public.members language plpgsql security invoker set search_path='' as $$
declare
  titular public.members%rowtype;
  alta public.alta_familia_pendiente%rowtype;
  ficha public.members%rowtype;
  personas jsonb;
  persona jsonb;
  clave uuid;
  numero text;
  solicitado text;
  dni text;
  nombre text;
  categoria text;
  ids uuid[] := '{}';
begin
  if auth.uid() is null or public.has_capability('members.write') is not true then
    raise exception 'Sin permiso para sumar integrantes.' using errcode='42501';
  end if;
  -- Serializa la asignación entre familias y la comprobación de DNI entre
  -- operadores. La unicidad de member_number cubre también clientes anteriores.
  perform pg_advisory_xact_lock(48607001);
  select * into titular from public.members where member_number=p_titular for update;
  if not found then raise exception 'No se encontró la ficha del titular.'; end if;
  if starts_with(titular.tier,'grupo_familiar') or coalesce(nullif(titular.meta->>'familyPrincipalNumber',''),p_titular)<>p_titular then
    raise exception 'Abrí la ficha del titular para sumar integrantes.';
  end if;
  if not public.member_is_operational(titular) then raise exception 'El titular no está operativo.'; end if;
  if p_integrante is null then
    select * into strict alta from public.alta_familia_pendiente where titular_id=titular.id for update;
    if alta.completada_en is not null then
      return query select m.* from jsonb_array_elements_text(alta.integrantes) with ordinality a(id,orden)
        join public.members m on m.id=a.id::uuid order by a.orden;
      return;
    end if;
    if alta.requiere_cobro and not public.alta_familiar_cobrada(titular.id) then raise exception 'Todavía no figura el cobro del alta. Revisá el recibo del titular.'; end if;
    personas := alta.integrantes;
  else
    personas := jsonb_build_array(p_integrante);
  end if;

  for persona in select value from jsonb_array_elements(personas) loop
    clave := (persona->>'id')::uuid;
    nombre := nullif(btrim(persona->>'name'),'');
    if clave is null or nombre is null or clave=any(ids) then raise exception 'Revisá los datos de los integrantes.'; end if;
    ids := array_append(ids,clave);
    select * into ficha from public.members where id=clave;
    if found then
      if ficha.meta->>'altaIntegranteId' is distinct from clave::text or
          ficha.meta->>'familyPrincipalNumber' is distinct from p_titular then
        raise exception 'La ficha ya existe. Revisá el grupo en Administración.';
      end if;
      return next ficha;
      continue;
    end if;
    dni := nullif(regexp_replace(coalesce(persona->>'documentNumber',''),'[^0-9]','','g'),'');
    if dni is not null and exists(select 1 from public.members m
        where regexp_replace(coalesce(m.document_number,''),'[^0-9]','','g')=dni) then
      raise exception 'El DNI de % ya tiene ficha. Revisá el vínculo existente.',nombre;
    end if;
    solicitado := nullif(btrim(persona->>'memberId'),'');
    if solicitado is not null and solicitado !~ '^[0-9]+$' then raise exception 'Credencial inválida.'; end if;
    categoria := case
      when titular.tier ilike '%amet%' then 'grupo_familiar_amet'
      when titular.tier ilike '%vitalicio%' then 'grupo_familiar_vitalicio'
      when titular.tier ilike '%fundador%' then 'grupo_familiar_fundador'
      when p_integrante is not null and titular.tier <> 'socio_familiar'
        and starts_with(persona->>'tier','grupo_familiar_') then persona->>'tier'
      else 'grupo_familiar_familiar' end;
    numero := coalesce(solicitado,public.next_club_member_number());
    loop
      if solicitado is null and numero::bigint>999999 then raise exception 'Se agotó la numeración de credenciales.'; end if;
      insert into public.members(id,member_number,full_name,document_type,document_number,birth_date,
        tier,status,joined_at,phone,email,address,city,province,postal_code,payment_method,photo_url,disciplines,meta)
      values(clave,numero,nombre,'DNI',dni,nullif(persona->>'birthDate','')::date,
        categoria,'active',case when p_integrante is null then titular.joined_at else public.club_today() end,
        nullif(persona->>'phone',''),nullif(persona->>'email',''),titular.address,titular.city,titular.province,
        titular.postal_code,titular.payment_method,nullif(persona->>'photo',''),
        array(select jsonb_array_elements_text(coalesce(persona->'disciplines','[]'))),
        jsonb_strip_nulls(jsonb_build_object('familyPrincipalNumber',p_titular,
          'familyGroupName',coalesce(nullif(titular.meta->>'familyGroupName',''),'Grupo '||p_titular),
          'altaIntegranteId',clave,'relationship',coalesce(nullif(persona->>'relationship',''),'Grupo familiar'),
          'regularidadCertificates',persona->'regularidadCertificates')))
      on conflict(member_number) do nothing returning * into ficha;
      exit when found;
      if solicitado is not null then raise exception 'Ya existe un socio con esa credencial.'; end if;
      numero := (numero::bigint+1)::text;
    end loop;
    insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
      values(auth.uid(),'family_member_added','members',clave,jsonb_build_object('member_number',numero,'principal_number',p_titular));
    return next ficha;
  end loop;
  if p_integrante is null then
    update public.alta_familia_pendiente set completada_en=now(), integrantes=to_jsonb(ids) where titular_id=titular.id;
  end if;
end $$;
revoke all on function public.sumar_integrantes_familia(text,jsonb) from public,anon,authenticated;
grant execute on function public.sumar_integrantes_familia(text,jsonb) to authenticated;

-- Algunas instalaciones tienen además este auxiliar de auditoría. La categoría
-- del titular familiar no debe entrar en la regla de integrantes sin titular.
do $$
begin
  if to_regclass('public.member_family_integrity_v1') is not null then
    execute $view$
      create or replace view public.member_family_integrity_v1 with (security_invoker=true) as
      select m.id as member_id,m.member_number,m.full_name,m.status,m.tier,
        vinculo.principal as principal_number,nullif(trim(m.meta->>'familyGroupName'),'') as group_name,
        p.id as principal_member_id,p.full_name as principal_name,p.status as principal_status,
        (vinculo.principal is not null and p.id is null) as principal_missing,
        (starts_with(m.tier,'grupo_familiar') and vinculo.principal is null) as family_tier_without_principal,
        (vinculo.principal is not null and m.member_number<>vinculo.principal
          and m.tier in ('socio_familiar','socio_familiar_amet')) as titular_tier_but_familiar_reference,
        coalesce(vinculo.principal=m.member_number and starts_with(m.tier,'grupo_familiar_'),false) as familial_tier_but_self_principal
      from public.members m cross join lateral (select nullif(trim(m.meta->>'familyPrincipalNumber'),'') as principal) vinculo
      left join public.members p on p.member_number=vinculo.principal
    $view$;
  end if;
end $$;
