-- Las correcciones de períodos, planes y acuerdos deben llegar también a una
-- ficha o portal que ya estén abiertos. Se conservan las políticas y permisos.
DO $publication$
DECLARE
  table_name text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RETURN;
  END IF;
  FOREACH table_name IN ARRAY ARRAY[
    'fee_ledger_lines',
    'member_dues_periods',
    'member_payment_plans',
    'member_dues_frozen_agreements',
    'member_dues_frozen_periods',
    'dues_period_adjustments'
  ] LOOP
    IF to_regclass(format('public.%I', table_name)) IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public'
          AND tablename = table_name
      ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', table_name);
    END IF;
  END LOOP;
END $publication$;
