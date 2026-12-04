import { describe, expect, it } from 'vitest';
import { buildFeePeriodCharges, promotePendingFeePeriods } from '../accounting/feeBilling';
import {
  advanceSocialPeriodChoices,
  collectionPeriodChoices,
} from './dues';
import { collectionPreview, payMemberDues, recordDuesCollection } from './memberPayments';

const TODAY = new Date('2026-11-27T12:00:00-03:00');

function familiar(extra = {}) {
  return {
    memberId: '10',
    id: '10',
    name: 'Titular',
    status: 'active',
    tier: 'socio_familiar',
    cuotaCategories: ['SOCIO FAMILIAR'],
    outstandingBalance: 0,
    nextDueDate: '2026-12-10',
    lastPaymentDate: '2026-11-05',
    paymentHistory: [{
      id: 'pay-nov',
      status: 'paid',
      date: '2026-11-05',
      amount: 70000,
      chargeScope: 'social',
      periodDueOns: ['2026-11-10'],
    }],
    ...extra,
  };
}

describe('adelanto de cuota social', () => {
  it('el mes en curso, aunque la ficha esté en cero, no es anticipo', () => {
    const member = {
      memberId: '111591',
      name: 'Manuel',
      status: 'active',
      tier: 'socio_individual',
      outstandingBalance: 0,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-11',
      paymentHistory: [],
    };
    const owed = collectionPeriodChoices(member, TODAY);
    expect(owed.map((row) => row.dueOn)).toEqual(['2026-11-10']);
    expect(owed[0].kind).toBe('overdue');
    expect(owed[0].capital).toBe(40000);
    expect(owed[0].surcharge).toBe(4000);
    const paid = payMemberDues(member, {
      method: 'efectivo',
      amount: 44000,
      today: TODAY,
      periodDueOns: ['2026-11-10'],
    });
    expect(paid.payment.concept).toBe('Cuota social · Noviembre de 2026');
    expect(paid.payment.adelanto).toBeUndefined();
    expect(paid.payment.quota).toBe(40000);
    expect(paid.payment.surcharge).toBe(4000);
  });

  it('ofrece los próximos meses y no los trata como deuda', () => {
    const member = familiar();
    const owed = collectionPeriodChoices(member, TODAY, { chargeScope: 'social' });
    const advance = advanceSocialPeriodChoices(member, TODAY);
    expect(owed.map((row) => row.dueOn)).not.toContain('2026-12-10');
    expect(advance.map((row) => row.dueOn)).toEqual([
      '2026-12-10',
      '2027-01-10',
      '2027-02-10',
      '2027-03-10',
      '2027-04-10',
      '2027-05-10',
    ]);
    expect(advance.every((row) => row.kind === 'advance' && row.surcharge === 0 && row.capital === 70000)).toBe(true);
    expect(advanceSocialPeriodChoices({ ...member, tier: 'comision', cuotaCategories: ['COMISION'] }, TODAY)).toEqual([]);
  });

  it('cobra uno o varios meses sin bajar el saldo ni sumar recargo', () => {
    const preview = collectionPreview(familiar(), TODAY, {
      periodDueOns: ['2026-12-10', '2027-01-10'],
      chargeScope: 'social',
    });
    expect(preview.quota).toBe(140000);
    expect(preview.surcharge).toBe(0);
    expect(preview.cash).toBe(140000);

    const paid = payMemberDues(familiar(), {
      method: 'efectivo',
      amount: 140000,
      today: TODAY,
      periodDueOns: ['2026-12-10', '2027-01-10'],
      chargeScope: 'social',
    });
    expect(paid.member.outstandingBalance).toBe(0);
    expect(paid.payment.surcharge).toBe(0);
    expect(paid.payment.periodDueOns).toEqual(['2026-12-10', '2027-01-10']);
    expect(paid.payment.concept).toMatch(/diciembre de 2026/i);
    expect(paid.payment.concept).toMatch(/enero de 2027/i);
    expect(paid.member.nextDueDate).toBe('2027-02-10');
    expect(paid.member.meta.prepaidSocialDueOns).toEqual(['2026-12-10', '2027-01-10']);
  });

  it('suma el adelanto arriba de la deuda vencida y el 10 % queda solo en el mes vencido', () => {
    const member = familiar({
      outstandingBalance: 70000,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-05',
      paymentHistory: [{
        id: 'pay-oct',
        status: 'paid',
        date: '2026-10-05',
        amount: 70000,
        chargeScope: 'social',
        periodDueOns: ['2026-10-10'],
      }],
    });
    const paid = payMemberDues(member, {
      method: 'efectivo',
      amount: 147000,
      today: TODAY,
      periodDueOns: ['2026-11-10', '2026-12-10'],
      chargeScope: 'social',
    });
    expect(paid.payment.surcharge).toBe(7000);
    expect(paid.payment.quota).toBe(140000);
    expect(paid.member.outstandingBalance).toBe(0);
    expect(paid.payment.periodDueOns).toEqual(['2026-11-10', '2026-12-10']);
    expect(paid.member.nextDueDate).toBe('2027-01-10');
  });

  it('la liquidación del mes adelantado lo muestra pago y no genera deuda', () => {
    const paid = payMemberDues(familiar(), {
      method: 'efectivo',
      amount: 70000,
      today: TODAY,
      periodDueOns: ['2026-12-10'],
      chargeScope: 'social',
    });
    const december = buildFeePeriodCharges(
      [paid.member, familiar({ memberId: '11', tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL'], paymentHistory: [] })],
      { year: 2026, month: 12 },
      new Date('2026-12-01T12:00:00-03:00'),
    );
    const prepaid = december.find((row) => row.memberId === '10');
    const open = december.find((row) => row.memberId === '11');
    expect(prepaid).toMatchObject({ addAmount: 0, prepaid: true, billedAmount: 70000, dueOn: '2026-12-10' });
    expect(open.addAmount).toBe(40000);
    expect(open.prepaid).toBeUndefined();

    const promoted = promotePendingFeePeriods([{
      id: 'fp-2026-12',
      status: 'pending',
      availableAt: '2026-12-01',
      pack: { charges: december },
    }], new Date('2026-12-02T12:00:00-03:00'));
    expect(promoted.memberUpdates.map((row) => row.memberId)).toEqual(['11']);
  });

  it('no deja adelantar un mes salteando el anterior', () => {
    const member = familiar();
    expect(() => collectionPreview(member, TODAY, {
      periodDueOns: ['2027-01-10'],
      chargeScope: 'social',
    })).toThrow(/orden|saltear/i);
    expect(() => collectionPreview(member, TODAY, {
      periodDueOns: ['2026-12-10', '2027-02-10'],
      chargeScope: 'social',
    })).toThrow(/orden|saltear/i);
    const preview = collectionPreview(member, TODAY, {
      periodDueOns: ['2026-12-10', '2027-01-10', '2027-02-10'],
      chargeScope: 'social',
    });
    expect(preview.cash).toBe(210000);
  });

  it('diciembre liquidado o ya pago no figura como adelanto', () => {
    const open = familiar({
      outstandingBalance: 70000,
      duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 70000, capitalOpen: 70000, lateBase: 70000 }],
    });
    expect(advanceSocialPeriodChoices(open, TODAY).map((row) => row.dueOn)).not.toContain('2026-12-10');
    expect(collectionPeriodChoices(open, TODAY, { chargeScope: 'social' }).map((row) => row.dueOn)).toContain('2026-12-10');

    const paid = familiar({
      settledSocialDueOns: ['2026-12-10'],
      duesCoveredThrough: '2026-12',
    });
    const advance = advanceSocialPeriodChoices(paid, TODAY).map((row) => row.dueOn);
    expect(advance).not.toContain('2026-12-10');
    expect(advance[0]).toBe('2027-01-10');
  });

  it('no vuelve a cobrar un mes ya adelantado', () => {
    const paid = payMemberDues(familiar(), {
      method: 'efectivo',
      amount: 70000,
      today: TODAY,
      periodDueOns: ['2026-12-10'],
      chargeScope: 'social',
    });
    expect(advanceSocialPeriodChoices(paid.member, TODAY).map((row) => row.dueOn)).not.toContain('2026-12-10');
    expect(() => payMemberDues(paid.member, {
      method: 'efectivo',
      amount: 70000,
      today: TODAY,
      periodDueOns: ['2026-12-10'],
      chargeScope: 'social',
    })).toThrow(/no se puede cobrar|ya está pago|no está entre los meses/i);
  });

  it('el cobro de caja adelanta diciembre y enero y la liquidación no los vuelve a generar', () => {
    const result = recordDuesCollection(familiar(), {
      method: 'efectivo',
      amount: 140000,
      today: TODAY,
      periodDueOns: ['2026-12-10', '2027-01-10'],
      chargeScope: 'social',
    });
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.payment.adelanto).toBe(true);
    expect(result.payment.surcharge).toBe(0);
    expect(result.payment.periodDueOns).toEqual(['2026-12-10', '2027-01-10']);
    expect(result.member.meta.prepaidSocialDueOns).toEqual(['2026-12-10', '2027-01-10']);
    expect(result.member.nextDueDate).toBe('2027-02-10');
    expect(advanceSocialPeriodChoices(result.member, TODAY).map((row) => row.dueOn)[0]).toBe('2027-02-10');

    const december = buildFeePeriodCharges([result.member], { year: 2026, month: 12 }, new Date('2026-12-01T12:00:00-03:00'));
    const january = buildFeePeriodCharges([result.member], { year: 2027, month: 1 }, new Date('2027-01-01T12:00:00-03:00'));
    expect(december.find((row) => row.memberId === '10')).toMatchObject({ addAmount: 0, prepaid: true });
    expect(january.find((row) => row.memberId === '10')).toMatchObject({ addAmount: 0, prepaid: true });
    const promoted = promotePendingFeePeriods([{
      id: 'fp-2026-12',
      status: 'pending',
      availableAt: '2026-12-01',
      pack: { charges: december },
    }], new Date('2026-12-02T12:00:00-03:00'));
    expect(promoted.memberUpdates.map((row) => row.memberId)).not.toContain('10');
  });

  it('un descuento de 45.000 sobre dos meses adelantados igual los da por pagos', () => {
    const result = recordDuesCollection(familiar(), {
      method: 'efectivo',
      amount: 95000,
      discount: 45000,
      discountDetail: 'Convenio de caja',
      today: TODAY,
      periodDueOns: ['2026-12-10', '2027-01-10'],
      chargeScope: 'social',
    });
    expect(result.payment.amount).toBe(95000);
    expect(result.payment.discount).toBe(45000);
    expect(result.payment.quota).toBe(140000);
    expect(result.payment.surcharge).toBe(0);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.member.meta.prepaidSocialDueOns).toEqual(['2026-12-10', '2027-01-10']);
    expect(result.journalEntry.lines).toEqual([
      { account: 'Caja General', type: 'debit', amount: 95000 },
      { account: 'Descuentos sobre cuotas', type: 'debit', amount: 45000 },
      { account: 'Cuotas Sociales', type: 'credit', amount: 140000 },
    ]);
    const december = buildFeePeriodCharges(
      [result.member],
      { year: 2026, month: 12 },
      new Date('2026-12-01T12:00:00-03:00'),
    );
    expect(december.find((row) => row.memberId === '10').addAmount).toBe(0);
  });

  it('la deuda de noviembre más el adelanto de diciembre se cierran juntos, y el 10 % queda solo en noviembre', () => {
    const member = familiar({
      outstandingBalance: 70000,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-05',
      paymentHistory: [{
        id: 'pay-oct',
        status: 'paid',
        date: '2026-10-05',
        amount: 70000,
        chargeScope: 'social',
        periodDueOns: ['2026-10-10'],
      }],
    });
    const result = recordDuesCollection(member, {
      method: 'efectivo',
      amount: 102000,
      discount: 45000,
      discountDetail: 'Convenio de caja',
      today: TODAY,
      periodDueOns: ['2026-11-10', '2026-12-10'],
      chargeScope: 'social',
    });
    expect(result.payment.surcharge).toBe(7000);
    expect(result.payment.quota).toBe(140000);
    expect(result.payment.amount).toBe(102000);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.member.meta.prepaidSocialDueOns).toEqual(['2026-12-10']);
    expect(result.member.nextDueDate).toBe('2027-01-10');
    const december = buildFeePeriodCharges(
      [result.member],
      { year: 2026, month: 12 },
      new Date('2026-12-01T12:00:00-03:00'),
    );
    expect(december.find((row) => row.memberId === '10').addAmount).toBe(0);
    expect(collectionPeriodChoices(result.member, new Date('2026-12-05T12:00:00-03:00'), { chargeScope: 'social' })
      .map((row) => row.dueOn)).not.toContain('2026-12-10');
  });

  it.each([
    ['efectivo', {}],
    ['a_cuenta', {}],
    ['mercadopago', {}],
    ['transferencia', { bankId: 'macro', bankName: 'Banco Macro', treasuryMatch: true, receiptName: 'tr.pdf' }],
    ['debito', {
      bankId: 'macro',
      bankName: 'Banco Macro',
      receiptParse: { source: 'manual', reference: 'DEB-10', amount: 65000, date: '2026-11-27' },
    }],
    ['mixto', {
      paymentSplits: [
        { method: 'efectivo', amount: 30000 },
        {
          method: 'transferencia',
          amount: 35000,
          bankId: 'macro',
          bankName: 'Banco Macro',
          receiptName: 'tr.pdf',
          receiptAttachment: {
            path: '10/tr.pdf',
            bucket: 'dues-receipts',
            name: 'tr.pdf',
            mimeType: 'application/pdf',
            size: 400,
          },
        },
      ],
    }],
  ])('%s adelanta diciembre con 5.000 de descuento y lo deja pago', (method, extra) => {
    const result = recordDuesCollection(familiar({ memberId: `adv-${method}` }), {
      method,
      amount: 65000,
      discount: 5000,
      discountDetail: 'Convenio de caja',
      today: TODAY,
      periodDueOns: ['2026-12-10'],
      chargeScope: 'social',
      ...extra,
    });
    expect(result.payment.method).toBe(method);
    expect(result.payment.amount).toBe(65000);
    expect(result.payment.discount).toBe(5000);
    expect(result.payment.surcharge).toBe(0);
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.member.meta.prepaidSocialDueOns).toEqual(['2026-12-10']);
    const december = buildFeePeriodCharges(
      [result.member],
      { year: 2026, month: 12 },
      new Date('2026-12-01T12:00:00-03:00'),
    );
    expect(december.find((row) => row.memberId === `adv-${method}`).addAmount).toBe(0);
  });

  it('en diciembre el mes en curso no se adelanta: se cobra y el primer anticipo es enero', () => {
    const today = new Date('2026-12-04T09:00:00-03:00');
    const member = familiar({
      outstandingBalance: 0,
      nextDueDate: '2026-12-10',
      lastPaymentDate: '2026-11-05',
    });
    const advance = advanceSocialPeriodChoices(member, today).map((row) => row.dueOn);
    expect(advance).not.toContain('2026-12-10');
    expect(advance[0]).toBe('2027-01-10');
    const owed = collectionPeriodChoices(member, today, { chargeScope: 'social' });
    expect(owed.map((row) => row.dueOn)).toEqual(['2026-12-10']);
    expect(owed[0].kind).not.toBe('advance');
    expect(owed[0].surcharge).toBe(0);
    const paid = recordDuesCollection(member, {
      method: 'efectivo',
      amount: 70000,
      today,
      periodDueOns: ['2026-12-10'],
      chargeScope: 'social',
    });
    expect(paid.payment.adelanto).toBeUndefined();
    expect(paid.payment.surcharge).toBe(0);
    expect(paid.payment.quota).toBe(70000);
    expect(paid.member.outstandingBalance).toBe(0);
    expect(paid.member.meta?.prepaidSocialDueOns || []).not.toContain('2026-12-10');
  });
});
