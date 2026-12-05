import { foldSearchText, memberMatchesDirectoryQuery, rankMemberSearchHit } from '../../domain/members/households';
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

function entryMatches(entry, folded, words, digits) {
  const nameHit = words.length > 0
    ? words.every((word) => entry.name.includes(word))
    : /[a-z]/.test(folded) && entry.name.includes(folded);
  const emailHit = entry.email
    && (folded.includes('@') || folded.includes('.') || folded.length >= 5)
    && entry.email.includes(folded);
  const textHit = folded.length >= 2 && (entry.motivo.includes(folded) || entry.category.includes(folded));
  const idHit = digits.length >= 2 && (entry.idDigits === digits || entry.idDigits.includes(digits));
  const dniHit = digits.length >= 3 && (entry.dni === digits || entry.dni.includes(digits));
  const phoneHit = digits.length >= 6 && entry.phone.includes(digits);
  return nameHit || emailHit || textHit || idHit || dniHit || phoneHit;
}

/** Nombre, número y DNI ya normalizados. Se arma una vez por padrón. */
export function buildMemberLookupIndex(members) {
  const rows = [];
  for (const member of members || []) {
    const row = withName(member);
    const id = String(row?.memberId || '');
    if (!id) continue;
    rows.push({
      row,
      name: foldSearchText(row.name),
      email: foldSearchText(row.email),
      motivo: foldSearchText([row.bajaMotivo, row.bajaDetail].filter(Boolean).join(' ')),
      category: foldSearchText(Array.isArray(row.cuotaCategories) ? row.cuotaCategories.filter(Boolean).join(' ') : ''),
      idDigits: id.replace(/\D/g, ''),
      dni: String(row.documentNumber || row.dni || '').replace(/\D/g, ''),
      phone: `${row.phone || ''}${row.phoneAlt || ''}`.replace(/\D/g, ''),
    });
  }
  return rows;
}

/**
 * Cruza el índice local con el lookup del servidor.
 * Vacío o por debajo del umbral: nada. Nunca el padrón entero.
 */
export function searchMemberLookup(index, remoteRows, raw) {
  const query = String(raw || '').trim();
  if (!directoryQueryReady(query)) return [];
  const folded = foldSearchText(query);
  const words = folded.split(/[^a-z0-9]+/).filter((word) => word.length >= 2 && /[a-z]/.test(word));
  const digits = query.replace(/\D/g, '');
  const byId = new Map();
  for (const entry of index || []) {
    if (!entry.row || !entryMatches(entry, folded, words, digits)) continue;
    const id = String(entry.row.memberId);
    if (!byId.has(id)) byId.set(id, entry.row);
  }
  for (const member of remoteRows || []) {
    const row = withName(member);
    const id = String(row?.memberId || '');
    if (!id || byId.has(id) || !memberMatchesDirectoryQuery(row, query)) continue;
    byId.set(id, row);
  }
  return filterOperationalSearchHits([...byId.values()], query)
    .toSorted((a, b) => {
      const rank = rankMemberSearchHit(a, query) - rankMemberSearchHit(b, query);
      if (rank !== 0) return rank;
      return String(a.name || '').localeCompare(String(b.name || ''), 'es');
    })
    .slice(0, MEMBER_LOOKUP_CAP);
}

export function combineMemberLookup(localMembers, remoteRows, raw) {
  return searchMemberLookup(buildMemberLookupIndex(localMembers), remoteRows, raw);
}
