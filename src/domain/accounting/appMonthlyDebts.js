/**
 * Deudas mes a mes con la lógica viva del portal (no el snapshot LILA).
 *
 * Parte el saldo de cuota por cada 10 impago desde el último cobro.
 * Recargo 10 % (familiar e individual) y mora desde el día 11 (después del 10).
 * Lo que no entra en esas cuotas queda sin imputar (saldo previo / otros cargos).
 */

import { money } from '../money';
import { padMember } from './accountEntries';
import {
  collectionPeriodChoices,
  duesAmountForMember,
  duesDueDayForMember,
  duesPayableForMember,
  firstUnpaidDuesDate,
  isDuesExemptMember,
  isMemberJoinFeeMonth,
  joinFeeAmountForMember,
  memberJoinMonthKey,
  monthsBehindOnDues,
  pinDuesDueDate,
  socialDuesStoredBalance,
} from '../members/dues';
import { unreconciledHistoricalBalance } from '../members/duesCollectObligations';
import {
  duesMonthLabel,
  duesMonthsPhrase,
  isJoinFeeDueOn,
  JOIN_FEE_DUE_ON,
} from '../members/duesImputations';
import { duesNoticeCalendar, duesNoticeStagesForDay } from '../members/duesNotices';
import { isFamilyDependent, memberNumberOf } from '../members/households';
import { getTierDisplayName } from '../members/tiers';
import { activeFrozenAgreement } from '../members/frozenDuesAgreement';
import { activeDuesPeriodAdjustments } from '../members/duesPeriodAdjustments';

const MAX_MONTHS = 36;
const EPS = 0.009;

function dropRemovedMonths(member, months) {
  const removed = new Set(
    activeDuesPeriodAdjustments(member)
      .filter((row) => row.action === 'remove')
      .map((row) => String(row.dueOn || '').slice(0, 7))
      .filter(Boolean),
  );
  if (!removed.size || !Array.isArray(months)) return { months: months || [], moved: 0 };
  const kept = [];
  let moved = 0;
  for (const row of months) {
    if (removed.has(String(row?.dueOn || '').slice(0, 7))) {
      moved += (Number(row.capital) || 0) + (Number(row.interest) || 0);
    } else {
      kept.push(row);
    }
  }
  return { months: kept, moved: money(moved) };
}

const MONTHS_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

function asIsoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value || '').slice(0, 10);
}

export function formatMonthlyDebtsAsOf(iso) {
  const stamp = asIsoDate(iso);
  const [y, m, d] = stamp.split('-').map(Number);
  if (!y || !m || !d) return stamp;
  return `${d} de ${MONTHS_ES[m - 1]?.toLowerCase() || ''} de ${y}`;
}

function periodFromDueOn(dueOn) {
  const stamp = asIsoDate(dueOn);
  return {
    periodKey: stamp.slice(0, 7),
    periodLabel: duesMonthLabel(stamp) || stamp,
    dueOn: stamp,
  };
}

/** La cuota del mes existe desde el día 1; no esperar al día 10 para listarla. */
function periodMonthOpened(dueOn, todayIso) {
  const dueYm = String(dueOn || '').slice(0, 7);
  const todayYm = String(todayIso || '').slice(0, 7);
  return Boolean(dueYm && todayYm && dueYm <= todayYm);
}

function shiftDue(iso, monthDelta, member) {
  const stamp = asIsoDate(iso);
  const d = new Date(`${stamp}T12:00:00`);
  if (Number.isNaN(d.getTime())) return stamp;
  d.setMonth(d.getMonth() + monthDelta);
  return pinDuesDueDate(d, member) || stamp;
}

function nextDueAfter(iso, member) {
  return shiftDue(iso, 1, member);
}

function prevDueBefore(iso, member) {
  return shiftDue(iso, -1, member);
}

function latestOccurredDue(todayIso, member) {
  const pinned = pinDuesDueDate(todayIso, member);
  if (pinned && pinned <= todayIso) return pinned;
  return prevDueBefore(todayIso, member);
}

function monthCharge(member, dueOn, { today, applyLate }) {
  const capital = money(duesAmountForMember(member, dueOn));
  if (!applyLate) return { capital, interest: 0 };
  const payable = money(duesPayableForMember(member, { paidOn: today, dueOn, on: dueOn }));
  return { capital, interest: Math.max(0, payable - capital) };
}

function indexEntriesByMember(entries = []) {
  const map = new Map();
  for (const entry of entries) {
    const nro = padMember(entry?.memberNumber || entry?.memberId);
    if (!nro) continue;
    const list = map.get(nro);
    if (list) list.push(entry);
    else map.set(nro, [entry]);
  }
  return map;
}

function linesFromEntries(entries = []) {
  const rows = [];
  for (const entry of entries) {
    if (!entry || entry.isActive === false) continue;
    const value = Number(entry.value) || 0;
    rows.push({
      id: entry.id || null,
      type: entry.typeLabel || entry.type || '—',
      description: entry.description || '',
      date: entry.date || '',
      amount: Math.abs(value),
      owed: value,
    });
  }
  return rows.toSorted((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

function memberDisplayName(member) {
  const joined = [member?.firstName, member?.lastName].filter(Boolean).join(' ').trim();
  return String(member?.name || joined || '').trim();
}

function standingLabel(member, { todayIso, monthsBehind }) {
  // Misma cifra que mora / Consultar deuda (ficha + períodos abiertos).
  const balance = socialDuesStoredBalance(member);
  if (monthsBehind <= 0 && balance <= 0) return 'Al día';
  if (monthsBehind >= 2) return 'En mora';
  const stages = duesNoticeStagesForDay(todayIso, duesDueDayForMember(member));
  if (monthsBehind === 1 && stages.includes('mora')) return 'En mora';
  if (monthsBehind === 1 && stages.includes('due')) return 'Vencida';
  if (balance > 0) return 'Con saldo';
  return 'Vencida';
}

/**
 * El saldo de ficha es capital. Cada mes del desglose es cuota entera;
 * el 10 % de mora va encima y no come meses del saldo.
 * Nunca inventa un resto (ej. $ 26.000).
 */
function takeMonth(list, member, dueOn, leftover, { today }) {
  const { capital: capitalBase, interest: interestBase } = monthCharge(member, dueOn, {
    today,
    applyLate: true,
  });
  if (capitalBase <= EPS) {
    return { leftover, status: 'zero' };
  }
  if (leftover + EPS < capitalBase) {
    return { leftover, status: 'short' };
  }
  const capital = capitalBase;
  const join = String(member?.joinDate || member?.meta?.joinDate || '').slice(0, 10);
  const due = String(dueOn || '').slice(0, 10);
  const joinedAfterDue = /^\d{4}-\d{2}-\d{2}$/.test(join) && join > due;
  const interest = (isJoinFeeDueOn(due) || (isMemberJoinFeeMonth(member, due) && joinedAfterDue))
    ? 0
    : Math.max(0, interestBase);
  const next = money(leftover - capital);
  list.push({
    ...periodFromDueOn(due),
    capital,
    interest,
  });
  return { leftover: next, status: 'ok' };
}

function monthAfterKey(yearMonth) {
  const [year, month] = String(yearMonth || '').split('-').map(Number);
  if (!year || !month) return '';
  const next = new Date(year, month, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Cuota de alta: un solo cargo, sin recargo y sin meses atrás.
 * El mes siguiente aparece cuando se liquida, no antes.
 */
function allocateJoinFee(member, remaining) {
  const periods = Array.isArray(member?.duesOpenPeriods) ? member.duesOpenPeriods : [];
  const joinKey = memberJoinMonthKey(member);
  const structured = periods.some((row) => {
    const due = String(row?.dueOn || '').slice(0, 10);
    return joinKey && due.slice(0, 7) === joinKey && due > '1900-01-10' && (Number(row?.capital) || 0) > EPS;
  });
  if (structured) return null;
  const stored = periods.find((row) => isJoinFeeDueOn(row?.dueOn) || String(row?.kind || '') === 'alta');
  let capital = stored ? money(stored.capital) : 0;
  if (!(capital > EPS)) {
    const joinKey = memberJoinMonthKey(member);
    const nextKey = String(member?.nextDueDate || '').slice(0, 7);
    if (!joinKey || nextKey !== monthAfterKey(joinKey)) return null;
    if (member?.lastPaymentDate) return null;
    const expected = joinFeeAmountForMember(member);
    if (!(expected > EPS) || Math.abs(remaining - expected) > 0.01) return null;
    capital = expected;
  }
  if (!(capital > EPS) || Math.abs(remaining - capital) > 0.01) return null;
  return {
    months: [{
      ...periodFromDueOn(JOIN_FEE_DUE_ON),
      capital,
      interest: 0,
      accumulated: capital,
    }],
    unallocated: 0,
  };
}

/**
 * Meses posteriores al acuerdo. El acuerdo no se reprecio: el excedente
 * de la ficha, si lo hay, sigue la tarifa y el recargo generales.
 */
function allocateAfterFrozen(member, agreement, excess, { today, todayIso }) {
  if (!(excess > EPS)) return { months: [], unallocated: 0 };
  const frozenDue = new Set((agreement.periods || []).map((period) => period.dueOn));
  const lastFrozen = agreement.periods[agreement.periods.length - 1]?.dueOn || '';
  let dueOn = lastFrozen ? nextDueAfter(lastFrozen, member) : '';
  let leftover = excess;
  const months = [];
  for (let i = 0; i < MAX_MONTHS && leftover > EPS; i += 1) {
    if (!dueOn || !periodMonthOpened(dueOn, todayIso)) break;
    if (frozenDue.has(dueOn)) {
      dueOn = nextDueAfter(dueOn, member);
      continue;
    }
    const taken = takeMonth(months, member, dueOn, leftover, { today });
    leftover = taken.leftover;
    if (taken.status === 'zero' || taken.status === 'short') break;
    dueOn = nextDueAfter(dueOn, member);
  }
  return { months, unallocated: Math.max(0, money(leftover)) };
}

/**
 * Excepción: un acuerdo activo reemplaza la tarifa y el 10 % solo en sus períodos.
 * Sin acuerdo, esta función no interviene.
 */
function exceptionalFrozenBreakdown(member, { remaining, today, todayIso }) {
  const agreement = activeFrozenAgreement(member);
  if (!agreement?.periods?.length) return null;
  const months = [];
  for (const period of agreement.periods) {
    if (!(period.capitalOpen > EPS)) continue;
    if (!periodMonthOpened(period.dueOn, todayIso)) continue;
    months.push({
      ...periodFromDueOn(period.dueOn),
      capital: money(period.capitalOpen),
      interest: 0,
      frozenHistorical: true,
    });
  }
  if (!months.length) return null;
  const frozenCapital = money(months.reduce((sum, row) => sum + row.capital, 0));
  const excess = money(Math.max(0, remaining - frozenCapital));
  const extra = allocateAfterFrozen(member, agreement, excess, { today, todayIso });
  const dropped = dropRemovedMonths(member, [...months, ...extra.months]);
  const all = dropped.months;
  let accumulated = 0;
  for (const row of all) {
    accumulated += (Number(row.capital) || 0) + (Number(row.interest) || 0);
    row.accumulated = money(accumulated);
  }
  return { months: all, unallocated: money(extra.unallocated + dropped.moved), frozenHistorical: true };
}

function allocateMonths(member, { remaining, firstUnpaid, lastPaymentDate, todayIso, today }) {
  let leftover = remaining;
  const current = [];
  const older = [];

  let dueOn = firstUnpaid;
  for (let i = 0; i < MAX_MONTHS && leftover > EPS; i += 1) {
    // Mes abierto desde el día 1 (no recién cuando dueOn <= hoy).
    if (!dueOn || !periodMonthOpened(dueOn, todayIso)) break;
    const taken = takeMonth(current, member, dueOn, leftover, { today });
    leftover = taken.leftover;
    if (taken.status === 'zero' || taken.status === 'short') break;
    dueOn = nextDueAfter(dueOn, member);
  }

  const lastPaidDue = pinDuesDueDate(lastPaymentDate, member);
  // Atrás desde el mes anterior al ya listado. Si current vacío y el ancla es futura
  // (next_due en diciembre = noviembre pago), no reabrir ese mes: ir al previo.
  let olderDue = lastPaidDue
    ? prevDueBefore(lastPaidDue, member)
    : (current[0]?.dueOn
      ? prevDueBefore(current[0].dueOn, member)
      : (firstUnpaid && !periodMonthOpened(firstUnpaid, todayIso)
        ? prevDueBefore(latestOccurredDue(todayIso, member), member)
        : latestOccurredDue(todayIso, member)));

  if (current.length && olderDue >= current[0].dueOn) {
    olderDue = prevDueBefore(current[0].dueOn, member);
  }

  for (let i = 0; i < MAX_MONTHS && leftover > EPS; i += 1) {
    if (!olderDue || current.length + older.length >= MAX_MONTHS) break;
    const taken = takeMonth(older, member, olderDue, leftover, { today });
    leftover = taken.leftover;
    if (taken.status === 'zero' || taken.status === 'short') break;
    olderDue = prevDueBefore(olderDue, member);
  }

  const months = [...older.reverse(), ...current];
  let accumulated = 0;
  for (const row of months) {
    accumulated += (Number(row.capital) || 0) + (Number(row.interest) || 0);
    row.accumulated = accumulated;
  }

  return { months, unallocated: Math.max(0, money(leftover)) };
}

// El auxiliar y los períodos abiertos pueden describir el mismo mes. Dos
// importes distintos necesitan conciliación antes de ofrecer un total.
function documentedMonthlyChoices(choices, todayIso) {
  const byMonth = new Map();
  const review = new Set();
  for (const row of choices) {
    if (!periodMonthOpened(row.dueOn, todayIso)) continue;
    const month = row.dueOn.slice(0, 7);
    const previous = byMonth.get(month);
    if (row.needsReview || (previous && (previous.capital !== row.capital || previous.surcharge !== row.surcharge))) {
      review.add(month);
    }
    byMonth.set(month, row);
  }
  const rows = [];
  const reviewPeriods = [];
  for (const [month, row] of byMonth) {
    if (review.has(month)) reviewPeriods.push(row.label || duesMonthLabel(row.dueOn));
    else rows.push(row);
  }
  return { rows, reviewPeriods };
}

export function appMonthlyDebtForMember(member, { today = new Date(), entries = [], documentedOnly = false } = {}) {
  if (!member) return null;
  const memberNumber = memberNumberOf(member);
  if (!memberNumber) return null;

  const todayIso = asIsoDate(today);
  // Ficha + períodos abiertos. unpaidCapital=0 no oculta deuda nueva con open periods.
  // outstanding ≤ 0 sin open periods → null (no deuda sintética por nextDue).
  const persisted = socialDuesStoredBalance(member);
  const exempt = isDuesExemptMember(member);
  if (exempt) return null;
  const monthsBehind = monthsBehindOnDues({
    lastPaymentDate: member.lastPaymentDate,
    nextDueDate: member.nextDueDate,
    today,
    member,
  });

  if (persisted <= EPS) {
    return null;
  }

  const frozenBreakdown = !documentedOnly && exceptionalFrozenBreakdown(member, {
    remaining: persisted,
    today,
    todayIso,
  });
  if (frozenBreakdown) {
    const { months, unallocated } = frozenBreakdown;
    const capital = money(months.reduce((sum, row) => sum + (Number(row.capital) || 0), 0));
    const interest = money(months.reduce((sum, row) => sum + (Number(row.interest) || 0), 0));
    const totalDebt = money(capital + interest + unallocated);
    const cal = duesNoticeCalendar(duesDueDayForMember(member));
    return {
      memberNumber,
      memberName: memberDisplayName(member),
      firstName: member.firstName || '',
      lastName: member.lastName || '',
      dni: member.documentNumber || member.dni || '',
      socialFee: getTierDisplayName(member.tier),
      sportsFee: '',
      status: member.status || 'active',
      standing: standingLabel(member, { todayIso, monthsBehind: months.length }),
      monthsBehind: months.length,
      dueDay: cal.dueDay,
      moraDay: cal.moraDay,
      totalDebt,
      capital,
      interest,
      unallocated,
      frozenHistorical: true,
      months,
      lines: linesFromEntries(entries),
      accessinId: member.memberId || memberNumber,
    };
  }

  const hasLedger = Boolean(member.feeLedgerLines?.length);
  if (hasLedger || documentedOnly) {
    const choices = collectionPeriodChoices(member, today, { chargeScope: 'social', documentedOnly });
    const held = unreconciledHistoricalBalance(member, today);
    const { rows, reviewPeriods } = documentedOnly ? documentedMonthlyChoices(choices, todayIso) : { rows: choices, reviewPeriods: [] };
    const months = dropRemovedMonths(member, rows.map((row) => ({
      ...periodFromDueOn(row.dueOn),
      periodLabel: row.label || duesMonthLabel(row.dueOn),
      partial: Boolean(row.partial),
      frozenHistorical: Boolean(row.frozenHistorical),
      label: row.label,
      capital: money(row.capital),
      interest: money(row.surcharge),
      total: money(row.payable),
      kind: row.kind,
    }))).months;
    const capital = money(months.reduce((sum, row) => sum + row.capital, 0));
    const interest = money(months.reduce((sum, row) => sum + row.interest, 0));
    const totalDebt = money(capital + interest);
    // Una ficha sin auxiliar puede contener un saldo anterior sin ningún mes documentado.
    const unallocated = !hasLedger && documentedOnly ? money(Math.max(0, persisted - capital)) : held.amount;
    if (totalDebt <= EPS && !documentedOnly) return null;
    const cal = duesNoticeCalendar(duesDueDayForMember(member));
    return {
      memberNumber,
      memberName: memberDisplayName(member),
      firstName: member.firstName || '',
      lastName: member.lastName || '',
      dni: member.documentNumber || member.dni || '',
      socialFee: getTierDisplayName(member.tier),
      sportsFee: '',
      status: member.status || 'active',
      standing: months.length ? standingLabel(member, { todayIso, monthsBehind: months.length })
        : (unallocated > EPS || reviewPeriods.length ? 'Pendiente de conciliación' : 'Sin cuota social exigible'),
      reviewPeriods,
      monthsBehind: months.length,
      dueDay: cal.dueDay,
      moraDay: cal.moraDay,
      totalDebt,
      capital,
      interest,
      unallocated,
      reconciliationHold: unallocated > EPS,
      frozenHistorical: months.some((row) => row.frozenHistorical),
      months,
      lines: linesFromEntries(entries),
      accessinId: member.memberId || memberNumber,
    };
  }

  const openRows = Array.isArray(member?.duesOpenPeriods) ? member.duesOpenPeriods : [];
  const firstOpenDue = openRows
    .map((row) => String(row?.dueOn || '').slice(0, 10))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()[0] || null;

  const firstUnpaid = firstOpenDue || firstUnpaidDuesDate({
    lastPaymentDate: member.lastPaymentDate,
    nextDueDate: member.nextDueDate,
    today,
    member,
  });

  const remaining = persisted;
  if (remaining <= EPS) return null;

  const joinFee = allocateJoinFee(member, remaining);
  const allocated = joinFee || allocateMonths(member, {
    remaining,
    firstUnpaid,
    lastPaymentDate: member.lastPaymentDate,
    todayIso,
    today,
  });
  const dropped = dropRemovedMonths(member, allocated.months);
  const months = dropped.months;
  const unallocated = money((Number(allocated.unallocated) || 0) + dropped.moved);

  const capital = months.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
  const interest = months.reduce((sum, row) => sum + (Number(row.interest) || 0), 0);
  const totalDebt = money(capital + interest + unallocated);
  if (totalDebt <= EPS) return null;

  const cal = duesNoticeCalendar(duesDueDayForMember(member));

  return {
    memberNumber,
    memberName: memberDisplayName(member),
    firstName: member.firstName || '',
    lastName: member.lastName || '',
    dni: member.documentNumber || member.dni || '',
    socialFee: getTierDisplayName(member.tier),
    sportsFee: '',
    status: member.status || 'active',
    standing: standingLabel(member, { todayIso, monthsBehind }),
    monthsBehind,
    dueDay: cal.dueDay,
    moraDay: cal.moraDay,
    totalDebt,
    capital,
    interest,
    unallocated,
    months,
    lines: linesFromEntries(entries),
    accessinId: member.memberId || memberNumber,
  };
}

/**
 * Resumen único de cuota para toda la app (portal + admin).
 * Misma fuente que Consultar deuda / PDF: capital + 10 % + meses + sin imputar.
 */
export function memberDuesStandingSummary(member, { today = new Date(), entries = [], documentedOnly = false } = {}) {
  if (!member) {
    return {
      clear: true,
      kind: 'empty',
      standing: '—',
      title: '—',
      hint: null,
      totalDebt: 0,
      capital: 0,
      interest: 0,
      unallocated: 0,
      monthsBehind: 0,
      months: [],
      monthsPhrase: '',
      billing: false,
      debt: null,
    };
  }

  if (isDuesExemptMember(member)) {
    return {
      clear: true,
      kind: 'exempt',
      standing: 'Exento',
      title: 'Exento',
      hint: 'No abona cuota social',
      totalDebt: 0,
      capital: 0,
      interest: 0,
      unallocated: 0,
      monthsBehind: 0,
      months: [],
      monthsPhrase: '',
      billing: false,
      debt: null,
    };
  }

  if (isFamilyDependent(member)) {
    return {
      clear: true,
      kind: 'dependent',
      standing: 'Grupo familiar',
      title: 'Grupo familiar',
      hint: 'La cuenta la lleva el titular',
      totalDebt: 0,
      capital: 0,
      interest: 0,
      unallocated: 0,
      monthsBehind: 0,
      months: [],
      monthsPhrase: '',
      billing: false,
      debt: null,
    };
  }

  const stored = Number(member?.outstandingBalance) || 0;
  const credit = stored < -0.01 ? money(-stored) : 0;
  const debt = appMonthlyDebtForMember(member, { today, entries, documentedOnly });
  if (!debt) {
    if (credit > 0.01) {
      return {
        clear: true,
        kind: 'credit',
        standing: 'Saldo a favor',
        title: 'Saldo a favor',
        hint: 'Se descuenta en el próximo cobro',
        totalDebt: 0,
        capital: 0,
        interest: 0,
        unallocated: 0,
        credit,
        monthsBehind: 0,
        months: [],
        monthsPhrase: '',
        billing: true,
        debt: null,
      };
    }
    return {
      clear: true,
      kind: 'clear',
      standing: 'Al día',
      title: 'Al día',
      hint: 'Sin deuda de cuota',
      totalDebt: 0,
      capital: 0,
      interest: 0,
      unallocated: 0,
      credit: 0,
      monthsBehind: 0,
      months: [],
      monthsPhrase: '',
      billing: true,
      debt: null,
    };
  }

  const monthsPhrase = duesMonthsPhrase((debt.months || []).map((row) => row.dueOn));

  return {
    clear: false,
    kind: 'debt',
    standing: debt.standing,
    title: debt.standing || 'Con deuda',
    hint: monthsPhrase || null,
    totalDebt: Number(debt.totalDebt) || 0,
    capital: Number(debt.capital) || 0,
    interest: Number(debt.interest) || 0,
    unallocated: Number(debt.unallocated) || 0,
    credit: 0,
    monthsBehind: Number(debt.monthsBehind) || 0,
    months: debt.months || [],
    monthsPhrase,
    billing: true,
    debt,
  };
}

/** Monto a mostrar: total con intereses, saldo a favor, o etiqueta Al día / exento. */
/** Cada mes con su importe: «Octubre de 2026 · $ 77.000». Sale de los meses ya hidratados. */
export function duesMonthBreakdown(months, formatCurrency) {
  if (typeof formatCurrency !== 'function') return [];
  const lines = [];
  for (const row of months || []) {
    const label = String(row?.label || '').trim() || duesMonthLabel(row?.dueOn);
    const amount = money(
      row?.total != null && row.total !== ''
        ? Number(row.total)
        : (Number(row?.capital) || 0) + (Number(row?.interest ?? row?.surcharge) || 0),
    );
    if (!label || !(amount > 0.009)) continue;
    lines.push(`${label} · ${formatCurrency(amount)}`);
  }
  return lines;
}

export function duesStandingDisplayAmount(summary, formatCurrency) {
  if (!summary) return 'Al día';
  if (summary.kind === 'credit' && Number(summary.credit) > 0.01) {
    if (typeof formatCurrency === 'function') return formatCurrency(summary.credit);
    return String(summary.credit);
  }
  if (summary.clear) return summary?.title || 'Al día';
  if (typeof formatCurrency === 'function') return formatCurrency(summary.totalDebt);
  return String(summary.totalDebt);
}

/** Texto secundario: meses + desglose capital/recargo. */
export function duesStandingDisplayHint(summary, formatCurrency, { compact = false } = {}) {
  if (!summary) return '';
  if (summary.kind === 'credit') {
    return compact ? 'A favor' : (summary.hint || 'Se descuenta en el próximo cobro');
  }
  if (summary.clear) return summary.hint || '';
  const breakdown = duesMonthBreakdown(summary.months, formatCurrency);
  if (!compact && breakdown.length) {
    const extra = [];
    if (Number(summary.unallocated) > 0 && !summary.debt?.reconciliationHold) extra.push(`sin imputar ${formatCurrency(summary.unallocated)}`);
    return [...breakdown, ...extra].join(' · ');
  }
  const parts = [];
  const monthsBehind = Number(summary.monthsBehind) || (summary.months || []).length || 0;
  if (compact) {
    if (monthsBehind > 0) {
      parts.push(monthsBehind === 1 ? '1 mes' : `${monthsBehind} meses`);
    }
  } else if (summary.monthsPhrase) {
    parts.push(summary.monthsPhrase);
  }
  if (Number(summary.interest) > 0 && typeof formatCurrency === 'function') {
    parts.push(`capital ${formatCurrency(summary.capital)} + recargo ${formatCurrency(summary.interest)}`);
  } else if (!compact && summary.hint) {
    return summary.hint;
  }
  if (Number(summary.unallocated) > 0 && !summary.debt?.reconciliationHold && typeof formatCurrency === 'function') {
    parts.push(`sin imputar ${formatCurrency(summary.unallocated)}`);
  }
  return parts.join(' · ') || summary.standing || '';
}

export function buildAppMonthlyDebts(members = [], { today = new Date(), accountEntries = [] } = {}) {
  const entriesByMember = indexEntriesByMember(accountEntries);
  const byNumber = {};
  let monthRowCount = 0;
  let lineCount = 0;
  let totalDebt = 0;

  for (const member of members) {
    const nro = memberNumberOf(member);
    const row = appMonthlyDebtForMember(member, {
      today,
      entries: nro ? (entriesByMember.get(nro) || []) : [],
    });
    if (!row) continue;
    byNumber[row.memberNumber] = row;
    monthRowCount += (row.months || []).length;
    lineCount += (row.lines || []).length;
    totalDebt += Number(row.totalDebt) || 0;
  }

  const asOf = asIsoDate(today);
  return {
    asOf,
    asOfLabel: formatMonthlyDebtsAsOf(asOf),
    memberCount: Object.keys(byNumber).length,
    monthRowCount,
    lineCount,
    totalDebt: money(totalDebt),
    byNumber,
  };
}
