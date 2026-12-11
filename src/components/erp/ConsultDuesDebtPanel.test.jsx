// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ConsultDuesDebtPanel from './ConsultDuesDebtPanel';
import * as repos from '../../data/repos';
import { downloadDuesDebtPdf } from '../../domain/accounting/exportDuesDebtPdf';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';
import { publishMemberDataChange } from '../../data/memberDataEvents';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/snapshots', async importOriginal => ({
  ...await importOriginal(), requireSnapshots: vi.fn(async () => []),
}));
vi.mock('../../domain/accounting/exportDuesDebtPdf', () => ({ downloadDuesDebtPdf: vi.fn() }));
vi.mock('../../data/repos', () => ({
  invalidateMemberSearchCache: vi.fn(), searchMembersDirectory: vi.fn(async () => []),
  prepareHistoricalPurge: vi.fn(), confirmHistoricalPurge: vi.fn(),
  listHistoricalDuesMembers: vi.fn(), getMemberByNumber: vi.fn(),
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

function openAccount(props = {}) {
  render(<ConsultDuesDebtPanel {...props} members={[directory]} formatCurrency={String} />);
  fireEvent.change(screen.getByLabelText(/Buscar socio/), { target: { value: directory.memberId } });
  fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
}

it('la consulta y el PDF operativos usan los mismos meses abiertos, sin el saldo en auditoría', async () => {
  openAccount();
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(3);
  expect(within(table).queryByText(/Octubre/)).toBeNull();
  expect(within(table).getByRole('row', { name: /Noviembre de 2026 40000 4000 44000 Pago parcial/ })).toBeTruthy();
  expect(within(table).getByRole('row', { name: /Diciembre de 2026 70000 0 70000 Pendiente/ })).toBeTruthy();
  expect(screen.getByText('Total exigible').parentElement.textContent).toContain('114000');
  expect(screen.queryByText(/Saldo pendiente de conciliación/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
  expect(downloadDuesDebtPdf).toHaveBeenCalledOnce();
  expect(downloadDuesDebtPdf.mock.calls[0][0].debt).toMatchObject({
    capital: 110000, interest: 4000, totalDebt: 114000, unallocated: 0, reconciliationHold: false,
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

it('abre el saldo histórico desde el padrón completo aunque la ficha no esté en la lista local', async () => {
  repos.listHistoricalDuesMembers.mockResolvedValue([{ memberId: directory.memberId, name: directory.name }]);
  repos.getMemberByNumber.mockResolvedValue(directory);
  render(<ConsultDuesDebtPanel manageHistorical members={[]} formatCurrency={String} />);
  expect(repos.listHistoricalDuesMembers).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Ver socios con saldo histórico/ }));
  const select = await screen.findByRole('combobox', { name: /Elegir socio/ });
  fireEvent.change(select, { target: { value: directory.memberId } });
  await screen.findByRole('table');
  expect(repos.getMemberByNumber).toHaveBeenCalledWith(directory.memberId, { withPayments: true });
  expect(screen.getByText(/Saldo pendiente de conciliación/).parentElement.textContent).toContain('75000');
});

it('pide motivo y confirmación para ajustar una ficha y vuelve a leer su saldo', async () => {
  const onBalanceChanged = vi.fn();
  repos.prepareHistoricalPurge.mockResolvedValue({memberId: directory.id, amount: 75000, balance: 185000, version: 'version-fixture'});
  repos.confirmHistoricalPurge.mockImplementation(async () => {
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(ledger.map(row => row.type === 'Ajuste administrativo' ? {...row, pending:0} : row));
    return { memberId:directory.id, memberNumber:directory.memberId, entryId:'asiento-fixture', amount:75000, after:110000 };
  });
  openAccount({ manageHistorical:true, onBalanceChanged });
  fireEvent.click(await screen.findByRole('button', { name:'Purgar saldo histórico' }));
  const confirm = await screen.findByRole('button', { name:'Confirmar ajuste' });
  expect(confirm.disabled).toBe(true);
  expect(repos.confirmHistoricalPurge).not.toHaveBeenCalled();
  expect(screen.getByText(/El saldo pasará de 185000 a 110000/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Motivo del ajuste/), { target:{ value:'Corrección aprobada por Contaduría' } });
  fireEvent.click(confirm);
  await screen.findByText(/Ajuste histórico registrado por 75000/);
  await waitFor(() => expect(repos.listFeeLedgerLinesByMemberNumber).toHaveBeenCalledTimes(2));
  expect(repos.confirmHistoricalPurge).toHaveBeenCalledOnce();
  expect(onBalanceChanged).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name:'Purgar saldo histórico' })).toBeNull();
});

it('la consulta común permite ver el saldo sin ofrecer ajustes', async () => {
  openAccount();
  await screen.findByRole('table');
  expect(screen.queryByRole('button', { name:'Purgar saldo histórico' })).toBeNull();
  expect(repos.prepareHistoricalPurge).not.toHaveBeenCalled();
});

it('actualiza la misma ficha al cambiar updatedAt y exporta los libros nuevos', async () => {
  const props = { members: [directory], formatCurrency: String };
  const view = render(<ConsultDuesDebtPanel {...props} />);
  fireEvent.change(screen.getByLabelText(/Buscar socio/), { target: { value: directory.memberId } });
  fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
  await screen.findByRole('table');
  repos.getMember.mockResolvedValue({ ...directory, outstandingBalance: 0, duesOpenPeriods: [], paymentHistory: [] });
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
  repos.listSettledSocialDueOns.mockResolvedValue(['2026-10-10', '2026-11-10', '2026-12-10']);
  view.rerender(<ConsultDuesDebtPanel {...props} members={[{ ...directory, updatedAt: '2026-12-11T12:00:00Z' }]} />);
  await screen.findByText('Estado operativo: Al día. Sin deuda de cuota social exigible.');
  expect(repos.getMember).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
  expect(downloadDuesDebtPdf.mock.calls[0][0]).toMatchObject({
    member: { outstandingBalance: 0, feeLedgerLines: [], duesPaymentPlan: null, frozenDuesAgreement: null },
    debt: null,
  });
});

it('una revisión de libros sin cambiar el saldo reemplaza la respuesta vacía y no inventa meses', async () => {
  openAccount({ manageHistorical: true });
  await screen.findByRole('table');
  repos.getMember.mockResolvedValue({ ...directory, duesOpenPeriods: [], paymentHistory: [] });
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
  publishMemberDataChange('member_dues_periods', { new: { member_id: directory.id } });
  await waitFor(() => expect(repos.getMember).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText('Noviembre de 2026')).toBeNull());
  expect(screen.queryByText('Diciembre de 2026')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Descargar PDF' }));
  expect(downloadDuesDebtPdf.mock.calls[0][0]).toMatchObject({
    member: { outstandingBalance: 185000, feeLedgerLines: [] },
    debt: { months: [] },
  });
});
