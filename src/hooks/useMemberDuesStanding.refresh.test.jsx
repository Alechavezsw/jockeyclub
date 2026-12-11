// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useMemberDuesStanding } from './useMemberDuesStanding';
import { repos } from '../data/bootstrap';
import { setRuntimeTierCatalog } from '../domain/members/tiers';
import { activeFrozenAgreement } from '../domain/members/frozenDuesAgreement';

const changes = vi.hoisted(() => ({ revision: 0 }));
vi.mock('./useMemberDataRevision', () => ({ useMemberDataRevision: () => changes.revision }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../data/bootstrap', () => ({ repos: {
  getMember: vi.fn(),
  listMemberPayments: vi.fn(),
  listFeeLedgerLinesByMemberNumber: vi.fn(),
  listFrozenDuesAgreement: vi.fn(),
  listDuesPeriodAdjustments: vi.fn(),
  listSettledSocialDueOns: vi.fn(),
  listMemberPaymentPlan: vi.fn(),
  getFamilyReinstatementPlan: vi.fn(),
  syncOwnDuesStanding: vi.fn(),
} }));

const periods = ['2026-07-10', '2026-08-10', '2026-09-10'];
const member = {
  id: '60000000-0000-4000-8000-000000000001',
  memberId: '99900217', name: 'Socia de prueba', status: 'active', tier: 'socio_individual',
  cuotaCategories: ['SOCIO INDIVIDUAL'], outstandingBalance: 120000, unpaidCapital: 120000,
  updatedAt: '2026-12-11T12:00:00Z', nextDueDate: '2026-07-10', paymentHistory: [],
  duesOpenPeriods: periods.map(dueOn => ({ dueOn, capital: 40000, lateBase: 40000 })),
};
const ledger = periods.map((dueOn, index) => ({
  id: `fixture-ledger-${index}`, memberNumber: member.memberId, date: dueOn,
  type: 'Cuota (SOCIO INDIVIDUAL)', amount: 40000, collected: 0, pending: 40000,
}));
const plan = {
  memberId: member.id, status: 'active', origin: 'previo',
  installments: periods.map(dueOn => ({
    dueOn, label: dueOn, capital: 40000, surcharge: 0, payable: 40000, paid: 0, linkedToDues: true,
  })),
};
const agreement = {
  id: '60000000-0000-4000-8000-000000000002', memberId: member.id, status: 'active',
  originalAmount: 120000, remainingAmount: 120000, noRepricing: true, noSurcharge: true,
  periods: periods.map(dueOn => ({ dueOn, capitalAuthorized: 40000, capitalOpen: 40000 })),
};

beforeEach(() => {
  changes.revision = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
  repos.getMember.mockResolvedValue(member);
  repos.listMemberPayments.mockResolvedValue([]);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(ledger);
  repos.listFrozenDuesAgreement.mockResolvedValue(null);
  repos.listDuesPeriodAdjustments.mockResolvedValue([]);
  repos.listSettledSocialDueOns.mockResolvedValue(['2026-10-10', '2026-11-10', '2026-12-10']);
  repos.listMemberPaymentPlan.mockResolvedValue(plan);
  repos.getFamilyReinstatementPlan.mockResolvedValue(null);
  repos.syncOwnDuesStanding.mockResolvedValue({ outstanding: 120000, monthsBehind: 3, nextDue: '2026-07-10' });
  setRuntimeTierCatalog([{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true }]);
});
afterEach(() => { cleanup(); delete repos.getMemberFinancialSnapshot; vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

describe('refresco de cuenta en el portal', () => {
  it('usa la instantánea financiera completa y no mezcla consultas separadas', async () => {
    repos.getMemberFinancialSnapshot = vi.fn().mockResolvedValue({
      ...member, outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [],
      paymentHistory: [], feeLedgerLines: [], duesPeriodAdjustments: [],
      frozenDuesAgreement: null, duesPaymentPlan: null, settledSocialDueOns: periods,
      financialRevision: 'after-payment',
    });
    const { result } = renderHook(() => useMemberDuesStanding(member, { syncStanding: false }));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member).toMatchObject({ outstandingBalance: 0, duesOpenPeriods: [],
      financialRevision: 'after-payment', duesPaymentPlan: null, frozenDuesAgreement: null });
    expect(result.current.summary.outstanding).toBe(0);
    expect(repos.getMemberFinancialSnapshot).toHaveBeenCalledExactlyOnceWith(member.id);
    expect(repos.getMember).not.toHaveBeenCalled();
    expect(repos.listMemberPayments).not.toHaveBeenCalled();
    expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
  });

  it('si falla la instantánea no cae en datos parciales que aparenten una cuenta saldada', async () => {
    repos.getMemberFinancialSnapshot = vi.fn().mockRejectedValue(new Error('No se pudo leer la cuenta completa'));
    const { result } = renderHook(() => useMemberDuesStanding(member, { syncStanding: false }));
    await waitFor(() => expect(result.current.error).toBe('No se pudo leer la cuenta completa'));
    expect(result.current.pending).toBe(true);
    expect(repos.getMember).not.toHaveBeenCalled();
    expect(repos.listMemberPayments).not.toHaveBeenCalled();
  });

  it('no pisa la ficha actual con el saldo de una RPC anterior ni reabre meses después del convenio', async () => {
    const oldMember = { ...member, outstandingBalance: 307640 };
    repos.syncOwnDuesStanding.mockResolvedValue({ outstanding: 307640, monthsBehind: 4, nextDue: '2026-06-10' });
    repos.listFrozenDuesAgreement.mockResolvedValue(agreement);
    const { result } = renderHook(() => useMemberDuesStanding(oldMember));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.outstandingBalance).toBe(120000);
    expect(result.current.summary.nextAmount).toBe(120000);
    expect(result.current.summary.monthsBehind).toBe(3);
    expect(result.current.summary.nextAccountDue).toBe('2026-07-10');
    expect(result.current.summary.debtMonths.map(row => row.dueOn)).toEqual(periods);
  });

  it('lee el plan previo y conserva su importe sin agregar recargo', async () => {
    const { result } = renderHook(() => useMemberDuesStanding(member));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(repos.listMemberPaymentPlan).toHaveBeenCalledWith(member.id);
    expect(result.current.member.duesPaymentPlan).toEqual(plan);
    expect(result.current.summary).toMatchObject({ outstanding: 120000, nextAmount: 120000, surcharge: 0 });
  });

  it('separa el saldo total de los meses documentados y no transforma el saldo sin mes en cuota', async () => {
    const dueOns = ['2026-10-10', '2026-11-10', '2026-12-10'];
    const account = { ...member, tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 574000, unpaidCapital: 574000, nextDueDate: dueOns[0],
      duesOpenPeriods: dueOns.map(dueOn => ({ dueOn, capital: 70000, lateBase: 70000 })) };
    repos.getMember.mockResolvedValue(account);
    repos.listMemberPaymentPlan.mockResolvedValue(null);
    repos.listSettledSocialDueOns.mockResolvedValue([]);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([
      ...dueOns.map(dueOn => ({ date: dueOn, type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, collected: 0, pending: 70000 })),
      { type: 'Ajuste administrativo', source: 'connect_admin_reconciliation_20261211', amount: 364000, pending: 364000 },
    ]);
    setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
    const { result } = renderHook(() => useMemberDuesStanding(account));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.outstandingBalance).toBe(574000);
    expect(result.current.summary).toMatchObject({ outstanding: 574000, quota: 210000, nextAmount: 231000, unallocated: 364000, monthsBehind: 3 });
    expect(result.current.summary.debtMonths.map(row => row.dueOn)).toEqual(dueOns);
  });

  it('un auxiliar vacío confirmado no convierte el saldo histórico en meses inferidos', async () => {
    const account = { ...member, duesOpenPeriods: [] };
    repos.getMember.mockResolvedValue(account);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
    repos.listMemberPaymentPlan.mockResolvedValue(null);
    const { result } = renderHook(() => useMemberDuesStanding(account));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.summary).toMatchObject({ outstanding: 120000, nextAmount: 0, unallocated: 120000, monthsBehind: 0 });
    expect(result.current.summary.debtMonths).toEqual([]);
  });

  it('refresca una revisión sin cambios de saldo y no repite la RPC que escribe el estado', async () => {
    const { result, rerender } = renderHook(({ account }) => useMemberDuesStanding(account), { initialProps: { account: member } });
    await waitFor(() => expect(result.current.pending).toBe(false));
    const corrected = { ...member, updatedAt: '2026-12-11T13:00:00Z', notes: 'Conciliación actualizada' };
    repos.getMember.mockResolvedValue(corrected);
    repos.listMemberPaymentPlan.mockResolvedValue({ ...plan, note: 'Plan confirmado' });
    changes.revision += 1;
    rerender({ account: { ...member, updatedAt: corrected.updatedAt } });
    expect(result.current.pending).toBe(true);
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.notes).toBe('Conciliación actualizada');
    expect(result.current.member.duesPaymentPlan.note).toBe('Plan confirmado');
    expect(repos.syncOwnDuesStanding).toHaveBeenCalledTimes(1);
  });

  it('reemplaza pagos y auxiliar vacíos y no revive un convenio retirado desde meta', async () => {
    const payment = { id: 'fixture-payment', amount: 40000, date: '2026-12-11', concept: 'Cuota social', status: 'paid' };
    const seeded = { ...member, paymentHistory: [payment], feeLedgerLines: ledger,
      frozenDuesAgreement: agreement, meta: { frozenDuesAgreement: agreement }, duesPaymentPlan: plan };
    repos.getMember.mockResolvedValue(seeded);
    repos.listMemberPayments.mockResolvedValue([payment]);
    repos.listFrozenDuesAgreement.mockResolvedValue(agreement);
    const { result, rerender } = renderHook(() => useMemberDuesStanding(seeded));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.paymentHistory).toHaveLength(1);

    repos.getMember.mockResolvedValue({ ...seeded, outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [] });
    repos.listMemberPayments.mockResolvedValue([]);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
    repos.listFrozenDuesAgreement.mockResolvedValue(null);
    repos.listMemberPaymentPlan.mockResolvedValue(null);
    changes.revision += 1;
    rerender();
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.paymentHistory).toEqual([]);
    expect(result.current.member.feeLedgerLines).toEqual([]);
    expect(result.current.member.frozenDuesAgreement).toBeNull();
    expect(activeFrozenAgreement(result.current.member)).toBeNull();
    expect(result.current.member.duesPaymentPlan).toBeNull();
    expect(result.current.summary.outstanding).toBe(0);
  });

  it('descarta una lectura lenta de una revisión anterior', async () => {
    const { result, rerender } = renderHook(() => useMemberDuesStanding(member));
    await waitFor(() => expect(result.current.pending).toBe(false));
    let finishOld;
    repos.getMember.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    changes.revision += 1;
    rerender();
    await waitFor(() => expect(repos.getMember).toHaveBeenCalledTimes(2));
    repos.getMember.mockResolvedValue({ ...member, outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [] });
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
    repos.listMemberPaymentPlan.mockResolvedValue(null);
    changes.revision += 1;
    rerender();
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.member.outstandingBalance).toBe(0);
    await act(async () => finishOld(member));
    expect(result.current.member.outstandingBalance).toBe(0);
    expect(result.current.member.feeLedgerLines).toEqual([]);
  });

  it('una lectura fallida no se interpreta como ausencia de convenio', async () => {
    repos.listFrozenDuesAgreement.mockRejectedValue(new Error('Consulta interrumpida'));
    const { result } = renderHook(() => useMemberDuesStanding(member));
    await waitFor(() => expect(result.current.error).toBe('Consulta interrumpida'));
    expect(result.current.pending).toBe(true);
    expect(result.current.behind).toBe(false);
  });
});
