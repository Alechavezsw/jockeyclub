// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import * as repos from '../../data/repos';
import { publishMemberDataChange } from '../../data/memberDataEvents';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({
  getMember: vi.fn(), getMemberByNumber: vi.fn(), getFamilyReinstatementPlan: vi.fn(),
  listFeeLedgerLinesByMemberNumber: vi.fn(), listDuesPeriodAdjustments: vi.fn(),
  listSettledSocialDueOns: vi.fn(), listFrozenDuesAgreement: vi.fn(), listMemberPaymentPlan: vi.fn(),
}));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn() }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));

const periods = [{ dueOn: '2026-11-10', capital: 40000, lateBase: 40000 }, { dueOn: '2026-12-10', capital: 40000, lateBase: 40000 }];
const ledger = periods.map((period, index) => ({ id: `ledger-${index}`, date: period.dueOn, type: 'Cuota', amount: 40000, collected: 0, pending: 40000 }));
const member = { id: '60000000-0000-4000-8000-000000000009', memberId: '99900555', name: 'Socio de prueba', status: 'active',
  tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL'], outstandingBalance: 80000, unpaidCapital: 80000,
  duesOpenPeriods: periods, nextDueDate: '2026-11-10', paymentHistory: [], feeLedgerLines: ledger };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true }]);
  repos.getMember.mockResolvedValue(member);
  repos.getFamilyReinstatementPlan.mockResolvedValue(null);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(ledger);
  repos.listDuesPeriodAdjustments.mockResolvedValue([]);
  repos.listSettledSocialDueOns.mockResolvedValue([]);
  repos.listFrozenDuesAgreement.mockResolvedValue(null);
  repos.listMemberPaymentPlan.mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

async function openCollection() {
  const onConfirm = vi.fn();
  render(<CollectDuesModal member={member} formatCurrency={String} onClose={vi.fn()} onConfirm={onConfirm} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(false));
  return onConfirm;
}

it('conserva selección, importe a cuenta y entrega del comprobante al refrescar el mismo socio', async () => {
  const onConfirm = await openCollection();
  fireEvent.click(screen.getByRole('checkbox', { name: /Noviembre/ }));
  fireEvent.click(screen.getByRole('radio', { name: 'A cuenta' }));
  fireEvent.change(screen.getByRole('spinbutton', { name: /Importe entregado/ }), { target: { value: '12345' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Enviar comprobante al socio' }));
  repos.getMember.mockResolvedValue({ ...member, updatedAt: '2026-12-05T15:01:00Z' });
  publishMemberDataChange('member_dues_periods', { new: { member_id: member.id } });
  await waitFor(() => expect(repos.getMember).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Registrar a cuenta' }).disabled).toBe(false));
  expect(screen.getByRole('radio', { name: 'A cuenta' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByRole('spinbutton', { name: /Importe entregado/ }).value).toBe('12345');
  expect(screen.getByRole('checkbox', { name: 'Enviar comprobante al socio' }).checked).toBe(false);
  fireEvent.click(screen.getByRole('radio', { name: 'Efectivo' }));
  expect(screen.getByRole('checkbox', { name: /Noviembre/ }).checked).toBe(false);
  expect(screen.getByRole('checkbox', { name: /Diciembre/ }).checked).toBe(true);
  expect(onConfirm).not.toHaveBeenCalled();
});

it('si el mes seleccionado quedó pagado, no selecciona ni cobra otro mes automáticamente', async () => {
  const onConfirm = await openCollection();
  fireEvent.click(screen.getByRole('checkbox', { name: /Noviembre/ }));
  repos.getMember.mockResolvedValue({ ...member, outstandingBalance: 40000, unpaidCapital: 40000, duesOpenPeriods: [periods[0]] });
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([ledger[0], { ...ledger[1], pending: 0, collected: 40000 }]);
  repos.listSettledSocialDueOns.mockResolvedValue(['2026-12-10']);
  publishMemberDataChange('member_payments', { new: { member_id: member.id } });
  await waitFor(() => expect(repos.getMember).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText('Leyendo saldo y vencimientos en vivo…')).toBeNull());
  await waitFor(() => {
    expect(screen.getByRole('checkbox', { name: /Noviembre/ }).checked).toBe(false);
    expect(screen.queryByRole('checkbox', { name: /Diciembre/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Acreditar efectivo' }).disabled).toBe(true);
  });
  expect(onConfirm).not.toHaveBeenCalled();
});

it('un auxiliar vacío confirmado no recupera meses ni un convenio viejo desde metadata', async () => {
  const oldAgreement = { id: 'agreement-fixture', status: 'active', remainingAmount: 80000,
    periods: [{ dueOn: '2026-08-10', agreedCapital: 80000, capitalOpen: 80000 }] };
  repos.getMember.mockResolvedValue({ ...member, duesOpenPeriods: [],
    frozenDuesAgreement: oldAgreement, meta: { frozenDuesAgreement: oldAgreement } });
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
  render(<CollectDuesModal member={member} formatCurrency={String} onClose={vi.fn()} onConfirm={vi.fn()} />);
  await waitFor(() => expect(repos.getMember).toHaveBeenCalledOnce());
  await waitFor(() => expect(screen.queryByText('Leyendo saldo y vencimientos en vivo…')).toBeNull());
  expect(screen.queryByText('Acuerdo de pago vigente')).toBeNull();
  expect(screen.queryByRole('checkbox', { name: /Agosto|Noviembre|Diciembre/ })).toBeNull();
});
