// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import * as repos from '../../data/repos';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

const store = vi.hoisted(() => ({ correction: null, role: 'admin' }));
vi.mock('../../context/AuthContext', () => ({ useOptionalAuth: () => ({ role: store.role, roles: [] }) }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({
  getMember: vi.fn(), getMemberFinancialSnapshot: vi.fn(), getFamilyReinstatementPlan: vi.fn(async () => null),
  listFeeLedgerLinesByMemberNumber: vi.fn(), listDuesPeriodAdjustments: vi.fn(), ajustarCuotaPeriodo: vi.fn(),
}));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn() }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));
vi.mock('./MemberDuesCorrectionModal', () => ({ default: props => {
  store.correction = props;
  return <section aria-label="Corrección completa">
    <button type="button" onClick={() => props.onApplied({ applied: true })}>Aplicar simulación</button>
    <button type="button" onClick={props.onClose}>Volver al cobro</button>
  </section>;
} }));

const periods = [{ dueOn: '2026-11-10', capital: 40000, lateBase: 40000 }, { dueOn: '2026-12-10', capital: 40000, lateBase: 40000 }];
const ledger = periods.map((period, index) => ({ id: `ledger-${index}`, date: period.dueOn, type: 'Cuota', amount: 40000, collected: 0, pending: 40000 }));
const member = { id: 'correction-collection-fixture', memberId: '99900559', name: 'Socio de prueba', status: 'active',
  tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL'], outstandingBalance: 80000, unpaidCapital: 80000,
  duesOpenPeriods: periods, nextDueDate: '2026-11-10', paymentHistory: [], feeLedgerLines: ledger,
  duesPeriodAdjustments: [], duesPaymentPlan: null, settledSocialDueOns: [], frozenDuesAgreement: null };

beforeEach(() => {
  store.correction = null; store.role = 'admin';
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true }]);
  repos.getMember.mockResolvedValue(member);
  repos.getMemberFinancialSnapshot.mockResolvedValue(member);
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

it('Borrar abre el editor único y después relee la cuenta completa sin una escritura por mes', async () => {
  const onPeriodAdjustments = vi.fn();
  const onConfirm = vi.fn();
  render(<CollectDuesModal member={member} formatCurrency={String} onClose={vi.fn()}
    onConfirm={onConfirm} onPeriodAdjustments={onPeriodAdjustments} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(false));
  fireEvent.click(screen.getAllByRole('button', { name: 'Borrar' })[0]);
  expect(store.correction.initialChanges).toEqual({ periods: [{ dueOn: '2026-11-10', action: 'remove' }] });
  expect(repos.ajustarCuotaPeriodo).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog', { name: 'Cobrar cuota' })).toBeNull();
  const adjustments = [{ id: 'removal', dueOn: '2026-11-10', action: 'remove' }];
  repos.getMemberFinancialSnapshot.mockResolvedValue({ ...member, outstandingBalance: 40000, unpaidCapital: 40000,
    duesOpenPeriods: [periods[1]], feeLedgerLines: [{ ...ledger[0], pending: 0 }, ledger[1]],
    duesPeriodAdjustments: adjustments });
  fireEvent.click(screen.getByRole('button', { name: 'Aplicar simulación' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(false));
  expect(screen.queryByRole('checkbox', { name: /Noviembre/ })).toBeNull();
  expect(screen.getByRole('checkbox', { name: /Diciembre/ })).toBeTruthy();
  expect(onPeriodAdjustments).toHaveBeenCalledWith(adjustments);
  expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
  expect(onConfirm).not.toHaveBeenCalled();
});

it('una lectura financiera fallida bloquea Caja y no reconstruye la cuenta con consultas parciales', async () => {
  repos.getMemberFinancialSnapshot.mockRejectedValue(new Error('La cuenta no pudo actualizarse.'));
  render(<CollectDuesModal member={member} formatCurrency={String} onClose={vi.fn()} onConfirm={vi.fn()} />);
  await screen.findByText(/La cuenta no pudo actualizarse/);
  expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(true);
  expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
  expect(repos.listDuesPeriodAdjustments).not.toHaveBeenCalled();
});

it('no amplía permisos para corregir desde Caja', async () => {
  store.role = 'admin_employee';
  render(<CollectDuesModal member={member} formatCurrency={String} onClose={vi.fn()} onConfirm={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(false));
  expect(screen.queryByRole('button', { name: 'Corregir deuda' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Borrar' })).toBeNull();
});
