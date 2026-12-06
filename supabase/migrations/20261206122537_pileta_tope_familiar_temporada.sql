-- Un pase identifica al beneficiario y la temporada. Pagar el derecho no registra asistencia.
create or replace function app_private.pool_season_beneficiaries(p_payer uuid, p_numbers text[])
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare
  holder public.members;
  person public.members;
  day date := public.club_today();
  season_year int := extract(year from day)::int - case when extract(month from day)<=3 then 1 else 0 end;
  -- Los anticipos posteriores al cierre de marzo corresponden a la temporada siguiente.
  first_day date := make_date(season_year,4,1);
  last_day date := make_date(season_year+1,3,31);
  settings jsonb;
  fee numeric;
  cap int;
  free_age int;
  number_of_passes int := cardinality(p_numbers);
  pass_numbers text[];
  paid_count int;
  people jsonb := '[]';
  household text;
begin
  select * into strict holder from public.members where id=p_payer;
  household := public.colonia_household_key(holder.id);
  if household is null or household<>ltrim(holder.member_number,'0') or not public.member_is_operational(holder) then
    raise exception 'Seleccioná la cuenta del titular operativo del grupo.' using errcode='JC001';
  end if;
  if number_of_passes is null or number_of_passes=0 or number_of_passes<>(select count(distinct n) from unnest(p_numbers) n) then
    raise exception 'Elegí los beneficiarios del derecho a pileta una sola vez.' using errcode='JC001';
  end if;
  select value into settings from public.app_settings where key='pool';
  -- El antiguo precio diario de 5.000 se migró al canon de temporada (mergePoolSettings).
  fee := coalesce((settings->>'memberSeasonFee')::numeric,nullif((settings->>'memberDayFee')::numeric,5000),90000);
  cap := greatest(0,least(4,coalesce((settings->>'maxPayingPerHousehold')::int,4)));
  free_age := greatest(4,coalesce((settings->>'freeUnderAgeYears')::int,4));
  if fee<=0 or fee<>round(fee,2) or public.member_household_has_commission(holder)
     or exists(select 1 from public.members m where lower(m.meta->>'commissionHousehold') in ('true','t','1')
       and public.colonia_household_key(m.id)=household) then
    raise exception 'El hogar no tiene un canon de pileta cobrable.' using errcode='JC001';
  end if;
  select array_agg(distinct m.member_number),
    count(distinct m.member_number) filter (where a.payment_amount>0 or a.meta->>'paymentPreviouslyConfirmed'='true')
    into pass_numbers,paid_count from public.pool_accesses a
    join public.members m on m.member_number=a.member_number or (a.member_number is null and m.id=a.member_id)
    where public.colonia_household_key(m.id)=household
      and a.kind='member' and a.status='active' and a.access_date between first_day and last_day
      and (a.meta->>'paymentScope'='season' or a.payment_concept ilike '%temporada%' or a.payment_amount>=fee);
  if p_numbers && coalesce(pass_numbers,array[]::text[]) then
    raise exception 'Uno de los beneficiarios ya tiene pase de temporada. Revisá el grupo antes de cobrar.' using errcode='JC001';
  end if;
  if paid_count>=cap then
    raise exception 'El grupo ya está cubierto. Los demás integrantes tienen el derecho a pileta sin cargo.' using errcode='JC001';
  end if;
  if number_of_passes+paid_count>cap then
    raise exception 'La selección supera los lugares pagos disponibles del grupo.' using errcode='JC001';
  end if;
  for person in select * from public.members where member_number=any(p_numbers) order by member_number loop
    if public.colonia_household_key(person.id) is distinct from household or not public.member_is_operational(person)
      or lower(coalesce(person.meta->>'poolCanonExempt','')) in ('true','t','1')
      or lower(coalesce(person.meta->>'commissionHousehold','')) in ('true','t','1') then
      raise exception 'Un beneficiario ya tiene pase, está exento o no está habilitado en este hogar.' using errcode='JC001';
    end if;
    if extract(year from age(day,person.birth_date))<free_age then
      raise exception 'Menor de % años, exento del derecho a pileta.', free_age using errcode='JC001';
    end if;
    people := people || jsonb_build_object('id',person.id,'number',person.member_number,'name',person.full_name,'amount',fee);
  end loop;
  if jsonb_array_length(people)<>number_of_passes then raise exception 'Revisá los beneficiarios elegidos.' using errcode='JC001'; end if;
  if exists(select 1 from public.mp_intents i where i.member_id=p_payer and i.status='approved' and i.applied_at is null
    and i.meta->>'reconciliationState'='pending' and i.meta#>>'{poolQuote,endsOn}'=last_day::text
    and exists(select 1 from jsonb_array_elements(i.meta#>'{poolQuote,people}') b where b->>'number'=any(p_numbers))) then
    raise exception 'Hay un pago de pileta aprobado en conciliación para esta selección.' using errcode='JC001';
  end if;
  return jsonb_build_object('payer',holder.id,'startsOn',make_date(season_year,12,1),'endsOn',last_day,
    'people',people,'amount',fee*number_of_passes);
end $$;
