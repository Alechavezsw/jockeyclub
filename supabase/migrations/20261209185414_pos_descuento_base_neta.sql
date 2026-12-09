-- POS: primero se descuenta la deuda; después se autoriza la financiación.
-- Conserva las imputaciones y los asientos originales por concepto. No cambia
-- pagos existentes, saldos, planes del catálogo ni las validaciones del cobrador.
-- El parche se aplica sobre la función instalada para preservar Caja/tenis.
do $migration$
declare
  def text := pg_get_functiondef('public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb)'::regprocedure);
  old_basis constant text := $old_basis$  -- 2) Bases desde imputaciones.
  select coalesce(sum(capital), 0), coalesce(sum(surcharge), 0)
    into v_imp_capital, v_imp_surcharge
  from public.dues_imputations
  where payment_id = v_payment_id;

  if v_imp_capital <= 0 and v_imp_surcharge <= 0 then
    v_imp_capital := round(coalesce(nullif(v_cobro->'payment'->'meta'->>'quota', '')::numeric, p_importe), 2);
    v_imp_surcharge := round(coalesce(nullif(v_cobro->'payment'->'meta'->>'surcharge', '')::numeric, 0), 2);
  end if;

  if nullif(p_periodos->>'financingBase', '') is not null
     or nullif(p_periodos->>'quota', '') is not null then
    v_claimed_base := round(coalesce(
      nullif(p_periodos->>'financingBase', '')::numeric,
      nullif(p_periodos->>'quota', '')::numeric
    ), 2);
    if abs(v_claimed_base - v_imp_capital) > 0.01 then
      raise exception
        'La base financiable enviada (%) no coincide con el capital imputado (%).',
        to_char(v_claimed_base, 'FM999999990.00'),
        to_char(v_imp_capital, 'FM999999990.00');
    end if;
  end if;
  if nullif(p_periodos->>'surchargeAmount', '') is not null
     or nullif(p_periodos->>'surcharge', '') is not null then
    v_claimed_surcharge := round(coalesce(
      nullif(p_periodos->>'surchargeAmount', '')::numeric,
      nullif(p_periodos->>'surcharge', '')::numeric,
      0
    ), 2);
    if abs(v_claimed_surcharge - v_imp_surcharge) > 0.01 then
      raise exception
        'La mora enviada (%) no coincide con la mora imputada (%).',
        to_char(v_claimed_surcharge, 'FM999999990.00'),
        to_char(v_imp_surcharge, 'FM999999990.00');
    end if;
  end if;

$old_basis$;
  new_basis constant text := $new_basis$  -- 2) Imputación bruta preservada; sólo el cupón usa capital y mora netos.
  select coalesce(sum(capital), 0), coalesce(sum(surcharge), 0)
    into v_imp_capital, v_imp_surcharge
  from public.dues_imputations
  where payment_id = v_payment_id and voided_at is null;

  -- Caja guarda tenis en su auxiliar y el desglose canónico del mismo pago.
  -- No volver a sumar tenis cuando el pago no tiene imputaciones sociales.
  v_other_capital := round(coalesce(
    nullif(v_existing_meta->'chargeBreakdown'->>'tennisAmount', '')::numeric, 0), 2);
  if v_imp_capital <= 0 and v_imp_surcharge <= 0 then
    v_imp_capital := round(coalesce(nullif(v_existing_meta->>'quota', '')::numeric, p_importe), 2);
    v_imp_surcharge := round(coalesce(nullif(v_existing_meta->>'surcharge', '')::numeric, 0), 2);
  elsif v_other_capital > 0 then
    v_imp_capital := round(v_imp_capital + v_other_capital, 2);
  end if;

  v_discount := round(coalesce(nullif(v_existing_meta->>'discount', '')::numeric, 0), 2);
  -- El circuito combinado aplica este crédito sobre el capital bruto. El cobro
  -- social ya devuelve su imputación efectiva: no descontar el crédito dos veces.
  v_credit := case when v_other_capital > 0 then
    round(coalesce(nullif(v_existing_meta->>'creditApplied', '')::numeric, 0), 2) else 0 end;
  if v_discount < 0 or v_credit < 0
     or v_discount + v_credit > v_imp_capital + v_imp_surcharge then
    raise exception 'El descuento y el crédito no pueden superar la deuda imputada.';
  end if;
  -- Un descuento cancela deuda pero no es dinero financiado por la tarjeta.
  -- Reduce primero el capital del cupón y, si lo supera, la mora del cupón.
  v_pos_base := greatest(0, round(v_imp_capital - v_discount - v_credit, 2));
  v_pos_surcharge := greatest(0, round(v_imp_surcharge
    - greatest(0, v_discount + v_credit - v_imp_capital), 2));
  if abs(round(p_importe, 2) - v_pos_base - v_pos_surcharge) > 0.01 then
    raise exception 'El importe POS debe coincidir con la deuda imputada menos el descuento y el crédito.';
  end if;

  if nullif(p_periodos->>'quota', '') is not null
     and abs(round((p_periodos->>'quota')::numeric, 2) - v_imp_capital) > 0.01 then
    raise exception 'La cuota enviada no coincide con el capital bruto imputado.';
  end if;
  if nullif(p_periodos->>'surcharge', '') is not null
     and abs(round((p_periodos->>'surcharge')::numeric, 2) - v_imp_surcharge) > 0.01 then
    raise exception 'La mora enviada no coincide con la mora bruta imputada.';
  end if;
  if nullif(p_periodos->>'financingBase', '') is not null
     and abs(round((p_periodos->>'financingBase')::numeric, 2) - v_pos_base) > 0.01 then
    raise exception 'La base financiable enviada no coincide con el capital neto después del descuento.';
  end if;
  if nullif(p_periodos->>'surchargeAmount', '') is not null
     and abs(round((p_periodos->>'surchargeAmount')::numeric, 2) - v_pos_surcharge) > 0.01 then
    raise exception 'La mora del cupón no coincide con la mora neta después del descuento.';
  end if;

$new_basis$;
begin
  if strpos(def, '-- POS_NET_DISCOUNT_V1') > 0 then return; end if;
  if strpos(def, old_basis) = 0
     or strpos(def, '  v_existing_meta jsonb;') = 0
     or strpos(def, '''financingBase'', v_imp_capital') = 0
     or strpos(def, 'v_split_cap_sum - v_imp_capital') = 0
     or strpos(def, 'public.assert_pos_idempotent_snapshot') = 0
     or strpos(def, 'jockey.caja_pos_autorizado') = 0
     or strpos(def, '-- Contabilización del mismo pago en dos haberes') = 0 then
    raise exception 'La versión de registrar_cobro_pos cambió: revisar antes de corregir el descuento.';
  end if;
  def := replace(def, '  v_existing_meta jsonb;', $vars$  v_existing_meta jsonb;
  -- POS_NET_DISCOUNT_V1
  v_pos_base numeric;
  v_pos_surcharge numeric;
  v_credit numeric;
  v_other_capital numeric;$vars$);
  def := replace(def, old_basis, new_basis);
  def := replace(def, '''financingBase'', v_imp_capital', '''financingBase'', v_pos_base');
  def := replace(def, '''surchargeAmount'', v_imp_surcharge', '''surchargeAmount'', v_pos_surcharge');
  def := replace(def, 'if v_imp_surcharge > 0.009 then', 'if v_pos_surcharge > 0.009 then');
  def := replace(def, 'v_split_cap_sum - v_imp_capital', 'v_split_cap_sum - v_pos_base');
  def := replace(def, 'v_split_sur_sum - v_imp_surcharge', 'v_split_sur_sum - v_pos_surcharge');
  def := replace(def, 'to_char(v_imp_capital, ''FM999999990.00'')', 'to_char(v_pos_base, ''FM999999990.00'')');
  def := replace(def, 'to_char(v_imp_surcharge, ''FM999999990.00'')', 'to_char(v_pos_surcharge, ''FM999999990.00'')');
  def := replace(def, $mixed_before$    if v_pos_surcharge > 0.009 then
      for v_split$mixed_before$, $mixed_after$    if v_pos_surcharge > 0.009 or exists (
      select 1 from jsonb_array_elements(v_splits) s
      where nullif(s->>'capitalAmount', '') is not null or nullif(s->>'surchargeAmount', '') is not null
    ) then
      for v_split$mixed_after$);
  def := replace(def, $negative_old$        if abs(v_split_cap + v_split_sur - v_split_amt) > 0.01 then$negative_old$,
    $negative_new$        if v_split_cap < 0 or v_split_sur < 0 or v_split_amt <= 0 then
          raise exception 'El capital y la mora de cada tramo deben ser no negativos y el importe positivo.';
        end if;
        if abs(v_split_cap + v_split_sur - v_split_amt) > 0.01 then$negative_new$);
  def := replace(def, '''voucherAmount'', v_auth->>''voucherTotal''',
    '''voucherAmount'', coalesce(v_auth->>''receiptVoucher'', v_auth->>''voucherTotal'')');
  def := replace(def, $meta$    'authorizedByServer', true
  ))$meta$, $meta_new$    'authorizedByServer', true,
    'financingBase', v_pos_base,
    'surchargeAmount', v_pos_surcharge
  ))$meta_new$);
  execute def;
end $migration$;

-- El comprobante real se conserva junto al cálculo, sin inventar interés extra.
-- NUMERIC conserva la tolerancia exacta de un centavo; dos centavos se rechazan.
do $migration$
declare
  def text := pg_get_functiondef('public.authorize_pos_card_financing(jsonb)'::regprocedure);
begin
  if strpos(def, '''voucherRoundingAdjustment''') > 0 then return; end if;
  if strpos(def, '  v_receipt := coalesce(v_declared, v_parsed);') = 0
     or strpos(def, '''receiptVoucher'', v_receipt,') = 0 then
    raise exception 'La autorización POS cambió: revisar antes de conservar el cupón real.';
  end if;
  def := replace(def, '  v_receipt := coalesce(v_declared, v_parsed);',
    '  v_receipt := coalesce(v_parsed, v_declared);');
  def := replace(def, '''receiptVoucher'', v_receipt,', $rounding$'receiptVoucher', v_receipt,
    'voucherRoundingAdjustment', round(coalesce(v_receipt, v_voucher) - v_voucher, 2),$rounding$);
  execute def;
end $migration$;

-- Un reintento devuelve el pago y asiento existentes; no puede cambiar el
-- descuento o la distribución que determinaron la base del cupón original.
do $migration$
declare
  def text := pg_get_functiondef('public.assert_pos_idempotent_snapshot(jsonb,numeric,uuid,jsonb)'::regprocedure);
  anchor constant text := $anchor$  -- B18: dueOns (cobroPeriods) ≡ periodDueOns persistidos.$anchor$;
begin
  if strpos(def, '-- POS_DISCOUNT_IDEMPOTENCY_V1') > 0 then return; end if;
  if strpos(def, anchor) = 0 then
    raise exception 'La guarda de idempotencia POS cambió: revisar el descuento.';
  end if;
  def := replace(def, anchor, $guard$  -- POS_DISCOUNT_IDEMPOTENCY_V1
  if round(coalesce(nullif(v_meta->>'discount', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'discount', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el descuento no coincide con el cobro original.';
  end if;
  if round(coalesce(nullif(v_meta->>'creditApplied', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'creditApplied', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el crédito no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'quota', '') is not null and nullif(v_meta->>'quota', '') is not null
     and abs((v_req->>'quota')::numeric - (v_meta->>'quota')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: el capital no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surcharge', '') is not null and nullif(v_meta->>'surcharge', '') is not null
     and abs((v_req->>'surcharge')::numeric - (v_meta->>'surcharge')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'financingBase', '') is not null
     and coalesce(nullif(v_fin->>'financingBase', ''), nullif(v_meta->>'financingBase', '')) is not null
     and abs((v_req->>'financingBase')::numeric -
       coalesce(nullif(v_fin->>'financingBase', '')::numeric, nullif(v_meta->>'financingBase', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la base financiable no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surchargeAmount', '') is not null
     and coalesce(nullif(v_fin->>'surchargeAmount', ''), nullif(v_meta->>'surchargeAmount', '')) is not null
     and abs((v_req->>'surchargeAmount')::numeric -
       coalesce(nullif(v_fin->>'surchargeAmount', '')::numeric, nullif(v_meta->>'surchargeAmount', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora del cupón no coincide con el cobro original.';
  end if;

$guard$ || anchor);
  execute def;
end $migration$;

