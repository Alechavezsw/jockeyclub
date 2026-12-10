// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ConsultDuesDebtPanel from './ConsultDuesDebtPanel';
import * as repos from '../../data/repos';
import { downloadDuesDebtPdf } from '../../domain/accounting/exportDuesDebtPdf';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../domain/accounting/exportDuesDebtPdf', () => ({ downloadDuesDebtPdf: vi.fn() }));
vi.mock('../../data/repos', () => ({
  invalidateMemberSearchCache: vi.fn(), searchMembersDirectory: vi.fn(async () => []),
  getMember: vi.fn(), listFeeLedgerLinesByMemberNumber: vi.fn(), listSettledSocialDueOns: vi.fn(),
  listDuesPeriodAdjustments: vi.fn(), listFrozenDuesAgreement: vi.fn(),
  listMemberPaymentPlan: vi.fn(), getFamilyReinstatementPlan: vi.fn(),
}));

const directory = {
  id: '60000000-0000-4000-8000-000000000001', memberId: '99900555', name: 'Socia de prueba',
  status: 'active', tier: 'socio_familiar', outstandingBalance: 185000,
};
const ledger = [
  { date: '2026-10-01', type: 'Cuota', amount: 70000, collected: 70000, pending: 0 },
  { date: '2026-11-01', type: 'Cuota', amount: 70000, collected: 30000, pending: 40000 },
  { date: '2026-12-01', type: 'Cuota', amount: 70000, collected: 0, pending: 70000 },
  { type: 'Ajuste administrativo', amount: 75000, pending: 75000 },
];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T23:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
  repos.getMember.mockResolvedValue({
    ...directory,
    duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 40000, lateBase: 40000 }, { dueOn: '2026-12-10', capital: 70000, lateBase: 70000 }],
    paymentHistory: [{ periodDueOns: ['2026-10-10', '2026-11-10'], imputations: [{ dueOn: '2026-11-10', capital: 30000 }] }],
  });
  repos.listSettledSocialDueOns.mockResolvedValue(['2026-10-10']);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(ledger);
  repos.listDuesPeriodAdjustments.mockResolvedValue([]);
  repos.listMemberPaymentPlan.mockResolvedValue(null);
  repos.listFrozenDuesAgreement.mockResolvedValue(null);
  repos.getFamilyReinstatementPlan.mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

function openAccount() {
  render(<ConsultDuesDebtPanel members={[directory]} formatCurrency={String} />);
  fireEvent.change(screen.getByLabelText(/Buscar socio/), { target: { value: directory.memberId } });
  fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
}

it('la consulta y el PDF usan los mismos meses abiertos, con sus remanentes y saldo en revisión', async () => {
  openAccount();
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(3);
  expect(within(table).queryByText(/Octubre/)).toBeNull();
  expect(within(table).getByRole('row', { name: /Noviembre de 2026 40000 4000 44000 Pago parcial/ })).toBeTruthy();
  expect(within(table).getByRole('row', { name: /Diciembre de 2026 70000 0 70000 Pendiente/ })).toBeTruthy();
  expect(screen.getByText('Total exigible').parentElement.textContent).toContain('114000');
  expect(screen.getByText(/Saldo pendiente de conciliación/).parentElement.textContent).toContain('75000');
  fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
  expect(downloadDuesDebtPdf).toHaveBeenCalledOnce();
  expect(downloadDuesDebtPdf.mock.calls[0][0].debt).toMatchObject({
    capital: 110000, interest: 4000, totalDebt: 114000, unallocated: 75000, reconciliationHold: true,
    months: [{ periodKey: '2026-11', partial: true }, { periodKey: '2026-12' }],
  });
});

it('permite reintentar una lectura incompleta antes de mostrar importes o descargar', async () => {
  repos.listFeeLedgerLinesByMemberNumber.mockRejectedValueOnce(new Error('Lectura interrumpida'));
  openAccount();
  await screen.findByRole('alert');
  const download = screen.getByRole('button', { name: 'Descargar PDF' });
  expect(download.disabled).toBe(true);
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await waitFor(() => expect(download.disabled).toBe(false));
  expect(screen.getAllByText('Noviembre de 2026')).toHaveLength(1);
});
