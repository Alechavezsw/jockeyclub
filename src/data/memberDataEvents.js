import { createCoalescedRefresh } from '../lib/coalescedRefresh';

/** Fuentes de la ficha, su cuenta y sus acuerdos. No se escriben datos al refrescar. */
export const MEMBER_DATA_TABLES = [
  'members',
  'member_payments',
  'dues_imputations',
  'member_dues_entries',
  'fee_period_closures',
  'fee_ledger_lines',
  'member_dues_periods',
  'member_payment_plans',
  'member_dues_frozen_agreements',
  'member_dues_frozen_periods',
  'dues_period_adjustments',
];

function numberKey(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return `number:${/^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, '') : text}`;
}

function idKey(value) {
  const text = String(value ?? '').trim().toLowerCase();
  return text ? `id:${text}` : '';
}

export function memberDataKeys(member) {
  if (!member || typeof member !== 'object') return [];
  return [...new Set([
    idKey(member.id || member.member_id),
    numberKey(member.memberId || member.member_number),
    numberKey(member.familyPrincipalNumber || member.family_principal || member.meta?.familyPrincipalNumber),
  ].filter(Boolean))];
}

function eventKeys(table, row) {
  if (!row || typeof row !== 'object') return [];
  return [...new Set([
    idKey(table === 'members' ? (row.id || row.member_id) : row.member_id),
    numberKey(row.member_number || row.memberNumber || row.memberId),
    numberKey(row.meta?.familyPrincipalNumber || row.family_principal || row.familyPrincipalNumber),
  ].filter(Boolean))];
}

/** Una ráfaga de una misma transacción produce una sola revisión para sus consumidores. */
export function createMemberDataEvents({ waitMs = 150, setTimer, clearTimer } = {}) {
  let revision = 0;
  let globalRevision = 0;
  let pendingGlobal = false;
  const revisions = new Map();
  const pendingKeys = new Set();
  const listeners = new Set();
  const flush = createCoalescedRefresh(() => {
    revision += 1;
    if (pendingGlobal) globalRevision = revision;
    for (const key of pendingKeys) revisions.set(key, revision);
    pendingGlobal = false;
    pendingKeys.clear();
    for (const listener of [...listeners]) listener();
  }, {
    waitMs,
    setTimer: setTimer || ((run, delay) => setTimeout(run, delay)),
    clearTimer: clearTimer || ((timer) => clearTimeout(timer)),
  });

  function publish(table, payload) {
    const keys = [...eventKeys(table, payload?.new), ...eventKeys(table, payload?.old)];
    if (!keys.length) pendingGlobal = true;
    for (const key of keys) pendingKeys.add(key);
    flush();
  }

  function getRevision(member) {
    const keys = memberDataKeys(member);
    if (!keys.length) return revision;
    // Un integrante puede conocer el número del titular sin conocer su UUID.
    // Un aviso de un pago/plan sólo trae ese UUID: releer es más seguro que omitirlo.
    const own = numberKey(member.memberId || member.member_number);
    const principal = numberKey(member.familyPrincipalNumber || member.family_principal || member.meta?.familyPrincipalNumber);
    if (principal && principal !== own) return revision;
    return Math.max(globalRevision, ...keys.map(key => revisions.get(key) || 0));
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { publish, getRevision, subscribe };
}

const memberDataEvents = createMemberDataEvents();
export const publishMemberDataChange = memberDataEvents.publish;
export const getMemberDataRevision = memberDataEvents.getRevision;
export const subscribeMemberDataChanges = memberDataEvents.subscribe;
