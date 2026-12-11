import {
  isExampleMemberTier,
  isGeneratedTierId,
  isHouseholdIntegranteTierId,
  SIN_CATEGORIA_TIER,
} from './tiers';
import { isOperationalMember } from './operationalVisibility';

/**
 * Relación titular ↔ grupo familiar del padrón datita.
 * Integrante: tiene familyPrincipalNumber distinto de su propio nro.
 * Titular: el resto (incluye individuales y jefes de grupo).
 */

const STAT_COLOR_PALETTE = [
  '#3b82f6', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4',
  '#ec4899', '#f59e0b', '#14b8a6', '#f97316', '#6366f1',
  '#84cc16', '#e11d48', '#0ea5e9', '#a855f7', '#22c55e',
  '#2563eb', '#db2777', '#7c3aed', '#d97706', '#65a30d',
];

function hexToRgb(hex = '') {
  const raw = String(hex).trim().replace('#', '');
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  const n = Number.parseInt(full, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function colorDistance(a, b) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  if (!A || !B) return 0;
  return Math.hypot(A.r - B.r, A.g - B.g, A.b - B.b);
}

function isTooClose(color, used) {
  const key = String(color || '').toLowerCase();
  if (!key || key === '#94a3b8') return true;
  return used.some((u) => u === key || colorDistance(color, u) < 72);
}

function pickDistinctColor(preferred, used, index) {
  const candidate = String(preferred || '').trim();
  if (candidate && !isTooClose(candidate, used)) return candidate;
  const fromPalette = STAT_COLOR_PALETTE.find((c) => !isTooClose(c, used));
  return fromPalette || STAT_COLOR_PALETTE[index % STAT_COLOR_PALETTE.length];
}

export function assignDistinctStatColors(rows = [], reservedColors = []) {
  const used = reservedColors
    .map((c) => String(c || '').trim().toLowerCase())
    .filter(Boolean);
  return rows.map((row, index) => {
    const color = pickDistinctColor(row.color, used, index);
    used.push(color.toLowerCase());
    return { ...row, color };
  });
}

const LIST_REFRESH_FIELDS = [
  'id',
  'updatedAt',
  'memberId',
  'name',
  'phone',
  'email',
  'tier',
  'status',
  'outstandingBalance',
  'yearsActive',
  'joinDate',
  'nextDueDate',
  'overdueSince',
  'disciplines',
  'documentNumber',
  'documentType',
  'paymentMethod',
  'cardNumber',
  'profileId',
];

// Estos campos son una respuesta de la base, no un formulario incompleto.
// Cero, [] y null también confirman que se canceló o corrigió una obligación.
const LIST_ACCOUNT_FIELDS = [
  'duesOpenPeriods',
  'unpaidCapital',
  'duesFreeThrough',
  'duesCoveredThrough',
  'socialBillingExcluded',
  'socialBillingResumeFrom',
  'tennisBillingOwner',
  'tennisEnrollment',
  'frozenDuesAgreement',
  'creditBalance',
  'duesTariffRemainders',
  'feeLedgerAdminReconcile',
  'feeLedgerAdminPartialReconcile',
];

const LIST_META_FIELDS = [
  'lastPaymentDate',
  'familyPrincipalNumber',
  'familyGroupName',
  'cuotaCategories',
  'portalUsername',
  'portalProvisionedAt',
  'hasSocietasApp',
  'currentAccountAsOf',
  'bajaMotivo',
  'bajaActorName',
  'bajaRegistradaAt',
  'reactivateActorName',
  'reactivateRegistradaAt',
];

/** Campos de ficha que el padrón corto rellena vacío. No se pisan si ya estaban. */
const FICHA_KEEP_FIELDS = [
  'address',
  'city',
  'province',
  'postalCode',
  'phoneAlt',
  'gender',
  'maritalStatus',
  'nationality',
  'emergencyContact',
  'emergencyPhone',
  'billingName',
  'cuitCuil',
  'taxCondition',
  'notes',
  'photo',
  'credentialToken',
  'bloodType',
  'healthInsurance',
];

function memberKey(member) {
  return String(member?.memberId || '').trim();
}

function metaFieldPresent(value) {
  if (value == null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function keepFilled(current, incoming, key) {
  return metaFieldPresent(incoming[key]) ? incoming[key] : current[key];
}

/** La grilla trae columnas cortas. No pisa domicilio, adherentes ni pagos de la ficha. */
export function mergeMemberRecord(current, incoming) {
  if (!current) return incoming;
  if (!incoming) return current;
  if (incoming.recordScope === 'full' || current.recordScope !== 'full') {
    const next = { ...current, ...incoming };
    if (current.recordScope === 'full') {
      next.recordScope = 'full';
      for (const key of FICHA_KEEP_FIELDS) {
        next[key] = keepFilled(current, incoming, key);
      }
      if (!incoming.adherents?.length) next.adherents = current.adherents;
      if (!incoming.paymentHistory?.length) next.paymentHistory = current.paymentHistory;
    }
    // Con app gana si cualquiera de los dos ya lo detectó (DNI/mail / profile_id).
    if (current.hasApp || current.has_portal || incoming.hasApp || incoming.has_portal
      || current.profileId || incoming.profileId) {
      next.hasApp = true;
      next.has_portal = true;
      next.profileId = incoming.profileId || current.profileId || next.profileId || null;
    }
    return next;
  }
  const next = { ...current, recordScope: 'full' };
  // Una lista que sí consultó la baja puede confirmar que se levantó.
  for (const key of ['bajaFecha','pendingBaja']) {
    if (incoming[key] === undefined) continue;
    next[key] = incoming[key];
    next.meta = { ...next.meta, [key]: incoming[key] };
  }
  for (const key of LIST_REFRESH_FIELDS) {
    if (incoming[key] !== undefined) next[key] = incoming[key];
  }
  for (const key of LIST_ACCOUNT_FIELDS) {
    if (incoming[key] === undefined) continue;
    next[key] = incoming[key];
    next.meta = { ...next.meta, [key]: incoming[key] };
  }
  for (const key of LIST_META_FIELDS) {
    if (incoming[key] === undefined) continue;
    if (metaFieldPresent(incoming[key])) {
      next[key] = incoming[key];
      continue;
    }
    // Permitir cortar el vínculo familiar (null / '') al refrescar el padrón.
    if (
      (key === 'familyPrincipalNumber' || key === 'familyGroupName')
      && (incoming[key] === null || incoming[key] === '')
    ) {
      next[key] = null;
    }
  }
  return next;
}

/**
 * Recarga del padrón sin vaciar la lista.
 * Mientras `done` es false se conservan los socios que todavía no llegaron.
 * Al terminar, la bajada es la lista: el que no vino se va.
 * El orden de los que ya estaban no cambia.
 */
export function applyMemberListRefresh(previous = [], incoming = [], { done = false } = {}) {
  const incomingById = new Map();
  for (const row of incoming || []) {
    const id = memberKey(row);
    if (!id || incomingById.has(id)) continue;
    incomingById.set(id, row);
  }
  const seen = new Set();
  const out = [];
  for (const current of previous || []) {
    const id = memberKey(current);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const row = incomingById.get(id);
    if (row) {
      out.push(mergeMemberRecord(current, row));
      incomingById.delete(id);
    } else if (!done || current?.status === 'inactive' || current?.status === 'suspended') {
      out.push(current);
    }
  }
  for (const row of incomingById.values()) out.push(row);
  return out;
}

/** Une listas de socios por credencial, sin pisar la ficha más completa. */
export function mergeMembersById(primary = [], extra = [], limit = Infinity) {
  const seen = new Set();
  const out = [];
  for (const member of [...(primary || []), ...(extra || [])]) {
    const id = String(member?.memberId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(member);
    if (out.length >= limit) break;
  }
  return out;
}

export function familyPrincipalOf(member) {
  const raw = member?.familyPrincipalNumber ?? member?.meta?.familyPrincipalNumber;
  if (raw == null || raw === '') return null;
  const n = Number.parseInt(String(raw).replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? String(n) : null;
}

export function normalizePersonName(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function personDedupeKey(row) {
  const id = memberNumberOf(row);
  if (id) return `id:${id}`;
  const dni = String(row?.documentNumber || row?.document_number || '').replace(/\D/g, '');
  if (dni) return `dni:${dni}`;
  const name = normalizePersonName(row?.name || row?.full_name);
  return name ? `n:${name}` : '';
}

/** Todas las claves con las que una persona puede chocar en el grupo. */
function personDedupeAliases(row) {
  const aliases = [];
  const id = memberNumberOf(row);
  if (id) aliases.push(`id:${id}`);
  const dni = String(row?.documentNumber || row?.document_number || '').replace(/\D/g, '');
  if (dni) aliases.push(`dni:${dni}`);
  const name = normalizePersonName(row?.name || row?.full_name);
  if (name) aliases.push(`n:${name}`);
  return aliases;
}

/** Quita personas repetidas en un grupo (mismo DNI, credencial o nombre). */
export function uniqueFamilyMembers(members = []) {
  const seen = new Set();
  const out = [];
  for (const row of members || []) {
    const aliases = personDedupeAliases(row);
    if (!aliases.length) continue;
    if (aliases.some((key) => seen.has(key))) continue;
    for (const key of aliases) seen.add(key);
    out.push(row);
  }
  return out;
}

export function memberNumberOf(member) {
  const raw = member?.memberId ?? member?.member_number;
  if (raw == null || raw === '') return null;
  return String(raw).replace(/\D/g, '') || String(raw);
}

/**
 * Próxima credencial institucional (1–6 dígitos).
 * Ignora altas random de 16 dígitos para no disparar el correlativo.
 */
export function allocateNextMemberNumber(members = []) {
  const used = new Set();
  let maxClub = 0;
  for (const m of members || []) {
    const id = memberNumberOf(m);
    if (!id) continue;
    used.add(id);
    const n = Number.parseInt(id, 10);
    if (Number.isFinite(n) && n > 0 && n < 1_000_000 && n > maxClub) maxClub = n;
  }
  let next = (maxClub || 10000) + 1;
  while (used.has(String(next))) next += 1;
  return String(next);
}

function rememberFamilyMove(member, {
  next,
  groupName = '',
  reason = '',
  actorName = '',
  at = '',
  kind = 'mover',
} = {}) {
  const previous = String(familyPrincipalOf(member) || memberNumberOf(member) || '');
  const name = String(groupName || '').trim() || member?.familyGroupName || `Grupo ${next}`;
  const stamp = at || new Date().toISOString();
  const entry = {
    at: stamp,
    from: previous || null,
    to: next,
    reason: String(reason || '').trim(),
    by: String(actorName || '').trim(),
    kind,
    memberNumber: memberNumberOf(member) || null,
  };
  const prior = Array.isArray(member?.meta?.familyGroupHistory) ? member.meta.familyGroupHistory : [];
  const meta = {
    ...(member?.meta && typeof member.meta === 'object' ? member.meta : {}),
    familyPrincipalNumber: next,
    familyGroupName: name,
    familyGroupCorrection: entry,
    familyGroupHistory: [...prior, entry].slice(-40),
  };
  return {
    ...member,
    familyPrincipalNumber: next,
    familyGroupName: name,
    outstandingBalance: member?.outstandingBalance,
    meta,
  };
}

/**
 * Corrige el titular del grupo. No toca saldo, cuotas ni cobros.
 * El motivo queda en la ficha y se suma al historial.
 */
export function correctedFamilyLink(member, {
  principalNumber,
  groupName = '',
  reason = '',
  actorName = '',
  at = '',
} = {}) {
  const next = String(principalNumber || '').replace(/\D/g, '');
  const why = String(reason || '').trim();
  if (!next) throw new Error('Falta el número del titular correcto.');
  if (why.length < 8) throw new Error('Falta el motivo de la corrección (mínimo 8 caracteres).');
  const previous = String(familyPrincipalOf(member) || memberNumberOf(member) || '');
  const same = previous.replace(/^0+/, '') === next.replace(/^0+/, '');
  if (previous && same) throw new Error('Ese ya es el titular del grupo.');
  return rememberFamilyMove(member, {
    next,
    groupName,
    reason: why,
    actorName,
    at,
    kind: 'corregir',
  });
}

/** El nombre del grupo cambia de número y conserva el apellido que ya tenía. */
export function groupNameWithNumber(currentName, number, surname = '') {
  const n = String(number || '').replace(/\D/g, '');
  const current = String(currentName || '').trim();
  if (!n) return current;
  if (/^\d+\s*-/.test(current)) return current.replace(/^\d+/, n);
  const last = String(surname || '').trim().split(/\s+/).filter(Boolean).pop() || '';
  if (current && !/^\d+$/.test(current)) return `${n} - ${last || current}`;
  return last ? `${n} - ${last}` : `Grupo ${n}`;
}

/**
 * Pasa la ficha al número de grupo indicado.
 * Si la persona es el nuevo titular, el número del grupo es el suyo.
 * No toca el saldo.
 */
export function assignHouseholdPrincipal(member, {
  principalNumber,
  groupName = '',
  reason = '',
  actorName = '',
  at = '',
} = {}) {
  const next = String(principalNumber || '').replace(/\D/g, '');
  const why = String(reason || '').trim();
  if (!next) throw new Error('Falta el número del grupo.');
  if (why.length < 8) throw new Error('Falta el motivo de la corrección (mínimo 8 caracteres).');
  const self = String(memberNumberOf(member) || '');
  const previous = String(familyPrincipalOf(member) || self || '');
  const name = String(groupName || '').trim() || member?.familyGroupName || `Grupo ${next}`;
  const samePrincipal = previous.replace(/^0+/, '') === next.replace(/^0+/, '');
  const sameName = String(member?.familyGroupName || '') === name;
  if (samePrincipal && sameName) return member;
  return rememberFamilyMove(member, {
    next,
    groupName: name,
    reason: why,
    actorName,
    at,
    kind: self.replace(/^0+/, '') === next.replace(/^0+/, '') ? 'titular' : 'grupo',
  });
}

/** Integrante cargado bajo otro socio titular. */
export function isFamilyDependent(member) {
  const principal = familyPrincipalOf(member);
  const self = memberNumberOf(member);
  if (!principal || !self) return false;
  return principal !== self;
}

/** Rol visible en ficha/banner: no depende del string de parentesco. */
export function householdRoleLabel(member, principalNumber) {
  const self = memberNumberOf(member);
  const principal = String(principalNumber || familyPrincipalOf(member) || '').replace(/\D/g, '');
  if (self && principal && self === principal) return 'Titular';
  if (isFamilyDependent(member) || (self && principal && self !== principal)) return 'Integrante';
  return 'Titular';
}

/** Texto corto de cuenta/reservas para integrantes (sin montos). */
export function householdAccountHint(member) {
  if (!isFamilyDependent(member)) return null;
  const principal = familyPrincipalOf(member);
  if (!principal) return 'Cuenta y reservas van al titular (vínculo incompleto).';
  return `Cuenta y reservas del titular Nº ${principal}.`;
}

export function isTitularMember(member) {
  return !isFamilyDependent(member);
}

/** Categoría al salir del grupo: individual (AMET si venía de grupo AMET). */
export function suggestedTierAfterFamilyDetach(member) {
  const tier = String(member?.tier || '');
  if (/amet/i.test(tier)) return 'socio_individual_amet';
  return 'socio_individual';
}

/** Corta el vínculo del hogar sin cambiar categoría ni estado. */
export function clearFamilyHouseholdLink(member) {
  if (!member) return member;
  const meta = member.meta && typeof member.meta === 'object' && !Array.isArray(member.meta)
    ? { ...member.meta }
    : {};
  delete meta.familyPrincipalNumber;
  delete meta.familyGroupName;
  return {
    ...member,
    familyPrincipalNumber: null,
    familyGroupName: null,
    meta,
  };
}

/**
 * Saca a un integrante del hogar: corta familyPrincipalNumber / familyGroupName
 * y lo deja titular con categoría propia. Sigue activo en el padrón.
 * No es una baja.
 */
export function detachMemberFromFamilyGroup(member, { tier } = {}) {
  if (!member) throw new Error('Falta el socio.');
  if (!isFamilyDependent(member)) {
    throw new Error('Este socio no es integrante de un grupo familiar.');
  }
  const nextTier = String(tier || suggestedTierAfterFamilyDetach(member) || 'socio_individual').trim()
    || 'socio_individual';
  if (isHouseholdIntegranteTierId(nextTier)) {
    throw new Error('Elegí una categoría de titular (individual o familiar), no de integrante del grupo.');
  }
  const cleared = clearFamilyHouseholdLink(member);
  const relationship = String(member.relationship || '').trim();
  const keepRelationship = relationship && !/grupo\s*familiar/i.test(relationship)
    ? relationship
    : '';
  return {
    ...cleared,
    tier: nextTier,
    relationship: keepRelationship,
    updatedAt: new Date().toISOString(),
  };
}

/** Baja de un integrante: sale del padrón activo y del hogar (sin quedar colgado al titular). */
export function prepareFamilyMemberForBaja(member) {
  if (!member) throw new Error('Falta el socio.');
  if (!isFamilyDependent(member)) return member;
  return {
    ...clearFamilyHouseholdLink(member),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Titular e integrantes que todavía se pueden dar de baja o licenciar juntos.
 * El que ya está de baja no entra. El vínculo del hogar se conserva.
 */
export function householdMembersForGroupBaja(rows = []) {
  const eligible = (rows || []).filter((member) => {
    if (!member) return false;
    return String(member.status || 'active').toLowerCase() !== 'inactive';
  });
  return eligible.toSorted((a, b) => {
    const rank = (member) => (isTitularMember(member) ? 0 : 1);
    const byRole = rank(a) - rank(b);
    if (byRole !== 0) return byRole;
    return String(memberNumberOf(a) || '').localeCompare(String(memberNumberOf(b) || ''), 'es', { numeric: true });
  });
}

/** Visible en el grupo vigente. La baja efectiva no. Suspendidos sí se ven. */
export function isFamilyGroupVisibleMember(member) {
  if (isOperationalMember(member)) return true;
  const status = String(member?.status || 'active').toLowerCase();
  return status === 'suspended';
}

/** El adherente no paga ni alquila: la cuenta y las reservas son del titular. */
export function memberMayOperateAccount(member) {
  return isTitularMember(member);
}

/**
 * Ficha donde impacta un cobro: titular del grupo, o la misma si ya es titular.
 * Si el titular no está en la lista, devuelve null (no tira: la UI no debe caerse).
 */
export function billingAccountMember(member, members = []) {
  if (!member || isTitularMember(member)) return member;
  const key = familyPrincipalOf(member);
  if (!key) return null;
  const titular = (members || []).find((row) => memberNumberOf(row) === key) || null;
  return titular;
}

/** Ficha que todavía opera. Sin status se toma como activa y igual se mira la fecha de baja. */
export function isLiveMember(member, today = new Date()) {
  if (!member) return false;
  return isOperationalMember({ ...member, status: member.status || 'active' }, today);
}

/** Forma de adherente para UI / ficha a partir de un socio del padrón. */
export function householdMemberAsAdherent(member, relationship) {
  const explicit = String(relationship || '').trim();
  const stored = String(member?.relationship || member?.meta?.relationship || '').trim();
  const label = explicit
    || (stored && !/^grupo\s*familiar$/i.test(stored) ? stored : 'Grupo familiar');
  return {
    id: member.id || `gf-${memberNumberOf(member)}`,
    name: member.name || member.full_name || '—',
    relationship: label,
    tier: member.tier,
    cuotaCategories: member.cuotaCategories || (member.tier ? [member.tier] : []),
    ...((member.tennisBillingOwner ?? member.meta?.tennisBillingOwner) === 'member'
      ? { tennisBillingOwner: 'member' } : {}),
    tennisEnrollment: Object.hasOwn(member, 'tennisEnrollment')
      ? member.tennisEnrollment : member.meta?.tennisEnrollment,
    status: member.status || 'active',
    outstandingBalance: Number(member.outstandingBalance) || 0,
    disciplines: member.disciplines || [],
    photo: member.photo || member.photo_url || null,
    documentNumber: member.documentNumber || member.document_number || '',
    birthDate: member.birthDate || member.birth_date || '',
    memberId: memberNumberOf(member),
    fromPadron: true,
  };
}

/** Integrantes del padrón cuyo titular es `principalId`. */
export function listHouseholdIntegrantes(members = [], principalId) {
  const key = String(principalId || '').replace(/\D/g, '');
  if (!key) return [];
  return (members || []).filter(
    (m) => isFamilyDependent(m) && familyPrincipalOf(m) === key
  );
}

/**
 * Adjunta integrantes del padrón como adherentes del titular
 * (sin pisar adherentes ya cargados en member_adherents).
 */
export function attachHouseholdToMembers(members = []) {
  const list = Array.isArray(members) ? members : [];
  const byPrincipal = new Map();
  for (const m of list) {
    if (!isFamilyDependent(m)) continue;
    const p = familyPrincipalOf(m);
    if (!p) continue;
    if (!byPrincipal.has(p)) byPrincipal.set(p, []);
    byPrincipal.get(p).push(m);
  }
  if (!byPrincipal.size) return list;

  return list.map((m) => {
    const self = memberNumberOf(m);
    const household = self ? (byPrincipal.get(self) || []) : [];
    if (!household.length) return m;

    const householdKeys = new Set(
      household.flatMap((h) => [personDedupeKey(h), `n:${normalizePersonName(h.name || h.full_name)}`])
        .filter((k) => k && k !== 'n:')
    );
    const existing = (m.adherents || []).filter((a) => {
      const key = personDedupeKey(a);
      const nameKey = `n:${normalizePersonName(a.name)}`;
      return !householdKeys.has(key) && !householdKeys.has(nameKey);
    });
    const extras = household.map((h) => householdMemberAsAdherent(h));
    const adherents = uniqueFamilyMembers([...extras, ...existing]);
    if (!adherents.length) return m;
    return { ...m, adherents };
  });
}

/**
 * Familia a mostrar en ficha: adherentes del titular, o titular + hermanos si es integrante.
 * El padrón vivo manda: no nos quedamos con adherentes fromPadron viejos si el grupo ya cambió.
 */
export function resolveFamilyForDisplay(member, allMembers = []) {
  if (!member) return { titular: null, members: [] };

  if (isFamilyDependent(member)) {
    const principalId = familyPrincipalOf(member);
    const titular = (allMembers || []).find((m) => memberNumberOf(m) === principalId) || null;
    const siblings = listHouseholdIntegrantes(allMembers, principalId)
      .filter((m) => memberNumberOf(m) !== memberNumberOf(member));
    const fromPadron = [
      ...(titular ? [householdMemberAsAdherent(titular, 'Titular')] : []),
      ...siblings.map((m) => householdMemberAsAdherent(m)),
    ];
    const liveKeys = new Set(fromPadron.map((row) => personDedupeKey(row)).filter(Boolean));
    const manual = (member.adherents || []).filter((a) => {
      if (a?.fromPadron) return false;
      const key = personDedupeKey(a);
      return key && !liveKeys.has(key);
    });
    return { titular, members: uniqueFamilyMembers([...fromPadron, ...manual]) };
  }

  const attached = member.adherents || [];
  if (!allMembers.length) {
    return { titular: member, members: uniqueFamilyMembers(attached) };
  }
  const live = listHouseholdIntegrantes(allMembers, memberNumberOf(member))
    .map((row) => householdMemberAsAdherent(row));
  const liveKeys = new Set(live.map((row) => personDedupeKey(row)).filter(Boolean));
  const extras = attached.filter((a) => {
    if (a?.fromPadron) return false;
    const key = personDedupeKey(a);
    return key && !liveKeys.has(key);
  });
  return { titular: member, members: uniqueFamilyMembers([...live, ...extras]) };
}

/**
 * Stats de padrón respetando hogares: titulares + integrantes.
 */
function isUsefulGroupName(value) {
  const s = String(value || '').trim();
  if (s.length < 2) return false;
  return !/^\d+$/.test(s);
}

function familyFallbackName(titular, people, id) {
  const source = titular?.name || people[0]?.name || '';
  const parts = String(source).trim().split(/\s+/).filter((p) => p && p !== '—');
  const last = parts.length > 1 ? parts[parts.length - 1] : parts[0];
  return last ? `Familia ${last}` : `Grupo ${id}`;
}

function asGroupPerson(row) {
  if (!row) return null;
  return {
    id: row.id,
    memberId: memberNumberOf(row) || row.memberId || null,
    name: row.name || row.full_name || '—',
    tier: row.tier,
    status: row.status || 'active',
    documentNumber: row.documentNumber || row.document_number || '',
    phone: row.phone || '',
    outstandingBalance: Number(row.outstandingBalance) || 0,
    photo: row.photo || row.photo_url || null,
    familyGroupName: row.familyGroupName,
    familyPrincipalNumber: familyPrincipalOf(row),
    relationship: row.relationship || null,
    fromPadron: row.fromPadron !== false,
  };
}

/**
 * Hogares reales del padrón: titular + integrantes.
 * Se toca la familia y se ven los socios.
 */
export function listFamilyGroups(members = []) {
  const list = Array.isArray(members) ? members : [];
  const byNumber = new Map();
  for (const m of list) {
    const id = memberNumberOf(m);
    if (id) byNumber.set(id, m);
  }

  const groups = new Map();
  const touch = (key, patch) => {
    if (!key) return;
    const cur = groups.get(key) || { id: key, titular: null, people: [], nameHint: '' };
    if (patch.titular && !cur.titular) cur.titular = patch.titular;
    if (patch.person) cur.people.push(patch.person);
    if (isUsefulGroupName(patch.name) && !cur.nameHint) cur.nameHint = String(patch.name).trim();
    groups.set(key, cur);
  };

  for (const m of list) {
    if (!isFamilyDependent(m)) continue;
    const principal = familyPrincipalOf(m);
    touch(principal, {
      titular: byNumber.get(principal) || null,
      person: m,
      name: m.familyGroupName,
    });
  }

  for (const m of list) {
    if (isFamilyDependent(m)) continue;
    const self = memberNumberOf(m);
    if (!self) continue;
    if (groups.has(self)) {
      const g = groups.get(self);
      g.titular = g.titular || m;
      if (!g.nameHint && isUsefulGroupName(m.familyGroupName)) {
        g.nameHint = String(m.familyGroupName).trim();
      }
      continue;
    }
    const extras = (m.adherents || []).filter(Boolean);
    if (!extras.length) continue;
    touch(self, { titular: m, name: m.familyGroupName });
    for (const extra of extras) {
      const linked = extra.memberId ? byNumber.get(String(extra.memberId).replace(/\D/g, '')) : null;
      touch(self, { person: linked || extra });
    }
  }

  const out = [];
  for (const g of groups.values()) {
    const rawPeople = uniqueFamilyMembers([
      ...(g.titular ? [g.titular] : []),
      ...g.people,
    ]);
    const people = rawPeople.map(asGroupPerson).filter(Boolean);
    if (people.length < 2) continue;
    const titularId = memberNumberOf(g.titular) || g.id;
    const named = [g.nameHint, g.titular?.familyGroupName, people.find((p) => isUsefulGroupName(p.familyGroupName))?.familyGroupName]
      .find(isUsefulGroupName);
    const name = named || familyFallbackName(g.titular, people, g.id);
    out.push({
      id: g.id,
      name,
      titular: g.titular ? asGroupPerson(g.titular) : null,
      members: people.map((p) => ({
        ...p,
        role: String(p.memberId || '') === String(titularId) ? 'titular' : 'integrante',
      })),
      size: people.length,
      phone: g.titular?.phone || people.find((p) => p.phone)?.phone || '',
      tier: g.titular?.tier || people[0]?.tier,
      status: g.titular?.status || people[0]?.status || 'active',
      outstandingBalance: Number(g.titular?.outstandingBalance) || 0,
    });
  }

  return out.toSorted((a, b) => (
    String(a.name || '').localeCompare(String(b.name || ''), 'es')
    || String(a.id).localeCompare(String(b.id), 'es', { numeric: true })
  ));
}

export function foldSearchText(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Nombre, número, DNI, mail, teléfono o motivo. Ignora acentos y el orden de las palabras. */
export function memberMatchesDirectoryQuery(member, query) {
  const raw = String(query || '').trim();
  if (!raw) return true;
  const folded = foldSearchText(raw);
  const words = folded.split(/[^a-z0-9]+/).filter((word) => word.length >= 2 && /[a-z]/.test(word));
  const digits = raw.replace(/\D/g, '');
  const name = foldSearchText(member?.name);
  const email = foldSearchText(member?.email);
  const motivo = foldSearchText([member?.bajaMotivo, member?.bajaDetail].filter(Boolean).join(' '));
  const category = foldSearchText(
    Array.isArray(member?.cuotaCategories) ? member.cuotaCategories.filter(Boolean).join(' ') : '',
  );
  const id = String(member?.memberId || '').replace(/\D/g, '');
  const dni = String(member?.documentNumber || '').replace(/\D/g, '');
  const phone = `${member?.phone || ''}${member?.phoneAlt || ''}`.replace(/\D/g, '');

  const nameHit = words.length > 0
    ? words.every((word) => name.includes(word))
    : /[a-z]/.test(folded) && name.includes(folded);
  const emailHit = email
    && (folded.includes('@') || folded.includes('.') || folded.length >= 5)
    && email.includes(folded);
  const textHit = folded.length >= 2 && (motivo.includes(folded) || category.includes(folded));
  const idHit = digits.length >= 2 && (id === digits || id.includes(digits));
  const dniHit = digits.length >= 3 && (dni === digits || dni.includes(digits));
  const phoneHit = digits.length >= 6 && phone.includes(digits);
  return Boolean(nameHit || emailHit || textHit || idHit || dniHit || phoneHit);
}

/** Menor = más relevante. Prioriza coincidencia de nombre de socio. */
export function rankMemberSearchHit(member, query) {
  const raw = String(query || '').trim();
  if (!raw) return 50;
  const q = foldSearchText(raw);
  const digits = raw.replace(/\D/g, '');
  const name = foldSearchText(member?.name);
  const words = name.split(/\s+/).filter(Boolean);
  const id = String(member?.memberId || '').replace(/\D/g, '');
  const dni = String(member?.documentNumber || '').replace(/\D/g, '');
  const titularBoost = isTitularMember(member) ? 0 : 8;

  if (digits && (id === digits || dni === digits)) return 0 + titularBoost;
  if (name === q) return 1 + titularBoost;
  if (name.startsWith(q)) return 2 + titularBoost;
  if (words.some((word) => word.startsWith(q))) return 3 + titularBoost;
  if (q.split(/\s+/).filter((word) => word.length >= 2).every((word) => name.includes(word)) && q.includes(' ')) {
    return 4 + titularBoost;
  }
  if (name.includes(q)) return 4 + titularBoost;
  if (digits && (id.includes(digits) || dni.includes(digits))) return 12;
  return 20;
}

export function familyGroupMatchesQuery(group, query) {
  const raw = String(query || '').trim();
  if (!raw) return true;
  const folded = foldSearchText(raw);
  const digits = raw.replace(/\D/g, '');
  if (foldSearchText(group?.name).includes(folded)) return true;
  if (digits && String(group?.id || '').includes(digits)) return true;
  return (group?.members || []).some((member) => memberMatchesDirectoryQuery(member, raw));
}

export function buildPadronHouseholdStats(members = [], { tierCatalog = [], reservedColors = [] } = {}) {
  const list = Array.isArray(members) ? members : [];
  const titulares = [];
  const integrantes = [];

  for (const m of list) {
    if (isFamilyDependent(m)) integrantes.push(m);
    else titulares.push(m);
  }

  const liveTitulares = titulares.filter(isLiveMember);
  const liveIntegrantes = integrantes.filter(isLiveMember);
  const liveGroups = listFamilyGroups(list.filter(isLiveMember));

  const catalogById = new Map(
    (tierCatalog || []).map((t) => [String(t.id || '').toLowerCase(), t])
  );

  const byTierMap = new Map();
  for (const m of liveTitulares) {
    let id = String(m.tier || SIN_CATEGORIA_TIER).toLowerCase();
    if (isExampleMemberTier(id)) continue;
    if (isGeneratedTierId(id) || !catalogById.has(id)) id = SIN_CATEGORIA_TIER;
    const catalogTier = catalogById.get(id);
    const prev = byTierMap.get(id) || {
      id,
      name: catalogTier?.name || (id === SIN_CATEGORIA_TIER ? 'Sin categoría' : String(m.tier || 'Sin categoría')),
      color: catalogTier?.color || '',
      count: 0,
    };
    prev.count += 1;
    byTierMap.set(id, prev);
  }

  const byTier = assignDistinctStatColors(
    [...byTierMap.values()].sort((a, b) => b.count - a.count),
    reservedColors,
  );
  return {
    total: list.length,
    titulares: titulares.length,
    titularesActivos: liveTitulares.length,
    integrantes: integrantes.length,
    integrantesActivos: liveIntegrantes.length,
    gruposFamiliares: liveGroups.length,
    byTier,
  };
}
