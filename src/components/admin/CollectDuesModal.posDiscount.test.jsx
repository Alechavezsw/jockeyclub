// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { recordDuesCollection } from '../../domain/members/memberPayments';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/storage', () => ({ uploadDuesReceipt: vi.fn(), signedDuesReceiptUrl: vi.fn(async () => null) }));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));

const plan = {
  id: 'visa-12', label: 'Visa 12 cuotas', active: true, installments: 12,
  financingMode: 'issuer_keeps', allowOperatorOverride: true,
};
const member = {
  memberId: 'test-pos-descuento-ui', name: 'Socio de prueba POS', tier: 'socio_familiar', status: 'active',
  outstandingBalance: 560000, unpaidCapital: 560000, nextDueDate: '2026-05-10', paymentHistory: [],
  duesOpenPeriods: ['05', '06', '07', '08', '09', '10', '11', '12'].map((month) => ({
    dueOn: `2026-${month}-10`, capital: 70000, capitalOpen: 70000, lateBase: month < '10' ? 0 : 70000,
  })),
};
const fmt = (value) => `$ ${Number(value).toLocaleString('es-AR')}`;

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

describe('Caja POS con descuento y financiación', () => {
  it('muestra el total neto, vuelve a pedir confirmación si cambia y registra el cupón real', async () => {
    const onConfirm = vi.fn(async (payload) => recordDuesCollection(member, { ...payload, paymentPlans: [plan] }));
    render(<CollectDuesModal member={member} paymentPlans={[plan]} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt} />);
    fireEvent.change(screen.getByLabelText(/^Descuento$/i), { target: { value: '64000' } });
    fireEvent.change(screen.getByLabelText(/Detalle del descuento/i), { target: { value: 'Descuento autorizado de caja' } });
    fireEvent.click(screen.getByRole('radio', { name: /Pago POS/i }));
    fireEvent.change(await screen.findByLabelText(/^Importe fijo$/i), { target: { value: '92704.75' } });

    const confirmation = screen.getByRole('checkbox', { name: /Confirmo el total del cupón.*602\.704,75/i });
    expect(screen.getByText(/Importe a deuda del club:/).textContent).toContain('510.000');
    expect(screen.getByText(/Capital para financiación:/).textContent).toContain('496.000');
    fireEvent.click(confirmation);
    expect(confirmation.checked).toBe(true);
    fireEvent.change(screen.getByLabelText(/^Descuento$/i), { target: { value: '63000' } });
    expect(screen.getByRole('checkbox', { name: /Confirmo el total del cupón.*603\.704,75/i }).checked).toBe(false);
    fireEvent.change(screen.getByLabelText(/^Descuento$/i), { target: { value: '64000' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo el total del cupón.*602\.704,75/i }));
    fireEvent.click(screen.getByRole('button', { name: /A mano/i }));
    fireEvent.change(screen.getByLabelText(/^Importe$/i), { target: { value: '602704.76' } });
    fireEvent.change(screen.getByLabelText(/Referencia/i), { target: { value: 'TEST-POS-1496319' } });
    fireEvent.click(screen.getByRole('button', { name: /Registrar con comprobante/i }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const payload = onConfirm.mock.calls[0][0];
    expect(payload).toMatchObject({
      amount: 510000, discount: 64000, voucherAmount: 602704.76,
      cardFinancing: {
        financingBase: 496000, surchargeAmount: 14000, financingAmount: 92704.75,
        voucherTotal: 602704.75, receiptVoucher: 602704.76, voucherRoundingAdjustment: 0.01,
      },
    });
    const result = await onConfirm.mock.results[0].value;
    expect(result.payment.quota).toBe(560000);
    expect(result.member.outstandingBalance).toBe(0);
  });
});
