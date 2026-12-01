-- La cuota mensual se puede cargar una vez por mes.
-- No socio: cada alumno. Socio: una por grupo y por mes.
-- Temporada y promociones de socio siguen una sola vez por grupo.

create or replace function public.colonia_charge_month(p_note text, p_created timestamptz)
returns text
language sql
immutable
as $month$
  select coalesce(
    substring(coalesce(p_note, '') from '(20[0-9]{2}-[0-9]{2})'),
    to_char(p_created at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM')
  );
$month$;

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
    if v_kind = 'socio' and exists (
      select 1
      from public.colonia_charges as charge
      join public.colonia_enrollments as other on other.id = charge.enrollment_id
      where other.season_id = v_enroll.season_id
        and other.id <> v_enroll.id
        and other.family_key = v_family
        and charge.status = 'posted'
        and charge.concept = 'colonia_cuota'
        and public.colonia_charge_month(charge.note, charge.created_at) = v_month
    ) then
      raise exception 'Ese plan se cobra una vez por grupo.';
    end if;
  elsif v_concept <> 'colonia_inscripcion'
     and v_kind = 'socio'
     and v_plan in ('temporada', 'promo_2', 'promo_3')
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

revoke all on function public.colonia_charge_month(text, timestamptz) from public, anon, authenticated;
grant execute on function public.colonia_post_charge(uuid, text, text, numeric, text) to authenticated;
