-- Publica el tarifario del folleto 2026/2027.
-- Si la versión abierta tiene otro importe, se cierra. El importe histórico no se reescribe.
-- No define si la promoción es mensual o de temporada.
-- No toca cargos, pagos, recibos, asientos ni la cuota social.

-- Cierra la vigencia de la versión abierta que no coincide. El importe histórico queda.
update public.colonia_tariffs as tariff
set effective_to = current_date - 1
from public.colonia_seasons as season
join (
  values
    ('any', 'inscripcion', 50000::numeric),
    ('socio', 'cuota', 150000::numeric),
    ('socio', 'temporada', 390000::numeric),
    ('socio', 'promo_2', 280000::numeric),
    ('socio', 'promo_3', 410000::numeric),
    ('socio', 'hermano_4', 0::numeric),
    ('no_socio', 'cuota', 180000::numeric),
    ('no_socio', 'temporada', 490000::numeric),
    ('no_socio', 'promo_2', 340000::numeric),
    ('no_socio', 'promo_3', 500000::numeric),
    ('no_socio', 'hermano_4', 0::numeric)
) as official(member_kind, plan_key, amount)
  on true
where season.code = '2026-2027'
  and tariff.season_id = season.id
  and tariff.member_kind = official.member_kind
  and tariff.plan_key = official.plan_key
  and tariff.effective_to is null
  and tariff.effective_from < current_date
  and tariff.amount is distinct from official.amount;

insert into public.colonia_tariffs (
  season_id, version, member_kind, plan_key, concept, amount, effective_from
)
select
  season.id,
  coalesce((
    select max(existing.version)
    from public.colonia_tariffs as existing
    where existing.season_id = season.id
      and existing.member_kind = official.member_kind
      and existing.plan_key = official.plan_key
  ), 0) + 1,
  official.member_kind,
  official.plan_key,
  official.concept,
  official.amount,
  current_date
from public.colonia_seasons as season
join (
  values
    ('any', 'inscripcion', 'colonia_inscripcion', 50000::numeric),
    ('socio', 'cuota', 'colonia_cuota', 150000::numeric),
    ('socio', 'temporada', 'colonia_temporada', 390000::numeric),
    ('socio', 'promo_2', 'colonia_promocion', 280000::numeric),
    ('socio', 'promo_3', 'colonia_promocion', 410000::numeric),
    ('socio', 'hermano_4', 'colonia_promocion', 0::numeric),
    ('no_socio', 'cuota', 'colonia_cuota', 180000::numeric),
    ('no_socio', 'temporada', 'colonia_temporada', 490000::numeric),
    ('no_socio', 'promo_2', 'colonia_promocion', 340000::numeric),
    ('no_socio', 'promo_3', 'colonia_promocion', 500000::numeric),
    ('no_socio', 'hermano_4', 'colonia_promocion', 0::numeric)
) as official(member_kind, plan_key, concept, amount)
  on true
where season.code = '2026-2027'
  and not exists (
    select 1
    from public.colonia_tariffs as current_tariff
    where current_tariff.season_id = season.id
      and current_tariff.member_kind = official.member_kind
      and current_tariff.plan_key = official.plan_key
      and current_tariff.amount = official.amount
      and current_tariff.effective_from <= current_date
      and (current_tariff.effective_to is null or current_tariff.effective_to >= current_date)
  );

alter table public.colonia_enrollments
  add column if not exists source text not null default 'admin';
alter table public.colonia_enrollments
  add column if not exists portal_meta jsonb not null default '{}'::jsonb;
alter table public.colonia_enrollments
  add column if not exists submitted_by_member_id uuid;

create or replace function public.colonia_tariff_amount(
  p_season_id uuid,
  p_member_kind text,
  p_plan_key text
)
returns numeric
language sql
stable
security definer
set search_path = public
as $fn$
  select tariff.amount
  from public.colonia_tariffs as tariff
  where tariff.season_id = p_season_id
    and tariff.member_kind = p_member_kind
    and tariff.plan_key = p_plan_key
  order by tariff.version desc, tariff.effective_from desc
  limit 1
$fn$;

create or replace function public.colonia_assert_sibling_plan(
  p_season_id uuid,
  p_guardian_id uuid,
  p_member_id uuid,
  p_plan text,
  p_kind text,
  p_include_new boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_count integer := 0;
  v_kinds integer := 0;
  v_plan text := lower(coalesce(p_plan, ''));
  v_kind text := lower(coalesce(p_kind, ''));
begin
  if v_plan not in ('promo_2', 'promo_3', 'hermano_4') then
    return;
  end if;

  select count(*)::integer,
         count(distinct student.member_kind)::integer
    into v_count, v_kinds
  from public.colonia_enrollments as enrollment
  join public.colonia_students as student on student.id = enrollment.student_id
  where enrollment.season_id = p_season_id
    and enrollment.status <> 'cancelada'
    and (
      (p_guardian_id is not null and enrollment.guardian_id = p_guardian_id)
      or (p_member_id is not null and enrollment.submitted_by_member_id = p_member_id)
    );

  if p_include_new then
    v_count := v_count + 1;
    if v_kind in ('socio', 'no_socio') and not exists (
      select 1
      from public.colonia_enrollments as enrollment
      join public.colonia_students as student on student.id = enrollment.student_id
      where enrollment.season_id = p_season_id
        and enrollment.status <> 'cancelada'
        and student.member_kind = v_kind
        and (
          (p_guardian_id is not null and enrollment.guardian_id = p_guardian_id)
          or (p_member_id is not null and enrollment.submitted_by_member_id = p_member_id)
        )
    ) then
      v_kinds := v_kinds + 1;
    end if;
  end if;

  if v_kinds > 1 then
    raise exception 'Hay hermanos con distinta condición de socio. No hay tarifa para un grupo mixto.';
  end if;
  if v_count >= 5 then
    raise exception 'No hay tarifa publicada para el quinto hermano o posteriores.';
  end if;
  if v_plan = 'promo_2' and v_count < 2 then
    raise exception 'La promoción requiere al menos 2 hermanos en el grupo de Colonia.';
  end if;
  if v_plan = 'promo_3' and v_count < 3 then
    raise exception 'La promoción requiere al menos 3 hermanos en el grupo de Colonia.';
  end if;
  if v_plan = 'hermano_4' and v_count < 4 then
    raise exception 'El cuarto hermano solo aplica con 4 integrantes en el grupo.';
  end if;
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
  v_concept text := lower(btrim(coalesce(p_concept, '')));
  v_amount numeric := round(coalesce(p_amount, 0)::numeric, 2);
  v_expected numeric;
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
  select member_kind into v_kind from public.colonia_students where id = v_enroll.student_id;
  v_plan := lower(coalesce(v_enroll.plan_key, ''));
  if v_plan in ('promo_2', 'promo_3') and exists (
    select 1 from public.colonia_seasons
    where id = v_enroll.season_id and coalesce(promotion_periodicity, '') = ''
  ) then
    raise exception 'La promoción queda cerrada hasta que Administración confirme si es mensual o de temporada.';
  end if;

  if v_plan in ('promo_2', 'promo_3', 'hermano_4') then
    perform public.colonia_assert_sibling_plan(
      v_enroll.season_id, v_enroll.guardian_id, v_enroll.submitted_by_member_id, v_plan, v_kind, false
    );
  end if;

  if v_concept = 'colonia_inscripcion' then
    v_expected := public.colonia_tariff_amount(v_enroll.season_id, 'any', 'inscripcion');
  elsif v_plan = 'hermano_4' then
    raise exception 'Cuarto hermano: solo paga la inscripción.';
  elsif v_concept in ('colonia_cuota', 'colonia_temporada', 'colonia_promocion') then
    v_expected := public.colonia_tariff_amount(v_enroll.season_id, v_kind, v_plan);
  else
    raise exception 'Concepto de Colonia no tarifado.';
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
        and (
          (v_enroll.guardian_id is not null and other.guardian_id = v_enroll.guardian_id)
          or (v_enroll.submitted_by_member_id is not null and other.submitted_by_member_id = v_enroll.submitted_by_member_id)
        )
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
  v_kind text;
  v_interest numeric;
  v_capital numeric;
  v_charged numeric;
  v_committed numeric;
  v_plan numeric;
  v_inscription numeric;
begin
  if new.status in ('rejected', 'cancelled') then
    return new;
  end if;

  select * into v_enroll from public.colonia_enrollments where id = new.enrollment_id;
  if not found then
    raise exception 'Inscripción no encontrada.';
  end if;
  select member_kind into v_kind from public.colonia_students where id = v_enroll.student_id;
  if v_enroll.plan_key in ('promo_2', 'promo_3', 'hermano_4') then
    perform public.colonia_assert_sibling_plan(
      v_enroll.season_id, v_enroll.guardian_id, v_enroll.submitted_by_member_id,
      v_enroll.plan_key, v_kind, false
    );
  end if;
  v_interest := round(coalesce((new.meta->>'interestAmount')::numeric, 0), 2);
  if v_interest < 0 or v_interest >= new.amount then
    raise exception 'El interés de la cuota no es válido.';
  end if;
  if v_interest > 0 then
    if v_enroll.plan_key <> 'cuota' then
      raise exception 'El interés solo aplica a la cuota de Colonia.';
    end if;
    v_plan := public.colonia_tariff_amount(v_enroll.season_id, v_kind, 'cuota');
    if abs(v_interest - round(coalesce(v_plan, 0) * 0.15, 2)) > 0.009 then
      raise exception 'El interés no coincide con el 15 %% de la cuota.';
    end if;
  end if;

  v_capital := round(new.amount - v_interest, 2);
  select coalesce(sum(amount), 0) into v_charged
  from public.colonia_charges
  where enrollment_id = new.enrollment_id
    and status = 'posted'
    and concept is distinct from 'colonia_interes';
  select coalesce(sum(amount - round(coalesce((meta->>'interestAmount')::numeric, 0), 2)), 0)
    into v_committed
  from public.colonia_payments
  where enrollment_id = new.enrollment_id
    and status in ('pending', 'confirmed')
    and id is distinct from new.id;

  if v_charged > 0.009 then
    if v_capital - (v_charged - v_committed) > 0.009 then
      raise exception 'El importe no coincide con los cargos de Colonia.';
    end if;
    return new;
  end if;

  v_inscription := coalesce(public.colonia_tariff_amount(v_enroll.season_id, 'any', 'inscripcion'), 0);
  if v_enroll.plan_key = 'hermano_4' then
    v_plan := 0;
  else
    v_plan := coalesce(public.colonia_tariff_amount(v_enroll.season_id, v_kind, v_enroll.plan_key), 0);
  end if;
  if abs(new.amount - (v_inscription + v_plan + v_interest)) > 0.009
     and abs(new.amount - v_inscription) > 0.009
     and abs(new.amount - (v_plan + v_interest)) > 0.009 then
    raise exception 'El importe no está en el tarifario de Colonia.';
  end if;
  return new;
end;
$pay$;

drop trigger if exists trg_colonia_payment_matches_tariff on public.colonia_payments;
create trigger trg_colonia_payment_matches_tariff
  before insert on public.colonia_payments
  for each row execute function public.colonia_payment_matches_tariff();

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
  v_identity text;
  v_kind text;
  v_plan text := lower(nullif(btrim(coalesce(p_plan_key, '')), ''));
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

  v_kind := lower(coalesce(p_student->>'member_kind', 'socio'));
  if v_kind not in ('socio', 'no_socio') then v_kind := 'socio'; end if;
  if v_plan in ('promo_2', 'promo_3', 'hermano_4') then
    perform public.colonia_assert_sibling_plan(p_season_id, null, p_member_id, v_plan, v_kind, true);
  end if;

  v_identity := nullif(btrim(coalesce(p_student->>'identity_key', '')), '');
  if v_identity is null then
    v_identity := 'dni:' || regexp_replace(coalesce(p_student->>'document_number', ''), '\D', '', 'g');
  end if;
  if v_identity is null or v_identity = 'dni:' then
    raise exception 'Falta identificar al alumno.';
  end if;

  if p_idempotency_key is not null then
    select * into v_enroll
    from public.colonia_enrollments
    where portal_meta->>'idempotency_key' = p_idempotency_key
    limit 1;
    if found then
      return jsonb_build_object('ok', true, 'duplicate', true, 'enrollment', to_jsonb(v_enroll));
    end if;
  end if;

  select * into v_student from public.colonia_students where identity_key = v_identity limit 1;
  if found then
    update public.colonia_students
    set full_name = coalesce(nullif(btrim(p_student->>'full_name'), ''), full_name),
        birth_date = coalesce((p_student->>'birth_date')::date, birth_date),
        member_kind = v_kind,
        member_id = coalesce((p_student->>'member_id')::uuid, member_id, case when v_kind = 'socio' then null end),
        member_number = coalesce(nullif(btrim(p_student->>'member_number'), ''), member_number),
        shirt_size = coalesce(nullif(btrim(p_student->>'shirt_size'), ''), shirt_size),
        updated_at = now()
    where id = v_student.id
    returning * into v_student;
  else
    insert into public.colonia_students (
      full_name, document_number, birth_date, member_kind, member_id, member_number, shirt_size, identity_key
    ) values (
      btrim(p_student->>'full_name'),
      nullif(btrim(p_student->>'document_number'), ''),
      (p_student->>'birth_date')::date,
      v_kind,
      nullif(p_student->>'member_id', '')::uuid,
      nullif(btrim(p_student->>'member_number'), ''),
      nullif(btrim(p_student->>'shirt_size'), ''),
      v_identity
    ) returning * into v_student;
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

  insert into public.colonia_guardian_authorizations (
    member_id, student_id, relationship, can_enroll, can_pay, can_view_health, granted_by, note
  ) values (
    p_member_id, v_student.id,
    coalesce(nullif(btrim(p_guardian->>'relationship'), ''), 'Responsable'),
    true, true, false, auth.uid(), 'Alta portal Colonia'
  )
  on conflict (member_id, student_id) do update
  set revoked_at = null,
      can_enroll = true,
      can_pay = true;

  select * into v_enroll
  from public.colonia_enrollments
  where season_id = p_season_id and student_id = v_student.id;
  if found then
    if v_enroll.status = 'cancelada' then
      update public.colonia_enrollments
      set status = 'pendiente',
          plan_key = v_plan,
          source = 'portal',
          guardian_id = v_guardian.id,
          submitted_by_member_id = p_member_id,
          shirt_size = nullif(btrim(p_student->>'shirt_size'), ''),
          emergency_contact = nullif(btrim(p_guardian->>'emergency_contact'), ''),
          authorized_pickup = nullif(btrim(p_guardian->>'authorized_pickup'), ''),
          portal_meta = jsonb_build_object('idempotency_key', p_idempotency_key),
          updated_at = now()
      where id = v_enroll.id
      returning * into v_enroll;
    else
      return jsonb_build_object('ok', true, 'duplicate', true, 'enrollment', to_jsonb(v_enroll));
    end if;
  else
    insert into public.colonia_enrollments (
      season_id, student_id, guardian_id, plan_key, status, source,
      submitted_by_member_id, shirt_size, emergency_contact, authorized_pickup, portal_meta
    ) values (
      p_season_id, v_student.id, v_guardian.id, v_plan, 'pendiente', 'portal',
      p_member_id,
      nullif(btrim(p_student->>'shirt_size'), ''),
      nullif(btrim(p_guardian->>'emergency_contact'), ''),
      nullif(btrim(p_guardian->>'authorized_pickup'), ''),
      jsonb_build_object('idempotency_key', p_idempotency_key)
    ) returning * into v_enroll;
  end if;

  insert into public.colonia_audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (auth.uid(), 'colonia_portal_enrollment_submitted', 'colonia_enrollments', v_enroll.id,
    jsonb_build_object('member_id', p_member_id, 'plan_key', v_plan, 'affects_social_dues', false));

  return jsonb_build_object('ok', true, 'enrollment', to_jsonb(v_enroll), 'student', to_jsonb(v_student));
end;
$portal$;

revoke all on function public.colonia_tariff_amount(uuid, text, text) from public, anon, authenticated;
revoke all on function public.colonia_assert_sibling_plan(uuid, uuid, uuid, text, text, boolean) from public, anon, authenticated;
revoke all on function public.colonia_payment_matches_tariff() from public, anon, authenticated;
revoke all on function public.colonia_post_charge(uuid, text, text, numeric, text) from public, anon;
grant execute on function public.colonia_post_charge(uuid, text, text, numeric, text) to authenticated;
revoke all on function public.colonia_submit_portal_enrollment(uuid, jsonb, jsonb, text, uuid, text) from public, anon;
grant execute on function public.colonia_submit_portal_enrollment(uuid, jsonb, jsonb, text, uuid, text) to authenticated;
