import { poolVisitCounts } from '../pool/poolAccess';
import { getTierDisplayName } from '../members/tiers';
import { AR_TZ, todayISODateAR } from '../../lib/arDate';

/** Entrada de historial de molinete / Control QR. */

export const ACCESS_ACTIVITIES = [
  'Ingreso sede',
  'Ingreso pileta',
  'Ingreso con deuda',
  'Acceso denegado',
  'Pase invitado',
  'QR inválido',
  'No empadronado',
  'Sin verificar',
];

export const ACCESS_GROUPS = ['Socio', 'Invitado', '—'];

const gateClock = new Intl.DateTimeFormat('en-GB', { timeZone: AR_TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function clockTime(date = new Date()) {
  return gateClock.format(date);
}

function todayIso(date = new Date()) {
  return todayISODateAR(date);
}

export const GATE_HISTORY_PAGE = 8;

function addDaysISO(iso, days) {
  const raw = String(iso || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const [y, m, d] = raw.split('-').map(Number);
  const next = new Date(y, m - 1, d + Number(days || 0), 12, 0, 0);
  const yy = next.getFullYear();
  const mm = String(next.getMonth() + 1).padStart(2, '0');
  const dd = String(next.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Día del club de un log. Los viejos usaban fecha UTC (de noche caían en el día siguiente). */
export function clubDayOfAccessLog(log = {}) {
  const n = normalizeAccessLog(log);
  const d = n.date || '';
  if (!d) return '';
  if (n.daySource === 'ar' || n.source === 'pool' || String(n.id).startsWith('pool-log-')) {
    return d;
  }
  const hour = Number(String(n.time || '').slice(0, 2));
  if (Number.isFinite(hour) && hour >= 21) return addDaysISO(d, -1);
  return d;
}

/** Lecturas del día del club (San Juan). Al cambiar el día, la lista arranca vacía. */
export function accessLogsForClubDay(logs = [], day = todayISODateAR()) {
  return (logs || [])
    .map(normalizeAccessLog)
    .filter((log) => clubDayOfAccessLog(log) === day)
    .toSorted((a, b) => {
      const da = `${a.date || ''}T${a.time || '00:00:00'}`;
      const db = `${b.date || ''}T${b.time || '00:00:00'}`;
      return db.localeCompare(da);
    });
}

export function tierToGroup(tier) {
  if (!tier) return '—';
  return getTierDisplayName(tier) || 'Socio';
}

export function groupFromRoleLabel(role = '') {
  const r = String(role);
  if (/invitado/i.test(r)) return 'Invitado';
  if (/socio/i.test(r)) return 'Socio';
  return r.trim() || '—';
}

export function buildAccessLogEntry({
  memberName,
  memberId,
  memberDbId = null,
  role = '',
  status = 'granted',
  notes = '',
  group = '',
  activity = '',
  source = 'access_gate',
  operator = '',
  at = new Date(),
} = {}) {
  const resolvedGroup = group || groupFromRoleLabel(role);
  const resolvedActivity = activity
    || (status === 'granted' ? 'Ingreso sede' : 'Acceso denegado');

  return {
    id: `log-${at.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    date: todayIso(at),
    daySource: 'ar',
    time: clockTime(at),
    memberName: memberName || '—',
    memberId: memberId || null,
    ...(memberDbId ? { memberDbId } : {}),
    role,
    group: resolvedGroup,
    activity: resolvedActivity,
    status,
    notes,
    source,
    ...(operator ? { operator } : {}),
  };
}

/** Lecturas de portería que cuentan como «ya entró»: las de la sede, no pileta ni denegados. */
const GATE_IN_ACTIVITIES = new Set(['Ingreso sede', 'Ingreso con deuda']);

function secondsOfDay(time) {
  const m = String(time || '').match(/^(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

/**
 * ¿Este socio ya pasó hace poco? Sirve para avisar en el molinete («ya ingresó hace 7 min»):
 * un QR mandado por WhatsApp o prestado se nota porque la misma credencial entra dos veces.
 * Solo avisa: quien decide es el portero (puede haber salido y vuelto).
 * @returns {{ secondsAgo: number, minutesAgo: number, time: string } | null}
 */
export function recentEntryFor(logs = [], memberId, { now = new Date(), windowMinutes = 20 } = {}) {
  const key = String(memberId || '').trim();
  if (!key) return null;
  const day = todayIso(now);
  const nowSec = secondsOfDay(clockTime(now));
  let best = null;
  for (const raw of logs || []) {
    const log = normalizeAccessLog(raw);
    if (String(log.memberId || '').trim() !== key || log.status !== 'granted') continue;
    if (!GATE_IN_ACTIVITIES.has(log.activity)) continue;
    if (clubDayOfAccessLog(log) !== day) continue;
    const sec = secondsOfDay(log.time);
    if (sec == null || nowSec == null) continue;
    const ago = Math.max(0, nowSec - sec);
    if (ago > windowMinutes * 60) continue;
    if (!best || ago < best.secondsAgo) {
      best = { secondsAgo: ago, minutesAgo: Math.floor(ago / 60), time: log.time };
    }
  }
  return best;
}

export function recentEntryLabel(hit) {
  if (!hit) return '';
  if (hit.secondsAgo < 45) return 'Ya ingresó hace instantes';
  if (hit.minutesAgo < 1) return 'Ya ingresó hace menos de 1 min';
  return `Ya ingresó hace ${hit.minutesAgo} min`;
}

/** Normaliza logs viejos que no traían group/activity. */
export function normalizeAccessLog(log = {}) {
  return {
    ...log,
    group: log.group || groupFromRoleLabel(log.role),
    activity: log.activity
      || (log.status === 'granted'
        ? (/invitado/i.test(log.role || '') ? 'Pase invitado' : 'Ingreso sede')
        : 'Acceso denegado'),
  };
}

/** Misma lectura grabada dos veces (Strict Mode / insert doble). */
export function accessLogDedupeKey(log = {}) {
  const n = normalizeAccessLog(log);
  const clientId = n.clientId || n.meta?.clientId || '';
  if (clientId) return `cid:${clientId}`;
  if (String(n.id || '').startsWith('log-')) return `cid:${n.id}`;
  if (String(n.id || '').startsWith('pool-log-')) return `cid:${n.id}`;
  return [
    n.memberId || n.memberName || '',
    n.date || '',
    String(n.time || '').slice(0, 5),
    n.activity || n.notes || '',
    n.status || '',
  ].join('|');
}

export function dedupeAccessLogs(logs = []) {
  const seen = new Set();
  const out = [];
  for (const log of logs || []) {
    const key = accessLogDedupeKey(log);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(log);
  }
  return out;
}

export function filterAccessLogs(logs = [], {
  query = '',
  status = 'all',
  group = 'all',
  activity = 'all',
  dateFrom = '',
  dateTo = '',
  day = '',
} = {}) {
  const q = String(query || '').trim().toLowerCase();
  return (logs || [])
    .map(normalizeAccessLog)
    .filter((log) => {
      if (day && clubDayOfAccessLog(log) !== day) return false;
      if (dateFrom && clubDayOfAccessLog(log) < dateFrom) return false;
      if (dateTo && clubDayOfAccessLog(log) > dateTo) return false;
      if (status !== 'all' && log.status !== status) return false;
      if (group !== 'all' && log.group !== group) return false;
      if (activity === 'Acceso denegado') {
        if (!log.activity.startsWith('Acceso denegado')) return false;
      } else if (activity !== 'all' && log.activity !== activity) return false;
      if (!q) return true;
      const digits = q.replace(/\D/g, '');
      const hay = [
        log.memberName,
        log.memberId,
        log.group,
        log.activity,
        log.role,
        log.notes,
        log.date,
        log.time,
      ].join(' ').toLowerCase();
      if (hay.includes(q)) return true;
      if (digits.length >= 3) {
        const idDigits = String(log.memberId || '').replace(/\D/g, '');
        const noteDigits = String(log.notes || '').replace(/\D/g, '');
        if (idDigits.includes(digits) || noteDigits.includes(digits)) return true;
      }
      return false;
    })
    .sort((a, b) => {
      const da = `${a.date || ''}T${a.time || '00:00:00'}`;
      const db = `${b.date || ''}T${b.time || '00:00:00'}`;
      return db.localeCompare(da);
    });
}

/** Convierte un ingreso de pileta al shape de /panel/access. */
export function poolIngressToAccessLog(access) {
  if (!access || access.status === 'revoked' || !poolVisitCounts(access)) return null;
  const rawAt = access.enabledAt || (access.date ? `${access.date}T12:00:00` : null);
  const at = rawAt ? new Date(rawAt) : new Date();
  const time = Number.isNaN(at.getTime()) ? '12:00:00' : at.toTimeString().slice(0, 8);
  const isGuest = access.kind === 'guest';
  const attended = access.payment?.method === 'asistencia' || access.source === 'attendance';
  return {
    id: `pool-log-${access.id}`,
    date: access.date || todayIso(at),
    time,
    memberName: isGuest ? (access.guestName || 'Invitado') : (access.memberName || 'Socio'),
    memberId: access.memberId || null,
    role: isGuest ? 'Invitado pileta' : 'Pileta',
    group: isGuest ? 'Invitado' : 'Socio',
    activity: 'Ingreso pileta',
    status: 'granted',
    notes: isGuest
      ? `Pileta · invitado de ${access.memberName || 'socio'}`
      : attended
        ? 'Pileta · asistió'
        : 'Pileta · canon',
    source: 'pool',
  };
}

export function mergeAccessLogsWithPool(entryLogs = [], poolAccesses = []) {
  const fromPool = (poolAccesses || []).map(poolIngressToAccessLog).filter(Boolean);
  // El historial puede contener un espejo viejo de un cobro que nunca fue asistencia.
  const linkedLogs = new Set();
  for (const row of poolAccesses || []) {
    if (row?.id) linkedLogs.add(`pool-log-${row.id}`);
    if (row?.clientId) linkedLogs.add(`pool-log-${row.clientId}`);
  }
  const seen = new Set(
    fromPool.map((log) => `${log.memberId}|${log.date}|${log.activity}|${log.memberName}`),
  );
  const extras = (entryLogs || []).filter((log) => {
    const n = normalizeAccessLog(log);
    const pileta = n.activity === 'Ingreso pileta' || n.source === 'pool' || String(n.id).startsWith('pool-log-');
    if (!pileta) return true;
    if (linkedLogs.has(n.clientId || n.meta?.clientId) || linkedLogs.has(n.id)) return false;
    const key = `${n.memberId}|${n.date}|${n.activity || 'Ingreso pileta'}|${n.memberName}`;
    if (seen.has(key) || seen.has(String(n.id))) return false;
    seen.add(key);
    return true;
  });
  return [...fromPool, ...extras];
}

/** Conteos por día YYYY-MM-DD dentro del mes. */
export function accessCountsByDay(logs = [], year, monthIndex) {
  const prefix = `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
  const map = {};
  (logs || []).forEach((log) => {
    const d = clubDayOfAccessLog(log);
    if (!d || !d.startsWith(prefix)) return;
    if (!map[d]) map[d] = { total: 0, granted: 0, denied: 0 };
    map[d].total += 1;
    if (log.status === 'granted') map[d].granted += 1;
    else map[d].denied += 1;
  });
  return map;
}
