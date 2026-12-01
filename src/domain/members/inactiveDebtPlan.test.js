import { describe, expect, it } from 'vitest';
import { planReinstatementMonths, REINSTATEMENT_SOCIAL_CAPITAL } from './inactiveDebtPlan';

const monthly = (period, capital, extra = {}) => ({
  period,
  capital,
  surcharge: 0,
  social: true,
  lineKind: 'monthly',
  ...extra,
});

describe('planReinstatementMonths', () => {
  it('cuatro cuotas mensuales completas suman 280000 sin recargo', () => {
    const plan = planReinstatementMonths({
      months: [
        monthly('2026-06', 70000, { surcharge: 7000 }),
        monthly('2026-07', 70000, { surcharge: 7000 }),
        monthly('2026-08', 36000, { surcharge: 3600 }),
        monthly('2026-09', 40000, { surcharge: 4000 }),
      ],
      balance: 216000,
      bajaMonth: '2026-10',
    });
    expect(plan.klass).toBe('A');
    expect(plan.autoApply).toBe(true);
    expect(plan.simulatedCapital).toBe(4 * REINSTATEMENT_SOCIAL_CAPITAL);
    expect(plan.simulatedTotal).toBe(280000);
    expect(plan.originalSurcharge).toBe(21600);
  });

  it('una cuota histórica de 35000 pasa a 70000', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-02', 35000)],
      balance: 35000,
      bajaMonth: '2026-09',
    });
    expect(plan.klass).toBe('A');
    expect(plan.simulatedTotal).toBe(70000);
  });

  it('un saldo acumulado de 1114000 en un solo mes no se convierte en 70000', () => {
    const plan = planReinstatementMonths({
      months: [{ period: '2026-08', capital: 1114000, surcharge: 0, social: true, lineKind: 'accumulated' }],
      balance: 1114000,
      bajaMonth: '2026-08',
    });
    expect(plan.klass).toBe('B');
    expect(plan.autoApply).toBe(false);
    expect(plan.simulatedTotal).toBe(0);
    expect(plan.blockedAmount).toBe(1114000);
    expect(plan.flags).toContain('accumulated');
  });

  it('un mes parcial queda bloqueado hasta conocer la cuota original y lo abonado', () => {
    const plan = planReinstatementMonths({
      months: [{ period: '2025-04', capital: 24000, surcharge: 0, social: true, lineKind: 'partial' }],
      balance: 24000,
      bajaMonth: '2025-08',
    });
    expect(plan.klass).toBe('B');
    expect(plan.simulatedTotal).toBe(0);
    expect(plan.blockedAmount).toBe(24000);
    expect(plan.flags).toContain('partial_payment');
  });

  it('descuenta un crédito una sola vez y no lo duplica en el grupo', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-10', 40000), monthly('2026-11', 40000)],
      credit: 70000,
      balance: 80000,
      bajaMonth: '2026-12',
    });
    expect(plan.simulatedCapital).toBe(140000);
    expect(plan.creditsApplied).toBe(70000);
    expect(plan.simulatedTotal).toBe(70000);
  });

  it('no genera el mes posterior a la baja', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-09', 70000), monthly('2026-10', 70000)],
      bajaMonth: '2026-09',
      balance: 70000,
    });
    expect(plan.months.map((row) => row.period)).toEqual(['2026-09']);
    expect(plan.excluded).toBe(1);
    expect(plan.flags).toContain('after_baja');
  });

  it('marca la baja faltante y no aprueba la clase A', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-06', 40000)],
      balance: 40000,
    });
    expect(plan.flags).toContain('missing_baja');
    expect(plan.klass).not.toBe('A');
  });

  it('el integrante con titular no duplica la cuota y sin titular queda pendiente', () => {
    const covered = planReinstatementMonths({
      months: [monthly('2026-08', 70000)],
      role: 'member',
      titularKnown: true,
      balance: 0,
      bajaMonth: '2026-09',
    });
    expect(covered.simulatedTotal).toBe(0);
    expect(covered.klass).toBe('G');
    const missing = planReinstatementMonths({
      months: [monthly('2026-08', 70000)],
      role: 'member',
      titularKnown: false,
      bajaMonth: '2026-09',
    });
    expect(missing.klass).toBe('D');
  });

  it('una categoría individual que también es familiar no se cobra como cuota individual', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-02', 35000)],
      balance: 35000,
      contradictory: true,
      bajaMonth: '2026-09',
    });
    expect(plan.klass).toBe('B');
    expect(plan.simulatedTotal).toBe(0);
    expect(plan.flags).toContain('contradictory_category');
  });

  it('separa no socio, deporte, convenio vigente, pendiente, revocado y condonación', () => {
    expect(planReinstatementMonths({ role: 'non_member', balance: 45000, bajaMonth: '2026-01' }).klass).toBe('E');
    expect(planReinstatementMonths({
      months: [{ period: '2026-03', capital: 12000, social: false, lineKind: 'other' }],
      balance: 0,
      bajaMonth: '2026-04',
    }).flags).toContain('non_social');
    expect(planReinstatementMonths({
      months: [monthly('2026-06', 40000)],
      agreementStatus: 'vigente',
      balance: 40000,
      bajaMonth: '2026-07',
    }).klass).toBe('F');
    expect(planReinstatementMonths({
      months: [monthly('2026-06', 40000)],
      agreementStatus: 'pendiente',
      bajaMonth: '2026-07',
    }).flags).toContain('agreement_pending');
    expect(planReinstatementMonths({
      months: [monthly('2026-06', 40000)],
      agreementStatus: 'revocado',
      balance: 40000,
      bajaMonth: '2026-07',
    }).klass).toBe('A');
    expect(planReinstatementMonths({
      months: [monthly('2026-06', 40000)],
      special: true,
      balance: 40000,
      bajaMonth: '2026-07',
    }).blockReason).toMatch(/vigente/i);
  });

  it('un crédito sin meses es clase H y el saldo sin meses es clase C', () => {
    expect(planReinstatementMonths({ credit: 35000, balance: -35000, bajaMonth: '2026-01' }).klass).toBe('H');
    expect(planReinstatementMonths({ balance: 40000, bajaMonth: '2026-01' }).klass).toBe('C');
  });
});
