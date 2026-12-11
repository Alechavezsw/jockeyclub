import { describe, expect, it } from 'vitest';
import { money } from '../money';
import {
  applyImportedMemberPayment,
  cobroPeriods,
  collectionDiscount,
  collectionPreview,
  duesMethodNeedsReceipt,
  duesMethodSkipsSurcharge,
  duesMethodUsesBank,
  duesReceiptRequiredMessage,
  isDuesCollectionJournal,
  journalEntryBelongsToMember,
  normalizePaymentSplits,
  payMemberDues,
  payTennisAbono,
  persistDuesCollection,
  recordDuesCollection,
  removeDuesSurcharge,
  validatePaymentSplits,
  voidMemberDuesPayment,
} from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';
import { paymentCorrespondsTo, receiptChargeLines, receiptDiscountLine } from './exportPaymentReceiptPdf';
import { mpSubscribeAmount } from '../payments/mercadoPago';

describe('journal de cuota en la ficha', () => {
  const cobro = {
    description: 'Cobro cuota social (Caja) - Socio: Nahuel Maresca (Cred. 244346)',
    sourceModule: 'cuotas',
    memberId: '244346',
  };

  it('no muestra el asiento de caja en la ficha del socio', () => {
    expect(isDuesCollectionJournal(cobro)).toBe(true);
    expect(journalEntryBelongsToMember(cobro, { memberId: '244346' })).toBe(true);
  });

  it('un número más corto no hereda el cobro de otra credencial', () => {
    expect(journalEntryBelongsToMember(cobro, { memberId: '244', name: 'Otro' })).toBe(false);
    expect(journalEntryBelongsToMember(cobro, { memberId: '346', name: 'Caja' })).toBe(false);
  });
});

describe('payMemberDues', () => {
  it('cobra con importe explícito aunque el saldo guardado sea 0', () => {
    const member = {
      memberId: '2026887744320988',
      name: 'Test',
      outstandingBalance: 0,
      paymentHistory: [],
    };
    const { payment, fullyPaid } = payMemberDues(member, {
      method: 'caja',
      amount: 32000,
      today: new Date('2026-09-21T12:00:00'),
    });
    expect(fullyPaid).toBe(true);
    expect(payment.amount).toBe(32000);
  });

  it('reintenta el cobro del alta familiar con la misma referencia de recibo y de asiento', () => {
    const member = { memberId: '881111', name: 'Prueba', tier: 'socio_familiar', outstandingBalance: 70000,
      duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 70000, capitalOpen: 70000 }], paymentHistory: [] };
    const options = { method: 'efectivo', today: new Date('2026-12-06T12:00:00'), operationId: 'alta-familiar-123' };
    const first = recordDuesCollection(member, options);
    const retry = recordDuesCollection(member, { ...options, today: new Date('2026-12-06T14:00:00') });
    expect(first.payment.id).toBe(options.operationId);
    expect(retry.payment.id).toBe(first.payment.id);
    expect(retry.journalEntry.sourceId).toBe(first.journalEntry.sourceId);
  });

  it('clears debt and appends payment history', () => {
    const member = {
      memberId: '2026887744320988',
      name: 'Test',
      tier: 'gold',
      outstandingBalance: 32000,
      nextDueDate: '2026-06-01',
      paymentHistory: [],
    };
    const { member: next, payment, fullyPaid, ledgerEntry } = payMemberDues(member, {
      method: 'mercadopago',
      today: new Date('2026-07-24T12:00:00'),
    });
    expect(fullyPaid).toBe(true);
    expect(next.outstandingBalance).toBe(0);
    expect(next.paymentHistory[0].id).toBe(payment.id);
    expect(payment.amount).toBe(32000);
    expect(next.lastPaymentDate).toBe('2026-07-24');
    expect(payment.time).toMatch(/^\d{2}:\d{2}$/);
    expect(payment.paidAt).toBeTruthy();
    expect(next.nextDueDate > '2026-06-01').toBe(true);
    expect(ledgerEntry.type).toBe('pago');
    expect(ledgerEntry.value).toBe(-32000);
  });

  it('cobra solo los meses marcados y deja el resto pendiente', () => {
    const member = {
      memberId: '8801',
      name: 'Con mora',
      tier: 'socio_familiar',
      outstandingBalance: 210000,
      nextDueDate: '2026-08-10',
      lastPaymentDate: '2026-07-08',
      paymentHistory: [],
    };
    const today = new Date('2026-10-22T12:00:00');
    const preview = collectionPreview(member, today);
    expect(preview.choices.length).toBeGreaterThan(1);
    const first = preview.choices[0];
    const marked = collectionPreview(member, today, { periodDueOns: [first.dueOn] });
    expect(marked.cash).toBe(first.payable);
    expect(marked.periods).toHaveLength(1);

    const { member: next, payment, fullyPaid } = payMemberDues(member, {
      method: 'efectivo',
      today,
      periodDueOns: [first.dueOn],
    });
    expect(fullyPaid).toBe(false);
    expect(payment.amount).toBe(first.payable);
    expect(payment.periodDueOns).toEqual([first.dueOn]);
    expect(payment.imputations.some((row) => row.dueOn === first.dueOn)).toBe(true);
    expect(payment.quota + payment.surcharge).toBe(payment.amount);
    expect(next.outstandingBalance).toBe(money(member.outstandingBalance - payment.quota));
  });

  it('el cobro de Campos manda septiembre, octubre y noviembre, no un saldo anterior', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '7037',
      name: 'Ivana Campos',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 123600,
      unpaidCapital: 116000,
      unpaidSurcharges: 7600,
      nextDueDate: null,
      lastPaymentDate: null,
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      amount: 124000,
      today: new Date(2026, 10, 10, 12, 0, 0),
      periodDueOns: ['2026-09-10', '2026-10-10', '2026-11-10'],
    });
    try {
      const periods = cobroPeriods(result.member, result.payment);
      expect(periods.schedule.map((row) => row.dueOn)).toEqual([
        '2026-09-10',
        '2026-10-10',
        '2026-11-10',
      ]);
      expect(periods.schedule.map((row) => row.capital)).toEqual([40000, 40000, 40000]);
      expect(periods.schedule.map((row) => row.lateBase)).toEqual([0, 40000, 40000]);
      // Los $3.600 de diferencia entre ficha y cuotas no prueban una mora.
      // Nunca deben autorizar una quita de saldo en el servidor.
      expect(periods).not.toHaveProperty('bakedSurcharge');
      expect(periods.surcharge).toBe(4000);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('payTennisAbono cobra solo el abono y deja la cuota del mes abierta', () => {
    const member = {
      memberId: 't-pay',
      name: 'Tenista',
      tier: 'socio_familiar',
      status: 'active',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      outstandingBalance: 82000,
      nextDueDate: '2026-11-10',
      adherents: [],
      paymentHistory: [],
      feeLedgerLines: [{ id: 'tennis-november', date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 }],
    };
    const { member: next, payment } = payTennisAbono(member, {
      method: 'efectivo',
      today: new Date('2026-11-12T15:00:00-03:00'),
      periodDueOns: ['2026-11-10'],
    });
    expect(payment.chargeScope).toBe('abono_tenis');
    expect(payment.amount).toBe(12000);
    expect(payment.surcharge).toBe(0);
    expect(String(payment.concept)).toMatch(/^Abono tenis/);
    expect(next.outstandingBalance).toBe(70000);
    expect(next.nextDueDate).toBe('2026-11-10');
  });

  it('payTennisAbono cobra a vitalicio y fundador (exentos de cuota)', () => {
    const today = new Date('2026-11-12T15:00:00-03:00');
    for (const base of [
      {
        memberId: 'v-pay',
        name: 'Vitalicio Tenis',
        tier: 'socio_vitalicio',
        cuotaCategories: ['SOCIO (Vitalicio)', 'ABONO TENIS'],
      },
      {
        memberId: 'f-pay',
        name: 'Fundador Tenis',
        tier: 'fundador',
        cuotaCategories: ['FUNDADOR', 'ABONO TENIS'],
      },
    ]) {
      const member = {
        ...base,
        status: 'active',
        outstandingBalance: 12000,
        nextDueDate: null,
        adherents: [],
        paymentHistory: [],
        feeLedgerLines: [{ id: `${base.memberId}-tennis-november`, date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 }],
      };
      const { member: next, payment } = payTennisAbono(member, {
        method: 'efectivo',
        today,
        periodDueOns: ['2026-11-10'],
      });
      expect(payment.chargeScope).toBe('abono_tenis');
      expect(payment.amount).toBe(12000);
      expect(payment.surcharge).toBe(0);
      expect(next.outstandingBalance).toBe(0);
      expect(next.nextDueDate).toBeNull();
    }
  });

  it('recordDuesCollection acredita efectivo y deja asiento + diario', () => {
    const member = {
      memberId: '1004',
      name: 'Cristina Mugas',
      outstandingBalance: 56000,
      nextDueDate: '2026-08-01',
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.method).toBe('efectivo');
    expect(result.journalEntry.lines[0].account).toBe('Caja General');
    expect(result.ledgerEntry.value).toBe(-56000);
    expect(result.payment.receiptNumber).toMatch(/^RC-/);
  });

  it('a cuenta imputa un importe parcial y deja el resto de deuda', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      const member = {
        memberId: '10896',
        name: 'Dario',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 140000,
        unpaidCapital: 140000,
        nextDueDate: '2026-09-10',
        paymentHistory: [],
      };
      const today = new Date('2026-11-12T15:00:00-03:00');
      const result = recordDuesCollection(member, {
        method: 'a_cuenta',
        amount: 50000,
        today,
      });
      expect(result.payment.method).toBe('a_cuenta');
      expect(result.payment.amount).toBe(50000);
      expect(result.payment.concept).toMatch(/^A cuenta/i);
      expect(result.payment.balanceRemaining).toBeGreaterThan(0);
      expect(result.payment.methodLabel).toMatch(/a cuenta/i);
      expect(result.journalEntry.lines[0]).toEqual({
        account: 'Caja General',
        type: 'debit',
        amount: 50000,
      });
      expect(result.journalEntry.description).toMatch(/Cobro a cuenta/i);
      expect(result.member.outstandingBalance).toBeLessThan(140000);
      expect(result.member.outstandingBalance).toBeGreaterThan(0);
      expect(result.fullyPaid).toBe(false);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('a cuenta puede dejar saldo a favor si entrega de más', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      const member = {
        memberId: '2201',
        name: 'Sobra',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 70000,
        unpaidCapital: 70000,
        nextDueDate: '2026-11-10',
        paymentHistory: [],
      };
      // Antes del 11: sin recargo. $80.000 cubren $70.000 y dejan $10.000 a favor.
      const result = recordDuesCollection(member, {
        method: 'a_cuenta',
        amount: 80000,
        today: new Date('2026-11-05T15:00:00-03:00'),
      });
      expect(result.payment.method).toBe('a_cuenta');
      expect(result.payment.amount).toBe(80000);
      expect(result.member.outstandingBalance).toBe(-10000);
      expect(result.payment.creditLeftover).toBe(10000);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('después de liquidar, el crédito explícito baja el efectivo del próximo cobro', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      // Liquidación con acarreo explícito: ficha 70.000 + creditBalance 10.000.
      const member = {
        memberId: '2202',
        name: 'Crédito neto',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 70000,
        unpaidCapital: 70000,
        creditBalance: 10000,
        nextDueDate: '2026-11-10',
        lastPaymentDate: '2026-10-20',
        paymentHistory: [],
      };
      const today = new Date('2026-11-12T15:00:00-03:00');
      const preview = collectionPreview(member, today);
      expect(preview.quota).toBe(70000);
      expect(preview.creditApplied).toBe(10000);
      expect(preview.cash).toBe(preview.gross - 10000);
      const result = recordDuesCollection(member, {
        method: 'efectivo',
        today,
      });
      expect(result.payment.creditApplied).toBe(10000);
      expect(result.payment.amount).toBe(preview.cash);
      expect(result.member.outstandingBalance).toBe(0);
      expect(result.member.creditBalance || 0).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('socio 9751: desync unpaid 70k / ficha 7k no inventa crédito de 63k', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      const member = {
        memberId: '9751',
        name: 'Jorge Maximilia Calderon Luna',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 7000,
        unpaidCapital: 70000,
        nextDueDate: '2026-12-10',
        lastPaymentDate: '2026-11-01',
        paymentHistory: [{
          amount: 70000,
          method: 'transferencia',
          paidAt: '2026-11-01',
          period: 'Octubre del 2026',
          receiptNumber: '03656347',
        }],
      };
      const today = new Date('2026-11-20T12:00:00-03:00');
      const preview = collectionPreview(member, today);
      expect(preview.creditApplied).toBe(0);
      expect(preview.balanceDesync?.code).toBe('unpaid_above_outstanding');
      expect(preview.balanceDesync?.gap).toBe(63000);
      expect(preview.cash).toBe(preview.gross);
      expect(preview.cash).toBe(7000);
      expect(preview.quota).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('un crédito real no se aplica dos veces', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      const member = {
        memberId: '9751-credit',
        name: 'Crédito real',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 70000,
        unpaidCapital: 70000,
        creditBalance: 10000,
        nextDueDate: '2026-11-10',
        paymentHistory: [],
      };
      const today = new Date('2026-11-12T15:00:00-03:00');
      const first = recordDuesCollection(member, { method: 'efectivo', today });
      expect(first.payment.creditApplied).toBe(10000);
      expect(first.member.creditBalance || 0).toBe(0);
      const second = collectionPreview(first.member, today);
      expect(second.creditApplied).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('no cobra cuota a vitalicio', () => {
    expect(() => recordDuesCollection({
      memberId: '1622',
      name: 'Vitalicia',
      tier: 'socio_vitalicio',
      outstandingBalance: 32000,
      paymentHistory: [],
    }, { method: 'efectivo' })).toThrow(/no abona cuota social/i);
  });

  it('no cobra cuota a fundador ni a comisión', () => {
    expect(() => recordDuesCollection({
      memberId: '9001',
      name: 'Fundador',
      tier: 'fundador',
      outstandingBalance: 1000,
      paymentHistory: [],
    }, { method: 'efectivo' })).toThrow(/no abona cuota social/i);
    expect(() => recordDuesCollection({
      memberId: '8377',
      name: 'Presidente',
      tier: 'comision',
      outstandingBalance: 1000,
      paymentHistory: [],
    }, { method: 'efectivo' })).toThrow(/no abona cuota social/i);
  });

  it('validatePaymentSplits exige dos medios, suma y comprobantes', () => {
    expect(() => validatePaymentSplits(
      [{ method: 'efectivo', amount: 1000 }],
      1000,
    )).toThrow(/al menos dos medios/i);

    expect(() => validatePaymentSplits([
      { method: 'efectivo', amount: 400 },
      { method: 'efectivo', amount: 400 },
    ], 1000)).toThrow(/suman/i);

    expect(() => validatePaymentSplits([
      { method: 'efectivo', amount: 500 },
      { method: 'transferencia', amount: 500, bankId: 'macro', bankName: 'Banco Macro' },
    ], 1000)).toThrow(/comprobante de la transferencia/i);

    const ok = validatePaymentSplits([
      { method: 'efectivo', amount: 500 },
      {
        method: 'transferencia',
        amount: 500,
        bankId: 'macro',
        bankName: 'Banco Macro',
        receiptName: 'tr.pdf',
        receiptAttachment: { path: '1/tr.pdf', bucket: 'dues-receipts', name: 'tr.pdf' },
      },
    ], 1000);
    expect(ok.splits).toHaveLength(2);
    expect(ok.total).toBe(1000);

    const treasury = validatePaymentSplits([
      { method: 'efectivo', amount: 400 },
      {
        method: 'tarjeta',
        amount: 600,
        receiptName: 'voucher.jpg',
        paymentPlanId: 'visa-contado',
        paymentPlan: {
          id: 'visa-contado',
          installments: 1,
          financingMode: 'issuer_keeps',
        },
      },
    ], 1000, {
      treasuryMatch: true,
      plans: [{ id: 'visa-contado', installments: 1, financingMode: 'issuer_keeps' }],
    });
    expect(treasury.total).toBe(1000);
  });

  it('normalizePaymentSplits descarta medios inválidos e importe 0', () => {
    const splits = normalizePaymentSplits([
      { method: 'efectivo', amount: 100 },
      { method: 'mercado_pago', amount: 50 },
      { method: 'transferencia', amount: 0 },
      { method: 'tarjeta', amount: 200, receiptName: 'v.jpg', receiptAttachment: { path: 'x', name: 'v.jpg' } },
    ]);
    expect(splits.map((s) => s.method)).toEqual(['efectivo', 'tarjeta']);
  });

  it('recordDuesCollection exige comprobante en transferencia', () => {
    const member = { memberId: '11017', name: 'Socio', outstandingBalance: 1000, paymentHistory: [] };
    expect(() => recordDuesCollection(member, { method: 'transferencia' }))
      .toThrow(/comprobante/i);
  });

  it('recordDuesCollection registra pago mixto con dos asientos de débito', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 39600,
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'mixto',
      amount: 39600,
      paymentSplits: [
        { method: 'efectivo', amount: 20000 },
        {
          method: 'transferencia',
          amount: 19600,
          bankId: 'macro',
          bankName: 'Banco Macro',
          receiptName: 'tr.pdf',
          receiptAttachment: {
            path: '11017/tr.pdf',
            bucket: 'dues-receipts',
            name: 'tr.pdf',
            mimeType: 'application/pdf',
            size: 400,
          },
        },
      ],
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.payment.method).toBe('mixto');
    expect(result.payment.paymentSplits).toHaveLength(2);
    expect(result.journalEntry.lines.filter((l) => l.type === 'debit')).toEqual([
      { account: 'Caja General', type: 'debit', amount: 20000 },
      { account: 'Banco Macro', type: 'debit', amount: 19600 },
    ]);
    expect(result.journalEntry.lines.find((l) => l.type === 'credit')?.amount).toBe(39600);
  });

  it('pago mixto rechaza suma distinta al cobro', () => {
    const member = { memberId: '11017', name: 'Socio', outstandingBalance: 1000, paymentHistory: [] };
    expect(() => recordDuesCollection(member, {
      method: 'mixto',
      amount: 1000,
      paymentSplits: [
        { method: 'efectivo', amount: 400 },
        { method: 'efectivo', amount: 400 },
      ],
    })).toThrow(/suman/i);
  });

  it('mixto MP + DATA con financiación B coherente asienta solo el capital social', () => {
    const member = {
      memberId: '10508',
      name: 'Socio',
      outstandingBalance: 693000,
      paymentHistory: [],
    };
    const finFixed = 39383.78;
    const result = recordDuesCollection(member, {
      method: 'mixto',
      amount: 693000,
      paymentPlans: [{
        id: 'data-3',
        label: 'DATA 3 cuotas',
        installments: 3,
        financingMode: 'issuer_keeps',
        allowOperatorOverride: true,
      }],
      paymentSplits: [
        {
          method: 'transferencia',
          amount: 300000,
          bankId: 'mercadopago',
          bankName: 'Mercado Pago',
          receiptName: 'mp.pdf',
          receiptAttachment: {
            path: '10508/mp.pdf',
            bucket: 'dues-receipts',
            name: 'mp.pdf',
            mimeType: 'application/pdf',
            size: 100,
          },
        },
        {
          method: 'tarjeta',
          amount: 393000,
          paymentPlanId: 'data-3',
          paymentPlanLabel: 'DATA 3 cuotas',
          financingFixed: finFixed,
          voucherAmount: 432383.78,
          receiptParse: {
            source: 'manual',
            reference: '1300-305',
            amount: 432383.78,
            bankOrCard: 'DATA 3 cuotas',
          },
          receiptName: 'Manual · 1300-305',
        },
      ],
      today: new Date('2026-11-18T12:00:00'),
    });
    const card = result.payment.paymentSplits.find((row) => row.method === 'tarjeta');
    expect(card.voucherAmount).toBe(432383.78);
    expect(card.amount).toBe(393000);
    expect(card.cardFinancing.mode).toBe('issuer_keeps');
    expect(result.journalEntry.lines.filter((l) => l.type === 'debit')).toEqual([
      { account: 'Mercado Pago', type: 'debit', amount: 300000 },
      { account: 'Tarjetas a cobrar', type: 'debit', amount: 393000 },
    ]);
    expect(result.journalEntry.lines.find((l) => l.type === 'credit')?.amount).toBe(693000);
  });

  it('recordDuesCollection exige comprobante en tarjeta y asienta en Tarjetas a cobrar', () => {
    const member = { memberId: '11017', name: 'Socio', outstandingBalance: 1000, paymentHistory: [] };
    expect(() => recordDuesCollection(member, { method: 'tarjeta' }))
      .toThrow(/comprobante/i);
    const result = recordDuesCollection(member, {
      method: 'tarjeta',
      receiptName: 'voucher.jpg',
      receiptAttachment: {
        path: '11017/voucher.jpg',
        bucket: 'dues-receipts',
        name: 'voucher.jpg',
        mimeType: 'image/jpeg',
        size: 1200,
      },
      paymentPlanId: 'visa-3',
      paymentPlanLabel: 'Visa 3 cuotas',
      receiptParse: { amount: 1000, bankOrCard: 'Visa', reference: 'OP-1' },
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.payment.method).toBe('tarjeta');
    expect(result.payment.paymentPlanId).toBe('visa-3');
    expect(result.payment.paymentPlanLabel).toBe('Visa 3 cuotas');
    expect(result.payment.receiptParse?.reference).toBe('OP-1');
    expect(result.journalEntry.lines[0].account).toBe('Tarjetas a cobrar');
    expect(result.payment.concept).toMatch(/Plan: Visa 3 cuotas/);
  });

  it('recordDuesCollection registra transferencia con banco y comprobante', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 1000,
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'transferencia',
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptName: 'comprobante.pdf',
      receiptAttachment: {
        path: '11017/abc.pdf',
        bucket: 'dues-receipts',
        name: 'comprobante.pdf',
        mimeType: 'application/pdf',
        size: 900,
      },
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.payment.receiptName).toBe('comprobante.pdf');
    expect(result.payment.receiptPath).toBe('11017/abc.pdf');
    expect(result.journalEntry.lines[0].account).toBe('Banco Macro');
    expect(result.journalEntry.description).toMatch(/Comp: comprobante.pdf/);
  });

  it('acepta un comprobante manual sin archivo', () => {
    const member = { memberId: '11017', name: 'Socio', outstandingBalance: 1000, paymentHistory: [] };
    expect(() => recordDuesCollection(member, {
      method: 'tarjeta',
      receiptParse: { source: 'manual', reference: '   ' },
    })).toThrow(/referencia/i);

    const result = recordDuesCollection(member, {
      method: 'transferencia',
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptParse: {
        source: 'manual',
        reference: 'OP-8841',
        amount: 1000,
        date: '2026-09-05',
        bankOrCard: 'Banco Macro',
      },
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.payment.receiptPath).toBeNull();
    expect(result.payment.receiptName).toBe('Manual · OP-8841');
    expect(result.payment.receiptParse.reference).toBe('OP-8841');
    expect(result.journalEntry.description).toMatch(/Comp: Manual · OP-8841/);

    const mixed = validatePaymentSplits([
      { method: 'efectivo', amount: 500 },
      {
        method: 'transferencia',
        amount: 500,
        receiptParse: { source: 'manual', reference: 'TR-1', amount: 500 },
      },
    ], 1000);
    expect(mixed.splits[1].receiptName).toBe('Manual · TR-1');
    expect(mixed.splits[1].receiptPath).toBeNull();
  });

  it('transferencia sin archivo en Supabase no registra el cobro', () => {
    const member = { memberId: '11017', name: 'Socio', outstandingBalance: 1000, paymentHistory: [] };
    expect(() => recordDuesCollection(member, {
      method: 'transferencia',
      receiptName: 'solo-nombre.pdf',
    })).toThrow(/supabase/i);
  });

  it('transferencia desde Sin identificar entra directo como cuota', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 32000,
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'transferencia',
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptName: 'REF-BANCO',
      treasuryMatch: true,
      amount: 32000,
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.method).toBe('transferencia');
    expect(result.journalEntry.lines[0].account).toBe('Banco Macro');
    expect(result.journalEntry.lines[1].account).toBe('Cuotas Sociales');
  });

  it('el descuento es un monto con detalle y no parte la cuota', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 32000,
      paymentHistory: [],
    };
    expect(() => recordDuesCollection(member, {
      method: 'efectivo',
      amount: 30000,
      discount: 2000,
      today: new Date('2026-09-05T12:00:00'),
    })).toThrow(/detalle del descuento/i);
    expect(() => collectionDiscount(32000, { discount: 40000, detail: 'de más' }))
      .toThrow(/supera el cobro/i);

    const result = recordDuesCollection(member, {
      method: 'efectivo',
      amount: 30000,
      discount: 2000,
      discountDetail: 'Convenio de caja',
      today: new Date('2026-09-05T12:00:00'),
    });
    expect(result.payment.amount).toBe(30000);
    expect(result.payment.discount).toBe(2000);
    expect(result.payment.discountDetail).toBe('Convenio de caja');
    expect(result.payment.quota).toBe(32000);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.journalEntry.lines).toEqual([
      { account: 'Caja General', type: 'debit', amount: 30000 },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: 2000 },
      { account: 'Cuotas Sociales', type: 'credit', amount: 32000 },
    ]);
    expect(cobroPeriods(member, result.payment).discount).toBe(2000);
    expect(cobroPeriods(member, result.payment).discountDetail).toBe('Convenio de caja');
  });

  it('el descuento baja el dinero en a cuenta y en débito, y cubre el período entero', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    try {
      const today = new Date('2026-11-05T15:00:00-03:00');
      const onAccount = recordDuesCollection({
        memberId: '10896',
        name: 'Dario',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 70000,
        unpaidCapital: 70000,
        nextDueDate: '2026-11-10',
        paymentHistory: [],
      }, {
        method: 'a_cuenta',
        amount: 65000,
        discount: 5000,
        discountDetail: 'Convenio de caja',
        today,
      });
      expect(onAccount.payment.amount).toBe(65000);
      expect(onAccount.payment.discount).toBe(5000);
      expect(onAccount.payment.discountDetail).toBe('Convenio de caja');
      expect(onAccount.member.outstandingBalance).toBe(0);
      expect(onAccount.journalEntry.lines).toEqual(expect.arrayContaining([
        { account: 'Caja General', type: 'debit', amount: 65000 },
        { account: 'Descuentos sobre cuotas', type: 'debit', amount: 5000 },
      ]));

      const debit = recordDuesCollection({
        memberId: '10901',
        name: 'Débito',
        tier: 'socio_familiar',
        cuotaCategories: ['SOCIO FAMILIAR'],
        outstandingBalance: 70000,
        unpaidCapital: 70000,
        nextDueDate: '2026-11-10',
        paymentHistory: [],
      }, {
        method: 'debito',
        bankId: 'macro',
        bankName: 'Banco Macro',
        amount: 65000,
        discount: 5000,
        discountDetail: 'Convenio de caja',
        today,
        receiptParse: { source: 'manual', reference: 'DEB-1', amount: 65000, date: '2026-11-05' },
      });
      expect(debit.payment.method).toBe('debito');
      expect(debit.payment.amount).toBe(65000);
      expect(debit.payment.discount).toBe(5000);
      expect(debit.payment.surcharge).toBe(0);
      expect(debit.journalEntry.lines).toEqual(expect.arrayContaining([
        { account: 'Descuentos sobre cuotas', type: 'debit', amount: 5000 },
      ]));
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('el 11 de noviembre cobra $ 77.000 (cuota $ 70.000 + recargo $ 7.000) y no diciembre', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-11T12:00:00-03:00');
    const member = {
      memberId: '10500',
      name: 'Familiar de prueba',
      tier: 'socio_familiar',
      status: 'active',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 70000,
      nextDueDate: '2026-12-10',
      paymentHistory: [],
    };
    try {
      const preview = collectionPreview(member, today);
      expect(preview.periods.map((row) => row.dueOn)).toEqual(['2026-11-10']);
      expect(preview.quota).toBe(70000);
      expect(preview.surcharge).toBe(7000);
      expect(preview.cash).toBe(77000);

      const paid = recordDuesCollection(member, { method: 'efectivo', today });
      expect(paid.payment.periodDueOns).toEqual(['2026-11-10']);
      expect(paid.payment.quota).toBe(70000);
      expect(paid.payment.surcharge).toBe(7000);
      expect(paid.payment.amount).toBe(77000);
      expect(paid.payment.quota + paid.payment.surcharge).toBe(paid.payment.amount);
      expect(paid.member.outstandingBalance).toBe(0);
      expect(paid.ledgerEntry.value).toBe(-77000);
      expect(paid.journalEntry.lines).toEqual([
        { account: 'Caja General', type: 'debit', amount: 77000 },
        { account: 'Cuotas Sociales', type: 'credit', amount: 77000 },
      ]);
      expect(paymentCorrespondsTo(paid.payment)).toMatch(/Noviembre 2026/);
      expect(paymentCorrespondsTo(paid.payment)).not.toMatch(/diciembre/i);
      expect(receiptChargeLines(paid.payment)[0].payable).toBe(77000);
      expect(mpSubscribeAmount(70000)).toBe(70000);

      const withDiscount = recordDuesCollection(member, {
        method: 'efectivo',
        today,
        amount: 76000,
        discount: 1000,
        discountDetail: 'Convenio de caja',
      });
      expect(withDiscount.payment.amount).toBe(76000);
      expect(withDiscount.payment.quota).toBe(70000);
      expect(withDiscount.payment.surcharge).toBe(7000);
      expect(withDiscount.member.outstandingBalance).toBe(0);
      expect(withDiscount.journalEntry.lines).toEqual([
        { account: 'Caja General', type: 'debit', amount: 76000 },
        { account: 'Descuentos sobre cuotas', type: 'debit', amount: 1000 },
        { account: 'Cuotas Sociales', type: 'credit', amount: 77000 },
      ]);
      expect(receiptChargeLines(withDiscount.payment)[0].payable).toBe(77000);
      expect(receiptDiscountLine(withDiscount.payment).amount).toBe(1000);

      const onTime = recordDuesCollection(member, {
        method: 'efectivo',
        today: new Date('2026-11-10T12:00:00-03:00'),
      });
      expect(onTime.payment.surcharge).toBe(0);
      expect(onTime.payment.amount).toBe(70000);
      expect(onTime.payment.periodDueOns).toEqual(['2026-11-10']);
      expect(onTime.member.outstandingBalance).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('el recargo se cobra siempre', () => {
    const member = {
      memberId: '1004',
      name: 'Paula',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 70000,
      nextDueDate: '2026-10-10',
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-10-20T12:00:00'),
    });
    expect(result.payment.quota).toBe(70000);
    expect(result.payment.surcharge).toBe(7000);
    expect(result.payment.amount).toBe(77000);
    expect(result.member.outstandingBalance).toBe(0);
  });

  it('un superadmin borra el recargo cobrado y queda a favor', () => {
    const member = {
      memberId: '1004',
      name: 'Paula',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 70000,
      nextDueDate: '2026-10-10',
      paymentHistory: [],
    };
    const charged = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-10-20T12:00:00'),
    });
    const removed = removeDuesSurcharge(charged.member, charged.payment.id, {
      removedBy: 'Administración',
      reason: 'Recargo cobrado de más',
    });
    expect(removed.payment.amount).toBe(77000);
    expect(removed.payment.surcharge).toBe(0);
    expect(removed.payment.removedSurcharge).toBe(7000);
    expect(removed.payment.surchargeRemovedBy).toBe('Administración');
    expect(removed.member.outstandingBalance).toBe(-7000);
  });

  it('al día sin mes abierto no inventa cuota (muestra clear)', () => {
    const member = {
      memberId: '101600',
      name: 'Florencia',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 0,
      nextDueDate: '2026-12-10',
      lastPaymentDate: '2026-11-09',
      paymentHistory: [{
        id: 'pay-nov',
        date: '2026-11-09',
        amount: 70000,
        status: 'paid',
        periodDueOns: ['2026-11-10'],
      }],
    };
    const preview = collectionPreview(member, new Date('2026-11-09T15:00:00'));
    expect(preview.clear).toBe(true);
    expect(preview.cash).toBe(0);
    expect(preview.gross).toBe(0);
    expect(preview.periods).toEqual([]);
  });

  it('el saldo a favor se imputa al próximo pago', () => {
    const member = {
      memberId: '1005',
      name: 'Nora',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: -7000,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-13',
      paymentHistory: [],
    };
    const preview = collectionPreview(member, new Date('2026-10-22T12:00:00'));
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-10-22T12:00:00'),
    });
    expect(preview.creditApplied).toBe(7000);
    expect(result.payment.creditApplied).toBe(7000);
    expect(result.payment.amount).toBe(preview.cash);
    expect(result.payment.amount).toBe(preview.gross - 7000);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.journalEntry.lines[0].amount).toBe(result.payment.amount);
  });

  it('si el saldo a favor cubre la cuota, el resto queda', () => {
    const member = {
      memberId: '1006',
      name: 'Luis',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: -100000,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-13',
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-10-22T12:00:00'),
    });
    expect(result.payment.amount).toBe(0);
    expect(result.payment.creditApplied).toBeGreaterThan(0);
    expect(result.member.outstandingBalance).toBe(-(100000 - result.payment.creditApplied));
    expect(result.journalEntry.lines).toEqual([
      { account: 'Cuotas Sociales Cobradas por Adelantado', type: 'debit', amount: result.payment.creditApplied },
      { account: 'Cuotas Sociales', type: 'credit', amount: result.payment.creditApplied },
    ]);
  });

  it('si cobra un adherente, baja el saldo del titular', () => {
    const titular = {
      memberId: '10009',
      name: 'Titular',
      tier: 'socio_familiar',
      outstandingBalance: 70000,
      paymentHistory: [],
    };
    const hijo = {
      memberId: '3501',
      name: 'Hijo',
      familyPrincipalNumber: '10009',
      tier: 'grupo_familiar_familiar',
      outstandingBalance: 0,
      paymentHistory: [],
    };
    const result = recordDuesCollection(hijo, {
      method: 'efectivo',
      members: [titular, hijo],
      today: new Date('2026-10-20T12:00:00'),
    });
    expect(result.member.memberId).toBe('10009');
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.collectedFromMemberId).toBe('3501');
    expect(result.payment.quota).toBe(70000);
    expect(result.payment.amount).toBe(77000);
  });

  it('anula un cobro y deja el rastro', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 40000,
      nextDueDate: '2026-10-10',
      paymentHistory: [],
    };
    const charged = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-10-20T12:00:00'),
    });
    const voided = voidMemberDuesPayment(charged.member, charged.payment.id, {
      voidedBy: 'Paula',
      reason: 'Carga duplicada',
      today: new Date('2026-10-20T15:00:00'),
    });
    expect(voided.payment.status).toBe('void');
    expect(voided.payment.voidedByName).toBe('Paula');
    expect(voided.payment.voidReason).toBe('Carga duplicada');
    expect(voided.member.outstandingBalance).toBe(40000);
    expect(voided.member.paymentHistory[0].status).toBe('void');
    expect(voided.journalEntry.description).toMatch(/Anulación/);
    expect(voided.journalEntry.description).toMatch(/Paula/);
    expect(voided.journalEntry.description).toMatch(/Carga duplicada/);
    expect(voided.member.nextDueDate).toBe('2026-10-10');
    expect(voided.ledgerEntry?.type).toBe('cuota');
    expect(voided.ledgerEntry?.source).toBe('dues_void');
  });

  it('anula un cobro con descuento revirtiendo también Descuentos sobre cuotas', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '11018',
      name: 'Socio descuento',
      tier: 'socio_individual',
      status: 'active',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      outstandingBalance: 40000,
      nextDueDate: '2026-11-10',
      paymentHistory: [],
    };
    try {
      const charged = recordDuesCollection(member, {
        method: 'efectivo',
        today: new Date('2026-11-05T12:00:00'),
        discount: 5000,
        discountDetail: 'Convenio mostrador',
      });
      expect(charged.payment.amount).toBe(35000);
      expect(charged.payment.discount).toBe(5000);
      const voided = voidMemberDuesPayment(charged.member, charged.payment.id, {
        voidedBy: 'Paula',
        reason: 'Descuento mal cargado',
        today: new Date('2026-11-05T15:00:00'),
      });
      expect(voided.member.outstandingBalance).toBe(40000);
      expect(voided.journalEntry.lines).toEqual(expect.arrayContaining([
        { account: 'Cuotas Sociales', type: 'debit', amount: 40000 },
        { account: 'Caja General', type: 'credit', amount: 35000 },
        { account: 'Descuentos sobre cuotas', type: 'credit', amount: 5000 },
      ]));
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('anula un pago mixto revirtiendo cada medio a su cuenta', () => {
    const member = {
      memberId: '11017',
      name: 'Socio',
      outstandingBalance: 39600,
      paymentHistory: [],
    };
    const charged = recordDuesCollection(member, {
      method: 'mixto',
      amount: 39600,
      paymentSplits: [
        { method: 'efectivo', amount: 20000 },
        {
          method: 'transferencia',
          amount: 19600,
          bankId: 'macro',
          bankName: 'Banco Macro',
          receiptName: 'tr.pdf',
          receiptAttachment: {
            path: '11017/tr.pdf',
            bucket: 'dues-receipts',
            name: 'tr.pdf',
            mimeType: 'application/pdf',
            size: 400,
          },
        },
      ],
      today: new Date('2026-09-05T12:00:00'),
    });
    const voided = voidMemberDuesPayment(charged.member, charged.payment.id, {
      voidedBy: 'Paula',
      reason: 'Pago mixto duplicado',
      today: new Date('2026-09-05T15:00:00'),
    });
    expect(voided.member.outstandingBalance).toBe(39600);
    expect(voided.journalEntry.lines.filter((l) => l.type === 'credit')).toEqual([
      { account: 'Caja General', type: 'credit', amount: 20000 },
      { account: 'Banco Macro', type: 'credit', amount: 19600 },
    ]);
    expect(voided.journalEntry.lines.find((l) => l.type === 'debit')?.amount).toBe(39600);
  });

  it('persistDuesCollection actualiza padrón, ledger y diario', async () => {
    const member = {
      memberId: '9',
      name: 'Ana',
      outstandingBalance: 2000,
      paymentHistory: [],
    };
    const members = [member];
    const result = recordDuesCollection(member, {
      method: 'mercadopago',
      today: new Date('2026-09-05T12:00:00'),
    });
    const ledger = [];
    const journal = [];
    await persistDuesCollection(result, {
      setMembers: (fn) => { members.splice(0, members.length, ...fn(members)); },
      onAccountEntry: (entry) => ledger.push(entry),
      addJournalEntry: async (entry) => {
        const saved = { ...entry, id: entry.id || `je-test-${journal.length + 1}` };
        journal.push(saved);
        return saved;
      },
    });
    expect(members[0].outstandingBalance).toBe(0);
    expect(ledger[0].type).toBe('pago');
    expect(journal[0].sourceModule).toBe('cuotas');
  });

  it('persistDuesCollection avisa si el asiento de caja falla', async () => {
    const member = {
      memberId: '9',
      name: 'Ana',
      outstandingBalance: 2000,
      paymentHistory: [],
    };
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      today: new Date('2026-09-05T12:00:00'),
    });
    await expect(
      persistDuesCollection(result, {
        setMembers: () => {},
        addJournalEntry: async () => { throw new Error('plan de cuentas vacío'); },
      }),
    ).rejects.toThrow(/no entró a caja ni al diario/i);
  });
});

describe('débito como medio de cobro', () => {
  it('exige comprobante (archivo o manual) y usa banco', () => {
    expect(duesMethodNeedsReceipt('debito')).toBe(true);
    expect(duesMethodUsesBank('debito')).toBe(true);
    expect(duesMethodSkipsSurcharge('debito')).toBe(true);
    expect(duesMethodSkipsSurcharge('debito_automatico')).toBe(true);
    expect(duesMethodSkipsSurcharge('galicia')).toBe(true);
    expect(duesMethodSkipsSurcharge('Débito Galicia')).toBe(true);
    expect(duesMethodSkipsSurcharge('transferencia')).toBe(false);
    expect(duesMethodSkipsSurcharge('mercadopago')).toBe(false);
    expect(duesReceiptRequiredMessage('debito')).toMatch(/débito/i);
  });

  it('registra débito con referencia manual en el banco elegido', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-05T12:00:00-03:00');
    const member = {
      memberId: '10901',
      name: 'Débito de prueba',
      tier: 'socio_individual',
      status: 'active',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      outstandingBalance: 40000,
      nextDueDate: '2026-11-10',
      paymentHistory: [],
    };
    try {
      const paid = recordDuesCollection(member, {
        method: 'debito',
        bankId: 'macro',
        bankName: 'Banco Macro',
        today,
        receiptParse: {
          source: 'manual',
          reference: 'DEB-9988',
          amount: 40000,
          date: '2026-11-05',
        },
      });
      expect(paid.payment.method).toBe('debito');
      expect(paid.payment.bankId).toBe('macro');
      expect(paid.payment.receiptName).toMatch(/Manual · DEB-9988/);
      expect(paid.journalEntry.lines).toEqual([
        { account: 'Banco Macro', type: 'debit', amount: 40000 },
        { account: 'Cuotas Sociales', type: 'credit', amount: 40000 },
      ]);
      expect(paid.member.outstandingBalance).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('en mora cobra solo capital: sin el 10 %', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-15T12:00:00-03:00');
    const member = {
      memberId: '10902',
      name: 'Débito sin mora',
      tier: 'socio_familiar',
      status: 'active',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 70000,
      nextDueDate: '2026-11-10',
      paymentHistory: [],
    };
    try {
      const previewCash = collectionPreview(member, today).cash;
      const previewDebito = collectionPreview(member, today, { skipSurcharge: true });
      expect(previewCash).toBe(77000);
      expect(previewDebito.surcharge).toBe(0);
      expect(previewDebito.cash).toBe(70000);

      const paid = recordDuesCollection(member, {
        method: 'debito',
        bankId: 'macro',
        bankName: 'Banco Macro',
        today,
        amount: previewDebito.cash,
        receiptParse: {
          source: 'manual',
          reference: 'DEB-SIN-RECARGO',
          amount: 70000,
          date: '2026-11-15',
        },
      });
      expect(paid.payment.amount).toBe(70000);
      expect(paid.payment.quota).toBe(70000);
      expect(paid.payment.surcharge).toBe(0);
      expect(paid.payment.waivedSurcharge || 0).toBe(0);
      expect(paid.member.outstandingBalance).toBe(0);
      expect(paid.journalEntry.lines).toEqual([
        { account: 'Banco Macro', type: 'debit', amount: 70000 },
        { account: 'Cuotas Sociales', type: 'credit', amount: 70000 },
      ]);

      const periods = cobroPeriods(paid.member, paid.payment);
      expect(periods.surcharge).toBe(0);
      expect(periods.skipSurcharge).toBe(true);
      expect(periods.schedule.every((row) => Number(row.lateBase) === 0)).toBe(true);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('débito sobre apertura con mora embebida no deja los $7.000 (caso 9751)', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '9751',
      name: 'Jorge Maximilia Calderon Luna',
      tier: 'socio_familiar',
      status: 'active',
      cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 77000,
      unpaidCapital: 70000,
      nextDueDate: '2026-10-10',
      paymentHistory: [],
    };
    const today = new Date('2026-11-01T12:00:00-03:00');
    try {
      const imported = applyImportedMemberPayment(member, {
        amount: 70000,
        date: '2026-11-01',
        method: 'debito',
        voucher: '03656347',
        bankName: 'Banco Macro',
        paidAtReason: 'Importación débitos LILA noviembre 2026',
      });
      expect(imported.payment.surcharge || 0).toBe(0);
      expect(imported.member.outstandingBalance).toBe(0);

      const collected = recordDuesCollection(member, {
        method: 'debito',
        bankId: 'macro',
        bankName: 'Banco Macro',
        today,
        amount: 70000,
        receiptParse: {
          source: 'manual',
          reference: '03656347',
          amount: 70000,
          date: '2026-11-01',
        },
      });
      expect(collected.payment.surcharge || 0).toBe(0);
      expect(collected.member.outstandingBalance).toBe(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('importación marcada como débito no adelanta con el 10 %', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '10903',
      name: 'Import débito',
      tier: 'socio_individual',
      status: 'active',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      outstandingBalance: 0,
      nextDueDate: '2026-11-10',
      paymentHistory: [],
    };
    try {
      const { payment, member: next } = applyImportedMemberPayment(member, {
        amount: 40000,
        date: '2026-11-15',
        method: 'debito',
        voucher: 'DEB-IMP-1',
      });
      expect(payment.surcharge || 0).toBe(0);
      expect(payment.amount).toBe(40000);
      expect(next.outstandingBalance).toBeLessThanOrEqual(0.01);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });
});

describe('applyImportedMemberPayment', () => {
  it('anticipa un mes si el socio ya está al día', () => {
    const member = {
      memberId: '3008',
      name: 'Test',
      tier: 'socio_individual',
      outstandingBalance: 0,
      nextDueDate: '2026-11-10',
      paymentHistory: [],
    };
    const { member: next, fullyPaid } = applyImportedMemberPayment(member, {
      amount: 40000,
      date: '2026-10-16',
      id: 'mcp-1',
    });
    expect(fullyPaid).toBe(true);
    expect(next.outstandingBalance).toBe(0);
    expect(next.nextDueDate).toBe('2026-12-10');
    expect(next.paymentHistory[0].id).toBe('mcp-1');
  });
});

describe('financiación POS núcleo', () => {
  const receipt = {
    path: 'x/voucher.jpg',
    bucket: 'dues-receipts',
    name: 'voucher.jpg',
    mimeType: 'image/jpeg',
    size: 100,
  };

  it('modo B: cupón mayor, asiento solo por capital social', () => {
    const member = { memberId: 'pos-b', name: 'POS B', outstandingBalance: 70000, paymentHistory: [] };
    const result = recordDuesCollection(member, {
      method: 'tarjeta',
      amount: 70000,
      receiptAttachment: receipt,
      receiptName: 'voucher.jpg',
      paymentPlanId: 'visa-3',
      paymentPlanLabel: 'Visa 3 cuotas',
      paymentPlans: [{
        id: 'visa-3',
        label: 'Visa 3 cuotas',
        installments: 3,
        financingMode: 'issuer_keeps',
        financingPercent: 10,
        allowOperatorOverride: true,
      }],
      financingPercent: 10,
      receiptParse: { amount: 77000, reference: 'B-OK' },
      today: new Date('2026-11-05T12:00:00'),
    });
    expect(result.payment.amount).toBe(70000);
    expect(result.payment.cardFinancing.voucherTotal).toBe(77000);
    expect(result.payment.cardFinancing.mode).toBe('issuer_keeps');
    expect(result.journalEntry.lines.find((l) => l.type === 'debit')?.amount).toBe(70000);
    expect(result.journalEntry.lines.every((l) => l.account !== 'Ingresos por financiación tarjetas')).toBe(true);
  });

  it('modo A: asienta ingreso por financiación', () => {
    const member = { memberId: 'pos-a', name: 'POS A', outstandingBalance: 70000, paymentHistory: [] };
    const result = recordDuesCollection(member, {
      method: 'tarjeta',
      amount: 70000,
      receiptAttachment: receipt,
      receiptName: 'voucher.jpg',
      paymentPlanId: 'visa-3-a',
      paymentPlans: [{
        id: 'visa-3-a',
        label: 'Visa 3 A',
        installments: 3,
        financingMode: 'club_keeps',
        financingPercent: 10,
        allowOperatorOverride: true,
      }],
      financingPercent: 10,
      receiptParse: { amount: 77000, reference: 'A-OK' },
      today: new Date('2026-11-05T12:00:00'),
    });
    expect(result.payment.cardFinancing.mode).toBe('club_keeps');
    expect(result.journalEntry.lines.find((l) => l.type === 'debit')?.amount).toBe(77000);
    expect(result.journalEntry.lines.find((l) => l.account === 'Ingresos por financiación tarjetas')?.amount).toBe(7000);
    expect(result.member.outstandingBalance).toBe(0);
  });

  it('mixto efectivo + POS con financiación solo en tramo tarjeta', () => {
    const member = { memberId: 'pos-mix', name: 'Mix', outstandingBalance: 70000, paymentHistory: [] };
    const result = recordDuesCollection(member, {
      method: 'mixto',
      amount: 70000,
      paymentPlans: [{
        id: 'visa-3-a',
        installments: 3,
        financingMode: 'club_keeps',
        financingPercent: 10,
        allowOperatorOverride: true,
      }],
      paymentSplits: [
        { method: 'efectivo', amount: 30000 },
        {
          method: 'tarjeta',
          amount: 40000,
          receiptAttachment: receipt,
          receiptName: 'voucher.jpg',
          paymentPlanId: 'visa-3-a',
          financingPercent: 10,
          receiptParse: { amount: 44000, reference: 'MIX' },
        },
      ],
      today: new Date('2026-11-05T12:00:00'),
    });
    const card = result.payment.paymentSplits.find((r) => r.method === 'tarjeta');
    expect(card.cardFinancing.financingAmount).toBe(4000);
    expect(card.cardFinancing.voucherTotal).toBe(44000);
    expect(result.payment.paymentSplits.find((r) => r.method === 'efectivo').cardFinancing).toBeNull();
    const debitCard = result.journalEntry.lines.find((l) => l.account === 'Tarjetas a cobrar');
    expect(debitCard.amount).toBe(44000);
    expect(result.journalEntry.lines.find((l) => l.account === 'Ingresos por financiación tarjetas')?.amount).toBe(4000);
  });

  it('void modo A revierte también el haber de financiación', () => {
    const member = { memberId: 'pos-void', name: 'Void', outstandingBalance: 70000, paymentHistory: [] };
    const charged = recordDuesCollection(member, {
      method: 'tarjeta',
      amount: 70000,
      receiptAttachment: receipt,
      receiptName: 'voucher.jpg',
      paymentPlanId: 'visa-3-a',
      paymentPlans: [{
        id: 'visa-3-a',
        label: 'Visa 3 A',
        installments: 3,
        financingMode: 'club_keeps',
        financingPercent: 10,
        allowOperatorOverride: true,
      }],
      financingPercent: 10,
      receiptParse: { amount: 77000, reference: 'VOID' },
      today: new Date('2026-11-05T12:00:00'),
    });
    const voided = voidMemberDuesPayment(charged.member, charged.payment.id, {
      reason: 'Duplicado de cobro POS',
      today: new Date('2026-11-06T12:00:00'),
    });
    expect(voided.member.outstandingBalance).toBe(70000);
    expect(voided.journalEntry.lines.find((l) => l.account === 'Ingresos por financiación tarjetas' && l.type === 'debit')?.amount)
      .toBe(7000);
  });

  it('chargeback pendiente bloquea anulación a medias', () => {
    const member = {
      memberId: 'pos-cb',
      name: 'CB',
      outstandingBalance: 0,
      paymentHistory: [{
        id: 'pay-1',
        amount: 70000,
        method: 'tarjeta',
        status: 'paid',
        posChargebackPending: true,
        cardFinancing: { mode: 'club_keeps', financingAmount: 7000 },
      }],
    };
    expect(() => voidMemberDuesPayment(member, 'pay-1', {
      reason: 'Chargeback del adquirente',
    })).toThrow(/no soportada/i);
  });

  it('cobra cuota social y tenis en una única operación con dos haberes', () => {
    const dueOn = '2026-12-10';
    const member = {
      memberId: 'isolation-1',
      name: 'Socio sintético con cuota y tenis',
      tier: 'socio_familiar',
      status: 'active',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      outstandingBalance: 82000,
      nextDueDate: dueOn,
      duesOpenPeriods: [{ dueOn, capital: 82000, capitalOpen: 82000, lateBase: 0 }],
      feeLedgerLines: [
        { date: '2026-12-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
        { date: '2026-12-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 },
      ],
      paymentHistory: [],
    };
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
      { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, sortOrder: 2 },
    ]);
    try {
      const result = recordDuesCollection(member, {
        method: 'efectivo',
        amount: 82000,
        periodDueOns: [dueOn],
        tennisPeriodDueOns: [dueOn],
        chargeScope: 'all',
        today: new Date('2026-12-05T12:00:00-03:00'),
      });
      const otherMonth = {...member, outstandingBalance: 82000, duesOpenPeriods: [
        {dueOn:'2026-11-10',capital:70000,capitalOpen:70000,lateBase:0},
        {dueOn,capital:12000,capitalOpen:12000,lateBase:0}],
        feeLedgerLines: [{...member.feeLedgerLines[0],date:'2026-11-01'},member.feeLedgerLines[1]]};
      const crossed = recordDuesCollection(otherMonth, {
        method:'efectivo',amount:82000,periodDueOns:['2026-11-10'],tennisPeriodDueOns:[dueOn],
        chargeScope:'all',today:new Date('2026-12-05T12:00:00-03:00'),
      });
      expect(crossed.payment.periodDueOns).toEqual(['2026-11-10']);
      expect(crossed.payment.tennisPeriodDueOns).toEqual([dueOn]);
      expect(result.also).toBeUndefined();
      expect(result.payment.amount).toBe(82000);
      expect(result.payment.socialAmount).toBe(70000);
      expect(result.payment.tennisAmount).toBe(12000);
      expect(result.payment.chargeScope).toBe('all');
      const credits = (result.journalEntry?.lines || []).filter((line) => line.type === 'credit');
      expect(credits).toContainEqual({ account: 'Cuotas Sociales', type: 'credit', amount: 70000 });
      expect(credits).toContainEqual({ account: 'Abonos de Tenis', type: 'credit', amount: 12000 });
      const debits = result.journalEntry.lines.filter((line) => line.type === 'debit');
      expect(debits.reduce((total, line) => total + line.amount, 0)).toBe(82000);
      expect(member.paymentHistory).toEqual([]);
      expect(member.outstandingBalance).toBe(82000);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('cobroPeriods incluye cardFinancing y voucherAmount', () => {
    const periods = cobroPeriods(
      { memberId: '1', name: 'X' },
      {
        amount: 70000,
        method: 'tarjeta',
        periodDueOns: ['2026-11-10'],
        voucherAmount: 77000,
        cardFinancing: { mode: 'issuer_keeps', financingAmount: 7000, voucherTotal: 77000 },
        paymentPlanSnapshot: { id: 'visa-3', financingMode: 'issuer_keeps' },
      },
    );
    expect(periods.voucherAmount).toBe(77000);
    expect(periods.cardFinancing.financingAmount).toBe(7000);
    expect(periods.paymentPlanSnapshot.id).toBe('visa-3');
  });
});
