// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { repos } from '../../data/bootstrap';
import InactiveMembersSection from './InactiveMembersSection';
vi.mock('../../data/bootstrap', ()=>({repos:{listMembers:vi.fn()}}));
vi.mock('../../lib/supabase', ()=>({isSupabaseConfigured:true}));
const row=(memberId,name,outstandingBalance,extra={})=>({id:memberId,memberId,name,outstandingBalance,status:'inactive',...extra});
beforeEach(()=>{repos.listMembers.mockResolvedValue([row('10','Ana Baja',70000),row('11','Beto Crédito',-35000),row('12','Carlos Familiar',0,{familyPrincipalNumber:'10'}),row('13','Duplicado Histórico',0,{historicalDuplicate:true}),row('14','Activo',0,{status:'active'})]);});
afterEach(()=>{cleanup();vi.resetAllMocks();});
const setup=(onReactivate=vi.fn())=>render(<MemoryRouter><InactiveMembersSection embedded canSearchInactive onReactivate={onReactivate}/></MemoryRouter>);
describe('Listado simple de inactivos',()=>{
 it('carga padrón completo y distingue deuda, crédito, titular y duplicado',async()=>{
  const onReactivate=vi.fn();setup(onReactivate);
  await screen.findByText('Ana Baja');
  expect(repos.listMembers).toHaveBeenCalledWith({scope:'inactive'});
  expect(screen.getAllByRole('searchbox')).toHaveLength(1);
  expect(screen.queryAllByRole('combobox')).toHaveLength(0);
  expect(screen.getByText(/Deuda.*70.000/)).toBeTruthy();
  expect(screen.getByText(/Saldo a favor.*35.000/)).toBeTruthy();
  expect(screen.getByText('Cuenta del titular Nº 10')).toBeTruthy();
  expect(screen.queryByText('Activo')).toBeNull();
  const duplicate=screen.getByText('Duplicado Histórico').closest('li');
  expect(within(duplicate).queryByRole('button',{name:'Ver deuda y reincorporar'})).toBeNull();
  fireEvent.click(within(screen.getByText('Ana Baja').closest('li')).getByRole('button',{name:'Ver deuda y reincorporar'}));
  expect(onReactivate).toHaveBeenCalledWith(expect.objectContaining({memberId:'10',outstandingBalance:70000}));
 });
 it('busca en todos los registros y pagina sin filtros',async()=>{
  repos.listMembers.mockResolvedValue(Array.from({length:85},(_,i)=>row(String(100+i),i===84?'Último Especial':'Socio '+String(i).padStart(2,'0'),0)));
  setup();await screen.findByText('Socio 00');
  fireEvent.click(screen.getByRole('button',{name:'Hoja siguiente'}));
  expect(screen.getByText('Socio 40')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'Último Especial'}});
  expect(screen.getByText('Último Especial')).toBeTruthy();
  expect(screen.queryByText('Socio 40')).toBeNull();
 });
});
