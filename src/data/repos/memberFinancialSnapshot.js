import { unwrap } from '../errors';
import { sb } from './shared.js';
import { memberFromRow, paymentFromRow, imputationFromRow } from '../mappers.js';
import { frozenAgreementFromDb } from '../../domain/members/frozenDuesAgreement.js';
import { duesPeriodAdjustmentFromRow } from '../../domain/members/duesPeriodAdjustments.js';
import { paymentPlanFromRow } from '../../domain/members/paymentPlan.js';
import { feeLedgerLineFromRow } from './fees.js';
import { validateFamilyReinstatementPlan } from './familyReinstatement.js';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isMoney = value => typeof value === 'number' && Number.isFinite(value);

function validateSnapshot(snapshot) {
  const arrays = ['payments', 'feeLedgerLines', 'duesPeriodAdjustments', 'settledSocialDueOns'];
  const relations = ['frozenAgreement', 'paymentPlan', 'familyReinstatementPlan'];
  if (!isObject(snapshot) || !isObject(snapshot.member)
    || !snapshot.member.id || !snapshot.member.member_number
    || !isMoney(snapshot.member.outstanding_balance)
    || !Array.isArray(snapshot.member.member_adherents)
    || typeof snapshot.revision !== 'string' || !snapshot.revision.trim()
    || typeof snapshot.readAt !== 'string' || !Number.isFinite(Date.parse(snapshot.readAt))
    || !['full', 'dues_projection'].includes(snapshot.feeLedgerScope)
    || arrays.some(key => !Array.isArray(snapshot[key]))
    || relations.some(key => !Object.hasOwn(snapshot, key) || (snapshot[key] !== null && !isObject(snapshot[key])))) {
    throw new Error('La consulta no devolvió la cuenta completa. Volvé a consultar.');
  }
  if (snapshot.payments.some(row => !isObject(row) || !row.id || !isMoney(row.amount)
    || !Array.isArray(row.imputations) || row.imputations.some(item => !isObject(item)))
    || snapshot.duesPeriodAdjustments.some(row => !isObject(row))
    || snapshot.member.member_adherents.some(row => !isObject(row))
    || snapshot.feeLedgerLines.some(row => !isObject(row) || !row.id
      || !isMoney(row.amount) || !isMoney(row.collected) || !isMoney(row.pending))
    || snapshot.settledSocialDueOns.some(value => typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))) {
    throw new Error('La cuenta contiene movimientos incompletos. Volvé a consultar.');
  }
  if (snapshot.feeLedgerScope === 'dues_projection' && snapshot.feeLedgerLines.some(row => (
    !['social', 'tennis', 'surcharge', 'unallocated'].includes(row.financial_scope)
      || row.source !== `member_financial_projection:${row.financial_scope}`
      || row.type_label !== ({ social: 'Cuota social', tennis: 'Abono tenis', surcharge: 'Recargo cuota social', unallocated: 'Ajuste administrativo sin mes' })[row.financial_scope]
  ))) throw new Error('No se pudo verificar el desglose de cuotas de esta cuenta.');
  if (snapshot.paymentPlan && (!['active', 'closed'].includes(snapshot.paymentPlan.status)
    || snapshot.paymentPlan.member_id !== snapshot.member.id || !Array.isArray(snapshot.paymentPlan.installments))) {
    throw new Error('No se pudo verificar el plan de pagos de esta cuenta.');
  }
  if (snapshot.frozenAgreement && (snapshot.frozenAgreement.status !== 'active'
    || !snapshot.frozenAgreement.id || !Array.isArray(snapshot.frozenAgreement.periods))) {
    throw new Error('No se pudo verificar el acuerdo de cuotas de esta cuenta.');
  }
}

/** Todos estos datos pertenecen a la misma lectura de PostgreSQL. */
export function memberFinancialSnapshotFromRow(snapshot) {
  if (snapshot == null) return null;
  validateSnapshot(snapshot);
  const payments = snapshot.payments.map(row => paymentFromRow({
    ...row,
    imputations: row.imputations.map(imputationFromRow),
  }));
  const member = memberFromRow(snapshot.member, payments);
  const agreement = frozenAgreementFromDb(snapshot.frozenAgreement);
  return {
    ...member,
    feeLedgerLines: snapshot.feeLedgerLines.map(feeLedgerLineFromRow),
    feeLedgerScope: snapshot.feeLedgerScope,
    duesPeriodAdjustments: snapshot.duesPeriodAdjustments.map(duesPeriodAdjustmentFromRow).filter(Boolean),
    frozenDuesAgreement: agreement,
    duesPaymentPlan: paymentPlanFromRow(snapshot.paymentPlan),
    familyReinstatementPlan: validateFamilyReinstatementPlan(snapshot.familyReinstatementPlan),
    settledSocialDueOns: snapshot.settledSocialDueOns.map(value => String(value).slice(0, 10)),
    meta: { ...member.meta, frozenDuesAgreement: agreement },
    financialRevision: snapshot.revision,
    financialReadAt: snapshot.readAt,
  };
}

/** No convierte un error de lectura en cuenta vacía ni hace escrituras al consultar. */
export async function getMemberFinancialSnapshot(memberId) {
  if (!memberId) return null;
  const raw = await unwrap(
    sb().rpc('get_member_financial_snapshot', { p_member_id: memberId }),
    'No se pudo actualizar la cuenta completa',
  );
  const member = memberFinancialSnapshotFromRow(raw);
  if (member && member.id !== memberId) throw new Error('La cuenta recibida no corresponde al socio solicitado.');
  return member;
}
