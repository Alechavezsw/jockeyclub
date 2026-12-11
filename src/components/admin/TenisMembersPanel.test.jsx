// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ ledger: vi.fn(), accounts: vi.fn(), enroll: vi.fn(), download: vi.fn(), record: vi.fn(), persist: vi.fn(), set: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  listTennisMemberAccounts: mocks.accounts,
  enrollTennisMember: mocks.enroll,
} }));
vi.mock('../../hooks/useMemberDataRevision', () => ({ useMemberDataRevision: () => 0 }));
vi.mock('../../hooks/useMemberDirectorySearch', () => ({ useMemberDirectorySearch: () => ({ rows: [], busy: false, error: '' }) }));
vi.mock('../../domain/members/exportPaymentReceiptPdf', () => ({ downloadPaymentReceiptPdf: mocks.download }));
vi.mock('../../domain/members/memberPayments', () => ({ recordTennisAbonoCollection: mocks.record, persistDuesCollection: mocks.persist }));
vi.mock('../../domain/payments/deliverPaymentReceipt', () => ({ deliverPaymentReceipt: vi.fn() }));
vi.mock('../erp/CollectReceiptActionsBanner', () => ({ default: () => null }));
vi.mock('./CollectDuesModal', () => ({ default: ({ member, chargeScope }) => <div data-testid="collection" data-number={member.memberId} data-scope={chargeScope} /> }));

import TenisMembersPanel from './TenisMembersPanel';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

const catalog = [{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, isActive: true }, { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, isActive: true }];
const fmt = value => `$ ${Number(value).toLocaleString('es-AR')}`;
const person = (extra = {}) => ({ id: '11111111-1111-4111-8111-111111111111', memberId: '7001', name: 'Socio de prueba', status: 'active', tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL', 'ABONO TENIS'], paymentHistory: [], ...extra });
const fee = (memberNumber = '7001', pending = 12000) => ({ id: `tennis-${memberNumber}`, memberNumber, type: 'Cuota (ABONO TENIS)', date: '2026-12-01', amount: 12000, collected: 12000 - pending, pending });
const view = (members, props = {}) => <TenisMembersPanel members={members} formatCurrency={fmt} tierCatalog={catalog} setMembers={mocks.set} {...props} />;

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
  setRuntimeTierCatalog(catalog);
  mocks.ledger.mockResolvedValue([fee()]);
  mocks.accounts.mockImplementation(async () => {
    const lines = await mocks.ledger();
    const numbers = [...new Set(lines.map(line => line.memberNumber))];
    return numbers.map(memberNumber => ({ memberNumber, tennisBillingOwner: null, feeLedgerLines: lines.filter(line => line.memberNumber === memberNumber) }));
  });
  mocks.download.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); setRuntimeTierCatalog(null); vi.useRealTimers(); });

describe('escritorio de tenis', () => {
  it('un libro vacío confirmado reemplaza el saldo viejo de la ficha', async () => {
    mocks.accounts.mockResolvedValue([{ memberNumber: '7001', tennisBillingOwner: null, feeLedgerLines: [] }]);
    render(view([person({ feeLedgerLines: [fee()] })]));
    expect(await screen.findByText('Al día')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Cobrar/i })).toBeNull();
    expect(within(screen.getByText('Socio de prueba').closest('tr')).getByText('$ 0')).toBeTruthy();
  });

  it('un padrón vacío confirmado no conserva inscripciones de la caché', async () => {
    mocks.accounts.mockResolvedValue([]);
    render(view([person({ feeLedgerLines: [fee()] })]));
    await waitFor(() => expect(screen.queryByText('Socio de prueba')).toBeNull());
    expect(screen.queryByText('Al día')).toBeNull();
    expect(screen.queryByRole('button', { name: /Cobrar/i })).toBeNull();
  });

  it('un error de lectura queda sin verificar y permite reintentar', async () => {
    mocks.accounts.mockRejectedValueOnce(new Error('Conexión interrumpida'))
      .mockResolvedValueOnce([{ memberNumber: '7001', tennisBillingOwner: null, feeLedgerLines: [] }]);
    render(view([person({ feeLedgerLines: [fee()] })]));
    expect((await screen.findByRole('alert')).textContent).toContain('Conexión interrumpida');
    expect(screen.getByText('Sin verificar')).toBeTruthy();
    expect(screen.queryByText('Al día')).toBeNull();
    expect(screen.queryByRole('button', { name: /Cobrar/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Al día')).toBeTruthy();
  });

  it('cobra al integrante dueño de su abono sin llevarlo a la cuenta social del titular', async () => {
    const principal = person({ id: '22222222-2222-4222-8222-222222222222', memberId: '7000', name: 'Titular de prueba', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'] });
    const child = person({ familyPrincipalNumber: '7000', tier: 'familiar', tennisBillingOwner: 'member' });
    mocks.ledger.mockResolvedValue([fee('7001')]);
    render(view([principal, child]));
    fireEvent.click(await screen.findByRole('button', { name: /Cobrar/i }));
    expect(screen.getByTestId('collection').dataset).toMatchObject({ number: '7001', scope: 'abono_tenis' });
  });

  it('conserva la cuenta real del titular cuando el abono antiguo está liquidado allí', async () => {
    const principal = person({ id: '22222222-2222-4222-8222-222222222222', memberId: '7000', name: 'Titular de prueba', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'] });
    const child = person({ familyPrincipalNumber: '7000', tier: 'familiar' });
    mocks.accounts.mockResolvedValue([
      { memberNumber: '7000', tennisBillingOwner: null, feeLedgerLines: [fee('7000')] },
      { memberNumber: '7001', tennisBillingOwner: null, feeLedgerLines: [] },
    ]);
    render(view([principal, child]));
    await screen.findAllByRole('button', { name: /Cobrar/i });
    fireEvent.click(within(screen.getByText('Socio de prueba').closest('tr')).getByRole('button', { name: /Cobrar/i }));
    expect(screen.getByTestId('collection').dataset.number).toBe('7000');
  });

  it('incluye un socio sin categoría de tenis cuando el padrón remoto trae su cargo real', async () => {
    render(view([person({ cuotaCategories: ['SOCIO INDIVIDUAL'] })]));
    fireEvent.click(await screen.findByRole('button', { name: /Cobrar/i }));
    expect(screen.getByTestId('collection').dataset.number).toBe('7001');
    expect(mocks.ledger).toHaveBeenCalledTimes(1);
  });

  it('un dueño nulo confirmado por el servidor reemplaza una marca personal vieja', async () => {
    const principal = person({ id: '22222222-2222-4222-8222-222222222222', memberId: '7000', name: 'Titular de prueba', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'] });
    const child = person({ familyPrincipalNumber: '7000', tier: 'familiar', tennisBillingOwner: 'member', meta: { tennisBillingOwner: 'member' } });
    mocks.accounts.mockResolvedValue([
      { memberNumber: '7000', tennisBillingOwner: null, feeLedgerLines: [fee('7000')] },
      { memberNumber: '7001', tennisBillingOwner: null, feeLedgerLines: [] },
    ]);
    render(view([principal, child]));
    await screen.findAllByRole('button', { name: /Cobrar/i });
    fireEvent.click(within(screen.getByText('Socio de prueba').closest('tr')).getByRole('button', { name: /Cobrar/i }));
    expect(screen.getByTestId('collection').dataset.number).toBe('7000');
  });

  it('descarga el recibo único cuando el pago incluye cuota social y tenis', async () => {
    const payment = { id: 'combined-one', date: '2026-12-11', amount: 52000, chargeScope: 'all', socialAmount: 40000, tennisAmount: 12000 };
    mocks.ledger.mockResolvedValue([fee('7001', 0)]);
    render(view([person({ paymentHistory: [payment] })]));
    fireEvent.click(await screen.findByRole('button', { name: 'Descargar recibo de Socio de prueba' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(expect.objectContaining({ payment })));
  });

  it('solo quien administra socios puede agregar un abono', () => {
    render(view([person()], { canEnroll: false, onCreateMember: vi.fn() }));
    expect(screen.queryByRole('button', { name: 'Agregar a tenis' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nuevo socio' })).toBeNull();
  });

  it('cierra el alta de tenis al abrir el registro existente de un socio nuevo', () => {
    const onCreateMember = vi.fn();
    render(view([person()], { canEnroll: true, onCreateMember }));
    fireEvent.click(screen.getByRole('button', { name: 'Agregar a tenis' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Nuevo socio' }));
    expect(onCreateMember).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirma una sola alta, integra la ficha del servidor y muestra el mes pendiente', async () => {
    const before = person({ cuotaCategories: ['SOCIO INDIVIDUAL'], paymentHistory: [{ id: 'previous-payment' }] });
    const after = person({ tennisBillingOwner: 'member', feeLedgerLines: [fee()], outstandingBalance: 12000 });
    delete after.paymentHistory;
    let finish;
    mocks.enroll.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    function Harness() {
      const [members, setMembers] = useState([before]);
      return view(members, { canEnroll: true, setMembers: (update, options) => { mocks.set(update, options); setMembers(update); } });
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Agregar a tenis' }));
    fireEvent.change(screen.getByLabelText('Nombre, DNI o número de socio'), { target: { value: '7001' } });
    fireEvent.click(screen.getByRole('button', { name: /Socio de prueba.*7001/ }));
    const confirm = screen.getByRole('button', { name: 'Confirmar alta en tenis' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mocks.enroll).toHaveBeenCalledTimes(1);
    expect(mocks.enroll).toHaveBeenCalledWith({ memberDbId: before.id, idempotencyKey: expect.stringContaining(`tennis-enrollment:${before.id}:`) });
    await act(async () => finish({ member: after, createdCharge: true, alreadyEnrolled: false, amount: 12000 }));
    expect(await screen.findByText(/agregado a tenis.*12\.000 pendientes/)).toBeTruthy();
    expect(mocks.set.mock.calls[0][1]).toEqual({ alreadyPersisted: true });
    expect(await screen.findByRole('button', { name: /Cobrar/i })).toBeTruthy();
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
