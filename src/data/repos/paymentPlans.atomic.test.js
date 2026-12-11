import { beforeEach, describe, expect, it, vi } from 'vitest';
import { saveMemberPaymentPlan, settleMemberPaymentPlan } from './paymentPlans';

const m = vi.hoisted(() => ({ preview: vi.fn(), apply: vi.fn(), select: vi.fn(), from: vi.fn() }));
vi.mock('./duesCorrections.js', () => ({ previewMemberDuesCorrection: m.preview, applyMemberDuesCorrection: m.apply }));
vi.mock('./shared.js', () => ({ sb: () => ({ from: m.from }) }));
const plan = { member_id: 'fixture-member', status: 'active', origin: 'connect', note: 'Acuerdo documentado de prueba',
  installments: [{ dueOn: '2026-07-10', capital: 40000, surcharge: 0, payable: 40000, paid: 10000, linkedToDues: true }] };

beforeEach(() => {
  vi.clearAllMocks();
  m.from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: m.select }) }) });
});

describe('planes guardados con la rectificación financiera', () => {
  it('la lectura posterior al cobro no vuelve a incrementar lo ya pagado', async () => {
    m.select.mockResolvedValue({ data: plan, error: null });
    const result = await settleMemberPaymentPlan('fixture-member', [{ dueOn: '2026-07-10', capital: 10000 }]);
    expect(result.installments[0].paid).toBe(10000);
    expect(m.apply).not.toHaveBeenCalled();
    expect(m.preview).not.toHaveBeenCalled();
    expect(m.select).toHaveBeenCalledTimes(1);
  });

  it('un plan incoherente no llega a escribir ni al upsert directo', async () => {
    m.preview.mockResolvedValue({ revision: 'v1', canApply: false, blockers: ['Julio ya está cubierto.'] });
    await expect(saveMemberPaymentPlan('fixture-member', plan, { requestId: 'once' })).rejects.toThrow(/Julio ya está cubierto/);
    expect(m.apply).not.toHaveBeenCalled();
    expect(m.from).not.toHaveBeenCalled();
  });

  it('la compatibilidad guarda el plan con versión y clave, en una sola operación de servidor', async () => {
    m.preview.mockResolvedValue({ revision: 'v1', canApply: true });
    m.apply.mockResolvedValue({ applied: true, state: { paymentPlan: plan } });
    expect(await saveMemberPaymentPlan('fixture-member', plan, { requestId: 'once' }))
      .toMatchObject({ status: 'active', installments: [{ paid: 10000, payable: 40000 }] });
    expect(m.apply).toHaveBeenCalledExactlyOnceWith({ memberId: 'fixture-member',
      expectedRevision: 'v1', requestId: 'once', changes: {
        version: 1, reason: plan.note, periods: [], paymentPlan: { action: 'replace', value: plan },
      } });
    expect(m.from).not.toHaveBeenCalled();
  });
});
