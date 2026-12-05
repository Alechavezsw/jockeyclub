// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ColoniaPortalView from './ColoniaPortalView';
import { repos } from '../data/bootstrap';

vi.mock('../lib/supabase', () => ({isSupabaseConfigured:true}));
vi.mock('../data/bootstrap', () => ({repos:{
  coloniaPortalCatalog:vi.fn(), coloniaListForMember:vi.fn(), coloniaCheckoutDetails:vi.fn(),
}}));
vi.mock('../components/MercadoPagoCheckout', () => ({
  default:({enrollmentId,amount}) => <button>{enrollmentId} ARS {amount}</button>,
}));
afterEach(() => {cleanup();vi.clearAllMocks();});

it('cobra la inscripción elegida y bloquea el segundo cobro de una inscripción en conciliación', async () => {
  repos.coloniaPortalCatalog.mockResolvedValue({seasons:[{id:'temporada'}],tariffs:[]});
  repos.coloniaListForMember.mockResolvedValue({enrollments:[
    {id:'primera',season_id:'temporada',student_name:'Alumno mensual',plan_key:'cuota',status:'confirmada'},
    {id:'segunda',season_id:'temporada',student_name:'Alumna de temporada',plan_key:'temporada',status:'pendiente_pago'},
  ]});
  repos.coloniaCheckoutDetails.mockImplementation(async (_member,id) => id === 'segunda'
    ? {charges:[],payments:[],quote:{amount:82500,interest:0}}
    : {charges:[],payments:[],held:'operacion',quote:null});
  render(<ColoniaPortalView member={{id:'tutor'}} />);
  const accountOf = async(name) => within((await screen.findByText(name)).closest('li')).getByRole('button',{name:'Cuenta'});
  fireEvent.click(await accountOf('Alumna de temporada'));
  expect(await screen.findByRole('button',{name:'segunda ARS 82500'})).toBeTruthy();
  expect(repos.coloniaCheckoutDetails).toHaveBeenCalledWith('tutor','segunda');
  fireEvent.click(screen.getByRole('button',{name:'Volver'}));
  fireEvent.click(await accountOf('Alumno mensual'));
  expect(await screen.findByText(/Administración está conciliando/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:/ARS/})).toBeNull();
  expect(screen.getByRole('button',{name:/Enviar aviso/}).disabled).toBe(true);
});
