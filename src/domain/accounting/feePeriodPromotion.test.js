import { describe, expect, it } from 'vitest';
import { applyFeePromotionBalances } from './feePeriodPromotion.js';
import { resolveFeePeriods } from './feeBilling.js';
import { feePackForPeriod } from './feePackConcepts.js';
import { periodDisplayTotal } from './feePeriodLiquidation.js';
import { periodLedgerLines, withProcessedPeriodLines } from './feeChartAccounts.js';

describe('estado confirmado de una liquidación', () => {
  it('una respuesta tardía no reabre la deuda que un cobro más reciente ya dejó en cero', () => {
    const member = { id: 'uuid', memberId: '99101', outstandingBalance: 0, unpaidCapital: 0,
      updatedAt: '2026-12-11T16:10:00Z', duesOpenPeriods: [], paymentHistory: [{ id: 'later-payment', amount: 70000 }] };
    const balances = [{ memberDbId: member.id, memberId: member.memberId, outstandingBalance: 70000,
      updatedAt: '2026-12-11T16:00:00Z', meta: { unpaidCapital: 70000, duesOpenPeriods: [{ dueOn: '2026-12-10', capitalOpen: 70000 }] } }];
    expect(applyFeePromotionBalances([member], balances)[0]).toBe(member);
  });

  it('usa los saldos devueltos incluso cero y conserva pagos y familia ya cargados', () => {
    const member = { id: 'uuid', memberId: '99101', name: 'Prueba', outstandingBalance: 120000,
      unpaidCapital: 120000, paymentHistory: [{ id: 'receipt' }], adherents: [{ id: 'relative' }],
      duesOpenPeriods: [{ capital: 120000 }], frozenDuesAgreement: { remainingAmount: 120000 } };
    const other = { id: 'other', memberId: '99102', outstandingBalance: 70000 };
    const balances = [{ memberDbId: member.id, memberId: member.memberId, outstandingBalance: 0,
      nextDueDate: '2027-01-10', updatedAt: '2026-12-11T16:00:00Z',
      meta: { unpaidCapital: 0, duesOpenPeriods: [], frozenDuesAgreement: null, creditBalance: 0 } }];
    const next = applyFeePromotionBalances([member, other], balances);
    expect(next[0]).toMatchObject({ outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [], frozenDuesAgreement: null,
      paymentHistory: member.paymentHistory, adherents: member.adherents });
    expect(next[1]).toBe(other);
    expect(applyFeePromotionBalances(next, balances)).toEqual(next);
  });

  it('un cierre confirmado sin cargos conserva el cero y no inventa auxiliares del padrón', () => {
    const period = { id: 'fp-2026-11', accessinId: 1461, year: 2026, month: 11, status: 'processed', amount: 0,
      lines: [], pack: { promotionId: 'confirmation', charges: [], concepts: [], total: 0,
        promotionSkipped: [{ memberNumber: '99101', reason: 'covered' }] } };
    const resolved = resolveFeePeriods([period]).find(p => p.id === period.id);
    expect(resolved).toMatchObject({ status: 'processed', amount: 0, lines: [], pack: period.pack });
    expect(feePackForPeriod(resolved)).toEqual(period.pack);
    expect(periodDisplayTotal(resolved)).toBe(0);
    const account = { id: 'social', isActive: true, feeCategories: ['SOCIO FAMILIAR'] };
    const members = [{ memberId: '99101', status: 'active', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'] }];
    expect(periodLedgerLines(account, members, resolved)).toEqual([]);
    expect(withProcessedPeriodLines(account, [], members, [resolved])).toEqual([]);
  });

  it('muestra el total autoritativo de los cargos variables de un mismo concepto', () => {
    const period = { status: 'processed', amount: 110000, pack: { promotionId: 'confirmation',
      concepts: [{ holders: 1, amount: 70000 }, { holders: 1, amount: 40000 }] } };
    expect(periodDisplayTotal(period)).toBe(110000);
  });
});
