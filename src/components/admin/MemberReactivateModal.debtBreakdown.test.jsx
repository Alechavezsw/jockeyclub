// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemberReactivateModal } from './MemberAdminModals';
import { repos } from '../../data/bootstrap';
import { downloadReinstatementDebtPdf } from '../../domain/accounting/exportReinstatementDebtPdf';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  getMember: vi.fn(), listFeeLedgerLinesByMemberNumber: vi.fn(),
  getLilaDeudaAnterior: vi.fn(), getInactiveDebtPlan: vi.fn(), searchMembersForReactivate: vi.fn(),
} }));
const wizard = vi.hoisted(() => ({ member: null }));
vi.mock('./FamilyReinstatementWizard', () => ({ default: props => {
  wizard.member = props.member;
  return <section aria-label="Circuito familiar" />;
} }));
vi.mock('./ReactivacionCuenta', () => ({ default: () => null }));
vi.mock('../../domain/accounting/exportReinstatementDebtPdf', () => ({ downloadReinstatementDebtPdf: vi.fn() }));

const member = {
  id: '11111111-1111-4111-8111-111111111111', memberId: '90001', name: 'Socio de prueba',
  status: 'inactive', tier: 'socio_individual', outstandingBalance: 500000,
  familyPrincipalNumber: '90001', bajaFecha: '2026-09-22',
};
const plan = {
  member_id: member.id, member_number: '90001', klass: 'B', original_capital: 480000,
  original_surcharge: 20000, built_at: '2026-12-01T12:00:00Z',
  flags: ['accumulated', 'contradictory_category'],
  periods: [
    ['02', 50000], ['03', 50000], ['04', 50000], ['05', 90000],
    ['06', 60000], ['07', 60000], ['08', 60000], ['09', 60000],
  ].map(([month, capital]) => ({ period: `2026-${month}`, capital, blocked: true, complete: false,
    evidence: 'deudas-mes', lineKind: month === '05' ? 'accumulated' : 'monthly' })),
};
const corte = { total: 500000, capital: 480000, recargos: 20000, intereses: 0, sinImputar: 0, periodos: 8 };

beforeEach(() => {
  wizard.member = null;
  repos.getMember.mockResolvedValue(member);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([
    { id: 'paid-january', date: '2026-01-10', type: 'Cuota social', amount: 50000, collected: 50000, pending: 0 },
  ]);
  repos.getLilaDeudaAnterior.mockResolvedValue(corte);
  repos.getInactiveDebtPlan.mockResolvedValue(plan);
  downloadReinstatementDebtPdf.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

function mount(initialMember = member) {
  return render(<MemberReactivateModal open initialMember={initialMember} onClose={vi.fn()} onCompleted={vi.fn()} />);
}
const historyTable = () => screen.findByRole('table', { name: 'Desglose por período y concepto del historial' });

describe('desglose visible al reincorporar', () => {
  it('muestra el detalle real sin desplegar antecedentes y exporta la misma cuenta fresca', async () => {
    mount({ ...member, outstandingBalance: 1 });
    const table = await historyTable();
    expect(table.closest('details')).toBeNull();
    expect(within(table).getByText(/febrero.*2026/i).closest('tr').textContent).toContain('50.000');
    const may = within(table).getByText(/mayo.*2026/i).closest('tr');
    expect(may.textContent).toContain('90.000');
    expect(may.textContent).toMatch(/saldo acumulado/i);
    expect(within(table).getByText(/septiembre.*2026/i).closest('tr').textContent).toContain('60.000');
    expect(table.textContent).toMatch(/recargos/i);
    expect(table.textContent).toContain('20.000');
    expect(screen.getByText(/Saldo Connect:.*500.000/)).toBeTruthy();
    expect(screen.queryByText(/enero.*2026/i)).toBeNull();
    expect(screen.queryByText(/Saldo sin desglose mensual conciliado/)).toBeNull();
    const pdf = screen.getByRole('button', { name: 'Descargar desglose en PDF' });
    await waitFor(() => expect(pdf.disabled).toBe(false));
    fireEvent.click(pdf);
    await waitFor(() => expect(downloadReinstatementDebtPdf).toHaveBeenCalledOnce());
    expect(downloadReinstatementDebtPdf.mock.calls[0][0]).toMatchObject({
      member, breakdown: { balance: 500000, current: { total: 0 }, history: { total: 500000 } },
    });
    expect(wizard.member.outstandingBalance).toBe(500000);
    expect(wizard.member.feeLedgerLines).toHaveLength(1);
    expect(wizard.member.feeLedgerLines[0].pending).toBe(0);
    expect(wizard.member.duesQuote).toBeUndefined();
  });

  it('mantiene visibles los movimientos parciales aunque no sumen el saldo de ficha', async () => {
    repos.getMember.mockResolvedValue({ ...member, outstandingBalance: 100000 });
    repos.getInactiveDebtPlan.mockResolvedValue(null);
    repos.getLilaDeudaAnterior.mockResolvedValue(null);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([
      { id: 'october', memberNumber: member.memberId, date: '2026-10-10', type: 'Cuota social',
        amount: 70000, collected: 0, pending: 70000 },
    ]);
    mount();
    const table = await screen.findByRole('table', { name: 'Movimientos pendientes en Connect' });
    expect(table.textContent).toContain('70.000');
    expect(screen.getByText(/Diferencia entre el saldo actual y estos movimientos/).textContent).toContain('30.000');
  });

  it('muestra y exporta el crédito histórico separado sin presentar una diferencia falsa', async () => {
    const account = { ...member, outstandingBalance: 740000.45 };
    repos.getMember.mockResolvedValue(account);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
    repos.getLilaDeudaAnterior.mockResolvedValue({
      total: 740000.45, capital: 751000, recargos: 24000.45, intereses: 0, sinImputar: -35000, periodos: 16,
    });
    repos.getInactiveDebtPlan.mockResolvedValue({
      ...plan, original_capital: 751000, original_surcharge: 24000.45, credits_applied: 0,
      flags: ['contradictory_category'],
      periods: [
        ['2025-03', 35000], ['2025-04', 41000], ['2025-05', 41000], ['2025-06', 41000],
        ['2025-07', 41000], ['2025-08', 41000], ['2025-09', 41000], ['2025-10', 50000],
        ['2025-11', 50000], ['2025-12', 50000], ['2026-01', 50000], ['2026-02', 50000],
        ['2026-03', 50000], ['2026-04', 50000], ['2026-05', 60000], ['2026-06', 60000],
      ].map(([period, capital]) => ({
        period, capital, blocked: true, complete: false, evidence: 'deudas-mes', lineKind: 'monthly',
      })),
    });
    mount(account);
    const table = await historyTable();
    const credit = within(table).getByText('Crédito histórico incluido en el total').closest('tr');
    expect(within(credit).getAllByRole('cell')[1].textContent).toMatch(/^-\$\s*35\.000,00$/);
    expect(credit.textContent).toContain('ya descontado del total histórico');
    expect(screen.getByText(/Saldo Connect:.*740\.000,45/)).toBeTruthy();
    expect(screen.queryByText(/Diferencia con el total histórico/)).toBeNull();
    expect(screen.queryByText(/La suma del detalle histórico difiere/)).toBeNull();
    expect(screen.getByText(/El total histórico coincide con el saldo actual/)).toBeTruthy();
    const pdf = screen.getByRole('button', { name: 'Descargar desglose en PDF' });
    await waitFor(() => expect(pdf.disabled).toBe(false));
    fireEvent.click(pdf);
    await waitFor(() => expect(downloadReinstatementDebtPdf).toHaveBeenCalledOnce());
    expect(downloadReinstatementDebtPdf.mock.calls[0][0].breakdown.history).toMatchObject({
      credit: 35000, total: 740000.45, documentedTotal: 740000.45,
      rows: expect.arrayContaining([expect.objectContaining({ key: 'history:credit', amount: -35000 })]),
    });
    expect(wizard.member.outstandingBalance).toBe(740000.45);
    expect(wizard.member.duesQuote).toBeUndefined();
  });

  it('el historial de una cuenta saldada no se presenta como deuda nueva ni se envía como cuotas', async () => {
    repos.getMember.mockResolvedValue({ ...member, outstandingBalance: 0 });
    mount();
    await historyTable();
    expect(screen.getByText(/La ficha no tiene deuda actual/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Movimientos pendientes en Connect' })).toBeNull();
    expect(wizard.member.outstandingBalance).toBe(0);
    expect(wizard.member.duesQuote).toBeUndefined();
  });

  it('muestra el error histórico, permite reintentar y evita exportar un detalle incompleto', async () => {
    repos.getInactiveDebtPlan.mockRejectedValueOnce(new Error('No se pudo consultar el historial'));
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo consultar el historial');
    expect(screen.getByRole('button', { name: 'Descargar desglose en PDF' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar desglose' }));
    await waitFor(() => expect(repos.getInactiveDebtPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Descargar desglose en PDF' }).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect((await historyTable()).textContent).toMatch(/febrero/i);
  });

  it('descarta el historial atrasado al seleccionar otra persona', async () => {
    let finishOld;
    repos.getInactiveDebtPlan.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    const other = { ...member, id: '22222222-2222-4222-8222-222222222222', memberId: '204', familyPrincipalNumber: '204',
      name: 'Segunda persona', outstandingBalance: 40000 };
    const { rerender } = mount();
    await waitFor(() => expect(repos.getInactiveDebtPlan).toHaveBeenCalledOnce());
    repos.getMember.mockResolvedValue(other);
    repos.getLilaDeudaAnterior.mockResolvedValue(null);
    repos.getInactiveDebtPlan.mockResolvedValue({ member_id: other.id, member_number: '204', original_capital: 40000,
      periods: [{ period: '2026-11', capital: 40000, lineKind: 'monthly', complete: true }] });
    rerender(<MemberReactivateModal open initialMember={other} onClose={vi.fn()} onCompleted={vi.fn()} />);
    await screen.findByText('Segunda persona');
    await waitFor(() => expect(screen.getByRole('table', { name: 'Desglose por período y concepto del historial' }).textContent).toMatch(/noviembre/i));
    finishOld(plan);
    await waitFor(() => expect(screen.queryByText(/febrero.*2026/i)).toBeNull());
    expect(screen.getByText(/Saldo Connect:.*40.000/)).toBeTruthy();
  });

  it('abre el buscador antes de elegir socio sin acceder a una cuenta indefinida', () => {
    render(<MemberReactivateModal open onClose={vi.fn()} onCompleted={vi.fn()} />);
    expect(screen.getByRole('searchbox')).toBeTruthy();
    expect(repos.getInactiveDebtPlan).not.toHaveBeenCalled();
  });
});
