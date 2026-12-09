// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useMemberDuesStanding } from './useMemberDuesStanding';
import { repos } from '../data/bootstrap';
import { setRuntimeTierCatalog } from '../domain/members/tiers';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../data/bootstrap', () => ({ repos: {
  listMemberPayments: vi.fn(), getMember: vi.fn(), getFamilyReinstatementPlan: vi.fn(), syncOwnDuesStanding: vi.fn(),
} }));
const member = {
  id: '50000000-0000-4000-8000-000000000001', memberId: '99900200', name: 'Socio de prueba', status: 'active',
  tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 140000,
  nextDueDate: '2026-12-10', lastPaymentDate: '2026-01-10', paymentHistory: [],
  feeLedgerLines: [
    { id: 'fixture-financed-line', date: '2026-02-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
    { date: '2026-12-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
  ],
};
const plan = { id: '50000000-0000-4000-8000-000000000002', memberId: member.id, status: 'active', accountBalance: 140000,
  remainingFinanced: 70000, outstandingAmount: 70000, unallocatedFinanced: 0,
  coveredPeriods: [{ dueOn: '2026-02-10', amount: 70000, pending: 70000 }],
  ledgerSources: [{ id: 'fixture-financed-line', pending: 70000 }],
  installments: [{ id: '50000000-0000-4000-8000-000000000003', number: 1, dueOn: '2026-12-20', amount: 70000, paid: 0, pending: 70000 }],
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  repos.getMember.mockResolvedValue(member);
  repos.listMemberPayments.mockResolvedValue([]);
  repos.getFamilyReinstatementPlan.mockResolvedValue(plan);
  repos.syncOwnDuesStanding.mockResolvedValue({ outstanding: 140000, monthsBehind: 9, nextDue: '2026-02-10' });
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

describe('resumen del portal con deuda financiada', () => {
  it('sólo presenta la cuota vigente y no hereda meses de mora del original financiado', async () => {
    const { result } = renderHook(() => useMemberDuesStanding(member));
    await waitFor(() => expect(result.current.familyPlanState.ready).toBe(true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary).toMatchObject({ outstanding: 70000, quota: 70000, nextAmount: 70000, monthsBehind: 0, standing: 'Cuota vigente' });
    expect(result.current.summary.debtMonths.map(row => row.dueOn)).toEqual(['2026-12-10']);
    expect(result.current.member.outstandingBalance).toBe(140000);
    expect(result.current.familyPlanState.plan.outstandingAmount).toBe(70000);
  });
  it('un error de lectura impide afirmar al día o iniciar una cobranza social', async () => {
    repos.getFamilyReinstatementPlan.mockRejectedValueOnce(new Error('Plan sin conexión'));
    const { result } = renderHook(() => useMemberDuesStanding(member));
    await waitFor(() => expect(result.current.familyPlanState.error).toBe('Plan sin conexión'));
    expect(result.current.pending).toBe(true);
    expect(result.current.behind).toBe(false);
  });
});
