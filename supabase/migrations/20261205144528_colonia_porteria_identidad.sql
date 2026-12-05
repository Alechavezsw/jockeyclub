-- Portería consulta al alumno por su propia identidad. Consultar el DNI sólo muestra
-- la inscripción. La confirmación vuelve a verificar alumno, inscripción y día.
insert into public.role_capabilities(capability,role_key)
values ('colonia.gate_attendance','gate_operator'),('colonia.gate_attendance','staff'),
       ('colonia.gate_attendance','cashier'),('colonia.gate_attendance','admin'),('colonia.gate_attendance','superadmin')
on conflict do nothing;

-- El lector automático usa el turno configurado. Una asistencia observada puede confirmarse por DNI.
create function app_private.colonia_gate_during_shift(p_hours text,p_time time) returns boolean
language sql immutable set search_path=pg_catalog as $$
  select coalesce((select p_time>=parts[1]::time and p_time<parts[2]::time
    from regexp_match(p_hours,'^((?:[01][0-9]|2[0-3]):[0-5][0-9])-((?:[01][0-9]|2[0-3]):[0-5][0-9])$') as parts),false)
$$;
revoke all on function app_private.colonia_gate_during_shift(text,time) from public,anon,authenticated;

create function app_private.colonia_gate_attendance(p_member uuid,p_number text,p_document text,p_day date,
  p_operator text,p_mark boolean,p_expected uuid) returns jsonb
language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  club_day date:=public.club_today();
  number_key text:=nullif(ltrim(regexp_replace(coalesce(p_number,''),'[^0-9]','','g'),'0'),'');
  dni_key text:=nullif(ltrim(regexp_replace(coalesce(p_document,''),'[^0-9]','','g'),'0'),'');
  candidate record;
  matched uuid;
  student uuid;
  season uuid;
  name text;
  hours text;
  attendance text;
  matches integer:=0;
  conflict boolean:=false;
begin
  if auth.uid() is null or not coalesce(public.has_capability('colonia.gate_attendance') or
    public.colonia_has_cap('colonia.attend') or public.colonia_has_cap('colonia.operate'),false) then
    raise exception 'Sin permiso para registrar asistencia de Colonia.' using errcode='42501';
  end if;
  if p_day is not null and p_day<>club_day then return jsonb_build_object('marked',false,'reason','day_changed'); end if;
  if length(dni_key)<6 then dni_key:=null; end if;
  if p_member is null and number_key is null and dni_key is null then
    return jsonb_build_object('ok',true,'marked',false,'reason','not_found');
  end if;
  for candidate in
    select e.id,e.season_id,se.schedule_hours,s.id as student_id,s.full_name,s.member_id,
      nullif(ltrim(regexp_replace(coalesce(s.member_number,''),'[^0-9]','','g'),'0'),'') as num,
      nullif(ltrim(regexp_replace(coalesce(s.document_number,''),'[^0-9]','','g'),'0'),'') as dni
    from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
    join public.colonia_seasons se on se.id=e.season_id
    where e.status not in ('borrador','cancelada') and s.member_kind='no_socio'
      and club_day>=se.activities_start_on and (se.activities_end_on is null or club_day<=se.activities_end_on)
      and (se.schedule_days<>'lunes_a_viernes' or extract(isodow from club_day) between 1 and 5)
      and (s.member_id=p_member or ltrim(regexp_replace(s.member_number,'[^0-9]','','g'),'0')=number_key
        or ltrim(regexp_replace(s.document_number,'[^0-9]','','g'),'0')=dni_key)
    order by e.id limit 2 for share of e,s,se
  loop
    matches:=matches+1;
    conflict:=conflict or coalesce(p_member<>candidate.member_id,false)
      or coalesce(number_key<>candidate.num,false) or coalesce(dni_key<>candidate.dni,false);
    matched:=candidate.id; student:=candidate.student_id; season:=candidate.season_id; name:=candidate.full_name; hours:=candidate.schedule_hours;
  end loop;
  if matches=0 then return jsonb_build_object('ok',true,'marked',false,'reason','not_found'); end if;
  if matches<>1 or conflict or (p_expected is not null and p_expected<>matched) then
    return jsonb_build_object('ok',true,'marked',false,'reason','identity_review');
  end if;
  if p_mark and p_expected is null and not app_private.colonia_gate_during_shift(hours,
    (now() at time zone 'America/Argentina/Buenos_Aires')::time) then
    return jsonb_build_object('ok',true,'marked',false,'reason','outside_shift');
  end if;
  if p_mark then
    insert into public.colonia_attendance(season_id,enrollment_id,student_id,day,status,operator_id,operator_name,note)
      values(season,matched,student,club_day,'presente',auth.uid(),nullif(btrim(p_operator),''),'Portería')
      on conflict (enrollment_id,day) do update set status='presente',operator_id=excluded.operator_id,
        operator_name=excluded.operator_name,note=excluded.note where colonia_attendance.status='ausente';
  end if;
  select a.status into attendance from public.colonia_attendance a where a.enrollment_id=matched and a.day=club_day;
  return jsonb_build_object('ok',true,'marked',p_mark and coalesce(attendance='presente',false),
    'status',attendance,'day',club_day,'enrollment_id',matched,'student',name);
end $$;
revoke all on function app_private.colonia_gate_attendance(uuid,text,text,date,text,boolean,uuid) from public,anon,authenticated;

create or replace function public.colonia_mark_present_from_gate(p_member_id uuid default null,p_member_number text default null,
  p_document_number text default null,p_day date default null,p_operator_name text default null)
returns jsonb language sql security definer set search_path=pg_catalog,public as $$
  select app_private.colonia_gate_attendance(p_member_id,p_member_number,p_document_number,p_day,p_operator_name,true,null)
$$;

create function public.colonia_gate_document(p_document text,p_expected uuid default null,p_day date default null,p_operator text default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if coalesce(p_document,'') !~ '^[0-9]{6,9}$' or (p_expected is not null and p_day is null) then
    raise exception 'Revisá el DNI completo y el día de la inscripción.';
  end if;
  return app_private.colonia_gate_attendance(null,null,p_document,p_day,p_operator,p_expected is not null,p_expected);
end $$;
revoke all on function public.colonia_gate_document(text,uuid,date,text) from public,anon;
grant execute on function public.colonia_gate_document(text,uuid,date,text) to authenticated;
