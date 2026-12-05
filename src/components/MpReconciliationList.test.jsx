// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import MpReconciliationList from './MpReconciliationList';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured:true, supabase:{ from:vi.fn() } }));
const select = {
  select:vi.fn().mockReturnThis(), eq:vi.fn().mockReturnThis(), is:vi.fn().mockReturnThis(),
  in:vi.fn().mockReturnThis(), order:vi.fn().mockReturnThis(), range:vi.fn(),
};
beforeEach(() => {
  supabase.from.mockReturnValue(select);
  select.range.mockResolvedValue({data:[{
    id:'intent',member_number:'123',amount:82000,provider_payment_id:'MP-123',reason:'La cuota cambió',
  }],error:null});
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('Administración ve socio, importe, operación y motivo para conciliar', async () => {
  render(<MpReconciliationList staff formatCurrency={(n) => '$' + n} />);
  const item = await screen.findByRole('listitem');
  expect(item.textContent).toContain('Socio Nº 123 · $82000 · Operación MP-123 · La cuota cambió');
  expect(select.eq).toHaveBeenCalledWith('meta->>reconciliationState','pending');
  expect(screen.queryByRole('button')).toBeNull();
});

it('el portal consulta sólo la ficha abierta y muestra la referencia del pago', async () => {
  render(<MpReconciliationList memberNumber="123" formatCurrency={String} />);
  const item = await screen.findByRole('listitem');
  expect(select.eq).toHaveBeenCalledWith('member_number','123');
  expect(item.textContent).toBe('82000 · Operación MP-123');
});

it('muestra una operación de Colonia de un no socio en conciliación', async () => {
  select.range.mockResolvedValue({data:[{id:'guest', kind:'colonia', amount:50000, provider_payment_id:'PRUEBA', reason:'Cargo anulado'}]});
  render(<MpReconciliationList staff formatCurrency={String} />);
  expect((await screen.findByRole('listitem')).textContent).toBe('Colonia · 50000 · Operación PRUEBA · Cargo anulado');
  expect(select.in).toHaveBeenCalledWith('kind',['dues','colonia','pool','booking','reservation']);
});

it('identifica un cobro de reserva en conciliación', async () => {
  select.range.mockResolvedValue({data:[{id:'r',kind:'booking',amount:30000,provider_payment_id:'TEST-RES',reason:'Saldo modificado'}]});
  render(<MpReconciliationList staff formatCurrency={String}/>);
  expect((await screen.findByRole('listitem')).textContent).toBe('Reserva · 30000 · Operación TEST-RES · Saldo modificado');
});
