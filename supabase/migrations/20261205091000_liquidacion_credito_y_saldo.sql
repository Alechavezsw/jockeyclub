-- Connect: liquidación mensual con créditos auténticos a favor.
-- Implementado/compilado en Supabase el 05/12/2026.
-- 1) Una liquidación multimesual no puede consumir el mismo saldo negativo dos veces.
--    El operador debe liquidar los meses de ese socio secuencialmente.
-- 2) unpaidCapital refleja exclusivamente member_dues_periods.capital_open.
-- No altera saldos, cuotas, pagos ni créditos ya registrados.
-- Protección de versión: falla cerrada ante cualquier otro cuerpo de función.
DO $migration$
DECLARE
  current_definition text;
  updated_definition text;
  before_hash constant text := '4faa18c6f2fa270281313498b13a7cbb';
  after_hash constant text := '3ac019da06b1ea0e0bc878b3477dc767';
  prior_summary constant text := $old$
      round(
        case when exists (
          select 1
          from app_private.member_credit_future_allocations a
          where a.member_id = m.id
            and a.status = 'consumed'
        ) then coalesce((
          select sum(dp.capital_open)
          from public.member_dues_periods dp
          where dp.member_id = m.id
            and dp.capital_open > 0
        ), 0)
        else coalesce((m.meta->>'unpaidCapital')::numeric, m.outstanding_balance, 0) + ins.amount
        end
      , 2)$old$;
  corrected_summary constant text := $new$
      round(coalesce((
        select sum(dp.capital_open)
        from public.member_dues_periods dp
        where dp.member_id = m.id
          and dp.capital_open > 0
          and dp.due_on > date '1900-01-10'
      ), 0), 2)$new$;
  anchor constant text := $anchor$  create temporary table if not exists _liq_prior_credit ($anchor$;
  new_guard constant text := $guard$  -- Proteccion: no descontar el mismo credito de dos meses en un solo lote.
  -- Liquidar mes a mes mantiene el remanente disponible para el siguiente periodo.
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end
    ) per
    join public.members m on m.member_number::text = e->>'memberId'
    where m.outstanding_balance < -0.01
      and coalesce(per->>'dueOn', '') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and coalesce((per->>'capital')::numeric, 0) > 0
    group by m.id
    having count(distinct (per->>'dueOn')::date) > 1
  ) then
    raise exception 'El socio tiene saldo a favor: liquide un mes por vez para no usar el mismo credito dos veces.';
  end if;

$guard$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO STRICT current_definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname='public' AND p.proname='apply_member_balance_deltas';

  IF md5(current_definition)=after_hash THEN
    RAISE NOTICE 'apply_member_balance_deltas: protecciones ya instaladas';
    RETURN;
  END IF;

  IF md5(current_definition)<>before_hash THEN
    RAISE EXCEPTION 'Liquidación no coincide con la versión revisada; no reemplazar';
  END IF;
  IF length(current_definition)-length(replace(current_definition,prior_summary,''))
       <> length(prior_summary)
    OR length(current_definition)-length(replace(current_definition,anchor,''))
       <> length(anchor) THEN
    RAISE EXCEPTION 'Las anclas de la función no son únicas';
  END IF;

  updated_definition := replace(current_definition,prior_summary,corrected_summary);
  updated_definition := replace(updated_definition,anchor,new_guard||anchor);
  EXECUTE updated_definition;

  SELECT pg_get_functiondef(p.oid) INTO STRICT current_definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='public' AND p.proname='apply_member_balance_deltas';

  IF md5(current_definition)<>after_hash THEN
    RAISE EXCEPTION 'Hash de liquidación diferente al aplicado y verificado en producción';
  END IF;
END
$migration$;
