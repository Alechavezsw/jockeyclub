// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FamilyReinstatementWizard from './FamilyReinstatementWizard';
import { repos } from '../../data/bootstrap';
import { downloadReinstatementUpdatePdf } from '../../domain/accounting/exportReinstatementUpdatePdf';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';

vi.mock('../../data/bootstrap', () => ({ repos: {
  prepareFamilyReinstatement: vi.fn(), confirmFamilyReinstatement: vi.fn(), quoteReinstatementAddedMonths: vi.fn(),
  listFamilyAuditCases: vi.fn(), resolveFamilyAuditCase: vi.fn(), searchMembersHistorical: vi.fn(), reviewReinstatementMember: vi.fn(),
  suggestReinstatementMembers: vi.fn(),
} }));
vi.mock('../../domain/accounting/exportReinstatementUpdatePdf', async importOriginal => ({
  ...await importOriginal(), downloadReinstatementUpdatePdf: vi.fn(),
}));
vi.mock('../../domain/members/exportPaymentReceiptPdf', () => ({ downloadPaymentReceiptPdf: vi.fn() }));

const ids = ['90000000-0000-4000-8000-000000090001', '90000000-0000-4000-8000-000000090002',
  '90000000-0000-4000-8000-000000090003', '90000000-0000-4000-8000-000000090004'];
const member = { id: ids[0], memberId: '90001', name: 'Titular sintético' };
function makePreview(overrides = {}) {
  return {
    requestedMemberId: member.id,
    member: { id: member.id, memberNumber: '90001', name: member.name, status: 'inactive', tier: 'socio_familiar', balance: 100000 },
    household: [
      { id: ids[0], memberNumber: '90001', name: 'Titular sintético', status: 'inactive', balance: 100000, eligible: true, principal: true },
      { id: ids[1], memberNumber: '90002', name: 'Integrante sintético', status: 'inactive', balance: 0, eligible: true, principal: false },
      { id: ids[2], memberNumber: '90003', name: 'Persona ya activa', status: 'active', balance: 0, eligible: false, principal: false },
      { id: ids[3], memberNumber: '90004', name: 'Ficha a revisar', status: 'inactive', balance: 10000, eligible: false, reason: 'Tiene una cuenta propia que requiere revisión', principal: false },
    ],
    snapshot: 'snapshot-1', balance: 100000,
    update: { available: false, reason: 'Saldo revisado; se conserva.' },
    canDiscount: true, blockers: [], plan: null, activationOnly: false, canActivateWithoutPayment: false,
    ...overrides,
  };
}
function makeUpdate(overrides = {}) {
  return {
    available: true, balanceAfter: 154000, adjustment: 54000, periods: ['2026-10', '2026-11'],
    capitalTotal: 140000, surchargeTotal: 14000, unallocatedBalance: 0, creditsPreserved: 0,
    policy: 'reinstatement_70000_oct2026', reason: 'Períodos documentados; tarifa autorizada para reincorporación.',
    rows: [
      { period: '2026-10', dueOn: '2026-10-10', status: 'full', source: 'ledger',
        originalCapital: 50000, originalSurcharge: 0, originalTotal: 50000,
        capital: 70000, surcharge: 7000, total: 77000, adjustment: 27000, reason: 'Mes completo vencido.' },
      { period: '2026-11', dueOn: '2026-11-10', status: 'full', source: 'history',
        originalCapital: 50000, originalSurcharge: 0, originalTotal: 50000,
        capital: 70000, surcharge: 7000, total: 77000, adjustment: 27000, reason: 'Mes completo vencido.' },
    ],
    ...overrides,
  };
}
function makeCategoryPreview() {
  const source = makePreview();
  const household = source.household.map((person, index) => ({
    ...person, name: index === 0 ? member.name : `Familiar de prueba ${index}`,
    status: 'inactive', operational: false, reactivatable: true, eligible: true, reason: null,
    tier: 'socio_individual', balance: index === 0 ? source.balance : 0,
    categoryCorrection: { fromTier: 'socio_individual', fromLabel: 'SOCIO INDIVIDUAL',
      toTier: index === 0 ? 'socio_familiar' : 'grupo_familiar_familiar',
      toLabel: index === 0 ? 'SOCIO FAMILIAR' : 'GRUPO FAMILIAR (Familiar)',
      reason: 'La categoría familiar ya está documentada en la ficha.' },
  }));
  return { ...source, member: { ...source.member, tier: 'socio_individual', categoryCorrection: household[0].categoryCorrection }, household };
}
function success(payload) {
  return { alreadyApplied: false, operational: true, memberId: payload.memberId,
    householdIds: payload.householdIds, balanceBefore: payload.expectedBalance, balanceAfter: 0, discount: payload.discount.amount,
    payment: payload.payment ? { id: 'payment-test', receiptNumber: 'REC-TEST-90001', amount: payload.payment.amount, journalEntryId: 'journal-test' } : null,
    plan: payload.plan ? { id: 'plan-test', status: 'active', originalAmount: 90000.01, outstandingAmount: 90000.01,
      installments: payload.plan.installments.map((row, index) => ({ ...row, id: `installment-${index}`, number: index + 1, paid: 0, pending: row.amount })) } : null,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T12:00:00Z'));
  repos.prepareFamilyReinstatement.mockResolvedValue(makePreview());
  repos.suggestReinstatementMembers.mockResolvedValue([]);
  repos.confirmFamilyReinstatement.mockImplementation(async payload => success(payload));
  downloadPaymentReceiptPdf.mockResolvedValue('recibo.pdf');
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); });

async function start(props = {}) {
  const onCompleted = props.onCompleted || vi.fn();
  const view = render(<FamilyReinstatementWizard member={member} onCancel={vi.fn()} {...props} onCompleted={onCompleted} />);
  expect(repos.prepareFamilyReinstatement).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Actualización de deuda' }));
  await screen.findByRole('button', { name: 'Reincorporar grupo familiar' });
  return { ...view, onCompleted };
}
function family() { fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' })); }
function discountStep() { fireEvent.click(screen.getByRole('button', { name: 'Continuar al descuento' })); }
function settlement() { fireEvent.click(screen.getByRole('button', { name: 'Continuar al pago o plan' })); }
function reason() { fireEvent.change(screen.getByRole('textbox', { name: 'Motivo de reincorporación' }), { target: { value: 'Solicitud familiar documentada de prueba' } }); }
function cash() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Medio de pago' }), { target: { value: 'efectivo' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmo que recibí el efectivo' }));
}
function review() { fireEvent.click(screen.getByRole('button', { name: 'Revisar y confirmar' })); }

describe('trámite familiar con cierre atómico', () => {
  it('descarga la propuesta revisada sin confirmar una operación', async () => {
    const update = makeUpdate();
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ update }));
    await start();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar actualización en PDF' }));
    await waitFor(() => expect(downloadReinstatementUpdatePdf).toHaveBeenCalledWith({
      member: makePreview().member, update, balance: 100000, applied: false,
    }));
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it.each(['historial','padrón'])('selecciona desde %s en el mismo trámite y aplica el vínculo únicamente al confirmar', async sourceName => {
    const source = makeCategoryPreview();
    const [holder, child] = source.household;
    repos.prepareFamilyReinstatement.mockResolvedValue({ ...source, household: [holder] });
    const historyVersion = sourceName === 'historial' ? 'v1' : null;
    repos.listFamilyAuditCases.mockResolvedValue({ rows: [{ id: child.id, member_number: child.memberNumber, full_name: child.name,
      candidate: holder.memberNumber, version: 'v1', signals: ['lila'] }], page: 1, total: 1 });
    repos.searchMembersHistorical.mockResolvedValue([{ id: child.id, name: child.name, memberId: child.memberNumber }]);
    repos.reviewReinstatementMember.mockResolvedValue({ ...child, version:'v2', historyVersion, toLabel:'Grupo familiar', toTier:'grupo_familiar_familiar' });
    await start({ canReviewFamily: true }); family();
    expect(screen.queryByRole('link')).toBeNull();
    if (historyVersion) {
      fireEvent.click(screen.getByRole('button', { name:'Buscar grupo anterior' }));
      fireEvent.click(await screen.findByRole('button',{ name:'Revisar vínculo' }));
    } else {
      fireEvent.click(screen.getByRole('button',{ name:'Vincular una ficha existente' }));
      fireEvent.change(screen.getByLabelText('Buscar integrante por número, nombre o DNI'),{target:{value:child.memberNumber}});
      fireEvent.click(screen.getByRole('button',{name:'Buscar en el padrón'}));
      fireEvent.click(await screen.findByRole('button',{name:new RegExp(child.memberNumber)}));
    }
    fireEvent.change(await screen.findByRole('textbox',{name:/Motivo para vincular/}),{target:{value:'Vínculo revisado en el padrón'}});
    fireEvent.click(screen.getByRole('button',{name:'Sumar al trámite'}));
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    expect(repos.resolveFamilyAuditCase).not.toHaveBeenCalled();
    discountStep(); settlement(); reason(); cash(); review();
    expect(screen.getByText(/Se vinculará a/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Cobrar y reincorporar grupo'}));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      householdIds:[holder.id,child.id], familyDraft:{promote:false,links:[{
        id:child.id,version:'v2',historyVersion,reason:'Vínculo revisado en el padrón',
      }]},
    }));
  });

  it('muestra el saldo íntegro al elegir la autorización administrativa y envía solo esa operación', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ canReinstateWithOpenDebt: true }));
    await start(); family(); discountStep(); settlement();
    fireEvent.click(screen.getByRole('radio', { name: /Regularización administrativa con deuda pendiente/ }));
    expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    reason(); review();
    expect(screen.getByText('Saldo que conserva la cuenta').nextElementSibling.textContent).toContain('100.000,00');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reincorporación administrativa' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledWith(expect.objectContaining({
      resolution: 'administrative', expectedBalance: 100000, updateDebt: false, discount: { amount: 0, reason: '' },
      payment: null, plan: null,
    }));
  });

  it.each([
    ['AMET', 'socio_familiar_amet', 'grupo_familiar_amet', 100000],
    ['vitalicio', 'socio_vitalicio', 'grupo_familiar_vitalicio', 0],
    ['fundador', 'fundador', 'grupo_familiar_fundador', 0],
  ])('presenta la categoría %s validada por el servidor y conserva el circuito de su cuenta', async (label, principalTier, dependentTier, balance) => {
    const data = makeCategoryPreview();
    data.balance = balance;
    data.canDiscount = false;
    data.canActivateWithoutPayment = balance === 0;
    data.household = data.household.map((person, index) => ({ ...person, balance: index === 0 ? balance : 0,
      categoryCorrection: { ...person.categoryCorrection, toTier: index === 0 ? principalTier : dependentTier,
        toLabel: index === 0 ? `Titular ${label}` : `Integrante ${label}` } }));
    data.member = { ...data.member, balance, categoryCorrection: data.household[0].categoryCorrection };
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    await start(); family();
    expect(screen.getByText(`Categoría al confirmar: SOCIO INDIVIDUAL → Titular ${label}.`)).toBeTruthy();
    for (const person of data.household.slice(1)) fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`Nº ${person.memberNumber}`) }));
    discountStep(); settlement(); reason();
    if (balance) cash();
    else expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    review();
    expect(screen.getAllByText(/^Categoría al confirmar:/)).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: balance ? 'Cobrar y reincorporar grupo' : 'Reincorporar grupo familiar', exact: true }));
    await screen.findByText('Grupo reincorporado');
    const payload = repos.confirmFamilyReinstatement.mock.calls[0][0];
    expect(payload.householdIds).toEqual(ids);
    expect(payload.payment).toEqual(balance ? expect.objectContaining({ amount: balance }) : null);
    expect(payload.updateDebt).toBe(false);
    expect(payload).not.toHaveProperty('tier');
    expect(payload).not.toHaveProperty('categoryCorrections');
  });

  it('deriva una ficha sin titular comprobado a revisión sin cobrar ni activar', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ needsFamilyReview: true, blockers: [] }));
    const { onCompleted } = await start({ canReviewFamily: true });
    expect(screen.getByText(/Ficha a revisar:/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }).disabled).toBe(true);
    expect(screen.getByLabelText('Buscar titular por número, nombre o DNI')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Buscar en el padrón' })).toBeTruthy();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    expect(onCompleted).not.toHaveBeenCalled();
    expect(screen.queryByText('Grupo reincorporado')).toBeNull();
  });

  it('explica cómo revisar el vínculo cuando el contenedor no ofrece navegación directa', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ needsFamilyReview: true,
      blockers: ['Falta verificar al titular documentado.'] }));
    await start();
    expect(screen.getByText(/Primero identificá al titular del grupo/)).toBeTruthy();
    expect(screen.getByText(/Administración puede identificar al titular/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Revisar vínculo familiar' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }).disabled).toBe(true);
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('una ficha activa con vínculo roto se presenta para revisión y no como titular confirmado', async () => {
    const data = makePreview({ needsFamilyReview: true, activationOnly: true,
      blockers: ['El titular documentado no tiene ficha en Connect.'] });
    data.member = { ...data.member, status: 'active', operational: true };
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    await start({ canReviewFamily: true });
    expect(screen.getByText(/Ficha a revisar:/)).toBeTruthy();
    expect(screen.queryByText(/El titular ya está activo/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Buscar en el padrón' })).toBeTruthy();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it.each(['pago', 'plan'])('permite seleccionar tres integrantes validados y confirma sus categorías familiares junto con el %s', async mode => {
    const data = makeCategoryPreview();
    const original = structuredClone(data);
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    repos.confirmFamilyReinstatement.mockImplementation(async payload => {
      const saved = success(payload);
      return { ...saved, balanceAfter: payload.plan ? 100000 : 0,
        plan: saved.plan ? { ...saved.plan, originalAmount: 100000, outstandingAmount: 100000 } : null,
        categoryCorrections: data.household.filter(person => payload.householdIds.includes(person.id))
          .map(person => ({ memberId: person.id, memberNumber: person.memberNumber, ...person.categoryCorrection })),
      };
    });
    const { onCompleted } = await start();
    family();
    expect(screen.getAllByText(/^Categoría al confirmar:/)).toHaveLength(4);
    expect(screen.getByText(/Las categorías indicadas se corrigen al confirmar este trámite/)).toBeTruthy();
    for (const person of data.household.slice(1)) {
      const checkbox = screen.getByRole('checkbox', { name: new RegExp(`Nº ${person.memberNumber}`) });
      expect(checkbox.disabled).toBe(false);
      expect(checkbox.checked).toBe(false);
      fireEvent.click(checkbox);
    }
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    expect(data).toEqual(original);
    discountStep(); settlement(); reason();
    if (mode === 'pago') {
      expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(true);
      cash();
    } else {
      fireEvent.click(screen.getByRole('radio', { name: 'Acordar un plan de pagos' }));
      expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(true);
      fireEvent.change(screen.getByRole('textbox', { name: 'Referencia del acuerdo' }), { target: { value: 'Convenio familiar de prueba 90001' } });
    }
    review();
    expect(screen.getAllByText(/^Categoría al confirmar:/)).toHaveLength(4);
    expect(onCompleted).not.toHaveBeenCalled();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: mode === 'pago' ? 'Cobrar y reincorporar grupo' : 'Confirmar plan y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    const payload = repos.confirmFamilyReinstatement.mock.calls[0][0];
    expect(payload.householdIds).toEqual(ids);
    expect(payload.resolution).toBe(mode === 'pago' ? 'pay' : 'plan');
    expect(payload).not.toHaveProperty('categoryCorrections');
    expect(payload).not.toHaveProperty('tier');
    expect(screen.getByText('Categorías familiares confirmadas')).toBeTruthy();
    expect(screen.getAllByText(/Categoría corregida:/)).toHaveLength(4);
    expect(data).toEqual(original);
    expect(onCompleted).toHaveBeenCalledOnce();
  });

  it('no habilita un integrante por tener saldo cero ni por una corrección propuesta si el servidor lo declaró no elegible', async () => {
    const data = makeCategoryPreview();
    data.household[1] = { ...data.household[1], eligible: false, categoryCorrection: null,
      reason: 'Falta evidencia de categoría familiar.' };
    data.household[2] = { ...data.household[2], eligible: false, reason: 'El vínculo requiere revisión.' };
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    await start(); family();
    for (const number of ['90002', '90003']) {
      const checkbox = screen.getByRole('checkbox', { name: new RegExp(`Nº ${number}`) });
      expect(checkbox.disabled).toBe(true);
      checkbox.click();
      expect(checkbox.checked).toBe(false);
    }
    expect(screen.getByText('Falta evidencia de categoría familiar.')).toBeTruthy();
    expect(screen.getByText('El vínculo requiere revisión.')).toBeTruthy();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('un pago rechazado mantiene las categorías como propuesta y no anuncia la reincorporación', async () => {
    const data = makeCategoryPreview();
    const original = structuredClone(data);
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    repos.confirmFamilyReinstatement.mockRejectedValueOnce(new Error('No se pudo verificar el pago.'));
    const { onCompleted } = await start();
    family();
    fireEvent.click(screen.getByRole('checkbox', { name: /Nº 90002/ }));
    discountStep(); settlement(); reason(); cash(); review();
    expect(screen.getAllByText(/^Categoría al confirmar:/)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('No se pudo verificar el pago.');
    expect(screen.queryByText('Categorías familiares confirmadas')).toBeNull();
    expect(screen.queryByText('Grupo reincorporado')).toBeNull();
    expect(data).toEqual(original);
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('no ofrece confirmar una corrección de categoría sin una descripción verificable', async () => {
    const data = makeCategoryPreview();
    data.household[1].categoryCorrection = { fromTier: 'socio_individual', toTier: 'grupo_familiar_familiar' };
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    render(<FamilyReinstatementWizard member={member} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualización de deuda' }));
    await screen.findByText(/No se pudo verificar la corrección de categoría del grupo/);
    expect(screen.queryByRole('button', { name: 'Reincorporar grupo familiar' })).toBeNull();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('muestra el detalle enviado por el servidor, conserva parciales, saldados, crédito y saldo sin mes aunque la categoría anterior sea individual', async () => {
    const source = makePreview();
    const update = makeUpdate({ balanceAfter: 280000, adjustment: 42000, capitalTotal: 240000,
      surchargeTotal: 10000, unallocatedBalance: 40000, creditsPreserved: 10000,
      periods: ['2026-09', '2026-10', '2026-12'], rows: [
        { period: '2026-08', dueOn: '2026-08-10', status: 'settled', source: 'period',
          originalCapital: 0, originalSurcharge: 0, originalTotal: 0, capital: 0, surcharge: 0, total: 0,
          adjustment: 0, reason: 'La obligación ya fue cubierta.' },
        { period: '2026-09', dueOn: '2026-09-10', status: 'full', source: 'history',
          originalCapital: 50000, originalSurcharge: 0, originalTotal: 50000, capital: 70000, surcharge: 0,
          total: 70000, adjustment: 20000, reason: 'Cuota anterior a octubre de 2026.' },
        { period: '2026-10', dueOn: '2026-10-10', status: 'full', source: 'ledger',
          originalCapital: 50000, originalSurcharge: 5000, originalTotal: 55000, capital: 70000, surcharge: 7000,
          total: 77000, adjustment: 22000, reason: 'El recargo anterior se reemplaza por el propuesto.' },
        { period: '2026-11', dueOn: '2026-11-10', status: 'partial', source: 'period',
          originalCapital: 30000, originalSurcharge: 3000, originalTotal: 33000, capital: 30000, surcharge: 3000,
          total: 33000, adjustment: 0, reason: 'Se conserva lo que falta del mes.' },
        { period: '2026-12', dueOn: '2026-12-10', status: 'full', source: 'ledger',
          originalCapital: 70000, originalSurcharge: 0, originalTotal: 70000, capital: 70000, surcharge: 0,
          total: 70000, adjustment: 0, reason: 'Mes vigente dentro del vencimiento.' },
        { period: null, dueOn: null, status: 'unallocated', source: 'balance',
          originalCapital: 40000, originalSurcharge: 0, originalTotal: 40000, capital: 40000, surcharge: 0,
          total: 40000, adjustment: 0, reason: 'Ajuste histórico sin período documentado.' },
      ],
    });
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ balance: 238000, update,
      member: { ...source.member, tier: 'socio_individual', balance: 238000 } }));
    await start();
    const table = screen.getByRole('table', { name: 'Propuesta de actualización por mes' });
    const cellsFor = name => within(within(table).getByRole('rowheader', { name }).closest('tr')).getAllByRole('cell').map(cell => cell.textContent);
    expect(cellsFor(/septiembre de 2026/).slice(1, 4)).toEqual(['$\u00a070.000,00', '$\u00a00,00', '$\u00a070.000,00']);
    expect(cellsFor(/octubre de 2026/)[0]).toContain('Recargo: $\u00a05.000,00');
    expect(cellsFor(/octubre de 2026/).slice(1, 4)).toEqual(['$\u00a070.000,00', '$\u00a07.000,00', '$\u00a077.000,00']);
    expect(cellsFor(/noviembre de 2026/).slice(1, 4)).toEqual(['$\u00a030.000,00', '$\u00a03.000,00', '$\u00a033.000,00']);
    expect(cellsFor(/agosto de 2026/).slice(1, 4)).toEqual(['$\u00a00,00', '$\u00a00,00', '$\u00a00,00']);
    expect(screen.getByRole('table', { name: 'Saldo histórico sin período' }).textContent).toContain('40.000,00');
    expect(table.textContent).not.toContain('40.000,00');
    expect(screen.getByText('Crédito ya reflejado en el saldo').nextElementSibling.textContent).toContain('10.000,00');
    expect(screen.getByText('Total actualizado').nextElementSibling.textContent).toContain('280.000,00');
    expect(screen.getByRole('checkbox', { name: 'Aplicar actualización de deuda documentada' }).checked).toBe(true);
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    family(); discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({ expectedBalance: 238000,
      updateDebt: true, payment: { amount: 280000 }, discount: { amount: 0 } });
  });

  it('recalcula diciembre al consultar y utiliza el nuevo total y snapshot sin escribir antes de confirmar', async () => {
    const december = { ...makeUpdate().rows[0], period: '2026-12', dueOn: '2026-12-10',
      capital: 70000, surcharge: 0, total: 70000, adjustment: 20000, reason: 'Hasta el día 10 inclusive.' };
    const before = makePreview({ balance: 50000, update: makeUpdate({ balanceAfter: 70000, adjustment: 20000,
      capitalTotal: 70000, surchargeTotal: 0, periods: ['2026-12'], rows: [december] }) });
    const after = makePreview({ balance: 50000, snapshot: 'snapshot-diciembre-vencido', update: makeUpdate({
      balanceAfter: 77000, adjustment: 27000, capitalTotal: 70000, surchargeTotal: 7000, periods: ['2026-12'],
      rows: [{ ...december, surcharge: 7000, total: 77000, adjustment: 27000, reason: 'Vencido desde el día 11.' }],
    }) });
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'));
    repos.prepareFamilyReinstatement.mockResolvedValueOnce(before).mockResolvedValueOnce(after);
    await start();
    expect(screen.getByText('Total actualizado').nextElementSibling.textContent).toContain('70.000,00');
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Recalcular actualización' }));
    await screen.findByText('Vencido desde el día 11.');
    expect(repos.prepareFamilyReinstatement).toHaveBeenCalledTimes(2);
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    expect(screen.getByText('Total actualizado').nextElementSibling.textContent).toContain('77.000,00');
    family(); discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({
      snapshot: 'snapshot-diciembre-vencido', expectedBalance: 50000, updateDebt: true, payment: { amount: 77000 },
    });
  });

  it('actualiza sólo siete meses comprobados y deja el acumulado y recargo sin mes en conciliación', async () => {
    const rows = [
      ['2026-02', 50000], ['2026-03', 50000], ['2026-04', 50000],
      ['2026-06', 60000], ['2026-07', 60000], ['2026-08', 60000], ['2026-09', 60000],
    ].map(([period, originalCapital]) => ({ period, dueOn: `${period}-10`, status: 'full', source: 'history',
      originalCapital, originalSurcharge: 0, originalTotal: originalCapital,
      capital: 70000, surcharge: 0, total: 70000, adjustment: 70000 - originalCapital,
      reason: 'Mes completo documentado.' }));
    rows.push({ period: null, dueOn: null, status: 'unallocated', source: 'balance',
      originalCapital: 90000, originalSurcharge: 20000, originalTotal: 110000,
      capital: 90000, surcharge: 20000, total: 110000, adjustment: 0,
      reason: 'Acumulado y recargo histórico sin atribución mensual.' });
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ balance: 500000, update: makeUpdate({
      rows, balanceAfter: 600000, adjustment: 100000, capitalTotal: 490000, surchargeTotal: 0,
      unallocatedBalance: 110000, periods: rows.filter(row => row.period).map(row => row.period),
    }) }));
    await start();
    const monthly = screen.getByRole('table', { name: 'Propuesta de actualización por mes' });
    expect(within(monthly).getAllByRole('rowheader')).toHaveLength(7);
    expect(within(monthly).queryByRole('rowheader', { name: /mayo|octubre|noviembre|diciembre/ })).toBeNull();
    const residual = screen.getByRole('table', { name: 'Saldo histórico sin período' });
    expect(residual.textContent).toContain('110.000,00');
    expect(residual.textContent).toContain('Recargo histórico registrado: $\u00a020.000,00');
    expect(screen.getByText('Total actualizado').nextElementSibling.textContent).toContain('600.000,00');
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('mantiene obligatoria la actualización documentada al confirmar', async () => {
    const update=makeUpdate({balanceAfter:140000,adjustment:40000,surchargeTotal:0,
      rows:makeUpdate().rows.map(row=>({...row,surcharge:0,total:70000,adjustment:20000}))});
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({update}));
    await start();
    expect(screen.getByRole('checkbox', { name: 'Aplicar actualización de deuda documentada' }).disabled).toBe(true);
    family(); discountStep(); settlement(); reason(); cash(); review();
    expect(screen.getByRole('table', { name: 'Propuesta de actualización por mes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({ updateDebt: true, payment: { amount: 140000 } });
  });

  it.each([
    ['sin filas', makeUpdate({ rows: undefined })],
    ['con totales generales contradictorios', makeUpdate({ balanceAfter: 153999 })],
    ['con un total mensual contradictorio', makeUpdate({ rows: [
      { ...makeUpdate().rows[0], total: 76000 }, makeUpdate().rows[1],
    ] })],
  ])('rechaza una propuesta %s y no permite aplicarla', async (_, update) => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ update }));
    render(<FamilyReinstatementWizard member={member} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualización de deuda' }));
    await screen.findByText(/No se pudo verificar el desglose mensual de la actualización/);
    expect(screen.queryByRole('button', { name: 'Reincorporar grupo familiar' })).toBeNull();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('conserva un saldo actualizado a favor sin cobrarlo ni descontar dos veces su crédito', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ balance: -100000,
      update: makeUpdate({ creditsPreserved: 200000, balanceAfter: -46000 }), canActivateWithoutPayment: true }));
    repos.confirmFamilyReinstatement.mockImplementation(async payload => ({ ...success(payload), balanceAfter: -46000 }));
    await start();
    expect(screen.getByText('Total actualizado').nextElementSibling.textContent).toContain('-$\u00a046.000,00');
    family(); discountStep(); settlement(); reason();
    expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({
      expectedBalance: -100000, updateDebt: true, discount: { amount: 0 }, payment: null, plan: null,
    });
  });

  it('respeta el orden, selecciona personas aptas y registra actualización, descuento, pago y grupo solo al confirmar', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ update: makeUpdate() }));
    const { onCompleted } = await start();
    expect(repos.prepareFamilyReinstatement).toHaveBeenCalledWith(member.id);
    expect(screen.getByRole('checkbox', { name: 'Aplicar actualización de deuda documentada' }).checked).toBe(true);
    const updateTable = screen.getByRole('table', { name: 'Propuesta de actualización por mes' });
    expect(within(updateTable).getByRole('row', { name: /octubre de 2026/ }).textContent).toContain('77.000,00');
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    family();
    const principal = screen.getByRole('checkbox', { name: /Titular sintético/ });
    expect(principal.checked).toBe(true); expect(principal.disabled).toBe(true);
    const dependent = screen.getByRole('checkbox', { name: /Integrante sintético/ });
    expect(dependent.checked).toBe(false); expect(dependent.disabled).toBe(false);
    fireEvent.click(dependent);
    expect(screen.getByRole('checkbox', { name: /Persona ya activa/ }).disabled).toBe(true);
    expect(screen.getByRole('checkbox', { name: /Persona ya activa/ }).checked).toBe(false);
    expect(screen.getByRole('checkbox', { name: /Ficha a revisar/ }).disabled).toBe(true);
    discountStep();
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Descuento autorizado ($)' }), { target: { value: '20000' } });
    expect(screen.getByRole('button', { name: 'Continuar al pago o plan' }).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Respaldo del descuento' }), { target: { value: 'Acta de prueba 90001' } });
    settlement(); reason();
    expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(true);
    cash(); review();
    expect(screen.getByText('Revisá la operación completa')).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Propuesta de actualización por mes' }).textContent).toContain('noviembre de 2026');
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    const payload = repos.confirmFamilyReinstatement.mock.calls[0][0];
    expect(payload).toMatchObject({ memberId: member.id, snapshot: 'snapshot-1', expectedBalance: 100000,
      householdIds: [ids[0], ids[1]], updateDebt: true, discount: { amount: 20000, reason: 'Acta de prueba 90001' },
      resolution: 'pay', payment: { method: 'efectivo', amount: 134000, verified: true }, plan: null });
    expect(payload.requestId).toMatch(/^[\da-f-]{36}$/);
    expect(screen.getByText('REC-TEST-90001')).toBeTruthy();
    expect(onCompleted).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    await waitFor(() => expect(downloadPaymentReceiptPdf).toHaveBeenCalledOnce());
    expect(downloadPaymentReceiptPdf.mock.calls[0][0]).toMatchObject({ member: { memberId: '90001', name: member.name },
      payment: { id: 'payment-test', receiptNumber: 'REC-TEST-90001', amount: 134000 } });
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
  });

  it('arma un plan con anticipo real, reparte centavos y permite revisar vencimientos sin crear otra deuda', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ balance: 100000.01,
      update: { available: false, reason: 'Saldo conciliado; se conserva.' } }));
    await start(); family(); discountStep(); settlement(); reason();
    fireEvent.click(screen.getByRole('radio', { name: 'Acordar un plan de pagos' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Entrega inicial ($), opcional' }), { target: { value: '10000' } });
    fireEvent.change(screen.getByLabelText('Primer vencimiento'), { target: { value: '2027-01-31' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Referencia del acuerdo' }), { target: { value: 'Acuerdo firmado 90001' } });
    const schedule = screen.getByRole('table', { name: 'Cronograma del acuerdo' });
    expect(within(schedule).getByLabelText('Vencimiento de cuota 2').value).toBe('2027-02-28');
    expect(within(schedule).getByLabelText('Vencimiento de cuota 3').value).toBe('2027-03-31');
    expect(schedule.textContent).toContain('30.000,01');
    fireEvent.change(screen.getByRole('combobox', { name: 'Medio de pago' }), { target: { value: 'transferencia' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Referencia del comprobante' }), { target: { value: 'TR-90001' } });
    expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmo que la transferencia está acreditada' }));
    review();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar plan y reincorporar grupo' }));
    await screen.findByRole('table', { name: 'Plan registrado' });
    const payload = repos.confirmFamilyReinstatement.mock.calls[0][0];
    expect(payload.payment).toMatchObject({ method: 'transferencia', amount: 10000, verified: true, reference: 'TR-90001' });
    expect(payload.plan.installments).toEqual([
      { dueOn: '2027-01-31', amount: 30000.01 }, { dueOn: '2027-02-28', amount: 30000 }, { dueOn: '2027-03-31', amount: 30000 },
    ]);
    expect(Math.round(payload.plan.installments.reduce((sum, row) => sum + row.amount, 0) * 100)).toBe(9000001);
  });

  it('la cuenta en cero no pide pago y conserva la selección explícita del grupo', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ balance: 0, canActivateWithoutPayment: true, update: { available: false } }));
    await start(); family();
    fireEvent.click(screen.getByRole('checkbox', { name: /Integrante sintético/ }));
    discountStep(); settlement(); reason();
    expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    review();
    fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({ expectedBalance: 0,
      payment: null, plan: null, householdIds: [ids[0], ids[1]], resolution: 'pay' });
  });

  it('reintenta una respuesta interrumpida con exactamente la misma solicitud', async () => {
    repos.confirmFamilyReinstatement.mockRejectedValueOnce(new Error('Respuesta interrumpida'));
    await start(); family(); discountStep(); settlement(); reason(); cash(); review();
    const confirm = screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' });
    fireEvent.click(confirm);
    await screen.findByText('Respuesta interrumpida');
    const first = structuredClone(repos.confirmFamilyReinstatement.mock.calls[0][0]);
    fireEvent.click(confirm);
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[1][0]).toEqual(first);
    expect(repos.prepareFamilyReinstatement).toHaveBeenCalledOnce();
  });

  it('una edición después de una revisión genera otra solicitud y exige volver a confirmar', async () => {
    repos.confirmFamilyReinstatement.mockRejectedValueOnce(new Error('Falta una referencia verificada'));
    await start(); family(); discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Falta una referencia verificada');
    const previousId = repos.confirmFamilyReinstatement.mock.calls[0][0].requestId;
    fireEvent.click(screen.getByRole('button', { name: 'Volver a editar' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Motivo de reincorporación' }), { target: { value: 'Solicitud con constancia revisada 90001' } });
    review();
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[1][0].requestId).not.toBe(previousId);
  });

  it('un snapshot vencido vuelve a consultar y no confirma otra operación automáticamente', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValueOnce(makePreview())
      .mockResolvedValueOnce(makePreview({ snapshot: 'snapshot-2', balance: 80000 }));
    repos.confirmFamilyReinstatement.mockRejectedValueOnce(Object.assign(new Error('La consulta necesita actualizarse'), { cause: { code: '40001' } }));
    await start(); family(); discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText(/La cuenta o el grupo cambió/);
    expect(repos.prepareFamilyReinstatement).toHaveBeenCalledTimes(2);
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Reincorporar grupo familiar' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cobrar y reincorporar grupo' })).toBeNull();
    expect(screen.getByText(/80.000/)).toBeTruthy();
  });

  it('Mercado Pago pide la operación del comprobante y deja la acreditación al servidor', async () => {
    repos.confirmFamilyReinstatement.mockRejectedValueOnce(new Error('El pago de Mercado Pago no está acreditado'));
    const { onCompleted } = await start(); family(); discountStep(); settlement(); reason();
    fireEvent.change(screen.getByRole('combobox', { name: 'Medio de pago' }), { target: { value: 'mercadopago' } });
    expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'Número de operación de Mercado Pago' }), { target: { value: '900010001' } });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /ID de solicitud/ })).toBeNull();
    review(); fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('El pago de Mercado Pago no está acreditado');
    expect(onCompleted).not.toHaveBeenCalled();
    expect(screen.queryByText('Grupo reincorporado')).toBeNull();
    const payment = repos.confirmFamilyReinstatement.mock.calls[0][0].payment;
    expect(payment).toEqual({ method: 'mercadopago', amount: 100000, verified: false, reference: '900010001' });
  });

  it('desde un integrante usa el titular activo y conserva su plan vigente sin cobrarlo de nuevo', async () => {
    const source = makePreview();
    const existingPlan = { id: 'existing-plan', status: 'active', outstandingAmount: 100000, installments: [] };
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ requestedMemberId: ids[1],
      member: { ...source.member, status: 'active' }, household: source.household.map(person => person.principal
        ? { ...person, status: 'active', eligible: false } : person),
      plan: existingPlan, activationOnly: true, canActivateWithoutPayment: true, canDiscount: false }));
    await start({ member: { id: ids[1], memberId: '90002', name: 'Integrante sintético' } }); family();
    expect(screen.getByRole('checkbox', { name: /Titular sintético/ }).checked).toBe(true);
    expect(screen.getByRole('checkbox', { name: /Integrante sintético/ }).checked).toBe(true);
    discountStep(); expect(screen.getByRole('spinbutton', { name: 'Descuento autorizado ($)' }).disabled).toBe(true);
    settlement(); reason();
    expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    review(); fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({ memberId: ids[0],
      householdIds: [ids[0], ids[1]], updateDebt: false, discount: { amount: 0, reason: '' },
      expectedBalance: 100000, payment: null, plan: null, resolution: 'pay' });
  });

  it('un fallo al refrescar la vista después del éxito no ofrece repetir el pago', async () => {
    const onCompleted = vi.fn().mockRejectedValue(new Error('Vista no disponible'));
    downloadPaymentReceiptPdf.mockRejectedValue(new Error('PDF no disponible'));
    await start({ onCompleted }); family(); discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText(/Reincorporación confirmada; actualizá la vista/);
    expect(screen.getByText('Grupo reincorporado')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cobrar y reincorporar grupo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cerrar' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    await screen.findByText(/La reincorporación y el pago ya están confirmados. PDF no disponible/);
    expect(screen.queryByRole('button', { name: 'Cobrar y reincorporar grupo' })).toBeNull();
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
  });

  it('descarta una respuesta anterior cuando cambia la ficha solicitada', async () => {
    let finishOld;
    repos.prepareFamilyReinstatement.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
    const view = render(<FamilyReinstatementWizard member={member} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualización de deuda' }));
    const other = { id: ids[1], memberId: '90002', name: 'Otra cuenta sintética' };
    const data = makePreview({ requestedMemberId: ids[1], member: { id: ids[1], memberNumber: '90002', name: other.name, status: 'inactive' },
      household: [{ id: ids[1], memberNumber: '90002', name: other.name, status: 'inactive', principal: true, eligible: true, balance: 0 }], balance: 0 });
    repos.prepareFamilyReinstatement.mockResolvedValue(data);
    view.rerender(<FamilyReinstatementWizard member={other} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualización de deuda' }));
    await screen.findByText(/Otra cuenta sintética/);
    finishOld(makePreview());
    await waitFor(() => expect(screen.queryByText(/Titular sintético/)).toBeNull());
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('usa la operatividad real para una baja efectiva y admite cancelar una baja programada', async () => {
    const source = makePreview();
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({
      member: { ...source.member, status: 'active', operational: false, reactivatable: true },
      household: source.household.map(person => person.id === ids[0]
        ? { ...person, status: 'active', operational: false, reactivatable: true }
        : person.id === ids[1] ? { ...person, status: 'active', operational: true, pendingBaja: true, reactivatable: true } : person),
      balance: 0, update: { available: false }, canActivateWithoutPayment: true,
    }));
    await start(); family();
    const dependent = screen.getByRole('checkbox', { name: /Integrante sintético/ });
    expect(dependent.disabled).toBe(false);
    expect(dependent.parentElement.textContent).toContain('Baja programada a cancelar');
    fireEvent.click(dependent);
    expect(screen.getByRole('button', { name: 'Continuar al descuento' }).disabled).toBe(false);
    discountStep(); settlement(); reason(); review();
    expect(screen.getByText(/cancela la baja programada/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0].householdIds).toEqual([ids[0], ids[1]]);
  });

  it('cancela la baja programada del titular solo con saldo cero sin exigir integrantes ni cobrar', async () => {
    const source = makePreview();
    const principal = { ...source.household[0], status: 'active', operational: true,
      pendingBaja: true, reactivatable: true, eligible: true, balance: 0 };
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({
      member: { ...source.member, status: 'active', operational: true, pendingBaja: true, reactivatable: true, balance: 0 },
      household: [principal], balance: 0, update: { available: false },
      activationOnly: true, canActivateWithoutPayment: true, canDiscount: false,
    }));
    await start(); family();
    expect(screen.getByRole('checkbox', { name: /Titular sintético/ }).checked).toBe(true);
    expect(screen.getByRole('button', { name: 'Continuar al descuento' }).disabled).toBe(false);
    discountStep(); settlement(); reason();
    expect(screen.queryByRole('combobox', { name: 'Medio de pago' })).toBeNull();
    review();
    expect(screen.getByText(/cancela la baja programada/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({
      memberId: ids[0], householdIds: [ids[0]], expectedBalance: 0, updateDebt: false,
      discount: { amount: 0, reason: '' }, resolution: 'pay', payment: null, plan: null,
    });
  });

  it('un descuento total después de elegir plan permite terminar sin un pago ni cuotas nuevas', async () => {
    await start(); family(); discountStep(); settlement();
    fireEvent.click(screen.getByRole('radio', { name: 'Acordar un plan de pagos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Atrás' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Descuento autorizado ($)' }), { target: { value: '100000' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Respaldo del descuento' }), { target: { value: 'Acta de condonación autorizada 90001' } });
    settlement(); reason();
    expect(screen.queryByRole('table', { name: 'Cronograma del acuerdo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Revisar y confirmar' }).disabled).toBe(false);
    review(); fireEvent.click(screen.getByRole('button', { name: 'Reincorporar grupo familiar' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement.mock.calls[0][0]).toMatchObject({
      payment: null, plan: null, resolution: 'pay', discount: { amount: 100000 },
    });
  });

  it('un bloqueo documentado impide avanzar y no produce escrituras', async () => {
    repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({ blockers: ['Revisar el titular antes de continuar.'] }));
    await start();
    expect(screen.getByRole('alert').textContent).toContain('Revisar el titular antes de continuar.');
    const next = screen.getByRole('button', { name: 'Reincorporar grupo familiar' });
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.queryByText('Elegí quiénes se reincorporan')).toBeNull();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });

  it('un doble clic mientras confirma envía una única operación', async () => {
    let finish;
    repos.confirmFamilyReinstatement.mockImplementationOnce(payload => new Promise(resolve => { finish = () => resolve(success(payload)); }));
    const onBusyChange = vi.fn();
    await start({ onBusyChange }); family(); discountStep(); settlement(); reason(); cash(); review();
    const confirm = screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' });
    fireEvent.click(confirm); fireEvent.click(confirm);
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByRole('button', { name: 'Cancelar trámite' }).disabled).toBe(true);
    finish();
    await screen.findByText('Grupo reincorporado');
    await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
  });
});

describe('integrantes sugeridos al reincorporar', () => {
  function setupSuggestions() {
    const source = makeCategoryPreview();
    const [holder, first, second] = source.household;
    repos.prepareFamilyReinstatement.mockResolvedValue({ ...source, household: [holder] });
    repos.suggestReinstatementMembers.mockResolvedValue([first, second].map(person => ({
      ...person, bajaFecha: '2026-06-18', method: 'misma_baja_y_apellido',
    })));
    const reviewed = person => ({ ...person, version: 'v2', historyVersion: null,
      toLabel: 'Grupo familiar', toTier: 'grupo_familiar_familiar' });
    repos.reviewReinstatementMember.mockImplementation(async (_holderId, id) => reviewed(id === first.id ? first : second));
    return { holder, first, second, reviewed };
  }

  it('confirma a la persona elegida con un clic y la incluye una sola vez en el cierre del trámite', async () => {
    const { holder, first, second, reviewed } = setupSuggestions();
    let finish;
    repos.reviewReinstatementMember.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await start({ canReviewFamily: true }); family();
    const group = await screen.findByRole('group', { name: 'Integrantes sugeridos' });
    const button = within(group).getByRole('button', { name: new RegExp(first.memberNumber) });
    expect(button.textContent).toBe('Confirmar');
    fireEvent.click(button); fireEvent.click(button);
    expect(repos.reviewReinstatementMember).toHaveBeenCalledExactlyOnceWith(holder.id, first.id, false, null);
    expect(screen.getByRole('button', { name: 'Continuar al descuento' }).disabled).toBe(true);
    finish(reviewed(first));
    await within(group).findByText('Confirmado');
    expect(within(group).getByRole('button', { name: new RegExp(second.memberNumber) }).textContent).toBe('Confirmar');
    expect(screen.queryByRole('textbox', { name: /Motivo para vincular/ })).toBeNull();
    expect(screen.getByRole('checkbox', { name: new RegExp(first.memberNumber) }).checked).toBe(true);
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    discountStep(); settlement(); reason(); cash(); review();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      householdIds: [holder.id, first.id], familyDraft: { promote: false, links: [{
        id: first.id, version: 'v2', historyVersion: null, reason: expect.stringMatching(/Misma fecha de baja familiar/),
      }] },
    }));
  });

  it('muestra un bloqueo en la fila y permite reintentar o quitar la selección', async () => {
    const { first } = setupSuggestions();
    repos.reviewReinstatementMember.mockRejectedValueOnce(new Error('El integrante tiene cuotas propias pendientes.'));
    await start({ canReviewFamily: true }); family();
    const group = await screen.findByRole('group', { name: 'Integrantes sugeridos' });
    const button = () => within(group).getByRole('button', { name: new RegExp(first.memberNumber) });
    fireEvent.click(button());
    expect((await within(group).findByRole('alert')).textContent).toContain('cuotas propias pendientes');
    expect(screen.queryByRole('checkbox', { name: new RegExp(first.memberNumber) })).toBeNull();
    fireEvent.click(button());
    await within(group).findByText('Confirmado');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar del trámite' }));
    expect(button().textContent).toBe('Confirmar');
    expect(within(group).queryByText('Confirmado')).toBeNull();
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  });
});


it('agrega varios meses con un clic y descarga el PDF de la propuesta antes de cobrar', async () => {
  const base=makePreview({balance:100000,update:makeUpdate()});
  repos.prepareFamilyReinstatement.mockResolvedValue(base);
  const reasonText='Meses impagos seleccionados por Administración para reincorporación.';
  const additions=['2026-08','2026-09'].map(period=>({period,capital:70000,included:0,reason:reasonText}));
  const update=makeUpdate({balanceAfter:294000,adjustment:194000,capitalTotal:280000,periods:['2026-08','2026-09','2026-10','2026-11'],
    manualAdditions:additions,manualQuoteHash:'manual-quote',rows:[
      ...additions.map(row=>({period:row.period,dueOn:row.period+'-10',status:'full',source:'manual',originalCapital:0,originalSurcharge:0,originalTotal:0,
        capital:70000,surcharge:0,total:70000,adjustment:70000,reason:reasonText})),...makeUpdate().rows]});
  repos.quoteReinstatementAddedMonths.mockResolvedValue({...base,update});
  await start();
  expect(screen.getByRole('checkbox',{name:'Octubre de 2026'}).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Valor de cuota'),{target:{value:'70000'}});
  fireEvent.click(screen.getByRole('checkbox',{name:'Agosto de 2026'}));
  fireEvent.click(screen.getByRole('checkbox',{name:'Septiembre de 2026'}));
  expect(screen.getByRole('button',{name:'Descargar actualización en PDF'}).disabled).toBe(false);
  expect(screen.getByRole('button',{name:'Reincorporar grupo familiar'}).disabled).toBe(true);
  // Descargar debe cotizar los dos meses y entregar el PDF, sin un clic previo.
  fireEvent.click(screen.getByRole('button',{name:'Descargar actualización en PDF'}));
  await waitFor(()=>expect(screen.getAllByText('Cuota agregada')).toHaveLength(2));
  expect(repos.quoteReinstatementAddedMonths).toHaveBeenCalledExactlyOnceWith(member.id,additions);
  await waitFor(()=>expect(downloadReinstatementUpdatePdf).toHaveBeenCalledWith({member:base.member,balance:base.balance,update,applied:false}));
  expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
  family(); discountStep(); settlement(); reason(); cash(); review();
  fireEvent.click(screen.getByRole('button',{name:'Cobrar y reincorporar grupo'}));
  await screen.findByText('Grupo reincorporado');
  expect(repos.confirmFamilyReinstatement).toHaveBeenCalledWith(expect.objectContaining({
    updateDebt:true,manualAdditions:additions,manualQuoteHash:'manual-quote',payment:expect.objectContaining({amount:294000}),
  }));
});

it('mantiene la selección al fallar el servidor y permite reintentar sin completar texto obligatorio',async()=>{
  const base=makePreview({balance:100000,update:makeUpdate()});
  repos.prepareFamilyReinstatement.mockResolvedValue(base);
  repos.quoteReinstatementAddedMonths.mockRejectedValueOnce(new Error('El mes elegido ya está pagado.'));
  await start();
  fireEvent.click(screen.getByRole('checkbox',{name:'Julio de 2026'}));
  fireEvent.click(screen.getByRole('button',{name:'Agregar 1 cuota'}));
  expect((await screen.findByRole('alert')).textContent).toContain('ya está pagado');
  expect(screen.getByRole('checkbox',{name:'Julio de 2026'}).checked).toBe(true);
  expect(screen.getByRole('button',{name:'Agregar 1 cuota'}).disabled).toBe(false);
  expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
});


it('permite marcar agosto a noviembre a pesar de una baja de julio y descarga la propuesta de $784.000',async()=>{
  const note='Meses impagos seleccionados por Administración para reincorporación.';
  const periods=['01','02','03','04','05','06','07'].map(m=>'2026-'+m);
  const original=[50000,50000,50000,50000,100000,60000,74000];
  const rows=periods.map((period,i)=>({period,dueOn:period+'-10',status:'full',source:'history',
    originalCapital:original[i],originalSurcharge:0,originalTotal:original[i],
    capital:70000,surcharge:0,total:70000,adjustment:70000-original[i],reason:'Cuota documentada'}));
  const base=makePreview({balance:434000,manualMonthLimits:{today:'2026-12-10',baja:'2026-07-17'},
    update:makeUpdate({rows,periods,balanceAfter:490000,adjustment:56000,capitalTotal:490000,surchargeTotal:0})});
  repos.prepareFamilyReinstatement.mockResolvedValue(base);
  const additions=['08','09','10','11'].map(m=>({period:'2026-'+m,capital:70000,included:0,reason:note,afterBaja:true}));
  const addedRows=additions.map(a=>{
    const surcharge=a.period>='2026-10'?7000:0;
    return {period:a.period,dueOn:a.period+'-10',status:'full',source:'manual',
      originalCapital:0,originalSurcharge:0,originalTotal:0,capital:70000,surcharge,
      total:70000+surcharge,adjustment:70000+surcharge,reason:'Cuota por acuerdo de reincorporación'};
  });
  const update={...base.update,rows:[...rows,...addedRows],periods:[...periods,...additions.map(a=>a.period)],
    balanceAfter:784000,adjustment:350000,capitalTotal:770000,surchargeTotal:14000,
    manualAdditions:additions,manualQuoteHash:'verified'};
  repos.quoteReinstatementAddedMonths.mockResolvedValue({...base,update});
  await start();
  expect(screen.getByRole('checkbox',{name:'Julio de 2026'}).disabled).toBe(true);
  for(const month of ['Agosto','Septiembre','Octubre','Noviembre']) {
    const checkbox=screen.getByRole('checkbox',{name:month+' de 2026'});
    expect(checkbox.disabled).toBe(false);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
  }
  fireEvent.click(screen.getByRole('button',{name:'Recalcular actualización'}));
  await waitFor(()=>expect(screen.getAllByText('Cuota agregada')).toHaveLength(4));
  expect(repos.quoteReinstatementAddedMonths).toHaveBeenCalledExactlyOnceWith(member.id,additions);
  fireEvent.click(screen.getByRole('button',{name:'Recalcular actualización'}));
  await waitFor(()=>expect(repos.quoteReinstatementAddedMonths).toHaveBeenCalledTimes(2));
  expect(repos.quoteReinstatementAddedMonths.mock.calls[1]).toEqual([member.id,additions]);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Descargar actualización en PDF'}).disabled).toBe(false));
  fireEvent.click(screen.getByRole('button',{name:'Descargar actualización en PDF'}));
  await waitFor(()=>expect(downloadReinstatementUpdatePdf).toHaveBeenCalledWith({member:base.member,balance:434000,update,applied:false}));
  expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
});

it('ofrece descargar el cálculo anterior después de un rechazo sin atribuirle la selección',async()=>{
  const base=makePreview({balance:100000,update:makeUpdate()});
  repos.prepareFamilyReinstatement.mockResolvedValue(base);
  repos.quoteReinstatementAddedMonths.mockRejectedValueOnce(new Error('El mes ya tiene registro.'));
  await start();
  fireEvent.click(screen.getByRole('checkbox',{name:'Julio de 2026'}));
  fireEvent.click(screen.getByRole('button',{name:'Descargar actualización en PDF'}));
  await screen.findByRole('alert');
  expect(downloadReinstatementUpdatePdf).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Descargar cálculo anterior en PDF'}));
  await waitFor(()=>expect(downloadReinstatementUpdatePdf).toHaveBeenCalledWith({member:base.member,balance:100000,update:base.update,applied:false}));
  expect(screen.getByRole('checkbox',{name:'Julio de 2026'}).checked).toBe(true);
});


it('aplica la cuota uniforme también al activar con deuda pendiente sin crear un pago', async () => {
  const update=makeUpdate({balanceAfter:140000,adjustment:40000,surchargeTotal:0,
    rows:makeUpdate().rows.map(row=>({...row,surcharge:0,total:70000,adjustment:20000}))});
  repos.prepareFamilyReinstatement.mockResolvedValue(makePreview({canReinstateWithOpenDebt:true,update}));
  await start();
  expect(screen.getByRole('checkbox',{name:'Aplicar actualización de deuda documentada'}).disabled).toBe(true);
  family(); discountStep(); settlement();
  fireEvent.click(screen.getByRole('radio',{name:/Regularización administrativa con deuda pendiente/}));
  reason(); review();
  expect(screen.getByText('Saldo que conserva la cuenta').nextElementSibling.textContent).toContain('140.000,00');
  fireEvent.click(screen.getByRole('button',{name:'Confirmar reincorporación administrativa'}));
  await screen.findByText('Grupo reincorporado');
  expect(repos.confirmFamilyReinstatement).toHaveBeenCalledWith(expect.objectContaining({
    resolution:'administrative',updateDebt:true,payment:null,plan:null,
  }));
});
