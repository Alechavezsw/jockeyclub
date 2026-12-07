import { todayAR } from '../../lib/arDate';

/** Exclusión de nuevas cuotas sociales: nunca borra ni condona obligaciones históricas. */
export function isSocialBillingExcluded(member, period) {
  if ((member?.meta?.socialBillingExcluded ?? member?.socialBillingExcluded) === true) return true;
  const from = member?.meta?.socialBillingResumeFrom ?? member?.socialBillingResumeFrom;
  if (from == null || from === '') return false;
  if (period === undefined) return false; // consulta de la marca temporal
  const key = period instanceof Date
    ? (Number.isNaN(period.getTime()) ? '' : todayAR(period).slice(0, 7))
    : String(period || '').slice(0, 7);
  return !/^\d{4}-(0[1-9]|1[0-2])$/.test(from)
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key) || key < from;
}

/** Incluye el retorno programado; una fecha nula de servidor es válida en recuperación. */
export function hasSocialRecoveryLifecycle(member) {
  return (member?.meta?.socialBillingExcluded ?? member?.socialBillingExcluded) === true
    || Boolean(member?.meta?.socialBillingResumeFrom ?? member?.socialBillingResumeFrom);
}
