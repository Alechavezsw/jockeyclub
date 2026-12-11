// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CuotasPanel from './CuotasPanel';

const { auth, api, legacyNote, correctionFailure } = vi.hoisted(() => ({
  auth: { user: { id: 'operator', role: 'superadmin' } },
  api: { getMemberByNumber: vi.fn(), getMemberFinancialSnapshot: vi.fn() },
  legacyNote: vi.fn(),
  correctionFailure: vi.fn(),
}));

vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../data/bootstrap', () => ({ repos: api }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/repos', () => ({
  notaAjusteCuota: legacyNote, requestDuesPaymentVoids: vi.fn(), sendImportReceiptsBatch: vi.fn(),
  listGroupAccountLedger: vi.fn(), listMemberAccountSupport: vi.fn(),
}));
vi.mock('../SnapshotGate', () => ({ default: ({ children }) => children }));
vi.mock('../../hooks/useMemberDataRevision', () => ({ useMemberDataRevision: () => 0 }));
vi.mock('../admin/DuesDueBanner', () => ({ default: ({ afterCollect }) => afterCollect?.({}) || null }));
vi.mock('../admin/CollectDuesDeskFlow', () => ({ default: ({ afterCollect }) => afterCollect?.({}) || null }));
vi.mock('../admin/MemberDuesCorrectionModal', () => ({
  default: ({ member, onApplied, onClose }) => (
    <div role="dialog" aria-label="Corrección integrada">
      <span>{member.memberId}</span>
      <button onClick={() => onApplied({ applied: true, state: { member: { ...member, outstandingBalance: 0 } } }).catch(correctionFailure)}>Confirmar corrección de prueba</button>
      <button onClick={onClose}>Cerrar corrección de prueba</button>
    </div>
  ),
}));

const member = {
  id: '40000000-0000-4000-8000-000000000003', memberId: '99103', name: 'Cuenta de prueba',
  status: 'active', tier: 'socio_familiar', outstandingBalance: 120000,
};
const period = { id: 'fee-2026-12', month: 12, year: 2026, status: 'processed', amount: 120000, pack: { charges: [] }, lines: [] };

function open(props = {}) {
  return render(<MemoryRouter><CuotasPanel members={[member]} feePeriods={[period]} {...props} /></MemoryRouter>);
}
async function openNoteSelector() {
  fireEvent.click(screen.getByRole('button', { name: /^Cuotas de 2026/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Corregir deuda de un socio' }));
  fireEvent.change(screen.getByLabelText('Número de socio'), { target: { value: member.memberId } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar cuenta' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.user = { id: 'operator', role: 'superadmin' };
  api.getMemberByNumber.mockResolvedValue(member);
  api.getMemberFinancialSnapshot.mockResolvedValue({ ...member, outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [], settledSocialDueOns: ['2026-12-10'] });
});
afterEach(cleanup);

describe('Cuotas comparte la operación de corrección', () => {
  it('muestra qué cuentas quedaron omitidas al confirmar una liquidación', () => {
    open({ feePeriods: [{ ...period, pack: { promotionId: 'confirmation', promotionSkipped: [
      { memberNumber: '99101', tierId: 'socio_familiar', reason: 'needs_reconciliation' },
      { memberNumber: '99102', tierId: 'socio_familiar', reason: 'plan_paid' },
    ], history: [{ type: 'processed_atomic', at: '2026-12-11T15:00:00Z', amount: 0 }] } }] });
    fireEvent.click(screen.getByRole('button', { name: /^Cuotas de 2026/ }));
    const history = screen.getAllByRole('button', { name: 'Historial' })
      .find(button => button.closest('tr')?.textContent.includes('Diciembre'));
    expect(history.closest('tr').querySelector('[aria-label="Reabrir liquidación"]')?.disabled).toBe(true);
    fireEvent.click(history);
    expect(screen.getByText('Cargos omitidos al procesar')).toBeTruthy();
    expect(screen.getByText(/Socio 99101: Requiere conciliación/)).toBeTruthy();
    expect(screen.getByText(/Socio 99102: Cuota del plan ya pagada/)).toBeTruthy();
  });

  it('un fallo al releer no mezcla una respuesta parcial ni vacía los pagos del padrón', async () => {
    const setMembers = vi.fn();
    api.getMemberFinancialSnapshot.mockRejectedValueOnce(new Error('Lectura interrumpida'));
    open({ initialView: 'balances', setMembers });
    fireEvent.click(screen.getByRole('button', { name: `Corregir deuda de ${member.name}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar corrección de prueba' }));
    await waitFor(() => expect(correctionFailure).toHaveBeenCalledOnce());
    expect(setMembers).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Corrección integrada' })).toBeTruthy();
  });

  it('confirma desde Saldos, vuelve a leer y actualiza el estado como ya persistido', async () => {
    const setMembers = vi.fn();
    const localEntry = vi.fn();
    open({ initialView: 'balances', setMembers, onUpsertMemberAccountEntry: localEntry });
    fireEvent.click(screen.getByRole('button', { name: `Corregir deuda de ${member.name}` }));
    expect(setMembers).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar corrección de prueba' }));
    await waitFor(() => expect(setMembers).toHaveBeenCalledOnce());
    expect(api.getMemberFinancialSnapshot).toHaveBeenCalledExactlyOnceWith(member.id);
    const [update, options] = setMembers.mock.calls[0];
    expect(options).toEqual({ alreadyPersisted: true });
    expect(update([member])[0]).toMatchObject({ outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [], settledSocialDueOns: ['2026-12-10'] });
    expect(localEntry).not.toHaveBeenCalled();
    expect(legacyNote).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Corrección integrada' })).toBeNull();
  });

  it.each([{ role: 'cashier' }, { role: 'accountant', balancesOnly: true }])('respeta el rol y la vista de consulta: %j', ({ role, balancesOnly }) => {
    auth.user = { id: 'operator', role };
    open({ initialView: 'balances', balancesOnly });
    expect(screen.queryByRole('button', { name: /Corregir deuda/ })).toBeNull();
  });

  it('la antigua nota abre la misma revisión completa sin mover un saldo aislado', async () => {
    const setMembers = vi.fn();
    open({ setMembers });
    await openNoteSelector();
    await screen.findByRole('dialog', { name: 'Corrección integrada' });
    expect(api.getMemberByNumber).toHaveBeenCalledExactlyOnceWith(member.memberId);
    expect(setMembers).not.toHaveBeenCalled();
    expect(legacyNote).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Registrar nota' })).toBeNull();
  });

  it.each([
    { found: null, error: /No se encontró el socio/ },
    { found: { ...member, familyPrincipalNumber: '99100' }, error: /cuenta del titular/ },
  ])('no abre una corrección sin identificar una cuenta propia: %j', async ({ found, error }) => {
    api.getMemberByNumber.mockResolvedValue(found);
    open();
    await openNoteSelector();
    expect((await screen.findByRole('alert')).textContent).toMatch(error);
    expect(screen.queryByRole('dialog', { name: 'Corrección integrada' })).toBeNull();
    expect(legacyNote).not.toHaveBeenCalled();
  });
});
