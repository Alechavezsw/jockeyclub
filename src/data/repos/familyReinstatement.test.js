import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  collectFamilyReinstatementInstallment,
  confirmFamilyReinstatement,
  getFamilyReinstatementPlan,
  prepareFamilyReinstatement,
} from './familyReinstatement';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: mock.rpc } }));
const memberId = '11111111-1111-4111-8111-111111111111';
const dependentId = '22222222-2222-4222-8222-222222222222';
const requestId = '33333333-3333-4333-8333-333333333333';
const planId = '44444444-4444-4444-8444-444444444444';
const installmentId = '55555555-5555-4555-8555-555555555555';
const preview = {
  requestedMemberId: memberId,
  member: { id: memberId, memberNumber: '90001', name: 'Titular de prueba' },
  household: [{ id: memberId, principal: true }, { id: dependentId, principal: false }],
  snapshot: 'revision-1', balance: 70000, canDiscount: true,
};
const payload = {
  memberId, requestId, snapshot: preview.snapshot, expectedBalance: preview.balance,
  householdIds: [memberId, dependentId], updateDebt: false, discount: { amount: 0, reason: '' },
  resolution: 'plan', payment: null, plan: {
    installments: [{ dueOn: '2027-01-10', amount: 70000 }],
    documentReference: 'Acta de prueba', conditions: 'Una cuota sin interés adicional',
  }, reason: 'Reincorporación solicitada',
};
const plan = { id: planId, memberId, status: 'active', ledgerSources: [], installments: [
  { id: installmentId, number: 1, dueOn: '2027-01-10', amount: 70000, paid: 0, pending: 70000 },
] };
const result = { memberId, householdIds: [memberId, dependentId], operational: true,
  alreadyApplied: false, payment: null, plan, balanceAfter: 70000 };
afterEach(() => vi.resetAllMocks());

describe('RPC del circuito familiar', () => {
  it('prepara la cuenta y mantiene intacto el grupo y la revisión del servidor', async () => {
    mock.rpc.mockResolvedValue({ data: preview, error: null });
    expect(await prepareFamilyReinstatement(memberId)).toBe(preview);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('preparar_reincorporacion_familiar', { p_member_id: memberId });
  });

  it('admite que el servidor resuelva la cuenta del titular desde un integrante identificado', async () => {
    const resolved = { ...preview, requestedMemberId: dependentId };
    mock.rpc.mockResolvedValue({ data: resolved, error: null });
    expect(await prepareFamilyReinstatement(dependentId)).toBe(resolved);
  });

  it('rechaza revisiones incompletas o que pertenecen a otra ficha', async () => {
    mock.rpc.mockResolvedValueOnce({ data: { ...preview, snapshot: null }, error: null })
      .mockResolvedValueOnce({ data: preview, error: null });
    await expect(prepareFamilyReinstatement(memberId)).rejects.toThrow('revisión completa');
    await expect(prepareFamilyReinstatement(dependentId)).rejects.toThrow('no corresponde');
  });

  it('confirma con una sola llamada sin guardar un plan o una activación desde el cliente', async () => {
    mock.rpc.mockResolvedValue({ data: result, error: null });
    expect(await confirmFamilyReinstatement(payload)).toBe(result);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('confirmar_reincorporacion_familiar', { p_payload: payload });
  });

  it('mantiene la identificación de la solicitud para recuperar un resultado aplicado', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Respuesta interrumpida' } })
      .mockResolvedValueOnce({ data: { ...result, alreadyApplied: true }, error: null });
    await expect(confirmFamilyReinstatement(payload)).rejects.toThrow('Respuesta interrumpida');
    expect((await confirmFamilyReinstatement(payload)).alreadyApplied).toBe(true);
    expect(mock.rpc.mock.calls.map(([, args]) => args.p_payload.requestId)).toEqual([requestId, requestId]);
  });

  it('no ofrece éxito si el servidor no confirmó el retorno operativo', async () => {
    mock.rpc.mockResolvedValue({ data: { ...result, operational: false }, error: null });
    await expect(confirmFamilyReinstatement(payload)).rejects.toThrow('No se pudo verificar la confirmación');
  });

  it('no informa que volvió el grupo entero si la respuesta confirma solo una parte', async () => {
    mock.rpc.mockResolvedValue({ data: { ...result, householdIds: [memberId] }, error: null });
    await expect(confirmFamilyReinstatement(payload)).rejects.toThrow('No se pudo verificar la confirmación');
  });

  it('requiere una revisión y al titular seleccionado antes de enviar', async () => {
    await expect(confirmFamilyReinstatement({ ...payload, householdIds: [dependentId] })).rejects.toThrow('selección');
    await expect(confirmFamilyReinstatement({ ...payload, snapshot: '' })).rejects.toThrow('consultar la deuda');
    await expect(confirmFamilyReinstatement({ ...payload, requestId: '' })).rejects.toThrow('identificación');
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('distingue la ausencia de un plan de los errores de acceso o lectura', async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'Sin permiso para consultar el convenio' } });
    expect(await getFamilyReinstatementPlan(memberId)).toBeNull();
    await expect(getFamilyReinstatementPlan(memberId)).rejects.toThrow('Sin permiso');
    expect(await getFamilyReinstatementPlan(null)).toBeNull();
    expect(mock.rpc).toHaveBeenCalledTimes(2);
  });

  it('lee el calendario formal sin sustituirlo por el plan manual anterior', async () => {
    mock.rpc.mockResolvedValue({ data: plan, error: null });
    expect(await getFamilyReinstatementPlan(dependentId)).toBe(plan);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('consultar_plan_reincorporacion', { p_member_id: dependentId });
  });

  it('no habilita el cobro ordinario cuando falta la identificación de las fuentes financiadas', async () => {
    mock.rpc.mockResolvedValueOnce({ data: { ...plan, ledgerSources: undefined }, error: null })
      .mockResolvedValueOnce({ data: { ...plan, ledgerSources: [{ id: 'linea-original', pending: -1 }] }, error: null });
    await expect(getFamilyReinstatementPlan(memberId)).rejects.toThrow('deuda original del plan');
    await expect(getFamilyReinstatementPlan(memberId)).rejects.toThrow('deuda original del plan');
  });

  it('cobra una cuota y recibe recibo, calendario y saldo en la misma respuesta', async () => {
    const installmentPayload = { memberId, requestId, planId, installmentId, expectedPending: 70000,
      payment: { method: 'efectivo', amount: 70000, verified: true, reference: '' } };
    const paid = { alreadyApplied: false, payment: { id: 'payment-1', receiptNumber: 'RR-PRUEBA', amount: 70000 },
      plan: { ...plan, status: 'paid', installments: [{ ...plan.installments[0], paid: 70000, pending: 0 }] }, balanceAfter: 0 };
    mock.rpc.mockResolvedValue({ data: paid, error: null });
    expect(await collectFamilyReinstatementInstallment(installmentPayload)).toBe(paid);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('cobrar_cuota_plan_reincorporacion', { p_payload: installmentPayload });
  });

  it('no presenta un cobro como confirmado si el recibo pertenece a otro convenio', async () => {
    mock.rpc.mockResolvedValue({ data: { payment: { id: 'payment-1' }, plan: { ...plan, id: dependentId }, balanceAfter: 0 }, error: null });
    await expect(collectFamilyReinstatementInstallment({ memberId, requestId, planId, installmentId,
      expectedPending: 70000, payment: { method: 'efectivo', amount: 70000, verified: true } })).rejects.toThrow('verificar el recibo');
  });
});
