/**
 * Contrato entre checkout y webhook: UN cobro de Mercado Pago, varios conceptos.
 * Solo valen montos explícitos y períodos determinados. No infiere tenis por el
 * importe total ni convierte un adelanto en cuota nueva.
 *
 * Los valores recibidos del navegador no se consideran autorizados hasta que
 * mp-create los coteje contra las obligaciones activas de Connect.
 */
const CENTS = 100;
const roundCents = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * CENTS) : null;
};

const dateKey = (raw) => {
  const day = String(raw || '').slice(0, 10);
  if (!/^20\d\d-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(day)) return '';
  const date = new Date(day + 'T12:00:00Z');
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day ? '' : day;
};

export const MP_COMBINED_SCOPE = 'social_tenis';
export const MP_COLONIA_ACCOUNT_SCOPE = 'cuenta_colonia';
export const MP_POOL_ACCOUNT_SCOPE = 'cuenta_pileta';
export const MP_TENNIS_SCOPE = 'abono_tenis';

/** Arma un desglose de conceptos en centavos; no recibe dos medios como dos cobros. */
export function normalizeMpCombinedCharge(input, { amount, discount = 0, creditApplied = 0, chargeScope = MP_COMBINED_SCOPE } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Falta el desglose de los conceptos de este cobro.');
  }
  const raw = Array.isArray(input.items) ? input.items : [];
  const tennisOnly = chargeScope === MP_TENNIS_SCOPE;
  const withColonia = chargeScope === MP_COLONIA_ACCOUNT_SCOPE;
  const withPool = chargeScope === MP_POOL_ACCOUNT_SCOPE;
  const hasService = withColonia || withPool;
  const poolCents = withPool ? roundCents(input.poolAmount) : 0;
  if (withPool && !(poolCents > 0)) throw new Error('Falta el importe de pileta.');
  const colonyCents = withColonia ? roundCents(input.coloniaAmount) : 0;
  if (withColonia && !(colonyCents > 0)) throw new Error('Falta el importe de Colonia.');
  if (!hasService && !tennisOnly && chargeScope !== MP_COMBINED_SCOPE) throw new Error('Alcance del pago inválido.');
  if (raw.length < (tennisOnly || hasService ? 1 : 2) || raw.length > 24) {
    throw new Error('Indicá los conceptos del cobro conjunto.');
  }
  const selected = new Map();
  let socialCents = 0, tennisCents = 0, surchargeCents = 0;
  for (const item of raw) {
    const scope = String(item?.scope || '').trim().toLowerCase();
    if (!['cuota_social', 'abono_tenis'].includes(scope)) {
      throw new Error('Concepto de cobro no habilitado para este circuito.');
    }
    const dueOn = dateKey(item.dueOn);
    const capital = roundCents(item?.capital);
    const surcharge = roundCents(item?.surcharge ?? 0);
    if (!dueOn || capital == null || capital <= 0 || surcharge == null) {
      throw new Error('Período o importe de cobro inválido.');
    }
    if (scope === 'abono_tenis' && surcharge !== 0) {
      throw new Error('El abono de tenis no admite mora de cuota social.');
    }
    const key = scope + ':' + dueOn.slice(0, 7);
    if (selected.has(key)) throw new Error('El concepto del período está repetido.');
    selected.set(key, { scope, dueOn, capital: capital / CENTS, surcharge: surcharge / CENTS });
    if (scope === 'cuota_social') {
      socialCents += capital;
      surchargeCents += surcharge;
    } else {
      tennisCents += capital;
    }
  }
  if (tennisOnly && (socialCents !== 0 || tennisCents === 0)) {
    throw new Error('El pago de tenis sólo admite abonos de tenis.');
  }
  if (!hasService && !tennisOnly && !(socialCents > 0 && tennisCents > 0)) {
    throw new Error('Este cobro conjunto requiere cuota social y abono de tenis.');
  }
  const cashCents = roundCents(amount);
  const discountCents = roundCents(discount);
  const creditCents = roundCents(creditApplied);
  if (cashCents == null || discountCents == null || creditCents == null || cashCents <= 0) {
    throw new Error('El importe del pago es inválido.');
  }
  const dueCents = socialCents + tennisCents + surchargeCents + colonyCents + poolCents;
  if (cashCents + discountCents + creditCents !== dueCents) {
    throw new Error('El cobro no coincide con el desglose de cuota social y tenis.');
  }
  if (discountCents + creditCents > socialCents + surchargeCents) {
    throw new Error('El descuento o el crédito social no puede afectar el saldo de tenis.');
  }
  const items = [...selected.values()].sort((a, b) =>
    a.dueOn.localeCompare(b.dueOn) || a.scope.localeCompare(b.scope));
  return {
    chargeScope,
    items,
    ...(withPool ? {poolAmount:poolCents / CENTS} : {}),
    ...(withColonia ? {coloniaAmount:colonyCents / CENTS} : {}),
    socialAmount: (socialCents + surchargeCents) / CENTS,
    socialCapital: socialCents / CENTS,
    socialSurcharge: surchargeCents / CENTS,
    tennisAmount: tennisCents / CENTS,
    amount: cashCents / CENTS,
    discount: discountCents / CENTS,
    creditApplied: creditCents / CENTS,
  };
}

export function isMpTennisFee(label) {
  return ['CUOTA (ABONO TENIS)', 'ABONO TENIS', 'ABONO_TENIS', 'ABONO DE TENIS']
    .includes(String(label || '').trim().toUpperCase());
}

/** Cotiza sobre el libro real del socio; jamás acepta un reparto inventado. */
export function assertMpCombinedAgainstLedger(quote, ledgerLines = []) {
  if (!quote || ![MP_COMBINED_SCOPE, MP_TENNIS_SCOPE, MP_COLONIA_ACCOUNT_SCOPE, MP_POOL_ACCOUNT_SCOPE].includes(quote.chargeScope) || !Array.isArray(quote.items)) {
    throw new Error('El desglose conjunto no está validado.');
  }
  const balances = new Map();
  for (const line of ledgerLines) {
    const period = dateKey(line?.line_date || line?.date);
    if (!period) continue;
    const label = String(line?.type_label || line?.type || '').toLowerCase();
    const scope = /(?:abono[^a-z]*tenis|\btenis\b)/.test(label)
      ? 'abono_tenis' : /(?:cuota|socio|familiar|individual|amet)/.test(label)
        ? 'cuota_social' : null;
    if (!scope) continue;
    const pending = roundCents(line?.pending);
    if (pending == null || pending <= 0) continue;
    const key = scope + ':' + period.slice(0, 7);
    balances.set(key, (balances.get(key) || 0) + pending);
  }
  for (const item of quote.items) {
    const key = item.scope + ':' + item.dueOn.slice(0, 7);
    const required = roundCents(item.capital);
    const available = balances.get(key) || 0;
    if (required > available) {
      throw new Error('La cuota o el abono cambió en Connect. Volvé a cargar el importe antes de pagar.');
    }
    balances.set(key, available - required);
  }
  return quote;
}

/** Usar solo si una intención ya tiene desglose validado en servidor. */
export function intentHasValidatedCombinedCharge(intent) {
  const meta = intent?.meta || {};
  if (String(intent?.kind || '') !== 'dues' || ![MP_COMBINED_SCOPE, MP_TENNIS_SCOPE, MP_COLONIA_ACCOUNT_SCOPE, MP_POOL_ACCOUNT_SCOPE].includes(meta.chargeScope)) return false;
  try {
    normalizeMpCombinedCharge(meta.chargeBreakdown, {
      amount: intent.amount, chargeScope: meta.chargeScope,
      discount: meta.discount || 0,
      creditApplied: meta.creditApplied || 0,
    });
    if (meta.chargeScope === MP_POOL_ACCOUNT_SCOPE &&
        (!meta.poolQuote?.people?.length || meta.poolQuote.payer !== intent.member_id ||
         roundCents(meta.poolQuote.amount) !== roundCents(meta.chargeBreakdown.poolAmount))) return false;
    if (meta.chargeScope === MP_COLONIA_ACCOUNT_SCOPE &&
        (!meta.enrollmentId || meta.accountColoniaProof?.colonia?.enrollment !== meta.enrollmentId ||
         roundCents(meta.accountColoniaProof.colonia.amount) !== roundCents(meta.chargeBreakdown.coloniaAmount))) return false;
    return meta.combinedQuoteValidated === true;
  } catch {
    return false;
  }
}

/** Un cobro social sin calendario verificable puede afectar la deuda en revisión. */
export function overlapsMpReconciliation(heldItems, requestedItems) {
  if (!Array.isArray(requestedItems) || !requestedItems.length || !Array.isArray(heldItems)) return true;
  return requestedItems.some((item) => heldItems.some((held) =>
    held.scope === item?.scope && String(held.dueOn).slice(0, 7) === String(item.dueOn).slice(0, 7)));
}
