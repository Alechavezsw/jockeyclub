-- La pantalla ya frenaba un alumno repetido y una edad fuera de 3 a 15.
-- El alta de mostrador creaba otra ficha y la base la aceptaba.

create or replace function public.colonia_guard_enrollment()
returns trigger
language plpgsql
security definer
set search_path = public
as $guard$
declare
  v_student public.colonia_students;
  v_season public.colonia_seasons;
  v_age integer;
  v_min integer;
  v_max integer;
  v_doc text;
begin
  if new.status = 'cancelada' then
    return new;
  end if;

  select * into v_student from public.colonia_students where id = new.student_id;
  if not found or nullif(btrim(v_student.full_name), '') is null or v_student.birth_date is null then
    raise exception 'Faltan datos de un alumno del grupo.';
  end if;

  select * into v_season from public.colonia_seasons where id = new.season_id;
  if not found or v_season.activities_start_on is null then
    raise exception 'La temporada no tiene fecha de inicio de actividades.';
  end if;

  v_min := coalesce(v_season.age_min, 3);
  v_max := coalesce(v_season.age_max, 15);
  v_age := date_part('year', age(v_season.activities_start_on, v_student.birth_date))::integer;
  if v_age < v_min or v_age > v_max then
    raise exception 'La edad debe ser de % a % años inclusive al inicio de actividades (calculada: %).',
      v_min, v_max, v_age;
  end if;

  v_doc := public.colonia_digits(v_student.document_number);
  if exists (
    select 1
    from public.colonia_enrollments as other
    join public.colonia_students as pupil on pupil.id = other.student_id
    where other.season_id = new.season_id
      and other.id is distinct from new.id
      and other.status <> 'cancelada'
      and (
        (v_doc is not null and public.colonia_digits(pupil.document_number) = v_doc)
        or (v_student.member_id is not null and pupil.member_id = v_student.member_id)
        or (
          v_doc is null
          and v_student.member_id is null
          and public.colonia_digits(pupil.document_number) is null
          and pupil.member_id is null
          and lower(regexp_replace(btrim(pupil.full_name), '\s+', ' ', 'g'))
            = lower(regexp_replace(btrim(v_student.full_name), '\s+', ' ', 'g'))
          and pupil.birth_date = v_student.birth_date
        )
      )
  ) then
    raise exception 'Ya hay una inscripción para este alumno en la temporada.';
  end if;

  return new;
end;
$guard$;

revoke all on function public.colonia_guard_enrollment() from public, anon, authenticated;

drop trigger if exists colonia_guard_enrollment on public.colonia_enrollments;
create trigger colonia_guard_enrollment
  before insert or update of status, student_id, season_id
  on public.colonia_enrollments
  for each row
  execute function public.colonia_guard_enrollment();
