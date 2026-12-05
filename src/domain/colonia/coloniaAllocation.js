import { COLONIA_CHARGE_CONCEPTS } from './coloniaConstants';

function paymentTargets(payment) {
  const raw = payment?.meta?.appliesTo ?? payment?.appliesTo ?? null;
  if (!raw) return null;
  const list = (Array.isArray(raw) ? raw : [raw])
    .map((item) => String(item || '').trim())
    .filter(Boolean);
  return list.length ? list : null;
}

function chargeMatchesTarget(row, targets) {
  if (!targets) return true;
  return targets.includes(row.concept) || (row.id && targets.includes(String(row.id)));
}

export function moneyArs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

export function isLiveColoniaCharge(charge) {
  return String(charge?.status || 'posted') !== 'void';
}

export function isConfirmedColoniaPayment(payment) {
  const status = String(payment?.status || '');
  return status === 'confirmed' || status === 'confirmado';
}

export function isInscriptionConcept(concept) {
  return String(concept || '') === 'colonia_inscripcion';
}

function applyToRows(rows, amount, accept) {
  let left = moneyArs(amount);
  for (const row of rows) {
    if (left <= 0.009) break;
    if (!accept(row) || row.open <= 0.009) continue;
    const applied = Math.min(row.open, left);
    row.paid = moneyArs(row.paid + applied);
    row.open = moneyArs(row.open - applied);
    left = moneyArs(left - applied);
  }
  return left;
}

/**
 * Imputa cobros confirmados.
 * Sin destino guardado, primero entra la inscripción y después el plan.
 * Si el operador eligió un concepto, ese cobro no paga otro.
 * El interés solo cubre el cargo de interés, nunca el capital.
 */
export function allocateColoniaPayments({ charges = [], payments = [], includePending = false } = {}) {
  const live = (charges || [])
    .filter(isLiveColoniaCharge)
    .map((charge) => ({
      id: charge.id || null,
      concept: String(charge.concept || ''),
      label: COLONIA_CHARGE_CONCEPTS[charge.concept] || charge.concept || 'Cargo',
      amount: moneyArs(charge.amount),
      paid: 0,
      open: moneyArs(charge.amount),
      month: String(charge.note || '').match(/20\d{2}-\d{2}/)?.[0] || String(charge.created_at || charge.createdAt || '').slice(0,7),
      createdAt: charge.created_at || charge.createdAt || '',
    }))
    .toSorted((a, b) => {
      const aIns = isInscriptionConcept(a.concept) ? 0 : 1;
      const bIns = isInscriptionConcept(b.concept) ? 0 : 1;
      if (aIns !== bIns) return aIns - bIns;
      return a.month.localeCompare(b.month) || String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id));
    });

  const confirmed = (payments || [])
    .filter((row) => isConfirmedColoniaPayment(row) || (includePending && row.status === 'pending'))
    .toSorted((a, b) => String(a.created_at || a.createdAt || '').localeCompare(String(b.created_at || b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));

  for (const payment of confirmed) {
    const targets = paymentTargets(payment);
    const interest = moneyArs(payment?.meta?.interestAmount ?? payment?.interestAmount ?? 0);
    const capital = coloniaPaymentCapital(payment);
    if (interest > 0) {
      applyToRows(live, interest, (row) => (
        row.concept === 'colonia_interes' && chargeMatchesTarget(row, targets)
      ));
    }
    applyToRows(live, capital, (row) => (
      row.concept !== 'colonia_interes' && chargeMatchesTarget(row, targets)
    ));
  }

  return live;
}

/** Parte del cobro que baja el saldo de capital. El interés no adelanta el mes siguiente. */
export function coloniaPaymentCapital(payment) {
  const amount = moneyArs(payment?.amount);
  const raw = payment?.meta?.interestAmount
    ?? payment?.interestAmount
    ?? payment?.interest_amount
    ?? 0;
  const interest = moneyArs(raw);
  if (!(interest > 0)) return amount;
  return moneyArs(Math.max(0, amount - Math.min(amount, interest)));
}
