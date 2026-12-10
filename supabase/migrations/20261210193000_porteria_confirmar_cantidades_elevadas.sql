-- El operador debe confirmar expresamente una cantidad de mil entradas o más.
-- No se interpreta un monto como cantidad ni se modifica una rendición histórica.
do $patch$
declare def text; anchor text;
begin
 def:=pg_get_functiondef('public.record_porter_shift(uuid,date,uuid,text,text,jsonb)'::regprocedure);
 if position('PORTER_LARGE_QUANTITY_REVIEW_V1' in def)>0 then return; end if;
 anchor:=$old$    if cat in ('guestWith','guestWithout') then$old$;
 if cardinality(string_to_array(def,anchor))<>2 then raise exception 'Revisar versión de rendición de portería.'; end if;
 def:=replace(def,anchor,anchor||$guard$
      -- PORTER_LARGE_QUANTITY_REVIEW_V1
      if qty>=1000 and line->'largeQuantityConfirmed' is distinct from 'true'::jsonb then
        raise exception 'Revisá la cantidad: % entradas, no pesos. Confirmá la cantidad antes de registrar.',qty using errcode='22023';
      end if;$guard$);
 execute def;
end $patch$;
notify pgrst,'reload schema';
