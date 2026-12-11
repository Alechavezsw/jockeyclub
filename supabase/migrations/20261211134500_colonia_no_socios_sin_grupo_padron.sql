-- Una ficha histórica puede existir en members y ser no_socio para Colonia.
-- Sólo los socios operativos usan el grupo del padrón. Los no socios se
-- identifican por el responsable de Colonia (tutor:DNI), sin crear vínculos
-- familiares en members ni cambiar tarifas, cobros o permisos.
do $migration$
declare
  definition text:=pg_get_functiondef('public.colonia_enroll_family(uuid,text,jsonb,jsonb,uuid)'::regprocedure);
  original text:=$old$    if v_member.id is not null then
      v_kind := public.colonia_member_tariff_kind(v_member);$old$;
  corrected text:=$new$    v_kind := public.colonia_member_tariff_kind(v_member);
    if v_kind = 'socio' then$new$;
begin
  if position(corrected in definition)>0 then return; end if;
  if position(original in definition)=0
    or array_length(string_to_array(definition,original),1)<>2 then
    raise exception 'Revisar la versión del alta de Colonia antes de corregir el grupo de no socios.';
  end if;
  execute replace(definition,original,corrected);
end $migration$;
