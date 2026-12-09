// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FamilyReinstatementWizard from './FamilyReinstatementWizard';
import { repos } from '../../data/bootstrap';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';

vi.mock('../../data/bootstrap', () => ({ repos: {
  prepareFamilyReinstatement: vi.fn(), confirmFamilyReinstatement: vi.fn(),
} }));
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
    update: { available: true, balanceAfter: 120000, adjustment: 20000, periods: ['2026-10', '2026-11'], reason: 'Períodos documentados y validados.' },
    canDiscount: true, blockers: [], plan: null, activationOnly: false, canActivateWithoutPayment: false,
    ...overrides,
  };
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
  it('respeta el orden, selecciona personas aptas y registra actualización, descuento, pago y grupo solo al confirmar', async () => {
    const { onCompleted } = await start();
    expect(repos.prepareFamilyReinstatement).toHaveBeenCalledWith(member.id);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aplicar actualización de deuda documentada' }));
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
    expect(repos.confirmFamilyReinstatement).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar y reincorporar grupo' }));
    await screen.findByText('Grupo reincorporado');
    expect(repos.confirmFamilyReinstatement).toHaveBeenCalledOnce();
    const payload = repos.confirmFamilyReinstatement.mock.calls[0][0];
    expect(payload).toMatchObject({ memberId: member.id, snapshot: 'snapshot-1', expectedBalance: 100000,
      householdIds: [ids[0], ids[1]], updateDebt: true, discount: { amount: 20000, reason: 'Acta de prueba 90001' },
      resolution: 'pay', payment: { method: 'efectivo', amount: 100000, verified: true }, plan: null });
    expect(payload.requestId).toMatch(/^[\da-f-]{36}$/);
    expect(screen.getByText('REC-TEST-90001')).toBeTruthy();
    expect(onCompleted).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    await waitFor(() => expect(downloadPaymentReceiptPdf).toHaveBeenCalledOnce());
    expect(downloadPaymentReceiptPdf.mock.calls[0][0]).toMatchObject({ member: { memberId: '90001', name: member.name },
      payment: { id: 'payment-test', receiptNumber: 'REC-TEST-90001', amount: 100000 } });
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
