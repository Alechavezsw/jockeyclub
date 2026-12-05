-- Connect, regla general de separación de conceptos (05/12/2026).
-- La cuota social y sus recargos se cobran con su propia imputación/recibo.
-- Tenis, pileta, colonia, reservas y otros conceptos deben usar sus circuitos.
-- Una única transacción bancaria no autoriza inventar pagos ni mezclar deuda.
-- Históricos conservados sin cambiar movimientos ni recibos.
--
-- Parche idempotente por fingerprint del procedimiento vigente; falla cerrado
-- ante deriva de la definición y nunca ejecuta DML sobre socios ni cobros.
do $migration$
declare v_sql text;
  before_hash constant text := '5f33dc06ed095fbd92037c82b1e0ccb2';
  after_hash constant text := '7a74a1157c025bf5ff1d48db36377796';
  anchor constant text := $anchor$  v_today := public.club_today();$anchor$;
  guard constant text := $guard$  -- Regla general: cuotas sociales en una operación; demás prestaciones en otra.
  -- No se mezclan cuota+tenis ni se usan cobrar_cuota para Colonia/pileta/reservas.
  if jsonb_typeof(p_periodos) = 'object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope', ''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones','actividad','actividades','otros','otro') then
      raise exception 'La cuota social y las demás prestaciones deben cobrarse por separado.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric, 0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric, 0) > 0.009 then
      raise exception 'Cuota social y abono de tenis requieren recibos e imputaciones independientes.';
    end if;
    if jsonb_typeof(p_periodos->'tennisPeriodDueOns') = 'array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns') > 0
       and lower(btrim(coalesce(p_periodos->>'chargeScope', 'social'))) not in
           ('abono_tenis','addon','tenis') then
      raise exception 'No mezclar períodos de cuota social con tenis en un mismo cobro.';
    end if;
  end if;

$guard$;
begin
  select pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure)
    into strict v_sql;
  if md5(v_sql)=after_hash then
    raise notice 'registrar_cobro: separación de conceptos ya instalada';
    return;
  end if;
  if md5(v_sql)<>before_hash
    or length(v_sql)-length(replace(v_sql,anchor,''))<>length(anchor) then
    raise exception 'registrar_cobro: versión desconocida, no aplicar protección sin revisión';
  end if;
  execute replace(v_sql,anchor,guard||anchor);
  select pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure)
    into strict v_sql;
  if md5(v_sql)<>after_hash then
    raise exception 'registrar_cobro: la versión final no coincide con el procedimiento verificado';
  end if;
end
$migration$;
