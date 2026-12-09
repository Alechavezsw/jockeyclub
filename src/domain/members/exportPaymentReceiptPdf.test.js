import { describe, expect, it } from 'vitest';
import {
  accountLabel,
  isTennisAbonoPayment,
  paymentCorrespondsTo,
  paymentPeriodLabel,
  receiptCategoryLabel,
  receiptChargeLines,
  receiptCreditLeftover,
  receiptDiscountLine,
  receiptDuesKindLabel,
  receiptMethodLabel,
  receiptCardPlanRows,
  receiptPaymentSplits,
} from './exportPaymentReceiptPdf';
import { paymentAmountTowardDueOn, memberCoveredDueOns, socialAndTennisReceiptParts } from './dues';

describe('exportPaymentReceiptPdf helpers', () => {
  it('el canon de pileta se llama derecho a pileta', () => {
    expect(paymentCorrespondsTo({
      kind: 'pileta',
      concept: 'Canon pileta temporada · LAHOZ PIANTANIDA',
      amount: 90000,
    })).toBe('Derecho a pileta temporada · LAHOZ PIANTANIDA');
  });

  it('muestra la categoría del socio (grupo / socio familiar)', () => {
    expect(receiptCategoryLabel({ tier: 'socio_familiar' })).toMatch(/FAMILIAR/i);
    expect(receiptCategoryLabel({ cuotaCategories: ['GRUPO FAMILIAR (Familiar)'] }))
      .toBe('GRUPO FAMILIAR (FAMILIAR)');
  });

  it('el abono tenis no se etiqueta como cuota social', () => {
    expect(paymentCorrespondsTo({
      chargeScope: 'abono_tenis',
      concept: 'Abono tenis · Efectivo',
      periodDueOns: ['2026-11-10'],
      amount: 12000,
      imputations: [{ dueOn: '2026-11-10', capital: 12000, surcharge: 0 }],
    })).toBe('Pago de abono tenis Noviembre 2026');

    expect(receiptChargeLines({
      chargeScope: 'abono_tenis',
      concept: 'Abono tenis · Noviembre de 2026',
      amount: 12000,
      periodDueOns: ['2026-11-10'],
      imputations: [{ dueOn: '2026-11-10', capital: 12000, surcharge: 0 }],
    })).toEqual([{
      dueOn: '2026-11-10',
      detail: 'Pago de abono tenis Noviembre 2026',
      payable: 12000,
    }]);
  });

  it('arma a qué corresponde el cobro sin mezclar el medio', () => {
    expect(paymentCorrespondsTo({
      concept: 'Cuota social · Transferencia',
      period: 'Octubre 2026',
    })).toBe('Pago de cuota social Octubre 2026');

    expect(paymentCorrespondsTo({
      imputations: [
        { dueOn: '2026-10-10', capital: 70000, surcharge: 0 },
      ],
    })).toMatch(/Pago de cuota social Octubre( de)? 2026/i);

    expect(paymentCorrespondsTo({
      amount: 70000,
      periodDueOns: ['2026-11-10'],
      imputations: [
        { dueOn: '2026-11-10', capital: 59000, surcharge: 0 },
        { dueOn: '2026-12-10', capital: 11000, surcharge: 0, kind: 'adelanto' },
      ],
    })).toBe('Pago de cuota social Noviembre 2026');

    expect(receiptChargeLines({
      amount: 70000,
      periodDueOns: ['2026-11-10'],
      imputations: [
        { dueOn: '2026-11-10', capital: 59000, surcharge: 0 },
        { dueOn: '2026-12-10', capital: 11000, surcharge: 0, kind: 'adelanto' },
      ],
    })).toEqual([{
      dueOn: '2026-11-10',
      detail: 'Pago de cuota social Noviembre 2026',
      payable: 70000,
    }]);

    const sepOct = {
      amount: 154000,
      periodDueOns: ['2026-09-10', '2026-10-10'],
      imputations: [
        { dueOn: '2026-11-10', capital: 60000, surcharge: 6000 },
        { dueOn: '2026-12-10', capital: 88000, surcharge: 0, kind: 'adelanto' },
      ],
    };
    expect(paymentCorrespondsTo(sepOct)).toMatch(/Septiembre de 2026/);
    expect(paymentCorrespondsTo(sepOct)).toMatch(/Octubre de 2026/);
    expect(paymentCorrespondsTo(sepOct)).not.toMatch(/[Dd]iciembre/);
    expect(receiptChargeLines({
      amount: 154000,
      periodDueOns: ['2026-09-10', '2026-10-10'],
      imputations: [
        { dueOn: '2026-09-10', capital: 70000, surcharge: 7000 },
        { dueOn: '2026-10-10', capital: 70000, surcharge: 7000 },
        { dueOn: '2026-12-10', capital: 1, surcharge: 0, kind: 'adelanto' },
      ],
    }).map((row) => row.dueOn)).toEqual(['2026-09-10', '2026-10-10']);
  });

  it('el recibo de varios meses dice solo capital, intereses y el mes sin intereses', () => {
    const payment = {
      imputations: [
        { dueOn: '1900-01-10', capital: 3600, surcharge: 0 },
        { dueOn: '2026-09-10', capital: 40000, surcharge: 4000 },
        { dueOn: '2026-10-10', capital: 40000, surcharge: 4000 },
        { dueOn: '2026-11-10', capital: 40000, surcharge: 0 },
      ],
    };
    const lines = receiptChargeLines(payment);
    expect(lines.map((row) => row.payable)).toEqual([44000, 44000, 40000]);
    expect(paymentCorrespondsTo(payment)).toMatch(/Septiembre de 2026 · capital .+ · intereses .+/);
    expect(paymentCorrespondsTo(payment)).toMatch(/Octubre de 2026 · capital .+ · intereses .+/);
    expect(paymentCorrespondsTo(payment)).toMatch(/Noviembre de 2026 · sin intereses/);
    expect(paymentCorrespondsTo(payment)).not.toMatch(/agosto|saldo anterior/i);
  });

  it('el descuento va aparte, con el detalle, y no reescribe el mes', () => {
    const payment = {
      imputations: [{ dueOn: '2026-11-10', capital: 36000, surcharge: 3600 }],
      discount: 1000,
      discountDetail: 'Convenio de caja',
    };
    expect(receiptChargeLines(payment)[0].payable).toBe(39600);
    expect(receiptChargeLines(payment)[0].detail).toMatch(/Noviembre de 2026 · capital/);
    expect(receiptChargeLines({
      amount: 38600,
      discount: 1000,
      periodDueOns: ['2026-11-10'],
    })[0].payable).toBe(39600);
    expect(receiptDiscountLine(payment)).toEqual({
      detail: 'Descuento · Convenio de caja',
      amount: 1000,
    });
    expect(paymentCorrespondsTo(payment)).not.toMatch(/descuento/i);
  });

  it('usa el período guardado o los vencimientos imputados', () => {
    expect(paymentPeriodLabel({ period: 'Octubre 2026' })).toBe('Octubre 2026');
    expect(paymentPeriodLabel({ periodDueOns: ['2026-11-10'] })).toMatch(/Noviembre( de)? 2026/i);
  });

  it('pago mixto no se etiqueta como sola transferencia y detalla tramos', () => {
    const payment = {
      method: 'mixto',
      methodLabel: 'Pago mixto (Transferencia Mercado Pago + Pago POS · POSNET EN 3 CUOTAS)',
      amount: 693000,
      quota: 620000,
      surcharge: 62000,
      paymentSplits: [
        {
          method: 'transferencia',
          label: 'Transferencia Mercado Pago',
          amount: 300000,
          bankId: 'mercadopago',
          journalAccount: 'Mercado Pago',
          receiptName: 'plan de pago.jpeg',
        },
        {
          method: 'tarjeta',
          label: 'Tarjeta DATA · 3 cuotas',
          amount: 393000,
          paymentPlanLabel: 'DATA 3 cuotas',
          journalAccount: 'Tarjetas a cobrar',
          voucherAmount: 432383.78,
        },
      ],
    };
    expect(receiptMethodLabel(payment)).toBe('Pago mixto');
    expect(receiptPaymentSplits(payment).map((row) => row.amount)).toEqual([300000, 393000]);
    expect(receiptPaymentSplits(payment)[0].reference).toBe('');
    expect(receiptPaymentSplits(payment)[1].reference).toBe('DATA 3 cuotas');
    expect(receiptPaymentSplits(payment)[1].voucherAmount).toBe(432383.78);
    expect(accountLabel(payment)).toBe('Mercado Pago + Tarjetas a cobrar');
    expect(receiptCreditLeftover(payment)).toBe(11000);
    expect(receiptCreditLeftover({ ...payment, creditLeftover: 0 })).toBe(0);
  });

  it('muestra Transferencia bancaria sin el nombre del banco', () => {
    expect(receiptMethodLabel({
      method: 'transferencia',
      methodLabel: 'Transferencia Banco Macro',
      bankName: 'Banco Macro',
    })).toBe('Transferencia bancaria');
  });

  it('a cuenta figura como medio y nombra el pago a cuenta', () => {
    expect(receiptMethodLabel({ method: 'a_cuenta' })).toBe('A cuenta');
    expect(paymentCorrespondsTo({
      method: 'a_cuenta',
      periodDueOns: ['2026-09-10', '2026-10-10'],
      amount: 50000,
    })).toMatch(/^Pago a cuenta ·/);
  });

  it('no pone Banco Macro como cuenta; usa el alias', () => {
    expect(accountLabel({
      method: 'transferencia',
      bankId: 'macro',
      bankName: 'Banco Macro',
    })).toBe('Alias Jockey.club.sj');
    expect(accountLabel({
      method: 'transferencia',
      bankName: 'Banco Macro',
    })).not.toMatch(/nación/i);
  });

  it('abono tenis no se etiqueta como cuota social', () => {
    const tennis = {
      chargeScope: 'abono_tenis',
      concept: 'Abono tenis · Octubre de 2026',
      period: 'Octubre de 2026',
      periodDueOns: ['2026-10-10'],
      amount: 14000,
      quota: 14000,
    };
    expect(isTennisAbonoPayment(tennis)).toBe(true);
    expect(receiptDuesKindLabel(tennis)).toBe('Abono tenis');
    expect(paymentCorrespondsTo(tennis)).toMatch(/^Pago de abono tenis/);
    expect(paymentCorrespondsTo(tennis)).not.toMatch(/cuota social/i);
    expect(receiptChargeLines(tennis)[0].detail).toMatch(/^Pago de abono tenis/);
  });

  it('un cobro de cuota y tenis nombra las dos cosas y sus importes', () => {
    const payment = {
      concept: 'Cuota social y abono tenis · Diciembre de 2026',
      amount: 52000,
      socialAmount: 40000,
      tennisAmount: 12000,
      periodDueOns: ['2026-12-10'],
      imputations: [{ dueOn: '2026-12-10', capital: 52000, surcharge: 0 }],
    };
    expect(paymentCorrespondsTo(payment)).toBe('Pago de cuota social y abono tenis Diciembre 2026');
    expect(receiptChargeLines(payment)).toEqual([
      { dueOn: '2026-12-10', detail: 'Pago de cuota social Diciembre 2026', payable: 40000 },
      { dueOn: '2026-12-10', detail: 'Pago de abono tenis Diciembre 2026', payable: 12000 },
    ]);
    expect(receiptDuesKindLabel(payment)).toBe('Cuota y tenis');
  });

  it('un socio individual con abono, sin importes guardados, también se parte en cuota y tenis', () => {
    const member = {
      memberId: '200',
      name: 'Otro socio',
      tier: 'socio_individual',
      status: 'active',
      cuotaCategories: ['SOCIO INDIVIDUAL', 'ABONO TENIS'],
    };
    const payment = {
      concept: 'Cuota social · Diciembre de 2026',
      amount: 52000,
      date: '2026-12-03',
      periodDueOns: ['2026-12-10'],
      imputations: [{ dueOn: '2026-12-10', capital: 52000, surcharge: 0 }],
    };
    const parts = socialAndTennisReceiptParts(payment, member);
    expect(parts).toEqual({ social: 40000, tennis: 12000 });
    expect(receiptChargeLines({
      ...payment,
      concept: 'Cuota social y abono tenis · Diciembre de 2026',
      socialAmount: 40000,
      tennisAmount: 12000,
    })).toEqual([
      { dueOn: '2026-12-10', detail: 'Pago de cuota social Diciembre 2026', payable: 40000 },
      { dueOn: '2026-12-10', detail: 'Pago de abono tenis Diciembre 2026', payable: 12000 },
    ]);
  });

  it('el boleto nombra el plan, las cuotas y si es sin interés o con recargo', () => {
    expect(receiptCardPlanRows({
      amount: 90000,
      method: 'tarjeta',
      paymentPlanLabel: 'Macro 6 cuotas sin interés',
      cardFinancing: {
        planLabel: 'Macro 6 cuotas sin interés',
        installments: 6,
        financingAmount: 0,
        interestFree: true,
        paymentPlanSnapshot: { interestFree: true, installments: 6, label: 'Macro 6 cuotas sin interés' },
      },
    }).map((row) => row.join(': '))).toEqual([
      'PLAN: Macro 6 cuotas sin interés',
      'CUOTAS TARJETA: 6',
      'INTERÉS: Sin interés',
    ]);
  });

  it.each([
    [602704.76, /602\.704,76$/, /0,01$/],
    [602704.74, /602\.704,74$/, /-\s*\$\s*0,01$/],
  ])('el recibo conserva el cupón real %s y separa el centavo de financiación', (actual, total, rounding) => {
    const payment = {
      method: 'tarjeta',
      amount: 510000,
      quota: 560000,
      surcharge: 14000,
      discount: 64000,
      discountDetail: 'Convenio autorizado',
      voucherAmount: 602704.75,
      cardFinancing: {
        planLabel: 'Visa 12 cuotas',
        installments: 12,
        mode: 'issuer_keeps',
        baseAmount: 496000,
        surchargeAmount: 14000,
        financingAmount: 92704.75,
        voucherTotal: 602704.75,
        receiptVoucher: actual,
        authReference: '1496319',
      },
    };
    const rows = Object.fromEntries(receiptCardPlanRows(payment));
    expect(rows['TOTAL CUPÓN']).toMatch(total);
    expect(rows['CUPÓN CALCULADO']).toMatch(/602\.704,75$/);
    expect(rows['REDONDEO CUPÓN']).toMatch(rounding);
    expect(rows['FINANCIACIÓN TARJETA']).toMatch(/92\.704,75$/);
    expect(rows['REF. POS']).toBe('1496319');
    expect(rows.MODALIDAD).toBe('B · emisor retiene');
    expect(receiptDiscountLine(payment).amount).toBe(64000);
    expect(payment.amount).toBe(510000);
    expect(payment.cardFinancing.voucherTotal).toBe(602704.75);
    expect(payment.cardFinancing.financingAmount).toBe(92704.75);
  });

  it('un recibo POS sin diferencia conserva el cálculo y no inventa redondeo', () => {
    const rows = Object.fromEntries(receiptCardPlanRows({
      amount: 510000,
      cardFinancing: {
        planLabel: 'Visa 12 cuotas',
        installments: 12,
        baseAmount: 496000,
        surchargeAmount: 14000,
        financingAmount: 92704.75,
        voucherTotal: 602704.75,
      },
    }));
    expect(rows['TOTAL CUPÓN']).toMatch(/602\.704,75$/);
    expect(rows['CUPÓN CALCULADO']).toBeUndefined();
    expect(rows['REDONDEO CUPÓN']).toBeUndefined();
  });

  it('el tramo POS de un recibo mixto conserva cupón real, cálculo e interés por separado', () => {
    const cardFinancing = {
      planLabel: 'Visa 12 cuotas',
      installments: 12,
      mode: 'issuer_keeps',
      baseAmount: 496000,
      surchargeAmount: 14000,
      financingAmount: 92704.75,
      voucherTotal: 602704.75,
      receiptVoucher: 602704.76,
    };
    const splits = receiptPaymentSplits({
      method: 'mixto',
      paymentSplits: [
        { method: 'efectivo', amount: 10000 },
        { method: 'tarjeta', amount: 510000, voucherAmount: 602704.75, cardFinancing },
      ],
    });
    expect(splits[0].voucherAmount).toBe(0);
    expect(splits[0].voucherRoundingAdjustment).toBe(0);
    expect(splits[1]).toMatchObject({
      amount: 510000,
      voucherAmount: 602704.76,
      voucherRoundingAdjustment: 0.01,
      cardFinancing: { voucherTotal: 602704.75, financingAmount: 92704.75 },
    });
  });
});


it('el mismo comprobante desglosa Colonia y cuenta sin cubrir otro mes social con servicios', () => {
  const payment={chargeScope:'cuenta_colonia',socialAmount:77000,amount:146000,tennisAmount:12000,concept:'Colonia de Verano · Cuota social · Abono tenis',
    chargeBreakdown:{items:[{scope:'cuota_social',capital:70000,surcharge:7000,dueOn:'2026-11-10'},
      {scope:'abono_tenis',capital:12000,surcharge:0,dueOn:'2026-12-10'}]},
    coloniaStudent:'Alumno de prueba',coloniaQuote:{items:[{month:'2026-12',concept:'colonia_cuota',capital:50000,interest:7000}]}};
  expect(receiptChargeLines(payment).map(row=>row.payable)).toEqual([70000,7000,12000,50000,7000]);
  expect(receiptChargeLines(payment)[3].detail).toContain('Alumno de prueba');
  expect(paymentAmountTowardDueOn(payment,'2026-11-10')).toBe(70000);
  expect(paymentAmountTowardDueOn(payment,'2026-12-10')).toBe(0);
  expect([...memberCoveredDueOns({paymentHistory:[payment]},{chargeScope:'social'})]).toEqual(['2026-11-10']);
  expect([...memberCoveredDueOns({paymentHistory:[payment]},{chargeScope:'addon'})]).toEqual(['2026-12-10']);
});

it('identifica en el recibo familiar al alumno de cada cargo y de cada interés', () => {
  const payment={chargeScope:'cuenta_colonia',coloniaQuote:{items:[
    {student:'Alumna Uno',month:'2026-12',concept:'colonia_inscripcion',capital:50000,interest:0},
    {student:'Alumno Dos',month:'2026-12',concept:'colonia_cuota',capital:180000,interest:27000},
  ]}};
  expect(receiptChargeLines(payment).map(row=>[row.detail,row.payable])).toEqual([
    ['Colonia · Inscripción · Alumna Uno · 2026-12',50000],
    ['Colonia · Cuota · Alumno Dos · 2026-12',180000],
    ['Interés Colonia · Alumno Dos · 2026-12',27000],
  ]);
});
