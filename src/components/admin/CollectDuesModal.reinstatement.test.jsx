// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import * as repos from '../../data/repos';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({
  getMember: vi.fn(), getMemberByNumber: vi.fn(), getFamilyReinstatementPlan: vi.fn(),
  listFeeLedgerLinesByMemberNumber: vi.fn(), listDuesPeriodAdjustments: vi.fn(),
  listSettledSocialDueOns: vi.fn(), listFrozenDuesAgreement: vi.fn(), listMemberPaymentPlan: vi.fn(),
}));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn() }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));
const member = { id: '60000000-0000-4000-8000-000000000001', memberId: '99900300', name: 'Socio de prueba',
  status: 'active', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 140000,
  nextDueDate: '2026-12-10', paymentHistory: [], feeLedgerLines: [
    { id: 'fixture-financed-line', date: '2026-02-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
    { date: '2026-12-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
  ],
};
const plan = { id: '60000000-0000-4000-8000-000000000002', memberId: member.id, status: 'active',
  remainingFinanced: 70000, outstandingAmount: 70000, accountBalance: 140000, unallocatedFinanced: 0,
  coveredPeriods: [{ dueOn: '2026-02-10', amount: 70000, pending: 70000 }],
  ledgerSources: [{ id: 'fixture-financed-line', pending: 70000 }], installments: [] };
const money = value => `$ ${Number(value).toLocaleString('es-AR')}`;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  repos.getMember.mockResolvedValue(member);
  repos.getFamilyReinstatementPlan.mockResolvedValue(plan);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(member.feeLedgerLines);
  repos.listDuesPeriodAdjustments.mockResolvedValue([]);
  repos.listSettledSocialDueOns.mockResolvedValue([]);
  repos.listFrozenDuesAgreement.mockResolvedValue(null);
  repos.listMemberPaymentPlan.mockResolvedValue(null);
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

describe('cobro ordinario con convenio vigente', () => {
  it('sólo ofrece la cuota nueva, propaga el plan y acredita el importe real', async () => {
    const onConfirm = vi.fn();
    render(<CollectDuesModal member={member} formatCurrency={money} onClose={vi.fn()} onConfirm={onConfirm} />);
    const submit = await screen.findByRole('button', { name: 'Acreditar efectivo' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    expect(screen.queryByRole('checkbox', { name: /Febrero.*2026/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: /Diciembre/ })).toBeTruthy();
    fireEvent.click(submit);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ amount: 70000, periodDueOns: ['2026-12-10'], familyReinstatementPlan: { id: plan.id } });
    expect(member.outstandingBalance).toBe(140000);
  });
  it('si falla la consulta no habilita cobrar la deuda antigua como cuota normal', async () => {
    repos.getFamilyReinstatementPlan.mockRejectedValueOnce(new Error('Consulta de plan interrumpida'));
    const onConfirm = vi.fn();
    render(<CollectDuesModal member={member} formatCurrency={money} onClose={vi.fn()} onConfirm={onConfirm} />);
    await screen.findByRole('button', { name: 'Volver a consultar el plan' });
    const submit = screen.getByRole('button', { name: 'Acreditar efectivo' });
    expect(submit.disabled).toBe(true);
    fireEvent.click(submit);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar el plan' }));
    await waitFor(() => expect(submit.disabled).toBe(false));
  });

  it('muestra el residual de un mes financiado para conciliar y permite cobrar sólo el mes nuevo', async () => {
    const current = { ...member, outstandingBalance: 160000, feeLedgerLines: [
      ...member.feeLedgerLines,
      { id: 'fixture-new-same-month', date: '2026-02-15', type: 'Cuota (SOCIO FAMILIAR)', amount: 20000, pending: 20000, collected: 0 },
    ] };
    repos.getMember.mockResolvedValue(current);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(current.feeLedgerLines);
    repos.getFamilyReinstatementPlan.mockResolvedValue({ ...plan, accountBalance: 160000 });
    const onConfirm = vi.fn();
    render(<CollectDuesModal member={current} formatCurrency={money} onClose={vi.fn()} onConfirm={onConfirm} />);
    await screen.findByText(/20.000 pendientes de conciliación/);
    expect(screen.getByRole('checkbox', { name: /Febrero.*2026/ }).disabled).toBe(true);
    expect(screen.getByRole('checkbox', { name: /Febrero.*2026/ }).checked).toBe(false);
    const submit = screen.getByRole('button', { name: 'Acreditar efectivo' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ amount: 70000, periodDueOns: ['2026-12-10'] });
    fireEvent.click(screen.getByRole('radio', { name: 'A cuenta' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: /Importe entregado/ }), { target: { value: '10000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Registrar a cuenta' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    expect(onConfirm.mock.calls[1][0]).toMatchObject({ amount: 10000, periodDueOns: ['2026-12-10'] });
  });
});
