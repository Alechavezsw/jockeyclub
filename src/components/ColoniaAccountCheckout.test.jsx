// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setRuntimeTierCatalog } from '../domain/members/tiers';
import { coloniaAccountStudents } from '../data/repos/colonia';
import ColoniaAccountCheckout from './ColoniaAccountCheckout';

vi.mock('../data/repos/colonia',()=>({coloniaAccountStudents:vi.fn()}));
vi.mock('../hooks/useMemberDuesStanding',()=>({useMemberDuesStanding:member=>({member,pending:false})}));
vi.mock('./MercadoPagoCheckout',()=>({default:({label,chargeBreakdown,enrollmentIds,mode})=><button data-mode={mode} data-students={(enrollmentIds||[]).join(',')} data-scopes={chargeBreakdown.items.map(x=>x.scope).join(',')}>{label}</button>}));
afterEach(()=>{cleanup();setRuntimeTierCatalog(null);vi.useRealTimers();});
it.each(['redirect','qr'])('permite elegir cuota social, tenis y hermanos en %s',async(mode)=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([{id:'socio_familiar',name:'SOCIO FAMILIAR',monthlyDues:70000},{id:'abono_tenis',name:'ABONO TENIS',monthlyDues:12000}]);
  const member={id:'sintetico',memberId:'PRUEBA',tier:'socio_familiar',status:'active',outstandingBalance:82000,
    cuotaCategories:['SOCIO FAMILIAR','ABONO TENIS'],nextDueDate:'2026-12-10',
    duesOpenPeriods:[{dueOn:'2026-12-10',capital:82000,capitalOpen:82000,lateBase:70000}],
    feeLedgerLines:[{type:'Cuota (SOCIO FAMILIAR)',date:'2026-12-01',amount:70000,pending:70000},
      {type:'Cuota (ABONO TENIS)',date:'2026-12-01',amount:12000,pending:12000}]};
  coloniaAccountStudents.mockResolvedValue({member,students:[{id:'inscripcion',name:'Alumna Uno',amount:50000},{id:'otro',name:'Alumno Dos',amount:50000}]});
  render(<ColoniaAccountCheckout member={mode==='qr'?null:member} mode={mode} enrollmentId="inscripcion" coloniaAmount={50000}/>);
  if(mode==='qr') await act(async()=>fireEvent.click(screen.getByRole('button',{name:/Sumar cuota/})));
  expect(screen.queryByRole('button')).toBeNull();
  fireEvent.click(screen.getByLabelText(/Cuota social/));
  expect(screen.getByRole('button',{name:/120.000/}).dataset.scopes).toBe('cuota_social');
  fireEvent.click(screen.getByLabelText(/Abono de tenis/));
  expect(screen.getByRole('button',{name:/132.000/}).dataset.scopes).toBe('cuota_social,abono_tenis');
  if(mode==='redirect') await act(async()=>fireEvent.click(screen.getByRole('button',{name:/Ver hermanos/})));
  fireEvent.click(screen.getByLabelText(/Alumno Dos/));
  const checkout=screen.getByRole('button',{name:/182.000/});
  expect(checkout.dataset.mode).toBe(mode);
  expect(checkout.dataset.students).toBe('inscripcion,otro');
  fireEvent.click(screen.getByLabelText(/Alumno Dos/));
  fireEvent.click(screen.getByLabelText(/Cuota social/));
  expect(screen.getByRole('button',{name:/62.000/}).dataset.scopes).toBe('abono_tenis');
});
