/** Saldo registrado de la cuenta; los importes de un cobro se calculan aparte. */
export function memberAccountBalance(member) {
  const value = Number(member?.outstandingBalance);
  return Number.isFinite(value) ? value : 0;
}
