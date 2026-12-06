/** Control de cuota social para la sede y la pileta. */

import {
  DUES_DUE_DAY,
  DUES_AMET_DUE_DAY,
  isAmetDuesMember,
  openPeriodUncoveredCapital,
  duesAmountForMember,
  duesDueDayForMember,
  duesOpenPeriodsOf,
  householdHasCommissionMember,
  isDuesExemptMember,
  pinDuesDueDate,
  socialDuesStoredBalance,
} from '../members/dues';
import { familyPrincipalOf, isFamilyDependent, memberNumberOf } from '../members/households';
import { isOperationalMember } from '../members/operationalVisibility';
import { todayAR } from '../../lib/arDate';
import { isPoolSeasonLive } from './poolSeason';

export const SEASON_DUES_GATE_COPY = {
  lead: 'Deuda de meses anteriores: no ingresa a la sede en ningún momento del año.',
  mora: 'Todo el año, la cuota social del mes impaga bloquea el ingreso al club desde el 11 (AMET desde el 19). Al acreditarse la regularización se puede volver a pasar la credencial.',
};

export const SEASON_DUES_BLOCK_REASON = 'En mora · no abonó la cuota del mes. No ingresa hasta regularizar.';
export const SEASON_DUES_BLOCK_REASON_GROUP = 'El titular está en mora · no abonó la cuota del mes. No ingresa hasta regularizar.';
export const DUES_DEBT_BLOCK_REASON = 'Con deuda de meses anteriores. No ingresa hasta regularizar.';
export const DUES_DEBT_BLOCK_REASON_GROUP = 'El titular tiene deuda de meses anteriores. No ingresa hasta regularizar.';

/**
 * El adherente no tiene cuenta propia: la mora es la del titular del grupo.
 * Si el titular no está en la lista, se evalúa la ficha tal cual (no se inventa una mora).
 */
export function accountHolderOf(member, members = []) {
  if (!member || !isFamilyDependent(member)) return member;
  const key = familyPrincipalOf(member);
  const holder = (members || []).find((row) => memberNumberOf(row) === key);
  return holder || member;
}

/**
 * Vencimientos con capital abierto. Null si la ficha todavía no trajo los períodos.
 */
function openDueOns(member) {
  const rows = duesOpenPeriodsOf(member);
  if (!rows) return null;
  const dues = [];
  const adminBudgets = new Map();
  const regBudgets = new Map();
  let dated = false;
  const rowDate = row => String(row?.dueOn || row?.due_on || '').slice(0, 10);
  for (const row of rows.toSorted((a, b) => rowDate(a).localeCompare(rowDate(b)))) {
    if (!row || row.voidedAt) continue;
    const capital = Number(row.capitalOpen ?? row.capital_open ?? row.capital) || 0;
    if (capital <= 0.009) continue;
    const due = rowDate(row);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due <= '1900-01-10') continue;
    dated = true;
    const remaining = openPeriodUncoveredCapital(member, due, capital, { periodRow: row, adminBudgets, regBudgets });
    if (remaining > 0.01) dues.push(due);
  }
  return dated ? dues : null;
}

/**
 * True si hay un período abierto de un mes anterior.
 * Null si no hay períodos hidratados: ahí manda nextDueDate.
 */
function priorOpenMonth(member, today) {
  const dues = openDueOns(member);
  if (!dues) return null;
  const thisDue = pinDuesDueDate(asDay(today), member);
  if (!thisDue) return true;
  return dues.some((due) => due.slice(0, 7) < thisDue.slice(0, 7));
}

/**
 * True si el saldo de cuota incluye meses anteriores al corriente.
 * El mes en curso se evalúa por separado según el día de ingreso.
 * Si hay períodos abiertos, esos mandan sobre un nextDueDate viejo.
 */
function commissionHomeSkipsDues(member, members = []) {
  return householdHasCommissionMember(member, members);
}

export function hasPriorMonthDuesDebt(member, today = new Date()) {
  if (!member || isDuesExemptMember(member) || commissionHomeSkipsDues(member)) return false;
  const when = asDay(today);
  const stored = socialDuesStoredBalance(member);
  if (stored <= 0.01) return false;

  const livePrior = priorOpenMonth(member, when);
  if (livePrior != null) return livePrior;

  // pinDuesDueDate → ISO YYYY-MM-DD (string comparable).
  const thisDue = pinDuesDueDate(when, member);
  const nextDue = pinDuesDueDate(member?.nextDueDate, member);
  const monthly = duesAmountForMember(member, when);

  if (thisDue && nextDue) {
    if (nextDue < thisDue) return true;
    // nextDue = vencimiento del mes corriente → solo ese mes (aunque ya venció).
    if (nextDue === thisDue) return false;
    // nextDue a futuro: si el capital supera una cuota, hay atraso viejo mal tipiado.
    if (monthly > 0.01 && stored > monthly + 0.01) return true;
    return false;
  }

  if (monthly > 0.01) return stored > monthly + 0.01;
  return true;
}

/**
 * Deuda de cuota para carteles de acceso / asistencia.
 * Exentos = 0. Adherente = saldo del titular.
 * hasDebt = solo meses anteriores (bloquea puerta). currentMonthOnly = saldo sin meses anteriores.
 */
export function accessDuesDebt(member, members = [], { today = new Date() } = {}) {
  const holder = accountHolderOf(member, members);
  if (
    !holder
    || isDuesExemptMember(holder)
    || commissionHomeSkipsDues(member, members)
    || commissionHomeSkipsDues(holder, members)
  ) {
    return {
      holder,
      owed: 0,
      hasDebt: false,
      currentMonthOnly: false,
    };
  }
  const owed = socialDuesStoredBalance(holder);
  if (owed <= 0.01) {
    return {
      holder,
      owed: 0,
      hasDebt: false,
      currentMonthOnly: false,
    };
  }
  const prior = hasPriorMonthDuesDebt(holder, today);
  return {
    holder,
    owed,
    hasDebt: prior,
    currentMonthOnly: !prior,
  };
}

/**
 * Puerta de la sede:
 * 1) Deuda de meses anteriores → no ingresa (todo el año).
 * 2) Cuota del mes pendiente → desde el 11 (AMET, desde el 19), todo el año.
 * Exentos y saldo a favor pasan. El adherente hereda al titular.
 */
export function clubEntryGate(member, {
  today = new Date(),
  settings = {},
  members = [],
} = {}) {
  if (!member) {
    return {
      blocked: false,
      reason: '',
      title: '',
      hasDebt: false,
      owed: 0,
      holder: null,
      currentMonthOnly: false,
      season: { blocked: false, inSeason: false, mora: false, reason: '' },
    };
  }
  const day = todayAR(today);
  const debt = accessDuesDebt(member, members, { today: day });
  const season = seasonDuesGate(member, { today: day, settings, members });
  if (debt.hasDebt) {
    const group = dependsOnHolder(member, debt.holder);
    return {
      blocked: true,
      reason: group ? DUES_DEBT_BLOCK_REASON_GROUP : DUES_DEBT_BLOCK_REASON,
      title: 'ACCESO DENEGADO · DEUDA',
      hasDebt: true,
      owed: debt.owed,
      holder: debt.holder,
      currentMonthOnly: false,
      season,
    };
  }
  const dueDay = isAmetDuesMember(debt.holder) ? DUES_AMET_DUE_DAY : DUES_DUE_DAY;
  const currentMonthOnly = debt.currentMonthOnly && owesStartedMonth(debt.holder, day);
  if (currentMonthOnly && Number(day.slice(-2)) > dueDay) {
    return {
      blocked: true,
      reason: dependsOnHolder(member, debt.holder) ? SEASON_DUES_BLOCK_REASON_GROUP : SEASON_DUES_BLOCK_REASON,
      title: 'ACCESO DENEGADO · MORA',
      hasDebt: false,
      owed: debt.owed,
      holder: debt.holder,
      currentMonthOnly,
      season,
    };
  }
  return {
    blocked: false,
    reason: '',
    title: '',
    hasDebt: false,
    owed: debt.owed,
    holder: debt.holder,
    currentMonthOnly,
    season,
  };
}

function dependsOnHolder(member, holder) {
  return Boolean(member && holder && holder !== member);
}

function asDay(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const raw = String(value || '').slice(0, 10);
  const d = new Date(`${raw}T12:00:00`);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

/** Con períodos identificados manda su mes. Un vencimiento futuro no es deuda del mes. */
function owesStartedMonth(member, today) {
  const month = todayAR(today).slice(0, 7);
  const dues = openDueOns(member);
  if (dues) return dues.some(due => due.slice(0, 7) <= month);
  const nextMonth = String(member?.nextDueDate || '').slice(0, 7);
  return !nextMonth || nextMonth <= month;
}

function paidThisMonth(member, today) {
  const raw = member?.lastPaymentDate;
  if (!raw) return false;
  const paid = raw instanceof Date ? raw : new Date(String(raw).includes('T') ? raw : `${String(raw).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(paid.getTime())) return false;
  return paid.getFullYear() === today.getFullYear() && paid.getMonth() === today.getMonth();
}

/**
 * True si, pasado el día de vencimiento (el 10 → desde el 11; AMET el 18 → desde el 19),
 * el socio no cubrió la cuota de este mes. El día de vencimiento todavía puede pagar al día.
 */
export function isCurrentMonthDuesUnpaid(member, today = new Date()) {
  if (isDuesExemptMember(member) || commissionHomeSkipsDues(member)) return false;
  const when = asDay(today);
  if (when.getDate() <= duesDueDayForMember(member)) return false;
  if (duesAmountForMember(member, when) <= 0) return false;
  // Misma fuente que admin (`unpaidCapital` LILA si hay; si no, outstandingBalance).
  if (socialDuesStoredBalance(member) > 0) return true;
  if (paidThisMonth(member, when)) return false;
  const nextDue = pinDuesDueDate(member?.nextDueDate, member);
  if (!nextDue) return false;
  const thisDue = pinDuesDueDate(when, member);
  return Boolean(thisDue && nextDue <= thisDue);
}

export function seasonDuesGate(member, {
  today = new Date(),
  settings = {},
  members = [],
} = {}) {
  if (!member) {
    return { blocked: false, inSeason: false, mora: false, reason: '' };
  }
  if (settings?.seasonBlocksUnpaidDues === false) {
    return { blocked: false, inSeason: isPoolSeasonLive(today), mora: false, reason: '' };
  }
  const inSeason = isPoolSeasonLive(today);
  if (!inSeason) {
    return { blocked: false, inSeason: false, mora: false, reason: '' };
  }
  const holder = accountHolderOf(member, members);
  if (commissionHomeSkipsDues(member, members) || commissionHomeSkipsDues(holder, members)) {
    return { blocked: false, inSeason: true, mora: false, reason: '' };
  }
  const unpaid = isCurrentMonthDuesUnpaid(holder, today);
  if (!unpaid) {
    return { blocked: false, inSeason: true, mora: false, reason: '' };
  }
  return {
    blocked: true,
    inSeason: true,
    mora: true,
    reason: dependsOnHolder(member, holder) ? SEASON_DUES_BLOCK_REASON_GROUP : SEASON_DUES_BLOCK_REASON,
  };
}

/**
 * Mora de pileta (todo el año, no solo dic–mar):
 * - meses anteriores con saldo (nextDue ya pasó) → bloquea aunque sea antes del 10
 * - mes en curso → recién desde el día de vencimiento (el 10; AMET 18)
 * No marcar “en mora” solo por tener liquidada la cuota del mes que todavía no venció.
 */
export function isPiletaMora(member, { today = new Date(), settings = {}, members = [] } = {}) {
  if (!member) return false;
  if (settings?.seasonBlocksUnpaidDues === false) return false;
  const holder = accountHolderOf(member, members);
  if (isDuesExemptMember(holder) || commissionHomeSkipsDues(member, members) || commissionHomeSkipsDues(holder, members)) {
    return false;
  }
  const when = asDay(today);
  const stored = socialDuesStoredBalance(holder);
  if (stored <= 0) return isCurrentMonthDuesUnpaid(holder, today);
  const livePrior = priorOpenMonth(holder, when);
  if (livePrior === true) return true;
  if (livePrior === false) return isCurrentMonthDuesUnpaid(holder, today);
  const nextDue = pinDuesDueDate(holder?.nextDueDate, holder);
  if (!nextDue) return true;
  const thisDue = pinDuesDueDate(when, holder);
  if (thisDue && nextDue < thisDue) return true;
  return isCurrentMonthDuesUnpaid(holder, today);
}

/**
 * Si el socio puede pagar pileta: mora del 10 en adelante, hasta regularizar.
 */
export function piletaPayAccess(member, { today = new Date(), settings = {}, members = [] } = {}) {
  const gate = seasonDuesGate(member, { today, settings, members });
  if (member && !isOperationalMember(member)) {
    const status = member?.status;
    const detail = status === 'suspended'
      ? 'Suspendido'
      : status === 'inactive'
        ? 'Dado de baja'
        : 'Cuenta no habilitada';
    return { canPay: false, label: 'No puede pagar pileta', detail, gate, mora: false };
  }
  if (isPiletaMora(member, { today, settings, members })) {
    const group = dependsOnHolder(member, accountHolderOf(member, members));
    return {
      canPay: false,
      label: 'No puede pagar pileta',
      detail: group ? 'El titular está en mora · regularizá la cuota' : 'En mora · regularizá la cuota',
      gate: { ...gate, mora: true },
      mora: true,
    };
  }
  return {
    canPay: true,
    label: 'Puede pagar pileta',
    detail: gate.inSeason ? 'Temporada en curso' : 'Temporada dic–mar',
    gate,
    mora: false,
  };
}
