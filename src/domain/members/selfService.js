import { duesOnJoin, toWhatsAppPhone } from './dues';
import { allocateNextMemberNumber, memberMatchesDirectoryQuery } from './households';
import { todayISODateAR } from '../../lib/arDate';
import { loginEmailFromUsername } from '../auth/credentials';
import { buildAccessInviteEmail } from './accessInviteEmail';
import { memberHasPortalAccess } from './memberAdminActions';

/** Pedidos públicos de alta y de acceso al portal. Secretaría los resuelve. */

export const ACCESS_REASONS = [
  { id: 'first_access', label: 'No tengo usuario' },
  { id: 'forgot_password', label: 'Olvidé la contraseña' },
];

export function accessReasonLabel(reason) {
  return ACCESS_REASONS.find((r) => r.id === reason)?.label || 'Pedido de acceso';
}

export function accessLookupHasUser(member) {
  return memberHasPortalAccess(member);
}

/** Si la ficha ya tiene usuario, el trámite es recuperar clave. */
export function accessReasonsForMember(member) {
  if (accessLookupHasUser(member)) {
    return ACCESS_REASONS.filter((r) => r.id === 'forgot_password');
  }
  if (member?.id || member?.memberId) {
    return ACCESS_REASONS.filter((r) => r.id === 'first_access');
  }
  return ACCESS_REASONS;
}

export function accessReasonForMember(member, reason) {
  const options = accessReasonsForMember(member);
  if (options.some((r) => r.id === reason)) return reason;
  return options[0]?.id || 'first_access';
}

/** Línea del typeahead público: si la ficha ya tiene portal, que lo diga. */
export function accessLookupPickedLine(member) {
  const who = `Socio Nº ${member?.memberId || '—'}${member?.name ? ` · ${member.name}` : ''}`;
  return accessLookupHasUser(member)
    ? `${who} · ya tiene usuario`
    : `${who} · el pedido llega a esa ficha`;
}

function digits(value) {
  return String(value || '').replace(/\D/g, '');
}

function foldName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Últimos 10 dígitos nacionales (AR) para comparar celulares. */
export function joinPhoneKey(value) {
  let d = digits(value);
  if (!d) return '';
  if (d.startsWith('549') && d.length >= 12) return d.slice(-10);
  if (d.startsWith('54') && d.length >= 11) return d.slice(-10);
  if (d.length >= 10) return d.slice(-10);
  return d;
}

export function emptyJoinConflicts() {
  return { fullName: false, documentNumber: false, phone: false };
}

export function joinConflictsFromFlags(flags = {}) {
  return {
    fullName: Boolean(flags.fullName),
    documentNumber: Boolean(flags.documentNumber),
    phone: Boolean(flags.phone),
  };
}

export function hasJoinIdentityConflict(conflicts) {
  return Boolean(conflicts?.fullName || conflicts?.documentNumber || conflicts?.phone);
}

export function joinFieldConflictHint(field) {
  if (field === 'documentNumber') return 'Ese documento ya figura en el padrón.';
  if (field === 'phone') return 'Ese celular ya figura en el padrón.';
  if (field === 'fullName') return 'Ese nombre y apellido ya figura en el padrón.';
  return '';
}

export function joinConflictMessage(conflicts) {
  const parts = [];
  if (conflicts?.documentNumber) parts.push('documento');
  if (conflicts?.phone) parts.push('celular');
  if (conflicts?.fullName) parts.push('nombre y apellido');
  if (!parts.length) return '';
  const list = parts.length === 1
    ? parts[0]
    : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
  return `Ese ${list} ya figura en el padrón. Si ya sos socio, usá “Ya soy socio”.`;
}

export class JoinIdentityTakenError extends Error {
  constructor(conflicts = emptyJoinConflicts()) {
    super(joinConflictMessage(conflicts) || 'JOIN_IDENTITY_TAKEN');
    this.name = 'JoinIdentityTakenError';
    this.code = 'JOIN_IDENTITY_TAKEN';
    this.conflicts = joinConflictsFromFlags(conflicts);
  }
}

/** Marca campos de alta que coinciden exactos con un socio existente. */
export function joinIdentityConflicts(form = {}, members = []) {
  const name = foldName(form.fullName);
  const nameOk = name.length >= 5 && name.split(' ').filter(Boolean).length >= 2;
  const doc = digits(form.documentNumber);
  const phone = joinPhoneKey(form.phone);
  let fullName = false;
  let documentNumber = false;
  let phoneTaken = false;
  for (const member of members) {
    if (nameOk && foldName(member?.name) === name) fullName = true;
    if (doc.length >= 6 && digits(member?.documentNumber) === doc) documentNumber = true;
    if (phone.length >= 8 && joinPhoneKey(member?.phone) === phone) phoneTaken = true;
  }
  return { fullName, documentNumber, phone: phoneTaken };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Candidatos por nombre/apellido (Bonilla, etc.). */
export function findMemberNameCandidates(members = [], query, { limit = 8 } = {}) {
  const q = foldName(query);
  if (q.length < 2) return [];
  const tokens = q.split(' ').filter((t) => t.length >= 2);
  const scored = [];
  for (const member of members) {
    const name = foldName(member?.name);
    if (!name) continue;
    let score;
    if (name === q) score = 100;
    else if (name.startsWith(q) || name.includes(` ${q}`)) score = 80;
    else if (name.includes(q)) score = 60;
    else if (tokens.length && tokens.every((t) => name.includes(t))) score = 50;
    else continue;
    scored.push({ member, score });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(20, Math.max(1, Number(limit) || 8)))
    .map((row) => row.member);
}

/** Busca ficha por id, Nº de socio, DNI o nombre único. */
export function matchMemberForAccessRequest(members = [], request) {
  const dbId = String(request?.memberDbId || '').trim()
    || (UUID_RE.test(String(request?.memberId || '')) ? String(request.memberId) : '');
  if (dbId) {
    const byId = members.find((m) => String(m.id) === dbId);
    if (byId) return byId;
  }
  const num = String(request?.memberNumber || request?.matchedMemberNumber || '').trim()
    || (!UUID_RE.test(String(request?.memberId || '')) ? String(request?.memberId || '').trim() : '');
  if (num) {
    const byNumber = members.find((m) => String(m.memberId || '') === num);
    if (byNumber) return byNumber;
  }
  const doc = digits(request?.documentNumber);
  if (doc.length >= 6) {
    const byDoc = members.find((m) => digits(m.documentNumber) === doc);
    if (byDoc) return byDoc;
  }
  const hits = findMemberNameCandidates(members, request?.fullName, { limit: 8 });
  return hits.length === 1 ? hits[0] : null;
}

export const ACCESS_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function accessTrailDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

/** Una ficha = un trazado. Nº de socio, si no DNI. */
export function accessRequestTrailKey(item = {}) {
  const member = accessTrailDigits(item.memberNumber);
  if (member.length >= 3) return `n:${member}`;
  const doc = accessTrailDigits(item.documentNumber);
  if (doc.length >= 6) return `d:${doc}`;
  return item.id ? `id:${item.id}` : '';
}

/** El pedido que se repite actualiza la fila. La bandeja mira esa hora, no la del alta. */
export function accessRequestActivityAt(item = {}) {
  const created = String(item.createdAt || item.created_at || '');
  const updated = String(item.updatedAt || item.updated_at || '');
  return updated > created ? updated : created;
}

export function accessRequestIsOpen(item, now = Date.now()) {
  if (!item || item.status !== 'pending') return false;
  const created = new Date(item.createdAt || 0).getTime();
  if (!Number.isFinite(created) || created <= 0) return true;
  return (now - created) < ACCESS_REQUEST_TTL_MS;
}

export function effectiveAccessStatus(item, now = Date.now()) {
  if (item?.status === 'pending' && !accessRequestIsOpen(item, now)) return 'done';
  return item?.status || 'pending';
}

/** El último pedido por ficha. Los anteriores no se muestran. */
export function oneAccessRequestTrail(list = []) {
  const sorted = [...list].sort((a, b) => accessRequestActivityAt(b).localeCompare(accessRequestActivityAt(a)));
  const seen = new Set();
  const out = [];
  for (const item of sorted) {
    const key = accessRequestTrailKey(item);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    out.push(item);
  }
  return out;
}

/** Vigentes en bandeja; el resto se mira con Listos. */
export function splitAccessRequestInbox(list = [], now = Date.now()) {
  const open = oneAccessRequestTrail((list || []).filter((item) => accessRequestIsOpen(item, now)));
  const openIds = new Set(open.map((item) => item.id));
  const hidden = (list || [])
    .filter((item) => !openIds.has(item.id))
    .sort((a, b) => accessRequestActivityAt(b).localeCompare(accessRequestActivityAt(a)));
  return { open, hidden };
}

export function mergeOpenAccessRequest(list = [], payload, now = Date.now()) {
  const key = accessRequestTrailKey(payload);
  const open = key
    ? list.find((item) => accessRequestIsOpen(item, now) && accessRequestTrailKey(item) === key)
    : null;
  if (!open) {
    return { list: [payload, ...list], item: payload, merged: false };
  }
  const item = {
    ...open,
    ...payload,
    id: open.id,
    createdAt: open.createdAt,
    status: 'pending',
    updatedAt: new Date(now).toISOString(),
  };
  return {
    list: list.map((row) => (row.id === open.id ? item : row)),
    item,
    merged: true,
  };
}

function requestSearchPerson(item) {
  return {
    name: item?.fullName || item?.name || '',
    email: item?.email || '',
    documentNumber: item?.documentNumber || '',
    phone: item?.phone || '',
    memberId: item?.memberNumber || '',
  };
}

function requestAlreadyListed(item, listedMembers) {
  const dni = String(item?.documentNumber || '').replace(/\D/g, '');
  const number = String(item?.memberNumber || '').replace(/\D/g, '');
  const uuid = item?.memberId || item?.memberDbId || '';
  return (listedMembers || []).some((member) => {
    if (uuid && member?.id && String(member.id) === String(uuid)) return true;
    const memberNumber = String(member?.memberId || '').replace(/\D/g, '');
    if (number && memberNumber && memberNumber === number) return true;
    const memberDoc = String(member?.documentNumber || '').replace(/\D/g, '');
    return dni.length >= 6 && memberDoc.length >= 6 && memberDoc === dni;
  });
}

/**
 * Solicitudes que coinciden con la misma búsqueda del padrón.
 * Un alta ya aprobada y un acceso de alguien que ya está en los resultados no se repiten.
 */
export function searchRequestDirectoryHits(query, {
  applications = [],
  accessRequests = [],
  listedMembers = [],
} = {}) {
  const raw = String(query || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.length < 2 && digits.length < 3) return [];

  const hits = [];
  for (const app of applications) {
    if (!app?.id || !memberMatchesDirectoryQuery(requestSearchPerson(app), raw)) continue;
    const approved = app.status === 'approved';
    if (approved && requestAlreadyListed(app, listedMembers)) continue;
    hits.push({
      kind: 'alta',
      id: app.id,
      name: app.fullName || 'Sin nombre',
      documentNumber: app.documentNumber || '',
      email: app.email || '',
      phone: app.phone || '',
      status: app.status || 'pending',
      createdAt: app.createdAt || '',
      source: app,
    });
  }

  for (const req of oneAccessRequestTrail(accessRequests)) {
    if (!req?.id || !memberMatchesDirectoryQuery(requestSearchPerson(req), raw)) continue;
    const status = effectiveAccessStatus(req);
    if (status !== 'pending' && requestAlreadyListed(req, listedMembers)) continue;
    hits.push({
      kind: 'acceso',
      id: req.id,
      name: req.fullName || 'Sin nombre',
      documentNumber: req.documentNumber || '',
      memberNumber: req.memberNumber || '',
      email: req.email || '',
      phone: req.phone || '',
      status,
      createdAt: req.createdAt || '',
      source: req,
    });
  }

  return hits.toSorted((a, b) => {
    const pending = (b.status === 'pending') - (a.status === 'pending');
    if (pending !== 0) return pending;
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
}

export function requestStatusLabel(status) {
  if (status === 'approved') return 'Aprobado';
  if (status === 'rejected') return 'Rechazado';
  if (status === 'done') return 'Listo';
  return 'Pendiente';
}

/** Pedidos de asociarse: “approved” = ya contactados, no dados de alta. */
export function membershipApplicationStatusLabel(status) {
  if (status === 'approved') return 'Contactado';
  return requestStatusLabel(status);
}

/** WhatsApp / mail para coordinar requisitos de ingreso (sin dar acceso). */
export function membershipInquiryContact(item) {
  const name = String(item?.fullName || '').trim() || 'hola';
  const digits = toWhatsAppPhone(item?.phone);
  const email = String(item?.email || '').trim();
  const message = `Hola ${name}, te escribimos del Jockey Club San Juan por tu solicitud para asociarte. El ingreso tiene requisitos y lo coordinamos con secretaría.`;
  const subject = 'Solicitud de ingreso · Jockey Club San Juan';
  return {
    whatsappUrl: digits
      ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}`
      : null,
    mailUrl: email
      ? `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`
      : null,
    phoneLabel: String(item?.phone || '').trim() || null,
    emailLabel: email || null,
  };
}

/** El socio ve la contraseña en pantalla. No hace falta el nombre de la secreta. */
export function accessInviteMailError(message) {
  const raw = String(message || '').trim();
  if (!raw || /RESEND_API_KEY/i.test(raw)) return '';
  return raw;
}

export function formatRequestWhen(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('es-AR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function formatRequestDate(iso) {
  if (!iso) return '—';
  const raw = String(iso).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [y, m, d] = raw.split('-');
    return `${d}/${m}/${y}`;
  }
  return formatRequestWhen(iso);
}

function dash(value) {
  const text = String(value || '').trim();
  return text || '—';
}

/** Filas de la ficha (modal + PDF). */
export function buildRequestDetail(kind, item, extras = {}) {
  const status = requestStatusLabel(item?.status);
  if (kind === 'acceso') {
    return {
      kind,
      title: 'Pedido de acceso al portal',
      subtitle: dash(item?.fullName),
      filePrefix: 'pedido-acceso',
      rows: [
        ['Nombre', dash(item?.fullName)],
        ['DNI', dash(item?.documentNumber)],
        ['Nº de socio', dash(item?.memberNumber)],
        ['Celular', dash(item?.phone)],
        ['Email', dash(item?.email)],
        ['Motivo', accessReasonLabel(item?.reason)],
        ['Estado', status],
        ['Recibido', formatRequestWhen(item?.createdAt)],
        ['Ficha en padrón', extras.matchName || 'Sin coincidencia automática'],
        ['Nota', dash(item?.notes)],
      ],
    };
  }
  const address = [item?.address, item?.city, item?.province].filter(Boolean).join(', ');
  return {
    kind,
    title: 'Quiere asociarse',
    subtitle: dash(item?.fullName),
    notice: 'Solo contactar · el ingreso tiene más requisitos (no se da alta ni acceso acá)',
    filePrefix: 'solicitud-ingreso',
    rows: [
      ['Nombre', dash(item?.fullName)],
      ['Documento', `${item?.documentType || 'DNI'} ${dash(item?.documentNumber)}`.trim()],
      ['Celular', dash(item?.phone)],
      ['Email', dash(item?.email)],
      ['Nacimiento', formatRequestDate(item?.birthDate)],
      ['Domicilio', dash(address)],
      ['Categoría pedida', extras.tierLabel || 'A definir con secretaría'],
      ['Comentario', dash(item?.notes)],
      ['Estado', membershipApplicationStatusLabel(item?.status)],
      ['Recibido', formatRequestWhen(item?.createdAt)],
      ['Ficha en padrón', extras.matchName || 'Sin coincidencia automática'],
    ],
  };
}

export const PORTAL_PUBLIC_ORIGIN = 'https://jockeyclubsj.com.ar';
export const PORTAL_WWW_ORIGIN = 'https://www.jockeyclubsj.com.ar';

export function portalLoginUrl() {
  return `${PORTAL_PUBLIC_ORIGIN}/`;
}

export function portalAccountUrl() {
  return `${PORTAL_WWW_ORIGIN}/cuenta`;
}

export function publicJoinUrl() {
  return `${PORTAL_PUBLIC_ORIGIN}/registro?tramite=alta`;
}

/** Día de ingreso en Argentina: el de la solicitud, no el de la ficha vieja. */
export function joinDateFromApplication(app, fallback = null) {
  const raw = app?.createdAt;
  if (raw) {
    const date = new Date(raw);
    if (!Number.isNaN(date.getTime())) return todayISODateAR(date);
  }
  return fallback || todayISODateAR();
}

/** Alta mínima desde una solicitud pública (sin disciplinas obligatorias). */
export function memberDraftFromApplication(app, { members = [], memberId = null } = {}) {
  const joinDate = joinDateFromApplication(app);
  const draft = {
    name: String(app?.fullName || '').trim(),
    memberId: String(memberId || '').replace(/\D/g, '') || allocateNextMemberNumber(members),
    documentType: app?.documentType || 'DNI',
    documentNumber: String(app?.documentNumber || '').trim(),
    birthDate: app?.birthDate || null,
    email: String(app?.email || '').trim(),
    phone: String(app?.phone || '').trim(),
    address: String(app?.address || '').trim(),
    city: String(app?.city || 'San Juan').trim(),
    province: String(app?.province || 'San Juan').trim(),
    nationality: 'Argentina',
    tier: app?.requestedTier || 'socio_individual',
    status: 'active',
    joinDate,
    disciplines: ['Social'],
    notes: String(app?.notes || '').trim(),
    yearsActive: 1,
    adherents: [],
    billingName: String(app?.fullName || '').trim(),
    paymentMethod: 'transferencia',
    taxCondition: 'consumidor_final',
  };
  return { ...draft, ...duesOnJoin(draft, joinDate) };
}

/**
 * Alta desde el formulario: si el DNI ya está en el padrón, no se deja
 * la ficha vieja. Se pisan nombre, contacto y la categoría pedida.
 */
export function applyJoinApplicationToMember(app, existing = null, options = {}) {
  const draft = memberDraftFromApplication(app, options);
  if (!existing) return draft;
  return {
    ...existing,
    name: draft.name || existing.name,
    documentType: draft.documentType || existing.documentType,
    documentNumber: draft.documentNumber || existing.documentNumber,
    birthDate: draft.birthDate || existing.birthDate,
    email: draft.email || existing.email,
    phone: draft.phone || existing.phone,
    address: draft.address || existing.address,
    city: draft.city || existing.city,
    province: draft.province || existing.province,
    tier: app?.requestedTier || existing.tier || draft.tier,
    status: existing.status === 'inactive' ? 'active' : (existing.status || 'active'),
    joinDate: joinDateFromApplication(app, existing.joinDate),
  };
}

/** Mensaje y links de WhatsApp / mail con usuario, clave y URL del portal. */
export function buildAccessInvite({
  name = '',
  phone = '',
  contactEmail = '',
  creds = {},
  portalUrl = '',
} = {}) {
  const url = portalUrl || portalLoginUrl();
  const username = creds.username || '';
  const email = creds.email || loginEmailFromUsername(username);
  const password = creds.password || '';
  const greeting = name ? `Hola ${name}` : 'Hola';
  const message = [
    `${greeting}, te saludamos del Jockey Club San Juan.`,
    '',
    'Ya tenés acceso al portal de socios:',
    url,
    '',
    ...(username && username.toLowerCase() !== email.toLowerCase() ? [`Usuario: ${username}`] : []),
    `Email de ingreso: ${email}`,
    `Contraseña: ${password}`,
    '',
    'Ingresá con esos datos y cambiá la contraseña cuando puedas.',
  ].join('\n');

  const digits = toWhatsAppPhone(phone);
  const mail = String(contactEmail || '').trim();
  const pack = buildAccessInviteEmail({
    name,
    username,
    loginEmail: email,
    password,
    portalUrl: url,
    logoUrl: `${PORTAL_PUBLIC_ORIGIN}/logo-jockey-club.png`,
  });
  return {
    creds: { username, email, password },
    portalUrl: url,
    contactEmail: mail,
    message,
    email: pack,
    whatsappUrl: digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : null,
    mailUrl: mail
      ? `mailto:${mail}?subject=${encodeURIComponent(pack.subject)}&body=${encodeURIComponent(message)}`
      : null,
  };
}

export function markApplicationApproved(app, member) {
  return {
    ...app,
    status: 'approved',
    memberId: member?.id || app.memberId || null,
    reviewedAt: new Date().toISOString(),
  };
}

export function markAccessApproved(req, member) {
  return {
    ...req,
    status: 'approved',
    memberDbId: member?.id || req.memberId || null,
    notes: req.notes || 'Credenciales generadas',
    reviewedAt: new Date().toISOString(),
  };
}

export function requestPdfFileName(detail) {
  const raw = String(detail?.subtitle || 'solicitud')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${detail?.filePrefix || 'solicitud'}-${raw || 'socio'}.pdf`;
}
