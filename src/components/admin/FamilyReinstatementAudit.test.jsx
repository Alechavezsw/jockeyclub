// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { repos } from '../../data/bootstrap';
import FamilyReinstatementAudit from './FamilyReinstatementAudit';

vi.mock('../../data/bootstrap', () => ({ repos: {
  listFamilyAuditCases: vi.fn(), resolveFamilyAuditCase: vi.fn(),
} }));
const example = {
  id:'ficha-ficticia',member_number:'101',full_name:'Integrante de prueba',signals:['lila'],
  principal:null,lila:'202',corte:'2026-11-03',target_name:'Titular de prueba',target_operational:true,
  candidate:'202',block_reason:null,version:'v1',
};
const page = row => ({ total:1, page:1, rows:[row] });
beforeEach(() => {
  repos.listFamilyAuditCases.mockResolvedValue(page(example));
  repos.resolveFamilyAuditCase.mockResolvedValue({ id:example.id, principal:'202',groupName:'Familia de prueba' });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('remediación en el padrón', () => {
  it('requiere confirmar el titular y registrar el motivo antes de guardar y refrescar', async () => {
    const onCorrected = vi.fn();
    render(<FamilyReinstatementAudit onCorrected={onCorrected} />);
    fireEvent.click(await screen.findByRole('button',{name:'Revisar corrección'}));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(/Titular de prueba · Nº 202/)).toBeTruthy();
    const button = dialog.getByRole('button',{name:'Confirmar cambio'});
    expect(button.disabled).toBe(true);
    fireEvent.change(dialog.getByRole('textbox'),{target:{value:'Constancia verificada'}});
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
    repos.listFamilyAuditCases.mockResolvedValue({total:0,page:1,rows:[]});
    fireEvent.click(button);
    await screen.findByText(/Cambio de titular registrado/);
    expect(repos.resolveFamilyAuditCase).toHaveBeenCalledWith(example,'corregir','Constancia verificada');
    expect(onCorrected).toHaveBeenCalledWith({id:example.id,principal:'202',groupName:'Familia de prueba'});
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/No hay casos/)).toBeTruthy();
  });
  it('conservar y cancelar no modifican el vínculo', async () => {
    const onCorrected=vi.fn();
    render(<FamilyReinstatementAudit onCorrected={onCorrected} />);
    fireEvent.click(await screen.findByRole('button',{name:'Conservar vínculo'}));
    fireEvent.click(screen.getByRole('button',{name:'Cancelar'}));
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Conservar vínculo'}));
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'),{target:{value:'Contacto con el titular'}});
    fireEvent.click(screen.getByRole('button',{name:'Registrar revisión'}));
    await screen.findByText(/Se conserva el vínculo/);
    expect(repos.resolveFamilyAuditCase).toHaveBeenCalledWith(example,'conservar','Contacto con el titular');
    expect(onCorrected).not.toHaveBeenCalled();
  });
  it('muestra las decisiones previas para consulta', async () => {
    repos.listFamilyAuditCases.mockResolvedValue(page({...example,decision:'reorganizar_grupo_familiar'}));
    const onOpenProfile=vi.fn();
    render(<FamilyReinstatementAudit onOpenProfile={onOpenProfile} />);
    fireEvent.change(screen.getByRole('combobox'),{target:{value:'administrativos'}});
    fireEvent.click(await screen.findByRole('button',{name:'Ver ficha'}));
    expect(onOpenProfile).toHaveBeenCalledWith('101');
    expect(await screen.findByText(/Decisión administrativa registrada/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Revisar corrección'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Conservar vínculo'})).toBeNull();
  });
  it('una falla de lectura se puede reintentar y una revisión vencida vuelve a consultar', async () => {
    repos.listFamilyAuditCases.mockRejectedValueOnce(Error('Lectura interrumpida'));
    repos.resolveFamilyAuditCase.mockRejectedValueOnce(Error('La revisión cambió.'));
    render(<FamilyReinstatementAudit />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Lectura interrumpida/);
    fireEvent.click(screen.getByRole('button',{name:'Actualizar'}));
    fireEvent.click(await screen.findByRole('button',{name:'Revisar corrección'}));
    fireEvent.change(within(screen.getByRole('dialog')).getByRole('textbox'),{target:{value:'Constancia anterior'}});
    fireEvent.click(screen.getByRole('button',{name:'Confirmar cambio'}));
    fireEvent.click(await screen.findByRole('button',{name:'Volver a consultar'}));
    await waitFor(() => expect(repos.listFamilyAuditCases).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(repos.resolveFamilyAuditCase).toHaveBeenCalledTimes(1);
  });
});
