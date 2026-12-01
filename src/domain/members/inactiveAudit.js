/**
 * Auditoría de solo lectura del padrón de inactivos.
 * No corrige categorías, fechas ni saldos: explica de dónde sale cada observación.
 */

export const INACTIVE_AUDIT_FLAGS = {
  coherent: {
    label: 'Ficha coherente',
    review: 'ok',
    origin: 'La baja tiene fecha válida, la categoría actual coincide con la histórica y el vínculo familiar, si existe, apunta a una ficha.',
  },
  no_baja: {
    label: 'Sin fecha de baja',
    review: 'admin',
    origin: 'El estado es inactivo y meta.bajaFecha está vacía o no es una fecha de calendario.',
  },
  category: {
    label: 'Categoría contradictoria',
    review: 'evidence',
    origin: 'Se leen todos los rótulos de cuotaCategories. La cuota social tiene que coincidir con el tier. Un deporte o un abono al lado de esa cuota no cambia la categoría.',
  },
  active_titular: {
    label: 'Titular activo',
    review: 'admin',
    origin: 'familyPrincipalNumber apunta a un titular que sigue operativo.',
  },
  active_dependents: {
    label: 'Integrantes activos',
    review: 'admin',
    origin: 'Hay fichas operativas cuyo familyPrincipalNumber es este número.',
  },
  missing_titular: {
    label: 'Sin titular',
    review: 'admin',
    origin: 'familyPrincipalNumber no coincide con ningún número de socio del padrón.',
  },
  duplicate: {
    label: 'Documento repetido',
    review: 'admin',
    origin: 'El mismo DNI, de al menos 7 dígitos, está en más de una ficha.',
  },
  non_member: {
    label: 'No socio',
    review: 'evidence',
    origin: 'Ningún rótulo histórico es de socio social. Colonia, liga o deporte «no socio» no se mezclan con una cuota social: un abono o una escuela de socio sigue siendo socio.',
  },
  debt: {
    label: 'Con deuda',
    review: 'admin',
    origin: 'outstanding_balance es mayor que cero. No se recalculó ni se llevó a $ 70.000.',
  },
  no_debt: {
    label: 'Sin deuda',
    review: 'ok',
    origin: 'outstanding_balance es cero o a favor.',
  },
  operational_conflict: {
    label: 'Estado contradictorio',
    review: 'admin',
    origin: 'El estado registrado no coincide con la baja efectiva: activo con baja ya vencida, o inactivo con baja futura.',
  },
  exception: {
    label: 'Excepción administrativa',
    review: 'admin',
    origin: 'Tiene convenio, exención o un acuerdo de deuda congelado.',
  },
  lila: {
    label: 'Distinto de LILA',
    review: 'admin',
    origin: 'El saldo de Connect difiere en más de $ 1 del total del corte LILA del 3 de noviembre de 2026. No hubo cobros posteriores a ese corte en estas fichas.',
  },
};

function foldCategoryLabel(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

/**
 * Lee todos los rótulos históricos.
 * social: individual, familiar (titular), family (integrante), exempt.
 * Un complemento (abono, escuela de socio, turf) no convierte a la persona en no socio.
 */
export function classifyCategoryLabels(labels, tier) {
  const list = (Array.isArray(labels) ? labels : [labels]).map(foldCategoryLabel).filter(Boolean);
  const social = [];
  let hasNonMember = false;
  for (const hist of list) {
    let kind = '';
    if (/NO SOCIO|PORTERIA|LIGA NO SOCIO/.test(hist)) hasNonMember = true;
    else if (hist.startsWith('GRUPO FAMILIAR') && !hist.includes('VITALICIO')) kind = 'family';
    else if (hist.startsWith('SOCIO FAMILIAR')) kind = 'familiar';
    else if (hist.startsWith('SOCIO INDIVIDUAL')) kind = 'individual';
    else if (hist.includes('VITALICIO') || hist === 'FUNDADOR') kind = 'exempt';
    if (kind && !social.includes(kind)) social.push(kind);
  }
  const current = String(tier || '').toLowerCase();
  const matches = (kind) => {
    if (kind === 'family') return current.startsWith('grupo_familiar');
    if (kind === 'familiar') return current === 'socio_familiar';
    if (kind === 'individual') return current === 'socio_individual';
    if (kind === 'exempt') return current === 'socio_vitalicio' || current === 'socio_fundador';
    return false;
  };
  let contradicts = false;
  if (!list.length) contradicts = true;
  else if (social.length > 1) contradicts = true;
  else if (social.length === 1) contradicts = !matches(social[0]);
  else if (hasNonMember) contradicts = !current.includes('no_socio');
  return {
    contradicts,
    nonMember: hasNonMember && social.length === 0,
    social,
  };
}

export function inactiveAuditOrigin(code) {
  return INACTIVE_AUDIT_FLAGS[code]?.origin || 'Sin origen registrado.';
}

/** Categoría histórica que no coincide con el tier guardado. Acepta uno o varios rótulos. */
export function historicalCategoryContradictsTier(historical, tier) {
  const labels = Array.isArray(historical) ? historical : [historical];
  return classifyCategoryLabels(labels, tier).contradicts;
}

export function isNonMemberCategory(historical, tier) {
  const labels = Array.isArray(historical) ? historical : [historical];
  return classifyCategoryLabels(labels, tier).nonMember;
}
