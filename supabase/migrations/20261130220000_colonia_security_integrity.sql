-- Seguridad e integridad de Colonia.
-- No reescribe cargos, pagos, recibos ni asientos. No mueve la cuota social.
-- La categoría y la identidad salen del padrón, no del cliente.

alter table public.colonia_enrollments
  add column if not exists shirt_size text;
alter table public.colonia_enrollments
  add column if not exists emergency_contact text;
alter table public.colonia_enrollments
  add column if not exists authorized_pickup text;
alter table public.colonia_enrollments
  add column if not exists family_key text;

create table if not exists public.colonia_guardian_authorizations (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null,
  student_id uuid not null references public.colonia_students(id) on delete cascade,
  relationship text,
  can_enroll boolean not null default true,
  can_view_health boolean not null default false,
  can_pay boolean not null default true,
  granted_by uuid,
  note text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  unique (member_id, student_id)
);

create or replace function public.colonia_digits(p_value text)
returns text
language sql
immutable
as $fn$
  select nullif(regexp_replace(coalesce(p_value, ''), '\D', '', 'g'), '')
$fn$;

create or replace function public.colonia_household_key(p_member_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $fn$
  select nullif(ltrim(coalesce(
    public.colonia_digits(member.meta->>'familyPrincipalNumber'),
    public.colonia_digits(member.member_number)
  ), '0'), '')
  from public.members as member
  where member.id = p_member_id
$fn$;

create or replace function public.colonia_same_household(p_left uuid, p_right uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $fn$
  select p_left is not null
    and p_right is not null
    and (
      p_left = p_right
      or (
        public.colonia_household_key(p_left) is not null
        and public.colonia_household_key(p_left) = public.colonia_household_key(p_right)
      )
    )
$fn$;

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
    and tariff.effective_from <= current_date
    and (tariff.effective_to is null or tariff.effective_to >= current_date)
  order by tariff.version desc, tariff.effective_from desc
  limit 1
$fn$;

create or replace function public.colonia_lock_family(p_season_id uuid, p_family_key text)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if p_family_key is null or btrim(p_family_key) = '' then
    raise exception 'Falta la identidad del grupo familiar.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_season_id::text || ':' || p_family_key, 0));
end;
$fn$;

create or replace function public.colonia_concept_matches_plan(p_concept text, p_plan text)
returns boolean
language sql
immutable
as $fn$
  select case lower(coalesce(p_concept, ''))
    when 'colonia_inscripcion' then true
    when 'colonia_cuota' then lower(coalesce(p_plan, '')) = 'cuota'
    when 'colonia_temporada' then lower(coalesce(p_plan, '')) = 'temporada'
    when 'colonia_promocion' then lower(coalesce(p_plan, '')) in ('promo_2', 'promo_3')
    else false
  end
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
  v_family := coalesce(nullif(btrim(v_enroll.family_key), ''), 'guardian:' || v_enroll.guardian_id::text);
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

create unique index if not exists colonia_charges_one_concept_uidx
  on public.colonia_charges (enrollment_id, concept)
  where status = 'posted'
    and concept not in ('colonia_cuota', 'colonia_interes');

create unique index if not exists colonia_one_fourth_sibling
  on public.colonia_enrollments (season_id, family_key)
  where plan_key = 'hermano_4'
    and status <> 'cancelada'
    and family_key is not null;

create unique index if not exists colonia_portal_idempotency_uidx
  on public.colonia_enrollments ((portal_meta->>'idempotency_key'))
  where coalesce(portal_meta->>'idempotency_key', '') <> '';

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
begin
  if tg_op = 'UPDATE'
     and old.status is not distinct from new.status
     and old.amount is not distinct from new.amount then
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

drop trigger if exists trg_colonia_payment_matches_tariff on public.colonia_payments;
create trigger trg_colonia_payment_matches_tariff
  before insert or update of status, amount, meta on public.colonia_payments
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
  v_member public.members;
  v_member_id uuid;
  v_doc text;
  v_kind text;
  v_plan text := lower(nullif(btrim(coalesce(p_plan_key, '')), ''));
  v_family text;
  v_authorized boolean := false;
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
  select * into v_member
  from public.members as member
  where public.colonia_digits(member.document_number) = v_doc
  limit 1;
  if found then
    if not public.colonia_same_household(p_member_id, v_member.id) then
      raise exception 'No podés vincular un alumno ajeno.';
    end if;
    v_kind := 'socio';
    v_member_id := v_member.id;
  else
    v_member_id := null;
    v_kind := 'no_socio';
  end if;

  select * into v_student
  from public.colonia_students as student
  where public.colonia_digits(student.document_number) = v_doc
  order by student.created_at
  limit 1
  for update;
  if found then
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
  v_matched boolean := false;
  v_doc text;
  v_number text;
  v_kind text;
  v_group_kind text;
  v_family text;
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
    v_doc := public.colonia_digits(v_pupil->>'document_number');
    v_number := public.colonia_digits(v_pupil->>'member_number');
    v_matched := false;
    if v_number is not null then
      select * into v_member
      from public.members as member
      where ltrim(coalesce(public.colonia_digits(member.member_number), ''), '0') = ltrim(v_number, '0')
      limit 1;
      v_matched := found;
      if not v_matched then
        raise exception 'Ese número no está en el padrón.';
      end if;
    elsif v_doc is not null then
      select * into v_member
      from public.members as member
      where public.colonia_digits(member.document_number) = v_doc
      limit 1;
      v_matched := found;
    end if;
    if v_matched then
      v_kind := 'socio';
      if v_family is null then
        v_family := 'fam:' || coalesce(public.colonia_household_key(v_member.id), v_member.id::text);
      elsif v_family is distinct from ('fam:' || coalesce(public.colonia_household_key(v_member.id), v_member.id::text)) then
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
    v_family := 'tutor:' || coalesce(public.colonia_digits(p_guardian->>'document_number'), gen_random_uuid()::text);
  end if;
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
    v_matched := false;
    if v_number is not null then
      select * into v_member
      from public.members as member
      where ltrim(coalesce(public.colonia_digits(member.member_number), ''), '0') = ltrim(v_number, '0')
      limit 1;
      v_matched := found;
    elsif v_doc is not null then
      select * into v_member
      from public.members as member
      where public.colonia_digits(member.document_number) = v_doc
      limit 1;
      v_matched := found;
    end if;
    v_kind := case when v_matched then 'socio' else 'no_socio' end;
    insert into public.colonia_students (
      full_name, document_number, birth_date, member_kind, member_id, member_number, shirt_size, notes, identity_key
    ) values (
      btrim(v_pupil->>'full_name'),
      v_doc,
      (v_pupil->>'birth_date')::date,
      v_kind,
      case when v_matched then v_member.id else null end,
      case when v_matched then v_member.member_number else null end,
      nullif(btrim(v_pupil->>'shirt_size'), ''),
      nullif(btrim(v_pupil->>'notes'), ''),
      'dni:' || coalesce(v_doc, v_number, gen_random_uuid()::text)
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

revoke all on function public.colonia_digits(text) from public, anon, authenticated;
revoke all on function public.colonia_household_key(uuid) from public, anon, authenticated;
revoke all on function public.colonia_same_household(uuid, uuid) from public, anon, authenticated;
revoke all on function public.colonia_tariff_amount(uuid, text, text) from public, anon, authenticated;
revoke all on function public.colonia_lock_family(uuid, text) from public, anon, authenticated;
revoke all on function public.colonia_concept_matches_plan(text, text) from public, anon, authenticated;
revoke all on function public.colonia_post_charge(uuid, text, text, numeric, text) from public, anon;
grant execute on function public.colonia_post_charge(uuid, text, text, numeric, text) to authenticated;
revoke all on function public.colonia_submit_portal_enrollment(uuid, jsonb, jsonb, text, uuid, text) from public, anon;
grant execute on function public.colonia_submit_portal_enrollment(uuid, jsonb, jsonb, text, uuid, text) to authenticated;
revoke all on function public.colonia_enroll_family(uuid, text, jsonb, jsonb, uuid) from public, anon;
grant execute on function public.colonia_enroll_family(uuid, text, jsonb, jsonb, uuid) to authenticated;
