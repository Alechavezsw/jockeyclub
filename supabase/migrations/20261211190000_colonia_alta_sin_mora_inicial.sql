-- Mantener la mora vigente, excepto el primer mes de altas posteriores al vencimiento.
-- Parche quirúrgico que conserva todas las reglas de imputación vigentes.
do $migration$
declare
  def text := pg_get_functiondef('app_private.colonia_open_items(uuid,date,uuid)'::regprocedure);
  anchor text := $old$and ((x->>'month')||'-10') < to_char(p_date,'YYYY-MM-DD'))$old$;
  replacement text := $new$and ((x->>'month')||'-10') < to_char(p_date,'YYYY-MM-DD')
      and not exists (select 1 from public.colonia_enrollments e
        where e.id=p_enrollment
          and to_char(e.created_at at time zone 'America/Argentina/Buenos_Aires','YYYY-MM')=x->>'month'
          and (e.created_at at time zone 'America/Argentina/Buenos_Aires')::date>((x->>'month')||'-10')::date
          and p_date>=(e.created_at at time zone 'America/Argentina/Buenos_Aires')::date
          and to_char(p_date,'YYYY-MM')=x->>'month'))$new$;
begin
  if strpos(def,replacement)>0 then return; end if;
  if (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 then
    raise exception 'No se reconoce la regla actual de vencimiento de Colonia';
  end if;
  execute replace(def,anchor,replacement);
end $migration$;
