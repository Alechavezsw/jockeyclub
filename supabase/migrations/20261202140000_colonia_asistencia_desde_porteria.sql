-- Portería marca presente al alumno no socio de Colonia que busca.
-- No toca cuota social ni saldos. No pisa una justificada ni un retiro ya cargado.

create or replace function public.colonia_mark_present_from_gate(
  p_member_id uuid default null,
  p_member_number text default null,
  p_document_number text default null,
  p_day date default null,
  p_operator_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := coalesce(p_day, (timezone('America/Argentina/Buenos_Aires', now()))::date);
  v_number text := regexp_replace(coalesce(p_member_number, ''), '\D', '', 'g');
  v_dni text := regexp_replace(coalesce(p_document_number, ''), '\D', '', 'g');
  v_enroll public.colonia_enrollments;
  v_row public.colonia_attendance;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not public.has_staff_access()
     and not public.colonia_has_cap('colonia.attend')
     and not public.colonia_has_cap('colonia.operate') then
    raise exception 'Sin permiso para marcar la asistencia desde portería.';
  end if;

  v_number := nullif(regexp_replace(v_number, '^0+', ''), '');
  v_dni := case when length(v_dni) >= 6 then nullif(regexp_replace(v_dni, '^0+', ''), '') else null end;

  if p_member_id is null and v_number is null and v_dni is null then
    return jsonb_build_object('ok', true, 'marked', false);
  end if;

  select enroll.*
  into v_enroll
  from public.colonia_enrollments as enroll
  join public.colonia_students as student on student.id = enroll.student_id
  join public.colonia_seasons as season on season.id = enroll.season_id
  where enroll.status <> 'cancelada'
    and student.member_kind = 'no_socio'
    and v_day >= season.activities_start_on
    and (season.activities_end_on is null or v_day <= season.activities_end_on)
    and (
      (p_member_id is not null and student.member_id = p_member_id)
      or (
        v_number is not null
        and nullif(regexp_replace(regexp_replace(coalesce(student.member_number, ''), '\D', '', 'g'), '^0+', ''), '') = v_number
      )
      or (
        v_dni is not null
        and nullif(regexp_replace(regexp_replace(coalesce(student.document_number, ''), '\D', '', 'g'), '^0+', ''), '') = v_dni
      )
    )
  order by
    case when enroll.status = 'confirmada' then 0 else 1 end,
    season.activities_start_on desc
  limit 1;

  if not found then
    return jsonb_build_object('ok', true, 'marked', false);
  end if;

  select * into v_row
  from public.colonia_attendance
  where enrollment_id = v_enroll.id
    and day = v_day;

  if found and v_row.status in ('presente', 'justificada', 'retiro_anticipado') then
    return jsonb_build_object(
      'ok', true,
      'marked', v_row.status = 'presente',
      'status', v_row.status,
      'enrollment_id', v_enroll.id
    );
  end if;

  insert into public.colonia_attendance (
    season_id, enrollment_id, student_id, day, status, operator_id, operator_name, note
  ) values (
    v_enroll.season_id, v_enroll.id, v_enroll.student_id, v_day, 'presente',
    auth.uid(), nullif(btrim(coalesce(p_operator_name, '')), ''), 'Portería'
  )
  on conflict (enrollment_id, day) do update
    set status = 'presente',
        operator_id = excluded.operator_id,
        operator_name = excluded.operator_name,
        note = 'Portería'
    where public.colonia_attendance.status = 'ausente'
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'marked', v_row.id is not null,
    'status', coalesce(v_row.status, 'presente'),
    'enrollment_id', v_enroll.id
  );
end;
$$;

revoke all on function public.colonia_mark_present_from_gate(uuid, text, text, date, text) from public, anon;
grant execute on function public.colonia_mark_present_from_gate(uuid, text, text, date, text) to authenticated;

notify pgrst, 'reload schema';
