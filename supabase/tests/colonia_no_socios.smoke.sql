-- Ejecutar sólo en Connect Lab rkvjhezmkluimwoazpzo después de
-- 20261211134500_colonia_no_socios_sin_grupo_padron.sql.
-- Datos, alumnos y cobro ficticios. No llama a Mercado Pago ni envía mensajes.
-- Conserva los triggers reales; el marcador precede a los claims y escrituras.
begin;
do $smoke$
declare
  actor uuid := 'da1a82d8-e7cb-4809-b39e-dc42361a717e';
  season uuid := gen_random_uuid();
  request uuid := gen_random_uuid();
  inactive_one uuid := gen_random_uuid();
  inactive_two uuid := gen_random_uuid();
  active_one uuid := gen_random_uuid();
  active_two uuid := gen_random_uuid();
  base integer := 99000000 + floor(random() * 800000)::integer;
  today_ar date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  guardian jsonb;
  pupils jsonb;
  form jsonb;
  enrolled jsonb;
  repeated jsonb;
  ids uuid[];
  journal uuid;
  expected_family text;
  before_dues bigint;
  before_messages bigint;
  before_jobs bigint;
  before_mp bigint;
begin
  if not exists(select 1 from app_private.connect_lab_environment
    where singleton and project_ref = 'rkvjhezmkluimwoazpzo'
      and mode = 'sql_ui_synthetic_external_calls_blocked'
      and sync_status = 'ready_for_sql_ui_tests') then
    raise exception 'Smoke permitido sólo en Connect Lab aislado y preparado.';
  end if;
  if not exists(select 1 from auth.users where id = actor
    and email = 'pr172-superadmin@example.invalid') then
    raise exception 'Falta el operador sintético esperado de Lab.';
  end if;
  if exists(select 1 from public.colonia_seasons where code = '2026-2027') then
    raise exception 'El smoke requiere libre el código de temporada 2026-2027 en Lab.';
  end if;
  if exists(select 1 from public.members
    where document_number in ((base+1)::text,(base+2)::text,(base+3)::text,(base+4)::text)
      or member_number in ((base+1)::text,(base+2)::text,(base+3)::text,(base+4)::text)) then
    raise exception 'Colisión de identificadores sintéticos; repetir el smoke.';
  end if;

  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub',actor,'role','authenticated')::text, true);
  if not public.colonia_has_cap('colonia.operate') then
    raise exception 'El operador sintético no tiene permiso de Colonia.';
  end if;
  select count(*) into before_dues from public.member_dues_entries;
  select count(*) into before_messages from public.messages;
  select count(*) into before_jobs from public.mp_receipt_jobs;
  select count(*) into before_mp from public.mp_intents;

  insert into public.members(id,member_number,full_name,document_number,status,meta) values
    (inactive_one,(base+1)::text,'FICTICIO Colonia inactivo uno',(base+1)::text,'inactive',
      jsonb_build_object('labFixture','colonia_no_socios','familyPrincipalNumber',(base+1)::text,'bajaFecha','2020-01-01')),
    (inactive_two,(base+2)::text,'FICTICIO Colonia inactivo dos',(base+2)::text,'inactive',
      jsonb_build_object('labFixture','colonia_no_socios','familyPrincipalNumber',(base+2)::text,'bajaFecha','2020-01-01')),
    (active_one,(base+3)::text,'FICTICIO Colonia socio uno',(base+3)::text,'active',
      jsonb_build_object('labFixture','colonia_no_socios','familyPrincipalNumber',(base+3)::text)),
    (active_two,(base+4)::text,'FICTICIO Colonia socio dos',(base+4)::text,'active',
      jsonb_build_object('labFixture','colonia_no_socios','familyPrincipalNumber',(base+4)::text));

  if (select count(*) from public.members m where m.id in (inactive_one,inactive_two)
      and public.colonia_member_tariff_kind(m) = 'no_socio') <> 2
    or public.colonia_household_key(inactive_one) is not distinct from public.colonia_household_key(inactive_two) then
    raise exception 'El fixture debe tener dos no socios en hogares históricos distintos.';
  end if;
  if (select count(*) from public.members m where m.id in (active_one,active_two)
      and public.colonia_member_tariff_kind(m) = 'socio') <> 2 then
    raise exception 'El control negativo requiere dos socios operativos.';
  end if;

  insert into public.colonia_seasons(id,code,name,enrollment_opens_on,enrollment_closes_on,
    activities_start_on,activities_end_on,promotion_periodicity) values
    (season,'2026-2027','FICTICIO smoke no socios',today_ar-1,today_ar+30,
      today_ar,today_ar+60,'monthly');
  insert into public.colonia_tariffs(season_id,member_kind,plan_key,concept,amount,effective_from) values
    (season,'any','inscripcion','colonia_inscripcion',50000,today_ar-1),
    (season,'no_socio','promo_2','colonia_promocion',340000,today_ar-1);
  guardian := jsonb_build_object('full_name','FICTICIO responsable Colonia','document_number',(base+5)::text);
  expected_family := 'tutor:' || (base+5)::text;

  -- Los socios activos de hogares distintos deben conservar el rechazo.
  begin
    perform public.colonia_enroll_family(season,'promo_2',guardian,jsonb_build_array(
      jsonb_build_object('full_name','FICTICIO socio uno','document_number',(base+3)::text,'birth_date','2018-02-01'),
      jsonb_build_object('full_name','FICTICIO socio dos','document_number',(base+4)::text,'birth_date','2018-02-01')),null);
    raise exception 'Se aceptaron socios activos de hogares distintos.';
  exception when others then
    if sqlerrm not like '%no están en el mismo grupo familiar%' then raise; end if;
  end;

  pupils := jsonb_build_array(
    jsonb_build_object('full_name','FICTICIO no socio uno','document_number',(base+1)::text,'birth_date','2018-02-01'),
    jsonb_build_object('full_name','FICTICIO no socio dos','document_number',(base+2)::text,'birth_date','2018-02-01'));
  -- Sólo se pagan las dos inscripciones. Los cargos del plan quedan pendientes;
  -- la cotización de inscripción no depende del día ni de la mora mensual.
  form := jsonb_build_object('season',season,'plan','promo_2','scope','inscripcion',
    'method','transferencia','status','confirmed','bank','macro','reference','FICTICIO LAB '||request,
    'guardian',guardian,'students',pupils,'tenders',jsonb_build_array(
      jsonb_build_object('amount',50000,'capital',390000),
      jsonb_build_object('amount',50000,'capital',50000)));
  enrolled := public.colonia_counter_enroll(request,form);
  repeated := public.colonia_counter_enroll(request,form);
  if jsonb_array_length(enrolled) <> 2 or repeated is distinct from enrolled then
    raise exception 'El alta no devolvió dos inscripciones idempotentes.';
  end if;
  select array_agg((item->>'id')::uuid) into ids from jsonb_array_elements(enrolled) item;
  if (select count(*) from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
      where e.id=any(ids) and e.family_key=expected_family and s.member_kind='no_socio'
        and s.member_id is null and s.member_number is null
        and app_private.colonia_payment_family(e.id)=expected_family) <> 2 then
    raise exception 'Los no socios no conservaron tutor:DNI y condición no_socio al cobrar.';
  end if;
  if (select count(*) from public.colonia_enrollments where season_id=season) <> 2
    or (select count(*) from public.colonia_payments where enrollment_id=any(ids)
      and status='confirmed' and amount=50000 and journal_entry_id is not null) <> 2 then
    raise exception 'El reintento duplicó altas o faltan imputaciones confirmadas.';
  end if;
  select journal_entry_id into journal from app_private.colonia_family_orders
    where id=request and state='posted' and amount=100000;
  if journal is null or (select count(*) from public.journal_entries
      where source_module='colonia' and source_id=request and status='posted') <> 1
    or (select count(distinct journal_entry_id) from public.colonia_payments where enrollment_id=any(ids)) <> 1
    or not exists(select 1 from public.journal_lines where journal_entry_id=journal
      group by journal_entry_id having sum(debit)=100000 and sum(credit)=100000) then
    raise exception 'El cobro no produjo un único asiento balanceado de 100000.';
  end if;
  if exists(select 1 from public.members where id in (inactive_one,inactive_two)
      and (status<>'inactive' or outstanding_balance<>0 or meta->>'familyPrincipalNumber'<>member_number))
    or (select count(*) from public.member_dues_entries) <> before_dues
    or (select count(*) from public.messages) <> before_messages
    or (select count(*) from public.mp_receipt_jobs) <> before_jobs
    or (select count(*) from public.mp_intents) <> before_mp then
    raise exception 'El flujo modificó padrón/deuda social o generó efectos externos.';
  end if;
end $smoke$;
rollback;
select 'passed; no socios tutor:DNI; socios distintos rechazados; asiento único balanceado e idempotente; fixtures rolled back' as colonia_no_socios_smoke;
