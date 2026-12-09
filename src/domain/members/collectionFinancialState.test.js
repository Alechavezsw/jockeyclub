import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memberFromRow, memberToRow, paymentFromRow } from '../../data/mappers';
import { collectionPreview, persistDuesCollection, recordDuesCollection, voidMemberDuesPayment } from './memberPayments';
import { collectionPeriodChoices } from './dues';
import { verifiedDuesTariffRemainders } from './duesCollectObligations';
import { setRuntimeTierCatalog } from './tiers';

const mocks = vi.hoisted(() => ({ registrarCobro: vi.fn(), registrarCobroPos: vi.fn(), revertDuesPayment: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true }));
vi.mock('../../data/repos', async () => ({
  ...await vi.importActual('../../data/repos'),
  registrarCobro: mocks.registrarCobro,
  registrarCobroPos: mocks.registrarCobroPos,
  revertDuesPayment: mocks.revertDuesPayment,
}));

const today = new Date('2026-12-09T12:00:00-03:00');
const memberId = '11111111-1111-4111-8111-111111111111';
const paymentId = '22222222-2222-4222-8222-222222222222';
const journalId = '33333333-3333-4333-8333-333333333333';
const dueOn = '2026-11-10';
const plan = { id: 'pos-sin-financiacion', label: 'POS un pago', active: true,
  cardBrand: 'Visa', installments: 1, financingMode: 'issuer_keeps',
  financingPercent: 0, financingFixed: 0, allowOperatorOverride: false };

function creditMember() {
  return memberFromRow({ id: memberId, member_number: 'TEST-CREDITO', full_name: 'Crédito documentado',
    tier: 'socio_familiar', status: 'active', outstanding_balance: 70000, next_due_date: dueOn,
    meta: { creditBalance: 10000, unpaidCapital: 70000,
      duesOpenPeriods: [{ dueOn, capital: 70000, capitalOpen: 70000, lateBase: 70000 }],
      feeLedgerLines: [{ line_date: '2026-11-01', type_label: 'Cuota SOCIO FAMILIAR',
        amount: 70000, collected: 0, pending: 70000 }] },
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(today);
  vi.resetAllMocks();
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000 }]);
});
afterEach(() => { setRuntimeTierCatalog(null); vi.useRealTimers(); });

describe('persistencia del estado financiero autorizado por Caja', () => {
  it.each(['efectivo', 'tarjeta'])('%s conserva el crédito canónico tras guardar y recargar, con un solo asiento', async (method) => {
    const draft = recordDuesCollection(creditMember(), { method, amount: 62000, today,
      chargeScope: 'social', periodDueOns: [dueOn], discount: 5000, discountDetail: 'Autorizado',
      ...(method === 'tarjeta' ? { paymentPlanId: plan.id, paymentPlans: [plan],
        receiptParse: { source: 'manual', reference: 'TEST-CREDITO-CUPON', amount: 62000 } } : {}),
    });
    expect(draft.payment).toMatchObject({ quota: 70000, surcharge: 7000,
      creditApplied: 10000, discount: 5000, amount: 62000 });
    const canonicalRow = { id: paymentId, member_id: memberId, amount: 62000,
      method, paid_at: '2026-12-09', journal_entry_id: journalId,
      meta: { quota: 70000, surcharge: 7000, discount: 5000, creditApplied: 10000,
        creditLeftover: 0, balanceRemaining: 0, periodDueOns: [dueOn], chargeScope: 'social' } };
    const financialState = { creditBalance: 0, duesOpenPeriods: [],
      duesTariffRemainders: [], unpaidCapital: 0 };
    const response = { payment: { ...paymentFromRow(canonicalRow),
      imputations: [{ dueOn, capital: 70000, surcharge: 7000, capitalOpen: 0, surchargeOpen: 0 }] },
    outstandingBalance: 0, nextDueDate: '2026-12-10', financialState,
    journal: { entry: { id: journalId, status: 'posted' }, lines: [] }, authorized: true };
    const rpc = method === 'tarjeta' ? mocks.registrarCobroPos : mocks.registrarCobro;
    rpc.mockResolvedValue(response);
    const updateMember = vi.fn();
    const addJournalEntry = vi.fn();
    const saved = await persistDuesCollection(draft, { updateMember, addJournalEntry });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(saved.payment).toMatchObject({ id: paymentId, quota: 70000,
      creditApplied: 10000, creditLeftover: 0, amount: 62000 });
    expect(saved.member).toMatchObject(financialState);
    expect(saved.member.meta).toMatchObject(financialState);
    expect(updateMember).toHaveBeenCalledOnce();
    expect(updateMember.mock.calls[0][0].meta.creditBalance).toBe(0);
    expect(saved.journalAtomic).toBe(true);
    expect(saved.journalEntry).toMatchObject({ id: journalId, sourceId: paymentId, status: 'posted' });
    expect(addJournalEntry).not.toHaveBeenCalled();

    const persistedRow = { ...memberToRow(saved.member), id: memberId, outstanding_balance: 0 };
    const reloaded = memberFromRow(persistedRow, [paymentFromRow(canonicalRow)]);
    expect(reloaded.creditBalance).toBe(0);
    expect(reloaded.meta.creditBalance).toBe(0);
    expect(reloaded.paymentHistory[0]).toMatchObject({ quota: 70000, creditApplied: 10000 });
    expect(collectionPreview(reloaded, today).creditApplied).toBe(0);
  });

  it.each([50000, 60000])('tras pagar %i de una cuota histórica conserva el resto exigible y el libro canónicos hasta cerrar', async (firstAmount) => {
    const due = '2026-12-10';
    const remaining = 70000 - firstAmount;
    const historicalRemaining = 60000 - firstAmount;
    const member = memberFromRow({ id: memberId, member_number: 'TEST-TARIFA', full_name: 'Tarifa y libro',
      tier: 'socio_familiar', status: 'active', outstanding_balance: 60000, next_due_date: due,
      meta: { creditBalance: 0, unpaidCapital: 60000,
        duesOpenPeriods: [{ dueOn: due, capital: 60000, capitalOpen: 60000, lateBase: 60000 }],
        feeLedgerLines: [{ line_date: '2026-12-01', type_label: 'Cuota SOCIO FAMILIAR',
          amount: 60000, collected: 0, pending: 60000 }] } });
    const draft = recordDuesCollection(member, { method: 'a_cuenta', amount: firstAmount,
      today, chargeScope: 'social', periodDueOns: [due] });
    const financialState = { creditBalance: 0, unpaidCapital: remaining,
      duesOpenPeriods: [{ dueOn: due, capital: 70000, capitalOpen: remaining, lateBase: remaining }],
      duesTariffRemainders: [{ dueOn: due, capitalOpen: remaining,
        historicalCapitalOpen: historicalRemaining, lateBase: remaining,
        sourcePaymentId: paymentId, source: 'caja_tarifa_vigente_v1' }],
      feeLedgerLines: [{ ...member.feeLedgerLines[0], collected: firstAmount, pending: historicalRemaining }] };
    const canonicalPayment = { id: paymentId, memberDbId: memberId, amount: firstAmount,
      quota: firstAmount, creditApplied: 0, method: 'a_cuenta', status: 'paid', date: '2026-12-09',
      periodDueOns: [due], imputations: [{ dueOn: due, capital: firstAmount, surcharge: 0,
        capitalOpen: remaining, surchargeOpen: 0 }] };
    mocks.registrarCobro.mockResolvedValueOnce({ payment: canonicalPayment,
      financialState, outstandingBalance: historicalRemaining, nextDueDate: due,
      journal: { entry: { id: journalId, status: 'posted' }, lines: [] } });
    const addJournalEntry = vi.fn();
    const saved = await persistDuesCollection(draft, { setMembers: vi.fn(), addJournalEntry });
    expect(saved.member).toMatchObject({ ...financialState, outstandingBalance: historicalRemaining });
    expect(saved.member.meta).toMatchObject(financialState);
    expect(verifiedDuesTariffRemainders(saved.member)).toHaveLength(1);
    expect(collectionPeriodChoices(saved.member, today, { chargeScope: 'social' }))
      .toMatchObject([{ dueOn: due, capital: remaining, partial: true }]);
    expect(collectionPreview(saved.member, today, { chargeScope: 'social', periodDueOns: [due] }).cash).toBe(remaining);

    const reloaded = memberFromRow({ ...memberToRow(saved.member), id: memberId,
      outstanding_balance: historicalRemaining }, saved.member.paymentHistory);
    expect(collectionPreview(reloaded, today, { chargeScope: 'social', periodDueOns: [due] }).cash).toBe(remaining);
    const finalDraft = recordDuesCollection(reloaded, { method: 'efectivo', amount: remaining,
      today, chargeScope: 'social', periodDueOns: [due] });
    const finalState = { creditBalance: 0, unpaidCapital: 0, duesOpenPeriods: [], duesTariffRemainders: [],
      feeLedgerLines: [{ ...member.feeLedgerLines[0], collected: 60000, pending: 0 }] };
    mocks.registrarCobro.mockResolvedValueOnce({ payment: { ...canonicalPayment,
      id: '44444444-4444-4444-8444-444444444444', amount: remaining, quota: remaining,
      method: 'efectivo', imputations: [{ dueOn: due, capital: remaining, surcharge: 0,
        capitalOpen: 0, surchargeOpen: 0 }] }, financialState: finalState,
    outstandingBalance: 0, nextDueDate: '2027-01-10',
    journal: { entry: { id: '55555555-5555-4555-8555-555555555555', status: 'posted' }, lines: [] } });
    const closed = await persistDuesCollection(finalDraft, { setMembers: vi.fn(), addJournalEntry });
    expect(closed.member).toMatchObject({ ...finalState, outstandingBalance: 0 });
    expect(collectionPeriodChoices(closed.member, today, { chargeScope: 'social' })).toEqual([]);
    expect(addJournalEntry).not.toHaveBeenCalled();
    expect(member.outstandingBalance).toBe(60000);
    expect(member.feeLedgerLines[0].pending).toBe(60000);
  });

  it('anular restaura el crédito, obligaciones y fechas de la base sin duplicar el reverso', async () => {
    const before = creditMember();
    const paid = paymentFromRow({ id: paymentId, member_id: memberId, amount: 62000,
      method: 'efectivo', paid_at: '2026-12-09', meta: { quota: 70000, surcharge: 7000,
        creditApplied: 10000, discount: 5000, balanceBefore: 70000, periodDueOns: [dueOn] } });
    const after = { ...before, outstandingBalance: 0, creditBalance: 0,
      duesOpenPeriods: [], unpaidCapital: 0, lastPaymentDate: '2026-12-09',
      nextDueDate: '2026-12-10', paymentHistory: [paid],
      meta: { ...before.meta, creditBalance: 0, lastPaymentDate: '2026-12-09' } };
    const draft = voidMemberDuesPayment(after, paymentId, { reason: 'Cobro duplicado informado', today });
    expect(draft.journalEntry.lines).toContainEqual({ account: 'Cuotas Sociales Cobradas por Adelantado',
      type: 'credit', amount: 10000 });
    expect(draft.journalEntry.lines.filter((line) => line.type === 'debit')
      .reduce((sum, line) => sum + line.amount, 0)).toBe(77000);
    expect(draft.journalEntry.lines.filter((line) => line.type === 'credit')
      .reduce((sum, line) => sum + line.amount, 0)).toBe(77000);
    const financialState = { creditBalance: 10000, duesTariffRemainders: [],
      duesOpenPeriods: before.duesOpenPeriods, unpaidCapital: 70000, feeLedgerLines: before.feeLedgerLines };
    const reverseId = '66666666-6666-4666-8666-666666666666';
    const reverseLines = [
      { id: 'line-1', account_id: 'cuotas', debit: '77000', credit: 0, line_order: 1 },
      { id: 'line-2', account_id: 'caja', debit: 0, credit: '62000', line_order: 2 },
      { id: 'line-3', account_id: 'descuentos', debit: 0, credit: '5000', line_order: 3 },
      { id: 'line-4', account_id: 'anticipos', debit: 0, credit: '10000', line_order: 4 },
    ];
    mocks.revertDuesPayment.mockResolvedValue({ outstandingBalance: 70000, financialState,
      nextDueDate: dueOn, lastPaymentDate: null,
      journal: { entry: { id: reverseId, source_module: 'anulacion_cuotas', status: 'posted',
        entry_date: '2026-12-09', concept: 'Anulación documentada por Caja' }, lines: reverseLines } });
    const updateMember = vi.fn();
    const addJournalEntry = vi.fn();
    const saved = await persistDuesCollection(draft, { updateMember, addJournalEntry });
    expect(mocks.revertDuesPayment).toHaveBeenCalledWith(paymentId, 'Cobro duplicado informado',
      { voidedByName: 'Administración', withFinancialState: true });
    expect(saved.member).toMatchObject({ ...financialState, outstandingBalance: 70000,
      nextDueDate: dueOn, lastPaymentDate: null });
    expect(saved.member.meta).toMatchObject({ ...financialState, lastPaymentDate: null });
    expect(updateMember.mock.calls[0][0].meta.creditBalance).toBe(10000);
    expect(saved.member.paymentHistory[0].status).toBe('void');
    expect(saved.journalEntry).toMatchObject({ id: reverseId, sourceModule: 'anulacion_cuotas',
      concept: 'Anulación documentada por Caja', date: '2026-12-09' });
    expect(saved.journalEntry.lines).toEqual(reverseLines.map((line) => ({ id: line.id,
      accountId: line.account_id, debit: Number(line.debit), credit: Number(line.credit),
      lineOrder: line.line_order, memo: '' })));
    expect(saved.journalAtomic).toBe(true);
    expect(addJournalEntry).not.toHaveBeenCalled();
    const reloaded = memberFromRow({ ...memberToRow(saved.member), id: memberId,
      outstanding_balance: 70000 }, saved.member.paymentHistory);
    expect(collectionPreview(reloaded, today).creditApplied).toBe(10000);
    expect(reloaded.lastPaymentDate).toBeNull();
  });
});
