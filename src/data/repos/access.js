import * as M from '../mappers';
import { unwrap } from '../errors';
import { todayAR } from '../../lib/arDate';
import { fetchAllRows, isUuid, sb, audit } from './shared.js';
import { assertOperationalMemberId } from './members.js';

// ---- Access ----
export async function listAccessLogs({ limit = 500, memberNumber, sinceDays } = {}) {
  let q = sb()
    .from('access_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(Math.max(1, Number(limit) || 500));
  if (memberNumber) q = q.eq('member_number', String(memberNumber));
  const days = Number(sinceDays);
  if (Number.isFinite(days) && days > 0) {
    const from = new Date();
    from.setDate(from.getDate() - Math.floor(days));
    q = q.gte('logged_on', todayAR(from));
  }
  const rows = await unwrap(q, 'No se pudieron cargar accesos');
  return (rows || []).map(M.accessLogFromRow);
}

/** Historial del día por fecha de lectura, aunque se sincronizara después. */
export async function listDeniedGateLogs(day) {
  const rows = await fetchAllRows((from, to) => sb().from('access_logs').select('*')
    .eq('logged_on', day).eq('status', 'denied')
    .order('logged_at', { ascending: false }).order('id').range(from, to),
  'No se pudieron consultar los accesos denegados');
  return rows.map(M.accessLogFromRow);
}

/** La decisión en puerta requiere el estado actual, sin cargar el padrón ni datos de portal. */
export async function getGateMember(number) {
  const [row, periods] = await Promise.all([
    unwrap(sb().from('members')
      .select('id,member_number,document_number,full_name,tier,status,photo_url,joined_at,next_due_date,outstanding_balance,meta')
      .eq('member_number', String(number)).maybeSingle(), 'No se pudo verificar la ficha en Portería'),
    unwrap(sb().rpc('gate_social_standing', { p_number: String(number) }), 'No se pudo verificar la cuota social'),
  ]);
  if (!row) return null;
  if (!Array.isArray(periods)) throw new Error('No se pudo verificar la cuota social');
  // La autorización no se toma de meta: el titular puede editar parte de su ficha.
  // Si esta consulta privada falla, la puerta sigue con sus reglas normales (sin excepción).
  let exceptions = [];
  if (!row.meta?.familyPrincipalNumber || String(row.meta.familyPrincipalNumber) === String(row.member_number)) {
    try {
      const result = await unwrap(sb().rpc('gate_admission_exceptions', { p_holder_number: String(number) }),
        'No se pudo consultar la autorización individual');
      if (Array.isArray(result)) exceptions = result;
    } catch { /* Sin autorización verificada, no se exceptúa la deuda. */ }
  }
  return { ...M.memberFromRow(row), gateSocialPeriods: periods,
    verifiedGateAdmissionExceptions: exceptions,
  };
}

/** Hora HH:MM:SS 24h — Postgres `time` rechaza formatos locales (`p. m.`, puntos, etc.). */
function toSqlTime(value) {
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      const hh = String(Math.min(23, Number(m[1]))).padStart(2, '0');
      const mm = m[2];
      const ss = (m[3] || '00').padStart(2, '0');
      return `${hh}:${mm}:${ss}`;
    }
  }
  const d = value instanceof Date ? value : new Date();
  return d.toTimeString().slice(0, 8);
}

async function findRowByClientId(table, clientId) {
  if (!clientId) return null;
  const { data, error } = await sb()
    .from(table)
    .select('*')
    .eq('meta->>clientId', clientId)
    .limit(1)
    .maybeSingle();
  if (error) return null;
  return data || null;
}

export async function insertAccessLog(log, memberDbId = null) {
  if (log.status !== 'denied') await assertOperationalMemberId(memberDbId);
  const clientId = log.id && !isUuid(log.id) ? String(log.id) : null;
  if (clientId) {
    const existing = await findRowByClientId('access_logs', clientId);
    if (existing) return M.accessLogFromRow(existing);
  }
  const row = {
    member_id: isUuid(memberDbId) ? memberDbId : null,
    member_number: log.memberId ? String(log.memberId) : null,
    member_name: log.memberName || null,
    role_label: log.role || null,
    status: log.status || 'granted',
    notes: log.notes || null,
    logged_on: log.date || todayAR(),
    logged_at: toSqlTime(log.time || new Date()),
    meta: {
      clientId,
      source: log.source || 'access_gate',
      group: log.group || '',
      activity: log.activity || '',
      ...(log.operator ? { operator: String(log.operator) } : {}),
    },
  };
  const saved = await unwrap(
    sb().from('access_logs').insert(row).select().single(),
    'No se pudo registrar acceso'
  );
  await audit('create', 'access_logs', saved.id, { status: row.status });
  return M.accessLogFromRow(saved);
}

export async function listMemberPoolAccesses(memberId, memberNumber, { limit = 120 } = {}) {
  const filters = [];
  if (memberNumber) filters.push(`member_number.eq.${memberNumber}`);
  if (memberId) filters.push(`member_id.eq.${memberId}`);
  if (!filters.length) return [];
  const rows = await unwrap(
    sb()
      .from('pool_accesses')
      .select('id, access_date, kind, status, payment_amount, payment_concept, payment_method, source, created_at')
      .or(filters.join(','))
      .order('access_date', { ascending: false })
      .limit(Math.max(1, Number(limit) || 120)),
    'No se pudo leer la pileta del socio',
  );
  return rows || [];
}

export async function listPoolAccesses({ limit = 2000 } = {}) {
  const rows = await unwrap(
    sb()
      .from('pool_accesses')
      .select('*')
      .order('enabled_at', { ascending: false })
      .limit(Math.max(1, Number(limit) || 2000)),
    'No se pudieron cargar los ingresos de pileta'
  );
  return (rows || []).map(M.poolAccessFromRow);
}

export async function listHouseholdPoolPasses(members, { previousClose, close }) {
  const numbers = members.map(person => String(person.memberId));
  const byId = new Map(members.filter(person => isUuid(person.id)).map(person => [person.id, person.memberId]));
  const read = filter => fetchAllRows((from, to) => filter(sb().from('pool_accesses').select('*')
    .eq('kind', 'member').eq('status', 'active').gt('access_date', previousClose).lte('access_date', close)
    .or('payment_amount.gt.0,meta->>paymentScope.eq.season,payment_concept.ilike.*temporada*'))
    .order('id').range(from, to), 'No se pudieron consultar los pases del grupo');
  const [current, legacy] = await Promise.all([
    numbers.length ? read(q => q.in('member_number', numbers)) : [],
    byId.size ? read(q => q.is('member_number', null).in('member_id', [...byId.keys()])) : [],
  ]);
  return [...current, ...legacy].map(row =>
    M.poolAccessFromRow({ ...row, member_number: row.member_number || byId.get(row.member_id) }));
}

function poolSaleFromRow(data) {
  if (data?.legacy) return { legacy: true };
  return {
    passes: data.passes.map(M.poolAccessFromRow),
    journal: M.journalFromRow(data.journal, data.lines),
    movement: data.movement ? M.cashMovementFromRow(data.movement) : null,
    tenders: data.tenders,
    payer: data.payer ? M.memberFromRow(data.payer) : null,
  };
}

export async function recordPoolSeasonSale({ requestId, payer, numbers, total, tenders, seasonEnd, reviewedBalance }) {
  return poolSaleFromRow(await unwrap(sb().rpc('record_pool_season_sale', {
    p_request_id: requestId, p_payer: payer, p_numbers: numbers, p_total: total,
    p_tenders: tenders, p_season_end: seasonEnd, p_reviewed_balance: reviewedBalance,
  }), 'No se pudo registrar el cobro de pileta'));
}

export async function recordPoolGuestSale({ requestId, host, guestName, withPool, total, tenders }) {
  return poolSaleFromRow(await unwrap(sb().rpc('record_pool_guest_sale', {
    p_request_id: requestId, p_host: host, p_guest_name: guestName, p_with_pool: withPool,
    p_total: total, p_tenders: tenders,
  }), 'No se pudo registrar el cobro del invitado'));
}

export async function getPoolGuestTariff(withPool) {
  return unwrap(sb().rpc('pool_guest_sale_tariff', { p_with_pool: withPool }), 'No se pudo verificar la tarifa del invitado');
}

export async function getPoolSaleReceipt({ journalId, requestId = null }) {
  return poolSaleFromRow(await unwrap(sb().rpc('pool_sale_receipt', {
    p_journal_id: journalId || null, p_request_id: requestId,
  }), 'No se pudo recuperar el comprobante de pileta'));
}

export async function insertPoolAccess(entry, memberDbId = null) {
  const clientId = entry.id && !isUuid(entry.id) ? String(entry.id) : null;
  if (clientId) {
    const existing = await findRowByClientId('pool_accesses', clientId);
    if (existing) return M.poolAccessFromRow(existing);
  }
  const memberId = isUuid(memberDbId) ? memberDbId : (isUuid(entry?.memberDbId) ? entry.memberDbId : null);
  const row = {
    access_date: entry.date || todayAR(),
    kind: entry.kind === 'guest' ? 'guest' : 'member',
    member_id: memberId,
    member_number: entry.memberId ? String(entry.memberId) : null,
    member_name: entry.memberName || null,
    guest_name: entry.guestName || null,
    host_member_number: entry.hostMemberId ? String(entry.hostMemberId) : null,
    payment_amount: Number(entry.payment?.amount) || 0,
    payment_method: entry.payment?.method || null,
    payment_concept: entry.payment?.concept || null,
    medical_expires_at: entry.medicalExpiresAt || null,
    status: entry.status === 'revoked' ? 'revoked' : 'active',
    source: entry.source || null,
    enabled_by: entry.enabledBy || null,
    enabled_at: entry.enabledAt || new Date().toISOString(),
    journal_entry_id: isUuid(entry.journalEntryId) ? entry.journalEntryId : null,
    cash_movement_id: isUuid(entry.cashMovementId) ? entry.cashMovementId : null,
    meta: {
      clientId: clientId || undefined,
      entered: entry.entered === false ? false : (entry.entered === true ? true : undefined),
      paymentScope: entry.payment?.scope || null,
      withPool: entry.payment?.withPool === true ? true : (entry.payment?.withPool === false ? false : undefined),
      passes: entry.payment?.passes != null ? Number(entry.payment.passes) : undefined,
      passesOpen: entry.payment?.passesOpen != null ? Number(entry.payment.passesOpen) : undefined,
      bookId: entry.payment?.bookId || undefined,
    },
  };
  const saved = await unwrap(
    sb().from('pool_accesses').insert(row).select().single(),
    'No se pudo guardar el ingreso de pileta'
  );
  return M.poolAccessFromRow(saved);
}

/** Descuenta un pase de una chequera ya guardada. */
export async function updatePoolGuestBook(id, passesOpen) {
  if (!isUuid(id)) return null;
  const current = await unwrap(
    sb().from('pool_accesses').select('meta').eq('id', id).maybeSingle(),
    'No se encontró la chequera',
  );
  const meta = { ...(current?.meta || {}), passesOpen: Math.max(0, Number(passesOpen) || 0) };
  await unwrap(
    sb().from('pool_accesses').update({ meta }).eq('id', id),
    'No se pudo actualizar la chequera',
  );
  return meta.passesOpen;
}

/** Canon de pileta: asiento (caja o banco) y, si es efectivo/tarjeta, movimiento de la caja abierta. */
export async function recordPoolCanon({
  amount,
  concept,
  memberDbId,
  date,
  method = 'efectivo',
  bankJournal = null,
}) {
  const data = await unwrap(
    sb().rpc('record_pool_canon', {
      p_amount: Number(amount),
      p_concept: concept || 'Derecho a pileta',
      p_member_id: isUuid(memberDbId) ? memberDbId : null,
      p_date: date || todayAR(),
      p_method: method || 'efectivo',
      p_bank_journal: bankJournal || null,
    }),
    'No se pudo registrar el derecho a pileta',
  );
  return {
    journalEntry: { id: data?.journal_entry_id || null },
    movement: { id: data?.cash_movement_id || null },
    sessionId: data?.cash_session_id || null,
    paymentMethod: data?.payment_method || method || 'efectivo',
    bankJournal: data?.bank_journal || bankJournal || null,
  };
}

/** Abre la Caja General una vez para el día. Si ya está abierta, no crea otra. */
export async function openPoolDayCash() {
  const data = await unwrap(
    sb().rpc('open_pool_day_cash'),
    'No se pudo abrir la caja del día',
  );
  return {
    id: data?.cash_session_id || null,
    cashRegisterId: data?.cash_register_id || null,
    status: 'open',
    openingBalance: Number(data?.opening_balance) || 0,
    openedAt: data?.opened_at || null,
    notes: 'Abierta al habilitar pileta',
    openedNow: Boolean(data?.opened),
  };
}

/**
 * ¿Hay una caja del día abierta? Lo responde la base: el operario de pileta y el empleado de
 * administración no pueden leer cash_sessions, así que no se puede deducir de las sesiones.
 */
export async function getPoolDayCashOpen() {
  const data = await unwrap(
    sb().rpc('is_pool_day_cash_open'),
    'No se pudo consultar la caja del día',
  );
  return data === true;
}

export async function revokePoolAccess(id) {
  if (!isUuid(id)) return null;
  const saved = await unwrap(
    sb()
      .from('pool_accesses')
      .update({ status: 'revoked', revoked_at: new Date().toISOString() })
      .eq('id', id)
      .select()
      .single(),
    'No se pudo revocar el ingreso de pileta'
  );
  return M.poolAccessFromRow(saved);
}

export async function listGuestPasses() {
  const rows = await unwrap(
    sb().from('guest_passes').select('*').order('created_at', { ascending: false }),
    'No se pudieron cargar pases'
  );
  return (rows || []).map(M.guestPassFromRow);
}

/** Un pase por su id: el molinete lo pide si el que escaneó no está en la lista cargada al entrar. */
export async function getGuestPassById(passId) {
  const id = String(passId || '').trim();
  if (!id) return null;
  const row = await unwrap(
    sb().from('guest_passes').select('*').eq('id', id).maybeSingle(),
    'No se pudo cargar el pase'
  );
  return row ? M.guestPassFromRow(row) : null;
}

/**
 * ¿La firma del QR es la de este socio? El servidor contesta sí o no (y si el socio existe):
 * el secreto no viaja al navegador del portero. Ver la migración verify_member_credential.
 */
export async function verifyMemberCredential(memberNumber, token) {
  const { data, error } = await sb().rpc('verify_member_credential', {
    p_member_number: String(memberNumber),
    p_token: String(token),
  });
  if (error) {
    const failure = new Error(error.message || 'No se pudo verificar la credencial');
    failure.code = error.code;
    throw failure;
  }
  return { found: Boolean(data?.found), valid: Boolean(data?.valid) };
}

export async function upsertGuestPass(pass, hostDbId = null) {
  const row = {
    id: pass.id,
    host_member_id: hostDbId,
    host_member_number: pass.hostMemberId,
    host_name: pass.hostName || null,
    guest_name: pass.guestName,
    pass_date: pass.date,
    status: pass.status || 'active',
    payload: pass.payload,
    meta: {
      ...(pass.meta && typeof pass.meta === 'object' ? pass.meta : {}),
      ...(pass.token ? { token: pass.token } : {}),
    },
  };
  const saved = await unwrap(
    sb().from('guest_passes').upsert(row).select().single(),
    'No se pudo guardar pase'
  );
  return M.guestPassFromRow(saved);
}
