import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRuntimeTierCatalog } from './tiers';
import { cobroPeriods, collectionPreview, commitDuesCollection, duesCollectionDate, duesCollectionGate,
  recordDuesCollection, recordTennisAbonoCollection } from './memberPayments';
import { paymentWhenStamp } from './paymentHistory';

const rpc = vi.hoisted(() => ({ registrarCobroPos: vi.fn(), registrarCobro: vi.fn() }));
vi.mock('../../data/repos', async () => ({
  ...await vi.importActual('../../data/repos'),
  ...rpc,
}));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));

const receivedOn = '2026-12-09';
const recordedAt = new Date('2026-12-10T23:30:00-03:00');
const reason = 'Pago recibido el día anterior, registrado por Administración';
const periods = [
  ['2026-03-10', 30000, 0], ['2026-04-10', 30000, 0],
  ['2026-05-10', 36000, 0], ['2026-06-10', 36000, 0],
  ['2026-07-10', 36000, 0], ['2026-08-10', 36000, 0],
  ['2026-10-10', 40000, 40000], ['2026-11-10', 40000, 40000],
  ['2026-12-10', 40000, 40000],
].map(([dueOn, capital, lateBase]) => ({ dueOn, capital, lateBase }));
const member = {
  id: '00000000-0000-4000-8000-000000000001', memberId: 'test-dayana', name: 'Socio de prueba',
  status: 'active', tier: 'socio_individual', outstandingBalance: 389600, unpaidCapital: 324000,
  unpaidSurcharges: 19600, unpaidInterest: 0, creditBalance: 0, unallocatedBalance: 0,
  duesTariffRemainders: [], currentAccountAsOf: '2026-11-05', nextDueDate: null,
  duesOpenPeriods: periods, paymentHistory: [],
  feeLedgerLines: [
    ...periods.map(({ dueOn, capital }, index) => ({
      date: dueOn, type: 'Cuota (SOCIO INDIVIDUAL)', amount: capital, pending: capital, collected: 0,
      source: index < 6 ? `lila-reconciled-test-${dueOn.slice(0, 7)}` : 'liquidation',
    })),
    { date: null, type: 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', amount: 65600,
      pending: 65600, collected: 0, source: 'connect_admin_reconciliation_20261123' },
  ],
};
const plans = [{ id: 'mastercard-6', label: 'Mastercard 6 cuotas', active: true, installments: 6,
  financingMode: 'issuer_keeps', allowOperatorOverride: true }];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(recordedAt);
  vi.clearAllMocks();
  setRuntimeTierCatalog([
    { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true },
    { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, isActive: true },
  ]);
});
afterEach(() => {
  setRuntimeTierCatalog(null);
  vi.useRealTimers();
});

describe('Fecha efectiva hasta la RPC y el asiento', () => {
  it('registra $332.000 parciales a tarifa vigente y conserva $36.000 pendientes de diciembre', async () => {
    const paidDate = duesCollectionDate(receivedOn);
    expect(collectionPreview(member, paidDate, { chargeScope: 'social' }))
      .toMatchObject({ quota: 360000, surcharge: 8000, cash: 368000 });
    const draft = recordDuesCollection(member, {
      method: 'mixto', amount: 332000, paidAt: receivedOn, paidAtReason: reason,
      chargeScope: 'social',
      periodDueOns: periods.map(row => row.dueOn), paymentPlans: plans,
      paymentSplits: [
        { method: 'efectivo', amount: 32000, capitalAmount: 32000, surchargeAmount: 0 },
        { method: 'tarjeta', amount: 300000, capitalAmount: 292000, surchargeAmount: 8000,
          paymentPlanId: 'mastercard-6', financingFixed: 54750,
          receiptParse: { source: 'manual', reference: 'Registro administrativo de prueba', amount: 354750 } },
      ],
    });
    expect(draft.payment).toMatchObject({
      amount: 332000, quota: 324000, surcharge: 8000,
      paidAt: receivedOn, paidAtReason: reason, date: receivedOn, time: '',
      createdAt: recordedAt.toISOString(),
    });
    expect(paymentWhenStamp(draft.payment)).toBe(receivedOn);
    expect(draft.payment.periodDueOns).toContain('2026-12-10');
    expect(draft.payment.imputations.at(-1)).toMatchObject({
      dueOn: '2026-12-10', capital: 4000, surcharge: 0, capitalOpen: 36000,
    });
    expect(draft.payment.balanceRemaining).toBe(36000);
    expect(draft.payment.paymentSplits[1]).toMatchObject({
      amount: 300000, capitalAmount: 292000, surchargeAmount: 8000, voucherAmount: 354750,
      cardFinancing: { financingAmount: 54750, financingBase: 292000, surchargeAmount: 8000 },
    });
    expect(draft.journalEntry.date).toBe(receivedOn);
    expect(cobroPeriods(draft.member, draft.payment)).toMatchObject({
      paidAt: receivedOn, paidAtReason: reason, time: null,
      schedule: periods.map(row => ({ ...row, lateBase: row.dueOn === '2026-12-10' ? 0 : row.lateBase })),
    });
    rpc.registrarCobroPos.mockResolvedValue({
      payment: draft.payment, outstandingBalance: draft.member.outstandingBalance,
      nextDueDate: draft.member.nextDueDate, authorized: true,
    });
    await commitDuesCollection(draft.member, draft.payment, { journalEntry: draft.journalEntry });
    expect(rpc.registrarCobroPos).toHaveBeenCalledOnce();
    expect(rpc.registrarCobroPos.mock.calls[0][0]).toMatchObject({
      amount: 332000,
      periods: { paidAt: receivedOn, paidAtReason: reason, quota: 324000, surcharge: 8000 },
      journal: { date: receivedOn },
    });
    expect(rpc.registrarCobro).not.toHaveBeenCalled();
  });

  it.each([recordTennisAbonoCollection, recordDuesCollection])('conserva fecha y motivo al cobrar tenis', (collect) => {
    const tennisMember = { ...member, outstandingBalance: 12000, feeLedgerLines: [
      { date: '2026-12-10', type: 'Abono tenis', amount: 12000, pending: 12000, collected: 0 },
    ] };
    const draft = collect(tennisMember, {
      chargeScope: 'abono_tenis', monthlyAmount: 12000, amount: 12000,
      periodDueOns: ['2026-12-10'], paidAt: receivedOn, paidAtReason: reason,
    });
    expect(draft.payment).toMatchObject({ paidAt: receivedOn, paidAtReason: reason, date: receivedOn, time: '' });
    expect(draft.journalEntry.date).toBe(receivedOn);
    expect(cobroPeriods(draft.member, draft.payment)).toMatchObject({ paidAt: receivedOn, paidAtReason: reason });
  });

  it('mantiene la mora del día 11 hasta la validación y la RPC con fecha sin hora', async () => {
    vi.setSystemTime(new Date('2026-12-12T13:30:00-03:00'));
    const current = { ...member, outstandingBalance: 40000, unpaidCapital: 40000,
      duesOpenPeriods: [periods[8]], feeLedgerLines: [member.feeLedgerLines[8]] };
    expect(duesCollectionGate(current, { paidOn: '2026-12-11', amount: 44000, cashDesk: true }))
      .toMatchObject({ theoretical: 44000, blocked: false });
    const draft = recordDuesCollection(current, {
      paidAt: '2026-12-11', paidAtReason: reason, amount: 44000, periodDueOns: ['2026-12-10'],
    });
    rpc.registrarCobro.mockResolvedValue({ payment: draft.payment, outstandingBalance: 0 });
    await commitDuesCollection(draft.member, draft.payment, { journalEntry: draft.journalEntry });
    expect(rpc.registrarCobro.mock.calls[0][0].periods)
      .toMatchObject({ paidAt: '2026-12-11', quota: 40000, surcharge: 4000 });
  });

  it.each(['', '2026-02-30', '2026-12-11'])('rechaza una fecha inválida o futura: %s', (date) => {
    expect(() => duesCollectionDate(date, recordedAt)).toThrow(/fecha.*(válida|futura)/i);
  });
});
