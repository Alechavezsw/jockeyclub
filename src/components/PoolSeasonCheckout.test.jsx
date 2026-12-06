// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { myPoolSeasonQuote } from '../data/repos/profiles';
import { receiptChargeLines } from '../domain/members/exportPaymentReceiptPdf';
import PoolSeasonCheckout from './PoolSeasonCheckout';

vi.mock('../data/repos/profiles', () => ({myPoolSeasonQuote: vi.fn()}));
vi.mock('../domain/payments/portalCombinedCheckout', () => ({
  accountCheckoutChoices: () => ({
    social:[{scope:'cuota_social',dueOn:'2026-12-10',capital:70000,surcharge:0}],
    tennis:[{scope:'abono_tenis',dueOn:'2026-12-10',capital:12000,surcharge:0}],credit:5000,
  }),
}));
vi.mock('./MercadoPagoCheckout', () => ({
  default: props => <output data-testid="checkout">{JSON.stringify(props)}</output>,
}));
afterEach(() => {cleanup(); vi.clearAllMocks();});

it('consulta el pase propio y descuenta el crédito sólo del capital social elegido', async () => {
  myPoolSeasonQuote.mockResolvedValue({people:[{number:'987010'}],amount:90000});
  render(<PoolSeasonCheckout member={{id:'ficha',memberId:'987010'}} />);
  fireEvent.click(screen.getByLabelText(/Sumar cuota social/));
  fireEvent.click(screen.getByLabelText(/Sumar tenis/));
  await act(async () => fireEvent.click(screen.getByRole('button',{name:/Consultar mi pase/})));
  const checkout = JSON.parse(screen.getByTestId('checkout').textContent);
  expect(checkout).toMatchObject({kind:'dues',mode:'redirect',memberNumber:'987010',poolNumbers:['987010'],
    chargeScope:'cuenta_pileta',amount:167000,creditApplied:5000,chargeBreakdown:{poolAmount:90000}});
  expect(myPoolSeasonQuote).toHaveBeenCalledWith(checkout.chargeBreakdown.items);
  const lines = receiptChargeLines({...checkout,poolQuote:{people:[{name:'Titular ficticio',number:'987010',amount:90000}]}});
  expect(lines.map(line => line.payable)).toEqual([70000,12000,90000]);
  expect(lines[2].detail).toContain('987010');
  fireEvent.click(screen.getByLabelText(/Sumar cuota social/));
  expect(screen.queryByTestId('checkout')).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole('button',{name:/Consultar mi pase/})));
  expect(JSON.parse(screen.getByTestId('checkout').textContent)).toMatchObject({creditApplied:0,amount:102000});
});
