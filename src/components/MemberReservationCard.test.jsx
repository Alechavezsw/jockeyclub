// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import MemberReservationCard from './MemberReservationCard';

const checkout = vi.hoisted(() => vi.fn());
vi.mock('./MercadoPagoCheckout', () => ({ default: props => {
  checkout(props);
  return <button onClick={() => props.onApproved({reservationId:'reserva-A'})}>{props.label}</button>;
} }));
afterEach(() => { cleanup(); checkout.mockClear(); });
const reserva = {id:'reserva-A',facilityId:'salon',facilityName:'Salón',status:'confirmed',date:'2026-12-20',time:'18:00',
  estimatedPrice:60000.01,paymentMethod:'cuenta_corriente',depositAmount:30000};
it('cotiza todo el alquiler anotado a cuenta y confirma la reserva identificada', () => {
  const onSettled = vi.fn();
  render(<MemberReservationCard reservation={reserva} member={{memberId:'TEST-A'}} canPay onSettled={onSettled} />);
  const props = checkout.mock.lastCall[0];
  expect(props).toMatchObject({kind:'booking',amount:60000.01,booking:{reservationId:'reserva-A',settleBalance:true}});
  fireEvent.click(screen.getByRole('button',{name:/Pagar (resto|alquiler)/}));
  expect(onSettled).toHaveBeenCalledWith(expect.objectContaining({id:'reserva-A',paidInFull:true,chargedPrice:60000.01}));
});
it('mantiene el saldo visible si el pago consultado no identifica la misma reserva', () => {
  const onSettled = vi.fn();
  render(<MemberReservationCard reservation={reserva} canPay member={{memberId:'TEST-A'}} onSettled={onSettled} />);
  const { onApproved } = checkout.mock.lastCall[0];
  act(() => onApproved({reservationId:'reserva-B'}));
  expect(screen.getByText(/verificar la acreditación/)).toBeTruthy();
  expect(onSettled).not.toHaveBeenCalled();
});
it('una reserva pendiente de confirmación no ofrece el pago del saldo', () => {
  render(<MemberReservationCard reservation={{...reserva,status:'pending'}} canPay member={{memberId:'TEST-A'}} />);
  expect(checkout).not.toHaveBeenCalled();
});
