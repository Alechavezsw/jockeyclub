// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MercadoPagoCheckout from './MercadoPagoCheckout';
import { createMercadoPagoCheckout, getMercadoPagoIntent } from '../data/repos';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true }));
vi.mock('../data/repos', () => ({ createMercadoPagoCheckout: vi.fn(), getMercadoPagoIntent: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('cuando MP recibió el dinero, muestra la referencia y retira el enlace de pago', async () => {
  createMercadoPagoCheckout.mockResolvedValue({id:'intent',status:'pending',initPoint:'https://example.invalid/checkout'});
  getMercadoPagoIntent.mockResolvedValue({
    id:'intent',status:'approved',amount:82000,appliedAt:null,reconciliationPending:true,providerPaymentId:'MP-123',
  });
  const onApproved = vi.fn();
  render(<MercadoPagoCheckout amount={82000} onApproved={onApproved} />);
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('status')).textContent).toContain('MP-123');
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(onApproved).not.toHaveBeenCalled();
});

it('una orden en procesamiento informa la espera sin exhibir otro QR', async () => {
  createMercadoPagoCheckout.mockResolvedValue({id:'orden',status:'pending',awaitingConfirmation:true});
  getMercadoPagoIntent.mockResolvedValue(null);
  render(<MercadoPagoCheckout kind="dues" mode="qr" chargeScope="cuenta_colonia" amount={522000} />);
  fireEvent.click(screen.getByRole('button'));
  expect((await screen.findByRole('status')).textContent).toContain('procesando la orden');
  expect(screen.queryByText('QR de mostrador')).toBeNull();
});
