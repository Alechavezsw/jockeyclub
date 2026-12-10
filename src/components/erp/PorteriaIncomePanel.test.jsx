// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PorteriaIncomePanel from './PorteriaIncomePanel';
import { repos } from '../../data/bootstrap';
import { downloadPorteriaIncomeReceiptPdf } from '../../domain/accounting/exportPorteriaIncomeReceiptPdf';

vi.mock('../../data/bootstrap',()=>({repos:{listGateOperators:vi.fn()}}));
vi.mock('../../domain/accounting/exportPorteriaIncomeReceiptPdf',()=>({downloadPorteriaIncomeReceiptPdf:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();});

async function openForm(onCreate=vi.fn().mockImplementation(async income=>income)) {
  repos.listGateOperators.mockResolvedValue([{id:'porter-demo',fullName:'Portero de prueba'}]);
  downloadPorteriaIncomeReceiptPdf.mockResolvedValue(undefined);
  render(<PorteriaIncomePanel onCreate={onCreate} rendererId="admin-demo" receiverName="Administración"
    poolSettings={{guestWithoutPoolFee:15000,guestWithPoolFee:30000}}/>);
  await screen.findByRole('option',{name:'Portero de prueba'});
  fireEvent.change(screen.getByLabelText('Portero que rinde'),{target:{value:'porter-demo'}});
  fireEvent.change(screen.getByLabelText(/talonario/i),{target:{value:'T-123'}});
  return onCreate;
}
describe('rendición de porteros con separadores argentinos',()=>{
  it('guarda 150.000 y 75.000,50 correctamente en una sola rendición y PDF',async()=>{
    const onCreate=await openForm();
    const cash=screen.getByLabelText('Estacionamiento · Efectivo');
    const mp=screen.getByLabelText('Estacionamiento · Mercado Pago');
    expect(cash.type).toBe('text');
    fireEvent.change(cash,{target:{value:'150.000'}});
    fireEvent.blur(cash);
    expect(cash.value).toBe('150.000');
    fireEvent.change(mp,{target:{value:'$ 75.000,50'}});
    fireEvent.blur(mp);
    expect(mp.value).toBe('75.000,50');
    fireEvent.change(screen.getByLabelText('Invitados sin pileta · Efectivo'),{target:{value:'2'}});
    fireEvent.click(screen.getByRole('button',{name:'Registrar rendición'}));
    await waitFor(()=>expect(onCreate).toHaveBeenCalledTimes(1));
    const saved=onCreate.mock.calls[0][0];
    expect(saved).toMatchObject({amount:255000.5,paymentMethod:'mixto',bookNumber:'T-123',
      shift:{amount:255000.5,totals:{efectivo:180000,mercadopago:75000.5}}});
    await waitFor(()=>expect(downloadPorteriaIncomeReceiptPdf).toHaveBeenCalledWith(expect.objectContaining({amount:255000.5,shift:saved.shift})));
  });
  it('bloquea un punto incompleto y conserva el texto para corregirlo',async()=>{
    const onCreate=await openForm();
    const cash=screen.getByLabelText('Estacionamiento · Efectivo');
    fireEvent.change(cash,{target:{value:'150.00'}});
    fireEvent.blur(cash);
    expect(cash.value).toBe('150.00');
    expect(cash.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toMatch(/puntos para miles/);
    expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    fireEvent.change(cash,{target:{value:'150000'}});
    fireEvent.blur(cash);
    expect(cash.value).toBe('150.000');
    expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(false);
  });
});

it('detecta el importe confundido con cantidad de entradas y permite corregirlo explícitamente',async()=>{
  const onCreate=await openForm();
  const guest=screen.getByLabelText('Invitados con pileta · Mercado Pago');
  fireEvent.change(guest,{target:{value:'150.000'}});
  expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(true);
  expect(screen.getByText(/ingresaste/).textContent).toContain('150.000 entradas');
  expect(onCreate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:/Usar 5 entradas/}));
  expect(guest.value).toBe('5');
  expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Registrar rendición'}));
  await waitFor(()=>expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({amount:150000,
    shift:expect.objectContaining({lines:[expect.objectContaining({quantity:5,unitPrice:30000,amount:150000})]})})));
});
it('pide una confirmación expresa si realmente hubo mil entradas y se invalida al editar',async()=>{
  const onCreate=await openForm();
  const guest=screen.getByLabelText('Invitados con pileta · Mercado Pago');
  fireEvent.change(guest,{target:{value:'1.000'}});
  fireEvent.click(screen.getByRole('checkbox',{name:/Confirmo que las cantidades/}));
  expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(false);
  fireEvent.change(guest,{target:{value:'1.001'}});
  expect(screen.getByRole('button',{name:'Registrar rendición'}).disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox',{name:/Confirmo que las cantidades/}));
  fireEvent.click(screen.getByRole('button',{name:'Registrar rendición'}));
  await waitFor(()=>expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
    shift:expect.objectContaining({lines:[expect.objectContaining({quantity:1001,largeQuantityConfirmed:true})]})})));
});
