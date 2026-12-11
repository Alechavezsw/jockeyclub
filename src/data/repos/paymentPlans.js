import { unwrap } from '../errors';
import { sb } from './shared.js';
import { paymentPlanFromRow } from '../../domain/members/paymentPlan.js';
import { applyMemberDuesCorrection, previewMemberDuesCorrection } from './duesCorrections.js';

/** Plan de pagos de la ficha. Null si no hay. */
export async function listMemberPaymentPlan(memberDbId) {
  if (!memberDbId) return null;
  const row = await unwrap(
    sb()
      .from('member_payment_plans')
      .select('*')
      .eq('member_id', memberDbId)
      .maybeSingle(),
    'No se pudo leer el plan de pagos',
  );
  return paymentPlanFromRow(row);
}

/** Compatibilidad: toda escritura de plan atraviesa la rectificación del servidor. */
export async function saveMemberPaymentPlan(memberDbId, plan, { requestId = globalThis.crypto.randomUUID() } = {}) {
  if (!memberDbId || !plan) throw new Error('Falta el socio o el plan.');
  const changes = {
    version: 1,
    reason: String(plan.note || 'Registro autorizado del plan de pagos de la ficha').trim(),
    periods: [],
    paymentPlan: { action: plan.status === 'closed' ? 'close' : 'replace', value: plan },
  };
  const preview = await previewMemberDuesCorrection({ memberId: memberDbId, changes });
  if (!preview.canApply) {
    throw new Error((preview.blockers || []).map(item => typeof item === 'string' ? item : item.message).filter(Boolean).join(' ') || 'El plan necesita una corrección de sus cuotas. Revisalo en Corregir deuda.');
  }
  const result = await applyMemberDuesCorrection({ memberId: memberDbId, changes,
    expectedRevision: preview.revision, requestId });
  return paymentPlanFromRow(result.state.paymentPlan);
}

/** El cobro ya actualizó el plan en su transacción. Esta compatibilidad solo relee. */
export async function settleMemberPaymentPlan(memberDbId) {
  return listMemberPaymentPlan(memberDbId);
}
