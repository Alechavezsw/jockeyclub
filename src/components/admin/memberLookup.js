import { memberMatchesDirectoryQuery, rankMemberSearchHit } from '../../domain/members/households';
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

/**
 * Cruza lo que ya está en memoria con el lookup del servidor.
 * Vacío o por debajo del umbral: nada. Nunca el padrón entero.
 */
export function combineMemberLookup(localMembers, remoteRows, raw) {
  const query = String(raw || '').trim();
  if (!directoryQueryReady(query)) return [];
  const byId = new Map();
  const consider = (member) => {
    const row = withName(member);
    if (!row || !memberMatchesDirectoryQuery(row, query)) return;
    const id = String(row.memberId || '');
    if (!id || byId.has(id)) return;
    byId.set(id, row);
  };
  for (const member of localMembers || []) consider(member);
  for (const member of remoteRows || []) consider(member);
  return filterOperationalSearchHits([...byId.values()], query)
    .toSorted((a, b) => {
      const rank = rankMemberSearchHit(a, query) - rankMemberSearchHit(b, query);
      if (rank !== 0) return rank;
      return String(a.name || '').localeCompare(String(b.name || ''), 'es');
    })
    .slice(0, MEMBER_LOOKUP_CAP);
}
