// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

// Staging de frontend: solo datos sintéticos y ninguna conexión a Supabase.
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/storage', () => ({
  uploadDuesReceipt: vi.fn(),
  signedDuesReceiptUrl: vi.fn(async () => null),
}));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));

function fixture() {
  const dueOn = `${new Date().toISOString().slice(0, 7)}-10`;
  return {
    memberId: 'test-scope-social-tenis',
    memberNumber: 'test-scope-social-tenis',
    name: 'Socio sintético con cuota y tenis',
    status: 'active',
    tier: 'socio_familiar',
    cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
    outstandingBalance: 70000,
    nextDueDate: dueOn,
    duesOpenPeriods: [{ dueOn, capital: 70000, capitalOpen: 70000, lateBase: 0 }],
    paymentHistory: [],
  };
}

const fmt = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;
const periods = () => {
  const inputs = screen.getAllByRole('checkbox');
  const social = inputs.find((input) => /Cuota social/i.test(input.closest('label')?.textContent || ''));
  const tennis = inputs.find((input) => /Abono tenis/i.test(input.closest('label')?.textContent || ''));
  return { social, tennis };
};

beforeEach(() => {
  setRuntimeTierCatalog([
    { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, sortOrder: 2 },
  ]);
});
afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
});

describe('Caja: un concepto por recibo', () => {
  it('por defecto selecciona cuota social; elegir tenis desmarca cuota social', async () => {
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    const { social, tennis } = periods();
    expect(social).toBeDefined();
    expect(tennis).toBeDefined();
    expect(social.checked).toBe(true);
    expect(tennis.checked).toBe(false);
    fireEvent.click(tennis);
    await waitFor(() => {
      expect(tennis.checked).toBe(true);
      expect(social.checked).toBe(false);
    });
  });

  it('no ofrece QR de Mercado Pago para tenis hasta que tenga circuito propio', async () => {
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(periods().tennis);
    fireEvent.click(screen.getByRole('radio', { name: /^MP$/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/QR de tenis no está habilitado/i);
    expect(screen.queryByRole('button', { name: /Cobrar.*con QR/i })).toBeNull();
  });

  it('al registrar tenis envía solo abono_tenis y su período', async () => {
    const onConfirm = vi.fn(async () => {});
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(periods().tennis);
    fireEvent.click(screen.getByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const payment = onConfirm.mock.calls[0][0];
    expect(payment.chargeScope).toBe('abono_tenis');
    expect(payment.tennisPeriodDueOns).toBeUndefined();
    expect(payment.periodDueOns).toEqual([`${new Date().toISOString().slice(0, 7)}-10`]);
  });
});
