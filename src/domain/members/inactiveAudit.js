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
    origin: 'La categoría histórica (cuotaCategories) no corresponde al tier actual. La evidencia es el rótulo histórico, no un apellido.',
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
    origin: 'La categoría histórica o el tier corresponden a deporte, colonia, liga o personal, no a un socio social.',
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
    origin: 'El saldo de Connect difiere en más de $ 1 del total adeudado del corte LILA del 3 de noviembre de 2026.',
  },
};

export function inactiveAuditOrigin(code) {
  return INACTIVE_AUDIT_FLAGS[code]?.origin || 'Sin origen registrado.';
}

/** Categoría histórica que no coincide con el tier guardado. */
export function historicalCategoryContradictsTier(historical, tier) {
  const hist = String(historical || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
  const current = String(tier || '').toLowerCase();
  if (!hist) return true;
  if (/NO SOCIO|PORTERIA|LIGA NO SOCIO/.test(hist)) return !current.includes('no_socio');
  if (hist.startsWith('GRUPO FAMILIAR') && !hist.includes('VITALICIO')) return !current.startsWith('grupo_familiar');
  if (hist.startsWith('SOCIO FAMILIAR')) return current !== 'socio_familiar';
  if (hist.startsWith('SOCIO INDIVIDUAL')) return current !== 'socio_individual';
  if (hist.includes('VITALICIO') || hist === 'FUNDADOR') {
    return current !== 'socio_vitalicio' && current !== 'socio_fundador';
  }
  return false;
}

export function isNonMemberCategory(historical, tier) {
  const hist = String(historical || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  const current = String(tier || '').toLowerCase();
  return /NO SOCIO|PORTERIA|LIGA NO SOCIO/.test(hist) || current.includes('no_socio');
}
