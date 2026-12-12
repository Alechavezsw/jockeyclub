/** Control de cuota social para la sede y la pileta. */

import {
  openPeriodUncoveredCapital,
  duesDueDayForMember,
  duesOpenPeriodsOf,
  householdHasCommissionMember,
  isDuesExemptMember,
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
export const REINSTATEMENT_PLAN_BLOCK_REASON = 'El plan de reincorporación tiene cuotas vencidas. No ingresa hasta regularizar.';
export const REINSTATEMENT_HOLD_REASON = 'Deuda de reincorporación pendiente de conciliación';

/**
 * El adherente no tiene cuenta propia: la mora es la del titular del grupo.
 * Si el titular no está en la lista, se evalúa la ficha tal cual (no se inventa una mora).
 */
export function accountHolderOf(member, members = []) {
  if (!member) return member;
  if (!isFamilyDependent(member)) {
    if (Array.isArray(member.gateSocialPeriods)) return member;
    const fresh = members[0];
    return Array.isArray(fresh?.gateSocialPeriods) && memberNumberOf(fresh) === memberNumberOf(member) ? fresh : member;
  }
  const key = familyPrincipalOf(member);
  const holder = (members || []).find((row) => memberNumberOf(row) === key);
  return holder || member;
}

/** El servidor devuelve únicamente el capital social exigible, agrupado por mes.
 * En fichas locales, un período necesita alcance social o base social documentada.
 */
function socialPeriods(member) {
  if (Array.isArray(member?.gateSocialPeriods)) return member.gateSocialPeriods;
  const adminBudgets = new Map();
  const regBudgets = new Map();
  const periods = [];
  for (const row of [...(duesOpenPeriodsOf(member) || [])].sort((a, b) => String(a?.dueOn ?? a?.due_on).localeCompare(String(b?.dueOn ?? b?.due_on)))) {
    if (!row) continue;
    const dueOn = String(row.dueOn || row.due_on || '').slice(0, 10);
    if (row.voidedAt || !/^\d{4}-\d{2}-\d{2}$/.test(dueOn) || dueOn <= '1900-01-10') continue;
    const scope = row.chargeScope || row.charge_scope || row.scope;
    if (scope && !['cuota_social', 'social'].includes(scope)) continue;
    const open = Number(row.capitalOpen ?? row.capital_open ?? row.capital) || 0;
    const other = scope ? 0 : Math.max(0, Number(row.capital ?? open) - Number(row.lateBase ?? row.late_base ?? 0));
    const remaining = openPeriodUncoveredCapital(member, dueOn, open, { periodRow: row, adminBudgets, regBudgets });
    const capital = Math.max(0, remaining - other);
    if (capital > 0.009) periods.push({ dueOn, capital });
  }
  return periods;
}

export function accessDuesDebt(member, members = [], { today = new Date() } = {}) {
  const holder = accountHolderOf(member, members);
  const day = todayAR(today);
  const month = day.slice(0, 7);
  const exempt = !holder || isDuesExemptMember(holder) || householdHasCommissionMember(member, members)
    || householdHasCommissionMember(holder, members);
  const all = exempt ? [] : socialPeriods(holder).filter(row => row.capital > 0);
  const held = all.filter(row => row.kind === 'reinstatement_hold');
  const planOverdue = all.filter(row => row.kind === 'reinstatement_plan' && String(row.dueOn).slice(0, 10) < day);
  const periods = all.filter(row => !['reinstatement_plan', 'reinstatement_hold'].includes(row.kind)
    && row.dueOn?.slice(0, 7) <= month);
  const hasDebt = periods.some(row => row.dueOn.slice(0, 7) < month);
  const socialOwed = periods.reduce((sum, row) => sum + Number(row.capital), 0);
  const holdAmount = held.reduce((sum, row) => sum + Number(row.capital), 0);
  const owed = Math.round((socialOwed + holdAmount + planOverdue.reduce((sum, row) => sum + Number(row.capital), 0)) * 100) / 100;
  return { holder, owed, hasDebt, hasOverduePlan: planOverdue.length > 0,
    hasReinstatementHold: holdAmount > 0, currentMonthOnly: socialOwed > 0 && !hasDebt };
}

/**
 * Excepción de ingreso individual registrada por Administración en la ficha del
 * titular. No exime cuotas ni modifica la cotización de cobros. Solo se utiliza
 * con la lectura de puerta actual y para los períodos expresamente autorizados.
 */
export function individualAdmissionException(member, { today = new Date(), members = [] } = {}) {
  const day = todayAR(today);
  const holder = accountHolderOf(member, members);
  const sameHolder = member?.id && member.id === holder?.id && memberNumberOf(member) === memberNumberOf(holder);
  const linkedDependent = isFamilyDependent(member) && familyPrincipalOf(member) === memberNumberOf(holder);
  if (!member?.id || (!sameHolder && !linkedDependent) || !isOperationalMember(member, day)
    || !isOperationalMember(holder, day)
    || !Array.isArray(holder?.gateSocialPeriods) || !Array.isArray(holder?.verifiedGateAdmissionExceptions)) return false;
  const blocking = holder.gateSocialPeriods.filter(row => Number(row.capital) > 0.009
    && (row.kind === 'reinstatement_hold' || String(row.dueOn).slice(0, 10) < day));
  if (!blocking.length || blocking.some(row => !['cuota_social', 'social'].includes(row.kind))) return false;
  return holder.verifiedGateAdmissionExceptions.some(grant =>
    grant?.memberId === member.id && String(grant.memberNumber) === memberNumberOf(member)
    && grant.holderId === holder.id && !grant.revokedAt
    && /^\d{4}-\d{2}-\d{2}$/.test(grant.validFrom || '')
    && /^\d{4}-\d{2}-\d{2}$/.test(grant.validThrough || '')
    && grant.validFrom <= day && day <= grant.validThrough
    && Array.isArray(grant.periods)
    && blocking.every(row => grant.periods.some(period =>
      period.dueOn === row.dueOn && Number(period.maxCapital) >= Number(row.capital))));
}

export function hasPriorMonthDuesDebt(member, today = new Date()) {
  return accessDuesDebt(member, [], { today }).hasDebt;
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
  allowIndividualAdmissionException = false,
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
  if (debt.hasReinstatementHold) {
    return {
      blocked: true, reason: REINSTATEMENT_HOLD_REASON,
      title: 'ACCESO DENEGADO · REVISIÓN', hasDebt: true,
      owed: debt.owed, holder: debt.holder, currentMonthOnly: false, season,
    };
  }
  if (debt.hasOverduePlan) {
    return {
      blocked: true, reason: REINSTATEMENT_PLAN_BLOCK_REASON,
      title: 'ACCESO DENEGADO · PLAN VENCIDO', hasDebt: true,
      owed: debt.owed, holder: debt.holder, currentMonthOnly: false, season,
    };
  }
  if (allowIndividualAdmissionException && individualAdmissionException(member, { today: day, members })) {
    return {
      blocked: false, reason: 'Autorización individual de ingreso · deuda del titular vigente', title: '',
      hasDebt: false, owed: debt.owed, holder: debt.holder, currentMonthOnly: false,
      admissionException: true, season,
    };
  }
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
  const dueDay = duesDueDayForMember(debt.holder);
  const currentMonthOnly = debt.currentMonthOnly;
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
  return Boolean(member && holder && memberNumberOf(holder) !== memberNumberOf(member));
}

export function isCurrentMonthDuesUnpaid(member, today = new Date()) {
  const day = todayAR(today);
  const debt = accessDuesDebt(member, [], { today: day });
  return debt.hasReinstatementHold || debt.hasOverduePlan || (Number(day.slice(-2)) > duesDueDayForMember(member)
    && debt.owed > 0);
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
  if (householdHasCommissionMember(member, members) || householdHasCommissionMember(holder, members)) {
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
    reason: accessDuesDebt(holder, [], { today }).hasReinstatementHold ? REINSTATEMENT_HOLD_REASON
      : accessDuesDebt(holder, [], { today }).hasOverduePlan ? REINSTATEMENT_PLAN_BLOCK_REASON
      : dependsOnHolder(member, holder) ? SEASON_DUES_BLOCK_REASON_GROUP : SEASON_DUES_BLOCK_REASON,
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
  const debt = accessDuesDebt(member, members, { today });
  return debt.hasDebt || debt.hasReinstatementHold || debt.hasOverduePlan
    || (debt.currentMonthOnly && Number(todayAR(today).slice(-2)) > duesDueDayForMember(debt.holder));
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
    const debt = accessDuesDebt(member, members, { today });
    const planReason = debt.hasReinstatementHold ? REINSTATEMENT_HOLD_REASON
      : debt.hasOverduePlan ? REINSTATEMENT_PLAN_BLOCK_REASON : '';
    return {
      canPay: false,
      label: 'No puede pagar pileta',
      detail: planReason || (group ? 'El titular está en mora · regularizá la cuota' : 'En mora · regularizá la cuota'),
      gate: { ...gate, mora: true, ...(planReason ? { reason: planReason } : {}) },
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
