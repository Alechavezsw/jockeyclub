// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { MemberReactivateModal } from './MemberAdminModals';
import { repos } from '../../data/bootstrap';
import FamilyReinstatementAudit from './FamilyReinstatementAudit';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  listFamilyAuditCases: vi.fn(), resolveFamilyAuditCase: vi.fn(), getMember: vi.fn(),
  listFeeLedgerLinesByMemberNumber: vi.fn(),getLilaDeudaAnterior: vi.fn(),listHouseholdByPrincipal: vi.fn(),
  getMemberByNumber: vi.fn(),getLilaGrupoFamiliar: vi.fn(),getInactiveDebtPlan: vi.fn(),
} }));
const wizard = vi.hoisted(() => ({ member: null }));
vi.mock('./FamilyReinstatementWizard', () => ({ default: props => {
  wizard.member = props.member;
  return <section aria-label="Circuito familiar">
    <button type="button" onClick={props.onCancel}>Cancelar</button>
    {props.onReviewFamily && <button type="button" onClick={() => props.onReviewFamily(props.member)}>Revisar vínculo familiar</button>}
  </section>;
} }));
const example = {
  id:'ficha-ficticia',member_number:'101',full_name:'Integrante de prueba',signals:['lila'],
  principal:null,lila:'202',corte:'2026-11-03',target_name:'Titular de prueba',target_operational:true,
  candidate:'202',block_reason:null,version:'v1',operational:false,status:'inactive',baja:'2025-11-01',
};
const page = row => ({ total:1, page:1, rows:[row] });
beforeEach(() => {
  repos.listFamilyAuditCases.mockResolvedValue(page(example));
  repos.resolveFamilyAuditCase.mockResolvedValue({ id:example.id, principal:'202',groupName:'Familia de prueba' });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('remediación en el padrón', () => {
  it('abre la revisión del socio derivado desde reincorporación con una búsqueda de todos los inactivos', async () => {
    render(<FamilyReinstatementAudit initialMemberNumber="101" />);
    await screen.findByText(/Integrante de prueba · Nº 101/);
    expect(repos.listFamilyAuditCases).toHaveBeenCalledWith({ status: 'inactivos', search: '101', page: 1 });
    expect(screen.getByRole('combobox', { name: 'Estado de revisión' }).value).toBe('inactivos');
    expect(screen.getByRole('searchbox', { name: 'Nombre, Nº de socio o titular' }).value).toBe('101');
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
  });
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

function AuditDesk({ onCompleted, onReviewFamily }) {
  const [selected,setSelected] = useState(null);
  return <>
    <FamilyReinstatementAudit onReactivate={setSelected} />
    <MemberReactivateModal open={Boolean(selected)} initialMember={selected}
      members={[]} onClose={() => setSelected(null)} onCompleted={onCompleted} onReviewFamily={onReviewFamily} />
  </>;
}

describe('entrada de auditoría al trámite habitual', () => {
  const fresh = { id:example.id,memberId:'101',name:example.full_name,status:'inactive',bajaFecha:example.baja,
    familyPrincipalNumber:'202',tier:'grupo_familiar_familiar',outstandingBalance:0 };
  beforeEach(() => {
    repos.getMember.mockResolvedValue(fresh);
    repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
    repos.getLilaDeudaAnterior.mockResolvedValue(null);
    repos.getInactiveDebtPlan.mockResolvedValue(null);
    repos.getLilaGrupoFamiliar.mockResolvedValue(null);
    repos.getMemberByNumber.mockResolvedValue(null);
    repos.listHouseholdByPrincipal.mockResolvedValue([]);
  });

  it('abre la ficha exacta desde auditoría y cancelar no inicia una reincorporación', async () => {
    const onCompleted = vi.fn();
    render(<AuditDesk onCompleted={onCompleted} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar reincorporación' }));
    await screen.findByRole('region', { name: 'Circuito familiar' });
    expect(repos.getMember).toHaveBeenCalledWith(example.id);
    expect(wizard.member).toMatchObject(fresh);
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onCompleted).not.toHaveBeenCalled();
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
  });

  it('el modal permite devolver la ficha consultada a revisión sin modificar el grupo', async () => {
    const onReviewFamily = vi.fn();
    const onCompleted = vi.fn();
    render(<AuditDesk onCompleted={onCompleted} onReviewFamily={onReviewFamily} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar reincorporación' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Revisar vínculo familiar' }));
    expect(onReviewFamily).toHaveBeenCalledExactlyOnceWith({ ...fresh, feeLedgerLines: [] });
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('una lectura fallida o una ficha ya activa no abre el circuito financiero', async () => {
    repos.getMember.mockRejectedValueOnce(Error('Ficha no disponible'))
      .mockResolvedValueOnce({ ...fresh, status: 'active', bajaFecha: null });
    render(<AuditDesk onCompleted={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar reincorporación' }));
    expect(await screen.findByText('Ficha no disponible')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Circuito familiar' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a consultar' }));
    await screen.findByText(/No está de baja/);
    expect(screen.queryByRole('region', { name: 'Circuito familiar' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Volver al circuito normal' })).toBeNull();
  });
  it.each([{status:'active',operational:true},{status:'pending',operational:false}])(
    'omite la acción para casos fuera del circuito %j',async fields => {
      repos.listFamilyAuditCases.mockResolvedValue(page({...example,...fields,baja:null}));
      render(<AuditDesk onCompleted={vi.fn()} />);
      await screen.findByText(/Integrante de prueba · Nº 101/);
      expect(screen.queryByRole('button',{name:'Iniciar reincorporación'})).toBeNull();
    });
});
