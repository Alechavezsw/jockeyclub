import { useCallback, useSyncExternalStore } from 'react';
import { getMemberDataRevision, subscribeMemberDataChanges } from '../data/memberDataEvents';

/** Revisión de cuenta propia/titular; sin socio escucha cambios de todo el padrón. */
export function useMemberDataRevision(member) {
  const id = member?.id || member?.member_id || '';
  const number = member?.memberId || member?.member_number || '';
  const principal = member?.familyPrincipalNumber || member?.family_principal || member?.meta?.familyPrincipalNumber || '';
  const getSnapshot = useCallback(() => getMemberDataRevision({
    id, memberId: number, familyPrincipalNumber: principal,
  }), [id, number, principal]);
  return useSyncExternalStore(subscribeMemberDataChanges, getSnapshot, getSnapshot);
}
