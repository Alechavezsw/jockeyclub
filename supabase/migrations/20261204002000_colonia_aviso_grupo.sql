-- El mismo aviso cubría dos fallas distintas.
-- Un grupo de otro hogar no es un socio mezclado con un no socio.

do $$
declare
  v_def text := pg_get_functiondef('public.colonia_enroll_family(uuid,text,jsonb,jsonb,uuid)'::regprocedure);
  v_next text;
begin
  v_next := replace(
    v_def,
    $old$elsif v_family is distinct from v_key then
        raise exception 'Hay hermanos con distinta condición de socio. No hay tarifa para un grupo mixto.';$old$,
    $new$elsif v_family is distinct from v_key then
        raise exception 'Estos alumnos no están en el mismo grupo familiar. Anotalos por separado o corregí el grupo antes de cobrar.';$new$
  );
  v_next := replace(
    v_next,
    $old$elsif v_group_kind is distinct from v_kind then
      raise exception 'Hay hermanos con distinta condición de socio. No hay tarifa para un grupo mixto.';$old$,
    $new$elsif v_group_kind is distinct from v_kind then
      raise exception 'Hay un socio y un no socio en el mismo grupo. No hay una tarifa para eso. Anotá cada condición por separado.';$new$
  );
  if v_next = v_def then
    raise exception 'No se encontraron los avisos viejos del grupo de Colonia.';
  end if;
  execute v_next;
end $$;
