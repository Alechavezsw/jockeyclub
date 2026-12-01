/** Reglas de cobro y reincorporación. El backend vuelve a comprobarlas. */

const METHODS = new Set(['efectivo', 'transferencia', 'debito', 'credito', 'pos', 'mercadopago', 'mixto']);

export function reinstatementCashAccount(method) {
  if (method === 'efectivo') return 'Caja General';
  if (method === 'transferencia') return 'Banco Macro';
  if (method === 'mercadopago') return 'Mercado Pago';
  if (method === 'debito' || method === 'credito' || method === 'pos') return 'Tarjetas a cobrar';
  return '';
}

export function collectGate({
  method = '',
  verified = false,
  externalStatus = '',
  amount = 0,
  balance = 0,
} = {}) {
  const key = String(method || '').toLowerCase();
  const money = Math.round((Number(amount) || 0) * 100) / 100;
  const owed = Math.round((Number(balance) || 0) * 100) / 100;
  if (!METHODS.has(key) || key === 'mixto') {
    return { ok: false, reason: 'Elegí un medio de pago habilitado.' };
  }
  if (!(money > 0) || money > owed + 0.01) {
    return { ok: false, reason: 'El importe no puede superar el saldo social.' };
  }
  if (key === 'transferencia' && !verified) {
    return { ok: false, reason: 'La transferencia sigue pendiente de confirmación.' };
  }
  if (key === 'mercadopago' && String(externalStatus || '').toLowerCase() !== 'approved') {
    return { ok: false, reason: 'Mercado Pago no está aprobado.' };
  }
  return { ok: true, account: reinstatementCashAccount(key), income: 'Cuotas Sociales' };
}

export function reinstatementGate({
  operational = false,
  nonMember = false,
  balance = 0,
  agreementLive = false,
  hasEconomicDecision = false,
} = {}) {
  if (operational) return { ok: false, reason: 'El socio ya está operativo.' };
  if (nonMember) return { ok: false, reason: 'Un no socio no se reincorpora al circuito social.' };
  if (!hasEconomicDecision) return { ok: false, reason: 'Falta la regularización o un acuerdo vigente.' };
  const owed = Math.round((Number(balance) || 0) * 100) / 100;
  if (owed > 0.01 && !agreementLive) {
    return { ok: false, reason: 'Queda saldo social sin un acuerdo que autorice la reincorporación.' };
  }
  return { ok: true };
}

export function nextSocialDue(today, regularizedPeriods = []) {
  const day = String(today || '').slice(0, 10);
  const [yearText, monthText, dayText] = day.split('-');
  let year = Number(yearText);
  let month = Number(monthText);
  const date = Number(dayText);
  if (!year || !month) return '';
  const covered = new Set(regularizedPeriods || []);
  const key = `${yearText}-${monthText}`;
  if (date > 10 || covered.has(key)) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return `${year}-${String(month).padStart(2, '0')}-10`;
}
