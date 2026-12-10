import { money } from '../money.js';
import { feeLedgerLineIsSocial, linePeriodYm } from './duesCollectObligations.js';

const EPS = 0.009;
export const REINSTATEMENT_PERIOD_HOLD_REASON = 'Este mes también tiene deuda incluida en el plan de reincorporación. Administración debe conciliar el convenio antes de cobrar este remanente.';
const isServicePeriod = row => ['abono_tenis', 'tenis', 'addon'].includes(String(row?.chargeScope || row?.charge_scope || row?.scope || '').toLowerCase());

export function activeFamilyReinstatementPlan(member) {
  const plan = member?.familyReinstatementPlan;
  return plan?.id && plan.status === 'active' && plan.memberId === member?.id
    && Number(plan.remainingFinanced) > EPS ? plan : null;
}

/** A quote projection only. It does not alter the account, payments or paid markers. */
export function ordinaryDuesMember(member) {
  const plan = activeFamilyReinstatementPlan(member);
  if (!plan || member?.familyReinstatementProjection === plan.id) return member;
  const covered = new Map();
  for (const row of plan.coveredPeriods || []) {
    const month = String(row.dueOn || '').slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      covered.set(month, money((covered.get(month) || 0) + Math.max(0, Number(row.pending) || 0)));
    }
  }
  const balance = Number.isFinite(Number(plan.accountBalance)) && plan.accountBalance != null
    ? Number(plan.accountBalance) : Number(member.outstandingBalance) || 0;
  const ordinaryBalance = money(Math.max(0, balance - Number(plan.remainingFinanced)));
  const meta = { ...(member.meta || {}) };
  const next = { ...member, meta, outstandingBalance: ordinaryBalance, familyReinstatementProjection: plan.id };
  next.reinstatementCoveredMonths = [...covered.keys()];

  // Each mirror of the same obligation gets its own allocation budget. We
  // subtract financing from each representation, never sum the mirrors.
  const projectLedger = (rows) => {
    const budget = new Map((plan.ledgerSources || []).map(source => [String(source.id), Math.max(0, Number(source.pending) || 0)]));
    return rows.map(line => {
      const pending = Math.max(0, Number(line?.pending) || 0);
      const id = String(line?.id || '');
      const available = budget.get(id) || 0;
      const used = money(Math.min(pending, available));
      if (!(used > EPS)) return line;
      budget.set(id, money(available - used));
      return { ...line, pending: money(pending - used), reinstatementFinanced: used };
    });
  };
  const projectPeriods = (rows) => {
    const budget = new Map(covered);
    return rows.map(row => {
      if (isServicePeriod(row)) return row;
      const month = String(row?.dueOn || row?.due_on || '').slice(0, 7);
      const open = Math.max(0, Number(row?.capitalOpen ?? row?.capital_open ?? row?.capital) || 0);
      const used = money(Math.min(open, budget.get(month) || 0));
      if (!(used > EPS)) return row;
      budget.set(month, money((budget.get(month) || 0) - used));
      return {
        ...row,
        capitalOpen: money(open - used),
        ...(row.lateBase != null ? { lateBase: money(Math.min(Number(row.lateBase) || 0, open - used)) } : {}),
        ...(row.late_base != null ? { late_base: money(Math.min(Number(row.late_base) || 0, open - used)) } : {}),
        ...(Object.hasOwn(row, 'capital_open') ? { capital_open: money(open - used) } : {}),
        reinstatementFinanced: used,
      };
    });
  };
  for (const target of [next, meta]) {
    if (Array.isArray(target.feeLedgerLines)) target.feeLedgerLines = projectLedger(target.feeLedgerLines);
    if (Array.isArray(target.duesOpenPeriods)) target.duesOpenPeriods = projectPeriods(target.duesOpenPeriods);
    if (Array.isArray(target.duesPeriodAdjustments)) {
      target.duesPeriodAdjustments = target.duesPeriodAdjustments.map(row => {
        if (row.action === 'remove') return row;
        const financed = covered.get(String(row.dueOn || row.due_on || '').slice(0, 7)) || 0;
        return financed > EPS ? { ...row, capital: money(Math.max(0, Number(row.capital) - financed)) } : row;
      });
    }
    if (target.frozenDuesAgreement?.periods) {
      target.frozenDuesAgreement = {
        ...target.frozenDuesAgreement,
        periods: projectPeriods(target.frozenDuesAgreement.periods),
      };
    }
    if (Array.isArray(target.duesPaymentPlan?.installments)) {
      target.duesPaymentPlan = {
        ...target.duesPaymentPlan,
        installments: target.duesPaymentPlan.installments.filter(row => !covered.has(String(row.dueOn || '').slice(0, 7))),
      };
    }
    if (Array.isArray(target.reactivateCuotas)) {
      const budget = new Map(covered);
      target.reactivateCuotas = target.reactivateCuotas.flatMap(row => {
        const month = String(row.dueOn || '').slice(0, 7);
        const capital = money(row.capital ?? row.payable);
        const used = money(Math.min(capital, budget.get(month) || 0));
        budget.set(month, money((budget.get(month) || 0) - used));
        return capital - used > EPS ? [{ ...row, capital: money(capital - used), payable: money(capital - used) }] : [];
      });
    }
    for (const key of ['unpaidCapital', 'unpaidTotal']) {
      if (target[key] != null) target[key] = money(Math.max(0, Number(target[key]) - Number(plan.remainingFinanced)));
    }
    // A stale imported cut cannot become a new charge after formalization.
    target.lilaDeudaCorte = null;
  }
  // A due-date pointer is not a second obligation for a financed month. Real
  // residual rows above remain available, including additions in that month.
  if (covered.has(String(next.nextDueDate || '').slice(0, 7))) next.nextDueDate = null;
  return next;
}

/** Preserve original financed obligations when an ordinary payment saves its remainder. */
export function retainFinancedOpenPeriods(member, ordinaryRows = []) {
  const plan = activeFamilyReinstatementPlan(member);
  if (!plan) return ordinaryRows;
  const result = ordinaryRows.map(row => ({ ...row }));
  const originals = member.duesOpenPeriods || member.meta?.duesOpenPeriods || [];
  for (const covered of plan.coveredPeriods || []) {
    const dueOn = String(covered.dueOn || '').slice(0, 10);
    const financed = money(Math.max(0, Number(covered.pending) || 0));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || !(financed > EPS)) continue;
    const original = originals.find(row => !isServicePeriod(row) && String(row.dueOn || row.due_on || '').slice(0, 7) === dueOn.slice(0, 7));
    const index = result.findIndex(row => !isServicePeriod(row) && String(row.dueOn || row.due_on || '').slice(0, 7) === dueOn.slice(0, 7));
    const row = index >= 0 ? result[index] : null;
    const sourceOpen = original
      ? Number(original.capitalOpen ?? original.capital_open ?? original.capital) || 0
      : (member.feeLedgerLines || member.meta?.feeLedgerLines || [])
        .filter(line => feeLedgerLineIsSocial(line) && linePeriodYm(line) === dueOn.slice(0, 7))
        .reduce((sum, line) => sum + Math.max(0, Number(line.pending) || 0), 0);
    // Ordinary collection cannot allocate to a month that is partly financed.
    // Keep its full recorded remainder, including the addition under review.
    const open = money(Math.max(sourceOpen, (Number(row?.capitalOpen ?? row?.capital_open ?? row?.capital) || 0) + financed));
    const preserved = {
      ...(original || {}), ...(row || {}), dueOn: row?.dueOn || original?.dueOn || dueOn,
      capital: money(Math.max(open, Number(original?.capital ?? covered.amount) || 0)),
      capitalOpen: open,
      ...(original?.capital_open != null ? { capital_open: open } : {}),
    };
    if (index >= 0) result[index] = preserved;
    else result.push(preserved);
  }
  return result.toSorted((a, b) => String(a.dueOn).localeCompare(String(b.dueOn)));
}

export function familyPlanPaymentError({ installment, amount, method, verified, reference, mpIntentId }) {
  const value = Number(amount);
  if (!installment?.id || !(Number(installment.pending) > EPS)) return 'Elegí una cuota pendiente.';
  if (!Number.isFinite(value) || value <= 0 || money(value) > money(installment.pending)) {
    return 'El importe debe ser mayor a cero y no superar el pendiente de la cuota.';
  }
  if (!['efectivo', 'transferencia', 'pos', 'mercadopago'].includes(method)) return 'Elegí el medio de pago.';
  if (method === 'mercadopago') {
    const hasIntent = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(mpIntentId || '').trim());
    return hasIntent || /^\d{3,}$/.test(String(reference || '').trim())
      ? '' : 'Ingresá el número de operación de Mercado Pago.';
  }
  if (!verified) return 'Confirmá que el pago fue recibido y verificado.';
  if (['transferencia', 'pos'].includes(method) && String(reference || '').trim().length < 3) {
    return 'Ingresá la referencia de la operación verificada.';
  }
  return '';
}
