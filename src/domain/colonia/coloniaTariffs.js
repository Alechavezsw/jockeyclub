/**
 * Tarifario Colonia por temporada (ARS). Versionado; no recalcula cargos históricos.
 */

import { COLONIA_PLAN_KEYS, COLONIA_SEASON_2026_2027 } from './coloniaConstants';

/** Tarifas oficiales publicadas 2026/2027 (seed). */
const COLONIA_INSCRIPTION_2026_2027 = 50000;
const COLONIA_PROMO_3_SOCIO = 410000;
/** No socio: temporada completa $ 490.000. Las promos salen del folleto y no se igualan a la temporada. */
const COLONIA_TEMPORADA_NO_SOCIO = 490000;
const COLONIA_PROMO_2_NO_SOCIO = 340000;
const COLONIA_PROMO_3_NO_SOCIO = 500000;

export const COLONIA_OFFICIAL_TARIFFS_2026_2027 = Object.freeze({
  inscription: COLONIA_INSCRIPTION_2026_2027,
  socio: Object.freeze({
    [COLONIA_PLAN_KEYS.cuota]: 150000,
    [COLONIA_PLAN_KEYS.temporada]: 390000,
    [COLONIA_PLAN_KEYS.promo_2]: 280000,
    [COLONIA_PLAN_KEYS.promo_3]: COLONIA_PROMO_3_SOCIO,
    [COLONIA_PLAN_KEYS.hermano_4]: 0,
  }),
  no_socio: Object.freeze({
    [COLONIA_PLAN_KEYS.cuota]: 180000,
    [COLONIA_PLAN_KEYS.temporada]: COLONIA_TEMPORADA_NO_SOCIO,
    [COLONIA_PLAN_KEYS.promo_2]: COLONIA_PROMO_2_NO_SOCIO,
    [COLONIA_PLAN_KEYS.promo_3]: COLONIA_PROMO_3_NO_SOCIO,
    [COLONIA_PLAN_KEYS.hermano_4]: 0,
  }),
});

export const AMBIGUOUS_PROMO_PLANS = new Set([
  COLONIA_PLAN_KEYS.promo_2,
  COLONIA_PLAN_KEYS.promo_3,
]);

export function normalizeMemberKind(kind) {
  const key = String(kind || '').toLowerCase();
  if (key === 'socio' || key === 'member' || key === 'si') return 'socio';
  if (key === 'no_socio' || key === 'nosocio' || key === 'no' || key === 'externo') return 'no_socio';
  return null;
}

export function planAmountFor(tariffs, memberKind, planKey) {
  const kind = normalizeMemberKind(memberKind);
  const plan = String(planKey || '').toLowerCase();
  if (!kind || !plan) return null;
  const table = tariffs?.[kind] || tariffs?.[kind === 'socio' ? 'socio' : 'no_socio'];
  if (!table || table[plan] == null) return null;
  return Number(table[plan]);
}

export function seasonTariffAmounts(rows, seasonId) {
  const catalog = { inscription: null, socio: {}, no_socio: {} };
  for (const row of rows || []) {
    if (row.season_id !== seasonId || row.amount == null) continue;
    if (row.plan_key === 'inscripcion' && row.member_kind === 'any') catalog.inscription = Number(row.amount);
    else if (['socio','no_socio'].includes(row.member_kind)) catalog[row.member_kind][row.plan_key] = Number(row.amount);
  }
  return catalog;
}

export function inscriptionAmount(tariffs = COLONIA_OFFICIAL_TARIFFS_2026_2027) {
  return Number(tariffs?.inscription) || 0;
}

/** Socio y no socio, sin promoción: cada chico lleva su inscripción y su plan a la cuenta. */
export function coloniaSinPromoEach(memberKind, planKey) {
  const kind = normalizeMemberKind(memberKind);
  const plan = String(planKey || '');
  return (kind === 'socio' || kind === 'no_socio') && (plan === 'cuota' || plan === 'temporada');
}

/** Con un chico: mes o temporada. Al sumar, aparece la promo que corresponde. */
export function coloniaVisibleEnrollPlans({ pupilCount = 1, fourthEligible = false } = {}) {
  const kids = Math.max(1, Number(pupilCount) || 1);
  const plans = [
    { key: 'cuota', label: 'Mes' },
    { key: 'temporada', label: 'Temporada' },
  ];
  const notes = [];
  if (kids === 1 && fourthEligible) {
    return { plans: [{ key: 'hermano_4', label: '4º hermano' }], notes: ['Ya hay tres hermanos inscriptos. El cuarto paga solo su inscripción.'] };
  } else if (kids < 2) {
    notes.push('Con un solo chico se anota sin promoción: mes o temporada.');
  } else if (kids === 2) {
    plans.push({ key: 'promo_2', label: 'Promo 2 hermanos' });
    notes.push('Con 2 chicos el importe sube y podés pagar la promo de 2 hermanos.');
  } else if (kids === 3) {
    plans.push({ key: 'promo_3', label: 'Promo 3 hermanos' });
    notes.push('Con 3 chicos el importe sube y podés pagar la promo de 3 hermanos.');
  } else if (kids === 4) {
    plans.push({ key: 'promo_3', label: 'Promo 3 hermanos + cuarto con inscripción' });
    notes.push('Una promoción para los tres primeros. El cuarto paga solo su inscripción.');
  } else {
    notes.push('No hay tarifa para el quinto chico o más.');
  }
  return { plans, notes };
}

/** No socio: la temporada se cobra por chico. La promo de hermanos es un importe del grupo. El cuarto no lleva plan. */
export function coloniaPlanChargedPerPupil(memberKind, planKey) {
  return coloniaSinPromoEach(memberKind, planKey);
}

/**
 * Evalúa si se puede confirmar un cargo promocional.
 * El importe sale del folleto. La periodicidad no se asume hasta que Administración la confirme.
 */
export function evaluatePromotionCharge({
  planKey,
  season = COLONIA_SEASON_2026_2027,
  siblingCount = 0,
  memberKinds = [],
  stackWithTemporada = false,
} = {}) {
  const plan = String(planKey || '').toLowerCase();
  const errors = [];
  const warnings = [];

  if (AMBIGUOUS_PROMO_PLANS.has(plan)) {
    const need = plan === COLONIA_PLAN_KEYS.promo_2 ? 2 : 3;
    if (Number(siblingCount) < need) {
      errors.push({
        code: 'promo_sibling_count',
        message: `La promoción requiere al menos ${need} hermanos en el grupo de Colonia.`,
      });
    }
  }

  if (plan === COLONIA_PLAN_KEYS.hermano_4) {
    if (Number(siblingCount) < 4) {
      errors.push({
        code: 'fourth_sibling_count',
        message: 'El cuarto hermano solo aplica con 4 integrantes en el grupo.',
      });
    }
    warnings.push({
      code: 'fourth_sibling_inscription_only',
      message: 'Cuarto hermano: solo paga la inscripción. No paga cuota ni temporada.',
    });
  }

  if (Number(siblingCount) >= 5 && (AMBIGUOUS_PROMO_PLANS.has(plan) || plan === COLONIA_PLAN_KEYS.hermano_4)) {
    errors.push({
      code: 'fifth_sibling_undefined',
      message: 'No hay tarifa publicada para el quinto hermano o posteriores.',
    });
  }

  const kinds = [...new Set((memberKinds || []).map(normalizeMemberKind).filter(Boolean))];
  if (kinds.length > 1 && (AMBIGUOUS_PROMO_PLANS.has(plan) || plan === COLONIA_PLAN_KEYS.hermano_4)) {
    errors.push({
      code: 'mixed_member_kinds',
      message: 'Hay un socio y un no socio en el mismo grupo. No hay una tarifa para eso. Anotá cada condición por separado.',
    });
  }

  if (stackWithTemporada && AMBIGUOUS_PROMO_PLANS.has(plan)) {
    errors.push({
      code: 'promo_stack_forbidden',
      message: 'No se acumulan promociones con temporada completa sin regla expresa.',
    });
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    planKey: plan,
    periodicity: season?.promotionPeriodicity ?? null,
  };
}

export function buildSeasonTariffRows(tariffs = COLONIA_OFFICIAL_TARIFFS_2026_2027) {
  const rows = [
    { concept: 'colonia_inscripcion', memberKind: 'any', planKey: 'inscripcion', amount: inscriptionAmount(tariffs) },
  ];
  for (const kind of ['socio', 'no_socio']) {
    for (const [planKey, amount] of Object.entries(tariffs[kind] || {})) {
      rows.push({
        concept: planKey === 'temporada' ? 'colonia_temporada'
          : planKey.startsWith('promo') || planKey === 'hermano_4' ? 'colonia_promocion'
            : 'colonia_cuota',
        memberKind: kind,
        planKey,
        amount: Number(amount) || 0,
      });
    }
  }
  return rows;
}
