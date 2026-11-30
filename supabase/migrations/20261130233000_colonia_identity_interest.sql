-- Identidad, baja y 15 % de Colonia.
-- No reescribe cargos, pagos, recibos, asientos ni saldos.
-- No se aplica sola: hay que verificarla antes de tocarla en una base compartida.
-- Una ficha repetida no se elige con LIMIT 1. La baja usa member_is_operational.
-- Una autorización revocada gana al grupo familiar. fam: y tutor: no mezclan familias ajenas.

create or replace function public.colonia_unique_member(
  p_document text,
  p_number text
)
returns public.members
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_doc text := public.colonia_digits(p_document);
  v_number text := public.colonia_digits(p_number);
  v_count integer;
  v_member public.members;
begin
  if v_number is not null then
    select count(*)::integer into v_count
    from public.members as member
    where ltrim(coalesce(public.colonia_digits(member.member_number), ''), '0')
      = ltrim(v_number, '0');
    if v_count > 1 then
      raise exception 'Hay más de una ficha con ese número. Administración tiene que resolver la identidad.';
    end if;
    if v_count = 0 then
      raise exception 'Ese número no está en el padrón.';
    end if;
    select * into v_member
    from public.members as member
    where ltrim(coalesce(public.colonia_digits(member.member_number), ''), '0')
      = ltrim(v_number, '0');
    return v_member;
  end if;

  if v_doc is null then
    return null;
  end if;
  select count(*)::integer into v_count
  from public.members as member
  where public.colonia_digits(member.document_number) = v_doc;
  if v_count > 1 then
    raise exception 'Hay más de una ficha con ese documento. Administración tiene que resolver la identidad.';
  end if;
  if v_count = 0 then
    return null;
  end if;
  select * into v_member
  from public.members as member
  where public.colonia_digits(member.document_number) = v_doc;
  return v_member;
end;
$fn$;

create or replace function public.colonia_member_tariff_kind(p_member public.members)
returns text
language sql
stable
as $fn$
  select case
    when p_member.id is not null and public.member_is_operational(p_member) then 'socio'
    else 'no_socio'
  end
$fn$;

create or replace function public.colonia_canonical_family_key(
  p_member_id uuid,
  p_guardian_document text,
  p_existing text,
  p_guardian_id uuid
)
returns text
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_existing text := nullif(btrim(p_existing), '');
  v_household text;
  v_doc text;
begin
  if v_existing ~ '^(fam|tutor):' and v_existing !~ '^tutor:[0-9a-f]{8}-' then
    return v_existing;
  end if;
  if p_member_id is not null then
    v_household := public.colonia_household_key(p_member_id);
    if v_household is not null then
      return 'fam:' || v_household;
    end if;
  end if;
  v_doc := public.colonia_digits(p_guardian_document);
  if v_doc is not null then
    return 'tutor:' || v_doc;
  end if;
  if v_existing like 'guardian:%' then
    return v_existing;
  end if;
  if p_guardian_id is not null then
    return 'guardian:' || p_guardian_id::text;
  end if;
  raise exception 'Falta el documento del responsable para identificar a la familia.';
end;
$fn$;

create or replace function public.colonia_align_legacy_family_key(
  p_key text,
  p_member_id uuid,
  p_guardian_document text
)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_household text;
  v_doc text;
begin
  if p_key is null or p_key !~ '^(fam|tutor):' or p_key ~ '^tutor:[0-9a-f]{8}-' then
    return;
  end if;
  if p_key like 'fam:%' then
    v_household := substr(p_key, 5);
    update public.colonia_enrollments as enroll
    set family_key = p_key
    where (
        enroll.family_key is null
        or enroll.family_key like 'guardian:%'
        or enroll.family_key ~ '^tutor:[0-9a-f]{8}-'
      )
      and (
        exists (
          select 1
          from public.colonia_students as student
          where student.id = enroll.student_id
            and public.colonia_household_key(student.member_id) = v_household
        )
        or exists (
          select 1
          from public.members as member
          where member.id = enroll.submitted_by_member_id
            and public.colonia_household_key(member.id) = v_household
        )
        or (
          p_member_id is not null
          and enroll.submitted_by_member_id = p_member_id
          and public.colonia_household_key(p_member_id) = v_household
        )
      );
    return;
  end if;

  v_doc := public.colonia_digits(coalesce(p_guardian_document, substr(p_key, 7)));
  if v_doc is null or ('tutor:' || v_doc) is distinct from p_key then
    return;
  end if;
  update public.colonia_enrollments as enroll
  set family_key = p_key
  where (
      enroll.family_key is null
      or enroll.family_key like 'guardian:%'
      or enroll.family_key ~ '^tutor:[0-9a-f]{8}-'
    )
    and exists (
      select 1
      from public.colonia_guardians as guardian
      where guardian.id = enroll.guardian_id
        and public.colonia_digits(guardian.document_number) = v_doc
    );
end;
$fn$;

create or replace function public.colonia_post_charge(
  p_enrollment_id uuid,
  p_concept text,
  p_plan_key text,
  p_amount numeric,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $charge$
declare
  v_enroll public.colonia_enrollments;
  v_charge public.colonia_charges;
  v_kind text;
  v_plan text;
  v_family text;
  v_concept text := lower(btrim(coalesce(p_concept, '')));
  v_amount numeric := round(coalesce(p_amount, 0)::numeric, 2);
  v_expected numeric;
  v_fourth integer;
  v_doc text;
  v_anchor uuid;
begin
  if auth.uid() is null then raise exception 'Tenés que estar logueado.'; end if;
  if not public.colonia_has_cap('colonia.operate') and not public.colonia_has_cap('colonia.collect') then
    raise exception 'Sin permiso para cargar Colonia.';
  end if;
  if v_concept = 'colonia_interes' then
    raise exception 'El interés de la cuota lo calcula el cobro, no el importe enviado.';
  end if;

  select * into v_enroll from public.colonia_enrollments where id = p_enrollment_id for update;
  if not found then raise exception 'Inscripción no encontrada.'; end if;
  select member_kind, member_id into v_kind, v_anchor
  from public.colonia_students where id = v_enroll.student_id;
  select document_number into v_doc
  from public.colonia_guardians where id = v_enroll.guardian_id;
  v_plan := lower(coalesce(v_enroll.plan_key, ''));
  if v_plan in ('promo_2', 'promo_3') and exists (
    select 1 from public.colonia_seasons
    where id = v_enroll.season_id and coalesce(promotion_periodicity, '') = ''
  ) then
    raise exception 'La promoción queda cerrada hasta que Administración confirme si es mensual o de temporada.';
  end if;
  v_family := public.colonia_canonical_family_key(v_anchor, v_doc, v_enroll.family_key, v_enroll.guardian_id);
  perform public.colonia_align_legacy_family_key(v_family, v_anchor, v_doc);
  perform public.colonia_lock_family(v_enroll.season_id, v_family);
  update public.colonia_enrollments
  set family_key = v_family
  where id = v_enroll.id
    and family_key is distinct from v_family;

  if v_plan = 'hermano_4' then
    select count(*)::integer into v_fourth
    from public.colonia_enrollments as other
    where other.season_id = v_enroll.season_id
      and other.family_key = v_family
      and other.plan_key = 'hermano_4'
      and other.status <> 'cancelada'
      and other.id <> v_enroll.id;
    if v_fourth > 0 then
      raise exception 'El beneficio del cuarto hermano ya está asignado a otro integrante.';
    end if;
  end if;

  if v_plan in ('promo_2', 'promo_3', 'hermano_4') then
    perform public.colonia_assert_sibling_plan(
      v_enroll.season_id, v_enroll.guardian_id, v_enroll.submitted_by_member_id, v_plan, v_kind, false
    );
  end if;

  if not public.colonia_concept_matches_plan(v_concept, v_plan) then
    raise exception 'El concepto no corresponde al plan de la inscripción.';
  end if;
  if v_plan = 'hermano_4' and v_concept <> 'colonia_inscripcion' then
    raise exception 'Cuarto hermano: solo paga la inscripción.';
  end if;

  if v_concept = 'colonia_inscripcion' then
    v_expected := public.colonia_tariff_amount(v_enroll.season_id, 'any', 'inscripcion');
  else
    v_expected := public.colonia_tariff_amount(v_enroll.season_id, v_kind, v_plan);
  end if;
  if v_expected is null then
    raise exception 'No hay tarifa publicada para ese plan.';
  end if;
  if abs(v_amount - v_expected) > 0.009 then
    raise exception 'El importe no está en el tarifario de Colonia.';
  end if;

  if v_concept <> 'colonia_inscripcion'
     and (
       v_plan = 'cuota'
       or (v_kind = 'socio' and v_plan in ('temporada', 'promo_2', 'promo_3'))
     )
     and exists (
      select 1
      from public.colonia_charges as charge
      join public.colonia_enrollments as other on other.id = charge.enrollment_id
      where other.season_id = v_enroll.season_id
        and other.id <> v_enroll.id
        and charge.status = 'posted'
        and charge.concept <> 'colonia_inscripcion'
        and charge.plan_key = v_plan
        and other.family_key = v_family
    ) then
      raise exception 'Ese plan se cobra una vez por grupo.';
  elsif v_concept <> 'colonia_cuota' and exists (
    select 1
    from public.colonia_charges as charge
    where charge.enrollment_id = v_enroll.id
      and charge.status = 'posted'
      and charge.concept = v_concept
  ) then
    raise exception 'Ese cargo ya está registrado.';
  end if;

  insert into public.colonia_charges (
    season_id, enrollment_id, student_id, sibling_group_id,
    concept, plan_key, amount, note, created_by
  ) values (
    v_enroll.season_id, v_enroll.id, v_enroll.student_id, v_enroll.sibling_group_id,
    v_concept, case when v_concept = 'colonia_inscripcion' then 'inscripcion' else v_plan end,
    v_expected, p_note, auth.uid()
  ) returning * into v_charge;

  insert into public.colonia_audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'colonia_charge_posted', 'colonia_charges', v_charge.id,
    jsonb_build_object('amount', v_expected, 'concept', v_concept, 'affects_member_balance', false, 'affects_social_dues', false)
  );

  return jsonb_build_object('ok', true, 'charge', to_jsonb(v_charge));
end;
$charge$;

create or replace function public.colonia_payment_matches_tariff()
returns trigger
language plpgsql
security definer
set search_path = public
as $pay$
declare
  v_enroll public.colonia_enrollments;
  v_interest numeric;
  v_capital numeric;
  v_charged numeric;
  v_committed numeric;
  v_kind text;
  v_tariff numeric;
  v_rate numeric;
begin
  if tg_op = 'UPDATE'
     and old.status is not distinct from new.status
     and old.amount is not distinct from new.amount
     and old.meta->>'interestAmount' is not distinct from new.meta->>'interestAmount'
     and old.meta->>'interestRate' is not distinct from new.meta->>'interestRate' then
    return new;
  end if;
  if new.status in ('rejected', 'cancelled') then
    return new;
  end if;

  select * into v_enroll
  from public.colonia_enrollments
  where id = new.enrollment_id
  for update;
  if not found then
    raise exception 'Inscripción no encontrada.';
  end if;

  v_interest := round(coalesce((new.meta->>'interestAmount')::numeric, 0), 2);
  if v_interest < 0 or (v_interest > 0 and v_interest >= new.amount) then
    raise exception 'El interés de la cuota no es válido.';
  end if;
  if v_interest > 0 and v_enroll.plan_key <> 'cuota' then
    raise exception 'El interés solo aplica a la cuota de Colonia.';
  end if;
  if v_interest > 0 then
    select member_kind into v_kind
    from public.colonia_students
    where id = v_enroll.student_id;
    v_tariff := public.colonia_tariff_amount(v_enroll.season_id, v_kind, 'cuota');
    v_rate := null;
    if new.meta ? 'interestRate' and nullif(new.meta->>'interestRate', '') is not null then
      v_rate := round((new.meta->>'interestRate')::numeric, 4);
    end if;
    if v_tariff is null
       or abs(v_interest - round(v_tariff * 0.15, 2)) > 0.009
       or (v_rate is not null and abs(v_rate - 0.15) > 0.0001) then
      raise exception 'El interés no coincide con el 15 %% de la cuota.';
    end if;
  end if;

  v_capital := round(new.amount - v_interest, 2);
  select coalesce(sum(amount), 0) into v_charged
  from public.colonia_charges
  where enrollment_id = new.enrollment_id
    and status = 'posted'
    and concept is distinct from 'colonia_interes';
  if v_charged <= 0.009 then
    raise exception 'No hay cargos de Colonia para imputar este pago.';
  end if;

  select coalesce(sum(amount - round(coalesce((meta->>'interestAmount')::numeric, 0), 2)), 0)
    into v_committed
  from public.colonia_payments
  where enrollment_id = new.enrollment_id
    and status in ('pending', 'confirmed')
    and id is distinct from new.id;
  if v_capital - (v_charged - v_committed) > 0.009 then
    raise exception 'El importe supera los cargos de Colonia.';
  end if;
  if new.meta is null or new.meta = '{}'::jsonb then
    new.meta := jsonb_build_object('affects_social_dues', false, 'affects_member_balance', false);
  else
    new.meta := new.meta || jsonb_build_object('affects_social_dues', false, 'affects_member_balance', false);
  end if;
  return new;
end;
$pay$;

create or replace function public.colonia_submit_portal_enrollment(
  p_season_id uuid,
  p_student jsonb,
  p_guardian jsonb,
  p_plan_key text,
  p_member_id uuid,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $portal$
declare
  v_season public.colonia_seasons;
  v_student public.colonia_students;
  v_guardian public.colonia_guardians;
  v_enroll public.colonia_enrollments;
  v_member public.members;
  v_member_id uuid;
  v_doc text;
  v_kind text;
  v_plan text := lower(nullif(btrim(coalesce(p_plan_key, '')), ''));
  v_family text;
  v_authorized boolean := false;
  v_student_count integer;
begin
  if auth.uid() is null then raise exception 'Tenés que estar logueado.'; end if;
  if p_member_id is null then raise exception 'Falta el socio responsable.'; end if;
  if not exists (
    select 1 from public.members as member
    where member.id = p_member_id
      and (member.profile_id = auth.uid() or (member.meta->>'profileId') = auth.uid()::text)
  ) and not public.colonia_has_cap('colonia.operate') then
    raise exception 'Solo el titular autenticado puede enviar la solicitud.';
  end if;

  select * into v_season from public.colonia_seasons where id = p_season_id;
  if not found then raise exception 'Temporada no encontrada.'; end if;
  if current_date < v_season.enrollment_opens_on or current_date > v_season.enrollment_closes_on then
    raise exception 'Fuera del período de inscripción publicado.';
  end if;
  if v_plan is null or v_plan not in ('cuota', 'temporada', 'promo_2', 'promo_3', 'hermano_4') then
    raise exception 'Plan no habilitado en portal.';
  end if;
  if v_plan in ('promo_2', 'promo_3', 'hermano_4')
     and coalesce(v_season.promotion_periodicity, '') = '' then
    raise exception 'Plan no habilitado en portal (promociones ambiguas bloqueadas).';
  end if;

  if p_idempotency_key is not null then
    select * into v_enroll
    from public.colonia_enrollments
    where portal_meta->>'idempotency_key' = p_idempotency_key
    for update;
    if found then
      if v_enroll.submitted_by_member_id is distinct from p_member_id then
        raise exception 'La clave de idempotencia pertenece a otro responsable.';
      end if;
      return jsonb_build_object('ok', true, 'duplicate', true, 'enrollment', to_jsonb(v_enroll));
    end if;
  end if;

  v_doc := public.colonia_digits(p_student->>'document_number');
  if v_doc is null then
    raise exception 'Falta el documento del alumno.';
  end if;
  v_member := public.colonia_unique_member(p_student->>'document_number', null);
  if v_member.id is not null then
    if not public.colonia_same_household(p_member_id, v_member.id) then
      raise exception 'No podés vincular un alumno ajeno.';
    end if;
    v_kind := public.colonia_member_tariff_kind(v_member);
    v_member_id := case when v_kind = 'socio' then v_member.id else null end;
  else
    v_member_id := null;
    v_kind := 'no_socio';
  end if;

  select count(*)::integer into v_student_count
  from public.colonia_students as student
  where public.colonia_digits(student.document_number) = v_doc;
  if v_student_count > 1 then
    raise exception 'Hay más de un alumno con ese documento. Administración tiene que resolver la identidad.';
  end if;
  select * into v_student
  from public.colonia_students as student
  where public.colonia_digits(student.document_number) = v_doc
  for update;
  if found then
    if exists (
      select 1
      from public.colonia_guardian_authorizations as authz
      where authz.member_id = p_member_id
        and authz.student_id = v_student.id
        and authz.revoked_at is not null
    ) then
      raise exception 'La autorización sobre este alumno fue revocada.';
    end if;
    v_authorized := public.colonia_same_household(p_member_id, v_student.member_id)
      or exists (
        select 1
        from public.colonia_guardian_authorizations as authz
        where authz.member_id = p_member_id
          and authz.student_id = v_student.id
          and authz.revoked_at is null
          and authz.can_enroll
      );
    if not v_authorized then
      raise exception 'No podés vincular un alumno ajeno.';
    end if;
  else
    insert into public.colonia_students (
      full_name, document_number, birth_date, member_kind, member_id, member_number, shirt_size, identity_key
    ) values (
      btrim(p_student->>'full_name'),
      v_doc,
      (p_student->>'birth_date')::date,
      v_kind,
      v_member_id,
      case when v_member_id is not null then v_member.member_number else null end,
      nullif(btrim(p_student->>'shirt_size'), ''),
      'dni:' || v_doc
    ) returning * into v_student;
    insert into public.colonia_guardian_authorizations (
      member_id, student_id, relationship, can_enroll, can_pay, can_view_health, granted_by, note
    ) values (
      p_member_id, v_student.id,
      coalesce(nullif(btrim(p_guardian->>'relationship'), ''), 'Responsable'),
      true, true, false, auth.uid(), 'Alta portal Colonia'
    );
  end if;

  v_family := 'fam:' || coalesce(public.colonia_household_key(p_member_id), p_member_id::text);
  perform public.colonia_align_legacy_family_key(v_family, p_member_id, p_guardian->>'document_number');
  perform public.colonia_lock_family(p_season_id, v_family);
  if v_plan = 'hermano_4' and exists (
    select 1 from public.colonia_enrollments as other
    where other.season_id = p_season_id
      and other.family_key = v_family
      and other.plan_key = 'hermano_4'
      and other.status <> 'cancelada'
  ) then
    raise exception 'El beneficio del cuarto hermano ya está asignado a otro integrante.';
  end if;
  if v_plan in ('promo_2', 'promo_3', 'hermano_4') then
    perform public.colonia_assert_sibling_plan(p_season_id, null, p_member_id, v_plan, v_kind, true);
  end if;

  insert into public.colonia_guardians (
    full_name, document_number, relationship, phone, email,
    emergency_contact, authorized_pickup, member_id
  ) values (
    btrim(coalesce(p_guardian->>'full_name', '')),
    nullif(btrim(p_guardian->>'document_number'), ''),
    nullif(btrim(p_guardian->>'relationship'), ''),
    nullif(btrim(p_guardian->>'phone'), ''),
    nullif(btrim(p_guardian->>'email'), ''),
    nullif(btrim(p_guardian->>'emergency_contact'), ''),
    nullif(btrim(p_guardian->>'authorized_pickup'), ''),
    p_member_id
  ) returning * into v_guardian;

  insert into public.colonia_enrollments (
    season_id, student_id, guardian_id, plan_key, status, source,
    submitted_by_member_id, shirt_size, emergency_contact, authorized_pickup,
    portal_meta, family_key
  ) values (
    p_season_id, v_student.id, v_guardian.id, v_plan, 'pendiente', 'portal',
    p_member_id,
    nullif(btrim(p_student->>'shirt_size'), ''),
    nullif(btrim(p_guardian->>'emergency_contact'), ''),
    nullif(btrim(p_guardian->>'authorized_pickup'), ''),
    jsonb_build_object('idempotency_key', p_idempotency_key, 'owner_member_id', p_member_id),
    v_family
  ) returning * into v_enroll;

  insert into public.colonia_audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'colonia_portal_enrollment_submitted', 'colonia_enrollments', v_enroll.id,
    jsonb_build_object('member_id', p_member_id, 'plan_key', v_plan, 'member_kind', v_kind, 'affects_social_dues', false)
  );

  return jsonb_build_object('ok', true, 'enrollment', to_jsonb(v_enroll), 'student', to_jsonb(v_student));
exception
  when unique_violation then
    if p_idempotency_key is not null then
      select * into v_enroll
      from public.colonia_enrollments
      where portal_meta->>'idempotency_key' = p_idempotency_key;
      if found and v_enroll.submitted_by_member_id = p_member_id then
        return jsonb_build_object('ok', true, 'duplicate', true, 'enrollment', to_jsonb(v_enroll));
      end if;
      raise exception 'La clave de idempotencia pertenece a otro responsable.';
    end if;
    if v_plan = 'hermano_4' then
      raise exception 'El beneficio del cuarto hermano ya está asignado a otro integrante.';
    end if;
    raise;
end;
$portal$;

create or replace function public.colonia_enroll_family(
  p_season_id uuid,
  p_plan_key text,
  p_guardian jsonb,
  p_students jsonb,
  p_member_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $family$
declare
  v_plan text := lower(nullif(btrim(coalesce(p_plan_key, '')), ''));
  v_guardian public.colonia_guardians;
  v_student public.colonia_students;
  v_enroll public.colonia_enrollments;
  v_pupil jsonb;
  v_member public.members;
  v_doc text;
  v_number text;
  v_kind text;
  v_group_kind text;
  v_family text;
  v_key text;
  v_count integer := 0;
  v_rows jsonb := '[]'::jsonb;
  v_amount numeric;
  v_plan_amount numeric;
  v_posted boolean := false;
  v_per_pupil boolean;
begin
  if auth.uid() is null then raise exception 'Tenés que estar logueado.'; end if;
  if not public.colonia_has_cap('colonia.operate') then
    raise exception 'Sin permiso para inscribir Colonia.';
  end if;
  if v_plan is null or v_plan not in ('cuota', 'temporada', 'promo_2', 'promo_3', 'hermano_4') then
    raise exception 'Plan no habilitado.';
  end if;
  if v_plan in ('promo_2', 'promo_3') and exists (
    select 1 from public.colonia_seasons
    where id = p_season_id and coalesce(promotion_periodicity, '') = ''
  ) then
    raise exception 'La promoción queda cerrada hasta que Administración confirme si es mensual o de temporada.';
  end if;
  if jsonb_typeof(p_students) <> 'array' or jsonb_array_length(p_students) < 1 then
    raise exception 'Falta el grupo de alumnos.';
  end if;
  if v_plan = 'hermano_4' and jsonb_array_length(p_students) > 1 then
    raise exception 'Solo un integrante puede recibir el beneficio del cuarto hermano.';
  end if;

  for v_pupil in select value from jsonb_array_elements(p_students) as pupil(value)
  loop
    v_count := v_count + 1;
    if nullif(btrim(v_pupil->>'full_name'), '') is null or nullif(v_pupil->>'birth_date', '') is null then
      raise exception 'Faltan datos de un alumno del grupo.';
    end if;
    v_number := public.colonia_digits(v_pupil->>'member_number');
    v_member := public.colonia_unique_member(
      case when v_number is null then v_pupil->>'document_number' else null end,
      case when v_number is not null then v_pupil->>'member_number' else null end
    );
    if v_member.id is not null then
      v_kind := public.colonia_member_tariff_kind(v_member);
      v_key := 'fam:' || coalesce(public.colonia_household_key(v_member.id), v_member.id::text);
      if v_family is null then
        v_family := v_key;
      elsif v_family is distinct from v_key then
        raise exception 'Hay hermanos con distinta condición de socio. No hay tarifa para un grupo mixto.';
      end if;
    else
      v_kind := 'no_socio';
    end if;
    if v_group_kind is null then
      v_group_kind := v_kind;
    elsif v_group_kind is distinct from v_kind then
      raise exception 'Hay hermanos con distinta condición de socio. No hay tarifa para un grupo mixto.';
    end if;
  end loop;

  if v_family is null then
    if public.colonia_digits(p_guardian->>'document_number') is null then
      raise exception 'Falta el documento del responsable para identificar a la familia.';
    end if;
    v_family := 'tutor:' || public.colonia_digits(p_guardian->>'document_number');
  end if;
  perform public.colonia_align_legacy_family_key(v_family, p_member_id, p_guardian->>'document_number');
  perform public.colonia_lock_family(p_season_id, v_family);
  if v_plan = 'hermano_4' and exists (
    select 1 from public.colonia_enrollments as other
    where other.season_id = p_season_id
      and other.family_key = v_family
      and other.plan_key = 'hermano_4'
      and other.status <> 'cancelada'
  ) then
    raise exception 'El beneficio del cuarto hermano ya está asignado a otro integrante.';
  end if;
  if v_plan = 'promo_2' and v_count < 2 then
    raise exception 'La promoción requiere al menos 2 hermanos en el grupo de Colonia.';
  end if;
  if v_plan = 'promo_3' and v_count < 3 then
    raise exception 'La promoción requiere al menos 3 hermanos en el grupo de Colonia.';
  end if;
  if v_plan = 'hermano_4' then
    if (
      select count(*)
      from public.colonia_enrollments as other
      where other.season_id = p_season_id
        and other.family_key = v_family
        and other.status <> 'cancelada'
    ) + 1 < 4 then
      raise exception 'El cuarto hermano solo aplica con 4 integrantes en el grupo.';
    end if;
  end if;
  if v_count >= 5 or (v_plan in ('promo_2', 'promo_3', 'hermano_4') and (
    select count(*)
    from public.colonia_enrollments as other
    where other.season_id = p_season_id
      and other.family_key = v_family
      and other.status <> 'cancelada'
  ) + v_count >= 5) then
    raise exception 'No hay tarifa publicada para el quinto hermano o posteriores.';
  end if;

  insert into public.colonia_guardians (
    full_name, document_number, relationship, phone, email, emergency_contact, authorized_pickup, member_id
  ) values (
    btrim(coalesce(p_guardian->>'full_name', '')),
    nullif(btrim(p_guardian->>'document_number'), ''),
    nullif(btrim(p_guardian->>'relationship'), ''),
    nullif(btrim(p_guardian->>'phone'), ''),
    nullif(btrim(p_guardian->>'email'), ''),
    nullif(btrim(p_guardian->>'emergency_contact'), ''),
    nullif(btrim(p_guardian->>'authorized_pickup'), ''),
    p_member_id
  ) returning * into v_guardian;

  v_per_pupil := v_group_kind = 'no_socio' and v_plan in ('temporada', 'promo_2', 'promo_3');
  v_posted := false;
  for v_pupil in select value from jsonb_array_elements(p_students) as pupil(value)
  loop
    v_doc := public.colonia_digits(v_pupil->>'document_number');
    v_number := public.colonia_digits(v_pupil->>'member_number');
    v_member := public.colonia_unique_member(
      case when v_number is null then v_pupil->>'document_number' else null end,
      case when v_number is not null then v_pupil->>'member_number' else null end
    );
    v_kind := public.colonia_member_tariff_kind(v_member);
    insert into public.colonia_students (
      full_name, document_number, birth_date, member_kind, member_id, member_number, shirt_size, notes, identity_key
    ) values (
      btrim(v_pupil->>'full_name'),
      v_doc,
      (v_pupil->>'birth_date')::date,
      v_kind,
      case when v_kind = 'socio' then v_member.id else null end,
      case when v_kind = 'socio' then v_member.member_number else null end,
      nullif(btrim(v_pupil->>'shirt_size'), ''),
      nullif(btrim(v_pupil->>'notes'), ''),
      'dni:' || coalesce(v_doc, v_number, v_member.id::text, gen_random_uuid()::text)
    ) returning * into v_student;
    insert into public.colonia_enrollments (
      season_id, student_id, guardian_id, plan_key, status, source, submitted_by_member_id, family_key, created_by
    ) values (
      p_season_id, v_student.id, v_guardian.id, v_plan, 'pendiente', 'admin', p_member_id, v_family, auth.uid()
    ) returning * into v_enroll;

    v_amount := 0;
    insert into public.colonia_charges (
      season_id, enrollment_id, student_id, concept, plan_key, amount, note, created_by
    ) values (
      p_season_id, v_enroll.id, v_student.id, 'colonia_inscripcion', 'inscripcion',
      public.colonia_tariff_amount(p_season_id, 'any', 'inscripcion'),
      'Inscripción (incluye remera)', auth.uid()
    );
    v_amount := v_amount + public.colonia_tariff_amount(p_season_id, 'any', 'inscripcion');
    if v_plan <> 'hermano_4' and (v_per_pupil or not v_posted) then
      v_plan_amount := public.colonia_tariff_amount(p_season_id, v_kind, v_plan);
      if v_plan_amount is null then
        raise exception 'No hay tarifa publicada para ese plan.';
      end if;
      if v_plan_amount > 0 then
        insert into public.colonia_charges (
          season_id, enrollment_id, student_id, concept, plan_key, amount, note, created_by
        ) values (
          p_season_id, v_enroll.id, v_student.id,
          case
            when v_plan = 'temporada' then 'colonia_temporada'
            when v_plan in ('promo_2', 'promo_3') then 'colonia_promocion'
            else 'colonia_cuota'
          end,
          v_plan,
          v_plan_amount,
          'Plan ' || v_plan,
          auth.uid()
        );
        v_amount := v_amount + v_plan_amount;
        v_posted := true;
      end if;
    end if;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'id', v_enroll.id,
      'amount', v_amount,
      'interest', 0,
      'plan_key', v_plan,
      'member_kind', v_kind
    ));
  end loop;

  return jsonb_build_object(
    'ok', true,
    'family_key', v_family,
    'affects_social_dues', false,
    'enrollments', v_rows
  );
exception
  when unique_violation then
    if sqlerrm ilike '%colonia_one_fourth_sibling%' then
      raise exception 'El beneficio del cuarto hermano ya está asignado a otro integrante.';
    end if;
    raise;
end;
$family$;

revoke all on function public.colonia_unique_member(text, text) from public, anon, authenticated;
revoke all on function public.colonia_member_tariff_kind(public.members) from public, anon, authenticated;
revoke all on function public.colonia_canonical_family_key(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.colonia_align_legacy_family_key(text, uuid, text) from public, anon, authenticated;
