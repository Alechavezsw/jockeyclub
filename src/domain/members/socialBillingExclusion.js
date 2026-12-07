/** Exclusión de nuevas cuotas sociales: nunca borra ni condona obligaciones históricas. */
export function isSocialBillingExcluded(member, period) {
  if ((member?.meta?.socialBillingExcluded ?? member?.socialBillingExcluded) === true) return true;
  const from = member?.meta?.socialBillingResumeFrom ?? member?.socialBillingResumeFrom;
  if (from == null || from === '') return false;
  if (period === undefined) return false; // consulta de la marca temporal
  const key = String(period || '').slice(0, 7);
  return !/^\d{4}-(0[1-9]|1[0-2])$/.test(from)
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key) || key < from;
}
