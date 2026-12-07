/** Exclusión administrativa de nuevas cuotas sociales; no es una exención de deuda histórica. */
export function isSocialBillingExcluded(member) {
  return (member?.meta?.socialBillingExcluded ?? member?.socialBillingExcluded) === true;
}
