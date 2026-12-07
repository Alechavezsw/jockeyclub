// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MembersTab from './MembersTab';
import PendingFamilyEnrollment from './PendingFamilyEnrollment';
import { repos } from '../../data/bootstrap';
import * as membersRepo from '../../data/repos/members';

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({user:{role:'superadmin'}}) }));
vi.mock('../../lib/supabase', () => ({supabase:null,isSupabaseConfigured:true}));
vi.mock('../../data/bootstrap', () => ({repos:{
  countMembers:vi.fn(async()=>0), countActiveTitulares:vi.fn(async()=>0),
  nextClubMemberNumber:vi.fn(async ()=>'111222'), upsertMember:vi.fn(),
  persistAltaHousehold:vi.fn(),getMemberByNumber:vi.fn(), familyEnrollmentPaid:vi.fn(async()=>false),
}}));
vi.mock('../../data/repos/members', async importOriginal => ({
  ...await importOriginal(),getPendingHousehold:vi.fn(),persistAltaHousehold:vi.fn(),
}));
vi.mock('./CollectDuesModal', () => ({
  default: ({onPrepareAccount,onConfirm}) => <><button onClick={async()=>{
    await onPrepareAccount(); await onConfirm({alreadyApplied:true});
  }}>Simular acreditación</button>
  <button onClick={()=>onConfirm({method:"efectivo"})}>Reintentar en Caja</button></>,
}));
beforeEach(() => { HTMLElement.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const host={id:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',memberId:'111222',name:'Titular de prueba',adherents:[]};
async function openFamilySignup() {
  render(<MemoryRouter initialEntries={['/panel/members?alta=1']}><MembersTab members={[]} setMembers={vi.fn()} formatCurrency={String}
    tierCatalog={[{id:'socio_individual',name:'Individual',monthlyDues:40000,active:true},{id:'socio_familiar',name:'Familiar',monthlyDues:70000,active:true}]}/></MemoryRouter>);
  fireEvent.change(await screen.findByPlaceholderText('Apellido y nombres'),{target:{value:host.name}});
  fireEvent.click(screen.getByRole('button',{name:'Sumar integrante',exact:true}));
  const card=document.querySelector('.members-alta-family-card');
  fireEvent.change(card.querySelector('input[placeholder="Apellido y nombres"]'),{target:{value:'Hija ficticia'}});
  fireEvent.change(card.querySelector('input[type="date"]'),{target:{value:'2012-06-15'}});
  fireEvent.change(card.querySelector('input[placeholder="Sin puntos"]'),{target:{value:'99111222'}});
  fireEvent.submit(document.getElementById('members-alta-form'));
}

it('Sumar integrante espera la confirmación del padrón aun cuando Caja ya confirmó el pago', async () => {
  repos.upsertMember.mockResolvedValue(host);
  repos.getMemberByNumber.mockResolvedValue(host);
  let finish;
  repos.persistAltaHousehold.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
  await openFamilySignup();
  fireEvent.click(await screen.findByRole('button',{name:'Simular acreditación'}));
  await waitFor(()=>expect(repos.persistAltaHousehold).toHaveBeenCalledWith('111222'));
  expect(repos.upsertMember.mock.calls[0][0].adherents[0]).toMatchObject({name:'Hija ficticia',birthDate:'2012-06-15',documentNumber:'99111222'});
  expect(screen.queryByText('Inscripción completa')).toBeNull();
  await act(async()=>{finish([{id:'hija',memberId:'111223'}]);});
  expect(await screen.findByText('Inscripción completa')).toBeTruthy();
});

it('retoma la inscripción en Caja cuando ya existe el recibo de la primera cuota', async () => {
  repos.upsertMember.mockResolvedValue(host);
  repos.getMemberByNumber.mockResolvedValue(host);
  repos.familyEnrollmentPaid.mockResolvedValueOnce(true);
  repos.persistAltaHousehold.mockResolvedValue([{id:'hija',memberId:'111223'}]);
  await openFamilySignup();
  fireEvent.click(await screen.findByRole('button',{name:'Reintentar en Caja'}));
  expect(await screen.findByText('Inscripción completa')).toBeTruthy();
  expect(repos.familyEnrollmentPaid).toHaveBeenCalledWith(host.id);
  expect(repos.persistAltaHousehold).toHaveBeenCalledOnce();
});

it('al reabrir la ficha se puede reintentar completar el grupo; avisa si falla y conserva el pedido', async () => {
  membersRepo.getPendingHousehold.mockResolvedValue({integrantes:[{name:'Integrante ficticio'}]});
  membersRepo.persistAltaHousehold.mockRejectedValueOnce(new Error('Interrupción simulada')).mockResolvedValueOnce([{id:'integrante'}]);
  const completed=vi.fn();
  render(<PendingFamilyEnrollment titular={{id:'host',memberId:'111222'}} onComplete={completed}/>);
  const button=await screen.findByRole('button',{name:'Completar grupo familiar'});
  fireEvent.click(button);
  expect((await screen.findByRole('alert')).textContent).toContain('Interrupción simulada');
  fireEvent.click(button);
  await waitFor(()=>expect(completed).toHaveBeenCalledWith([{id:'integrante'}]));
  expect(screen.queryByRole('button',{name:'Completar grupo familiar'})).toBeNull();
});
