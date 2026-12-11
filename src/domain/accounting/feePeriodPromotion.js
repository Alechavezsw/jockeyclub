import { frozenAgreementFromDb } from '../members/frozenDuesAgreement.js';

/** Aplica la respuesta confirmada sin sumar otra vez los cargos en el cliente. */
export function applyFeePromotionBalances(members = [], balances = []) {
  const byId = new Map(balances.map(row => [row.memberDbId, row]));
  const byNumber = new Map(balances.map(row => [String(row.memberId), row]));
  return members.map(member => {
    const row = byId.get(member.id) || byNumber.get(String(member.memberId));
    if (!row) return member;
    const currentStamp = Date.parse(member.updatedAt || '');
    const responseStamp = Date.parse(row.updatedAt || '');
    if (Number.isFinite(currentStamp) && Number.isFinite(responseStamp) && responseStamp < currentStamp) return member;
    const meta = row.meta || {};
    const financial = {};
    for (const key of ['creditBalance', 'duesTariffRemainders', 'duesOpenPeriods', 'unpaidCapital']) {
      if (Object.prototype.hasOwnProperty.call(meta, key)) financial[key] = meta[key];
    }
    return {
      ...member,
      ...financial,
      outstandingBalance: Number(row.outstandingBalance),
      nextDueDate: row.nextDueDate,
      updatedAt: row.updatedAt,
      frozenDuesAgreement: frozenAgreementFromDb(meta.frozenDuesAgreement),
      meta,
    };
  });
}
