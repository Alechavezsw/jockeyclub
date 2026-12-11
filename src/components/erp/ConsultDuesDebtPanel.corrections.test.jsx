// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ConsultDuesDebtPanel from './ConsultDuesDebtPanel';
import * as repos from '../../data/repos';
import { publishMemberDataChange } from '../../data/memberDataEvents';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

const store = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../../context/AuthContext', () => ({ useOptionalAuth: () => ({ role: store.role, roles: [] }) }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({
  getMemberFinancialSnapshot: vi.fn(), getMember: vi.fn(), listFeeLedgerLinesByMemberNumber: vi.fn(),
  invalidateMemberSearchCache: vi.fn(), searchMembersDirectory: vi.fn(async () => []),
}));
vi.mock('../admin/MemberDuesCorrectionModal', () => ({ default: props => <section aria-label="Editor de la cuenta">
  <input aria-label="Borrador del editor" defaultValue="" />
  <button type="button" onClick={() => props.onApplied({ applied: true })}>Finalizar corrección</button>
</section> }));

const member = { id: 'consult-correction-fixture', memberId: '99900660', name: 'Socia de prueba', status: 'active',
  tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL'], outstandingBalance: 40000,
  duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 40000, lateBase: 40000 }],
  feeLedgerLines: [{ id: 'line', date: '2026-11-10', type: 'Cuota', pending: 40000, collected: 0, amount: 40000 }],
  paymentHistory: [], duesPeriodAdjustments: [], frozenDuesAgreement: null, duesPaymentPlan: null, settledSocialDueOns: [] };

beforeEach(() => {
  store.role = 'admin';
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true }]);
  repos.getMemberFinancialSnapshot.mockResolvedValue(member);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });
function openAccount(onBalanceChanged = vi.fn()) {
  render(<ConsultDuesDebtPanel members={[member]} onBalanceChanged={onBalanceChanged} formatCurrency={String} />);
  fireEvent.change(screen.getByLabelText(/Buscar socio/), { target: { value: member.memberId } });
  fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
}

it('conserva el editor durante el refresco por evento y después usa la cuenta completa del servidor', async () => {
  const onBalanceChanged = vi.fn();
  openAccount(onBalanceChanged);
  fireEvent.click(await screen.findByRole('button', { name: 'Corregir deuda' }));
  fireEvent.change(screen.getByLabelText('Borrador del editor'), { target: { value: 'Meses confirmados' } });
  let resolveSnapshot;
  repos.getMemberFinancialSnapshot.mockImplementationOnce(() => new Promise(resolve => { resolveSnapshot = resolve; }));
  act(() => publishMemberDataChange('members', { new: { id: member.id } }));
  await waitFor(() => expect(repos.getMemberFinancialSnapshot).toHaveBeenCalledTimes(2));
  expect(screen.getByLabelText('Borrador del editor').value).toBe('Meses confirmados');
  const fresh = { ...member, outstandingBalance: 0, duesOpenPeriods: [], feeLedgerLines: [], settledSocialDueOns: ['2026-11-10'] };
  repos.getMemberFinancialSnapshot.mockResolvedValue(fresh);
  await act(async () => resolveSnapshot(fresh));
  fireEvent.click(screen.getByRole('button', { name: 'Finalizar corrección' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Editor de la cuenta' })).toBeNull());
  expect(onBalanceChanged).toHaveBeenCalledWith(expect.objectContaining({ memberId: member.id, before: 40000, after: 0, member: fresh }));
  expect(repos.getMember).not.toHaveBeenCalled();
  expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
});

it('una lectura financiera fallida no usa un desglose anterior ni permite exportarlo', async () => {
  repos.getMemberFinancialSnapshot.mockRejectedValue(new Error('No se pudo verificar esta cuenta.'));
  openAccount();
  await screen.findByText('No se pudo verificar esta cuenta.');
  expect(screen.getByRole('button', { name: 'Descargar PDF' }).disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Corregir deuda' })).toBeNull();
  expect(repos.getMember).not.toHaveBeenCalled();
});

it('una cuenta de consulta conserva los permisos actuales', async () => {
  store.role = 'admin_employee';
  openAccount();
  await screen.findByRole('table');
  expect(screen.queryByRole('button', { name: 'Corregir deuda' })).toBeNull();
});
