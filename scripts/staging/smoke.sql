-- Connect LAB: SQL real con identidades inventadas. Validado y revertido el 2026-12-11.
-- Ejecutar el archivo completo, en una misma conexión, deteniéndose al primer error.
-- Requiere el schema/triggers vigentes y la migración #214 aplicada SOLO al lab.
-- El primer SELECT es de lectura. El bloque siguiente aborta si falta el marcador
-- o aparece cualquier referencia ajena al proyecto de staging autorizado.
SELECT project_ref AS connect_lab_project
FROM app_private.connect_lab_environment
WHERE project_ref = 'rkvjhezmkluimwoazpzo';

BEGIN;
SET LOCAL statement_timeout = '60s';
SET LOCAL lock_timeout = '5s';

DO $connect_lab_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app_private.connect_lab_environment
    WHERE project_ref = 'rkvjhezmkluimwoazpzo'
  ) OR EXISTS (
    SELECT 1 FROM app_private.connect_lab_environment
    WHERE project_ref IS DISTINCT FROM 'rkvjhezmkluimwoazpzo'
  ) THEN
    RAISE EXCEPTION 'Connect LAB: marcador inválido; no se permite ejecutar el smoke.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = 'da1a82d8-e7cb-4809-b39e-dc42361a717e'::uuid
      AND is_active AND role::text = 'superadmin'
  ) THEN
    RAISE EXCEPTION 'Connect LAB: falta el actor sintético superadmin autorizado.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.members WHERE member_number IN ('99992001', '99992002')) THEN
    RAISE EXCEPTION 'Connect LAB: los números reservados del smoke ya existen; no se reutilizan ni modifican.';
  END IF;
END
$connect_lab_guard$;

-- Sólo claims locales del actor ya existente; no se crean identidades ni roles.
SELECT set_config('request.jwt.claim.sub', 'da1a82d8-e7cb-4809-b39e-dc42361a717e', true),
       set_config('request.jwt.claim.role', 'authenticated', true),
       set_config('request.jwt.claims', '{"sub":"da1a82d8-e7cb-4809-b39e-dc42361a717e","role":"authenticated"}', true);

CREATE TEMP TABLE connect_lab_smoke_results (
  test text PRIMARY KEY,
  detail jsonb NOT NULL
) ON COMMIT DROP;

DO $connect_lab_smoke$
DECLARE
  v_actor constant uuid := 'da1a82d8-e7cb-4809-b39e-dc42361a717e';
  v_reinstatement uuid := gen_random_uuid();
  v_mixed uuid := gen_random_uuid();
  v_fiscal uuid;
  v_today date := public.club_today();
  v_due date := date_trunc('month', public.club_today())::date + 9;
  v_cash_account uuid;
  v_card_account uuid;
  v_income_account uuid;
  v_plans jsonb;
  v_preview jsonb;
  v_quote jsonb;
  v_quote_row jsonb;
  v_member_before jsonb;
  v_form jsonb;
  v_journal_form jsonb;
  v_first jsonb;
  v_retry jsonb;
  v_payment uuid;
  v_journal uuid;
  v_payment_snapshot jsonb;
  v_journal_snapshot jsonb;
  v_lines_snapshot jsonb;
  v_entries_snapshot jsonb;
  v_surcharge numeric;
  v_total numeric;
  v_debit numeric;
  v_credit numeric;
  v_key constant text := 'cobro:connect-lab-smoke:99992002';
  v_receipt constant text := 'CONNECT-LAB-SYNTHETIC-99992002';
  v_plan_id constant text := 'connect-lab-smoke-pos-1';
BEGIN
  IF auth.uid() IS DISTINCT FROM v_actor
    OR NOT coalesce(public.can_operate_inactive_reinstatement(), false)
    OR NOT coalesce(public.has_capability('payments.collect') OR public.has_capability('members.write'), false)
  THEN
    RAISE EXCEPTION 'Connect LAB: el actor no tiene los permisos reales de reincorporación y cobro.';
  END IF;
  IF v_today < date '2026-10-11' THEN
    RAISE EXCEPTION 'Connect LAB: la fecha del servidor no permite probar octubre vencido.';
  END IF;

  -- Los nombres de estas cuentas son parte del contrato real del resolver POS.
  -- No se renombra ninguna cuenta existente. La cuenta faltante se crea sólo
  -- dentro de esta transacción y lleva una descripción inequívoca de fixture.
  v_cash_account := public.coa_id_by_name('Caja General');
  v_income_account := public.coa_id_by_name('Cuotas Sociales');
  IF v_cash_account IS NULL OR v_income_account IS NULL THEN
    RAISE EXCEPTION 'Connect LAB: faltan las cuentas activas Caja General / Cuotas Sociales.';
  END IF;
  v_card_account := public.coa_id_by_name('Tarjetas a cobrar');
  IF v_card_account IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.chart_of_accounts WHERE code = '1.1.09') THEN
      RAISE EXCEPTION 'Connect LAB: 1.1.09 existe pero no resuelve Tarjetas a cobrar; revisar el fixture contable.';
    END IF;
    INSERT INTO public.chart_of_accounts(code, name, account_type, is_postable, is_active, description)
    VALUES ('1.1.09', 'Tarjetas a cobrar', 'asset', true, true,
      'Connect LAB synthetic: cuenta POS transitoria del smoke, sujeta a ROLLBACK')
    RETURNING id INTO v_card_account;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.chart_of_accounts
    WHERE id IN (v_cash_account, v_card_account, v_income_account) AND NOT is_postable
  ) THEN
    RAISE EXCEPTION 'Connect LAB: una cuenta del smoke no permite imputaciones.';
  END IF;

  INSERT INTO public.fiscal_periods(name, year, starts_on, ends_on)
  VALUES ('Connect LAB synthetic smoke', extract(year FROM v_today)::int,
    date_trunc('year', v_today)::date,
    (date_trunc('year', v_today) + interval '1 year' - interval '1 day')::date)
  RETURNING id INTO v_fiscal;

  SELECT value INTO v_plans FROM public.app_settings WHERE key = 'paymentPlans' FOR UPDATE;
  IF v_plans IS NULL THEN
    v_plans := '[]'::jsonb;
  ELSIF jsonb_typeof(v_plans) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Connect LAB: paymentPlans no es una lista; no se sustituye el catálogo.';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_plans) p WHERE p->>'id' = v_plan_id) THEN
    RAISE EXCEPTION 'Connect LAB: el plan sintético reservado ya existe.';
  END IF;
  INSERT INTO public.app_settings(key, value, updated_by)
  VALUES ('paymentPlans', v_plans || jsonb_build_array(jsonb_build_object(
    'id', v_plan_id, 'label', 'Connect LAB synthetic POS 1 cuota',
    'installments', 1, 'financingMode', 'issuer_keeps',
    'allowOperatorOverride', false, 'active', true)), v_actor)
  ON CONFLICT (key) DO UPDATE
    SET value = excluded.value, updated_by = excluded.updated_by, updated_at = now();

  INSERT INTO public.fee_ledger_accounts(id, name, fee_categories, source)
  VALUES ('connect-lab-smoke-social', 'Connect LAB synthetic cuotas',
    ARRAY['SOCIO FAMILIAR'], 'connect-lab-synthetic');

  INSERT INTO public.members(id, member_number, full_name, tier, status, next_due_date, meta)
  VALUES
    (v_reinstatement, '99992001', 'Connect LAB synthetic reincorporacion',
      'socio_familiar', 'inactive', date '2026-10-10', '{"connectLab":true,"synthetic":true}'),
    (v_mixed, '99992002', 'Connect LAB synthetic mixto',
      'socio_familiar', 'active', v_due, '{"connectLab":true,"synthetic":true}');

  -- El saldo nace en el libro. El trigger de members calcula la proyección;
  -- no se fuerza outstanding_balance para hacer cerrar una prueba.
  INSERT INTO public.member_dues_entries(member_id, amount, kind, source, charge_scope)
  VALUES
    (v_reinstatement, 60000, 'opening', 'opening:' || v_reinstatement, 'cuota_social'),
    (v_mixed, 70000, 'opening', 'opening:' || v_mixed, 'cuota_social');
  UPDATE public.members SET updated_at = now() WHERE id IN (v_reinstatement, v_mixed);

  INSERT INTO public.member_dues_periods(member_id, due_on, capital, capital_open, late_base)
  VALUES
    (v_reinstatement, date '2026-10-10', 60000, 60000, 60000),
    (v_mixed, v_due, 70000, 70000, 70000);
  INSERT INTO public.fee_ledger_lines(
    id, account_id, member_number, member_name, line_date,
    type_label, description, amount, collected, pending, source
  ) VALUES
    ('connect-lab-smoke:99992001:2026-10', 'connect-lab-smoke-social', '99992001',
      'Connect LAB synthetic reincorporacion', date '2026-10-10', 'CUOTA SOCIAL',
      'Connect LAB synthetic octubre completo impago', 60000, 0, 60000, 'connect-lab-synthetic'),
    ('connect-lab-smoke:99992002:mixto', 'connect-lab-smoke-social', '99992002',
      'Connect LAB synthetic mixto', v_due, 'CUOTA SOCIAL',
      'Connect LAB synthetic cuota para cobro mixto', 70000, 0, 70000, 'connect-lab-synthetic');

  IF (SELECT outstanding_balance FROM public.members WHERE id = v_reinstatement) IS DISTINCT FROM 60000::numeric
    OR (SELECT outstanding_balance FROM public.members WHERE id = v_mixed) IS DISTINCT FROM 70000::numeric
    OR (SELECT app_private.caja_current_social_tariff(m) FROM public.members m WHERE id = v_mixed) IS DISTINCT FROM 70000::numeric
  THEN
    RAISE EXCEPTION 'Connect LAB: el libro, sus triggers o la tarifa familiar vigente no coinciden con el fixture.';
  END IF;

  -- Caso 1: octubre completo a $60.000 cotiza a $70.000 sin mora (#214).
  SELECT to_jsonb(m) INTO v_member_before FROM public.members m WHERE id = v_reinstatement;
  v_preview := public.preparar_reincorporacion_familiar(v_reinstatement);
  v_quote := v_preview->'update';
  SELECT value INTO STRICT v_quote_row
  FROM jsonb_array_elements(v_quote->'rows')
  WHERE value->>'period' = '2026-10';
  IF (v_quote->>'available')::boolean IS DISTINCT FROM true
    OR (v_preview->>'balance')::numeric IS DISTINCT FROM 60000::numeric
    OR (v_quote->>'capitalTotal')::numeric IS DISTINCT FROM 70000::numeric
    OR (v_quote->>'surchargeTotal')::numeric IS DISTINCT FROM 0::numeric
    OR (v_quote->>'balanceAfter')::numeric IS DISTINCT FROM 70000::numeric
    OR (v_quote->>'adjustment')::numeric IS DISTINCT FROM 10000::numeric
    OR (v_quote_row->>'capital')::numeric IS DISTINCT FROM 70000::numeric
    OR (v_quote_row->>'surcharge')::numeric IS DISTINCT FROM 0::numeric
    OR (v_quote_row->>'total')::numeric IS DISTINCT FROM 70000::numeric
    OR v_quote_row->>'status' IS DISTINCT FROM 'full'
  THEN
    RAISE EXCEPTION 'Connect LAB: cotización de reincorporación incorrecta; revisar #214. Resultado: %', v_quote;
  END IF;
  IF (SELECT to_jsonb(m) FROM public.members m WHERE id = v_reinstatement) IS DISTINCT FROM v_member_before
    OR public.member_dues_balance(v_reinstatement) IS DISTINCT FROM 60000::numeric
    OR (SELECT count(*) FROM public.member_dues_entries WHERE member_id = v_reinstatement) <> 1
    OR (SELECT capital_open FROM public.member_dues_periods WHERE member_id = v_reinstatement AND due_on = date '2026-10-10') IS DISTINCT FROM 60000::numeric
    OR (SELECT pending FROM public.fee_ledger_lines WHERE id = 'connect-lab-smoke:99992001:2026-10') IS DISTINCT FROM 60000::numeric
    OR EXISTS (SELECT 1 FROM public.member_payments WHERE member_id = v_reinstatement)
    OR EXISTS (SELECT 1 FROM public.inactive_reinstatement_runs WHERE member_id = v_reinstatement)
    OR EXISTS (SELECT 1 FROM app_private.reinstatement_update_runs WHERE member_id = v_reinstatement)
  THEN
    RAISE EXCEPTION 'Connect LAB: la consulta de reincorporación modificó sus fuentes.';
  END IF;
  INSERT INTO connect_lab_smoke_results VALUES ('reincorporacion_octubre_70000_sin_mora',
    jsonb_build_object('memberNumber', '99992001', 'capital', 70000, 'surcharge', 0,
      'adjustment', 10000, 'previewOnly', true, 'passed', true));

  -- Caso 2: una cuota actual; efectivo $20.000 + tarjeta por el resto.
  -- La mora normal de Caja se conserva: $7.000 desde el día 11. No se
  -- confunde con la política especial sin mora de la reincorporación.
  v_surcharge := CASE WHEN v_today > v_due THEN 7000 ELSE 0 END;
  IF public.cobro_period_surcharge_open(v_mixed, v_due, 70000, 70000, v_today)
      IS DISTINCT FROM v_surcharge THEN
    RAISE EXCEPTION 'Connect LAB: la mora social vigente no coincide con el fixture.';
  END IF;
  v_total := 70000 + v_surcharge;
  v_form := jsonb_build_object(
    'method', 'mixto', 'paidAt', v_today, 'chargeScope', 'cuota_social',
    'concept', 'Connect LAB synthetic cobro mixto', 'receiptNumber', v_receipt,
    'dueOns', jsonb_build_array(v_due),
    'schedule', jsonb_build_array(jsonb_build_object('dueOn', v_due, 'capital', 70000, 'lateBase', 70000)),
    'quota', 70000, 'surcharge', v_surcharge, 'discount', 0,
    'financingBase', 70000, 'surchargeAmount', v_surcharge,
    'paymentSplits', jsonb_build_array(
      jsonb_build_object('method', 'efectivo', 'amount', 20000, 'capitalAmount', 20000, 'surchargeAmount', 0),
      jsonb_build_object('method', 'tarjeta', 'amount', 50000 + v_surcharge,
        'capitalAmount', 50000, 'surchargeAmount', v_surcharge,
        'paymentPlanId', v_plan_id, 'voucherAmount', 50000 + v_surcharge,
        'receiptParse', jsonb_build_object('amount', 50000 + v_surcharge,
          'source', 'manual', 'reference', 'Connect LAB synthetic POS 99992002'))));
  v_journal_form := jsonb_build_object('date', v_today, 'fiscalPeriodId', v_fiscal,
    'concept', 'Connect LAB synthetic asiento mixto', 'reference', v_receipt);

  -- Se llama a la RPC real. Sin stub, sin proveedor, sin Edge y sin mail.
  v_first := public.registrar_cobro_pos(v_mixed, v_total, v_form, v_key, v_journal_form);
  v_payment := (v_first#>>'{payment,id}')::uuid;
  v_journal := (v_first#>>'{journal,entry,id}')::uuid;
  IF v_payment IS NULL OR v_journal IS NULL
    OR (v_first->>'authorized')::boolean IS DISTINCT FROM true
    OR (v_first->>'idempotent')::boolean IS DISTINCT FROM false
  THEN
    RAISE EXCEPTION 'Connect LAB: la primera llamada POS no devolvió cobro y asiento autorizados.';
  END IF;
  IF (SELECT count(*) FROM public.member_payments WHERE member_id = v_mixed) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.member_payments WHERE id = v_payment
      AND member_id = v_mixed AND amount = v_total AND method = 'mixto'
      AND receipt_number = v_receipt AND recorded_by = v_actor
      AND meta->>'idempotencyKey' = v_key AND (meta->>'authorizedByServer')::boolean)
    OR (SELECT count(*) FROM public.journal_entries WHERE source_module = 'cuotas' AND source_id = v_payment) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.journal_entries WHERE id = v_journal
      AND source_module = 'cuotas' AND source_id = v_payment AND status::text = 'posted'
      AND fiscal_period_id = v_fiscal AND voided_at IS NULL AND posted_by = v_actor)
  THEN
    RAISE EXCEPTION 'Connect LAB: se esperaba un solo recibo y un solo asiento publicado del actor sintético.';
  END IF;

  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0)
  INTO v_debit, v_credit FROM public.journal_lines WHERE journal_entry_id = v_journal;
  IF v_debit IS DISTINCT FROM v_total OR v_credit IS DISTINCT FROM v_total
    OR (SELECT count(*) FROM public.journal_lines WHERE journal_entry_id = v_journal) <> 3
    OR (SELECT sum(debit) FROM public.journal_lines WHERE journal_entry_id = v_journal AND account_id = v_cash_account) IS DISTINCT FROM 20000::numeric
    OR (SELECT sum(debit) FROM public.journal_lines WHERE journal_entry_id = v_journal AND account_id = v_card_account) IS DISTINCT FROM (50000 + v_surcharge)
    OR (SELECT sum(credit) FROM public.journal_lines WHERE journal_entry_id = v_journal AND account_id = v_income_account) IS DISTINCT FROM v_total
  THEN
    RAISE EXCEPTION 'Connect LAB: el asiento no conserva el desglose efectivo/tarjeta y debe=haber.';
  END IF;
  IF (SELECT count(*) FROM public.dues_imputations WHERE payment_id = v_payment AND voided_at IS NULL) <> 1
    OR NOT EXISTS (SELECT 1 FROM public.dues_imputations WHERE payment_id = v_payment
      AND member_id = v_mixed AND due_on = v_due AND capital = 70000
      AND surcharge = v_surcharge AND capital_open = 0 AND surcharge_open = 0 AND voided_at IS NULL)
    OR (SELECT capital_open FROM public.member_dues_periods WHERE member_id = v_mixed AND due_on = v_due) IS DISTINCT FROM 0::numeric
    OR (SELECT pending FROM public.fee_ledger_lines WHERE id = 'connect-lab-smoke:99992002:mixto') IS DISTINCT FROM 0::numeric
    OR (SELECT outstanding_balance FROM public.members WHERE id = v_mixed) IS DISTINCT FROM 0::numeric
    OR public.member_dues_balance(v_mixed) IS DISTINCT FROM 0::numeric
  THEN
    RAISE EXCEPTION 'Connect LAB: el pago no cerró una sola cuota, auxiliar y saldo de libro.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.member_payments p,
      LATERAL jsonb_array_elements(p.meta->'paymentSplits') s
    WHERE p.id = v_payment AND s->>'method' = 'tarjeta'
      AND s#>>'{cardFinancing,planId}' = v_plan_id
      AND (s#>>'{cardFinancing,authorizedByServer}')::boolean
      AND (s#>>'{cardFinancing,financingAmount}')::numeric = 0
      AND (s#>>'{cardFinancing,voucherTotal}')::numeric = 50000 + v_surcharge
  ) THEN
    RAISE EXCEPTION 'Connect LAB: falta el plan POS autorizado sin financiación del tramo tarjeta.';
  END IF;

  SELECT to_jsonb(p) INTO v_payment_snapshot FROM public.member_payments p WHERE id = v_payment;
  SELECT to_jsonb(e) INTO v_journal_snapshot FROM public.journal_entries e WHERE id = v_journal;
  SELECT jsonb_agg(to_jsonb(l) ORDER BY line_order, id) INTO v_lines_snapshot
    FROM public.journal_lines l WHERE journal_entry_id = v_journal;
  SELECT jsonb_agg(to_jsonb(e) ORDER BY id) INTO v_entries_snapshot
    FROM public.member_dues_entries e WHERE member_id = v_mixed;

  -- Mismo payload y clave: devuelve las mismas identidades sin volver a imputar.
  v_retry := public.registrar_cobro_pos(v_mixed, v_total, v_form, v_key, v_journal_form);
  IF (v_retry->>'idempotent')::boolean IS DISTINCT FROM true
    OR (v_retry->>'authorized')::boolean IS DISTINCT FROM true
    OR (v_retry#>>'{payment,id}')::uuid IS DISTINCT FROM v_payment
    OR (v_retry#>>'{journal,entry,id}')::uuid IS DISTINCT FROM v_journal
    OR (SELECT count(*) FROM public.member_payments WHERE member_id = v_mixed) <> 1
    OR (SELECT count(*) FROM public.journal_entries WHERE source_module = 'cuotas' AND source_id = v_payment) <> 1
    OR (SELECT count(*) FROM public.dues_imputations WHERE payment_id = v_payment) <> 1
    OR (SELECT to_jsonb(p) FROM public.member_payments p WHERE id = v_payment) IS DISTINCT FROM v_payment_snapshot
    OR (SELECT to_jsonb(e) FROM public.journal_entries e WHERE id = v_journal) IS DISTINCT FROM v_journal_snapshot
    OR (SELECT jsonb_agg(to_jsonb(l) ORDER BY line_order, id) FROM public.journal_lines l WHERE journal_entry_id = v_journal) IS DISTINCT FROM v_lines_snapshot
    OR (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM public.member_dues_entries e WHERE member_id = v_mixed) IS DISTINCT FROM v_entries_snapshot
  THEN
    RAISE EXCEPTION 'Connect LAB: el reintento idempotente duplicó o modificó el recibo, asiento, libro o imputación.';
  END IF;
  INSERT INTO connect_lab_smoke_results VALUES ('mixto_efectivo_tarjeta_idempotente',
    jsonb_build_object('memberNumber', '99992002', 'dueOn', v_due, 'paidAt', v_today,
      'capital', 70000, 'surcharge', v_surcharge, 'cash', 20000,
      'card', 50000 + v_surcharge, 'debit', v_debit, 'credit', v_credit,
      'receipts', 1, 'journals', 1, 'imputations', 1, 'idempotentRetry', true,
      'paymentId', v_payment, 'journalId', v_journal, 'passed', true));
END
$connect_lab_smoke$;

-- Fuerza también los controles diferidos antes de mostrar resultados.
SET CONSTRAINTS ALL IMMEDIATE;
SELECT test, detail FROM connect_lab_smoke_results ORDER BY test;

-- Revierte los socios, plan temporal, auxiliar, ejercicio y cuenta creada (si faltaba),
-- además de los cobros/asientos/auditorías. Las secuencias de PostgreSQL pueden
-- consumir números aun con ROLLBACK; no se resetean contadores compartidos.
ROLLBACK;

select 'connect_lab_assertions_completed_and_rolled_back' as result;

