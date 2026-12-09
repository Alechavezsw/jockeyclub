import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cobroPeriods, collectionPreview, recordDuesCollection, recordTennisAbonoCollection } from './memberPayments';
import {
  assertPosVoucherMatchesComputed,
  authorizePosCardFinancing,
  computePosFinancing,
  posAmountsAfterDiscount,
  resolvePosVoucherAmount,
} from './posFinancing';
import { setRuntimeTierCatalog } from './tiers';

const TODAY = new Date('2026-12-09T13:30:00-03:00');
const plan = {
  id: 'visa-12-descuento',
  label: 'Visa 12 cuotas',
  active: true,
  cardBrand: 'Visa',
  installments: 12,
  financingMode: 'issuer_keeps',
  allowOperatorOverride: true,
};

function member(extra = {}) {
  return {
    memberId: 'test-pos-descuento',
    name: 'Socio de prueba POS',
    tier: 'socio_familiar',
    status: 'active',
    outstandingBalance: 560000,
    unpaidCapital: 560000,
    nextDueDate: '2026-05-10',
    duesOpenPeriods: ['05', '06', '07', '08', '09', '10', '11', '12'].map((month) => ({
      dueOn: `2026-${month}-10`,
      capital: 70000,
      capitalOpen: 70000,
      lateBase: month < '10' ? 0 : 70000,
    })),
    paymentHistory: [],
    ...extra,
  };
}

function collect(extra = {}, account = member()) {
  return recordDuesCollection(account, {
    method: 'tarjeta',
    amount: 510000,
    discount: 64000,
    discountDetail: 'Descuento autorizado de caja',
    paymentPlanId: plan.id,
    paymentPlanLabel: plan.label,
    paymentPlans: [plan],
    financingFixed: 92704.75,
    receiptParse: { source: 'manual', reference: 'TEST-POS-1496319', amount: 602704.76 },
    today: TODAY,
    ...extra,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TODAY);
  setRuntimeTierCatalog([
    { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
  ]);
});

afterEach(() => {
  setRuntimeTierCatalog(null);
  vi.useRealTimers();
});

describe('descuento antes de financiar el cupón POS', () => {
  it('560.000 + 14.000 − 64.000 deja 510.000 al club y conserva el cupón real', () => {
    const account = member();
    expect(collectionPreview(account, TODAY)).toMatchObject({ quota: 560000, surcharge: 14000, cash: 574000 });
    const result = collect({}, account);
    expect(result.payment).toMatchObject({
      amount: 510000,
      quota: 560000,
      surcharge: 14000,
      discount: 64000,
      voucherAmount: 602704.76,
      cardFinancing: {
        financingBase: 496000,
        surchargeAmount: 14000,
        financingAmount: 92704.75,
        voucherTotal: 602704.75,
        receiptVoucher: 602704.76,
        voucherRoundingAdjustment: 0.01,
        installments: 12,
        mode: 'issuer_keeps',
      },
    });
    expect(result.payment.imputations).toHaveLength(8);
    expect(result.payment.imputations.reduce((sum, row) => sum + row.capital, 0)).toBe(560000);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.fullyPaid).toBe(true);
    expect(result.journalEntry.lines).toEqual([
      { account: 'Tarjetas a cobrar', type: 'debit', amount: 510000 },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: 64000 },
      { account: 'Cuotas Sociales', type: 'credit', amount: 574000 },
    ]);
    const persisted = cobroPeriods(account, result.payment);
    expect(persisted.discount).toBe(64000);
    expect(persisted.quota).toBe(560000);
    expect(persisted.cardFinancing.voucherRoundingAdjustment).toBe(0.01);
    expect(persisted.voucherAmount).toBe(602704.76);
  });

  it('la tasa porcentual se aplica al capital neto, sin financiar mora ni descuento', () => {
    const result = collect({
      financingFixed: null,
      financingPercent: 10,
      receiptParse: { source: 'manual', reference: 'TEST-POS-PERCENT', amount: 559600 },
    });
    expect(result.payment.cardFinancing).toMatchObject({
      financingBase: 496000,
      surchargeAmount: 14000,
      financingAmount: 49600,
      voucherTotal: 559600,
    });
    expect(result.payment.amount).toBe(510000);
    expect(result.payment.quota).toBe(560000);
  });

  it('el saldo a favor se resta una sola vez antes de financiar', () => {
    const result = collect({
      amount: 500000,
      receiptParse: { source: 'manual', reference: 'TEST-POS-CREDIT', amount: 592704.75 },
    }, member({ creditBalance: 10000 }));
    expect(result.payment.creditApplied).toBe(10000);
    expect(result.payment.quota).toBe(560000);
    expect(result.payment.amount).toBe(500000);
    expect(result.payment.cardFinancing).toMatchObject({
      financingBase: 486000,
      surchargeAmount: 14000,
      financingAmount: 92704.75,
      voucherTotal: 592704.75,
    });
  });

  it('si el descuento supera el capital, el excedente también reduce la mora del cupón', () => {
    const parts = posAmountsAfterDiscount({ capitalAmount: 70000, surchargeAmount: 7000, discount: 72000 });
    expect(parts).toEqual({ financingBase: 0, surchargeAmount: 5000, cashAmount: 5000 });
    expect(computePosFinancing({ ...parts, plan, percent: 10 })).toMatchObject({
      financingAmount: 0,
      voucherTotal: 5000,
    });
  });

  it('en mixto los medios suman el efectivo neto y separan la mora del tramo POS', () => {
    const result = collect({
      method: 'mixto',
      paymentSplits: [
        { method: 'efectivo', amount: 100000, capitalAmount: 100000, surchargeAmount: 0 },
        {
          method: 'tarjeta', amount: 410000, capitalAmount: 396000, surchargeAmount: 14000,
          paymentPlanId: plan.id, financingFixed: 92704.75,
          receiptParse: { source: 'manual', reference: 'TEST-POS-MIX', amount: 502704.76 },
        },
      ],
    });
    expect(result.payment.amount).toBe(510000);
    expect(result.payment.quota).toBe(560000);
    expect(result.payment.paymentSplits[1]).toMatchObject({
      amount: 410000,
      voucherAmount: 502704.76,
      cardFinancing: { financingBase: 396000, surchargeAmount: 14000, voucherRoundingAdjustment: 0.01 },
    });
    expect(cobroPeriods(result.member, result.payment)).toMatchObject({
      quota: 560000,
      surcharge: 14000,
      discount: 64000,
      financingBase: 496000,
      surchargeAmount: 14000,
    });
  });

  it('persiste el mixto con capital financiable cero si el descuento también alcanza la mora', () => {
    const account = member({
      outstandingBalance: 70000,
      unpaidCapital: 70000,
      nextDueDate: '2026-11-10',
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000, capitalOpen: 70000, lateBase: 70000 }],
    });
    const result = collect({
      method: 'mixto',
      amount: 5000,
      discount: 72000,
      periodDueOns: ['2026-11-10'],
      paymentSplits: [
        { method: 'efectivo', amount: 1000, capitalAmount: 0, surchargeAmount: 1000 },
        {
          method: 'tarjeta', amount: 4000, capitalAmount: 0, surchargeAmount: 4000,
          paymentPlanId: plan.id, financingPercent: 10,
          receiptParse: { source: 'manual', reference: 'TEST-POS-MIX-SURCHARGE', amount: 4000 },
        },
      ],
    }, account);
    expect(result.payment).toMatchObject({ amount: 5000, quota: 70000, surcharge: 7000, discount: 72000 });
    const persisted = cobroPeriods(result.member, result.payment);
    expect(persisted).toMatchObject({
      quota: 70000,
      surcharge: 7000,
      discount: 72000,
      financingBase: 0,
      surchargeAmount: 5000,
    });
    expect(persisted.paymentSplits[1].cardFinancing).toMatchObject({
      financingBase: 0, surchargeAmount: 4000, financingAmount: 0, voucherTotal: 4000,
    });
  });

  it('persiste la base neta del POS de tenis sin financiación ni metadatos de interés', () => {
    const cashPlan = { id: 'visa-contado', active: true, installments: 1, interestFree: true };
    const account = member({
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      outstandingBalance: 12000,
      unpaidCapital: 12000,
      nextDueDate: '2026-12-10',
      duesOpenPeriods: [],
      feeLedgerLines: [{
        date: '2026-12-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0,
      }],
    });
    const result = recordTennisAbonoCollection(account, {
      method: 'tarjeta', amount: 10000, discount: 2000, discountDetail: 'Descuento tenis',
      monthlyAmount: 12000, periodDueOns: ['2026-12-10'], today: TODAY,
      paymentPlanId: cashPlan.id, paymentPlans: [cashPlan],
      receiptParse: { source: 'manual', reference: 'TEST-TENNIS-NET', amount: 10000 },
    });
    expect(result.payment.cardFinancing).toBeUndefined();
    expect(cobroPeriods(result.member, result.payment)).toMatchObject({
      quota: 12000, surcharge: 0, discount: 2000, financingBase: 10000, surchargeAmount: 0,
    });
  });
});

describe('tolerancia POS exacta de un centavo', () => {
  it.each([602704.74, 602704.75, 602704.76])('acepta cupón %s sin reescribir la evidencia', (receiptVoucher) => {
    const meta = authorizePosCardFinancing({
      financingBase: 496000,
      surchargeAmount: 14000,
      plan,
      fixedAmount: 92704.75,
      receiptVoucher,
      receiptParse: { amount: receiptVoucher, reference: 'TEST-ROUNDING' },
    });
    expect(meta.receiptVoucher).toBe(receiptVoucher);
    expect(meta.financingAmount).toBe(92704.75);
    expect(meta.voucherTotal).toBe(602704.75);
    expect(resolvePosVoucherAmount(510000, meta)).toBe(receiptVoucher);
  });

  it.each([602704.73, 602704.77, 666704.75])('rechaza cupón %s fuera de tolerancia', (receiptVoucher) => {
    expect(() => assertPosVoucherMatchesComputed({ receiptVoucher, computedVoucher: 602704.75 }))
      .toThrow(/no coincide/i);
  });

  it('prioriza el comprobante real cuando el cupón declarado sólo difiere por un centavo', () => {
    const meta = authorizePosCardFinancing({
      financingBase: 496000,
      surchargeAmount: 14000,
      plan,
      fixedAmount: 92704.75,
      receiptVoucher: 602704.75,
      receiptParse: { amount: 602704.76, reference: 'TEST-REAL-VOUCHER' },
    });
    expect(meta.receiptVoucher).toBe(602704.76);
    expect(meta.voucherRoundingAdjustment).toBe(0.01);
    expect(resolvePosVoucherAmount(510000, meta)).toBe(602704.76);
  });

  it('rechaza dos centavos entre declarado y comprobante aunque cada uno esté a uno del cálculo', () => {
    expect(() => authorizePosCardFinancing({
      financingBase: 496000,
      surchargeAmount: 14000,
      plan,
      fixedAmount: 92704.75,
      receiptVoucher: 602704.74,
      receiptParse: { amount: 602704.76, reference: 'TEST-INCONSISTENT-VOUCHER' },
    })).toThrow(/no coincide/i);
  });

  it('mantiene el rechazo de un total o interés adulterado por el navegador', () => {
    expect(() => authorizePosCardFinancing({
      financingBase: 496000,
      surchargeAmount: 14000,
      plan,
      fixedAmount: 92704.75,
      receiptVoucher: 602704.76,
      clientCardFinancing: { mode: 'issuer_keeps', financingAmount: 92704.75, voucherTotal: 666704.75 },
    })).toThrow(/no coinciden|rechaza/i);
  });
});
