import { unwrap } from '../errors';
import { sb } from './shared.js';
import { paymentPlanFromRow, settlePaymentPlan } from '../../domain/members/paymentPlan.js';

function toRow(memberDbId, plan) {
  return {
    member_id: memberDbId,
    status: plan.status === 'closed' ? 'closed' : 'active',
    origin: plan.origin === 'previo' ? 'previo' : 'connect',
    note: String(plan.note || ''),
    installments: plan.installments || [],
    updated_at: new Date().toISOString(),
  };
}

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

/** Guarda el plan de esta ficha. Uno por socio. */
export async function saveMemberPaymentPlan(memberDbId, plan) {
  if (!memberDbId || !plan) throw new Error('Falta el socio o el plan.');
  const row = await unwrap(
    sb()
      .from('member_payment_plans')
      .upsert(toRow(memberDbId, plan), { onConflict: 'member_id' })
      .select('*')
      .single(),
    'No se pudo guardar el plan de pagos',
  );
  return paymentPlanFromRow(row);
}

/** Después de un cobro, baja las cuotas que ese pago imputó. */
export async function settleMemberPaymentPlan(memberDbId, imputations) {
  const current = await listMemberPaymentPlan(memberDbId);
  if (!current || current.status !== 'active') return current;
  const next = settlePaymentPlan(current, imputations);
  if (!next) return current;
  return saveMemberPaymentPlan(memberDbId, next);
}
