import { money } from '../money';

/**
 * Distribución del importe real de UNA operación entre conceptos.
 * Si hay un pago parcial se imputa primero a cuota social y su recargo;
 * el remanente corresponde a tenis. Nunca crea una segunda entrada de Caja.
 */
export function allocateCombinedCharge({
  amount = 0,
  socialCapital = 0,
  socialSurcharge = 0,
  tennisCapital = 0,
} = {}) {
  const cash = money(amount);
  const social = money(socialCapital);
  const surcharge = money(socialSurcharge);
  const tennis = money(tennisCapital);
  if (![cash, social, surcharge, tennis].every((n) => Number.isFinite(n) && n >= 0)) {
    throw new Error('Los importes de cuota social y tenis deben ser válidos.');
  }
  const due = money(social + surcharge + tennis);
  if (cash > due + 0.01) {
    throw new Error('El pago supera los conceptos elegidos; el excedente debe documentarse como anticipo.');
  }
  let available = cash;
  const socialAmount = money(Math.min(available, social));
  available = money(available - socialAmount);
  const surchargeAmount = money(Math.min(available, surcharge));
  available = money(available - surchargeAmount);
  const tennisAmount = money(Math.min(available, tennis));
  available = money(available - tennisAmount);
  if (available > 0.01 || Math.abs(cash - socialAmount - surchargeAmount - tennisAmount) > 0.01) {
    throw new Error('El desglose del cobro no coincide con el ingreso.');
  }
  return {
    amount: cash,
    socialAmount,
    surchargeAmount,
    tennisAmount,
    conceptScope: socialAmount + surchargeAmount > 0.009 && tennisAmount > 0.009
      ? 'social_tenis'
      : tennisAmount > 0.009 ? 'abono_tenis' : 'social',
    pendingSocial: money(social + surcharge - socialAmount - surchargeAmount),
    pendingTennis: money(tennis - tennisAmount),
  };
}

/** Un solo comprobante; haber separado por concepto y un único debe del ingreso. */
export function combinedChargeJournalCredits({
  socialAmount = 0, surchargeAmount = 0, tennisAmount = 0,
} = {}) {
  const social = money(socialAmount + surchargeAmount);
  const tennis = money(tennisAmount);
  return [
    ...(social > 0.009 ? [{ account: 'Cuotas Sociales', type: 'credit', amount: social }] : []),
    ...(tennis > 0.009 ? [{ account: 'Abonos de Tenis', type: 'credit', amount: tennis }] : []),
  ];
}
