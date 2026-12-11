// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FeeChartAccountsPanel from './FeeChartAccountsPanel';
import { listFeeLedgerLines } from '../../data/repos';
import { publishMemberDataChange } from '../../data/memberDataEvents';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({ listFeeLedgerLines: vi.fn() }));

const account = { id: 'account-fixture', name: 'SOCIO FAMILIAR', feeCategories: ['SOCIO FAMILIAR'], balance: 583000, isActive: true };
const member = { id: 'member-fixture', memberId: '99900555', name: 'Socio de prueba', tier: 'socio_familiar', status: 'active',
  cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 583000, nextDueDate: '2026-10-10' };
const lines = [
  { id: 'historical-fixture', memberNumber: member.memberId, memberName: member.name, type: 'Saldo anterior',
    description: 'Saldo sin período', source: 'historical_import_admin_reconciled', amount: 373000, pending: 364000, collected: 0 },
  { id: 'period-fixture', memberNumber: member.memberId, memberName: member.name, type: 'Cuota', date: '2026-12-01',
    description: 'Período documentado', source: 'dues', amount: 210000, pending: 210000, collected: 0 },
];

beforeEach(() => { listFeeLedgerLines.mockResolvedValue(lines); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function openLedger() {
  render(<FeeChartAccountsPanel accounts={[account]} members={[member]} formatCurrency={String} />);
  fireEvent.click(screen.getByRole('button', { name: 'C.C.' }));
}

it('muestra todas las fuentes almacenadas sin inferir meses del saldo del padrón', async () => {
  openLedger();
  await screen.findByText('Saldo sin período');
  const table = screen.getByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(3);
  expect(screen.getByText('Período documentado')).toBeTruthy();
  expect(document.querySelector('.fee-ledger-balance').textContent).toBe('Pendiente574000');
});

it('relee el auxiliar abierto y respeta un libro vacío y un total cero', async () => {
  openLedger();
  await screen.findByText('Saldo sin período');
  listFeeLedgerLines.mockResolvedValue([]);
  publishMemberDataChange('fee_ledger_lines', { new: { member_number: member.memberId } });
  await waitFor(() => expect(listFeeLedgerLines).toHaveBeenCalledTimes(2));
  await screen.findByText('No se encontraron resultados');
  expect(screen.queryByText('Saldo sin período')).toBeNull();
  expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(2);
  expect(document.querySelector('.fee-ledger-balance').textContent).toBe('Pendiente0');
});

it('una consulta fallida no sustituye los libros por meses calculados', async () => {
  listFeeLedgerLines.mockRejectedValueOnce(new Error('No se pudo leer el auxiliar'));
  openLedger();
  await screen.findByRole('alert');
  expect(document.querySelector('.fee-ledger-balance').textContent).toBe('Pendiente…');
  expect(screen.queryByText('Saldo sin período')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
  await screen.findByText('Saldo sin período');
  expect(document.querySelector('.fee-ledger-balance').textContent).toBe('Pendiente574000');
});
