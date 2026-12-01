-- Socio y no socio: mes y temporada se cargan en cada alumno.
-- La cuota mensual sigue una por mes y por alumno.
-- Las promociones de socio siguen una sola vez por grupo.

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
  v_month text;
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

  if v_concept = 'colonia_cuota' then
    v_month := coalesce(
      substring(coalesce(p_note, '') from '(20[0-9]{2}-[0-9]{2})'),
      to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM')
    );
    if exists (
      select 1
      from public.colonia_charges as charge
      where charge.enrollment_id = v_enroll.id
        and charge.status = 'posted'
        and charge.concept = 'colonia_cuota'
        and public.colonia_charge_month(charge.note, charge.created_at) = v_month
    ) then
      raise exception 'La cuota de ese mes ya está en la cuenta.';
    end if;
  elsif v_concept <> 'colonia_inscripcion'
     and v_kind = 'socio'
     and v_plan in ('promo_2', 'promo_3')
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
  elsif exists (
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
    jsonb_build_object('amount', v_expected, 'concept', v_concept, 'month', v_month, 'affects_member_balance', false, 'affects_social_dues', false)
  );

  return jsonb_build_object('ok', true, 'charge', to_jsonb(v_charge));
end;
$charge$;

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

  v_per_pupil := v_plan in ('cuota', 'temporada') or (v_group_kind = 'no_socio' and v_plan in ('promo_2', 'promo_3'));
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

grant execute on function public.colonia_post_charge(uuid, text, text, numeric, text) to authenticated;
grant execute on function public.colonia_enroll_family(uuid, text, jsonb, jsonb, uuid) to authenticated;
