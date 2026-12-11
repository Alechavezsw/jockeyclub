import { unwrap } from '../errors';
import { sb } from './shared.js';
import { memberFromRow } from '../mappers.js';
import { publishMemberDataChange } from '../memberDataEvents.js';

function correctionState(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('No se pudo leer el estado de la corrección.');
  const member = raw.member?.member_number != null ? memberFromRow(raw.member) : raw.member;
  // Este contrato incluye la fila de members, no consulta sus relaciones.
  // Ausencia de pagos/adherentes en la respuesta no significa una lista vacía.
  if (raw.member?.member_number != null) {
    delete member.paymentHistory;
    if (!Object.hasOwn(raw.member, 'member_adherents')) delete member.adherents;
  }
  return { ...raw, member };
}

/** Lee el estado y la versión que se usan para preparar una rectificación. */
export async function getMemberDuesCorrectionState(memberId) {
  if (!memberId) throw new Error('Falta el socio de la corrección.');
  const state = correctionState(await unwrap(
    sb().rpc('get_member_dues_correction_state', { p_member_id: memberId }),
    'No se pudo leer la cuenta para corregirla',
  ));
  if (state.memberId !== memberId || state.member?.id !== memberId || !state.revision) {
    throw new Error('No se pudo verificar la cuenta seleccionada.');
  }
  return state;
}

/** La revisión es de solo lectura. Cambiar el borrador exige revisar de nuevo. */
export async function previewMemberDuesCorrection({ memberId, changes }) {
  if (!memberId || !changes) throw new Error('Faltan el socio o los cambios de la corrección.');
  const result = await unwrap(
    sb().rpc('preview_member_dues_correction', { p_member_id: memberId, p_changes: changes }),
    'No se pudo revisar la corrección',
  );
  if (!result || typeof result !== 'object' || !result.revision) {
    throw new Error('La revisión de la cuenta no devolvió una versión válida.');
  }
  return result;
}

/** Una operación en servidor: no se guarda cada mes por separado. */
export async function applyMemberDuesCorrection({ memberId, changes, expectedRevision, requestId }) {
  if (!memberId || !changes || !expectedRevision || !requestId) {
    throw new Error('Revisá la corrección antes de confirmarla.');
  }
  const result = await unwrap(
    sb().rpc('apply_member_dues_correction', {
      p_member_id: memberId, p_changes: changes,
      p_expected_revision: expectedRevision, p_request_id: requestId,
    }),
    'No se pudo confirmar la corrección completa',
  );
  if (!result?.state || (!result.applied && !result.idempotent)) {
    throw new Error('La corrección no devolvió un resultado confirmado. Actualizá la cuenta antes de continuar.');
  }
  const state = correctionState(result.state);
  const member = state.member;
  if (!result.correctionId || state.memberId !== memberId || member?.id !== memberId) {
    throw new Error('La corrección no devolvió un resultado confirmado para este socio.');
  }
  publishMemberDataChange('members', { new: {
    id: member?.id || memberId,
    member_number: state.memberNumber || member?.memberId,
    meta: member?.meta,
  } });
  return { ...result, state, member };
}
