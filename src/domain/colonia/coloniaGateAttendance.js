import { isColoniaGuestMember } from '../members/dues';
import { familyPrincipalOf, isFamilyDependent, memberNumberOf } from '../members/households';

/**
 * Portería puede pedir el presente de Colonia para un no socio de Colonia
 * o para un integrante de su grupo. La base solo marca si esa persona es el alumno.
 */
export function shouldMarkColoniaFromGate(member, guestNumbers, holder = null) {
  if (!member) return false;
  if (isColoniaGuestMember(member)) return true;
  const principal = familyPrincipalOf(member);
  if (!principal || !isFamilyDependent(member)) return false;
  return Boolean(guestNumbers?.has(String(principal)) ||
    (memberNumberOf(holder) === String(principal) && isColoniaGuestMember(holder)));
}

export function coloniaGateStatus(result) {
  if (result?.reason === 'outside_shift') return 'Fuera del turno de Colonia. Verificá la asistencia por DNI si corresponde.';
  if (result?.reason === 'identity_review') return 'Los datos de identidad requieren revisión en Administración.';
  if (result?.reason === 'day_changed') return 'Cambió el día. Volvé a buscar al alumno.';
  if (result?.reason === 'not_found') return 'No hay una inscripción de no socio que coincida para la jornada de hoy.';
  if (result?.status === 'justificada') return 'La asistencia figura justificada.';
  if (result?.status === 'retiro_anticipado') return 'Ya figura un retiro anticipado.';
  if (result?.status === 'presente') return 'Presente registrado.';
  return '';
}
