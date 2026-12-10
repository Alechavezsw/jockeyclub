import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collectionPeriodChoices } from './dues';
import { verifiedDuesTariffRemainders } from './duesCollectObligations';
import { collectionPreview, recordDuesCollection } from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';
import { memberFromRow, paymentFromRow } from '../../data/mappers';

const today = new Date('2026-12-09T12:00:00-03:00');
const sourcePaymentId = '11111111-1111-4111-8111-111111111111';
const dueOn = '2026-12-10';
const remainder = { dueOn, capitalOpen: 20000, historicalCapitalOpen: 10000,
  lateBase: 20000, sourcePaymentId, source: 'caja_tarifa_vigente_v1' };

function afterPartial({ capitalOpen = 20000, historicalCapitalOpen = 10000 } = {}) {
  const row = { id: '22222222-2222-4222-8222-222222222222', member_number: 'TEST-PARCIAL',
    full_name: 'Cuota histórica parcial', tier: 'socio_familiar', status: 'active',
    outstanding_balance: historicalCapitalOpen, next_due_date: dueOn,
    meta: { creditBalance: 0, unpaidCapital: capitalOpen,
      duesOpenPeriods: [{ dueOn, capital: 70000, capitalOpen, lateBase: capitalOpen }],
      duesTariffRemainders: [{ ...remainder, capitalOpen, historicalCapitalOpen, lateBase: capitalOpen }],
      feeLedgerLines: [{ line_date: '2026-12-01', type_label: 'Cuota (SOCIO FAMILIAR)',
        amount: 60000, collected: 60000 - historicalCapitalOpen, pending: historicalCapitalOpen }] },
  };
  const payment = paymentFromRow({ id: sourcePaymentId, member_id: row.id, amount: 70000 - capitalOpen,
    method: 'efectivo', paid_at: '2026-12-08',
    meta: { quota: 70000 - capitalOpen, surcharge: 0, periodDueOns: [dueOn] },
    imputations: [{ dueOn, capital: 70000 - capitalOpen, surcharge: 0, capitalOpen, surchargeOpen: 0 }],
  });
  return memberFromRow(row, [payment]);
}

beforeEach(() => setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000 }]));
afterEach(() => setRuntimeTierCatalog(null));

describe('remanente exigible de una cuota histórica revalorizada al cobrar', () => {
  it('tras recargar conserva el remanente de 20.000 y el siguiente cobro cierra el mes', () => {
    const member = afterPartial();
    expect(verifiedDuesTariffRemainders(member)).toEqual([remainder]);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toMatchObject([
      { dueOn, capital: 20000, partial: true, tariffUpdate: 0, fromTariffRemainder: true },
    ]);
    const preview = collectionPreview(member, today, { periodDueOns: [dueOn], chargeScope: 'social' });
    expect(preview).toMatchObject({ quota: 20000, cash: 20000, creditApplied: 0 });
    const result = recordDuesCollection(member, { method: 'efectivo', amount: 20000, today,
      periodDueOns: [dueOn], chargeScope: 'social' });
    expect(result.payment.quota).toBe(20000);
    expect(result.member.outstandingBalance).toBe(0);
    expect(collectionPeriodChoices(result.member, today, { chargeScope: 'social' })).toEqual([]);
    expect(member.outstandingBalance).toBe(10000);
    expect(member.feeLedgerLines[0]).toMatchObject({ amount: 60000, pending: 10000 });
  });

  it('conserva un remanente documentado aunque el capital histórico del libro ya esté saldado', () => {
    const member = afterPartial({ capitalOpen: 10000, historicalCapitalOpen: 0 });
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toMatchObject([
      { dueOn, capital: 10000, partial: true },
    ]);
    expect(collectionPreview(member, today, { periodDueOns: [dueOn], chargeScope: 'social' }).cash).toBe(10000);
    expect(member.outstandingBalance).toBe(0);
  });

  it.each(['sin evidencia', 'período distinto', 'auxiliar distinto', 'pago anulado', 'pago pendiente',
    'pago ausente', 'imputación ausente', 'imputación distinta', 'importe nulo'])('no usa una diferencia sin respaldo: %s', (problem) => {
    const member = afterPartial();
    if (problem === 'sin evidencia') member.duesTariffRemainders = [];
    if (problem === 'período distinto') member.duesTariffRemainders = [{ ...remainder, capitalOpen: 30000 }];
    if (problem === 'auxiliar distinto') member.duesTariffRemainders = [{ ...remainder, historicalCapitalOpen: 5000 }];
    if (problem === 'pago anulado') member.paymentHistory[0].status = 'void';
    if (problem === 'pago pendiente') member.paymentHistory[0].status = 'pending';
    if (problem === 'pago ausente') member.paymentHistory = [];
    if (problem === 'imputación ausente') member.paymentHistory[0].imputations = [];
    if (problem === 'imputación distinta') member.paymentHistory[0].imputations[0].capitalOpen = 30000;
    if (problem === 'importe nulo') member.duesTariffRemainders = [{ ...remainder, historicalCapitalOpen: null }];
    expect(verifiedDuesTariffRemainders(member)).toEqual([]);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toMatchObject([{ capital: 10000 }]);
  });

  it.each(['social', 'combinado'])('mantiene el tenis separado con snapshot %s', (scope) => {
    const member = afterPartial();
    member.feeLedgerLines.push({ line_date: '2026-12-01', type_label: 'ABONO TENIS', amount: 12000, collected: 0, pending: 12000 });
    member.outstandingBalance += 12000;
    if (scope === 'combinado') {
      member.duesTariffRemainders = [{ ...remainder, periodCapitalOpen: 32000, tennisCapitalOpen: 12000 }];
      member.duesOpenPeriods = [{ dueOn, capital: 82000, capitalOpen: 32000, lateBase: 20000 }];
      member.paymentHistory[0].imputations[0].capitalOpen = 32000;
    }
    expect(verifiedDuesTariffRemainders(member)).toHaveLength(1);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toMatchObject([{ capital: 20000 }]);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'all' })).toMatchObject([{ capital: 32000 }]);
  });

  it.each([5000, 12000])('pagar después sólo tenis por %i mantiene el remanente social documentado', (tennisPaid) => {
    const member = afterPartial();
    const tennisRemaining = 12000 - tennisPaid;
    const tennisPaymentId = '33333333-3333-4333-8333-333333333333';
    member.feeLedgerLines.push({ line_date: '2026-12-01', type_label: 'ABONO TENIS',
      amount: 12000, collected: tennisPaid, pending: tennisRemaining });
    member.outstandingBalance += tennisRemaining;
    member.duesOpenPeriods = [{ dueOn, capital: 82000, capitalOpen: 20000 + tennisRemaining, lateBase: 20000 }];
    member.duesTariffRemainders = [{ ...remainder, sourcePaymentId: tennisPaymentId,
      periodCapitalOpen: 20000 + tennisRemaining, tennisCapitalOpen: tennisRemaining }];
    member.paymentHistory[0].imputations[0].capitalOpen = 32000;
    member.paymentHistory.unshift({ id: tennisPaymentId, status: 'paid', chargeScope: 'abono_tenis',
      amount: tennisPaid, quota: tennisPaid, periodDueOns: [dueOn],
      imputations: [{ dueOn, capital: 0, surcharge: 0, capitalOpen: 20000 + tennisRemaining, surchargeOpen: 0 }] });
    expect(verifiedDuesTariffRemainders(member)).toHaveLength(1);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toMatchObject([{ capital: 20000 }]);
    expect(collectionPreview(member, today, { chargeScope: 'social', periodDueOns: [dueOn] }).cash).toBe(20000);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'all' })).toMatchObject([{ capital: 20000 + tennisRemaining }]);
  });

  it.each(['pago posterior', 'obligación saldada', 'regularización'])('no reabre un mes cubierto aunque quede meta vieja: %s', (evidence) => {
    const member = afterPartial({ capitalOpen: 10000, historicalCapitalOpen: 0 });
    if (evidence === 'pago posterior') {
      member.paymentHistory.push({ id: '33333333-3333-4333-8333-333333333333', status: 'paid',
        amount: 10000, quota: 10000, chargeScope: 'social', periodDueOns: [dueOn],
        imputations: [{ dueOn, capital: 10000, capitalOpen: 0, surcharge: 0, surchargeOpen: 0 }] });
    }
    if (evidence === 'obligación saldada') member.settledSocialDueOns = [dueOn];
    if (evidence === 'regularización') {
      member.meta.feeLedgerAdminReconcile = [{ period: '2026-12', amount: 10000,
        at: '2026-12-09', status: 'regularizado', newCash: 0 }];
    }
    if (evidence !== 'regularización') expect(verifiedDuesTariffRemainders(member)).toEqual([]);
    expect(collectionPeriodChoices(member, today, { chargeScope: 'social' })).toEqual([]);
  });
});
