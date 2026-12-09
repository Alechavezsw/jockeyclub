// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import PoolTab from './PoolTab';
import { getPoolGuestTariff, getPoolSaleReceipt } from '../../data/repos';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';

vi.mock('../../context/AuthContext', () => ({useAuth:()=>({user:{fullName:'Caja'},role:'admin'})}));
vi.mock('../../lib/supabase', () => ({isSupabaseConfigured:true,supabase:null}));
vi.mock('../../lib/arDate', async original => ({...(await original()),todayISODateAR:()=> '2026-12-09'}));
vi.mock('../../data/repos/access', () => ({getGateMember:vi.fn(async memberId=>({memberId,gateSocialPeriods:[]}))}));
vi.mock('../../data/repos', () => ({
  peekMembersDirectory:vi.fn(()=>null),listMembersGateIndex:vi.fn(async()=>[]),searchMembersDirectory:vi.fn(async()=>[]),
  getMemberByNumber:vi.fn(async()=>null),attachPoolMedicalMarks:vi.fn(async()=>[]),
  listHouseholdByPrincipal:vi.fn(async()=>[]),listHouseholdPoolPasses:vi.fn(async()=>[]),listPoolAccesses:vi.fn(async()=>[]),
  getPoolGuestTariff:vi.fn(),getPoolSaleReceipt:vi.fn(),
}));
vi.mock('../../domain/members/exportPaymentReceiptPdf', () => ({downloadPaymentReceiptPdf:vi.fn(async()=>{})}));
vi.mock('../../domain/payments/deliverPaymentReceipt', () => ({deliverPaymentReceipt:vi.fn(async()=>{})}));
vi.mock('../MercadoPagoCheckout', () => ({default:()=> <output data-testid="guest-mp-checkout">QR</output>}));

const host = {id:'11111111-1111-4111-8111-000000980001',memberId:'980001',name:'Anfitrión ficticio',status:'active',
  tier:'socio_familiar',familyPrincipalNumber:'980001',birthDate:'1980-01-01',outstandingBalance:0,
  poolMedicalStatus:'approved',poolMedicalExpiresAt:'2099-03-31',poolMedicalTalonario:'12'};
const paid = {id:'pase-titular',journalEntryId:'asiento-temporada',source:'mostrador',kind:'member',memberId:host.memberId,
  memberName:host.name,date:'2026-12-01',status:'active',entered:false,payment:{scope:'season',amount:90000,method:'tarjeta',concept:'Derecho a pileta temporada'}};
const visit = {id:'asistencia',kind:'member',memberId:host.memberId,date:'2026-12-09',status:'active',entered:true,payment:{method:'asistencia',amount:0}};
const formatCurrency = amount => `$ ${Number(amount).toLocaleString('es-AR')}`;
const savedGuest = () => ({payer:host,passes:[{id:'pase-invitado',journalEntryId:'asiento-invitado',source:'mostrador',kind:'guest',
  memberId:host.memberId,hostMemberId:host.memberId,guestName:'Persona de prueba',date:'2026-12-09',status:'active',entered:true,
  payment:{amount:40000,method:'mixto',scope:'guest',concept:'Invitado con pileta'}}],
  journal:{id:'asiento-invitado',date:'2026-12-09',concept:'Invitado con pileta · Persona de prueba'},
  movement:{id:'efectivo-invitado'},tenders:[{method:'efectivo',amount:20000},{method:'transferencia',bankId:'macro',amount:20000}]});

async function open(props = {}) {
  const setPoolAccesses = vi.fn(), legacy = vi.fn();
  render(<MemoryRouter><PoolTab members={[host]} poolAccesses={[paid,visit]} setPoolAccesses={setPoolAccesses}
    dayCashOpen formatCurrency={formatCurrency} recordPoolCanon={legacy} {...props} /></MemoryRouter>);
  fireEvent.change(screen.getByRole('textbox',{name:'Buscar socio de pileta'}),{target:{value:host.memberId}});
  fireEvent.click(screen.getByRole('button',{name:/Anfitrión ficticio/}));
  await screen.findByPlaceholderText('Apellido y nombre');
  return {setPoolAccesses,legacy};
}

beforeEach(() => {
  getPoolGuestTariff.mockImplementation(async withPool=>({enabled:true,withPool,amount:withPool?40000:20000}));
});
afterEach(() => {cleanup();vi.clearAllMocks();getPoolGuestTariff.mockReset();getPoolSaleReceipt.mockReset();});

describe('invitados y comprobantes guardados', () => {
  it('con invitados deshabilitados no muestra precio inventado y permite usar una chequera ya paga', async () => {
    getPoolGuestTariff.mockResolvedValue({enabled:false,reason:'El cobro de invitados está deshabilitado o su tarifa no está aprobada.'});
    const sale = vi.fn();
    const book = {id:'chequera',kind:'guest',hostMemberId:host.memberId,memberId:host.memberId,date:'2026-12-01',status:'active',entered:false,
      payment:{scope:'chequera',withPool:true,passesOpen:2,passes:10,amount:350000}};
    const {setPoolAccesses,legacy} = await open({recordPoolGuestSale:sale,poolAccesses:[paid,visit,book]});
    expect(await screen.findByText(/El cobro de invitados está deshabilitado/)).toBeTruthy();
    expect(screen.getByRole('button',{name:'Sumar invitado'}).disabled).toBe(true);
    expect(screen.queryByText(/Invitado con pileta:.*40.000/)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Apellido y nombre'),{target:{value:'Persona de prueba'}});
    fireEvent.click(screen.getByRole('button',{name:/Usar chequera/}));
    const updated = setPoolAccesses.mock.lastCall[0];
    expect(updated.find(row=>row.id==='chequera').payment.passesOpen).toBe(1);
    expect(updated[0].payment).toMatchObject({method:'chequera',amount:0});
    expect(sale).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });
  it('envía el mixto completo una vez y reutiliza request después de perder la respuesta', async () => {
    const sale = vi.fn().mockRejectedValueOnce(Error('Respuesta perdida')).mockResolvedValue(savedGuest());
    const {legacy} = await open({recordPoolGuestSale:sale});
    await screen.findByRole('button',{name:/Sumar invitado.*40.000/});
    fireEvent.change(screen.getByPlaceholderText('Apellido y nombre'),{target:{value:'Persona de prueba'}});
    fireEvent.click(screen.getByRole('radio',{name:'Mixto'}));
    for (const field of screen.getAllByRole('spinbutton',{name:'Importe'})) fireEvent.change(field,{target:{value:'20000'}});
    const button = screen.getByRole('button',{name:/Sumar invitado.*40.000/});
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toContain('Respuesta perdida');
    fireEvent.click(button);
    await waitFor(()=>expect(deliverPaymentReceipt).toHaveBeenCalledTimes(1));
    expect(sale).toHaveBeenCalledTimes(2);
    expect(sale.mock.calls[1][0]).toEqual(sale.mock.calls[0][0]);
    expect(sale.mock.calls[0][0]).toMatchObject({host:host.id,guestName:'Persona de prueba',withPool:true,total:40000,
      tenders:[{method:'efectivo',amount:20000},{method:'transferencia',amount:20000,bankId:'macro'}]});
    expect(legacy).not.toHaveBeenCalled();
    expect(deliverPaymentReceipt.mock.lastCall[0].payment.paymentSplits).toEqual(savedGuest().tenders);
  });
  it('ignora una cotización anterior al cambiar a sin pileta y no ofrece un QR sin contrato', async () => {
    let resolveWith;
    getPoolGuestTariff.mockImplementation(withPool => withPool ? new Promise(resolve=>{resolveWith=resolve;})
      : Promise.resolve({enabled:true,withPool:false,amount:20000}));
    await open();
    fireEvent.click(screen.getByRole('button',{name:'Sin pileta'}));
    await screen.findByRole('button',{name:/Sumar invitado.*20.000/});
    await act(async()=>resolveWith({enabled:true,withPool:true,amount:40000}));
    expect(screen.getByRole('button',{name:/Sumar invitado.*20.000/})).toBeTruthy();
    expect(getPoolGuestTariff).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('radio',{name:'MP'}));
    expect(screen.getByText(/Mercado Pago no está disponible para invitados sin pileta/)).toBeTruthy();
    expect(screen.queryByTestId('guest-mp-checkout')).toBeNull();
  });
  it('reimprime el total familiar y el cupón canónico aunque el historial muestre un solo pase', async () => {
    const fin = {mode:'issuer_keeps',baseAmount:180000,financingAmount:18000,voucherTotal:198000,receiptVoucher:198000.01,planLabel:'12 cuotas'};
    getPoolSaleReceipt.mockResolvedValue({payer:host,passes:[paid,{...paid,id:'pase-familiar',memberId:'980002'}],
      journal:{id:'asiento-temporada',date:'2026-12-01',concept:'Pileta · Anfitrión ficticio y Familiar ficticio'},
      tenders:[{method:'tarjeta',amount:180000,cardFinancing:fin}]});
    await open();
    fireEvent.click(screen.getByRole('button',{name:'Boleto'}));
    await waitFor(()=>expect(downloadPaymentReceiptPdf).toHaveBeenCalledTimes(1));
    expect(getPoolSaleReceipt).toHaveBeenCalledWith({journalId:'asiento-temporada'});
    expect(downloadPaymentReceiptPdf.mock.lastCall[0]).toMatchObject({member:{memberId:host.memberId},payment:{amount:180000,cardFinancing:fin}});
  });
  it.each(['histórico','revocado'])('maneja recibo %s sin inventar financiación ni presentarlo como vigente', async scenario => {
    if (scenario==='histórico') getPoolSaleReceipt.mockResolvedValue({legacy:true});
    else getPoolSaleReceipt.mockRejectedValue(Error('La operación contiene un pase revocado.'));
    await open();
    fireEvent.click(screen.getByRole('button',{name:'Boleto'}));
    if (scenario==='histórico') {
      await waitFor(()=>expect(downloadPaymentReceiptPdf).toHaveBeenCalledTimes(1));
      expect(downloadPaymentReceiptPdf.mock.lastCall[0].payment).toMatchObject({amount:90000,cardFinancing:null,concept:expect.stringMatching(/Detalle individual histórico/)});
    } else {
      expect((await screen.findByRole('alert')).textContent).toMatch(/revocado/);
      expect(downloadPaymentReceiptPdf).not.toHaveBeenCalled();
    }
  });
});
