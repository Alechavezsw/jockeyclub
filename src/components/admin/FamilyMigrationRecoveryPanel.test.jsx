// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { repos } from '../../data/bootstrap';
import FamilyMigrationRecoveryPanel from './FamilyMigrationRecoveryPanel';

vi.mock('../../data/bootstrap', () => ({ repos: {
  listFamilyMigrationRecoveryCandidates: vi.fn(),
  recoverFamilyPrincipalMigration: vi.fn(),
} }));
const candidate = {
  id:'test-recovery-uuid', member_number:'99901', full_name:'Titular sintético',
  status:'inactive', outstanding_balance:70000, active_dependents:2,
  updated_at:'2026-12-07T10:00:00Z', operation:'recover',
};
const formatCurrency = n => '$'+n;
const setup = (onChanged = vi.fn()) => render(<FamilyMigrationRecoveryPanel formatCurrency={formatCurrency} onChanged={onChanged}/>);
async function open(name='Revisar recuperación') {
  fireEvent.click(await screen.findByRole('button',{name}));
  return within(screen.getByRole('dialog'));
}
function authorize(d) {
  fireEvent.change(d.getByLabelText('Motivo de la decisión'),{target:{value:'Revisión administrativa confirmada'}});
  fireEvent.change(d.getByLabelText('Referencia de evidencia'),{target:{value:'Acta de prueba verificada'}});
  fireEvent.click(d.getByRole('checkbox'));
}
beforeEach(() => {
  repos.listFamilyMigrationRecoveryCandidates.mockResolvedValue([candidate]);
  repos.recoverFamilyPrincipalMigration.mockResolvedValue({balance_after:70000});
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('recuperación de titulares: interfaz administrativa', () => {
  it('exige motivo, evidencia y confirmación individual; guarda versión y saldo originales', async () => {
    const changed=vi.fn(); setup(changed);
    const d=await open();
    const confirm=d.getByRole('button',{name:'Confirmar recuperación'});
    expect(confirm.disabled).toBe(true);
    fireEvent.change(d.getByLabelText('Motivo de la decisión'),{target:{value:'Revisión administrativa confirmada'}});
    expect(confirm.disabled).toBe(true);
    fireEvent.change(d.getByLabelText('Referencia de evidencia'),{target:{value:'Acta de prueba verificada'}});
    expect(confirm.disabled).toBe(true);
    fireEvent.click(d.getByRole('checkbox'));
    expect(confirm.disabled).toBe(false);
    repos.listFamilyMigrationRecoveryCandidates.mockResolvedValue([{...candidate,operation:'finish'}]);
    fireEvent.click(confirm);
    await screen.findByText(/Operación registrada. Saldo conservado/);
    expect(repos.recoverFamilyPrincipalMigration).toHaveBeenCalledTimes(1);
    expect(repos.recoverFamilyPrincipalMigration).toHaveBeenCalledWith(candidate.id,expect.objectContaining({
      action:'recover',reason:'Revisión administrativa confirmada',evidence:'Acta de prueba verificada',
      expectedBalance:70000,expectedUpdatedAt:candidate.updated_at,requestId:expect.any(String)
    }));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('button',{name:'Volver al circuito normal'})).toBeTruthy();
  });
  it('cancelar o buscar otro titular no genera mutaciones',async()=>{
    setup();const d=await open();
    authorize(d);fireEvent.click(d.getByRole('button',{name:'Cancelar'}));
    expect(repos.recoverFamilyPrincipalMigration).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('searchbox'),{target:{value:'ausente'}});
    expect(screen.queryByRole('button',{name:'Revisar recuperación'})).toBeNull();
    expect(screen.getByText('0 de 1 candidatos.')).toBeTruthy();
  });
  it('una respuesta perdida conserva la clave de idempotencia al reintentar',async()=>{
    repos.recoverFamilyPrincipalMigration.mockRejectedValueOnce(new Error('Conexión interrumpida'));
    setup();const d=await open();authorize(d);
    const confirm=d.getByRole('button',{name:'Confirmar recuperación'});
    fireEvent.click(confirm);await screen.findByRole('alert');
    fireEvent.click(confirm);
    await screen.findByText(/Operación registrada/);
    expect(repos.recoverFamilyPrincipalMigration).toHaveBeenCalledTimes(2);
    expect(repos.recoverFamilyPrincipalMigration.mock.calls[0][1].requestId)
      .toBe(repos.recoverFamilyPrincipalMigration.mock.calls[1][1].requestId);
  });
  it('rechaza confirmación con ficha vencida y exige nueva lectura',async()=>{
    repos.recoverFamilyPrincipalMigration.mockRejectedValueOnce(new Error('La ficha o el saldo cambió. Volvé a revisar.'));
    setup();const d=await open();authorize(d);
    const confirm=d.getByRole('button',{name:'Confirmar recuperación'});
    fireEvent.click(confirm);
    await screen.findByRole('alert');expect(confirm.disabled).toBe(true);
    const latest={...candidate,outstanding_balance:12000,updated_at:'2026-12-07T10:05:00Z'};
    repos.listFamilyMigrationRecoveryCandidates.mockResolvedValue([latest]);
    fireEvent.click(d.getByRole('button',{name:'Volver a consultar ficha'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    const refreshed=await open();expect(refreshed.getByText(/Saldo actual: \$12000/)).toBeTruthy();
    expect(refreshed.getByRole('button',{name:'Confirmar recuperación'}).disabled).toBe(true);
    authorize(refreshed);fireEvent.click(refreshed.getByRole('button',{name:'Confirmar recuperación'}));
    await screen.findByText(/Operación registrada/);
    expect(repos.recoverFamilyPrincipalMigration.mock.calls[1][1]).toMatchObject({expectedBalance:12000,expectedUpdatedAt:latest.updated_at});
    expect(repos.recoverFamilyPrincipalMigration.mock.calls[1][1].requestId).not.toBe(repos.recoverFamilyPrincipalMigration.mock.calls[0][1].requestId);
  });
  it('el retorno muestra el período habilitado y conserva la deuda deportiva',async()=>{
    repos.listFamilyMigrationRecoveryCandidates.mockResolvedValue([{...candidate,operation:'finish',outstanding_balance:12000}]);
    repos.recoverFamilyPrincipalMigration.mockResolvedValue({balance_after:12000,resume_from:'2027-01'});
    setup();const d=await open('Volver al circuito normal');
    expect(d.getByText(/El tenis comprobado no bloquea el cierre/)).toBeTruthy();
    authorize(d);fireEvent.click(d.getByRole('button',{name:'Confirmar retorno'}));
    await screen.findByText(/Liquidación desde 2027-01/);
    expect(repos.recoverFamilyPrincipalMigration).toHaveBeenCalledWith(candidate.id,expect.objectContaining({action:'finish',expectedBalance:12000}));
  });
});
