-- La categoría histórica se lee completa. Un abono o un deporte de socio
-- no convierte la ficha en no socio. No se escribe el padrón.

create or replace function public.inactive_category_reading(p_categories jsonb, p_tier text)
returns table (contradicts boolean, non_member boolean)
language plpgsql
immutable
as $$
declare
  label text;
  folded text;
  kind text;
  social text[] := '{}';
  has_non boolean := false;
  current text := lower(coalesce(p_tier, ''));
begin
  if jsonb_typeof(p_categories) = 'array' then
    for label in select jsonb_array_elements_text(p_categories)
    loop
      folded := btrim(upper(translate(coalesce(label, ''), 'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunAEIOUUN')));
      kind := null;
      if folded = '' then
        continue;
      elsif folded ~ 'NO SOCIO|NO SOCIOS|PORTERIA|LIGA NO SOCIO' then
        has_non := true;
      elsif folded like 'GRUPO FAMILIAR%' and folded not like '%VITALICIO%' then
        kind := 'family';
      elsif folded like 'SOCIO FAMILIAR%' then
        kind := 'familiar';
      elsif folded like 'SOCIO INDIVIDUAL%' then
        kind := 'individual';
      elsif folded like '%VITALICIO%' or folded = 'FUNDADOR' then
        kind := 'exempt';
      end if;
      if kind is not null and not kind = any (social) then
        social := array_append(social, kind);
      end if;
    end loop;
  end if;

  non_member := has_non and cardinality(social) = 0;
  if cardinality(social) = 0 and not has_non
     and coalesce(jsonb_array_length(p_categories), 0) = 0 then
    contradicts := true;
  elsif cardinality(social) > 1 then
    contradicts := true;
  elsif cardinality(social) = 1 then
    contradicts := not (
      (social[1] = 'family' and current like 'grupo_familiar%')
      or (social[1] = 'familiar' and current = 'socio_familiar')
      or (social[1] = 'individual' and current = 'socio_individual')
      or (social[1] = 'exempt' and current in ('socio_vitalicio', 'socio_fundador'))
    );
  elsif has_non then
    contradicts := current not like '%no_socio%';
  else
    contradicts := false;
  end if;
  return next;
end;
$$;

revoke all on function public.inactive_category_reading(jsonb, text) from public, anon;
grant execute on function public.inactive_category_reading(jsonb, text) to authenticated, service_role;

drop function if exists public.list_inactive_member_audit(text);

create function public.list_inactive_member_audit(p_number text default null)
returns table (
  member_id uuid,
  member_number text,
  full_name text,
  tier text,
  historical_category text,
  joined_at date,
  baja_fecha date,
  baja_motivo text,
  status text,
  operational boolean,
  principal_number text,
  balance numeric,
  last_payment date,
  has_document boolean,
  reactivatable boolean,
  flags text[]
)
language plpgsql
stable
security definer
set search_path to public
as $$
declare
  wanted text := nullif(ltrim(regexp_replace(coalesce(p_number, ''), '\D', '', 'g'), '0'), '');
begin
  if auth.uid() is null or not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para auditar socios inactivos.' using errcode = '42501';
  end if;

  return query
  with lila as (
    select nullif(ltrim(regexp_replace(e.key, '\D', '', 'g'), '0'), '') as num,
           coalesce((e.value->>'totalOwed')::numeric, 0) as owed
    from public.club_snapshots s,
         lateral jsonb_each(s.payload->'ACCESSIN_DETAILED_CC_BY_NUMBER') e
    where s.name = 'accessinDetailedCurrentAccounts'
  ), people as (
    select
      m.id,
      m.member_number::text as member_number,
      m.full_name::text as full_name,
      m.tier::text as tier,
      coalesce((
        select string_agg(c.value, ' · ' order by c.ord)
        from jsonb_array_elements_text(coalesce(m.meta->'cuotaCategories', '[]'::jsonb))
          with ordinality as c(value, ord)
      ), '') as historical_category,
      reading.contradicts,
      reading.non_member as is_non_member,
      m.joined_at,
      public.member_calendar_date(m.meta->>'bajaFecha') as baja_fecha,
      nullif(m.meta->>'bajaMotivo', '') as baja_motivo,
      m.status::text as status,
      public.member_is_operational(m) as operational,
      nullif(ltrim(regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g'), '0'), '') as own_key,
      nullif(ltrim(regexp_replace(coalesce(m.meta->>'familyPrincipalNumber', ''), '\D', '', 'g'), '0'), '') as principal_key,
      m.outstanding_balance as balance,
      nullif(ltrim(regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g'), '0'), '') as dni,
      (
        coalesce(m.meta->>'convenio', '') <> ''
        or coalesce(m.meta->>'duesFreeThrough', '') <> ''
        or exists (
          select 1 from public.member_dues_frozen_agreements a
          where a.member_id = m.id and a.status = 'active'
        )
      ) as has_exception,
      public.member_is_reactivatable(m) as reactivatable
    from public.members m
    cross join lateral public.inactive_category_reading(
      coalesce(m.meta->'cuotaCategories', '[]'::jsonb),
      m.tier::text
    ) reading
  ), dups as (
    select dni from people
    where length(coalesce(dni, '')) >= 7
    group by dni
    having count(*) > 1
  ), scoped as (
    select p.*
    from people p
    where (
      p.status = 'inactive'
      or (p.status = 'active' and not p.operational)
    )
    and (wanted is null or p.own_key = wanted)
  )
  select
    s.id,
    s.member_number,
    s.full_name,
    s.tier,
    nullif(s.historical_category, ''),
    s.joined_at,
    s.baja_fecha,
    s.baja_motivo,
    s.status,
    s.operational,
    s.principal_key,
    s.balance,
    (
      select max(pay.paid_at)::date
      from public.member_payments pay
      where pay.member_id = s.id
        and coalesce(pay.meta->>'status', 'paid') not in ('void', 'cancelled')
    ),
    length(coalesce(s.dni, '')) >= 7,
    s.reactivatable,
    array(
      select flag from unnest(array[
        case when s.baja_fecha is null then 'no_baja' end,
        case when s.contradicts then 'category' end,
        case when s.principal_key is not null and s.principal_key is distinct from s.own_key
          and exists (
            select 1 from people t
            where t.own_key = s.principal_key and t.operational
          ) then 'active_titular' end,
        case when (s.principal_key is null or s.principal_key = s.own_key)
          and exists (
            select 1 from people d
            where d.principal_key = s.own_key
              and d.own_key is distinct from s.own_key
              and d.operational
          ) then 'active_dependents' end,
        case when s.principal_key is not null and s.principal_key is distinct from s.own_key
          and not exists (select 1 from people t where t.own_key = s.principal_key)
          then 'missing_titular' end,
        case when s.dni is not null and s.dni in (select dups.dni from dups) then 'duplicate' end,
        case when s.is_non_member then 'non_member' end,
        case when s.balance > 0.01 then 'debt' else 'no_debt' end,
        case when (s.status = 'inactive' and s.operational)
          or (s.status = 'active' and not s.operational)
          then 'operational_conflict' end,
        case when s.has_exception then 'exception' end,
        case when l.num is not null and abs(s.balance - l.owed) > 1 then 'lila' end,
        case when s.baja_fecha is not null
          and s.baja_fecha <= (now() at time zone 'America/Argentina/Buenos_Aires')::date
          and not s.contradicts
          and not (s.principal_key is not null and s.principal_key is distinct from s.own_key and not exists (
            select 1 from people t where t.own_key = s.principal_key
          ))
          and (s.dni is null or s.dni not in (select dups.dni from dups))
          and not ((s.status = 'inactive' and s.operational) or (s.status = 'active' and not s.operational))
          then 'coherent' end
      ]) as flag
      where flag is not null
    )
  from scoped s
  left join lila l on l.num = s.own_key
  order by s.member_number;
end;
$$;

revoke all on function public.list_inactive_member_audit(text) from public, anon;
grant execute on function public.list_inactive_member_audit(text) to authenticated, service_role;
