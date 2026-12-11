// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { useMemberDuesStanding } from './useMemberDuesStanding';
import { repos } from '../data/bootstrap';
import { memberFinancialSnapshotFromRow } from '../data/repos/memberFinancialSnapshot';
import { setRuntimeTierCatalog } from '../domain/members/tiers';

vi.mock('./useMemberDataRevision', () => ({ useMemberDataRevision: () => 0 }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../data/bootstrap', () => ({ repos: {
  getMemberFinancialSnapshot: vi.fn(),
  getFamilyReinstatementPlan: vi.fn(),
  syncOwnDuesStanding: vi.fn(),
} }));

const memberId = 'e0000000-0000-4000-8000-000000000011';
function projectedAccount({ collected = 0, pending = 70000, recordedSurcharge = 0 } = {}) {
  return memberFinancialSnapshotFromRow({
    member: {
      id: memberId, member_number: '91021', full_name: 'Cuenta de prueba',
      status: 'active', tier: 'socio_familiar', outstanding_balance: pending + recordedSurcharge,
      next_due_date: '2026-12-10', member_adherents: [],
      meta: { cuotaCategories: ['SOCIO FAMILIAR'], unpaidCapital: pending,
        duesOpenPeriods: [{ dueOn: '2026-12-10', capital: pending, capitalOpen: pending, lateBase: 0 }] },
    },
    revision: 'verified-projection', readAt: '2026-12-11T15:00:00Z',
    feeLedgerScope: 'dues_projection', feeLedgerLines: [{
      id: 'portal-social', member_number: '91021', line_date: '2026-12-01', type_label: 'Cuota social',
      amount: 70000, collected, pending, source: 'member_financial_projection:social', financial_scope: 'social',
    }, ...(recordedSurcharge > 0 ? [{
      id: 'portal-late', member_number: '91021', line_date: '2026-12-01', type_label: 'Recargo cuota social',
      amount: recordedSurcharge, collected: 0, pending: recordedSurcharge,
      source: 'member_financial_projection:surcharge', financial_scope: 'surcharge',
    }] : [])],
    payments: [], duesPeriodAdjustments: [], settledSocialDueOns: [],
    paymentPlan: null, frozenAgreement: null, familyReinstatementPlan: null,
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
  repos.getFamilyReinstatementPlan.mockResolvedValue(null);
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

describe('portal con proyección de cuota propia y libro contable oculto', () => {
  it('cotiza el mes documentado aunque el socio no pueda leer el auxiliar directamente', async () => {
    const account = projectedAccount();
    repos.getMemberFinancialSnapshot.mockResolvedValue(account);
    const seed = { ...account, financialRevision: 'old', feeLedgerLines: [] };
    const { result } = renderHook(() => useMemberDuesStanding(seed, { syncStanding: false }));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.summary).toMatchObject({ outstanding: 70000, quota: 70000, surcharge: 7000, nextAmount: 77000 });
    expect(result.current.summary.debtMonths.map(row => row.dueOn)).toEqual(['2026-12-10']);
    expect(result.current.member.feeLedgerScope).toBe('dues_projection');
    expect(repos.getMemberFinancialSnapshot).toHaveBeenCalledExactlyOnceWith(memberId);
    expect(repos.getFamilyReinstatementPlan).not.toHaveBeenCalled();
  });

  it('conserva el pago parcial y el recargo ya registrado sin inflar el mes a tarifa llena', async () => {
    const account = projectedAccount({ collected: 20000, pending: 50000, recordedSurcharge: 3500 });
    repos.getMemberFinancialSnapshot.mockResolvedValue(account);
    const { result } = renderHook(() => useMemberDuesStanding(account, { syncStanding: false }));
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current.summary).toMatchObject({ quota: 50000, surcharge: 3500, nextAmount: 53500 });
    expect(result.current.member.feeLedgerLines[0]).toMatchObject({ amount: 70000, collected: 20000, pending: 50000 });
  });
});
