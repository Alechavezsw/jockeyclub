/** Simulación de reincorporación. No toca saldos ni períodos exigibles. */

export const REINSTATEMENT_SOCIAL_CAPITAL = 70000;

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function lineKindOf(month) {
  const kind = String(month?.lineKind || '').toLowerCase();
  if (kind === 'monthly' || kind === 'partial' || kind === 'accumulated' || kind === 'other') {
    return kind;
  }
  return 'unknown';
}

/**
 * Arma la deuda social simulada a partir de meses ya identificados.
 * Una línea más grande que la cuota del período es saldo acumulado, no un mes.
 * Un integrante con titular no suma otra cuota del mismo grupo.
 * Un acuerdo vigente bloquea la tarifa general sobre los períodos cubiertos.
 */
export function planReinstatementMonths({
  months = [],
  bajaMonth = '',
  credit = 0,
  role = 'individual',
  titularKnown = true,
  balance = 0,
  special = false,
  agreementStatus = '',
  contradictory = false,
} = {}) {
  const kept = [];
  const flags = [];
  let excluded = 0;
  let originalCapital = 0;
  let originalSurcharge = 0;
  let simulated = 0;
  let blockedAmount = 0;
  let coveredByTitular = 0;
  let partialCount = 0;
  let accumulatedCount = 0;

  const agreement = String(agreementStatus || '').toLowerCase();
  const agreementLive = agreement === 'aprobado' || agreement === 'vigente';
  const agreementPending = agreement === 'pendiente';

  for (const month of months) {
    if (!month?.period) continue;
    const kind = lineKindOf(month);
    if (!month.social || kind === 'other') {
      if ((Number(month.capital) || 0) > 0.01) flags.push('non_social');
      continue;
    }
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
    if (agreementLive || special) {
      blockedAmount = money(blockedAmount + capital);
      kept.push({ period: month.period, complete: false, capital, evidence: month.evidence || 'deudas-mes', lineKind: kind, blocked: true });
      continue;
    }
    if (kind === 'accumulated') {
      accumulatedCount += 1;
      blockedAmount = money(blockedAmount + capital);
      kept.push({ period: month.period, complete: false, capital, evidence: month.evidence || 'deudas-mes', lineKind: 'accumulated', blocked: true });
      continue;
    }
    if (kind === 'partial' || kind === 'unknown') {
      partialCount += 1;
      blockedAmount = money(blockedAmount + capital);
      kept.push({ period: month.period, complete: false, capital, evidence: month.evidence || 'deudas-mes', lineKind: kind, blocked: true });
      continue;
    }
    if (contradictory) {
      blockedAmount = money(blockedAmount + capital);
      kept.push({ period: month.period, complete: false, capital, evidence: month.evidence || 'deudas-mes', lineKind: 'monthly', blocked: true });
      continue;
    }
    simulated = money(simulated + REINSTATEMENT_SOCIAL_CAPITAL);
    kept.push({
      period: month.period,
      complete: true,
      capital,
      updated: REINSTATEMENT_SOCIAL_CAPITAL,
      evidence: month.evidence || 'deudas-mes',
      lineKind: 'monthly',
      blocked: false,
    });
  }

  if (accumulatedCount > 0) flags.push('accumulated');
  if (partialCount > 0) flags.push('partial_payment');
  if (contradictory) flags.push('contradictory_category');
  if (!bajaMonth) flags.push('missing_baja');
  if (excluded > 0) flags.push('after_baja');
  if (agreementPending) flags.push('agreement_pending');
  if (agreementLive || special) flags.push('agreement');

  const creditAvailable = money(Math.max(0, credit));
  const creditsApplied = money(Math.min(creditAvailable, simulated));
  const owed = money(Math.max(0, balance));
  const monthlyCount = kept.filter((row) => row.lineKind === 'monthly' && !row.blocked).length;
  const gap = money(owed - originalCapital);
  const surchargeExplainsGap = originalSurcharge > 0.01 && Math.abs(gap - originalSurcharge) <= 1;
  const uniqueFlags = [...new Set(flags)];

  let klass = 'G';
  let blockReason = '';
  const noCurrentDebt = owed <= 0.01 && creditAvailable <= 0.01;
  if (agreementLive || special) {
    klass = 'F';
    blockReason = 'Acuerdo especial vigente. No se aplica la tarifa general.';
  } else if (agreementPending) {
    klass = 'F';
    blockReason = 'Acuerdo pendiente de aprobación.';
  } else if (role === 'non_member') {
    klass = 'E';
    blockReason = 'No socio: fuera de la cuota social.';
  } else if (role === 'member' && !titularKnown) {
    klass = 'D';
    blockReason = 'Grupo familiar sin titular verificable.';
  } else if (noCurrentDebt) {
    klass = 'G';
    simulated = 0;
  } else if (creditAvailable > 0.01 && simulated <= 0.01 && accumulatedCount === 0 && partialCount === 0) {
    klass = 'H';
  } else if (accumulatedCount > 0) {
    klass = 'B';
    blockReason = 'Hay un saldo acumulado en un período. No se convierte en una cuota de $ 70.000.';
  } else if (contradictory) {
    klass = 'B';
    blockReason = 'La categoría individual y la familiar se contradicen.';
  } else if (partialCount > 0) {
    klass = 'B';
    blockReason = 'Hay un mes parcial. Falta la cuota original y lo abonado para actualizarlo.';
  } else if (monthlyCount === 0 && owed > 0.01) {
    klass = 'C';
    blockReason = 'Hay saldo y no hay meses sociales comprobados.';
  } else if (!bajaMonth) {
    klass = 'B';
    blockReason = 'Falta la fecha de baja. La simulación no se autoriza.';
  } else if (owed > 0.01 && Math.abs(originalCapital - owed) > 1 && !surchargeExplainsGap) {
    klass = 'B';
    blockReason = 'Los meses comprobados no explican todo el saldo.';
  } else if (monthlyCount > 0) {
    klass = 'A';
  }
  const simulatedTotal = noCurrentDebt && klass === 'G'
    ? 0
    : money(Math.max(0, simulated - creditsApplied));
  const resultFlags = klass === 'A' && surchargeExplainsGap
    ? [...uniqueFlags, 'surcharge_explained']
    : uniqueFlags;

  return {
    klass,
    flags: resultFlags,
    months: kept,
    monthCount: monthlyCount,
    identifiedCount: kept.length,
    coveredByTitular,
    excluded,
    originalCapital,
    originalSurcharge,
    simulatedCapital: simulated,
    blockedAmount,
    creditsApplied,
    simulatedTotal,
    blockReason,
    autoApply: klass === 'A' && blockedAmount <= 0.01,
  };
}

function sumKind(months, kind, blocked = null) {
  return money((months || []).reduce((total, row) => {
    if (row?.lineKind !== kind) return total;
    if (blocked != null && Boolean(row.blocked) !== blocked) return total;
    return total + (Number(row.capital) || 0);
  }, 0));
}

/** Separa los importes. El capital actualizado no se suma con el histórico. */
export function separateDebtAmounts(plan = {}, balance = 0) {
  const months = plan.months || [];
  const historicalBalance = money(Math.max(0, balance));
  const historicalCapital = money(plan.originalCapital);
  const historicalSurcharge = money(plan.originalSurcharge);
  const updatedCapital = money(plan.simulatedCapital);
  const explained = money(historicalCapital + historicalSurcharge);
  return {
    historicalBalance,
    historicalCapital,
    verifiedMonthlyCapital: sumKind(months, 'monthly', false),
    updatedCapital,
    accumulated: sumKind(months, 'accumulated'),
    partial: sumKind(months, 'partial'),
    historicalSurcharge,
    other: sumKind(months, 'other'),
    credits: money(plan.creditsApplied),
    blocked: money(plan.blockedAmount),
    unexplained: money(Math.max(0, historicalBalance - explained)),
  };
}

/** Un acta sin otro documento no autoriza el acuerdo. */
export function agreementAuthorizes(agreement) {
  if (!agreement) return false;
  const status = String(agreement.status || '').toLowerCase();
  if (status !== 'aprobado' && status !== 'vigente') return false;
  const reference = String(agreement.reference || agreement.reference_code || '').trim();
  const documentRef = String(agreement.documentRef || agreement.document_ref || '').trim();
  const approvedOn = String(agreement.approvedOn || agreement.approved_on || '').trim();
  const conditions = String(agreement.conditions || '').trim();
  if (!reference || !documentRef || !approvedOn) return false;
  if (documentRef.toLowerCase() === reference.toLowerCase()) return false;
  const periods = agreement.coveredPeriods || agreement.covered_periods || [];
  const hasPeriods = Array.isArray(periods) && periods.length > 0;
  const amount = Number(agreement.authorizedAmount ?? agreement.authorized_amount);
  const hasAmount = Number.isFinite(amount) && amount >= 0;
  if (!hasPeriods && !hasAmount) return false;
  if (hasAmount && !hasPeriods && !conditions) return false;
  return true;
}

/**
 * Tres lecturas para la ficha. Ninguna escribe saldo, cuota ni pago.
 * Una simulación en cero no afirma que el socio no deba.
 */
export function reinstatementOptions({ plan = {}, balance = 0, agreement = null } = {}) {
  const amounts = separateDebtAmounts(plan, balance);
  const blockedFamily = plan.klass === 'D' || plan.klass === 'E';
  const contradictory = (plan.flags || []).includes('contradictory_category');
  const ordinaryAvailable = !blockedFamily
    && !contradictory
    && Number(plan.monthCount) > 0
    && Number(plan.simulatedTotal) > 0.01;
  const authorized = agreementAuthorizes(agreement);
  return {
    amounts,
    debtRemains: amounts.historicalBalance > 0.01 || amounts.blocked > 0.01,
    ordinary: {
      available: ordinaryAvailable,
      amount: ordinaryAvailable ? money(plan.simulatedTotal) : null,
      months: Number(plan.monthCount) || 0,
      posts: false,
    },
    agreement: {
      authorized,
      amount: authorized ? money(agreement.authorizedAmount ?? agreement.authorized_amount) : null,
      posts: false,
    },
    review: {
      confirmationBlocked: true,
      posts: false,
    },
  };
}

/** Elige la modalidad guardada. No devuelve un importe para imputar en la cuenta. */
export function assertReinstatementChoice(modality, { plan = {}, balance = 0, agreement = null } = {}) {
  const key = String(modality || '').toLowerCase();
  if (key !== 'ordinaria' && key !== 'acuerdo' && key !== 'revision') {
    throw new Error('Modalidad desconocida.');
  }
  const options = reinstatementOptions({ plan, balance, agreement });
  if (key === 'ordinaria' && !options.ordinary.available) {
    throw new Error('No hay meses comprobados para la modalidad ordinaria.');
  }
  if (key === 'acuerdo' && !options.agreement.authorized) {
    throw new Error('El acuerdo no tiene respaldo documental.');
  }
  return {
    modality: key,
    posts: false,
    amount: key === 'ordinaria'
      ? options.ordinary.amount
      : (key === 'acuerdo' ? options.agreement.amount : null),
  };
}
