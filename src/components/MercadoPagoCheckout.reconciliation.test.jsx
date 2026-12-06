// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import MercadoPagoCheckout from './MercadoPagoCheckout';
import { createMercadoPagoCheckout, getMercadoPagoIntent } from '../data/repos';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true }));
vi.mock('../data/repos', () => ({ createMercadoPagoCheckout: vi.fn(), getMercadoPagoIntent: vi.fn() }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks(); });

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

it('retira el QR y la renovación apenas recibe la aprobación, antes de la imputación', async () => {
  createMercadoPagoCheckout.mockResolvedValue({id:'turno',status:'pending',qrData:'orden-ficticia'});
  getMercadoPagoIntent.mockResolvedValue({id:'turno',status:'approved',appliedAt:null,amount:12000.75,providerPaymentId:'MP-75'});
  const onApproved = vi.fn();
  render(<MercadoPagoCheckout kind="pool" mode="qr" poolNumbers={['X']} amount={12000.75} onApproved={onApproved} />);
  fireEvent.click(screen.getByRole('button'));
  const message = await screen.findByRole('status');
  expect(message.textContent).toContain('12.000,75');
  expect(message.textContent).toContain('MP-75');
  expect(screen.queryByText('QR de mostrador')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
  expect(onApproved).not.toHaveBeenCalled();
});

it('la espera lenta de Caja emite una sola confirmación por acreditación', async () => {
  vi.useFakeTimers();
  let resolveRead;
  const delayed = new Promise(resolve => { resolveRead = resolve; });
  getMercadoPagoIntent.mockReturnValue(delayed);
  createMercadoPagoCheckout.mockResolvedValue({id:'turno',status:'pending',qrData:'orden-ficticia'});
  const onApproved = vi.fn();
  render(<MercadoPagoCheckout kind="booking" mode="qr" amount={50000} onApproved={onApproved} />);
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  await act(async () => { await vi.advanceTimersByTimeAsync(8400); });
  await act(async () => { resolveRead({id:'turno',status:'approved',appliedAt:'2026-12-05',reservationId:'reserva-prueba'}); });
  expect(onApproved).toHaveBeenCalledTimes(1);
  expect(getMercadoPagoIntent).toHaveBeenCalledTimes(1);
});

it('conserva la acreditación aunque luego llegue la respuesta pendiente de una renovación', async () => {
  vi.useFakeTimers();
  let resolveRenewal;
  const pending = {id:'cuenta',status:'pending',qrData:'orden-ficticia'};
  createMercadoPagoCheckout.mockResolvedValueOnce(pending).mockImplementationOnce(() => new Promise(resolve => { resolveRenewal = resolve; }));
  getMercadoPagoIntent.mockResolvedValueOnce(pending).mockResolvedValue({
    id:'cuenta',status:'approved',appliedAt:'2026-12-05',amount:90000,
  });
  const onApproved = vi.fn();
  render(<MercadoPagoCheckout kind="pool" mode="qr" poolNumbers={['X']} amount={90000} onApproved={onApproved} />);
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  await act(async () => { fireEvent.click(screen.getByRole('button', {name:/Consultar o renovar/})); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  await act(async () => { resolveRenewal(pending); });
  expect(screen.getByText('Pago acreditado.')).toBeTruthy();
  expect(screen.queryByText('QR de mostrador')).toBeNull();
  expect(onApproved).toHaveBeenCalledTimes(1);
});

it('una conciliación de otro pago no confirma la selección actual cuando se resuelve', async () => {
  vi.useFakeTimers();
  const receipt = {id:'anterior',status:'approved',amount:50000.75,providerPaymentId:'MP-75'};
  createMercadoPagoCheckout.mockResolvedValue({...receipt,relatedPayment:true,reconciliationPending:true});
  getMercadoPagoIntent.mockResolvedValueOnce({...receipt,reconciliationPending:true})
    .mockResolvedValue({...receipt,reconciliationPending:false,appliedAt:'2026-12-05'});
  const onApproved = vi.fn();
  render(<MercadoPagoCheckout kind="colonia" mode="qr" amount={440000} onApproved={onApproved} />);
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  expect(screen.getByRole('status').textContent).toMatch(/50.000,75.*pago anterior/);
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(screen.getByText(/pago anterior quedó acreditado/i)).toBeTruthy();
  expect(onApproved).not.toHaveBeenCalled();
  expect(screen.queryByRole('button')).toBeNull();
});

it('actualiza el pase una sola vez si el primer comprobante ya está acreditado', async () => {
  const posted = {id:'pase',status:'approved',appliedAt:'2026-12-06',amount:90000,providerPaymentId:'MP-PASE'};
  createMercadoPagoCheckout.mockResolvedValue(posted);
  const onApproved = vi.fn();
  render(<StrictMode><MercadoPagoCheckout kind="pool" mode="qr" poolNumbers={['X']}
    amount={90000} onApproved={onApproved} /></StrictMode>);
  await act(async () => { fireEvent.click(screen.getByRole('button')); });
  expect(screen.getByText('Pago acreditado.')).toBeTruthy();
  expect(onApproved).toHaveBeenCalledExactlyOnceWith(posted);
  expect(getMercadoPagoIntent).not.toHaveBeenCalled();
  expect(screen.queryByText('QR de mostrador')).toBeNull();
});
