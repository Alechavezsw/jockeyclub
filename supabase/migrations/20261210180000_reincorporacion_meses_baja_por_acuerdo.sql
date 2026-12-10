-- Los meses durante la baja NO son deuda automática. Administración puede
-- seleccionarlos expresamente como parte del acuerdo de reincorporación.
-- Sólo cambia la cotización manual. Se conservan los controles de identidad,
-- meses futuros, pagos, ajustes previos, duplicados, permisos y cierre atómico.
do $patch$
declare def text; needle text; replacement text;
begin
 def:=pg_get_functiondef('app_private.reinstatement_manual_update_quote(uuid,jsonb)'::regprocedure);
 if position('manual_after_baja_v1' in def)>0 then return; end if;
 needle:='cap numeric; included numeric; late numeric; reason text; baja date; today date:=public.club_today();';
 if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar variables de cotización manual.'; end if;
 def:=replace(def,needle,needle||' after_baja boolean;');
 needle:=$old$
   -- Se puede incluir el mes del regreso, pero no los meses intermedios de baja.
   if baja is not null and due>baja and ym<>to_char(today,'YYYY-MM') then
     raise exception 'El mes % es posterior a la baja y anterior al regreso.',ym using errcode='22023'; end if;
$old$;
 replacement:=$new$
   -- manual_after_baja_v1: excepción explícita del acuerdo, no liquidación automática.
   after_baja:=baja is not null and due>baja and ym<>to_char(today,'YYYY-MM');
   if after_baja and a->'afterBaja' is distinct from 'true'::jsonb then
     raise exception 'El mes % es posterior a la baja: debe seleccionarse por acuerdo de reincorporación.',ym using errcode='22023'; end if;
$new$;
 if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar control de meses de baja.'; end if;
 def:=replace(def,needle,replacement);
 needle:=$old$canonical:=canonical||jsonb_build_array(jsonb_build_object('period',ym,'capital',cap,'included',included,'reason',reason));$old$;
 replacement:=$new$canonical:=canonical||jsonb_build_array(jsonb_build_object('period',ym,'capital',cap,'included',included,'reason',reason)
     ||case when after_baja then jsonb_build_object('afterBaja',true) else '{}'::jsonb end);$new$;
 if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar persistencia del acuerdo.'; end if;
 def:=replace(def,needle,replacement);
 needle:=$old$'reason','Cuota agregada por Administración. '||reason,$old$;
 replacement:=$new$'reason',case when after_baja then 'Cuota por acuerdo de reincorporación (posterior a la baja). ' else 'Cuota agregada por Administración. ' end||reason,$new$;
 if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar identificación del acuerdo.'; end if;
 def:=replace(def,needle,replacement);
 execute def;
end $patch$;
notify pgrst,'reload schema';
