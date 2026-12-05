// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setRuntimeTierCatalog } from '../domain/members/tiers';
import ColoniaAccountCheckout from './ColoniaAccountCheckout';

vi.mock('../hooks/useMemberDuesStanding',()=>({useMemberDuesStanding:member=>({member,pending:false})}));
vi.mock('./MercadoPagoCheckout',()=>({default:({label,chargeBreakdown})=><button data-scopes={chargeBreakdown.items.map(x=>x.scope).join(',')}>{label}</button>}));
afterEach(()=>{cleanup();setRuntimeTierCatalog(null);vi.useRealTimers();});
it('permite elegir cuota social, tenis o ambos al pagar una inscripción desde el portal',()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([{id:'socio_familiar',name:'SOCIO FAMILIAR',monthlyDues:70000},{id:'abono_tenis',name:'ABONO TENIS',monthlyDues:12000}]);
  const member={id:'sintetico',memberId:'PRUEBA',tier:'socio_familiar',status:'active',outstandingBalance:82000,
    cuotaCategories:['SOCIO FAMILIAR','ABONO TENIS'],nextDueDate:'2026-12-10',
    duesOpenPeriods:[{dueOn:'2026-12-10',capital:82000,capitalOpen:82000,lateBase:70000}],
    feeLedgerLines:[{type:'Cuota (SOCIO FAMILIAR)',date:'2026-12-01',amount:70000,pending:70000},
      {type:'Cuota (ABONO TENIS)',date:'2026-12-01',amount:12000,pending:12000}]};
  render(<ColoniaAccountCheckout member={member} enrollmentId="inscripcion" coloniaAmount={50000}/>);
  expect(screen.queryByRole('button')).toBeNull();
  fireEvent.click(screen.getByLabelText(/Cuota social/));
  expect(screen.getByRole('button',{name:/120.000/}).dataset.scopes).toBe('cuota_social');
  fireEvent.click(screen.getByLabelText(/Abono de tenis/));
  expect(screen.getByRole('button',{name:/132.000/}).dataset.scopes).toBe('cuota_social,abono_tenis');
  fireEvent.click(screen.getByLabelText(/Cuota social/));
  expect(screen.getByRole('button',{name:/62.000/}).dataset.scopes).toBe('abono_tenis');
});
