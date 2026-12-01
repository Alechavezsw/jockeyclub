/** Simulación de reincorporación. No toca saldos ni períodos exigibles. */

export const REINSTATEMENT_SOCIAL_CAPITAL = 70000;

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Arma la deuda social simulada a partir de meses ya identificados.
 * Un integrante con titular no suma otra cuota del mismo grupo.
 */
export function planReinstatementMonths({
  months = [],
  bajaMonth = '',
  credit = 0,
  role = 'individual',
  titularKnown = true,
  balance = 0,
  special = false,
} = {}) {
  const kept = [];
  let excluded = 0;
  let originalCapital = 0;
  let originalSurcharge = 0;
  let simulated = 0;
  let coveredByTitular = 0;

  for (const month of months) {
    if (!month?.social || !month.period) continue;
    if (bajaMonth && month.period > bajaMonth) {
      excluded += 1;
      continue;
    }
    const capital = money(month.capital);
    const surcharge = money(month.surcharge);
    originalCapital = money(originalCapital + capital);
    originalSurcharge = money(originalSurcharge + surcharge);
    if (role === 'member' && titularKnown) {
      coveredByTitular += 1;
      continue;
    }
    const complete = Boolean(month.complete);
    simulated = money(simulated + (complete ? REINSTATEMENT_SOCIAL_CAPITAL : Math.max(0, capital)));
    kept.push({
      period: month.period,
      complete,
      capital,
      evidence: 'deudas-mes',
    });
  }

  const creditAvailable = money(Math.max(0, credit));
  const creditsApplied = money(Math.min(creditAvailable, simulated));
  const simulatedTotal = money(Math.max(0, simulated - creditsApplied));
  const owed = money(Math.max(0, balance));

  let klass = 'G';
  let blockReason = '';
  if (special) {
    klass = 'F';
    blockReason = 'Convenio o situación especial.';
  } else if (role === 'non_member') {
    klass = 'E';
    blockReason = 'No socio: fuera de la cuota social.';
  } else if (role === 'member' && !titularKnown) {
    klass = 'D';
    blockReason = 'Grupo familiar sin titular verificable.';
  } else if (creditAvailable > 0.01 && simulated <= 0.01) {
    klass = 'H';
  } else if (kept.length === 0 && owed > 0.01) {
    klass = 'C';
    blockReason = 'Hay saldo y no hay meses sociales comprobados.';
  } else if (kept.length === 0) {
    klass = 'G';
  } else if (owed > 0.01 && Math.abs(originalCapital - owed) > 1) {
    klass = 'B';
    blockReason = 'Los meses comprobados no explican todo el saldo.';
  } else {
    klass = 'A';
  }

  return {
    klass,
    months: kept,
    monthCount: kept.length,
    coveredByTitular,
    excluded,
    originalCapital,
    originalSurcharge,
    simulatedCapital: simulated,
    creditsApplied,
    simulatedTotal,
    blockReason,
  };
}
