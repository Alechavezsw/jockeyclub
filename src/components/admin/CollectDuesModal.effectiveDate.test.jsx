// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { recordDuesCollection } from '../../domain/members/memberPayments';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

const session = vi.hoisted(() => ({ auth: { role: 'superadmin' } }));
vi.mock('../../context/AuthContext', async () => ({
  ...await vi.importActual('../../context/AuthContext'),
  useOptionalAuth: () => session.auth,
}));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn() }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));

const member = {
  memberId: 'test-fecha', name: 'Socio de prueba', tier: 'socio_individual', status: 'active',
  outstandingBalance: 40000, unpaidCapital: 40000, nextDueDate: '2026-12-10', paymentHistory: [],
  duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 40000, capitalOpen: 40000, lateBase: 40000 }],
};
const plans = [{ id: 'mastercard-6', label: 'Mastercard 6 cuotas', active: true, installments: 6,
  financingMode: 'issuer_keeps', allowOperatorOverride: true }];
const formatCurrency = (value) => `$ ${Number(value).toLocaleString('es-AR')}`;

function openCollection(account = member) {
  const onConfirm = vi.fn(async (payload) => recordDuesCollection(account, { ...payload, paymentPlans: plans }));
  render(<CollectDuesModal member={account} paymentPlans={plans} onClose={() => {}}
    onConfirm={onConfirm} formatCurrency={formatCurrency} />);
  return onConfirm;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-10T23:30:00-03:00'));
  session.auth = { role: 'superadmin' };
  setRuntimeTierCatalog([{ id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000 }]);
});
afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
  vi.useRealTimers();
});

describe('Fecha efectiva y entrega del comprobante', () => {
  it('conserva hoy en Argentina y el envío activado por defecto', async () => {
    const onConfirm = openCollection();
    expect(screen.getByLabelText('Fecha efectiva del pago').value).toBe('2026-12-10');
    expect(screen.getByRole('checkbox', { name: 'Enviar comprobante al socio' }).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Acreditar efectivo' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      paidAt: '2026-12-10', deliverReceipt: true,
    });
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment).toMatchObject({
      date: '2026-12-10', paidAt: '2026-12-10', time: '23:30',
      createdAt: '2026-12-11T02:30:00.000Z', amount: 40000, surcharge: 0,
    });
  });

  it('exige motivo y conserva fecha, financiación y opt-out en el pago mixto', async () => {
    const onConfirm = openCollection();
    fireEvent.change(screen.getByLabelText('Fecha efectiva del pago'), { target: { value: '2026-12-09' } });
    fireEvent.click(screen.getByRole('button', { name: 'Acreditar efectivo' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/motivo.*8 caracteres/i);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Motivo de la fecha anterior'), {
      target: { value: '  Cobro recibido ayer, registrado por Administración  ' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enviar comprobante al socio' }));
    fireEvent.click(screen.getByRole('radio', { name: /Mixto/i }));
    const pos = within(screen.getByRole('group', { name: 'Pago 2' }));
    fireEvent.change(pos.getByLabelText(/^Medio$/), { target: { value: 'tarjeta' } });
    fireEvent.change(pos.getByLabelText(/^Fijo$/), { target: { value: '2000' } });
    fireEvent.click(pos.getByRole('button', { name: /A mano/i }));
    fireEvent.change(pos.getAllByLabelText(/^Importe$/)[1], { target: { value: '22000' } });
    fireEvent.change(pos.getByLabelText(/Referencia/), { target: { value: 'RECIBO-PRUEBA' } });
    fireEvent.click(pos.getByRole('checkbox', { name: /Confirmo total cupón POS del tramo/i }));
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      paidAt: '2026-12-09',
      paidAtReason: 'Cobro recibido ayer, registrado por Administración',
      deliverReceipt: false,
    });
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment.date).toBe('2026-12-09');
    expect(result.payment.paidAt).toBe('2026-12-09');
    expect(result.payment.time).toBe('');
    expect(result.journalEntry.date).toBe('2026-12-09');
    expect(result.payment.createdAt).toBe('2026-12-11T02:30:00.000Z');
    expect(result.payment.amount).toBe(40000);
    expect(result.payment.paymentSplits.map(row => row.amount)).toEqual([20000, 20000]);
    expect(result.payment.paymentSplits[1].voucherAmount).toBe(22000);
  });

  it.each(['cashier', 'admin'])('no permite antedatar al rol %s', async (role) => {
    session.auth = { role };
    const onConfirm = openCollection();
    const date = screen.getByLabelText('Fecha efectiva del pago');
    expect(date.disabled).toBe(true);
    // La validación de envío también protege un cambio programático del campo.
    fireEvent.change(date, { target: { value: '2026-12-09' } });
    fireEvent.click(screen.getByRole('button', { name: 'Acreditar efectivo' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Superadministración o Contaduría/i);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('cotiza $368.000 a tarifa vigente y permite acreditar el mixto parcial de $332.000', async () => {
    const periods = [['03', 30000], ['04', 30000], ['05', 36000], ['06', 36000], ['07', 36000],
      ['08', 36000], ['10', 40000], ['11', 40000], ['12', 40000]]
      .map(([month, capital]) => ({ dueOn: `2026-${month}-10`, capital, lateBase: month < '10' ? 0 : capital }));
    const account = { ...member, outstandingBalance: 389600, unpaidCapital: 324000, unpaidSurcharges: 19600,
      nextDueDate: null, duesOpenPeriods: periods, currentAccountAsOf: '2026-11-05',
      feeLedgerLines: [
        ...periods.map(({ dueOn, capital }) => ({ date: dueOn, type: 'Cuota (SOCIO INDIVIDUAL)',
          amount: capital, pending: capital, collected: 0 })),
        { type: 'AJUSTE ADMINISTRATIVO', source: 'connect_admin_reconciliation_20261123',
          amount: 65600, pending: 65600, collected: 0 },
      ] };
    const onConfirm = openCollection(account);
    expect(screen.getAllByText(formatCurrency(368000)).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText('Fecha efectiva del pago'), { target: { value: '2026-12-09' } });
    fireEvent.change(screen.getByLabelText('Motivo de la fecha anterior'), { target: { value: 'Cobro recibido el día anterior' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enviar comprobante al socio' }));
    fireEvent.click(screen.getByRole('radio', { name: /Mixto/i }));
    fireEvent.change(screen.getByLabelText(/Importe del cobro mixto/), { target: { value: '332000' } });
    expect(screen.getByText(/Quedarán \$ 36.000 pendientes/)).toBeTruthy();
    const cash = within(screen.getByRole('group', { name: 'Pago 1' }));
    const pos = within(screen.getByRole('group', { name: 'Pago 2' }));
    fireEvent.change(cash.getByLabelText(/^Importe$/), { target: { value: '32000' } });
    fireEvent.change(pos.getByLabelText(/^Medio$/), { target: { value: 'tarjeta' } });
    fireEvent.change(pos.getByLabelText(/^Importe$/), { target: { value: '300000' } });
    fireEvent.change(cash.getByLabelText('Capital del tramo'), { target: { value: '32000' } });
    fireEvent.change(cash.getByLabelText('Mora del tramo'), { target: { value: '0' } });
    fireEvent.change(pos.getByLabelText('Capital del tramo'), { target: { value: '292000' } });
    fireEvent.change(pos.getByLabelText('Mora del tramo'), { target: { value: '8000' } });
    fireEvent.change(pos.getByLabelText(/^Fijo$/), { target: { value: '54750' } });
    fireEvent.click(pos.getByRole('button', { name: /A mano/i }));
    fireEvent.change(pos.getAllByLabelText(/^Importe$/)[1], { target: { value: '354750' } });
    fireEvent.change(pos.getByLabelText(/Referencia/), { target: { value: 'Registro administrativo de prueba' } });
    fireEvent.click(pos.getByRole('checkbox', { name: /Confirmo total cupón POS del tramo/i }));
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      amount: 332000, chargeScope: 'social', paidAt: '2026-12-09', deliverReceipt: false,
      periodDueOns: periods.map(row => row.dueOn),
    });
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment).toMatchObject({ amount: 332000, quota: 324000, surcharge: 8000,
      date: '2026-12-09', paidAt: '2026-12-09', time: '' });
    expect(result.payment.paymentSplits[1]).toMatchObject({ amount: 300000, capitalAmount: 292000,
      surchargeAmount: 8000, voucherAmount: 354750, cardFinancing: { financingAmount: 54750 } });
    expect(result.journalEntry.date).toBe('2026-12-09');
    expect(result.payment.imputations.at(-1)).toMatchObject({
      dueOn: '2026-12-10', capital: 4000, surcharge: 0, capitalOpen: 36000,
    });
    expect(result.payment.balanceRemaining).toBe(36000);
    expect(account.feeLedgerLines.at(-1).pending).toBe(65600);
  });

  it('actualiza la asignación al reducir un mixto hasta un mes anterior a octubre sin mora', async () => {
    const periods = [{ dueOn: '2026-08-10', capital: 40000, lateBase: 0 },
      { dueOn: '2026-10-10', capital: 40000, lateBase: 40000 }];
    const account = { ...member, outstandingBalance: 80000, unpaidCapital: 80000,
      duesOpenPeriods: periods, nextDueDate: '2026-08-10',
      feeLedgerLines: periods.map(({ dueOn, capital }) => ({ date: dueOn,
        type: 'Cuota (SOCIO INDIVIDUAL)', amount: capital, pending: capital, collected: 0 })) };
    const onConfirm = openCollection(account);
    fireEvent.click(screen.getByRole('radio', { name: /Mixto/i }));
    const cash = within(screen.getByRole('group', { name: 'Pago 1' }));
    const pos = within(screen.getByRole('group', { name: 'Pago 2' }));
    fireEvent.change(pos.getByLabelText(/^Medio$/), { target: { value: 'tarjeta' } });
    expect(pos.getByLabelText('Mora del tramo').value).toBe('4000');
    fireEvent.change(screen.getByLabelText(/Importe del cobro mixto/), { target: { value: '30000' } });
    // Las filas todavía suman $84.000, pero la mora se recalcula al cambiar el objetivo.
    expect(pos.getByLabelText(/^Importe$/).value).toBe('42000');
    expect(pos.getByLabelText('Mora del tramo').value).toBe('0');
    fireEvent.change(cash.getByLabelText(/^Importe$/), { target: { value: '10000' } });
    fireEvent.change(pos.getByLabelText(/^Importe$/), { target: { value: '20000' } });
    fireEvent.click(pos.getByRole('button', { name: /A mano/i }));
    fireEvent.change(pos.getByLabelText(/Referencia/), { target: { value: 'Pago parcial de prueba' } });
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment).toMatchObject({ amount: 30000, quota: 30000, surcharge: 0 });
    expect(result.payment.imputations).toEqual([expect.objectContaining({
      dueOn: '2026-08-10', capital: 30000, surcharge: 0, capitalOpen: 10000,
    })]);
  });

  it('reconoce Contaduría entre los roles adicionales y recalcula con la fecha elegida', async () => {
    session.auth = { role: 'cashier', roles: [{ roleKey: 'accountant' }] };
    vi.setSystemTime(new Date('2026-12-11T13:30:00-03:00'));
    const onConfirm = openCollection();
    expect(screen.getByLabelText('Fecha efectiva del pago').disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Fecha efectiva del pago'), { target: { value: '2026-12-09' } });
    fireEvent.change(screen.getByLabelText('Motivo de la fecha anterior'), { target: { value: 'Cobro recibido antes del vencimiento' } });
    fireEvent.click(screen.getByRole('button', { name: 'Acreditar efectivo' }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment.amount).toBe(40000);
    expect(result.payment.surcharge).toBe(0);
  });
});
