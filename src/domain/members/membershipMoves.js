/** Altas y bajas Societas: clasifica motivos y les da color. */

import { readSnapshot } from '../../data/snapshots';

const EMPTY_MEMBERSHIP_MOVES_SEED = Object.freeze({
  SOCIETAS_MEMBERSHIP_MOVES_AS_OF: '',
  SOCIETAS_MEMBERSHIP_MOVES_SNAPSHOT: {},
  SOCIETAS_MEMBERSHIP_ALTAS: [],
  SOCIETAS_MEMBERSHIP_BAJAS: [],
});

/** Snapshot `societasMembershipMoves` (nombre y DNI); vacío hasta que carga (ver data/snapshots). */
export function membershipMovesSeed() {
  return readSnapshot('societasMembershipMoves', EMPTY_MEMBERSHIP_MOVES_SEED);
}

export const MEMBERSHIP_MOVE_AS_OF = '2026-10-31';
export const MEMBERSHIP_MOVE_PERIOD = { from: '2026-09-01', to: '2026-10-31' };

export const BAJA_KINDS = {
  licencia: { id: 'licencia', label: 'Licencia', color: '#c9a227' },
  mora: { id: 'mora', label: 'Mora / falta de pago', color: '#c23b3b' },
  duplicado: { id: 'duplicado', label: 'Duplicado', color: '#6b7280' },
  renuncia: { id: 'renuncia', label: 'Baja con nota', color: '#2563eb' },
  mayoria: { id: 'mayoria', label: 'Mayoridad', color: '#0d9488' },
  grupo: { id: 'grupo', label: 'Grupo familiar', color: '#7c3aed' },
  liga: { id: 'liga', label: 'Liga / no socio', color: '#ea580c' },
  reempadron: { id: 'reempadron', label: 'Reempadronado', color: '#0369a1' },
  otro: { id: 'otro', label: 'Otro', color: '#4b5563' },
};

const KIND_ORDER = [
  'mora', 'licencia', 'renuncia', 'duplicado', 'mayoria', 'grupo', 'liga', 'reempadron', 'otro',
];

/** Motivos que se ofrecen al dar de baja desde el padrón. */
export const PADRON_BAJA_OPTIONS = [
  'mora', 'licencia', 'renuncia', 'duplicado', 'mayoria', 'grupo', 'otro',
].map((id) => BAJA_KINDS[id]);

function fold(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function classifyBajaMotivo(motivo) {
  const t = fold(motivo);
  if (!t) return BAJA_KINDS.otro;
  if (/licencia/.test(t)) return BAJA_KINDS.licencia;
  if (/duplic/.test(t)) return BAJA_KINDS.duplicado;
  if (/mayor(i|ia)|26 a/.test(t)) return BAJA_KINDS.mayoria;
  if (/liga|no socio/.test(t)) return BAJA_KINDS.liga;
  if (/afiliarse nuevamente|creado nuevamente/.test(t)) return BAJA_KINDS.reempadron;
  // "MOR" suelto, "moroso/morosidad" y el typo "morodiad"/"morosidas" de Societas.
  if (/\bmor\b|\bmora\b|moros|morodiad|no pagar|falta de pago|deuda/.test(t)) return BAJA_KINDS.mora;
  if (/titularidad|pertenecer al g-f|desvincul|grupo familiar|baja familiar/.test(t)) return BAJA_KINDS.grupo;
  if (/nota|renuncia|solicit/.test(t)) return BAJA_KINDS.renuncia;
  return BAJA_KINDS.otro;
}

export function parseArDate(raw) {
  const m = String(raw || '').trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!m) return '';
  const dd = String(m[1]).padStart(2, '0');
  const mm = String(m[2]).padStart(2, '0');
  return `${m[3]}-${mm}-${dd}`;
}

export function memberMoveKey(value) {
  const n = Number.parseInt(String(value || '').replace(/\D/g, ''), 10);
  return Number.isFinite(n) ? String(n) : '';
}

export function decorateBaja(row) {
  const kind = classifyBajaMotivo(row.motivo);
  return {
    ...row,
    memberId: memberMoveKey(row.memberId),
    kind: kind.id,
    kindLabel: kind.label,
    color: kind.color,
  };
}

export function summarizeBajas(rows = []) {
  const counts = Object.fromEntries(KIND_ORDER.map((id) => [id, 0]));
  for (const row of rows) {
    const id = row.kind || classifyBajaMotivo(row.motivo).id;
    counts[id] = (counts[id] || 0) + 1;
  }
  return KIND_ORDER
    .map((id) => ({ ...BAJA_KINDS[id], count: counts[id] || 0 }))
    .filter((k) => k.count > 0);
}

function memberFlag(member, key) {
  const raw = member?.[key] ?? member?.meta?.[key];
  return raw === true || raw === 'true' || raw === 't' || raw === '1';
}

/** La reactivación posterior deja la baja vieja en la ficha, pero ya no es la baja vigente. */
function bajaSuperseded(member) {
  const registered = String(member?.bajaRegistradaAt || member?.meta?.bajaRegistradaAt || '');
  const reactivated = String(member?.reactivateRegistradaAt || member?.meta?.reactivateRegistradaAt || '');
  if (!registered || !reactivated || reactivated <= registered) return false;
  const status = String(member?.status || '').toLowerCase();
  return status === 'active' && !memberFlag(member, 'pendingBaja');
}

/** Bajas cargadas en la ficha, para sumarlas al listado de Societas. */
export function livePadronBajas(members = []) {
  return (members || []).flatMap((member) => {
    const motivo = String(member?.bajaMotivo || member?.meta?.bajaMotivo || '').trim();
    if (!motivo || bajaSuperseded(member)) return [];
    const pending = memberFlag(member, 'pendingBaja');
    const presented = member?.bajaPresentada || member?.meta?.bajaPresentada;
    if (String(member?.status || '').toLowerCase() !== 'inactive' && !pending && !presented) return [];
    const registeredAt = member?.bajaRegistradaAt || member?.meta?.bajaRegistradaAt || '';
    return [{
      memberId: member.memberId,
      name: member.name,
      documentNumber: member.documentNumber,
      date: String(presented || member?.bajaFecha || member?.meta?.bajaFecha || '').slice(0, 10),
      motivo,
      effectiveOn: String(member?.bajaFecha || member?.meta?.bajaFecha || '').slice(0, 10),
      actorName: member?.bajaActorName || member?.meta?.bajaActorName || member?.meta?.lastLifecycle?.actorName || '',
      registeredAt: registeredAt || member?.meta?.lastLifecycle?.registeredAt || '',
      fromApp: Boolean(String(registeredAt).trim()),
    }];
  });
}

/** Planilla de Societas más las bajas que ya registró la app. */
export function combineMembershipBajas(societasBajas = [], members = [], appMembers = []) {
  return uniqueBajas([
    ...livePadronBajas(appMembers),
    ...(societasBajas || []),
    ...livePadronBajas(members),
  ]);
}

export const BAJA_LICENCIA_HEADERS = [
  'Número',
  'Nombre',
  'DNI',
  'Fecha',
  'Vigencia',
  'Motivo',
  'Clasificación',
  'Registró',
];

function bajaListDate(iso) {
  const raw = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const [year, month, day] = raw.split('-');
  return `${day}/${month}/${year}`;
}

/** Separa el padrón de bajas: licencia en su lista, el resto en bajas. */
export function bajaLicenciaLists(rows = []) {
  const all = uniqueBajas(rows);
  return {
    licencias: all.filter((row) => row.kind === 'licencia'),
    bajas: all.filter((row) => row.kind !== 'licencia'),
  };
}

export function bajaLicenciaTableRows(rows = []) {
  return rows.map((row) => [
    row.memberId || '',
    row.name || '',
    row.documentNumber || '',
    bajaListDate(row.date),
    bajaListDate(row.effectiveOn),
    row.motivo || '',
    row.fromApp ? `App · ${row.kindLabel || ''}` : (row.kindLabel || ''),
    row.actorName || '',
  ]);
}

export function uniqueBajas(rows = []) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const key = `${memberMoveKey(row.memberId)}|${row.date || ''}|${fold(row.motivo)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(decorateBaja(row));
  }
  return out.toSorted((a, b) => String(b.date).localeCompare(String(a.date))
    || String(a.name).localeCompare(String(b.name), 'es'));
}

/**
 * Altas y bajas en una sola planilla: las bajas salen con el motivo ya clasificado
 * y las altas del portal posteriores al corte se suman al listado importado.
 */
export function membershipMoveExportRows({
  altas = [],
  bajas = [],
  members = [],
  periodTo = '',
} = {}) {
  const known = new Set((altas || []).map((row) => String(row.memberId)));
  const live = (members || [])
    .filter((member) => (
      member.joinDate
      && (!periodTo || member.joinDate > periodTo)
      && !known.has(String(member.memberId))
    ))
    .map((member) => ({
      move: 'Alta',
      memberId: member.memberId,
      name: member.name || '',
      documentNumber: member.documentNumber || '',
      date: member.joinDate,
      detail: 'Solicitud aprobada',
      kind: 'Alta en el portal',
    }));
  const altaRows = (altas || []).map((row) => ({
    move: 'Alta',
    memberId: row.memberId,
    name: row.name || '',
    documentNumber: row.documentNumber || '',
    date: row.date || '',
    detail: row.movimiento || row.motivo || 'Alta',
    kind: 'Alta',
  }));
  const bajaRows = uniqueBajas(bajas).map((row) => ({
    move: 'Baja',
    memberId: row.memberId,
    name: row.name || '',
    documentNumber: row.documentNumber || '',
    date: row.date || '',
    detail: row.motivo || '',
    kind: row.kindLabel,
  }));
  return [...live, ...altaRows, ...bajaRows].toSorted((a, b) => (
    String(b.date).localeCompare(String(a.date)) || a.move.localeCompare(b.move, 'es')
  ));
}
