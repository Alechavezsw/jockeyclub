// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { repos } from '../../data/bootstrap';
import SubscriptionsPanel from './SubscriptionsPanel';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  listDuesSubscriptions: vi.fn(), inspectDuesSubscriptions: vi.fn(), reconcileDuesSubscriptions: vi.fn(),
  prepareDuesSubscription: vi.fn(),
} }));
const initial = {
  adhesions: [{ id: 'adhesion-1', member_id: 'member-1', status: 'pending', amount: 70000, preapproval_id: 'remote-1', created_at: '2026-11-25' }],
  charges: [],
  members: [{ id: 'member-1', member_number: '99990001', full_name: 'Socia de prueba', tier: 'socio_familiar' }],
};
const inspected = (overrides = {}) => ({
  ok: true, mode: 'inspect', inspectedAt: '2026-12-11T12:00:00Z', period: '2026-12',
  results: [{ intentId: 'adhesion-1', localStatus: 'pending', remoteStatus: 'authorized', remoteAmount: 70000, billingDay: 10, nextPaymentDate: '2027-01-10T12:00:00Z', monthCovered: false, errors: [], charges: [{ authorizedPaymentId: 'invoice-1', paymentId: 'payment-1', status: 'approved', amount: 70000, debitDate: '2026-12-10', applied: false }], ...overrides }],
});
beforeEach(() => {
  repos.listDuesSubscriptions.mockResolvedValue(initial);
  repos.inspectDuesSubscriptions.mockResolvedValue(inspected());
  repos.reconcileDuesSubscriptions.mockResolvedValue({ ok: true, mode: 'reconcile', results: [{ intentId: 'adhesion-1', charges: [{ applied: true }] }] });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('operación de suscripciones', () => {
  it('carga la base sin consultar ni conciliar automáticamente y separa las dos acciones', async () => {
    render(<SubscriptionsPanel />);
    await screen.findByText('Socia de prueba');
    expect(repos.inspectDuesSubscriptions).not.toHaveBeenCalled();
    expect(repos.reconcileDuesSubscriptions).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Conciliar pagos' }).disabled).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Consultar Mercado Pago', exact: true }));
    await screen.findByText('Estado confirmado por MP');
    expect(repos.inspectDuesSubscriptions).toHaveBeenCalledWith({ intentIds: undefined });
    expect(repos.reconcileDuesSubscriptions).not.toHaveBeenCalled();
    expect(screen.getByText('Aprobado en MP · falta registrar')).toBeTruthy();
    expect(screen.getByText('Pendiente en Connect')).toBeTruthy();
    expect(screen.getByText('10/01/2027')).toBeTruthy();

    repos.inspectDuesSubscriptions.mockResolvedValue(inspected({ localStatus: 'authorized', monthCovered: true, charges: [{ authorizedPaymentId: 'invoice-1', paymentId: 'payment-1', status: 'approved', amount: 70000, applied: true, appliedAt: '2026-12-11T12:01:00Z' }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Conciliar pagos (1)' }));
    await screen.findByText('Cubierta en Connect');
    expect(repos.reconcileDuesSubscriptions).toHaveBeenCalledExactlyOnceWith({ intentIds: ['adhesion-1'] });
    expect(repos.listDuesSubscriptions).toHaveBeenCalledTimes(2);
    expect(screen.getByText('Registrado en Connect')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Conciliar pagos' }).disabled).toBe(true);
  });

  it('muestra un error de consulta sin presentarlo como falta de autorización ni habilitar conciliación', async () => {
    repos.inspectDuesSubscriptions.mockResolvedValue(inspected({ remoteStatus: null, nextPaymentDate: null, monthCovered: null, charges: [], errors: ['Mercado Pago no respondió'] }));
    render(<SubscriptionsPanel />);
    await screen.findByText('Socia de prueba');
    fireEvent.click(screen.getByRole('button', { name: 'Consultar Mercado Pago', exact: true }));
    await screen.findByText('Mercado Pago no respondió');
    expect(screen.queryByText('Falta completar adhesión')).toBeNull();
    expect(screen.queryByText('Estado confirmado por MP')).toBeNull();
    expect(screen.getByRole('button', { name: 'Conciliar pagos' }).disabled).toBe(true);
    expect(repos.reconcileDuesSubscriptions).not.toHaveBeenCalled();
  });

  it('conserva las adhesiones anteriores y permite consultar una sin actuar sobre el resto', async () => {
    repos.listDuesSubscriptions.mockResolvedValue({ ...initial, adhesions: [...initial.adhesions, { ...initial.adhesions[0], id: 'adhesion-anterior', status: 'cancelled', created_at: '2026-10-10', preapproval_id: 'remote-old' }] });
    render(<SubscriptionsPanel />);
    await waitFor(() => expect(screen.getAllByText('Socia de prueba')).toHaveLength(2));
    expect(screen.getAllByText('2 adhesiones en el historial')).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Consultar Mercado Pago de Socia de prueba' })[0]);
    await screen.findByText('Estado confirmado por MP');
    expect(repos.inspectDuesSubscriptions).toHaveBeenCalledWith({ intentIds: ['adhesion-1'] });
    expect(repos.reconcileDuesSubscriptions).not.toHaveBeenCalled();
  });

  it('prepara el enlace sólo tras confirmar el correo y deja la adhesión pendiente sin abrir ni copiar automáticamente', async () => {
    const clipboard = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: clipboard } });
    const opener = vi.spyOn(window, 'open').mockImplementation(() => null);
    repos.listDuesSubscriptions.mockResolvedValue({ ...initial, adhesions: [{ ...initial.adhesions[0], preapproval_id: null, payer_email: 'pagador@example.com' }] });
    repos.inspectDuesSubscriptions.mockResolvedValue(inspected({ remoteStatus: null, nextPaymentDate: null, monthCovered: false, charges: [] }));
    repos.prepareDuesSubscription.mockResolvedValue({ id: 'new-adhesion', status: 'pending', amount: 70000, payerEmail: 'pagador@example.com', initPoint: 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=new-1' });
    render(<SubscriptionsPanel />);
    await screen.findByText('Socia de prueba');
    expect(screen.queryByRole('button', { name: 'Preparar enlace', exact: true })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Consultar Mercado Pago', exact: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Preparar enlace', exact: true }));
    const dialog = within(screen.getByRole('dialog', { name: 'Preparar enlace de adhesión' }));
    expect(dialog.getByRole('textbox', { name: 'Correo de Mercado Pago' }).value).toBe('pagador@example.com');
    expect(repos.prepareDuesSubscription).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Preparar enlace', exact: true }));
    await screen.findByText('Adhesión pendiente de autorización.');
    expect(repos.prepareDuesSubscription).toHaveBeenCalledExactlyOnceWith({ intentId: 'adhesion-1', payerEmail: 'pagador@example.com' });
    expect(clipboard).not.toHaveBeenCalled();
    expect(opener).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Enlace preparado' })).getByRole('button', { name: 'Copiar enlace', exact: true }));
    await screen.findByRole('button', { name: 'Copiado' });
    expect(clipboard).toHaveBeenCalledWith('https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=new-1');
    opener.mockRestore();
  });

  it('no ofrece activar ni copiar enlaces cuando la cuota del mes ya está cubierta', async () => {
    repos.listDuesSubscriptions.mockResolvedValue({ ...initial, adhesions: [{ ...initial.adhesions[0], init_point: 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=remote-1' }] });
    repos.inspectDuesSubscriptions.mockResolvedValue(inspected({ remoteStatus: 'pending', nextPaymentDate: '2026-11-25', monthCovered: true, charges: [] }));
    render(<SubscriptionsPanel />);
    await screen.findByText('Socia de prueba');
    fireEvent.click(screen.getByRole('button', { name: 'Consultar Mercado Pago', exact: true }));
    await screen.findByText('Cuota del mes cubierta. Revisar la fecha de inicio antes de activar la adhesión.');
    expect(screen.queryByRole('button', { name: 'Preparar enlace', exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copiar enlace', exact: true })).toBeNull();
    expect(screen.queryByText('25/11/2026')).toBeNull();
    expect(repos.prepareDuesSubscription).not.toHaveBeenCalled();
  });
});
