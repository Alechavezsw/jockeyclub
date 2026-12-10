// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ColoniaCashPanel from './ColoniaCashPanel';
import { repos } from '../../data/bootstrap';

vi.mock('../../lib/supabase',async original=>({...await original(),isSupabaseConfigured:true}));
vi.mock('../../data/bootstrap',()=>({repos:{
  getColoniaEnrollment:vi.fn(),coloniaPortalCatalog:vi.fn(),searchColoniaEnrollments:vi.fn(),listColoniaCharges:vi.fn(),listColoniaPayments:vi.fn(),
  coloniaFamilyForEnrollment:vi.fn(),coloniaCashReconciliation:vi.fn(),syncColoniaMonthlyCuotas:vi.fn(),
}}));
afterEach(()=>{cleanup();vi.resetAllMocks();});

it('al reabrir la ficha del segundo hermano muestra el pago completo y bloquea nuevas cobranzas',async()=>{
  repos.coloniaPortalCatalog.mockResolvedValue({seasons:[{id:'verano',code:'2026-2027'}]});
  repos.searchColoniaEnrollments.mockResolvedValue([{id:'segundo',plan_key:'cuota',season_id:'verano',student:{full_name:'Alumno Dos'}}]);
  repos.getColoniaEnrollment.mockResolvedValue({id:'segundo',plan_key:'cuota',season_id:'verano',student:{full_name:'Alumno Dos'}});
  repos.listColoniaCharges.mockResolvedValue([]);
  repos.listColoniaPayments.mockResolvedValue([{id:'transferencia',method:'transferencia',amount:50000,status:'pending'}]);
  repos.coloniaFamilyForEnrollment.mockResolvedValue(null);
  repos.coloniaCashReconciliation.mockResolvedValue({id:'operacion',providerPaymentId:'MP-PRUEBA',amount:522000});
  render(<ColoniaCashPanel roles={['cashier']}/>);
  fireEvent.change(screen.getByPlaceholderText(/Alumno, responsable/),{target:{value:'Dos'}});
  fireEvent.click(await screen.findByRole('button',{name:/Alumno Dos/}));
  const status=await screen.findByRole('status');
  expect(status.textContent).toMatch(/522.000.*MP-PRUEBA/);
  expect(screen.queryByRole('button',{name:/Registrar cobro|Completar pago|Abrir QR/})).toBeNull();
  expect(repos.coloniaCashReconciliation).toHaveBeenCalledWith('segundo');
  expect(repos.syncColoniaMonthlyCuotas).not.toHaveBeenCalled();
});
