/**
 * Canon de pileta por temporada (dic–mar): $ / persona del hogar,
 * hasta N personas pagan; menores de `freeUnderAgeYears` no pagan.
 */

import { ageYearsOn } from '../members/memberStats';
import {
  familyPrincipalOf,
  isFamilyDependent,
  listHouseholdIntegrantes,
  memberNumberOf,
} from '../members/households';
import { poolSeasonWindow } from './poolSeason';

/** Defaults locales para no importar poolAccess (evita ciclo). */
const BILLING_DEFAULTS = {
  memberSeasonFee: 90000,
  maxPayingPerHousehold: 4,
  freeUnderAgeYears: 4,
};

function billingCfg(settings = {}) {
  const raw = settings && typeof settings === 'object' ? settings : {};
  const season = raw.memberSeasonFee != null
    ? Number(raw.memberSeasonFee)
    : (raw.memberDayFee != null ? Number(raw.memberDayFee) : BILLING_DEFAULTS.memberSeasonFee);
  return {
    memberSeasonFee: Math.max(0, Number.isFinite(season) ? season : BILLING_DEFAULTS.memberSeasonFee),
    maxPayingPerHousehold: Math.max(
      0,
      Number(raw.maxPayingPerHousehold ?? BILLING_DEFAULTS.maxPayingPerHousehold) || 0,
    ),
    freeUnderAgeYears: Math.max(
      0,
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
  for (const row of [titular, ...extras]) {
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

  let payingSlots = 0;
  const people = ranked.map((person) => {
    const id = memberNumberOf(person) || String(person.memberId || '');
    const age = ageYearsOn(person?.birthDate || person?.birth_date, today);
    const alreadyPaid = memberHasPoolSeasonPass(accesses, id, today, cfg);
    let amount = fee;
    let reason = 'paga temporada';
    let pays = true;

    if (age != null && age < freeUnder) {
      amount = 0;
      pays = false;
      reason = `Menor de ${freeUnder} años · sin cargo`;
    } else if (payingSlots >= maxPaying) {
      amount = 0;
      pays = false;
      reason = `Tope ${maxPaying} personas por grupo · sin cargo`;
    } else {
      payingSlots += 1;
      if (alreadyPaid) {
        amount = 0;
        reason = 'Temporada ya abonada';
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
    if (limit && ids.length >= limit) break;
    const id = String(row?.person?.memberId || row?.memberId || '');
    if (!id) continue;
    ids.push(id);
  }
  return ids;
}

/** Importe a cobrar hoy por una persona (0 si exenta, tope o ya pagó la temporada). */
export function quotePersonPoolSeason(member, opts = {}) {
  const quote = quoteHouseholdPoolSeason(member, opts);
  const id = memberNumberOf(member) || String(member?.memberId || '');
  const row = quote.people.find((p) => String(p.memberId) === String(id));
  return row || {
    memberId: id,
    name: member?.name || '',
    amount: billingCfg(opts.settings).memberSeasonFee,
    pays: true,
    reason: 'paga temporada',
    alreadyPaid: false,
  };
}

export function memberHasPoolSeasonPass(accesses = [], memberId, today, settings = {}) {
  const id = String(memberId || '').replace(/\D/g, '') || String(memberId || '');
  if (!id) return false;
  const win = poolSeasonWindow(today);
  const fee = billingCfg(settings).memberSeasonFee;
  return (accesses || []).some((row) => {
    if (row?.status === 'revoked') return false;
    if (row?.kind && row.kind !== 'member') return false;
    const mid = String(row?.memberId || '').replace(/\D/g, '') || String(row?.memberId || '');
    if (mid !== id) return false;
    const date = String(row?.date || '').slice(0, 10);
    if (!date || date < win.open || date > win.close) return false;
    const pay = row?.payment || {};
    if (pay.scope === 'season') return true;
    if (/temporada/i.test(String(pay.concept || ''))) return true;
    const amount = Number(pay.amount) || 0;
    // Cobro de temporada (no asistencia ni pases a $0).
    if (fee > 0 && amount + 0.01 >= fee) return true;
    return false;
  });
}
