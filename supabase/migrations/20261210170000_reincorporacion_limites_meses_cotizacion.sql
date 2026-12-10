-- Exponer los mismos límites de fecha que ya usa el RPC de cotización.
-- No altera la regla de baja, los importes, las cuentas ni los permisos.
do $patch$
declare def text; needle text;
begin
 def:=pg_get_functiondef('public.preparar_reincorporacion_familiar(uuid)'::regprocedure);
 if position('''manualMonthLimits''' in def)=0 then
   needle:='''update'',update_quote,';
   if cardinality(string_to_array(def,needle))<>2 then
     raise exception 'Revisar contrato de preparación de reincorporación.';
   end if;
   def:=replace(def,needle,$body$
   'manualMonthLimits',jsonb_build_object('today',public.club_today(),
     'baja',public.member_calendar_date(m.meta->>'bajaFecha')),
   'update',update_quote,$body$);
   execute def;
 end if;
end $patch$;
notify pgrst,'reload schema';
