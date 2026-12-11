import { allocateColoniaPayments, moneyArs } from './coloniaAllocation';
export { coloniaPaymentCapital } from './coloniaAllocation';
/**
 * Interés de la cuota de Colonia.
 * El capital queda en el cargo. El 15 % corre desde diciembre: el 10 de ese mes
 * entra sin interés y desde el 11 se suma al cobrar. Noviembre no lleva 15 %.
 * La inscripción, la temporada y la cuota social no entran.
 */

import { todayISODateAR } from '../../lib/arDate';
import { coloniaPlanChargedPerPupil, inscriptionAmount, planAmountFor } from './coloniaTariffs';

export const COLONIA_CUOTA_LATE_RATE = 0.15;
export const COLONIA_CUOTA_DUE_DAY = 10;

export function coloniaPaidOnIso(paidOn = new Date()) {
  if (paidOn instanceof Date) return todayISODateAR(paidOn);
  const raw = String(paidOn || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : todayISODateAR();
}

/** Mes de la cuota que se está pagando. Antes del inicio de temporada, el primer mes. */
export function coloniaCuotaMonthKey(paidOn, season) {
  const key = coloniaPaidOnIso(paidOn).slice(0, 7);
  const activityStart = String(season?.activitiesStartOn || season?.activities_start_on || '').slice(0, 7);
  const start = season?.code==='2026-2027' || activityStart==='2026-11' ? '2026-12' : activityStart;
  if (/^\d{4}-\d{2}$/.test(start) && key < start) return start;
  return key;
}

/** Diciembre del año en que abre la temporada. Antes de eso no hay 15 %. */
export function coloniaInterestStartsOn(season) {
  const year = String(season?.activitiesStartOn || season?.activities_start_on || '2026-11-30').slice(0, 4);
  return `${/^\d{4}$/.test(year) ? year : '2026'}-12`;
}

/** Un alta posterior al vencimiento no nace en mora: tiene el resto de su primer mes. */
function coloniaEnrollmentDate(enrolledOn) {
  if (!enrolledOn) return '';
  if (enrolledOn instanceof Date || /[T ]\d{2}:/.test(String(enrolledOn))) {
    const date = new Date(enrolledOn);
    return Number.isNaN(date.getTime()) ? '' : todayISODateAR(date);
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(String(enrolledOn)) ? String(enrolledOn) : '';
}

/** El 10 entra sin interés. Desde el 11 las cuotas vencidas llevan 15 %. */
export function coloniaCuotaIsLate(monthKey, paidOn, season, enrolledOn) {
  const key = String(monthKey || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(key) || key < coloniaInterestStartsOn(season)) return false;
  const iso = coloniaPaidOnIso(paidOn);
  const due = `${key}-${String(COLONIA_CUOTA_DUE_DAY).padStart(2, '0')}`;
  const enrolled = coloniaEnrollmentDate(enrolledOn);
  if (enrolled > due && enrolled.slice(0, 7) === key && iso >= enrolled && iso.slice(0, 7) === key) return false;
  return iso > due;
}

export function coloniaCuotaInterest(capital, monthKey, paidOn, season, enrolledOn) {
  const cap = moneyArs(capital);
  if (!(cap > 0) || !coloniaCuotaIsLate(monthKey, paidOn, season, enrolledOn)) return 0;
  return moneyArs(cap * COLONIA_CUOTA_LATE_RATE);
}

/** Lo que se cobra en la inscripción: inscripción + capital del plan + interés de la cuota. */
export function quoteColoniaEnrollmentDue({
  planKey,
  memberKind,
  pupilCount = 1,
  priorPupils = 0,
  tariffs,
  paidOn,
  season,
} = {}) {
  const kids = Math.max(0, Number(pupilCount) || 0);
  const plan = String(planKey || '');
  const inscriptionEach = inscriptionAmount(tariffs);
  const listed = plan === 'hermano_4' ? 0 : moneyArs(planAmountFor(tariffs, memberKind, plan) || 0);
  const perPupil = coloniaPlanChargedPerPupil(memberKind, plan);
  const planEach = listed;
  const fourthIndex = 3 - priorPupils;
  const paidPupils = perPupil && fourthIndex >= 0 && fourthIndex < kids ? kids - 1 : kids;
  const planCapital = perPupil ? moneyArs(planEach * paidPupils) : planEach;
  const monthKey = plan === 'cuota' ? coloniaCuotaMonthKey(paidOn, season) : null;
  const interest = plan === 'cuota' ? coloniaCuotaInterest(planCapital, monthKey, paidOn, season, coloniaPaidOnIso(paidOn)) : 0;
  const inscription = moneyArs(inscriptionEach * kids);
  return {
    inscription,
    inscriptionEach: moneyArs(inscriptionEach),
    planEach,
    paidPupils,
    fourthIndex,
    perPupil,
    planCapital,
    interest,
    monthKey,
    rate: COLONIA_CUOTA_LATE_RATE,
    late: interest > 0,
    total: moneyArs(inscription + planCapital + interest),
  };
}

/** Botones de cobro alineados con el plan: la inscripción no se disfraza de otro canon. */
export function coloniaEnrollPayChoices(args = {}) {
  const quote = quoteColoniaEnrollmentDue(args);
  const planKey = String(args.planKey || '');
  const planScopeLabel = planKey === 'temporada'
    ? 'Solo temporada'
    : planKey === 'cuota'
      ? 'Solo mes'
      : planKey === 'promo_2'
        ? 'Solo promo 2 hermanos'
        : planKey === 'promo_3'
          ? 'Solo promo 3 hermanos'
          : 'Solo el plan';
  const planDue = moneyArs(quote.planCapital + quote.interest);
  const choices = [];
  if (planDue > 0) {
    choices.push({
      key: 'todo',
      label: quote.inscription > 0 ? 'Plan + inscripción' : 'Todo',
      amount: quote.total,
    });
  }
  if (quote.inscription > 0) {
    choices.push({
      key: 'inscripcion',
      label: 'Solo inscripción',
      amount: quote.inscription,
    });
  }
  if (planDue > 0 && quote.inscription > 0) {
    choices.push({
      key: 'plan',
      label: planScopeLabel,
      amount: planDue,
    });
  }
  return { ...quote, planScopeLabel, choices };
}

/**
 * Capital todavía sin cobrar. El interés no está en el saldo:
 * se calcula aparte, solo sobre la cuota, si el mes ya pasó el 10.
 */
export function quoteColoniaOpenDue({
  charges = [],
  payments = [],
  paidOn,
  season,
  planKey,
  enrolledOn,
} = {}) {
  const rows = allocateColoniaPayments({ charges, payments, includePending: true });
  let inscription = 0, cuota = 0, other = 0, interest = 0;
  const currentMonth = coloniaCuotaMonthKey(paidOn, season);
  let monthKey = currentMonth;
  for (const row of rows) {
    if (row.concept === 'colonia_inscripcion') inscription += row.open;
    else if (row.concept === 'colonia_cuota') {
      cuota += row.open;
      monthKey = row.month || currentMonth;
      if (!planKey || planKey === 'cuota') interest += coloniaCuotaInterest(row.open, monthKey, paidOn, season, enrolledOn);
    } else if (row.concept !== 'colonia_interes') other += row.open;
  }
  const capital = moneyArs(inscription + cuota + other);
  return { inscription, cuota, other, capital, interest:moneyArs(interest), payable:moneyArs(capital+interest),
    monthKey, late:interest>0, rate:COLONIA_CUOTA_LATE_RATE };
}
