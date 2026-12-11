import * as M from '../mappers';
import { unwrap, throwOnError } from '../errors';
import { collectMemberMeta, buildLifecycleMeta, bajaEffectiveOn, splitMemberName } from '../../domain/members/memberAdminActions';
import { dbMemberIsDuesExempt } from '../../domain/members/dues';
import {
  allocateNextMemberNumber,
  familyPrincipalOf,
  isFamilyDependent,
  prepareFamilyMemberForBaja,
} from '../../domain/members/households';
import {
  INACTIVE_MEMBER_OPERATION_ERROR,
  VISIBILITY_SCOPES,
  inactiveListFilter,
  isOperationalMember,
  isReactivateCandidate,
  memberSearchPlan,
  operationalListFilter,
} from '../../domain/members/operationalVisibility';
import { resolveStoredMemberTier } from '../../domain/members/tiers';
import { todayAR } from '../../lib/arDate';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { isUuid, sb, fetchAllRows, fetchAllRowsParallel, audit } from './shared.js';
import { createPortalUser, replaceProfileRoles } from './profiles.js';
import { portalIdentityConflict } from '../../domain/auth/identityConflict.js';
import { changeDuesPaymentMethod } from '../../domain/members/duesPaymentMethodChange';
import { syncDuesPaymentMethodAccounting } from './accounting.js';
import { subscribeMemberDataChanges } from '../memberDataEvents';

/** Tope PostgREST habitual. */
const MEMBERS_PAGE_SIZE = 1000;
/** Páginas restantes en paralelo (ola única ~4–5k). */
const MEMBERS_CONCURRENCY = 10;
/** Filas mapeadas por slice antes de ceder el hilo (RPC). */
const MEMBERS_MAP_CHUNK = 500;
/** Si el RPC tarda más que esto, pintamos la 1ª página PostgREST. */
const MEMBERS_EARLY_PAGE_MS = 160;

/**
 * Grilla mínima: la ficha completa se hidrata al expandir.
 * Menos columnas = menos JSON/RLS por página (~4–5k activos).
 */
const MEMBERS_LIST_SELECT = [
  'id',
  'updated_at',
  'profile_id',
  'member_number',
  'card_number',
  'card_last4',
  'full_name',
  'phone',
  'email',
  'tier',
  'status',
  'outstanding_balance',
  'next_due_date',
  'overdue_since',
  'document_number',
  'document_type',
  'joined_at',
  'years_active',
  'verified_tenure_years:meta->>verifiedTenureYears',
  'tenure_join_date_under_review:meta->>tenureOriginalJoinDatePendingReview',
  'last_payment_date:meta->>lastPaymentDate',
  'family_principal:meta->>familyPrincipalNumber',
  'family_group_name:meta->>familyGroupName',
  'cuota_categories:meta->cuotaCategories',
  'tennis_billing_owner:meta->>tennisBillingOwner',
  'tennis_enrollment:meta->tennisEnrollment',
  'current_account_as_of:meta->>currentAccountAsOf',
  'unpaid_capital:meta->unpaidCapital',
  'dues_open_periods:meta->duesOpenPeriods',
  'fecha_alta_raw:meta->>fechaAltaRaw',
  'dues_free_through:meta->>duesFreeThrough',
  'social_billing_excluded:meta->socialBillingExcluded',
  'social_billing_resume_from:meta->>socialBillingResumeFrom',
  'birth_date',
  'baja_fecha:meta->>bajaFecha',
  'pending_baja:meta->>pendingBaja',
  'pool_canon_exempt:meta->>poolCanonExempt',
  'pool_medical_expires:meta->>poolMedicalExpiresAt',
  'pool_medical_talon:meta->>poolMedicalTalonario',
  'pool_medical_uploaded:meta->>poolMedicalUploadedAt',
  'pool_medical_file:meta->>poolMedicalFileName',
  'pool_medical_status:meta->>poolMedicalStatus',
].join(', ');

/** Solo listado de bajas / inactivos: el padrón activo no los necesita. */
const MEMBERS_LIST_SELECT_INACTIVE = [
  MEMBERS_LIST_SELECT,
  'baja_motivo:meta->>bajaMotivo',
  'baja_fecha:meta->>bajaFecha',
  'baja_actor:meta->>bajaActorName',
  'baja_registrada:meta->>bajaRegistradaAt',
  'reactivate_actor:meta->>reactivateActorName',
  'reactivate_registrada:meta->>reactivateRegistradaAt',
].join(', ');

function tennisBillingOwnerFromRow(row = {}) {
  const value = Object.hasOwn(row, 'tennis_billing_owner') ? row.tennis_billing_owner
    : Object.hasOwn(row, 'tennisBillingOwner') ? row.tennisBillingOwner : row.meta?.tennisBillingOwner;
  return value === undefined ? undefined : value === 'member' ? 'member' : null;
}

function tennisEnrollmentFromRow(row = {}) {
  const value = Object.hasOwn(row, 'tennis_enrollment') ? row.tennis_enrollment
    : Object.hasOwn(row, 'tennisEnrollment') ? row.tennisEnrollment : row.meta?.tennisEnrollment;
  return value === undefined ? undefined
    : value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export function metaFromListRow(row = {}) {
  const principal = row.family_principal ?? row.familyPrincipalNumber ?? row.meta?.familyPrincipalNumber;
  const group = row.family_group_name ?? row.familyGroupName ?? row.meta?.familyGroupName;
  const lastPay = row.last_payment_date ?? row.lastPaymentDate ?? row.meta?.lastPaymentDate;
  const cats = row.cuota_categories ?? row.cuotaCategories ?? row.meta?.cuotaCategories;
  const portalUser = row.portal_username ?? row.portalUsername ?? row.meta?.portalUsername;
  const portalAt = row.portal_provisioned ?? row.portalProvisionedAt ?? row.meta?.portalProvisionedAt;
  const societasApp = row.has_societas_app ?? row.hasSocietasApp ?? row.meta?.hasSocietasApp;
  const accountCut = row.current_account_as_of ?? row.currentAccountAsOf ?? row.meta?.currentAccountAsOf;
  const unpaidCapital = row.unpaid_capital ?? row.unpaidCapital ?? row.meta?.unpaidCapital;
  const duesOpenPeriods = row.dues_open_periods ?? row.duesOpenPeriods ?? row.meta?.duesOpenPeriods;
  const bajaMotivo = row.baja_motivo ?? row.bajaMotivo ?? row.meta?.bajaMotivo;
  const bajaActorName = row.baja_actor ?? row.bajaActorName ?? row.meta?.bajaActorName;
  const bajaRegistradaAt = row.baja_registrada ?? row.bajaRegistradaAt ?? row.meta?.bajaRegistradaAt;
  const bajaFecha = row.baja_fecha ?? row.bajaFecha ?? row.meta?.bajaFecha;
  const reactivateActorName = row.reactivate_actor ?? row.reactivateActorName ?? row.meta?.reactivateActorName;
  const reactivateRegistradaAt = row.reactivate_registrada ?? row.reactivateRegistradaAt ?? row.meta?.reactivateRegistradaAt;
  const meta = row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta) ? { ...row.meta } : {};
  if (principal != null && principal !== '') meta.familyPrincipalNumber = principal;
  if (group) meta.familyGroupName = group;
  if (lastPay) meta.lastPaymentDate = lastPay;
  if (cats) meta.cuotaCategories = cats;
  const tennisBillingOwner = tennisBillingOwnerFromRow(row);
  if (tennisBillingOwner !== undefined) meta.tennisBillingOwner = tennisBillingOwner;
  const tennisEnrollment = tennisEnrollmentFromRow(row);
  if (tennisEnrollment !== undefined) meta.tennisEnrollment = tennisEnrollment;
  if (portalUser) meta.portalUsername = portalUser;
  if (portalAt) meta.portalProvisionedAt = portalAt;
  if (societasApp === true || societasApp === 'true') meta.hasSocietasApp = true;
  if (accountCut) meta.currentAccountAsOf = String(accountCut).slice(0, 10);
  if (unpaidCapital != null && unpaidCapital !== '') meta.unpaidCapital = Number(unpaidCapital) || 0;
  if (duesOpenPeriods !== undefined && duesOpenPeriods !== null) {
    meta.duesOpenPeriods = Array.isArray(duesOpenPeriods) ? duesOpenPeriods : [];
  }
  if (bajaMotivo) meta.bajaMotivo = bajaMotivo;
  if (bajaActorName) meta.bajaActorName = bajaActorName;
  if (bajaRegistradaAt) meta.bajaRegistradaAt = bajaRegistradaAt;
  if (bajaFecha) meta.bajaFecha = bajaFecha;
  if (reactivateActorName) meta.reactivateActorName = reactivateActorName;
  if (reactivateRegistradaAt) meta.reactivateRegistradaAt = reactivateRegistradaAt;
  const relationship = String(row.relationship ?? row.meta?.relationship ?? '').trim();
  if (relationship) meta.relationship = relationship;
  return meta;
}

/**
 * Mapper liviano del padrón (sin spread de meta ni pin de vencimiento).
 * La ficha completa se hidrata al abrir el socio.
 */
function listRowToMember(row) {
  if (!row) return null;
  const cats = row.cuota_categories ?? row.cuotaCategories ?? null;
  const tier = resolveStoredMemberTier(row.tier, cats);
  const nextDue = row.next_due_date ? String(row.next_due_date).slice(0, 10) : null;
  const member = {
    id: row.id,
    updatedAt: row.updated_at ?? row.updatedAt,
    memberId: row.member_number,
    name: row.full_name || '',
    phone: row.phone || '',
    email: row.email || '',
    documentType: row.document_type || '',
    documentNumber: row.document_number || '',
    birthDate: row.birth_date ? String(row.birth_date).slice(0, 10) : (row.birthDate || ''),
    tier,
    status: row.status,
    outstandingBalance: Number(row.outstanding_balance) || 0,
    nextDueDate: nextDue,
    overdueSince: row.overdue_since || null,
    cardNumber: row.card_number || row.card_last4 || null,
    cardLast4: row.card_last4 || null,
    profileId: row.profile_id || null,
    lastPaymentDate: row.last_payment_date || row.lastPaymentDate || null,
    familyPrincipalNumber: row.family_principal || row.familyPrincipalNumber || null,
    familyGroupName: row.family_group_name || row.familyGroupName || null,
    currentAccountAsOf: row.current_account_as_of || row.currentAccountAsOf || null,
    adherents: [],
    paymentHistory: [],
    recordScope: 'list',
  };
  if (cats) member.cuotaCategories = cats;
  const tennisBillingOwner = tennisBillingOwnerFromRow(row);
  if (tennisBillingOwner !== undefined) member.tennisBillingOwner = tennisBillingOwner;
  const tennisEnrollment = tennisEnrollmentFromRow(row);
  if (tennisEnrollment !== undefined) member.tennisEnrollment = tennisEnrollment;
  const socialBillingExcluded = row.social_billing_excluded ?? row.socialBillingExcluded ?? row.meta?.socialBillingExcluded;
  if (socialBillingExcluded === true || socialBillingExcluded === 'true') member.socialBillingExcluded = true;
  const socialBillingResumeFrom = row.social_billing_resume_from ?? row.socialBillingResumeFrom ?? row.meta?.socialBillingResumeFrom;
  if (socialBillingResumeFrom != null) member.socialBillingResumeFrom = socialBillingResumeFrom;
  const commissionMark = row.commission_household ?? row.commissionHousehold ?? row.meta?.commissionHousehold;
  if (commissionMark === true || commissionMark === 'true' || commissionMark === 't' || commissionMark === '1') {
    member.commissionHousehold = true;
  }
  const canonMark = row.pool_canon_exempt ?? row.poolCanonExempt ?? row.meta?.poolCanonExempt;
  if (canonMark === true || canonMark === 'true' || canonMark === 't' || canonMark === '1') {
    member.poolCanonExempt = true;
  }
  if (row.years_active != null) member.yearsActive = Number(row.years_active) || 0;
  const verified = row.verified_tenure_years ?? row.verifiedTenureYears;
  if (verified != null && verified !== '') member.verifiedTenureYears = Number(verified);
  const tenureReview = row.tenure_join_date_under_review ?? row.tenureOriginalJoinDatePendingReview;
  if (tenureReview != null) member.tenureOriginalJoinDatePendingReview = tenureReview === true || tenureReview === 'true';
  if (row.unpaid_capital != null && row.unpaid_capital !== '') {
    member.unpaidCapital = Number(row.unpaid_capital) || 0;
  } else if (row.unpaidCapital != null && row.unpaidCapital !== '') {
    member.unpaidCapital = Number(row.unpaidCapital) || 0;
  }
  {
    const openRaw = Object.hasOwn(row, 'dues_open_periods') ? row.dues_open_periods
      : Object.hasOwn(row, 'duesOpenPeriods') ? row.duesOpenPeriods : row.meta?.duesOpenPeriods;
    // Solo marcar hidratado cuando la columna/meta vino en la fila (null → []).
    if (openRaw !== undefined) {
      member.duesOpenPeriods = Array.isArray(openRaw) ? openRaw : [];
    }
  }
  {
    const freeThrough = String(row.dues_free_through || row.duesFreeThrough || '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(freeThrough)) member.duesFreeThrough = freeThrough;
  }
  if (row.has_portal === true || row.hasPortal === true) {
    member.hasApp = true;
    member.has_portal = true;
  }
  {
    const joinCandidates = [
      row.joined_at,
      row.joinDate,
      row.fecha_alta_raw,
      row.fechaAltaRaw,
    ];
    for (const raw of joinCandidates) {
      const day = String(raw || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day > '1900-01-01') {
        member.joinDate = day;
        break;
      }
    }
  }
  const bajaFecha = row.baja_fecha || row.bajaFecha || row.meta?.bajaFecha || null;
  if (bajaFecha) member.bajaFecha = String(bajaFecha).slice(0, 10);
  else if (row.baja_fecha !== undefined || row.bajaFecha !== undefined) member.bajaFecha = '';
  const pendingRaw = row.pending_baja ?? row.pendingBaja ?? row.meta?.pendingBaja;
  if (pendingRaw === true || pendingRaw === 'true' || pendingRaw === 't' || pendingRaw === '1') {
    member.pendingBaja = true;
  } else if (row.pending_baja !== undefined || row.pendingBaja !== undefined) {
    member.pendingBaja = false;
  }
  if (row.baja_motivo || row.bajaMotivo) {
    member.bajaMotivo = row.baja_motivo || row.bajaMotivo;
    member.bajaActorName = row.baja_actor || row.bajaActorName || null;
    member.bajaRegistradaAt = row.baja_registrada || row.bajaRegistradaAt || null;
  }
  if (row.reactivate_actor || row.reactivateActorName) {
    member.reactivateActorName = row.reactivate_actor || row.reactivateActorName;
    member.reactivateRegistradaAt = row.reactivate_registrada || row.reactivateRegistradaAt || null;
  }
  const medical = M.poolMedicalPatchFromRow(row);
  if (medical) {
    Object.assign(member, medical);
    member.meta = { ...(member.meta && typeof member.meta === 'object' ? member.meta : {}), ...medical };
  }
  const relationship = String(row.relationship || row.meta?.relationship || '').trim();
  if (relationship) member.relationship = relationship;
  return member;
}

function yieldToUi() {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => resolve());
      return;
    }
    setTimeout(resolve, 0);
  });
}

const membersListInflight = { active: null, inactive: null };
const membersListCache = { active: null, inactive: null };
let membersListGeneration = 0;

export function invalidateMembersListCache() {
  membersListGeneration += 1;
  membersListCache.active = null;
  membersListCache.inactive = null;
  // Una lectura anterior a la mutación no puede repoblar la caché ni pintar el padrón.
  membersListInflight.active = null;
  membersListInflight.inactive = null;
  invalidateMemberSearchCache();
}

// Tanto las escrituras de otra sesión como las locales invalidan padrón y buscador.
subscribeMemberDataChanges(invalidateMembersListCache);

/**
 * Cobros recientes para el escritorio Estadísticas (el padrón listado no trae paymentHistory).
 */
export async function listMemberPaymentsForStats({ months = 6 } = {}) {
  const n = Math.max(1, Math.min(24, Number(months) || 6));
  const from = new Date();
  from.setMonth(from.getMonth() - n);
  const fromIso = todayAR(from);
  const rows = await fetchAllRows(
    (fromIdx, toIdx) => sb()
      .from('member_payments')
      .select('amount, paid_at, method')
      .gte('paid_at', fromIso)
      .order('paid_at', { ascending: false })
      .range(fromIdx, toIdx),
    'No se pudieron cargar cobros para estadísticas',
  );
  return (rows || []).map((row) => ({
    date: row.paid_at ? String(row.paid_at).slice(0, 10) : '',
    amount: Number(row.amount) || 0,
    method: row.method || 'caja',
  }));
}

/** Activos operativos, o bajas ya vigentes. La fecha efectiva manda sobre el status. */
function applyMemberScope(req, scope) {
  if (scope === 'inactive') return req.or(inactiveListFilter());
  if (scope === 'active') return req.or(operationalListFilter());
  return req;
}

/** Conteo exacto de socios (sin descargar filas). status: 'active' | 'inactive' | otro valor. */
export async function countMembers(status) {
  let req = sb().from('members').select('id', { count: 'exact', head: true });
  if (status === 'active') req = req.or(operationalListFilter());
  else if (status === 'inactive' || status === 'rest') req = req.or(inactiveListFilter());
  else if (status) req = req.eq('status', status);
  const { count, error } = await req;
  throwOnError(error, 'No se pudo contar socios');
  return count || 0;
}

/** Titulares activos (excluye integrantes de grupo familiar). */
export async function countActiveTitulares() {
  const { data, error } = await sb().rpc('count_active_titulares');
  throwOnError(error, 'No se pudo contar titulares');
  return Number(data) || 0;
}

// ---- Members ----
/**
 * Padrón por páginas. onBatch se llama tras cada lote para pintar la UI
 * sin esperar los ~5k socios ni pagos/adherentes.
 */
async function overlayMemberCardNumbers(members) {
  if (!members?.length) return members;
  const byId = new Map();
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await sb()
      .from('member_card_vault')
      .select('member_id, card_number')
      .order('member_id')
      .range(from, from + pageSize - 1);
    if (error || !data?.length) {
      if (from === 0) return members;
      break;
    }
    for (const row of data) byId.set(row.member_id, row.card_number);
    if (data.length < pageSize) break;
  }
  if (!byId.size) return members;
  return members.map((member) => {
    const full = byId.get(member.id);
    return full ? { ...member, cardNumber: full } : member;
  });
}

async function withMemberCard(member) {
  if (!member?.id) return member;
  const { data, error } = await sb()
    .from('member_card_vault')
    .select('card_number')
    .eq('member_id', member.id)
    .maybeSingle();
  if (error || !data?.card_number) return member;
  return { ...member, cardNumber: data.card_number };
}

const APP_BAJA_SELECT = [
  'id',
  'member_number',
  'full_name',
  'document_number',
  'status',
  'baja_motivo:meta->>bajaMotivo',
  'baja_presentada:meta->>bajaPresentada',
  'baja_fecha:meta->>bajaFecha',
  'pending_baja:meta->>pendingBaja',
  'baja_actor:meta->>bajaActorName',
  'baja_registrada:meta->>bajaRegistradaAt',
  'reactivate_registrada:meta->>reactivateRegistradaAt',
].join(', ');

/**
 * Bajas que la app ya registró en la ficha (bajaRegistradaAt).
 * Incluye pendientes y vigentes, sin bajar el padrón entero.
 * La reactivación posterior se descarta en livePadronBajas.
 */
export async function listAppRegisteredBajas() {
  const { data, error } = await sb()
    .from('members')
    .select(APP_BAJA_SELECT)
    .not('meta->>bajaRegistradaAt', 'is', null)
    .order('member_number')
    .limit(1000);
  throwOnError(error, 'No se pudieron cargar las bajas de la app');
  return (data || []).map((row) => ({
    id: row.id,
    memberId: row.member_number,
    name: row.full_name || '',
    documentNumber: row.document_number || '',
    status: row.status,
    bajaMotivo: row.baja_motivo || '',
    bajaPresentada: row.baja_presentada || '',
    bajaFecha: row.baja_fecha ? String(row.baja_fecha).slice(0, 10) : '',
    pendingBaja: row.pending_baja === true || row.pending_baja === 'true' || row.pending_baja === 't',
    bajaActorName: row.baja_actor || '',
    bajaRegistradaAt: row.baja_registrada || '',
    reactivateRegistradaAt: row.reactivate_registrada || '',
  }));
}

/**
 * Titulares AMET, sin bajar el padrón entero.
 * El escritorio filtra titular / cuota en memoria: acá solo recortamos a las fichas AMET.
 */
export async function listAmetDeskMembers() {
  const { data, error } = await applyMemberScope(
    sb().from('members').select(MEMBERS_LIST_SELECT),
    'active',
  )
    .or('tier.ilike.%amet%,meta->>cuotaCategories.ilike.%amet%')
    .order('full_name')
    .limit(300);
  throwOnError(error, 'No se pudo cargar AMET');
  return (data || []).map(listRowToMember).filter(Boolean);
}

export async function listMembers({ onBatch, scope = 'active' } = {}) {
  const key = scope === 'inactive' ? 'inactive' : 'active';
  const generation = membersListGeneration;
  if (scope === 'all') {
    const active = await listMembers({ onBatch, scope: 'active' });
    const inactive = await listMembers({ scope: 'inactive' });
    if (generation !== membersListGeneration) return listMembers({ onBatch, scope });
    const rows = [...(active || []), ...(inactive || [])];
    onBatch?.(rows, { loaded: rows.length, total: rows.length, done: true });
    return rows;
  }
  // Caché exactamente en el tope PostgREST = padrón truncado; no reutilizar.
  if (membersListCache[key]?.length === MEMBERS_PAGE_SIZE) {
    membersListCache[key] = null;
  }
  if (membersListCache[key]?.length) {
    onBatch?.(membersListCache[key], {
      loaded: membersListCache[key].length,
      total: membersListCache[key].length,
      done: true,
    });
    return membersListCache[key];
  }
  if (membersListInflight[key]) {
    const shared = await membersListInflight[key];
    if (generation !== membersListGeneration) return listMembers({ onBatch, scope });
    onBatch?.(shared, { loaded: shared.length, total: shared.length, done: true });
    return shared;
  }

  const pending = downloadMembersList({
    onBatch: (rows, progress) => {
      if (generation === membersListGeneration) onBatch?.(rows, progress);
    },
    scope: key,
  })
    .then((rows) => {
      if (generation !== membersListGeneration) return listMembers({ onBatch, scope });
      const visible = (rows || []).filter((member) => (
        key === 'inactive' ? !isOperationalMember(member) : isOperationalMember(member)
      ));
      membersListCache[key] = visible;
      return visible;
    })
    .catch((error) => {
      if (generation !== membersListGeneration) return listMembers({ onBatch, scope });
      throw error;
    })
    .finally(() => {
      if (membersListInflight[key] === pending) membersListInflight[key] = null;
    });
  membersListInflight[key] = pending;
  return pending;
}

async function downloadMembersListViaRpc({ onBatch, scope = 'active' } = {}) {
  const { data, error } = await sb().rpc('list_members_padron', { p_scope: scope });
  if (error) throw error;
  const rows = Array.isArray(data) ? data : null;
  if (!rows) throw new Error('El padrón no llegó como lista');
  const mapped = [];
  const total = rows.length;
  if (!rows.length) {
    onBatch?.([], { loaded: 0, total: 0, done: true, firstPage: true });
    return mapped;
  }
  for (let i = 0; i < rows.length; i += MEMBERS_MAP_CHUNK) {
    const end = Math.min(i + MEMBERS_MAP_CHUNK, rows.length);
    for (let j = i; j < end; j += 1) {
      const member = listRowToMember(rows[j]);
      if (member) mapped.push(member);
    }
    const done = end >= rows.length;
    onBatch?.(mapped, {
      loaded: mapped.length,
      total,
      done,
      firstPage: i === 0,
    });
    if (!done) await yieldToUi();
  }
  return mapped;
}

async function downloadMembersListPaged({ onBatch, scope = 'active' } = {}) {
  const mapped = [];
  const baseSelect = scope === 'inactive' ? MEMBERS_LIST_SELECT_INACTIVE : MEMBERS_LIST_SELECT;
  let listSelect = baseSelect;
  let knownTotal = 0;
  let finished = false;

  const report = (done, { firstPage = false } = {}) => {
    if (finished && !done) return;
    if (done) finished = true;
    onBatch?.(mapped, {
      loaded: mapped.length,
      // Al cerrar, el total es lo descargado (el count exact puede diferir en 1–N filas).
      total: done ? mapped.length : (knownTotal || mapped.length),
      done,
      firstPage,
    });
  };

  const fetchPageRaw = async (from, { withCount = false } = {}) => {
    const selectOpts = withCount ? { count: 'exact' } : undefined;
    try {
      const req = applyMemberScope(
        sb().from('members').select(listSelect, selectOpts),
        scope,
      )
        .order('id')
        .range(from, from + MEMBERS_PAGE_SIZE - 1);
      const { data, error, count } = await req;
      throwOnError(error, 'No se pudieron cargar socios');
      return { rows: data || [], count: count ?? null };
    } catch (err) {
      if (listSelect === baseSelect) {
        listSelect = baseSelect
          .replace(', last_payment_date:meta->>lastPaymentDate', '')
          .replace(', family_principal:meta->>familyPrincipalNumber', '')
          .replace(', family_group_name:meta->>familyGroupName', '')
          .replace(', cuota_categories:meta->cuotaCategories', '')
          .replace(', current_account_as_of:meta->>currentAccountAsOf', '')
          .replace(', unpaid_capital:meta->unpaidCapital', '')
          .replace(', dues_open_periods:meta->duesOpenPeriods', '')
          .replace(', dues_free_through:meta->>duesFreeThrough', '')
          .replace(', years_active', '')
          .replace(', verified_tenure_years:meta->>verifiedTenureYears', '')
          .replace(', tenure_join_date_under_review:meta->>tenureOriginalJoinDatePendingReview', '');
        const req = applyMemberScope(
          sb().from('members').select(listSelect, selectOpts),
          scope,
        )
          .order('id')
          .range(from, from + MEMBERS_PAGE_SIZE - 1);
        const { data, error, count } = await req;
        throwOnError(error, 'No se pudieron cargar socios');
        return { rows: data || [], count: count ?? null };
      }
      throw err;
    }
  };

  const absorb = (chunk) => {
    for (const row of chunk || []) {
      const member = listRowToMember(row);
      if (member) mapped.push(member);
    }
  };

  // La primera página no espera el conteo: pinta en cuanto llegan las filas.
  // El conteo corre en paralelo y solo arma el resto de las páginas.
  const countPromise = countMembers(scope === 'inactive' ? 'inactive' : 'active').catch(() => 0);
  const firstPack = await fetchPageRaw(0);
  absorb(firstPack.rows);
  report(false, { firstPage: true });
  if (firstPack.count) knownTotal = firstPack.count;
  if ((firstPack.rows || []).length < MEMBERS_PAGE_SIZE) {
    report(true);
    return mapped;
  }

  const exactCount = Number(await countPromise) || 0;
  if (exactCount > knownTotal) knownTotal = exactCount;

  const totalForPages = knownTotal || (mapped.length + MEMBERS_PAGE_SIZE * 20);
  const remainingStarts = [];
  for (let from = MEMBERS_PAGE_SIZE; from < totalForPages; from += MEMBERS_PAGE_SIZE) {
    remainingStarts.push(from);
  }
  // Si el count falló, pedimos olas hasta página corta.
  if (!knownTotal && remainingStarts.length === 0) {
    remainingStarts.push(MEMBERS_PAGE_SIZE);
  }

  for (let i = 0; i < remainingStarts.length; i += MEMBERS_CONCURRENCY) {
    const batch = remainingStarts.slice(i, i + MEMBERS_CONCURRENCY);
    const packs = await Promise.all(batch.map((from) => fetchPageRaw(from)));
    let reachedEnd = false;
    for (const pack of packs) {
      absorb(pack.rows);
      if ((pack.rows || []).length < MEMBERS_PAGE_SIZE) reachedEnd = true;
    }
    report(false);
    if (reachedEnd) break;
    // Sin count: seguir pidiendo si la última ola vino completa.
    if (!knownTotal && !reachedEnd && i + MEMBERS_CONCURRENCY >= remainingStarts.length) {
      const nextFrom = remainingStarts[remainingStarts.length - 1] + MEMBERS_PAGE_SIZE;
      remainingStarts.push(nextFrom);
    }
  }

  report(true);
  return mapped;
}

async function fetchMembersFirstPage(scope = 'active') {
  const listSelect = scope === 'inactive' ? MEMBERS_LIST_SELECT_INACTIVE : MEMBERS_LIST_SELECT;
  const req = applyMemberScope(
    sb().from('members').select(listSelect, { count: 'exact' }),
    scope,
  )
    .order('id')
    .range(0, MEMBERS_PAGE_SIZE - 1);
  const { data, error, count } = await req;
  throwOnError(error, 'No se pudieron cargar socios');
  const mapped = [];
  for (const row of data || []) {
    const member = listRowToMember(row);
    if (member) mapped.push(member);
  }
  return { mapped, total: count || mapped.length };
}

/** Primera hoja de inactivos, sin bajar el padrón entero. La búsqueda trae el resto. */
export async function listInactivePreview() {
  const listSelect = MEMBERS_LIST_SELECT_INACTIVE;
  const { data, error } = await applyMemberScope(
    sb().from('members').select(listSelect),
    'inactive',
  )
    .order('full_name')
    .limit(40);
  throwOnError(error, 'No se pudieron cargar socios inactivos');
  return (data || []).map(listRowToMember).filter(Boolean);
}

/**
 * Padrón activo: por páginas, directo.
 * El RPC se corta en 1000 filas y, con ~4.700 activos, ese resultado se
 * descartaba y se volvía a bajar todo. Las páginas ya son el padrón completo
 * (misma lista que ve la búsqueda en memoria). El RPC queda para inactivos,
 * que entran en un viaje y traen el motivo de baja.
 */
async function downloadActiveMembersList({ onBatch, scope = 'active' } = {}) {
  const paged = await downloadMembersListPaged({ onBatch, scope });
  const withCards = await overlayMemberCardNumbers(paged);
  if (withCards !== paged) {
    onBatch?.(withCards, {
      loaded: withCards.length,
      total: withCards.length,
      done: true,
    });
  }
  return withCards;
}

/**
 * Inactivos: RPC (un viaje) y, si PostgREST lo corta en 1000, las páginas.
 */
async function downloadMembersList({ onBatch, scope = 'active' } = {}) {
  if (scope !== 'inactive') {
    return downloadActiveMembersList({ onBatch, scope });
  }

  let rpcDone = false;
  let earlyPainted = false;

  const rpcPromise = downloadMembersListViaRpc({
    onBatch: (partial, meta) => {
      rpcDone = Boolean(meta?.done);
      onBatch?.(partial, meta);
    },
    scope,
  }).then((rows) => {
    rpcDone = true;
    return rows;
  });

  const earlyPromise = (async () => {
    await Promise.race([
      rpcPromise.then(() => 'rpc', () => 'rpc-fail'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), MEMBERS_EARLY_PAGE_MS)),
    ]);
    if (rpcDone || earlyPainted) return;
    try {
      const first = await fetchMembersFirstPage(scope);
      if (rpcDone || earlyPainted) return;
      earlyPainted = true;
      onBatch?.(first.mapped, {
        loaded: first.mapped.length,
        total: first.total || first.mapped.length,
        done: false,
        firstPage: true,
      });
    } catch {
      /* el RPC o el paged terminan el trabajo */
    }
  })();

  try {
    const rows = await rpcPromise;
    await earlyPromise;
    if ((rows || []).length === MEMBERS_PAGE_SIZE) {
      try {
        const paged = await downloadMembersListPaged({ onBatch, scope });
        const withCards = await overlayMemberCardNumbers(paged);
        if (withCards !== paged) {
          onBatch?.(withCards, {
            loaded: withCards.length,
            total: withCards.length,
            done: true,
          });
        }
        return withCards;
      } catch {
        return overlayMemberCardNumbers(rows);
      }
    }
    const withCards = await overlayMemberCardNumbers(rows);
    if (withCards !== rows) {
      onBatch?.(withCards, {
        loaded: withCards.length,
        total: withCards.length,
        done: true,
      });
    }
    return withCards;
  } catch {
    await earlyPromise;
    const rows = await downloadMembersListPaged({ onBatch, scope });
    return overlayMemberCardNumbers(rows);
  }
}

function escapeIlike(value) {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/[%_(),]/g, (ch) => `\\${ch}`)
    .slice(0, 80);
}

/** Padrón corto de la puerta: sin foto. Trae categoría, grupo y marca de comisión para no mostrar deuda. */
const MEMBERS_GATE_SELECT = [
  'id',
  'member_number',
  'full_name',
  'document_number',
  'tier',
  'status',
  'outstanding_balance',
  'profile_id',
  'family_principal:meta->>familyPrincipalNumber',
  'cuota_categories:meta->cuotaCategories',
  'commission_household:meta->>commissionHousehold',
  'pool_canon_exempt:meta->>poolCanonExempt',
  'baja_fecha:meta->>bajaFecha',
  'pending_baja:meta->>pendingBaja',
  'pool_medical_expires:meta->>poolMedicalExpiresAt',
  'pool_medical_talon:meta->>poolMedicalTalonario',
  'pool_medical_uploaded:meta->>poolMedicalUploadedAt',
  'pool_medical_file:meta->>poolMedicalFileName',
  'pool_medical_status:meta->>poolMedicalStatus',
].join(', ');

const MEMBER_SEARCH_CACHE = new Map();
const MEMBER_SEARCH_CACHE_MAX = 48;
let memberLookupRpcOk = true;
let searchGeneration = 0;
let searchAuthBound = false;

function readMemberSearch(key) {
  if (!searchAuthBound && supabase?.auth) {
    searchAuthBound = true;
    let previousUser;
    supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user?.id ?? null;
      if (previousUser !== undefined && user !== previousUser) {
        invalidateMemberSearchCache();
        reactivateSearchBlocked = false;
        memberLookupCooldownUntil = 0;
      }
      previousUser = user;
    });
  }
  const cached = MEMBER_SEARCH_CACHE.get(key);
  if (!cached) return null;
  if (cached.expiresAt > Date.now()) return cached.rows;
  MEMBER_SEARCH_CACHE.delete(key);
  return null;
}

function memberSearchKey(query, cap, scope = VISIBILITY_SCOPES.operational) {
  return `${scope}|${String(query || '').trim().toLowerCase()}|${cap}`;
}

function memberMatchesVisibility(member, scope) {
  if (scope === VISIBILITY_SCOPES.historical) return true;
  if (scope === VISIBILITY_SCOPES.reactivate) return isReactivateCandidate(member);
  return isOperationalMember(member);
}

export async function assertOperationalMemberId(memberDbId) {
  if (!isUuid(memberDbId)) return;
  const row = await unwrap(
    sb().from('members').select('status, meta').eq('id', memberDbId).maybeSingle(),
    'No se pudo verificar el estado del socio',
  );
  if (!row) return;
  const member = {
    status: row.status,
    meta: row.meta,
    bajaFecha: row.meta?.bajaFecha,
  };
  if (!isOperationalMember(member)) {
    throw new Error(INACTIVE_MEMBER_OPERATION_ERROR);
  }
}

function rememberMemberSearch(key, rows) {
  MEMBER_SEARCH_CACHE.set(key, { rows, expiresAt: Date.now() + 60_000 });
  if (MEMBER_SEARCH_CACHE.size <= MEMBER_SEARCH_CACHE_MAX) return;
  const first = MEMBER_SEARCH_CACHE.keys().next().value;
  MEMBER_SEARCH_CACHE.delete(first);
}

export function invalidateMemberSearchCache() {
  searchGeneration += 1;
  MEMBER_SEARCH_CACHE.clear();
}

export class MemberSearchError extends Error {
  constructor(message, { code = '', scope = '' } = {}) {
    super(message);
    this.name = 'MemberSearchError';
    this.code = code;
    this.scope = scope;
  }
}

export function isMissingRpc(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return code === 'PGRST202' || code === '42883' || /search_members_/i.test(msg);
}

/** Cache síncrono del typeahead (misma tecla / atrás no espera red). */
export function peekMembersDirectory(query, { limit = 20, scope = VISIBILITY_SCOPES.operational } = {}) {
  const cap = Math.min(50, Math.max(5, Number(limit) || 20));
  return readMemberSearch(memberSearchKey(query, cap, scope));
}

let memberLookupCooldownUntil = 0;
let reactivateSearchBlocked = false;

const MEMBER_SEARCH_RPC = {
  [VISIBILITY_SCOPES.operational]: 'search_members_lookup',
  [VISIBILITY_SCOPES.reactivate]: 'search_members_reactivate',
  [VISIBILITY_SCOPES.historical]: 'search_members_historical',
};

/**
 * Búsqueda de socios.
 * operational: solo fichas vigentes (puerta, caja, reservas, padrón).
 * reactivate: inactivos, solo personal.
 * historical: cualquier estado, solo administración.
 */
export async function searchMembersDirectory(query, {
  limit = 20,
  signal,
  scope = VISIBILITY_SCOPES.operational,
} = {}) {
  const raw = String(query || '').trim();
  if (!raw) return [];
  const visibility = MEMBER_SEARCH_RPC[scope] ? scope : VISIBILITY_SCOPES.operational;
  const cap = Math.min(50, Math.max(5, Number(limit) || 20));
  const memoKey = memberSearchKey(raw, cap, visibility);
  const cached = readMemberSearch(memoKey);
  const generation = searchGeneration;
  if (cached) return cached;

  if (visibility === VISIBILITY_SCOPES.reactivate && reactivateSearchBlocked) {
    throw new MemberSearchError('Sin permiso para buscar socios inactivos.', {
      code: '42501',
      scope: visibility,
    });
  }
  if (Date.now() < memberLookupCooldownUntil) {
    throw new MemberSearchError('Demasiadas búsquedas. Esperá un momento.', {
      code: '429',
      scope: visibility,
    });
  }

  const rpcName = MEMBER_SEARCH_RPC[visibility];
  if (visibility === VISIBILITY_SCOPES.operational ? memberLookupRpcOk : true) {
    const request = sb().rpc(rpcName, { p_query: raw, p_limit: cap });
    if (signal) request.abortSignal(signal);
    const { data, error } = await request;
    if (signal?.aborted || generation !== searchGeneration) return [];
    if (!error) {
      const mapped = (data || [])
        .map(listRowToMember)
        .filter((member) => memberMatchesVisibility(member, visibility));
      rememberMemberSearch(memoKey, mapped);
      return mapped;
    }
    if (signal?.aborted || error?.name === 'AbortError') return [];
    const denied = String(error?.message || '');
    if (/Demasiadas búsquedas/i.test(denied)) {
      memberLookupCooldownUntil = Date.now() + 10 * 60 * 1000;
    }
    if (visibility === VISIBILITY_SCOPES.reactivate && /permission denied|42501/i.test(denied)) {
      reactivateSearchBlocked = true;
      throw new MemberSearchError('Sin permiso para buscar socios inactivos.', {
        code: '42501',
        scope: visibility,
      });
    }
    const plan = memberSearchPlan(visibility, error);
    if (plan.action === 'throw') {
      throw new MemberSearchError(plan.message, { code: plan.code, scope: visibility });
    }
    memberLookupRpcOk = false;
  }

  if (visibility !== VISIBILITY_SCOPES.operational) {
    throw new MemberSearchError(
      memberSearchPlan(visibility, { code: 'RPC_UNAVAILABLE', message: '' }).message,
      { code: 'RPC_UNAVAILABLE', scope: visibility },
    );
  }

  const q = escapeIlike(raw);
  const digits = raw.replace(/\D/g, '');
  const nameLike = /[a-záéíóúüñ]/i.test(raw);
  let req = buildMemberSearch(
    sb().from('members').select(MEMBERS_GATE_SELECT),
    raw,
    q,
    digits,
    nameLike,
  );
  req = req.or(operationalListFilter());
  if (signal) req = req.abortSignal(signal);
  const rows = await unwrap(req.limit(cap), 'No se pudo buscar socios');
  if (signal?.aborted || generation !== searchGeneration) return [];
  const mapped = (rows || [])
    .map(listRowToMember)
    .filter((member) => memberMatchesVisibility(member, visibility));
  rememberMemberSearch(memoKey, mapped);
  return mapped;
}

export function searchMembersForReactivate(query, options = {}) {
  return searchMembersDirectory(query, { ...options, scope: VISIBILITY_SCOPES.reactivate });
}

export function searchMembersHistorical(query, options = {}) {
  return searchMembersDirectory(query, { ...options, scope: VISIBILITY_SCOPES.historical });
}

/**
 * Meses ya cobrados (periodDueOns) para el preview de Cobrar cuota.
 * La búsqueda del padrón no trae pagos; sin esto el mes en curso se vuelve a ofrecer con recargo.
 */
export async function listCoveredDueOnsByMember(memberIds) {
  const ids = [...new Set((memberIds || []).map((id) => String(id || '')).filter((id) => isUuid(id)))];
  if (!ids.length || !supabase) return {};
  const rows = await unwrap(
    sb()
      .from('member_payments')
      .select('member_id, concept, meta')
      .in('member_id', ids)
      .gte('paid_at', '2026-01-01')
      .limit(400),
    'No se pudieron cargar los meses ya cobrados',
  );
  const out = {};
  for (const row of rows || []) {
    const dueOns = Array.isArray(row?.meta?.periodDueOns) ? row.meta.periodDueOns : [];
    if (!dueOns.length || row?.meta?.status === 'void' || row?.meta?.voidedAt) continue;
    // Abono tenis independiente: no tapa los meses de cuota social.
    const scope = String(row?.meta?.chargeScope || '').toLowerCase();
    const concept = String(row?.concept || row?.meta?.concept || '').toLowerCase();
    if (scope === 'abono_tenis' || scope === 'tenis' || concept.startsWith('abono tenis')) continue;
    const id = String(row.member_id);
    const list = out[id] || [];
    list.push({
      periodDueOns: dueOns,
      status: 'paid',
      chargeScope: row?.meta?.chargeScope || null,
      concept: row?.concept || null,
    });
    out[id] = list;
  }
  return out;
}

function buildMemberSearch(req, _raw, q, digits, nameLike) {
  if (digits && !nameLike) {
    return req.or([
      `member_number.eq.${digits}`,
      `document_number.eq.${digits}`,
      `member_number.ilike.%${digits}%`,
      `document_number.ilike.%${digits}%`,
    ].join(','));
  }
  const clauses = [
    `full_name.ilike.%${q}%`,
  ];
  if (digits) {
    clauses.push(`member_number.ilike.%${digits}%`, `document_number.ilike.%${digits}%`);
  }
  return req.or(clauses.join(','));
}

let gateIndexCache = null;
let gateIndexPromise = null;

/** Padrón liviano para la puerta: sin foto ni meta completo. El apto viaja en columnas sueltas. */
export async function listMembersGateIndex() {
  if (gateIndexCache?.length) return gateIndexCache;
  if (gateIndexPromise) return gateIndexPromise;
  gateIndexPromise = fetchAllRowsParallel(
    sb().from('members').select('id', { count: 'exact', head: true }).or(operationalListFilter()),
    (from, to) => sb()
      .from('members')
      .select(MEMBERS_GATE_SELECT)
      .or(operationalListFilter())
      .order('id')
      .range(from, to),
    'No se pudieron cargar socios',
    1000,
    2,
  ).then((rows) => {
    gateIndexCache = (rows || [])
      .map((r) => M.memberFromRow(r, []))
      .filter((member) => isOperationalMember(member));
    return gateIndexCache;
  }).finally(() => {
    gateIndexPromise = null;
  });
  return gateIndexPromise;
}

const POOL_MEDICAL_LOOKUP_SELECT = [
  'member_number',
  'pool_medical_expires:meta->>poolMedicalExpiresAt',
  'pool_medical_talon:meta->>poolMedicalTalonario',
  'pool_medical_uploaded:meta->>poolMedicalUploadedAt',
  'pool_medical_file:meta->>poolMedicalFileName',
  'pool_medical_status:meta->>poolMedicalStatus',
].join(', ');

/** La búsqueda liviana no trae el apto. Lo completa para las filas que se están mostrando. */
export async function attachPoolMedicalMarks(members = [], { signal } = {}) {
  const list = (members || []).filter((row) => row?.memberId);
  const pending = list.filter((row) => !row.poolMedicalChecked && !M.poolMedicalPatchFromRow(row));
  if (!pending.length || !isSupabaseConfigured) {
    return list.map((row) => (row.poolMedicalChecked ? row : { ...row, poolMedicalChecked: true }));
  }
  const numbers = [...new Set(pending.map((row) => String(row.memberId)))].slice(0, 40);
  let request = sb().from('members').select(POOL_MEDICAL_LOOKUP_SELECT).in('member_number', numbers);
  if (signal) request = request.abortSignal(signal);
  const rows = await unwrap(request, 'No se pudo leer el apto de pileta');
  const byNumber = new Map((rows || []).map((row) => [String(row.member_number), row]));
  return list.map((member) => {
    const patch = M.poolMedicalPatchFromRow(byNumber.get(String(member.memberId)) || {});
    return {
      ...member,
      poolMedicalChecked: true,
      ...(patch || {}),
      meta: {
        ...(member.meta && typeof member.meta === 'object' ? member.meta : {}),
        ...(patch || {}),
      },
    };
  });
}

/** Recalcula y guarda mora/saldo del socio autenticado desde sus pagos. */
export async function syncOwnDuesStanding() {
  const { data, error } = await sb().rpc('sync_own_dues_standing');
  throwOnError(error, 'No se pudo guardar el estado de cuota');
  return data;
}

async function attachImputations(payments) {
  const list = payments || [];
  const ids = list.map((row) => row.id).filter((id) => isUuid(id));
  if (!ids.length) return list;
  const rows = await unwrap(
    sb()
      .from('dues_imputations')
      .select('payment_id, due_on, capital, surcharge, capital_open, surcharge_open, voided_at')
      .in('payment_id', ids)
      .is('voided_at', null),
    'No se pudieron cargar las imputaciones del cobro',
  );
  const byPayment = new Map();
  for (const row of rows || []) {
    const bucket = byPayment.get(row.payment_id) || [];
    bucket.push(M.imputationFromRow(row));
    byPayment.set(row.payment_id, bucket);
  }
  return list.map((payment) => ({
    ...payment,
    imputations: (byPayment.get(payment.id) || [])
      .toSorted((a, b) => String(a.dueOn).localeCompare(String(b.dueOn))),
  }));
}

/** Resuelve el nombre de quien registró el cobro (recorded_by → profiles). */
async function attachRecordedByNames(payments = []) {
  const list = payments || [];
  const ids = [...new Set(list.map((p) => p.recordedBy).filter((id) => isUuid(id)))];
  if (!ids.length) return list;
  try {
    const rows = await unwrap(
      sb().from('profiles').select('id, full_name, email').in('id', ids),
      'No se pudieron cargar operadores del cobro',
    );
    const byId = new Map(
      (rows || []).map((row) => [
        row.id,
        String(row.full_name || row.email || '').trim() || null,
      ]),
    );
    return list.map((payment) => {
      if (payment.recordedByName) return payment;
      const name = byId.get(payment.recordedBy);
      return name ? { ...payment, recordedByName: name } : payment;
    });
  } catch {
    return list;
  }
}

/** Historial de pagos de un socio (ficha / cuenta). */
export async function listMemberPayments(memberDbId) {
  if (!memberDbId) return [];
  const payments = await fetchAllRows(
    (from, to) => sb()
      .from('member_payments')
      .select('*')
      .eq('member_id', memberDbId)
      .order('paid_at', { ascending: false })
      .order('id')
      .range(from, to),
    'No se pudieron cargar pagos',
  );
  const withImp = await attachImputations(payments.map(M.paymentFromRow));
  return attachRecordedByNames(withImp);
}

async function resolveMemberPortalFlags(row, member) {
  if (!member) return member;
  if (member.profileId || member.profile_id || member.hasApp || member.has_portal) {
    return {
      ...member,
      hasApp: true,
      has_portal: true,
    };
  }
  if (member.meta?.portalProvisionedAt || member.meta?.portalUsername) {
    return {
      ...member,
      hasApp: true,
      has_portal: true,
    };
  }
  if (!row?.id) return member;
  try {
    const { data, error } = await sb().rpc('member_has_portal', { p_member_id: row.id });
    if (error || data !== true) return member;
    return {
      ...member,
      hasApp: true,
      has_portal: true,
    };
  } catch {
    return member;
  }
}

async function hydrateMemberRow(row, { withPayments = false } = {}) {
  if (!row) return null;
  const payments = withPayments
    ? await attachRecordedByNames(await attachImputations((await fetchAllRows(
      (from, to) => sb()
        .from('member_payments')
        .select('*')
        .eq('member_id', row.id)
        .order('paid_at', { ascending: false })
        .order('id')
        .range(from, to),
      'No se pudieron cargar pagos',
    )).map(M.paymentFromRow)))
    : [];
  const mapped = M.memberFromRow(row, payments);
  return withMemberCard(await resolveMemberPortalFlags(row, mapped));
}

export async function getMemberByNumber(memberNumber, { withPayments = false } = {}) {
  const row = await unwrap(
    sb()
      .from('members')
      .select('*, member_adherents(*)')
      .eq('member_number', String(memberNumber))
      .maybeSingle(),
    'No se pudo cargar el socio'
  );
  return hydrateMemberRow(row, { withPayments });
}

/** Carnet viejo: el código es el DNI. Si hay uno solo activo, es esa ficha. */
export async function getMemberByDocument(documentNumber, { withPayments = false } = {}) {
  const digits = String(documentNumber || '').replace(/\D/g, '');
  if (!/^\d{4,20}$/.test(digits)) return null;
  const rows = await unwrap(
    sb()
      .from('members')
      .select('*, member_adherents(*)')
      .eq('document_number', digits)
      .limit(5),
    'No se pudo cargar el socio por documento',
  );
  const list = Array.isArray(rows) ? rows : [];
  const active = list.filter((row) => row?.status === 'active');
  const pick = active.length === 1 ? active[0] : (list.length === 1 ? list[0] : null);
  return hydrateMemberRow(pick, { withPayments });
}

/** Select de hogar: listado + nacimiento/foto para la ficha de familia. */
const MEMBERS_HOUSEHOLD_SELECT = [
  MEMBERS_LIST_SELECT,
  'birth_date',
  'photo_url',
  'disciplines',
  'relationship:meta->>relationship',
].join(', ');

function mapHouseholdRow(row) {
  const mapped = listRowToMember(row);
  if (!mapped) return null;
  const relationship = String(row.relationship || mapped.relationship || '').trim();
  return {
    ...mapped,
    birthDate: row.birth_date || mapped.birthDate || '',
    photo: row.photo_url || mapped.photo || null,
    disciplines: row.disciplines || mapped.disciplines || [],
    ...(relationship ? { relationship } : {}),
  };
}

/** El RPC del hogar no trae parentesco: se completa desde meta. */
export function applyHouseholdRelationships(rows = [], extras = []) {
  const byId = new Map();
  for (const row of extras || []) {
    const relationship = String(row?.relationship || '').trim();
    if (row?.id && relationship) byId.set(row.id, relationship);
  }
  if (!byId.size) return rows;
  return (rows || []).map((row) => {
    if (!row?.id || String(row.relationship || '').trim()) return row;
    const relationship = byId.get(row.id);
    return relationship ? { ...row, relationship } : row;
  });
}

async function attachMissingRelationships(rows) {
  const pending = (rows || []).filter((row) => row?.id && !String(row.relationship || '').trim());
  if (!pending.length || !supabase) return rows;
  try {
    const extra = await unwrap(
      sb().from('members').select('id, relationship:meta->>relationship').in('id', pending.map((row) => row.id)),
      'No se pudo leer el parentesco',
    );
    return applyHouseholdRelationships(rows, extra);
  } catch {
    return rows;
  }
}

/**
 * Hogar completo (titular + integrantes) desde la BD.
 * Usa RPC security definer: el socio puede ver su grupo; el staff, cualquiera.
 */
export async function listHouseholdByPrincipal(principalNumber) {
  const key = String(principalNumber || '').replace(/\D/g, '');
  if (!key) return [];
  try {
    if (supabase) {
      const { data, error } = await sb().rpc('list_household_members', { p_principal: key });
      // Solo confiar en el RPC si trae filas; vacío/error → SELECT (RLS ya incluye el hogar).
      if (!error && Array.isArray(data) && data.length) {
        return attachMissingRelationships(data.map(mapHouseholdRow).filter(Boolean));
      }
      if (error && typeof console !== 'undefined') {
        console.warn('[household] list_household_members', error.message || error);
      }
    }
    const rows = await unwrap(
      sb()
        .from('members')
        .select(MEMBERS_HOUSEHOLD_SELECT)
        .or(`member_number.eq.${key},meta->>familyPrincipalNumber.eq.${key}`)
        .order('member_number')
        .limit(80),
      'No se pudo cargar el grupo familiar'
    );
    return attachMissingRelationships((rows || []).map(mapHouseholdRow).filter(Boolean));
  } catch {
    return [];
  }
}

export async function hasHouseholdDependents(memberNumber) {
  const rows = await unwrap(sb().from('members').select('id')
    .eq('meta->>familyPrincipalNumber', memberNumber).neq('member_number', memberNumber).limit(1),
  'No se pudo verificar si la ficha tiene integrantes a cargo.');
  return rows.length > 0;
}

export function listFamilyAuditCases({ status, search, page }) {
  return unwrap(sb().rpc('auditar_familias', {
    p_estado: status, p_buscar: search, p_pagina: page,
  }), 'No se pudo consultar la auditoría familiar.');
}

export async function resolveFamilyAuditCase(row, action, reason) {
  const result = await unwrap(sb().rpc('resolver_auditoria_familiar', {
    p_socio: row.id, p_version: row.version, p_accion: action,
    p_titular: action === 'corregir' ? row.candidate : null, p_motivo: reason,
  }), 'No se pudo guardar la revisión.');
  if (action === 'corregir') {
    invalidateMembersListCache();
    invalidateMemberSearchCache();
  }
  return result;
}

/** Historial de titularidad. El listado del hogar no trae ese arreglo. */
export async function listFamilyGroupMoves(memberIds = []) {
  const ids = [...new Set((memberIds || []).filter((id) => isUuid(id)))];
  if (!ids.length || !supabase) return [];
  const rows = await unwrap(
    sb().from('members').select('id, family_group_history:meta->familyGroupHistory').in('id', ids),
    'No se pudo leer el historial del grupo'
  );
  return (rows || []).map((row) => ({
    id: row.id,
    history: Array.isArray(row.family_group_history) ? row.family_group_history : [],
  }));
}

export async function getMember(memberDbId, { withPayments = false } = {}) {
  if (!isUuid(memberDbId)) return null;
  const row = await unwrap(
    sb()
      .from('members')
      .select('*, member_adherents(*)')
      .eq('id', memberDbId)
      .maybeSingle(),
    'No se pudo cargar el socio'
  );
  return hydrateMemberRow(row, { withPayments });
}

export async function linkMemberProfile(memberDbId, profileId) {
  if (!isUuid(memberDbId) || !isUuid(profileId)) return;
  await unwrap(
    sb().from('members').update({ profile_id: profileId }).eq('id', memberDbId),
    'No se pudo vincular el socio al usuario'
  );
}

export async function listMemberAdherents(memberDbId) {
  if (!memberDbId) return [];
  const rows = await unwrap(
    sb()
      .from('member_adherents')
      .select('id, full_name, relationship, tier, status, outstanding_balance, disciplines, meta')
      .eq('member_id', memberDbId)
      .order('full_name'),
    'No se pudieron cargar adherentes'
  );
  return (rows || []).map(M.adherentFromRow);
}

/** Próximo Nº de socio (1–6 dígitos). RPC en cloud; correlativo local como respaldo. */
export async function nextClubMemberNumber(members = []) {
  if (supabase) {
    const { data, error } = await sb().rpc('next_club_member_number');
    if (!error && data != null && String(data).trim()) {
      return String(data).replace(/\D/g, '') || String(data);
    }
  }
  return allocateNextMemberNumber(members);
}

async function updateMemberWithoutPrivilegeColumns(memberId, row) {
  const safe = { ...row };
  delete safe.tier;
  delete safe.status;
  delete safe.meta;
  // El saldo lo fijan entries + triggers; el cliente no lo pisa.
  delete safe.outstanding_balance;
  return unwrap(
    sb().from('members').update(safe).eq('id', memberId).select().single(),
    'No se pudo actualizar socio'
  );
}

async function saveMemberMeta(memberId, meta) {
  await unwrap(
    sb().rpc('guardar_meta_socio', { p_member_id: memberId, p_meta: meta || {} }),
    'No se pudo guardar la ficha'
  );
}

export async function eximirCuotaSocio(memberId, tier, reason) {
  const clean = String(reason || '').trim();
  if (clean.length < 8) {
    throw new Error('Falta el motivo de la exención (mínimo 8 caracteres).');
  }
  return unwrap(
    sb().rpc('eximir_cuota_socio', {
      p_member_id: memberId,
      p_tier: tier,
      p_reason: clean,
    }),
    'No se pudo eximir la cuota'
  );
}

/** Ajuste de capital abierto al cambiar (o corregir) categoría. Transacción en RPC. */
export async function applyCategoryDuesAdjust({
  memberDbId,
  tier,
  amount = 0,
  reason,
  periods = [],
  idempotencyKey = null,
} = {}) {
  if (!isUuid(memberDbId)) throw new Error('Falta el socio.');
  const clean = String(reason || '').trim();
  if (Math.abs(Number(amount) || 0) > 0.009 && clean.length < 8) {
    throw new Error('Falta el motivo del ajuste (mínimo 8 caracteres).');
  }
  invalidateMembersListCache();
  return unwrap(
    sb().rpc('cambiar_categoria_socio', {
      p_member_id: memberDbId,
      p_tier: tier,
      p_adjust_amount: Number(amount) || 0,
      p_reason: clean || null,
      p_periods: Array.isArray(periods) ? periods : [],
      p_idempotency_key: idempotencyKey || null,
    }),
    'No se pudo ajustar la cuota por categoría'
  );
}

export async function upsertMember(member, { registroId = null } = {}) {
  invalidateMembersListCache();
  const row = M.memberToRow(member);
  if (member.recordScope === 'list') {
    delete row.address;
    delete row.city;
    delete row.province;
    delete row.postal_code;
    delete row.birth_date;
    delete row.gender;
    delete row.marital_status;
    delete row.nationality;
    delete row.emergency_contact;
    delete row.emergency_phone;
    delete row.billing_name;
    delete row.cuit_cuil;
    delete row.tax_condition;
    delete row.notes;
    delete row.phone_alt;
  }
  if (member.profileId) row.profile_id = member.profileId;
  row.meta = { ...collectMemberMeta(member), ...(row.meta || {}) };
  let saved;
  if (registroId) {
    const existing = await getMember(registroId);
    if (existing) {
      if (member.chargeFirstDues) {
        await registerFirstSocialQuota(existing.id, { joinDate: existing.joinDate || member.joinDate || null });
        return getMember(existing.id);
      }
      return existing;
    }
    row.id = registroId;
    if (member.adherents?.length) {
      row.meta.solicitudAltaFamiliar = {
        integrantes: member.adherents,
        requiereCobro: member.chargeFirstDues === true,
      };
    }
  }
  let targetId = member.id || null;
  if (!registroId && !targetId && member.memberId) {
    const existing = await unwrap(
      sb().from('members').select('id').eq('member_number', member.memberId).maybeSingle()
    );
    targetId = existing?.id || null;
  }
  if (targetId) {
    const current = await unwrap(
      sb().from('members').select('id, tier, meta').eq('id', targetId).maybeSingle(),
      'No se pudo leer el socio'
    );
    const nextExempt = dbMemberIsDuesExempt(row.tier, row.meta);
    const prevExempt = dbMemberIsDuesExempt(current?.tier, current?.meta);
    const tierChanged = String(row.tier || '') !== String(current?.tier || '');
    if (nextExempt && (!prevExempt || tierChanged)) {
      await eximirCuotaSocio(targetId, row.tier, member.exemptionReason);
    } else if (tierChanged) {
      const adjust = member.categoryChangeAdjust || null;
      const adjustAmount = Number(adjust?.amount) || 0;
      await unwrap(
        sb().rpc('cambiar_categoria_socio', {
          p_member_id: targetId,
          p_tier: row.tier,
          p_adjust_amount: adjustAmount,
          p_reason: adjust?.reason || null,
          p_periods: Array.isArray(adjust?.periods) ? adjust.periods : [],
          p_idempotency_key: adjust?.idempotencyKey || null,
        }),
        'No se pudo cambiar la categoría'
      );
    }
    const metaChanged = JSON.stringify(row.meta || {}) !== JSON.stringify(current?.meta || {});
    if (metaChanged) await saveMemberMeta(targetId, row.meta);
    saved = await updateMemberWithoutPrivilegeColumns(targetId, row);
  } else {
    saved = await unwrap(
      sb().from('members').insert(row).select().single(),
      'No se pudo crear socio'
    );
  }

  if (!registroId && member.recordScope !== 'list' && Array.isArray(member.adherents)) {
    const persistable = member.adherents.filter((a) => a && !a.fromPadron);
    await unwrap(sb().from('member_adherents').delete().eq('member_id', saved.id), 'No se pudieron actualizar los adherentes');
    if (persistable.length) {
      await unwrap(
        sb().from('member_adherents').insert(
          persistable.map((a) => ({
            member_id: saved.id,
            full_name: a.name,
            relationship: a.relationship || 'Familiar',
            tier: a.tier || saved.tier,
            status: a.status || 'active',
            outstanding_balance: Number(a.outstandingBalance) || 0,
            disciplines: a.disciplines || [],
            meta: { ...a.meta, documentNumber: a.documentNumber ?? a.meta?.documentNumber,
              birthDate: a.birthDate ?? a.meta?.birthDate, photo: a.photo ?? a.meta?.photo },
          }))
        ),
        'No se pudieron guardar adherentes'
      );
    }
  }
  if (!targetId && member.chargeFirstDues === true) {
    try {
      await registerFirstSocialQuota(saved.id, { joinDate: member.joinDate || null });
    } catch (err) {
      if (!registroId) await sb().from('members').delete().eq('id', saved.id);
      throw err;
    }
  }
  const lastEdit = row.meta?.lastProfileEdit;
  await audit(
    lastEdit ? 'member.profile_update' : 'upsert',
    'members',
    saved.id,
    {
      member_number: saved.member_number,
      ...(lastEdit ? {
        actor_name: lastEdit.actorName || null,
        actor_id: lastEdit.actorId || null,
        source: lastEdit.source || null,
        at: lastEdit.at || null,
        changes: lastEdit.changes || [],
      } : {}),
    },
  );
  const full = await unwrap(
    sb().from('members').select('*, member_adherents(*)').eq('id', saved.id).single()
  );
  return withMemberCard(M.memberFromRow(full));
}

/** Confirma el lote pendiente o suma una persona desde la ficha del titular. */
export async function persistAltaHousehold(principal, person = null) {
  const rows = await unwrap(sb().rpc('sumar_integrantes_familia', {
    p_titular: String(principal), p_integrante: person,
  }), 'No se pudo completar el grupo familiar');
  if (!Array.isArray(rows) || !rows.length) throw new Error('La base no confirmó los integrantes.');
  invalidateMembersListCache();
  return rows.map(row => M.memberFromRow(row));
}

export async function familyEnrollmentPaid(titularId) {
  return unwrap(sb().rpc('alta_familiar_cobrada', { p_titular_id: titularId }), 'No se pudo verificar el cobro del alta');
}

export async function getPendingHousehold(titularId) {
  return unwrap(sb().from('alta_familia_pendiente').select('titular_id, integrantes')
    .eq('titular_id', titularId).is('completada_en', null).maybeSingle(), 'No se pudo consultar el alta familiar pendiente');
}

/**
 * Cambia estado del socio (activar / suspender / baja) con motivo auditado.
 */
export async function setMemberLifecycle(member, {
  status,
  action,
  reasonId,
  reasonLabel,
  detail = '',
  actorName = '',
  actorId = '',
  actorEmail = '',
  presentedOn = '',
  amount,
  duesQuote, discount, discountDetail, requestId, expectedAuxiliary,
} = {}) {
  if (!member?.id && !member?.memberId) throw new Error('Socio inválido');
  const meta = buildLifecycleMeta(collectMemberMeta(member), {
    action,
    reasonId,
    reasonLabel,
    detail,
    actorName,
    actorId,
    actorEmail,
    presentedOn,
    amount, duesQuote, discount, discountDetail,
  });
  const reason = [reasonLabel, detail].filter(Boolean).join('. ').trim();
  if (reason.length < 8) {
    throw new Error('Falta el motivo (mínimo 8 caracteres).');
  }
  const memberId = member.id;
  if (!isUuid(memberId)) throw new Error('Socio inválido');
  if (action === 'activate') {
    Object.assign(meta.lastLifecycle, {
      requestId: requestId || crypto.randomUUID(),
      expectedStatus: member.status,
      expectedBajaAt: member.bajaRegistradaAt || member.meta?.bajaRegistradaAt || null,
      expectedBalance: member.outstandingBalance,
      expectedBaja: member.bajaFecha || member.meta?.bajaFecha || null,
      expectedPrincipal: member.familyPrincipalNumber || member.meta?.familyPrincipalNumber || null,
    });
    if (Number(discount) > 0) meta.lastLifecycle.expectedAuxiliary = expectedAuxiliary;
    const solicitud = Object.fromEntries(Object.entries(meta).filter(([key]) =>
      key === 'lastLifecycle' || key.startsWith('reactivate')));
    await unwrap(sb().rpc('confirmar_reactivacion_padron', {
      p_member_id: memberId, p_reason: reason, p_meta: solicitud,
    }), 'No se pudo reincorporar al socio.');
  } else {
    await unwrap(sb().rpc('cambiar_estado_socio', {
      p_member_id: memberId, p_status: status, p_reason: reason, p_meta: meta,
    }), 'No se pudo cambiar el estado');
  }
  const full = await unwrap(
    sb().from('members').select('*, member_adherents(*)').eq('id', memberId).single()
  );
  const saved = M.memberFromRow(full);
  invalidateMembersListCache();
  invalidateMemberSearchCache();
  if (action === 'activate') {
    if (!isOperationalMember(saved) || saved.meta?.lastLifecycle?.requestId !== meta.lastLifecycle.requestId) {
      throw new Error('La ficha cambió y no se pudo verificar esta reincorporación. Volvé a consultar el padrón.');
    }
    return saved;
  }
  await audit(`member.${action}`, 'members', saved.id || member.id, {
    member_number: saved.memberId || member.memberId,
    status,
    reasonId,
    reason: reasonLabel,
    detail: String(detail || '').trim() || null,
    actor_name: saved.bajaActorName
      || saved.meta?.lastLifecycle?.actorName || actorName || null,
    actor_email: saved.bajaActorEmail
      || saved.meta?.lastLifecycle?.actorEmail || actorEmail || null,
    registered_at: saved.bajaRegistradaAt
      || saved.meta?.lastLifecycle?.registeredAt || null,
    reactivate_motivo: saved.reactivateMotivo || null,
    reactivate_fecha: saved.reactivateFecha || null,
    baja_kind: saved.bajaKind || null,
    baja_presentada: saved.bajaPresentada || null,
    baja_fecha: saved.bajaFecha || null,
    baja_monto: saved.bajaMonto ?? null,
  });
  return saved;
}

/**
 * Baja de una ficha: estado, motivo, fecha y auditoría en la base.
 * Un integrante sale del hogar. El padrón, la búsqueda, la puerta, la cuota
 * y la pileta leen ese mismo estado.
 */
export async function commitMemberBaja(member, {
  reasonId,
  reasonLabel,
  detail = '',
  actorName = '',
  actorId = '',
  actorEmail = '',
  presentedOn = '',
  amount,
} = {}) {
  if (!member?.id || !isUuid(member.id)) throw new Error('Socio inválido');
  const current = await unwrap(
    sb().from('members').select('*, member_adherents(*)').eq('id', member.id).single(),
    'No se pudo leer la ficha para registrar la baja',
  );
  const source = M.memberFromRow(current);
  const dependent = isFamilyDependent(source);
  const prepared = prepareFamilyMemberForBaja(source);
  const presented = String(presentedOn || '').slice(0, 10);
  const effective = bajaEffectiveOn(presented);
  const pending = Boolean(effective && presented && effective > presented);
  let saved = await setMemberLifecycle(prepared, {
    status: pending ? 'active' : 'inactive',
    action: 'delete',
    reasonId,
    reasonLabel,
    detail,
    actorName,
    actorId,
    actorEmail,
    presentedOn: presented,
    amount,
  });
  if (dependent && familyPrincipalOf(saved)) {
    const cleared = prepareFamilyMemberForBaja(saved);
    const meta = collectMemberMeta(cleared);
    delete meta.familyPrincipalNumber;
    delete meta.familyGroupName;
    await saveMemberMeta(saved.id, meta);
    const again = await unwrap(
      sb().from('members').select('*, member_adherents(*)').eq('id', saved.id).single(),
      'No se pudo leer la ficha después de la baja',
    );
    saved = M.memberFromRow(again);
    invalidateMembersListCache();
    invalidateMemberSearchCache();
  }
  return saved;
}

/**
 * Vincula el usuario de portal sin reescribir la ficha ni los adherentes.
 * El padrón completo pesa y el alta de acceso no necesita tocarla.
 */
export async function linkMemberPortalAccess(member, profileId, creds, actorName = '') {
  const portalMeta = {
    portalUsername: creds?.username || null,
    portalProvisionedAt: new Date().toISOString(),
    portalProvisionedBy: actorName || null,
  };
  if (!member?.id || !isUuid(member.id)) {
    return upsertMember({
      ...member,
      profileId,
      email: member?.email || creds?.email,
      meta: { ...collectMemberMeta(member), ...portalMeta },
    });
  }
  const current = await unwrap(
    sb().from('members').select('meta').eq('id', member.id).maybeSingle(),
    'No se pudo leer la ficha'
  );
  const prev = current?.meta && typeof current.meta === 'object' ? current.meta : {};
  const meta = { ...prev, ...portalMeta };
  const saved = await unwrap(
    sb().from('members').update({
      profile_id: profileId,
    }).eq('id', member.id).select('id, profile_id, member_number').single(),
    'No se pudo vincular el acceso'
  );
  await saveMemberMeta(member.id, meta);
  void audit('member.provision_access', 'members', saved.id, {
    member_number: saved.member_number || member.memberId,
    username: creds?.username || null,
    profile_id: profileId,
  });
  return {
    ...member,
    id: saved.id,
    profileId: saved.profile_id || profileId,
    memberId: member.memberId || saved.member_number,
    meta,
  };
}

/**
 * El pedido de acceso trae el correo con el que el socio quiere entrar.
 * Si no es el de la ficha, lo guarda ahí antes de crear el acceso.
 * No pisa un correo que ya es de otro socio.
 */
export async function setMemberPortalEmail(memberId, email) {
  const login = String(email || '').trim().toLowerCase();
  if (!isUuid(memberId) || !login.includes('@')) {
    throw new Error('Falta el correo para el acceso.');
  }
  const owners = await unwrap(
    sb().from('members').select('id, member_number').ilike('email', login),
    'No se pudo verificar el correo',
  );
  const other = (owners || []).find((row) => row.id !== memberId);
  if (other) {
    throw new Error(`Conflicto de identidad: el correo pertenece a otra ficha (${other.member_number || '—'}).`);
  }
  const saved = await unwrap(
    sb().from('members').update({ email: login }).eq('id', memberId).select('id, email').single(),
    'No se pudo guardar el correo en la ficha',
  );
  return saved?.email || login;
}

/**
 * Provisiona acceso portal para un socio (Auth + profile) y lo vincula.
 */
export async function provisionMemberPortalAccess(member, creds, { actorName = '' } = {}) {
  if (!member) throw new Error('Socio inválido');
  const { firstName, lastName } = splitMemberName(member);
  const payload = {
    firstName: firstName || member.name || 'Socio',
    lastName: lastName || '',
    email: creds.email || member.email,
    username: creds.username,
    password: creds.password,
    phone: member.phone || '',
    contactEmail: member.email && member.email !== creds.email ? member.email : (member.email || null),
    documentType: member.documentType || 'DNI',
    documentNumber: member.documentNumber || '',
    gender: member.gender || '',
    birthDate: member.birthDate || null,
    address: member.address || '',
    role: 'member',
    roles: [{ roleKey: 'member', label: 'Socio', kind: 'system' }],
    identifiers: member.documentNumber
      ? [{ idType: 'dni', identifier: String(member.documentNumber).replace(/\D/g, '') || member.documentNumber }]
      : [],
  };
  const conflict = portalIdentityConflict({
    memberNumber: member.memberId || member.member_number || '',
    memberEmail: member.email || '',
    memberDocument: member.documentNumber || member.document_number || '',
    accountEmail: payload.email || '',
    accountDocument: payload.documentNumber || '',
  });
  if (conflict) {
    await audit('identity.conflict', 'members', member.id || null, {
      member_number: member.memberId || member.member_number || null,
      reason: conflict,
    });
    throw new Error(conflict);
  }
  if (isUuid(member.id)) {
    const { data: blockReason, error: blockError } = await sb().rpc('portal_identity_block_reason', {
      p_member_id: member.id,
      p_email: payload.email || null,
      p_document_number: payload.documentNumber || null,
      p_profile_id: null,
    });
    if (blockError && !/does not exist|schema cache|PGRST202/i.test(blockError.message || '')) {
      throw new Error(blockError.message || 'No se pudo comprobar la identidad');
    }
    if (blockReason) {
      await audit('identity.conflict', 'members', member.id, {
        member_number: member.memberId || member.member_number || null,
        reason: blockReason,
      });
      throw new Error(blockReason);
    }
  }
  const profile = await createPortalUser({
    ...payload,
    memberId: member.id || null,
    actorName,
  }, { assignRoles: false });
  // El edge ya vincula la ficha y deja el rol member. Si falla el link local (sin members.write), igual queda.
  let linked = {
    ...member,
    profileId: profile.id,
    email: member?.email || creds.email,
    meta: {
      ...collectMemberMeta(member),
      portalUsername: creds?.username || null,
      portalProvisionedAt: new Date().toISOString(),
      portalProvisionedBy: actorName || null,
    },
  };
  try {
    linked = await linkMemberPortalAccess(member, profile.id, creds, actorName);
  } catch {
    /* staff sin members.write: el edge ya hizo el vínculo */
  }
  try {
    await replaceProfileRoles(profile.id, payload.roles);
  } catch {
    /* staff sin escritura de roles: el edge ya dejó member */
  }
  return { member: linked, profile, creds };
}

export async function insertMemberPayment(memberDbId, payment) {
  await assertOperationalMemberId(memberDbId);
  if (Number(payment.waivedSurcharge) > 0) {
    throw new Error('El recargo no se perdona al cobrar.');
  }
  const paidDay = String(payment.date || '').slice(0, 10) || todayAR();
  const row = {
    member_id: memberDbId,
    amount: Number(payment.amount) || 0,
    paid_at: paidDay,
    method: payment.method || null,
    concept: payment.concept || null,
    period_label: payment.period || null,
    receipt_number: payment.receiptNumber || payment.receipt || null,
    journal_entry_id: payment.journalEntryId || null,
    meta: {
      ...(payment.paidAt ? { paidAt: payment.paidAt } : {}),
      ...(payment.time ? { time: payment.time } : {}),
      ...(payment.bankName ? { bank: payment.bankName } : {}),
      ...(payment.bankId ? { bankId: payment.bankId } : {}),
      ...(payment.receiptName ? { receiptName: payment.receiptName } : {}),
      ...(payment.receiptPath ? { receiptPath: payment.receiptPath } : {}),
      ...(payment.receiptBucket ? { receiptBucket: payment.receiptBucket } : {}),
      ...(payment.receiptMime ? { receiptMime: payment.receiptMime } : {}),
      ...(payment.receiptSize != null ? { receiptSize: payment.receiptSize } : {}),
      ...(Array.isArray(payment.periodDueOns) && payment.periodDueOns.length
        ? { periodDueOns: payment.periodDueOns }
        : {}),
      ...(payment.quota != null ? { quota: payment.quota } : {}),
      ...(payment.surcharge != null ? { surcharge: payment.surcharge } : {}),
      ...(Number(payment.waivedSurcharge) > 0
        ? { waiveSurcharge: true, waivedSurcharge: Number(payment.waivedSurcharge) }
        : {}),
      ...(payment.paymentPlanId ? { paymentPlanId: payment.paymentPlanId } : {}),
      ...(payment.paymentPlanLabel ? { paymentPlanLabel: payment.paymentPlanLabel } : {}),
      ...(payment.receiptParse && typeof payment.receiptParse === 'object'
        ? { receiptParse: payment.receiptParse }
        : {}),
      ...(Number(payment.voucherAmount) > 0.01
        ? { voucherAmount: Number(payment.voucherAmount) }
        : {}),
      ...(Array.isArray(payment.paymentSplits) && payment.paymentSplits.length
        ? { paymentSplits: payment.paymentSplits }
        : {}),
      ...(payment.chargeScope ? { chargeScope: payment.chargeScope } : {}),
      ...(payment.methodLabel ? { methodLabel: payment.methodLabel } : {}),
      ...(payment.balanceRemaining != null ? { balanceRemaining: Number(payment.balanceRemaining) } : {}),
      ...(payment.creditLeftover != null && Number(payment.creditLeftover) > 0.01
        ? { creditLeftover: Number(payment.creditLeftover) }
        : {}),
      ...(payment.adelanto === true ? { adelanto: true } : {}),
    },
  };
  const saved = await unwrap(
    sb().from('member_payments').insert(row).select().single(),
    'No se pudo registrar pago'
  );
  await audit('create', 'member_payments', saved.id, row);
  return M.paymentFromRow(saved);
}

/**
 * Marca un cobro como abono tenis (independiente de la cuota social).
 * Opcionalmente restaura next_due_date si el RPC lo había avanzado.
 */
export async function patchMemberPaymentChargeScope(paymentId, chargeScope = 'abono_tenis', {
  memberDbId = null,
  nextDueDate = null,
} = {}) {
  const id = String(paymentId || '').trim();
  if (!isUuid(id)) return null;
  const scope = String(chargeScope || '').trim();
  if (!scope) return null;
  const row = await unwrap(
    sb().from('member_payments').select('id, meta, member_id').eq('id', id).maybeSingle(),
    'No se encontró el cobro',
  );
  if (!row) return null;
  const meta = { ...(row.meta && typeof row.meta === 'object' ? row.meta : {}), chargeScope: scope };
  const saved = await unwrap(
    sb().from('member_payments').update({ meta }).eq('id', id).select().single(),
    'No se pudo marcar el abono tenis',
  );
  const memberId = memberDbId || row.member_id;
  if (memberId && nextDueDate !== undefined) {
    const due = nextDueDate == null || nextDueDate === ''
      ? null
      : String(nextDueDate).slice(0, 10);
    if (due == null || /^\d{4}-\d{2}-\d{2}$/.test(due)) {
      try {
        await unwrap(
          sb().from('members').update({ next_due_date: due }).eq('id', memberId),
          'No se pudo restaurar el vencimiento',
        );
      } catch {
        /* best-effort */
      }
    }
  }
  return M.paymentFromRow(saved);
}

/**
 * Cambia el medio de un cobro (efectivo / transferencia / tarjeta / MP / débito).
 * Deja rastro en meta + audit_logs de quién lo cambió y por qué.
 */
export async function updateMemberPaymentMethod({
  paymentId,
  method,
  bankId = null,
  bankName = null,
  reason = '',
  changedByName = '',
} = {}) {
  const id = String(paymentId || '').trim();
  if (!isUuid(id)) throw new Error('Cobro inválido.');

  const row = await unwrap(
    sb().from('member_payments').select('*').eq('id', id).maybeSingle(),
    'No se encontró el cobro',
  );
  if (!row) throw new Error('No se encontró el cobro.');

  const { data: authData } = await sb().auth.getUser();
  const actorId = authData?.user?.id || null;
  let actorName = String(changedByName || '').trim();
  if (!actorName && actorId) {
    try {
      const profile = await unwrap(
        sb().from('profiles').select('full_name, email').eq('id', actorId).maybeSingle(),
        'No se pudo leer el usuario',
      );
      actorName = String(profile?.full_name || profile?.email || '').trim();
    } catch {
      /* se usa fallback */
    }
  }
  if (!actorName) actorName = 'Administración';

  const current = M.paymentFromRow(row);
  const next = changeDuesPaymentMethod(current, {
    method,
    bankId,
    bankName,
    changedBy: actorId,
    changedByName: actorName,
    reason,
  });

  const prevMeta = row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta)
    ? row.meta
    : {};
  const meta = {
    ...prevMeta,
    methodLabel: next.methodLabel,
    ...(next.bankName ? { bank: next.bankName } : {}),
    ...(next.bankId ? { bankId: next.bankId } : {}),
    journalAccount: next.journalAccount || null,
    methodChangedAt: next.methodChangedAt,
    methodChangedBy: next.methodChangedBy,
    methodChangedByName: next.methodChangedByName,
    methodChangeReason: next.methodChangeReason,
    previousMethod: next.previousMethod,
    methodHistory: next.methodHistory,
  };
  if (next.method !== 'transferencia' && next.method !== 'debito') {
    delete meta.bank;
    delete meta.bankId;
  }

  const saved = await unwrap(
    sb()
      .from('member_payments')
      .update({ method: next.method, meta })
      .eq('id', id)
      .select('*')
      .single(),
    'No se pudo actualizar el medio de pago',
  );

  let accounting = null;
  try {
    accounting = await syncDuesPaymentMethodAccounting({
      paymentId: id,
      journalEntryId: saved.journal_entry_id || current.journalEntryId || null,
      methodLabel: next.methodLabel,
      journalAccountName: next.journalAccount,
      actorName,
    });
  } catch (err) {
    // El medio ya quedó en el cobro; el asiento se reintenta o se avisa.
    accounting = { error: err?.message || 'No se pudo alinear el asiento/caja' };
  }

  await audit('update_method', 'member_payments', id, {
    from: next.previousMethod,
    to: next.method,
    reason: next.methodChangeReason,
    by: next.methodChangedByName,
    byId: next.methodChangedBy,
    accounting,
  });

  const payment = M.paymentFromRow(saved);
  if (accounting?.journalEntryId && !payment.journalEntryId) {
    payment.journalEntryId = accounting.journalEntryId;
  }
  payment.accountingSync = accounting;
  return payment;
}

/** Quita el recargo de un cobro ya acreditado. Solo superadmin, con motivo. */
export async function quitarRecargoCuota({ paymentId, reason }) {
  const balance = await unwrap(
    sb().rpc('quitar_recargo_cuota', {
      p_payment_id: paymentId,
      p_reason: String(reason || '').trim(),
    }),
    'No se pudo quitar el recargo',
  );
  const value = Number(balance);
  if (!Number.isFinite(value)) throw new Error('La base no devolvió el saldo.');
  return value;
}

/**
 * Primera cuota social del mes de alta. El importe lo resuelve la base.
 * Idempotente: un reintento no abre otra obligación.
 */
/** Anula un alta que se creó para cobrar y el pago no se acreditó. */
export async function discardMember(memberId) {
  if (!isUuid(memberId)) return;
  await unwrap(
    sb().from('members').delete().eq('id', memberId),
    'No se pudo anular el alta sin pago',
  );
}

export async function registerFirstSocialQuota(memberId, { joinDate = null } = {}) {
  const data = await unwrap(
    sb().rpc('registrar_primera_cuota_alta', {
      p_member_id: memberId,
      p_join_date: joinDate || null,
      p_charge: true,
    }),
    'No se pudo registrar la primera cuota social',
  );
  return data && typeof data === 'object' ? data : {};
}

/** Suma o resta el saldo del socio. Un ajuste pide motivo: lo exige la base. */
export async function postMemberDuesDelta({ memberId, amount, kind = 'ajuste', source, reason }) {
  const valueAmount = Number(amount) || 0;
  const why = String(reason || '').trim();
  if ((valueAmount < 0 || kind !== 'alta') && why.length < 8) {
    throw new Error('Falta el motivo del ajuste (mínimo 8 caracteres).');
  }
  const balance = await unwrap(
    sb().rpc('post_member_dues_delta', {
      p_member_id: memberId,
      p_amount: valueAmount,
      p_kind: kind,
      p_source: source || '',
      p_reason: why,
    }),
    'No se pudo actualizar el saldo',
  );
  const value = Number(balance);
  if (!Number.isFinite(value)) throw new Error('La base no devolvió el saldo.');
  return value;
}

/**
 * Baja deuda de ficha y pending del libro en una sola operación.
 * No crea un cobro. La base exige superadmin o contador, el saldo anterior y una clave única.
 */
export async function regularizarDeudaAdministrativa({
  memberId,
  amount,
  expectedBalance,
  expectedAuxiliary,
  reason,
  idempotencyKey,
}) {
  const valueAmount = Number(amount);
  const why = String(reason || '').trim();
  const key = String(idempotencyKey || '').trim();
  if (!memberId) throw new Error('Falta el socio.');
  if (!(valueAmount < 0)) {
    throw new Error('La regularización tiene que bajar deuda.');
  }
  if (why.length < 8) {
    throw new Error('Falta el motivo de la regularización (mínimo 8 caracteres).');
  }
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(key)) {
    throw new Error('La clave de la operación no es válida.');
  }
  const data = await unwrap(
    sb().rpc('regularizar_deuda_administrativa', {
      p_member_id: memberId,
      p_amount: valueAmount,
      p_expected_balance: Number(expectedBalance),
      p_expected_auxiliary: Number(expectedAuxiliary),
      p_reason: why,
      p_idempotency_key: key,
    }),
    'No se pudo regularizar la deuda',
  );
  if (!data || typeof data !== 'object') throw new Error('La base no devolvió el resultado.');
  return data;
}

export async function requestDuesPaymentVoids(ids, reason) {
  const why = String(reason || '').trim();
  if (why.length < 8) throw new Error('Falta el motivo de la anulación (mínimo 8 caracteres).');
  const result = await unwrap(sb().rpc('solicitar_anulacion_cobros', { p_payment_ids: ids, p_reason: why }),
    'No se pudo procesar el pedido de anulación');
  if (result?.status === 'pending_review') {
    return { reviewPending: true, message: 'Pedido registrado en Conciliación de Mercado Pago. El cobro sigue pagado hasta verificar la devolución.' };
  }
  if (result?.status !== 'voided' || !ids.every(id => result.balances?.[id] != null && Number.isFinite(Number(result.balances[id])))) {
    throw new Error('La base no confirmó el resultado de la anulación.');
  }
  return result;
}

/** Devuelve al saldo el capital que había bajado ese cobro. Exige un motivo. */
export async function revertDuesPayment(paymentId, reason, { voidedByName = null, withFinancialState = false } = {}) {
  const why = String(reason || '').trim();
  const result = await requestDuesPaymentVoids([paymentId], why);
  if (result.reviewPending) return result;
  const value = Number(result.balances[paymentId]);

  const who = String(voidedByName || '').trim();
  if (who) {
    try {
      const row = await unwrap(
        sb().from('member_payments').select('meta').eq('id', paymentId).maybeSingle(),
        'No se pudo leer el cobro anulado',
      );
      const prevMeta = row?.meta && typeof row.meta === 'object' && !Array.isArray(row.meta)
        ? row.meta
        : {};
      await unwrap(
        sb().from('member_payments').update({
          meta: {
            ...prevMeta,
            status: 'void',
            voidReason: why,
            voidedByName: who,
            voidedAt: prevMeta.voidedAt || new Date().toISOString(),
          },
        }).eq('id', paymentId),
        'No se pudo guardar la trazabilidad de la anulación',
      );
      await audit('void', 'member_payments', paymentId, {
        reason: why,
        by: who,
      });
    } catch {
      /* el saldo ya volvió; la trazabilidad de nombre es best-effort */
    }
  }
  const operation = result.operations?.[paymentId];
  return withFinancialState && operation && typeof operation === 'object' && !Array.isArray(operation)
    ? { ...operation, outstandingBalance: value }
    : value;
}

/** Recibo, imputación de períodos y saldo, en una sola transacción. */
export async function registrarCobro({ memberId, amount, periods, idempotencyKey }) {
  const data = await unwrap(
    sb().rpc('registrar_cobro', {
      p_member_id: memberId,
      p_importe: Number(amount) || 0,
      p_periodos: periods && typeof periods === 'object' ? periods : {},
      p_idempotency_key: String(idempotencyKey || ''),
    }),
    'No se pudo registrar el cobro',
  );
  const paymentRow = data?.payment;
  if (!paymentRow?.id) {
    throw new Error('No se pudo registrar el cobro');
  }
  const balance = Number(data.outstandingBalance);
  if (!Number.isFinite(balance)) {
    throw new Error('El cobro no devolvió el saldo.');
  }
  const imputations = Array.isArray(data.imputations) ? data.imputations : [];
  return {
    payment: { ...M.paymentFromRow(paymentRow), imputations },
    outstandingBalance: balance,
    nextDueDate: data.nextDueDate ? String(data.nextDueDate).slice(0, 10) : null,
    journal: data.journal || null,
    idempotent: Boolean(data.idempotent),
    imputations,
    financialState: data.financialState && typeof data.financialState === 'object' && !Array.isArray(data.financialState)
      ? data.financialState : null,
  };
}

/**
 * Cobro POS atómico en servidor: autoriza plan/tasa, registra cobro y publica asiento.
 * Si la RPC no existe o no responde: POS_RPC_MISSING (sin fallback a registrar_cobro).
 */
export async function registrarCobroPos({
  memberId,
  amount,
  periods,
  idempotencyKey,
  journal = null,
}) {
  let data;
  let error;
  try {
    ({ data, error } = await sb().rpc('registrar_cobro_pos', {
      p_member_id: memberId,
      p_importe: Number(amount) || 0,
      p_periodos: periods && typeof periods === 'object' ? periods : {},
      p_idempotency_key: String(idempotencyKey || ''),
      // Solo metadatos de presentación; el servidor ignora/ rechaza lines del cliente.
      p_journal: journal && typeof journal === 'object'
        ? {
          concept: journal.concept || journal.description || null,
          date: journal.date || null,
          fiscalPeriodId: journal.fiscalPeriodId || null,
          reference: journal.reference || null,
        }
        : null,
    }));
  } catch (networkErr) {
    const err = new Error(
      'El cobro POS financiado no está disponible. Contactá al administrador',
    );
    err.code = 'POS_RPC_MISSING';
    err.cause = networkErr;
    throw err;
  }
  if (error) {
    const code = String(error.code || '');
    const msg = String(error.message || '');
    if (
      code === 'PGRST202'
      || code === '42883'
      || code === 'PGRST301'
      || /registrar_cobro_pos/i.test(msg)
      || /Could not find the function/i.test(msg)
    ) {
      const err = new Error(
        'El cobro POS financiado no está disponible. Contactá al administrador',
      );
      err.code = 'POS_RPC_MISSING';
      err.cause = error;
      throw err;
    }
    throw new Error(msg || 'No se pudo registrar el cobro POS');
  }
  const paymentRow = data?.payment;
  if (!paymentRow?.id) {
    throw new Error('No se pudo registrar el cobro POS');
  }
  const balance = Number(data.outstandingBalance);
  if (!Number.isFinite(balance)) {
    throw new Error('El cobro POS no devolvió el saldo.');
  }
  const imputations = Array.isArray(data.imputations) ? data.imputations : [];
  return {
    payment: {
      ...M.paymentFromRow(paymentRow),
      imputations,
      cardFinancing: data.cardFinancing || M.paymentFromRow(paymentRow).cardFinancing || null,
    },
    outstandingBalance: balance,
    nextDueDate: data.nextDueDate ? String(data.nextDueDate).slice(0, 10) : null,
    idempotent: Boolean(data.idempotent),
    imputations,
    journal: data.journal || null,
    authorized: data.authorized === true,
    financialState: data.financialState && typeof data.financialState === 'object' && !Array.isArray(data.financialState)
      ? data.financialState : null,
  };
}

/** Grupo familiar del listado LILA 3/11/2026. No pisa el grupo de la ficha. */
export async function getLilaGrupoFamiliar(memberNumber) {
  const key = String(memberNumber || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!key || !isSupabaseConfigured) return null;
  const { data, error } = await sb()
    .from('lila_grupo_familiar')
    .select('principal_number, group_name, categoria, activo, fecha_baja, motivo_baja, corte')
    .eq('member_number', key)
    .maybeSingle();
  if (error || !data) return null;
  return {
    principalNumber: data.principal_number || '',
    groupName: data.group_name || '',
    categoria: data.categoria || '',
    activo: data.activo || '',
    fechaBaja: data.fecha_baja || '',
    motivoBaja: data.motivo_baja || '',
    corte: data.corte || '2026-11-03',
  };
}

/** Deuda del corte LILA 3/11/2026. No se cobra y no pisa el saldo. */
export async function getLilaDeudaAnterior(memberNumber) {
  const key = String(memberNumber || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!key || !isSupabaseConfigured) return null;
  const { data, error } = await sb()
    .from('lila_deuda_anterior')
    .select('total, capital, recargos, intereses, sin_imputar, periodos, corte')
    .eq('member_number', key)
    .maybeSingle();
  throwOnError(error, 'No se pudo leer el corte histórico de deuda.');
  if (!data) return null;
  return {
    total: Number(data.total) || 0,
    capital: Number(data.capital) || 0,
    recargos: Number(data.recargos) || 0,
    intereses: Number(data.intereses) || 0,
    sinImputar: Number(data.sin_imputar) || 0,
    periodos: Number(data.periodos) || 0,
    corte: data.corte || '2026-11-03',
  };
}

/** Antecedentes mensuales de la auditoría de inactivos; no genera cuotas ni modifica saldos. */
export async function getInactiveDebtPlan(memberNumber, memberId = null) {
  const normalizeNumber = value => String(value || '').replace(/\D/g, '').replace(/^0+/, '');
  const key = normalizeNumber(memberNumber);
  if (!key || !isSupabaseConfigured) return null;
  const rows = await unwrap(sb().rpc('list_inactive_debt_plan', {
    p_klass: null,
    p_number: key,
  }), 'No se pudo leer el desglose histórico de deuda.');
  if (rows == null || (Array.isArray(rows) && rows.length === 0)) return null;
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('No se pudo verificar a qué ficha corresponde el desglose de deuda.');
  }
  const row = rows[0];
  if (normalizeNumber(row?.member_number) !== key
      || (memberId != null && String(row?.member_id || '').toLowerCase() !== String(memberId).toLowerCase())) {
    throw new Error('El desglose de deuda no corresponde a la ficha seleccionada. Volvé a consultar el socio.');
  }
  return row;
}

/** Autorización de financiación POS en servidor (catálogo app_settings). */
export async function authorizePosCardFinancingServer(payload = {}) {
  const { data, error } = await sb().rpc('authorize_pos_card_financing', {
    p_payload: payload && typeof payload === 'object' ? payload : {},
  });
  if (error) {
    const code = String(error.code || '');
    if (code === 'PGRST202' || code === '42883') {
      const err = new Error(error.message || 'RPC authorize_pos_card_financing no disponible');
      err.code = 'POS_AUTH_RPC_MISSING';
      throw err;
    }
    throw new Error(error.message || 'No se pudo autorizar la financiación POS');
  }
  return data;
}

/** Corrección de migración excepcional; no sustituye setMemberLifecycle. Requiere una ficha recién consultada. */
export async function recoverFamilyPrincipalMigration(memberId, {
  action, reason, evidence, expectedBalance, expectedUpdatedAt, requestId,
} = {}) {
  if (!isUuid(memberId) || !['recover', 'finish', 'recover_and_resume'].includes(action) || !expectedUpdatedAt
      || expectedBalance == null || !requestId) throw new Error('Falta revisar la ficha y autorizar la operación.');
  const result = await unwrap(sb().rpc('recuperar_titular_migracion', {
    p_member_id: memberId, p_action: action, p_reason: reason, p_evidence: evidence,
    p_expected_balance: expectedBalance, p_expected_updated_at: expectedUpdatedAt, p_request_id: requestId,
  }), 'No se pudo recuperar el titular familiar');
  invalidateMembersListCache();
  invalidateMemberSearchCache();
  return result;
}

export async function listFamilyMigrationRecoveryCandidates() {
  const rows = await unwrap(sb().rpc('list_family_migration_recovery_candidates'), 'No se pudieron consultar los candidatos');
  if (!Array.isArray(rows)) throw new Error('La base no confirmó los candidatos.');
  return rows;
}
