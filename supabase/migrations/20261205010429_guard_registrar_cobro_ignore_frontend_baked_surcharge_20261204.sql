-- Connect / Jockey Club San Juan
-- Protección defensiva del cobro social instalada y verificada en Supabase el 05/12/2026.
-- La versión antigua confiaba en bakedSurcharge enviado por Caja y podía
-- descontar deuda no incluida en el recibo.
-- Migración idempotente y sin DML sobre socios, pagos ni asientos.
-- Si las versiones cambian, falla cerrada y exige revisar el SQL resultante.

DO $migration$
DECLARE
  current_definition text;
  previous_definition constant text := 'v_baked := coalesce(nullif(p_periodos->>''bakedSurcharge'', '''')::numeric, 0);';
  replacement_definition constant text := 'v_baked := 0; -- No se permite cancelar deuda a partir de una diferencia calculada por el frontend';
  before_hash constant text := 'f3161b8166228284cbaf0e9f109fa840';
  after_hash constant text := '5f33dc06ed095fbd92037c82b1e0ccb2';
BEGIN
  SELECT pg_get_functiondef(p.oid)
    INTO STRICT current_definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'registrar_cobro';

  -- La guarda posterior de separación también contiene esta protección.
  IF md5(current_definition) IN (after_hash, '7a74a1157c025bf5ff1d48db36377796') THEN
    RAISE NOTICE 'registrar_cobro: protección bakedSurcharge ya instalada';
    RETURN;
  END IF;
  IF md5(current_definition) <> before_hash
    OR length(current_definition) - length(replace(current_definition, previous_definition, ''))
      <> length(previous_definition) THEN
    RAISE EXCEPTION 'registrar_cobro tiene una versión no revisada; no se aplica parche';
  END IF;

  EXECUTE replace(current_definition, previous_definition, replacement_definition);
  SELECT pg_get_functiondef(p.oid)
    INTO STRICT current_definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'registrar_cobro';

  IF md5(current_definition) <> after_hash THEN
    RAISE EXCEPTION 'La función resultante difiere de la validada. Rollback.';
  END IF;
END
$migration$;
