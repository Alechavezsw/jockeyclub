/**
 * Canon de pileta por temporada (dic–mar): $ / persona del hogar,
 * hasta N personas pagan; menores de `freeUnderAgeYears` no pagan.
 */

import { isOperationalMember } from '../members/operationalVisibility';
import { ageYearsOn } from '../members/memberStats';
import {
  familyPrincipalOf,
  isFamilyDependent,
  listHouseholdIntegrantes,
  memberNumberOf,
} from '../members/households';
import { householdHasCommissionMember, isCommissionMember } from '../members/dues';
import { poolSeasonCanonDateCounts, poolSeasonWindow } from './poolSeason';

/** Ficha marcada para no cobrar el derecho a pileta. No exime la cuota social. */
export function poolCanonExemptMember(member) {
  const raw = member?.poolCanonExempt ?? member?.meta?.poolCanonExempt;
  return raw === true || raw === 'true' || raw === 't' || raw === '1';
}

export const POOL_CANON_EXEMPT_REASON = 'Exento · sin canon de pileta';

/** Defaults locales para no importar poolAccess (evita ciclo). */
const BILLING_DEFAULTS = {
  memberSeasonFee: 90000,
  maxPayingPerHousehold: 4,
  freeUnderAgeYears: 4,
};

export function householdSeasonCap(value) {
  const cap = Number(value ?? BILLING_DEFAULTS.maxPayingPerHousehold);
  return Number.isFinite(cap) ? Math.max(0, Math.min(4, Math.trunc(cap))) : 4;
}

function billingCfg(settings = {}) {
  const raw = settings && typeof settings === 'object' ? settings : {};
  const season = raw.memberSeasonFee != null
    ? Number(raw.memberSeasonFee)
    : (raw.memberDayFee != null ? Number(raw.memberDayFee) : BILLING_DEFAULTS.memberSeasonFee);
  return {
    memberSeasonFee: Math.max(0, Number.isFinite(season) ? season : BILLING_DEFAULTS.memberSeasonFee),
    maxPayingPerHousehold: householdSeasonCap(raw.maxPayingPerHousehold),
    freeUnderAgeYears: Math.max(
      4,
      Number(raw.freeUnderAgeYears ?? BILLING_DEFAULTS.freeUnderAgeYears) || 0,
    ),
  };
}

export function poolSeasonKey(today) {
  const win = poolSeasonWindow(today);
  return `${win.open}:${win.close}`;
}

/** Titular + integrantes del padrón (o el socio solo si es individual). */
export function listPoolSeasonHousehold(member, members = []) {
  if (!member) return [];
  const list = Array.isArray(members) ? members : [];
  const selfId = memberNumberOf(member);
  const principalId = isFamilyDependent(member)
    ? (familyPrincipalOf(member) || selfId)
    : selfId;
  if (!principalId) return [member];

  const byId = new Map();
  for (const row of list) {
    const id = memberNumberOf(row);
    if (id) byId.set(id, row);
  }

  const titular = byId.get(principalId)
    || (!isFamilyDependent(member) ? member : null)
    || member;
  const extras = listHouseholdIntegrantes(list, principalId);
  const out = [];
  const seen = new Set();
  for (const row of [titular, ...extras, member]) {
    const id = memberNumberOf(row) || String(row?.memberId || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(row);
  }
  if (!out.length) out.push(member);
  return out;
}

function payerSortKey(person, principalId) {
  const id = memberNumberOf(person) || '';
  const isTitular = id && id === String(principalId || '');
  // Titular primero; después mayores primero (si hay edad); luego Nº.
  const age = ageYearsOn(person?.birthDate || person?.birth_date);
  const ageRank = age == null ? 0 : age;
  return [
    isTitular ? 0 : 1,
    -ageRank,
    id,
  ];
}

/**
 * Cotización del hogar para la temporada vigente.
 * @returns {{ people: Array, payingCount: number, freeCount: number, total: number, feePerPerson: number, maxPaying: number, seasonKey: string, open: string, close: string }}
 */
export function quoteHouseholdPoolSeason(member, {
  today = new Date(),
  settings = {},
  members = [],
  accesses = [],
} = {}) {
  const cfg = billingCfg(settings);
  const fee = cfg.memberSeasonFee;
  const maxPaying = cfg.maxPayingPerHousehold;
  const freeUnder = cfg.freeUnderAgeYears;
  const win = poolSeasonWindow(today);
  const seasonKey = `${win.open}:${win.close}`;
  const household = listPoolSeasonHousehold(member, members);
  const principalId = memberNumberOf(
    household.find((p) => !isFamilyDependent(p)) || household[0],
  ) || familyPrincipalOf(member) || memberNumberOf(member);

  const ranked = [...household].toSorted((a, b) => {
    const ka = payerSortKey(a, principalId);
    const kb = payerSortKey(b, principalId);
    for (let i = 0; i < ka.length; i += 1) {
      if (ka[i] < kb[i]) return -1;
      if (ka[i] > kb[i]) return 1;
    }
    return 0;
  });

  const commissionHome = householdHasCommissionMember(
    household.find((person) => !isFamilyDependent(person)) || member,
    household,
  );
  const householdIds = new Set(ranked.map(memberNumberOf));
  const passIds = new Set();
  const paidIds = new Set();
  for (const access of accesses) {
    const id = String(access?.memberId || '');
    if (!householdIds.has(id) || !isSeasonPass(access, today, fee)) continue;
    passIds.add(id);
    if (Number(access.payment?.amount) > 0 || access.payment?.previouslyConfirmed === true) paidIds.add(id);
  }
  const slotsLeft = Math.max(0, maxPaying - paidIds.size);
  let suggested = 0;
  const people = ranked.map((person) => {
    const id = memberNumberOf(person) || String(person.memberId || '');
    const age = ageYearsOn(person?.birthDate || person?.birth_date, today);
    const alreadyPaid = passIds.has(id);
    const coveredByHousehold = !alreadyPaid && slotsLeft === 0;
    let amount = 0;
    let reason = 'Temporada ya abonada';
    let pays = paidIds.has(id);
    let canChoose = false;

    if (!alreadyPaid) {
      if (person.status && !isOperationalMember(person, today)) reason = 'Ficha no habilitada';
      else if (commissionHome || isCommissionMember(person)) reason = 'Comisión · sin canon de pileta';
      else if (poolCanonExemptMember(person)) reason = POOL_CANON_EXEMPT_REASON;
      else if (age != null && age < freeUnder) reason = `Menor de ${freeUnder} años · sin cargo`;
      else if (coveredByHousehold) reason = 'Sin cargo · tope familiar cubierto';
      else {
        canChoose = true;
        pays = suggested < slotsLeft;
        if (pays) suggested += 1;
        amount = pays ? fee : 0;
        reason = pays ? 'Paga temporada' : `Tope ${maxPaying} personas por grupo`;
      }
    }

    return {
      memberId: id,
      name: person.name || person.full_name || '',
      birthDate: person.birthDate || person.birth_date || '',
      age,
      amount,
      pays,
      reason,
      alreadyPaid,
      canChoose,
      coveredByHousehold,
      isTitular: id === String(principalId || ''),
    };
  });

  const total = people.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  return {
    people,
    payingCount: people.filter((p) => p.pays).length,
    freeCount: people.filter((p) => !p.pays).length,
    total,
    feePerPerson: fee,
    maxPaying,
    paidCount: paidIds.size,
    slotsLeft,
    freeUnderAgeYears: freeUnder,
    seasonKey,
    open: win.open,
    close: win.close,
    live: win.live,
  };
}

/**
 * Personas del grupo que todavía deben canon, en el orden recibido, hasta el tope.
 * Quien ya está sin cargo (tope, menor o temporada paga) no se marca.
 */
export function selectHouseholdCanonIds(snaps = [], cap = 4) {
  const limit = Math.max(0, Number(cap) || 0);
  const ids = [];
  for (const row of snaps) {
    if (!row?.snap?.canPayCanon) continue;
    if (ids.length >= limit) break;
    const id = String(row?.person?.memberId || row?.memberId || '');
    if (!id) continue;
    ids.push(id);
  }
  return ids;
}

/**
 * El ranking automático sugiere los primeros N. No inhabilita al resto:
 * el operador puede elegir a cualquier adulto que todavía no abonó.
 * Menor, mora o temporada ya paga siguen fuera.
 */
export function householdCanonSelectable(personQuote, {
  payBlocked = false,
  duesBlocked = false,
  freeUnderAgeYears = BILLING_DEFAULTS.freeUnderAgeYears,
} = {}) {
  if (payBlocked || duesBlocked) return false;
  if (!personQuote) return false;
  if (personQuote.alreadyPaid || personQuote.canChoose === false) return false;
  if (/sin canon/i.test(String(personQuote.reason || ''))) return false;
  if (/^Menor de/i.test(String(personQuote.reason || ''))) return false;
  const age = personQuote.age;
  const freeUnder = Math.max(4, Number(freeUnderAgeYears) || 4);
  if (age != null && age < freeUnder) return false;
  return true;
}

/** Importe del canon si el operador marcó a esa persona. El tope automático no lo deja en cero. */
export function chosenCanonAmount(personQuote, {
  selected = false,
  fee = BILLING_DEFAULTS.memberSeasonFee,
  payBlocked = false,
  duesBlocked = false,
  freeUnderAgeYears = BILLING_DEFAULTS.freeUnderAgeYears,
} = {}) {
  if (!selected) return 0;
  if (!householdCanonSelectable(personQuote, { payBlocked, duesBlocked, freeUnderAgeYears })) return 0;
  const amount = Number(fee);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

/**
 * Suma o saca un socio de la selección.
 * Al llegar al tope se conserva la selección hasta que el operador libere un lugar.
 */
export function toggleHouseholdCanonSelection(current, id, cap = null) {
  const ids = (Array.isArray(current) ? current : []).map(String).filter(Boolean);
  const key = String(id || '');
  if (!key) return ids;
  if (ids.includes(key)) return ids.filter((item) => item !== key);
  if (cap == null) return [...ids, key];
  const limit = Number(cap);
  if (!Number.isFinite(limit) || limit < 0) return [...ids, key];
  if (ids.length >= limit) return ids;
  return [...ids, key];
}

/** Importe a cobrar hoy por una persona (0 si exenta, tope o ya pagó la temporada). */
export function quotePersonPoolSeason(member, opts = {}) {
  const quote = quoteHouseholdPoolSeason(member, opts);
  const id = memberNumberOf(member) || String(member?.memberId || '');
  const row = quote.people.find((p) => String(p.memberId) === String(id));
  if (row?.canChoose && !row.pays) return { ...row, amount: quote.feePerPerson, reason: 'Paga temporada' };
  if (row) return row;
  const commission = isCommissionMember(member) || householdHasCommissionMember(member, opts.members);
  const exempt = poolCanonExemptMember(member);
  const waived = commission || exempt;
  return {
    memberId: id,
    name: member?.name || '',
    amount: waived ? 0 : billingCfg(opts.settings).memberSeasonFee,
    pays: !waived,
    reason: commission
      ? 'Comisión · sin canon de pileta'
      : (exempt ? POOL_CANON_EXEMPT_REASON : 'paga temporada'),
    alreadyPaid: false,
  };
}

export function memberHasPoolSeasonPass(accesses = [], memberId, today, settings = {}) {
  const id = String(memberId || '').replace(/\D/g, '') || String(memberId || '');
  if (!id) return false;
  const fee = billingCfg(settings).memberSeasonFee;
  return (accesses || []).some(row => String(row?.memberId || '').replace(/\D/g, '') === id
    && isSeasonPass(row, today, fee));
}

function isSeasonPass(row, today, fee) {
  if (row?.status === 'revoked' || (row?.kind && row.kind !== 'member')) return false;
  if (!poolSeasonCanonDateCounts(row?.date, today)) return false;
  const pay = row.payment || {};
  return pay.scope === 'season' || /temporada/i.test(String(pay.concept || ''))
    || (fee > 0 && Number(pay.amount) >= fee);
}
