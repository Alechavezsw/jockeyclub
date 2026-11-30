/** Categorías de socios del club (padrón / cuotas datita). Sin Gold/Platinum. */

import { isSupabaseConfigured } from '../../lib/supabase';

export const DEFAULT_MEMBER_TIER = 'socio_individual';
export const SIN_CATEGORIA_TIER = 'sin_categoria';

/** Categorías de demo (Gold / Platinum / Royal). No forman parte del padrón. */
export const EXAMPLE_MEMBER_TIER_IDS = new Set(['gold', 'platinum', 'royal']);

export function isExampleMemberTier(idOrName = '') {
  return EXAMPLE_MEMBER_TIER_IDS.has(String(idOrName || '').trim().toLowerCase());
}

export function stripExampleTiers(catalog = []) {
  return (catalog || []).filter((t) => !isExampleMemberTier(t?.id) && !isExampleMemberTier(t?.name));
}

/** Nombres literales de categoría_cuota en socio_cuotas / padrón. */
export const DATITA_CUOTA_CATEGORY_NAMES = [
  'ABONO TENIS',
  'COMISION',
  'FUNDADOR',
  'GRUPO FAMILIAR (AMET)',
  'GRUPO FAMILIAR (Familiar)',
  'GRUPO FAMILIAR (Vitalicio)',
  'GRUPO FAMILIAR FUNDADOR',
  'INTERES POR TRANSACCIÓN 2,5% GRUPO FAMILIAR (AMET)',
  'INTERES POR TRANSACCIÓN 2,5% SOCIO INDIVIDUAL (AMET)',
  'SOCIO (Vitalicio)',
  'SOCIO FAMILIAR',
  'SOCIO FAMILIAR (AMET)',
  'SOCIO INDIVIDUAL',
  'SOCIO INDIVIDUAL (AMET)',
  'TURF',
];

/** Vigente desde octubre 2026. Los importes son los de la liquidación de Lila. */
export const DUES_TARIFF_FROM = '2026-10-01';
export const DUES_LATE_RATE = 0.1;
/** Lila aplica el 10 % solo a estas dos categorías, desde el día 11. */
export const DUES_LATE_TIER_IDS = new Set(['socio_familiar', 'socio_individual']);
/** Cuota social del titular: un valor por grupo, no se suma por adherente. */
export const DUES_SOCIAL_QUOTA_TIER_IDS = new Set([
  'socio_familiar',
  'socio_familiar_amet',
  'socio_individual',
  'socio_individual_amet',
]);
/** Conceptos que un adherente sí puede llevar a la cuenta del titular. */
export const DUES_ADD_ON_TIER_IDS = new Set(['abono_tenis']);
/** AMET se cobra a la base menos 2,5 %. La línea Lila de «interés 2,5 %» solo documenta ese descuento. */
export const DUES_AMET_RATE = 0.025;

export function isSocialQuotaTierId(id) {
  return DUES_SOCIAL_QUOTA_TIER_IDS.has(String(id || '').trim().toLowerCase());
}

export function isAddOnDuesTierId(id) {
  return DUES_ADD_ON_TIER_IDS.has(String(id || '').trim().toLowerCase());
}

/** Categoría de integrante del hogar (canon $ 0), no de titular que abona. */
export function isHouseholdIntegranteTierId(id) {
  const key = String(id || '').trim().toLowerCase();
  if (!key) return false;
  return key.startsWith('grupo_familiar') || key.startsWith('interes_por_transaccion');
}

/**
 * Categoría del integrante según el titular.
 * El alta no usa la primera del catálogo: esa es grupo familiar fundador.
 */
export function householdIntegranteTierFor(titularTier) {
  const key = String(titularTier || '').trim().toLowerCase();
  if (key.includes('fundador')) return 'grupo_familiar_fundador';
  if (key.includes('vitalicio')) return 'grupo_familiar_vitalicio';
  if (key.includes('amet')) return 'grupo_familiar_amet';
  return 'grupo_familiar_familiar';
}

/** El titular ya es un grupo familiar: el integrante no elige categoría. */
const FAMILY_GROUP_TITULAR_IDS = new Set([
  'socio_familiar',
  'socio_familiar_amet',
  'fundador',
  'socio_vitalicio',
]);

export function titularTierCarriesFamilyGroup(tierId) {
  const key = String(tierId || '').trim().toLowerCase();
  if (!key) return false;
  if (key.startsWith('grupo_familiar')) return true;
  return FAMILY_GROUP_TITULAR_IDS.has(key);
}

const SEP_FAMILIAR = 60000;
const SEP_INDIVIDUAL = 36000;
const OCT_FAMILIAR = 70000;
const OCT_INDIVIDUAL = 40000;
/** Abono tenis: catálogo sept $10.000; en deuda abierta / lift pre-oct se cobra $12.000 (oct). */
const ABONO_TENIS_SEP = 10000;
const ABONO_TENIS_OCT = 12000;

function ametDue(base) {
  return Math.round(base * (1 - DUES_AMET_RATE));
}

function ametInterest(base) {
  return Math.round(base * DUES_AMET_RATE);
}

/** Cuotas de la liquidación de septiembre 2026 (pack 1311). Grupo familiar, vitalicio y fundador en 0. */
export const MONTHLY_DUES_THROUGH_SEPTEMBER_2026 = Object.freeze({
  socio_individual: SEP_INDIVIDUAL,
  socio_individual_amet: ametDue(SEP_INDIVIDUAL),
  socio_familiar: SEP_FAMILIAR,
  socio_familiar_amet: ametDue(SEP_FAMILIAR),
  abono_tenis: ABONO_TENIS_SEP,
  interes_por_transaccion_25_grupo_familiar_amet: ametInterest(SEP_FAMILIAR),
  interes_por_transaccion_25_socio_individual_amet: ametInterest(SEP_INDIVIDUAL),
  grupo_familiar_familiar: 0,
  grupo_familiar_amet: 0,
  grupo_familiar_vitalicio: 0,
  grupo_familiar_fundador: 0,
  socio_vitalicio: 0,
  fundador: 0,
  comision: 0,
});

/** Borrador de octubre 2026 (pack 1382). Mismos criterios, tarifa nueva. */
export const MONTHLY_DUES_FROM_OCTOBER_2026 = Object.freeze({
  socio_individual: OCT_INDIVIDUAL,
  socio_individual_amet: ametDue(OCT_INDIVIDUAL),
  socio_familiar: OCT_FAMILIAR,
  socio_familiar_amet: ametDue(OCT_FAMILIAR),
  abono_tenis: ABONO_TENIS_OCT,
  interes_por_transaccion_25_grupo_familiar_amet: ametInterest(OCT_FAMILIAR),
  interes_por_transaccion_25_socio_individual_amet: ametInterest(OCT_INDIVIDUAL),
  grupo_familiar_familiar: 0,
  grupo_familiar_amet: 0,
  grupo_familiar_vitalicio: 0,
  grupo_familiar_fundador: 0,
  socio_vitalicio: 0,
  fundador: 0,
  comision: 0,
});

const TIER_SEED = [
  { name: 'FUNDADOR', label: '2266', color: '#a78bfa', sortOrder: 1 },
  { name: 'GRUPO FAMILIAR FUNDADOR', label: '2267', color: '#8b5cf6', sortOrder: 2 },
  { name: 'SOCIO (Vitalicio)', label: '2295', color: '#6366f1', sortOrder: 3 },
  { name: 'GRUPO FAMILIAR (Vitalicio)', label: '2294', color: '#818cf8', sortOrder: 4 },
  { name: 'SOCIO FAMILIAR', label: '2268', color: '#cfa13a', sortOrder: 5 },
  { name: 'SOCIO FAMILIAR (AMET)', label: '6146', color: '#d4a574', sortOrder: 6 },
  { name: 'GRUPO FAMILIAR (Familiar)', label: '2269', color: '#6d9a8c', sortOrder: 7 },
  { name: 'GRUPO FAMILIAR (AMET)', label: '6147', color: '#8aafa3', sortOrder: 8 },
  { name: 'SOCIO INDIVIDUAL', label: '2270', color: '#10b981', sortOrder: 9 },
  { name: 'SOCIO INDIVIDUAL (AMET)', label: '6149', color: '#34d399', sortOrder: 10 },
  { name: 'TURF', label: '3523', color: '#3b82f6', sortOrder: 11 },
  { name: 'ABONO TENIS', label: '2272', color: '#06b6d4', sortOrder: 12 },
  { name: 'COMISION', label: '—', color: '#e11d48', sortOrder: 90 },
  {
    name: 'INTERES POR TRANSACCIÓN 2,5% GRUPO FAMILIAR (AMET)',
    label: '6148',
    color: '#64748b',
    sortOrder: 91,
  },
  {
    name: 'INTERES POR TRANSACCIÓN 2,5% SOCIO INDIVIDUAL (AMET)',
    label: '6150',
    color: '#0ea5e9',
    sortOrder: 92,
  },
  { name: 'LIGA (No socio)', label: '—', color: '#64748b', sortOrder: 80 },
  { name: 'KARATE (No socio)', label: '—', color: '#f59e0b', sortOrder: 81 },
  { name: 'COLONIA (No socio)', label: '—', color: '#14b8a6', sortOrder: 82 },
  { name: 'PILETA (No socio)', label: '—', color: '#0ea5e9', sortOrder: 83 },
  { name: 'Sin categoría', label: '—', color: '#94a3b8', sortOrder: 99 },
];

export const TIER_COLORS = [
  '#a78bfa', '#d1d5db', '#fbbf24', '#cfa13a', '#10b981',
  '#3b82f6', '#ef4444', '#ec4899', '#06b6d4', '#84cc16',
];

function normalizeLabel(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function slugifyTierId(name = '') {
  const base = normalizeLabel(name).replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
  return base || SIN_CATEGORIA_TIER;
}

const EMPTY_CUOTA_RE = /^(–|—|-|−|\.|s\/d|sd|n\/a|na|sin\s*categor[ií]a)$/i;

/** Parte "SOCIO INDIVIDUAL, ABONO TENIS" o ["–"] en categorías reales. */
export function parseCuotaCategories(input) {
  const values = Array.isArray(input) ? input : [input];
  const out = [];
  for (const raw of values) {
    for (const part of String(raw ?? '').split(/\s*[;/|]\s*|,(?!\s*\d)/)) {
      const text = part.replace(/\s+/g, ' ').trim();
      if (!text || EMPTY_CUOTA_RE.test(text)) continue;
      out.push(text);
    }
  }
  return [...new Set(out)];
}

export function deriveMemberTier(input, fallback = SIN_CATEGORIA_TIER) {
  const primary = pickPrimaryCuotaCategory(parseCuotaCategories(input));
  if (!primary) return fallback;
  return slugifyTierId(primary);
}

export function officialPadronTierIds(catalog = MEMBER_TIER_CATALOG) {
  return new Set((catalog || []).map((t) => String(t.id || '').toLowerCase()));
}

export function isOfficialPadronTier(id, catalog = MEMBER_TIER_CATALOG) {
  return officialPadronTierIds(catalog).has(String(id || '').trim().toLowerCase());
}

export function isGeneratedTierId(id = '') {
  return /^tier_\d+$/i.test(String(id || '').trim());
}

/** Amarillos viejos de grupo familiar → se reemplazan por la paleta oficial. */
const LEGACY_GRUPO_FAMILIAR_COLORS = new Set(['#f59e0b', '#fbbf24']);

/** Completa el catálogo guardado con categorías oficiales que falten. */
export function mergeOfficialTiers(catalog = []) {
  const byId = new Map(
    (Array.isArray(catalog) ? catalog : []).map((t) => [String(t.id || '').toLowerCase(), normalizeTier(t)])
  );
  for (const official of MEMBER_TIER_CATALOG) {
    const current = byId.get(official.id);
    if (!current) {
      byId.set(official.id, { ...official });
      continue;
    }
    let next = current;
    if (!(Number(current.monthlyDues) > 0) && official.monthlyDues > 0) {
      next = { ...next, monthlyDues: official.monthlyDues };
    }
    if (
      (official.id === 'grupo_familiar_familiar' || official.id === 'grupo_familiar_amet')
      && LEGACY_GRUPO_FAMILIAR_COLORS.has(String(current.color || '').toLowerCase())
    ) {
      next = { ...next, color: official.color };
    }
    if (next !== current) byId.set(official.id, next);
  }
  return [...byId.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'es'));
}

/** Reescribe slugs inventados (TIER_… o "SOCIO + ABONO") a la categoría de cuota principal. */
export function resolveStoredMemberTier(tier, cuotaCategories, catalog = MEMBER_TIER_CATALOG) {
  const current = String(tier || '').trim().toLowerCase();
  if (isExampleMemberTier(current)) return DEFAULT_MEMBER_TIER;
  if (current && isOfficialPadronTier(current, catalog) && current !== SIN_CATEGORIA_TIER) {
    return current;
  }
  const derived = deriveMemberTier(cuotaCategories, SIN_CATEGORIA_TIER);
  if (derived && derived !== SIN_CATEGORIA_TIER) return derived;
  if (isGeneratedTierId(current) || !current) return SIN_CATEGORIA_TIER;
  if (isOfficialPadronTier(current, catalog)) return current;
  return current || SIN_CATEGORIA_TIER;
}

/** Catálogo por defecto = categorías del padrón. */
export const MEMBER_TIER_CATALOG = TIER_SEED.map((t) => ({
  id: slugifyTierId(t.name),
  name: t.name,
  label: t.label,
  monthlyDues: MONTHLY_DUES_FROM_OCTOBER_2026[slugifyTierId(t.name)] || 0,
  color: t.color,
  sortOrder: t.sortOrder,
  isActive: true,
}));

let runtimeCatalog = null;

export function setRuntimeTierCatalog(catalog) {
  const cleaned = stripExampleTiers(catalog);
  if (!Array.isArray(cleaned) || !cleaned.length) {
    runtimeCatalog = null;
    return;
  }
  runtimeCatalog = cleaned.map((t) => normalizeTier(t));
}

export function getTierCatalog() {
  return runtimeCatalog || MEMBER_TIER_CATALOG;
}

export function normalizeTier(input = {}) {
  const name = String(input.name || '').trim() || 'Categoría';
  const id = String(input.id || slugifyTierId(name)).toLowerCase();
  const monthly = Number(input.monthlyDues);
  return {
    id,
    name,
    label: String(input.label || '').trim(),
    monthlyDues: Number.isFinite(monthly) && monthly >= 0 ? Math.round(monthly) : 0,
    color: input.color || TIER_COLORS[0],
    sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : 99,
    isActive: input.isActive !== false,
  };
}

export function loadTierCatalog(fallback = MEMBER_TIER_CATALOG) {
  try {
    // Cloud: el catálogo vive en app_settings / estado React, no en localStorage.
    if (isSupabaseConfigured) return mergeOfficialTiers(fallback);
    const raw = localStorage.getItem('jockey-member-tiers');
    if (!raw) return mergeOfficialTiers(fallback);
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length) {
      return mergeOfficialTiers(fallback);
    }
    return mergeOfficialTiers(stripExampleTiers(parsed));
  } catch {
    return mergeOfficialTiers(fallback);
  }
}

export function getActiveTiers(catalog = getTierCatalog()) {
  return stripExampleTiers(catalog)
    .map((t) => normalizeTier(t))
    .filter((t) => t.isActive !== false)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'es'));
}

export function findTier(tierIdOrName, catalog = getTierCatalog()) {
  const key = normalizeLabel(tierIdOrName);
  if (!key) return null;
  return getActiveTiers(catalog).find(
    (t) => t.id === key || normalizeLabel(t.name) === key || t.id === String(tierIdOrName || '').toLowerCase()
  ) || null;
}

export function getTierMonthlyDues(tier, catalog = getTierCatalog()) {
  const found = findTier(tier, catalog);
  if (found) return found.monthlyDues;
  // Una categoría desconocida no hereda la tarifa de socio individual.
  return 0;
}

/** Nº de categoría Accessin/LILA (columna # de liquidación), p. ej. 2272 = ABONO TENIS. */
export function getTierAccessinCategoryId(tier, catalog = getTierCatalog()) {
  const found = findTier(tier, catalog);
  const code = String(found?.label || '').trim();
  return /^\d+$/.test(code) ? code : '';
}

/**
 * Líneas del formulario Generar cuotas: cuota social / abono / grupo (incluso en $0).
 * Actividades tipo COLONIA/LIGA/KARATE (No socio) quedan afuera por ahora.
 */
export function isFeePackLiquidationTier(tier, catalog = getTierCatalog()) {
  const id = String(typeof tier === 'object' ? tier?.id : tier || '').trim().toLowerCase();
  if (!id || id === SIN_CATEGORIA_TIER) return false;
  if (Object.prototype.hasOwnProperty.call(MONTHLY_DUES_FROM_OCTOBER_2026, id)) return true;
  if (Object.prototype.hasOwnProperty.call(MONTHLY_DUES_THROUGH_SEPTEMBER_2026, id)) return true;
  return Boolean(getTierAccessinCategoryId(id, catalog));
}

export function getTierDisplayName(tier, catalog = getTierCatalog()) {
  return findTier(tier, catalog)?.name || String(tier || '—');
}

export function getTierOptionLabel(tier, catalog = getTierCatalog()) {
  const t = typeof tier === 'object' ? normalizeTier(tier) : findTier(tier, catalog);
  if (!t) return String(tier || '');
  return t.label ? `${t.name} (${t.label})` : t.name;
}

export function upsertTier(catalog, draft) {
  const next = normalizeTier(draft);
  if (!next.name) return catalog;
  const list = Array.isArray(catalog) ? [...catalog] : [];
  const idx = list.findIndex((t) => t.id === next.id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...next };
    return list.sort((a, b) => a.sortOrder - b.sortOrder);
  }
  return [...list, next].sort((a, b) => a.sortOrder - b.sortOrder);
}

export function removeTier(catalog, id) {
  return (catalog || []).filter((t) => t.id !== id);
}

/**
 * Reescribe la categoría en titulares y adherentes (p. ej. al fusionar/eliminar).
 */
export function remapMemberTiers(members, { fromIds = [], toId } = {}) {
  if (!toId || !fromIds.length) return members;
  const from = new Set(fromIds.map((id) => String(id).toLowerCase()));
  return (members || []).map((m) => ({
    ...m,
    tier: from.has(String(m.tier || '').toLowerCase()) ? toId : m.tier,
    adherents: (m.adherents || []).map((a) => ({
      ...a,
      tier: from.has(String(a.tier || '').toLowerCase()) ? toId : a.tier,
    })),
  }));
}

export function countMembersInTier(members, tierId) {
  const key = String(tierId || '').toLowerCase();
  return (members || []).filter((m) => m.status !== 'inactive' && String(m.tier || '').toLowerCase() === key).length;
}

/** Estilo de badge inline a partir del catálogo. */
export function tierBadgeStyle(tier, catalog = getTierCatalog()) {
  const t = findTier(tier, catalog);
  const color = t?.color || '#10b981';
  return {
    '--tier-color': color,
    background: `${color}26`,
    color,
    borderColor: `${color}55`,
  };
}

/** Variables CSS para el sello de categoría del padrón. */
export function tierChipVars(tier, catalog = getTierCatalog()) {
  const t = findTier(tier, catalog);
  return { '--tier-color': t?.color || '#cfa13a' };
}

/** Separa «GRUPO FAMILIAR (Familiar)» en cuerpo + variante. */
export function splitTierDisplayName(name = '') {
  const raw = String(name || '').trim();
  if (!raw) return { main: '—', sub: null };
  const match = raw.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (match?.[1]?.trim()) {
    return { main: match[1].trim(), sub: match[2].trim() };
  }
  return { main: raw, sub: null };
}

/** Estilo de tarjeta virtual según categoría del catálogo. */
export function tierCardStyle(tier, catalog = getTierCatalog()) {
  const t = findTier(tier, catalog);
  const accent = t?.color || '#cfa13a';
  const label = (t?.name || String(tier || 'SOCIO')).toUpperCase();
  return {
    bg: `linear-gradient(135deg, #12100a 0%, #0a0906 40%, #12100a 100%)`,
    accent,
    accentDim: `${accent}4d`,
    chipColor: accent,
    glow: `${accent}66`,
    label: label.length > 28 ? `${label.slice(0, 26)}…` : label,
    stripe: `linear-gradient(90deg, transparent, ${accent}22, transparent)`,
  };
}

const FEE_CATEGORY_RE = /^(COMISION|INTERES POR TRANSACC)/i;

/** Prioridad baja = categoría de membresía principal. */
function cuotaPriority(name) {
  const u = String(name || '').toUpperCase();
  if (u === 'FUNDADOR') return 1;
  if (u.includes('GRUPO FAMILIAR FUNDADOR')) return 2;
  if (u.includes('VITALICIO') && u.includes('SOCIO')) return 3;
  if (u.includes('VITALICIO')) return 4;
  if (u.includes('SOCIO FAMILIAR')) return 5;
  if (u.includes('GRUPO FAMILIAR')) return 6;
  if (u.includes('SOCIO INDIVIDUAL') || /^SOCIO\b/.test(u)) return 7;
  if (u === 'TURF') return 8;
  if (u.includes('ABONO')) return 9;
  if (FEE_CATEGORY_RE.test(u)) return 100;
  return 50;
}

/**
 * Elige la categoría de cuota principal (ignora interés/comisión si hay otra).
 */
export function pickPrimaryCuotaCategory(categories) {
  const cats = (categories || []).map((c) => String(c).trim()).filter(Boolean);
  if (!cats.length) return null;
  const membership = cats.filter((c) => !FEE_CATEGORY_RE.test(c));
  const pool = membership.length ? membership : cats;
  return pool.slice().sort((a, b) => cuotaPriority(a) - cuotaPriority(b) || a.localeCompare(b, 'es'))[0];
}
