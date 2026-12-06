-- La validación original identifica a los cuatro alumnos y bloquea su familia.
-- El orden de la lista determina qué inscripción recibe la bonificación.
do $migration$
declare
  definition text:=pg_get_functiondef('public.colonia_enroll_family(uuid,text,jsonb,jsonb,uuid)'::regprocedure);
  anchor text:='  v_posted := false;';
  loop_header text:='  for v_pupil in select value from jsonb_array_elements(p_students) as pupil(value)';
  previous text;
begin
  previous:=anchor||E'\n'||loop_header||E'\n  loop';
  if strpos(definition,previous)=0 then raise exception 'Revisar el alta familiar de Colonia'; end if;
  definition:=replace(definition,'  v_count integer := 0;',E'  v_previos integer;\n  v_count integer := 0;');
  execute replace(definition,previous,$prior$  select count(*) into v_previos from public.colonia_enrollments
    where season_id=p_season_id and family_key=v_family and status<>'cancelada';
$prior$||previous||$fourth$
    v_plan:=lower(btrim(p_plan_key));
    if v_previos+jsonb_array_length(v_rows)=3 and v_plan in ('promo_3','cuota','temporada') then
      v_plan:='hermano_4';
    end if;$fourth$);
end $migration$;
