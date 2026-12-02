import { isColoniaGuestMember } from '../members/dues';
import { familyPrincipalOf, isFamilyDependent } from '../members/households';

/**
 * Portería puede pedir el presente de Colonia para un no socio de Colonia
 * o para un integrante de su grupo. La base solo marca si esa persona es el alumno.
 */
export function shouldMarkColoniaFromGate(member, guestNumbers) {
  if (!member) return false;
  if (isColoniaGuestMember(member)) return true;
  const principal = familyPrincipalOf(member);
  if (!principal || !guestNumbers?.has(String(principal))) return false;
  return isFamilyDependent(member);
}
