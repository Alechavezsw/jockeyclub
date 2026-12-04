/**
 * Plan de pagos de la ficha.
 * Cada cuota queda a su precio. El saldo a favor se descuenta al mostrar y al cobrar.
 * Un cobro baja solo las cuotas que imputa. Las que no entran siguen abiertas.
 */

import { money } from '../money.js';

const EPS = 0.009;

function dueStamp(value) {
  const due = String(value || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : '';
}

function installmentFromRaw(raw) {
  const dueOn = dueStamp(raw?.dueOn || raw?.due_on);
  if (!dueOn) return null;
  const capital = money(raw.capital);
  const surcharge = money(raw.surcharge);
  const payable = money(raw.payable > EPS ? raw.payable : capital + surcharge);
  const paid = money(Math.max(0, Math.min(payable, Number(raw.paid) || 0)));
  if (!(payable > EPS) && !(paid > EPS)) return null;
  const linked = raw.linkedToDues !== false && raw.linked_to_dues !== false;
  return {
    dueOn,
    label: String(raw.label || dueOn),
    capital,
    surcharge,
    payable,
    paid,
    linkedToDues: linked,
  };
}

export function paymentPlanFromRow(row) {
  if (!row || typeof row !== 'object') return null;
  const installments = (Array.isArray(row.installments) ? row.installments : [])
    .map(installmentFromRaw)
    .filter(Boolean)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  if (!installments.length && row.status !== 'closed') return null;
  const status = String(row.status || 'active') === 'closed' ? 'closed' : 'active';
  const origin = String(row.origin || 'connect') === 'previo' ? 'previo' : 'connect';
  return {
    memberId: row.memberId || row.member_id || null,
    status,
    origin,
    note: String(row.note || ''),
    installments,
    updatedAt: row.updatedAt || row.updated_at || null,
  };
}

/**
 * Cada cuota lleva el importe que se escribió.
 * Si está vinculada, ese importe reemplaza la tarifa de esa cuota social.
 * El 10 % no se suma solo: entra nada más si ya está dentro del importe.
 */
export function draftPaymentPlan(rows, { origin = 'connect' } = {}) {
  const installments = (Array.isArray(rows) ? rows : [])
    .map((row) => {
      const amount = money(row?.amount ?? row?.payable ?? row?.capital);
      return installmentFromRaw({
        dueOn: row?.dueOn,
        label: row?.label,
        capital: amount,
        surcharge: 0,
        payable: amount,
        paid: row?.paid || 0,
        linkedToDues: row?.linkedToDues !== false,
      });
    })
    .filter(Boolean);
  if (!installments.length) return null;
  const kept = origin === 'previo' ? 'previo' : 'connect';
  return {
    status: 'active',
    origin: kept,
    note: kept === 'previo'
      ? 'Plan vigente antes de Connect. Las tarifas son las que se cargaron.'
      : 'Plan con tarifas cargadas a mano.',
    installments,
  };
}

export function installmentOpen(row) {
  return money(Math.max(0, (Number(row?.payable) || 0) - (Number(row?.paid) || 0)));
}

/**
 * El saldo a favor cubre primero las cuotas más viejas.
 * No las marca pagas: eso lo hace el cobro.
 */
export function applyCreditToPlan(plan, credit = 0) {
  let left = money(Math.max(0, Number(credit) || 0));
  const rows = (plan?.installments || []).map((row) => {
    const open = installmentOpen(row);
    const fromCredit = money(Math.min(left, open));
    left = money(left - fromCredit);
    return {
      ...row,
      open,
      fromCredit,
      cash: money(open - fromCredit),
    };
  });
  const gross = money(rows.reduce((sum, row) => sum + row.open, 0));
  const creditUsed = money(rows.reduce((sum, row) => sum + row.fromCredit, 0));
  return {
    rows,
    gross,
    creditUsed,
    cash: money(gross - creditUsed),
  };
}

function planChoice(hit, existing) {
  const open = installmentOpen(hit);
  if (!(open > EPS)) return null;
  let paidLeft = money(hit.paid);
  const capital = money(Math.max(0, hit.capital - Math.min(paidLeft, hit.capital)));
  paidLeft = money(Math.max(0, paidLeft - hit.capital));
  const surcharge = money(Math.max(0, hit.surcharge - Math.min(paidLeft, hit.surcharge)));
  return {
    ...(existing || {}),
    dueOn: hit.dueOn,
    label: hit.label || existing?.label || hit.dueOn,
    capital,
    surcharge,
    payable: open,
    lateBase: capital,
    source: 'plan',
  };
}

/**
 * Si la ficha tiene plan, el cobro usa el importe que queda en cada cuota del plan.
 * Una cuota ya saldada en el plan no se vuelve a ofrecer.
 * El abono de tenis no se toca.
 */
export function applyMemberPaymentPlan(member, rows) {
  const plan = paymentPlanFromRow(member?.duesPaymentPlan);
  if (!plan || plan.status !== 'active') return rows || [];
  const byDue = new Map(
    plan.installments
      .filter((row) => row.linkedToDues !== false)
      .map((row) => [row.dueOn, row]),
  );
  const next = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.chargeScope === 'abono_tenis') {
      next.push(row);
      continue;
    }
    const hit = byDue.get(dueStamp(row?.dueOn));
    if (!hit) {
      next.push(row);
      continue;
    }
    const priced = planChoice(hit, row);
    if (priced) next.push(priced);
  }
  return next;
}

/** Cuotas del plan que este cobro cubre por completo. Sirve cuando el pago ya se acreditó. */
export function planImputationsForDueOns(plan, dueOns) {
  const wanted = new Set((Array.isArray(dueOns) ? dueOns : []).map(dueStamp).filter(Boolean));
  return (plan?.installments || []).flatMap((row) => {
    if (!wanted.has(row.dueOn)) return [];
    const open = installmentOpen(row);
    if (!(open > EPS)) return [];
    return [{ dueOn: row.dueOn, capital: open, surcharge: 0 }];
  });
}

/** Baja solo las cuotas imputadas en el cobro. Un pago parcial deja el resto. */
export function settlePaymentPlan(plan, imputations = []) {
  if (!plan) return null;
  const next = (plan.installments || []).map((row) => ({ ...row }));
  for (const hit of Array.isArray(imputations) ? imputations : []) {
    const dueOn = dueStamp(hit?.dueOn || hit?.due_on);
    const add = money((Number(hit?.capital) || 0) + (Number(hit?.surcharge) || 0));
    if (!dueOn || !(add > EPS)) continue;
    const item = next.find((row) => row.dueOn === dueOn && row.linkedToDues !== false);
    if (!item) continue;
    const room = installmentOpen(item);
    if (!(room > EPS)) continue;
    item.paid = money(item.paid + Math.min(room, add));
  }
  const open = next.some((row) => installmentOpen(row) > EPS);
  return {
    ...plan,
    installments: next,
    status: open ? 'active' : 'closed',
  };
}
