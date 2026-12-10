import { foldSearchText, rankMemberSearchHit } from '../../domain/members/households';
import { filterOperationalSearchHits } from '../../domain/members/memberDuplicates';

export const MEMBER_LOOKUP_CAP = 16;

/** Misma puerta que el padrón, portería y comprobantes: 2 letras o 3 dígitos. */
export function directoryQueryReady(raw) {
  const text = String(raw || '').trim();
  const digits = text.replace(/\D/g, '');
  return text.length >= 2 || digits.length >= 3;
}

function withName(member) {
  if (!member || member.name || !member.fullName) return member;
  return { ...member, name: member.fullName };
}

function lowerBound(list, key, get) {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (get(list[mid]) < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function walkPrefix(list, key, get, limit, onItem) {
  if (!key || !list?.length) return;
  let i = lowerBound(list, key, get);
  let seen = 0;
  while (i < list.length && seen < limit) {
    const value = get(list[i]);
    if (!value.startsWith(key)) break;
    if (onItem(list[i]) !== false) seen += 1;
    i += 1;
  }
}

/** Nombre, número y DNI ya ordenados. La tecla no recorre el padrón. */
export function buildMemberLookupIndex(members) {
  const rows = [];
  const byId = new Map();
  const byDni = new Map();
  for (const member of members || []) {
    const row = withName(member);
    const id = String(row?.memberId || '');
    if (!id) continue;
    const entry = {
      row,
      name: foldSearchText(row.name),
      email: foldSearchText(row.email),
      idDigits: id.replace(/\D/g, ''),
      dni: String(row.documentNumber || row.dni || '').replace(/\D/g, ''),
      phones: [row.phone, row.phoneAlt].map(value => String(value || '').replace(/\D/g, '')),
    };
    rows.push(entry);
    if (entry.idDigits) {
      const list = byId.get(entry.idDigits);
      if (list) list.push(entry);
      else byId.set(entry.idDigits, [entry]);
    }
    if (entry.dni) {
      const list = byDni.get(entry.dni);
      if (list) list.push(entry);
      else byDni.set(entry.dni, [entry]);
    }
  }
  // La búsqueda binaria y la ordenación deben usar el mismo orden de claves.
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const names = rows.toSorted((a, b) => compare(a.name, b.name));
  const words = [];
  for (const entry of rows) {
    for (const word of entry.name.split(/[^a-z0-9]+/)) {
      if (word.length >= 2) words.push({ word, entry });
    }
  }
  words.sort((a, b) => compare(a.word, b.word));
  const ids = rows.filter((entry) => entry.idDigits).toSorted((a, b) => compare(a.idDigits, b.idDigits));
  const dnis = rows.filter((entry) => entry.dni).toSorted((a, b) => compare(a.dni, b.dni));
  const phones = rows.flatMap(entry => entry.phones.filter(phone => phone.length >= 6).map(phone => ({ phone, entry })));
  phones.sort((a, b) => compare(a.phone, b.phone));
  const emails = rows.filter((entry) => entry.email).toSorted((a, b) => compare(a.email, b.email));
  return {
    count: rows.length,
    byId,
    byDni,
    names,
    words,
    ids,
    dnis,
    phones,
    emails,
  };
}

/**
 * Cruza el índice local con el lookup del servidor.
 * Vacío o por debajo del umbral: nada. Nunca el padrón entero.
 */
function remember(found, entry, rank) {
  const id = String(entry?.row?.memberId || '');
  if (!id) return;
  const prev = found.get(id);
  if (!prev || rank < prev.rank) found.set(id, { row: entry.row, rank, name: entry.name || '' });
}

export function searchMemberLookup(index, remoteRows, raw) {
  const query = String(raw || '').trim();
  if (!directoryQueryReady(query) || !index || Array.isArray(index)) return [];
  const folded = foldSearchText(query);
  const words = folded.split(/[^a-z0-9]+/).filter((word) => word.length >= 2 && /[a-z]/.test(word));
  const digits = query.replace(/\D/g, '');
  const letters = /[a-z]/.test(folded);
  const found = new Map();
  const pool = 24;

  if (digits && !letters) {
    for (const entry of index.byId.get(digits) || []) remember(found, entry, 0);
    for (const entry of index.byDni.get(digits) || []) remember(found, entry, 0);
    walkDigits(index.ids, digits, (entry) => entry.idDigits, found);
    walkDigits(index.dnis, digits, (entry) => entry.dni, found);
    if (digits.length >= 6) {
      walkPrefix(index.phones, digits, item => item.phone, pool, item => remember(found, item.entry, item.phone === digits ? 0 : 12));
    }
  } else {
    const first = words[0] || folded;
    const addName = (entry) => {
      if (found.has(String(entry.row.memberId)) || !words.every(word => entry.name.includes(word))) return false;
      const rank = entry.name === folded ? 1 : entry.name.startsWith(folded) ? 2 : 3;
      remember(found, entry, rank);
      return true;
    };
    walkPrefix(index.names, folded, entry => entry.name, pool, addName);
    walkPrefix(index.names, first, entry => entry.name, pool, addName);
    walkPrefix(index.words, first, item => item.word, pool, item => addName(item.entry));
    if (folded.includes('@') || (folded.includes('.') && folded.length >= 5)) {
      walkPrefix(index.emails, folded, (entry) => entry.email, pool, (entry) => remember(found, entry, 8));
    }
  }

  for (const member of remoteRows || []) {
    const row = withName(member);
    const id = String(row?.memberId || '');
    // La RPC también busca por teléfono y correo, aunque su respuesta no exponga esos campos.
    if (!id || found.has(id)) continue;
    found.set(id, { row, rank: rankMemberSearchHit(row, query), name: foldSearchText(row.name) });
  }

  return filterOperationalSearchHits([...found.values()].map((item) => item.row), query)
    .toSorted((a, b) => {
      const left = found.get(String(a.memberId));
      const right = found.get(String(b.memberId));
      const rank = (left?.rank ?? 20) - (right?.rank ?? 20);
      if (rank !== 0) return rank;
      return String(left?.name || '').localeCompare(String(right?.name || ''));
    })
    .slice(0, MEMBER_LOOKUP_CAP);
}

function walkDigits(list, digits, get, found) {
  walkPrefix(list, digits, get, 24, (entry) => {
    const value = get(entry);
    const rank = value === digits ? 0 : 12;
    remember(found, entry, rank);
  });
}

export function combineMemberLookup(localMembers, remoteRows, raw) {
  return searchMemberLookup(buildMemberLookupIndex(localMembers), remoteRows, raw);
}
