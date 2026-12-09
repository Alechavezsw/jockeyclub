// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { recordDuesCollection } from '../../domain/members/memberPayments';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn(async () => null) }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));

const plans = [
  { id: 'visa-12', label: 'Visa 12 cuotas', active: true, installments: 12,
    financingMode: 'issuer_keeps', allowOperatorOverride: true },
  { id: 'visa-3', label: 'Visa 3 cuotas', active: true, installments: 3,
    financingMode: 'issuer_keeps', financingFixed: 1200, allowOperatorOverride: true },
];
const member = {
  memberId: 'test-mixto-ui', name: 'Socio de prueba', tier: 'socio_familiar', status: 'active',
  outstandingBalance: 70000, unpaidCapital: 70000, nextDueDate: '2026-12-10', paymentHistory: [],
  duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 70000, capitalOpen: 70000, lateBase: 70000 }],
};
const fmt = (value) => `$ ${Number(value).toLocaleString('es-AR')}`;
const confirmationName = /Confirmo total cupón POS del tramo/i;
const paymentLine = (index) => within(screen.getByRole('group', { name: `Pago ${index + 1}` }));

function openCollection({ mixed = true } = {}) {
  const onConfirm = vi.fn(async (payload) => recordDuesCollection(member, { ...payload, paymentPlans: plans }));
  render(<CollectDuesModal member={member} paymentPlans={plans} onClose={() => {}}
    onConfirm={onConfirm} formatCurrency={fmt} />);
  fireEvent.click(screen.getByRole('radio', { name: mixed ? /Mixto/i : /Pago POS/i }));
  if (mixed) fireEvent.change(screen.getAllByLabelText(/^Medio$/i)[1], { target: { value: 'tarjeta' } });
  return onConfirm;
}

function fillMixedReceipt(index, amount) {
  const line = paymentLine(index);
  fireEvent.click(line.getByRole('button', { name: /A mano/i }));
  fireEvent.change(line.getAllByLabelText(/^Importe$/i)[1], { target: { value: String(amount) } });
  fireEvent.change(line.getByLabelText(/Referencia/i), { target: { value: `AUDIT-MIX-${index + 1}` } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T13:30:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 }]);
});

afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
  vi.useRealTimers();
});

describe('Caja mixta: errores y confirmación POS por tramo', () => {
  it('muestra la diferencia del cupón, no acredita y permite corregirla sin salir', async () => {
    const onConfirm = openCollection();
    fillMixedReceipt(1, 1);
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Pago 2.*no coincide/i);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(paymentLine(1).getAllByLabelText(/^Importe$/i)[1], { target: { value: '35000' } });
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment.amount).toBe(70000);
    expect(result.payment.paymentSplits.map(row => row.amount)).toEqual([35000, 35000]);
    expect(result.member.outstandingBalance).toBe(0);
  });

  it.each([
    ['mixto', true, /^% financ\.$/i, '101', '10', /porcentaje.*100/i],
    ['mixto', true, /^Fijo$/i, '-1', '1000', /fijo.*negativo/i],
    ['simple', false, /^% financiación$/i, '101', '10', /porcentaje.*100/i],
    ['simple', false, /^Importe fijo$/i, '-1', '1000', /fijo.*negativo/i],
  ])('POS %s conserva el formulario ante %s inválido (%s)', (_mode, mixed, label, invalid, valid, message) => {
    const onConfirm = openCollection({ mixed });
    const input = screen.getByLabelText(label);
    fireEvent.change(input, { target: { value: invalid } });
    expect(screen.getByRole('alert').textContent).toMatch(message);
    expect(input.value).toBe(invalid);
    expect(screen.getByRole('button', { name: mixed ? /Registrar pago mixto/i : /Registrar con comprobante/i }).disabled).toBe(true);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: valid } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.value).toBe(valid);
  });

  it('requiere confirmar cada cupón POS antes de registrar una sola operación', async () => {
    const onConfirm = openCollection();
    fireEvent.change(paymentLine(0).getByLabelText(/^Medio$/i), { target: { value: 'tarjeta' } });
    fireEvent.change(paymentLine(0).getByLabelText(/^Fijo$/i), { target: { value: '1000' } });
    fireEvent.change(paymentLine(1).getByLabelText(/^Fijo$/i), { target: { value: '2000' } });
    fillMixedReceipt(0, 36000);
    fillMixedReceipt(1, 37000);

    fireEvent.click(paymentLine(0).getByRole('checkbox', { name: confirmationName }));
    expect(paymentLine(0).getByRole('checkbox', { name: confirmationName }).checked).toBe(true);
    expect(paymentLine(1).getByRole('checkbox', { name: confirmationName }).checked).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Pago 2.*Confirmá el total/i);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(paymentLine(1).getByRole('checkbox', { name: confirmationName }));
    fireEvent.click(screen.getByRole('button', { name: /Registrar pago mixto/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment.amount).toBe(70000);
    expect(result.payment.paymentSplits.map(row => row.voucherAmount)).toEqual([36000, 37000]);
    expect(result.member.outstandingBalance).toBe(0);
  });

  it.each([
    ['importe', /^Importe$/i, '30000'],
    ['plan', /^Plan POS$/i, 'visa-3'],
    ['porcentaje', /^% financ\.$/i, '10'],
    ['financiación fija', /^Fijo$/i, '2000'],
    ['capital', /^Capital del tramo$/i, '30000'],
    ['mora', /^Mora del tramo$/i, '8000'],
  ])('exige reconfirmar si cambia %s del tramo, incluso al restaurar el valor', (_field, label, value) => {
    vi.setSystemTime(new Date('2026-12-12T13:30:00-03:00'));
    openCollection();
    fireEvent.change(paymentLine(1).getByLabelText(/^Fijo$/i), { target: { value: '1000' } });
    fireEvent.click(paymentLine(1).getByRole('checkbox', { name: confirmationName }));
    const input = paymentLine(1).getByLabelText(label);
    const previous = input.value;
    fireEvent.change(input, { target: { value } });
    expect(paymentLine(1).getByRole('checkbox', { name: confirmationName }).checked).toBe(false);
    fireEvent.change(input, { target: { value: previous } });
    const confirmation = paymentLine(1).queryByRole('checkbox', { name: confirmationName });
    expect(confirmation?.checked || false).toBe(false);
  });
});
