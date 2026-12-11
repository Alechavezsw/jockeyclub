import { unwrap } from '../errors';
import { isUuid, sb } from './shared.js';

function requireMemberId(memberId) {
  if (!isUuid(memberId)) throw new Error('Seleccioná una ficha válida para la reincorporación.');
}

function requireRequest(payload) {
  requireMemberId(payload?.memberId);
  if (!isUuid(payload?.requestId)) throw new Error('Falta la identificación de esta operación. Volvé a revisarla.');
}

/** Consulta sin escrituras. La deuda y el grupo se revisan juntos en el servidor. */
export async function prepareFamilyReinstatement(memberId) {
  requireMemberId(memberId);
  const result = await unwrap(
    sb().rpc('preparar_reincorporacion_familiar', { p_member_id: memberId }),
    'No se pudo preparar la reincorporación del grupo.',
  );
  if (!result || !isUuid(result.member?.id) || !result.snapshot || !Array.isArray(result.household)
    || !Number.isFinite(result.balance)) {
    throw new Error('La consulta no devolvió una revisión completa de la deuda y el grupo.');
  }
  // Una ficha integrante se revisa desde su titular. La respuesta conserva el origen.
  if ((result.requestedMemberId || result.member.id) !== memberId) {
    throw new Error('La revisión no corresponde a la ficha seleccionada.');
  }
  return result;
}

/** Borrador de cuotas adicionales, sin escrituras. */
export async function quoteReinstatementAddedMonths(memberId, additions) {
  requireMemberId(memberId);
  const result = await unwrap(sb().rpc('cotizar_cuotas_reincorporacion', {
    p_member_id: memberId, p_additions: additions,
  }), 'No se pudieron cotizar las cuotas adicionales.');
  if (!result || !result.snapshot || !Array.isArray(result.household)
    || (additions.length && (!result.update?.manualQuoteHash || !Array.isArray(result.update.manualAdditions)))) {
    throw new Error('No se pudo verificar la nueva actualización de deuda.');
  }
  return result;
}

export async function reviewReinstatementMember(holderId, candidateId, promote, historyVersion = null) {
  requireMemberId(holderId);
  requireMemberId(candidateId);
  const person = await unwrap(sb().rpc('revisar_integrante_reincorporacion', {
    p_member_id: holderId, p_integrante_id: candidateId, p_promover: promote, p_version_historica: historyVersion,
  }), 'No se pudo revisar el vínculo familiar.');
  if (person?.id !== candidateId || !person.version || !person.toTier || !person.toLabel || person.eligible !== true) {
    throw new Error('No se pudo verificar la ficha del integrante.');
  }
  return person;
}

/** Integrantes sugeridos (inferidos de la baja familiar de LILA). Sólo lectura: cada uno se revisa y confirma aparte. */
export async function suggestReinstatementMembers(holderId) {
  requireMemberId(holderId);
  const rows = await unwrap(sb().rpc('sugerir_integrantes_reincorporacion', { p_member_id: holderId }),
    'No se pudieron consultar los integrantes sugeridos.');
  if (!Array.isArray(rows)) throw new Error('La consulta de integrantes sugeridos no devolvió una lista.');
  return rows.filter(row => isUuid(row?.id) && row.memberNumber);
}

/** Única escritura del asistente: actualiza, descuenta, cobra o financia y reincorpora. */
export async function confirmFamilyReinstatement(payload) {
  requireRequest(payload);
  if (!payload.snapshot || !Number.isFinite(payload.expectedBalance)) {
    throw new Error('Volvé a consultar la deuda antes de confirmar.');
  }
  if (!Array.isArray(payload.householdIds) || !payload.householdIds.includes(payload.memberId)
    || payload.householdIds.some(id => !isUuid(id))) {
    throw new Error('Revisá la selección del titular y su grupo familiar.');
  }
  const result = await unwrap(
    sb().rpc(payload.familyDraft ? 'confirmar_reincorporacion_con_vinculos' : 'confirmar_reincorporacion_familiar', { p_payload: payload }),
    'No se pudo confirmar la reincorporación del grupo.',
  );
  if (result?.memberId !== payload.memberId || result?.operational !== true
    || !Array.isArray(result.householdIds)
    || result.householdIds.length !== payload.householdIds.length
    || result.householdIds.some(id => !payload.householdIds.includes(id))) {
    throw new Error('No se pudo verificar la confirmación. Reintentá la misma operación para consultar su resultado.');
  }
  if (payload.familyDraft && (!Array.isArray(result.familyChanges)
    || payload.familyDraft.links.some(link => !result.familyChanges.some(row => row.memberId === link.id && row.toPrincipal))
    || (payload.familyDraft.promote && !result.familyChanges.some(row => row.memberId === payload.memberId && row.toTier === 'socio_familiar')))) {
    throw new Error('No se pudo verificar el grupo confirmado. Reintentá la misma operación.');
  }
  return result;
}

/** El servidor resuelve al titular y autoriza la lectura de su convenio. */
export async function getFamilyReinstatementPlan(memberId) {
  if (!memberId) return null;
  requireMemberId(memberId);
  const result = await unwrap(
    sb().rpc('consultar_plan_reincorporacion', { p_member_id: memberId }),
    'No se pudo consultar el plan de reincorporación.',
  );
  return validateFamilyReinstatementPlan(result);
}

/** Mismo contrato para la consulta individual y la instantánea de la cuenta. */
export function validateFamilyReinstatementPlan(result) {
  if (result == null) return null;
  if (!isUuid(result.id) || !isUuid(result.memberId) || !Array.isArray(result.installments)) {
    throw new Error('No se pudo verificar el calendario del plan de reincorporación.');
  }
  if (result.status === 'active' && (!Array.isArray(result.ledgerSources)
    || result.ledgerSources.some(source => typeof source?.id !== 'string' || !source.id
      || !Number.isFinite(source.pending) || source.pending < 0))) {
    throw new Error('No se pudo verificar la deuda original del plan. Volvé a consultar antes de cobrar.');
  }
  return result;
}

/** Cobro real y aplicación a una cuota del convenio dentro de la misma transacción. */
export async function collectFamilyReinstatementInstallment(payload) {
  requireRequest(payload);
  if (!isUuid(payload.planId) || !isUuid(payload.installmentId)
    || !Number.isFinite(payload.expectedPending) || payload.expectedPending <= 0) {
    throw new Error('Volvé a consultar la cuota del plan antes de cobrar.');
  }
  const result = await unwrap(
    sb().rpc('cobrar_cuota_plan_reincorporacion', { p_payload: payload }),
    'No se pudo registrar el cobro de la cuota del plan.',
  );
  if (!result?.payment?.id || result?.plan?.id !== payload.planId
    || result?.plan?.memberId !== payload.memberId || !Number.isFinite(result.balanceAfter)) {
    throw new Error('No se pudo verificar el recibo. Reintentá la misma operación para consultar su resultado.');
  }
  return result;
}
