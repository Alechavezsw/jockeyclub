import { describe, expect, it } from 'vitest';
import { duesReceiptMessage } from './duesPaymentNotice';
import {
  paymentCorrespondsTo,
  receiptChargeLines,
  receiptDiscountLine,
} from './exportPaymentReceiptPdf';
import {
  cobroPeriods,
  collectionDiscount,
  recordDuesCollection,
  voidMemberDuesPayment,
} from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';

const TODAY = new Date('2026-09-05T12:00:00');
const OWED = 400000;
const CUT = 45000;
const CASH = OWED - CUT;
const DETAIL = 'Convenio de caja';

function socio() {
  return {
    memberId: '44000',
    name: 'Nora Quiroga',
    outstandingBalance: OWED,
    unpaidCapital: OWED,
    paymentHistory: [],
  };
}

function cobrar(extra = {}) {
  return recordDuesCollection(socio(), {
    method: 'efectivo',
    amount: CASH,
    discount: CUT,
    discountDetail: DETAIL,
    today: TODAY,
    ...extra,
  });
}

function debitos(entry) {
  return (entry?.lines || []).filter((line) => line.type === 'debit');
}

function creditos(entry) {
  return (entry?.lines || []).filter((line) => line.type === 'credit');
}

function suma(lines) {
  return lines.reduce((total, line) => total + line.amount, 0);
}

const COMPROBANTE = {
  path: '45000/comp.pdf',
  bucket: 'dues-receipts',
  name: 'comp.pdf',
  mimeType: 'application/pdf',
  size: 400,
};

function medioDelCobro(method, cash) {
  if (method === 'transferencia') {
    return {
      bankId: 'macro',
      bankName: 'Banco Macro',
      treasuryMatch: true,
      receiptName: 'comp.pdf',
    };
  }
  if (method === 'debito') {
    return {
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptParse: { source: 'manual', reference: 'DEB-45000', amount: cash, date: '2026-09-05' },
    };
  }
  if (method === 'tarjeta') {
    return {
      receiptName: 'voucher.jpg',
      receiptAttachment: { ...COMPROBANTE, name: 'voucher.jpg', mimeType: 'image/jpeg' },
      paymentPlanId: 'visa-contado',
      paymentPlanLabel: 'Visa contado',
      receiptParse: { bankOrCard: 'Visa', reference: 'OP-45000' },
    };
  }
  if (method === 'mixto') {
    const efectivo = Math.round(cash / 2);
    return {
      paymentSplits: [
        { method: 'efectivo', amount: efectivo },
        {
          method: 'transferencia',
          amount: cash - efectivo,
          bankId: 'macro',
          bankName: 'Banco Macro',
          receiptName: 'comp.pdf',
          receiptAttachment: COMPROBANTE,
        },
      ],
    };
  }
  return {};
}

describe('un socio debía 400.000 y se descontaron 45.000', () => {
  it('el descuento es 45.000 y el dinero que entra es 355.000', () => {
    const cut = collectionDiscount(OWED, { discount: CUT, detail: DETAIL });
    expect(cut.gross).toBe(OWED);
    expect(cut.discount).toBe(CUT);
    expect(cut.cash).toBe(CASH);
    expect(cut.detail).toBe(DETAIL);
  });

  it('en efectivo salda los 400.000, no los 355.000', () => {
    const result = cobrar();
    expect(result.payment.amount).toBe(CASH);
    expect(result.payment.discount).toBe(CUT);
    expect(result.payment.discountDetail).toBe(DETAIL);
    expect(result.payment.quota).toBe(OWED);
    expect(result.payment.balanceBefore).toBe(OWED);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.fullyPaid).toBe(true);
  });

  it('el asiento suma 400.000 de los dos lados: caja, descuento y cuota', () => {
    const { journalEntry } = cobrar();
    expect(journalEntry.lines).toEqual([
      { account: 'Caja General', type: 'debit', amount: CASH },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: CUT },
      { account: 'Cuotas Sociales', type: 'credit', amount: OWED },
    ]);
    expect(suma(debitos(journalEntry))).toBe(OWED);
    expect(suma(creditos(journalEntry))).toBe(OWED);
    expect(journalEntry.description).toMatch(/Descuento Convenio de caja/);
    expect(journalEntry.memberId).toBe('44000');
  });

  it('si no se pasa el efectivo, el descuento se resta solo de los 400.000', () => {
    const result = recordDuesCollection(socio(), {
      method: 'efectivo',
      discount: CUT,
      discountDetail: DETAIL,
      today: TODAY,
    });
    expect(result.payment.amount).toBe(CASH);
    expect(result.payment.quota).toBe(OWED);
    expect(result.member.outstandingBalance).toBe(0);
  });

  it('no reescribe el mes ni el concepto con la palabra descuento', () => {
    const { payment } = cobrar();
    expect(payment.concept || '').not.toMatch(/descuento/i);
    expect(paymentCorrespondsTo(payment)).not.toMatch(/descuento/i);
    expect(paymentCorrespondsTo(payment)).not.toMatch(/355/);
  });

  it('el recibo desglosa la cuenta en 400.000 y aparta los 45.000', () => {
    const { payment } = cobrar();
    const charges = receiptChargeLines(payment);
    const gross = charges.reduce((total, row) => total + row.payable, 0);
    expect(gross).toBe(OWED);
    expect(receiptDiscountLine(payment)).toEqual({
      detail: 'Descuento · Convenio de caja',
      amount: CUT,
    });
  });

  it('el mensaje al socio nombra cuota, descuento y el total entregado', () => {
    const { payment } = cobrar();
    const msg = duesReceiptMessage({ member: socio(), payment });
    expect(msg.content).toMatch(/Cuota:/);
    expect(msg.content).toMatch(/400\.000|400000/);
    expect(msg.content).toMatch(/Descuento:.*Convenio de caja/);
    expect(msg.content).toMatch(/45\.000|45000/);
    expect(msg.content).toMatch(/Total:/);
    expect(msg.content).toMatch(/355\.000|355000/);
  });

  it('el cobro guardado sigue llevando los 45.000 y el detalle', () => {
    const { payment } = cobrar();
    const stored = cobroPeriods(socio(), payment);
    expect(stored.discount).toBe(CUT);
    expect(stored.discountDetail).toBe(DETAIL);
    expect(stored.quota).toBe(OWED);
    expect(stored.balanceBefore).toBe(OWED);
  });

  it('sin el detalle no se cobra, y un descuento mayor a 400.000 tampoco', () => {
    expect(() => recordDuesCollection(socio(), {
      method: 'efectivo',
      amount: CASH,
      discount: CUT,
      today: TODAY,
    })).toThrow(/detalle del descuento/i);
    expect(() => collectionDiscount(OWED, { discount: 400001, detail: DETAIL }))
      .toThrow(/supera el cobro/i);
    expect(() => collectionDiscount(OWED, { discount: -1, detail: DETAIL }))
      .toThrow(/negativo/i);
  });

  it('descontar los 400.000 enteros no hace entrar plata y deja la cuota saldada', () => {
    const result = recordDuesCollection(socio(), {
      method: 'efectivo',
      amount: 0,
      discount: OWED,
      discountDetail: 'Condonación de caja',
      today: TODAY,
    });
    expect(result.payment.amount).toBe(0);
    expect(result.payment.discount).toBe(OWED);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.journalEntry.lines).toEqual([
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: OWED },
      { account: 'Cuotas Sociales', type: 'credit', amount: OWED },
    ]);
  });

  it('en transferencia los 355.000 entran al banco y los 45.000 al descuento', () => {
    const result = cobrar({
      method: 'transferencia',
      bankId: 'macro',
      bankName: 'Banco Macro',
      treasuryMatch: true,
      receiptName: 'macro.pdf',
    });
    expect(result.payment.method).toBe('transferencia');
    expect(result.payment.amount).toBe(CASH);
    expect(debitos(result.journalEntry)).toEqual([
      { account: 'Banco Macro', type: 'debit', amount: CASH },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: CUT },
    ]);
    expect(creditos(result.journalEntry)[0].amount).toBe(OWED);
  });

  it('en Mercado Pago pasa lo mismo: 355.000 cobrados y 45.000 de descuento', () => {
    const result = cobrar({ method: 'mercadopago' });
    expect(result.payment.method).toBe('mercadopago');
    expect(result.payment.amount).toBe(CASH);
    expect(result.payment.discount).toBe(CUT);
    expect(result.member.outstandingBalance).toBe(0);
    expect(suma(debitos(result.journalEntry))).toBe(OWED);
    expect(debitos(result.journalEntry).some((line) => line.account === 'Descuentos sobre cuotas')).toBe(true);
  });

  it('en débito no se cobra recargo y el descuento igual baja los 45.000', () => {
    const result = cobrar({
      method: 'debito',
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptParse: { source: 'manual', reference: 'DEB-44000', amount: CASH, date: '2026-09-05' },
    });
    expect(result.payment.method).toBe('debito');
    expect(result.payment.surcharge).toBe(0);
    expect(result.payment.amount).toBe(CASH);
    expect(result.payment.quota).toBe(OWED);
    expect(result.member.outstandingBalance).toBe(0);
    expect(debitos(result.journalEntry)).toEqual(expect.arrayContaining([
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: CUT },
    ]));
  });

  it('a cuenta con 355.000 y 45.000 de descuento también salda los 400.000', () => {
    const result = cobrar({ method: 'a_cuenta' });
    expect(result.payment.method).toBe('a_cuenta');
    expect(result.payment.amount).toBe(CASH);
    expect(result.payment.discount).toBe(CUT);
    expect(result.payment.concept).toMatch(/a cuenta/i);
    expect(result.payment.concept).not.toMatch(/descuento/i);
    expect(result.member.outstandingBalance).toBe(0);
    const msg = duesReceiptMessage({ member: socio(), payment: result.payment });
    expect(msg.content).toMatch(/Entregado:/);
    expect(msg.content).toMatch(/355\.000|355000/);
    expect(msg.content).toMatch(/Descuento:.*Convenio de caja/);
    expect(msg.content).toMatch(/Cuota:/);
  });

  it.each([
    [400000, 45000],
    [250000, 20000],
    [120000, 15000],
    [77000, 7000],
    [70000, 5000],
    [40000, 8000],
  ])('la deuda de %i se da por terminada con un descuento de %i', (owed, discount) => {
    const cash = owed - discount;
    const result = recordDuesCollection({
      memberId: '45000',
      name: 'Nora Quiroga',
      outstandingBalance: owed,
      unpaidCapital: owed,
      paymentHistory: [],
    }, {
      method: 'efectivo',
      amount: cash,
      discount,
      discountDetail: DETAIL,
      today: TODAY,
    });
    expect(result.fullyPaid).toBe(true);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.amount).toBe(cash);
    expect(result.payment.discount).toBe(discount);
    expect(result.payment.quota).toBe(owed);
    expect(result.payment.balanceBefore).toBe(owed);
    expect(suma(debitos(result.journalEntry))).toBe(owed);
    expect(suma(creditos(result.journalEntry))).toBe(owed);
    expect(debitos(result.journalEntry)).toEqual(expect.arrayContaining([
      { account: 'Caja General', type: 'debit', amount: cash },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: discount },
    ]));
  });

  it.each([
    ['efectivo', 400000, 45000],
    ['a_cuenta', 400000, 45000],
    ['mercadopago', 400000, 45000],
    ['transferencia', 70000, 5000],
    ['debito', 70000, 5000],
    ['tarjeta', 120000, 15000],
    ['mixto', 250000, 20000],
    ['efectivo', 40000, 8000],
    ['a_cuenta', 77000, 7000],
    ['mercadopago', 120000, 15000],
    ['transferencia', 400000, 45000],
    ['debito', 250000, 20000],
    ['tarjeta', 70000, 5000],
    ['mixto', 400000, 45000],
  ])('%s cierra la deuda de %i con descuento %i', (method, owed, discount) => {
    const cash = owed - discount;
    const result = recordDuesCollection({
      memberId: '45000',
      name: 'Nora Quiroga',
      outstandingBalance: owed,
      unpaidCapital: owed,
      paymentHistory: [],
    }, {
      method,
      amount: cash,
      discount,
      discountDetail: DETAIL,
      today: TODAY,
      ...medioDelCobro(method, cash),
    });
    expect(result.payment.method).toBe(method);
    expect(result.fullyPaid).toBe(true);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.amount).toBe(cash);
    expect(result.payment.discount).toBe(discount);
    expect(result.payment.quota).toBe(owed);
    expect(suma(debitos(result.journalEntry))).toBe(owed);
    expect(suma(creditos(result.journalEntry))).toBe(owed);
    expect(debitos(result.journalEntry).some((line) => (
      line.account === 'Descuentos sobre cuotas' && line.amount === discount
    ))).toBe(true);
    const msg = duesReceiptMessage({
      member: { memberId: '45000', name: 'Nora Quiroga' },
      payment: result.payment,
    });
    expect(msg.content).toMatch(/Descuento:.*Convenio de caja/);
  });

  it('en mixto los medios suman 355.000 y el descuento completa los 400.000', () => {
    const result = cobrar({
      method: 'mixto',
      paymentSplits: [
        { method: 'efectivo', amount: 200000 },
        {
          method: 'transferencia',
          amount: 155000,
          bankId: 'macro',
          bankName: 'Banco Macro',
          receiptName: 'tr.pdf',
          receiptAttachment: {
            path: '44000/tr.pdf',
            bucket: 'dues-receipts',
            name: 'tr.pdf',
            mimeType: 'application/pdf',
            size: 400,
          },
        },
      ],
    });
    expect(result.payment.method).toBe('mixto');
    expect(result.payment.paymentSplits.map((row) => row.amount)).toEqual([200000, 155000]);
    expect(result.payment.discount).toBe(CUT);
    expect(suma(debitos(result.journalEntry))).toBe(OWED);
    expect(creditos(result.journalEntry)[0].amount).toBe(OWED);
    expect(debitos(result.journalEntry)).toEqual(expect.arrayContaining([
      { account: 'Caja General', type: 'debit', amount: 200000 },
      { account: 'Banco Macro', type: 'debit', amount: 155000 },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: CUT },
    ]));
    expect(result.member.outstandingBalance).toBe(0);
  });

  it('el mixto no cierra si los medios suman los 400.000 en vez de los 355.000', () => {
    expect(() => cobrar({
      method: 'mixto',
      paymentSplits: [
        { method: 'efectivo', amount: 200000 },
        { method: 'efectivo', amount: 200000 },
      ],
    })).toThrow(/suman/i);
  });

  it('anular el cobro devuelve los 400.000 y revierte los 45.000 de descuento', () => {
    const charged = cobrar();
    const voided = voidMemberDuesPayment(charged.member, charged.payment.id, {
      voidedBy: 'Paula',
      reason: 'Descuento mal cargado',
      today: new Date('2026-09-05T16:00:00'),
    });
    expect(voided.member.outstandingBalance).toBe(OWED);
    expect(voided.payment.status).toBe('void');
    expect(voided.payment.discount).toBe(CUT);
    expect(voided.ledgerEntry.value).toBe(OWED);
    expect(voided.journalEntry.lines).toEqual(expect.arrayContaining([
      { account: 'Caja General', type: 'credit', amount: CASH },
      { account: 'Descuentos sobre cuotas', type: 'credit', amount: CUT },
      { account: 'Cuotas Sociales', type: 'debit', amount: OWED },
    ]));
    expect(suma(debitos(voided.journalEntry))).toBe(OWED);
    expect(suma(creditos(voided.journalEntry))).toBe(OWED);
  });

  it('otro socio con la misma deuda no hereda este descuento', () => {
    const charged = cobrar();
    const otro = {
      memberId: '44001',
      name: 'Otro socio',
      outstandingBalance: OWED,
      paymentHistory: [],
    };
    expect(cobroPeriods(otro, charged.payment).discount).toBe(CUT);
    expect(otro.outstandingBalance).toBe(OWED);
    const limpio = recordDuesCollection(otro, { method: 'efectivo', today: TODAY });
    expect(limpio.payment.discount).toBe(0);
    expect(limpio.payment.amount).toBe(OWED);
    expect(limpio.journalEntry.lines.some((line) => line.account === 'Descuentos sobre cuotas')).toBe(false);
  });

  it('un descuento de 1 peso sobre los 400.000 también queda en el asiento', () => {
    const result = recordDuesCollection(socio(), {
      method: 'efectivo',
      amount: OWED - 1,
      discount: 1,
      discountDetail: 'Ajuste',
      today: TODAY,
    });
    expect(result.payment.amount).toBe(399999);
    expect(result.payment.discount).toBe(1);
    expect(result.member.outstandingBalance).toBe(0);
    expect(debitos(result.journalEntry)).toEqual(expect.arrayContaining([
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: 1 },
    ]));
  });

  it('en noviembre el 10 % sigue entero: el descuento no se lo come', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    try {
      const result = recordDuesCollection({
        memberId: '44002',
        name: 'Iris Mora',
        tier: 'socio_individual',
        status: 'active',
        cuotaCategories: ['SOCIO INDIVIDUAL'],
        outstandingBalance: 40000,
        unpaidCapital: 40000,
        nextDueDate: '2026-11-10',
        paymentHistory: [],
      }, {
        method: 'efectivo',
        amount: 39500,
        discount: 4500,
        discountDetail: 'Convenio de caja',
        today: new Date('2026-11-12T12:00:00-03:00'),
      });
      expect(result.payment.quota).toBe(40000);
      expect(result.payment.surcharge).toBe(4000);
      expect(result.payment.discount).toBe(4500);
      expect(result.payment.amount).toBe(39500);
      expect(result.member.outstandingBalance).toBe(0);
      expect(creditos(result.journalEntry)[0].amount).toBe(44000);
      expect(suma(debitos(result.journalEntry))).toBe(44000);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });
});
