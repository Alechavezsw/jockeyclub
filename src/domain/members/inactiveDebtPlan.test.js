import { describe, expect, it } from 'vitest';
import { planReinstatementMonths, REINSTATEMENT_SOCIAL_CAPITAL } from './inactiveDebtPlan';

const month = (period, capital, extra = {}) => ({
  period,
  capital,
  surcharge: 0,
  social: true,
  complete: true,
  ...extra,
});

describe('planReinstatementMonths', () => {
  it('cuatro meses completos suman 280000 y bonifican el recargo', () => {
    const plan = planReinstatementMonths({
      months: [
        month('2026-06', 70000, { surcharge: 7000 }),
        month('2026-07', 70000, { surcharge: 7000 }),
        month('2026-08', 36000, { surcharge: 3600 }),
        month('2026-09', 40000, { surcharge: 4000 }),
      ],
      balance: 216000,
    });
    expect(plan.klass).toBe('A');
    expect(plan.simulatedCapital).toBe(4 * REINSTATEMENT_SOCIAL_CAPITAL);
    expect(plan.originalSurcharge).toBe(21600);
    expect(plan.simulatedTotal).toBe(280000);
    expect(plan.blockReason).toBe('');
  });

  it('un mes parcial no se eleva a 70000 y un crédito se descuenta una sola vez', () => {
    const plan = planReinstatementMonths({
      months: [
        month('2026-10', 20000, { complete: false, surcharge: 2000 }),
        month('2026-11', 70000, { surcharge: 7000 }),
      ],
      credit: 70000,
      balance: 90000,
    });
    expect(plan.simulatedCapital).toBe(90000);
    expect(plan.creditsApplied).toBe(70000);
    expect(plan.simulatedTotal).toBe(20000);
  });

  it('no genera cuota de un mes posterior a la baja', () => {
    const plan = planReinstatementMonths({
      months: [month('2026-09', 70000), month('2026-10', 70000)],
      bajaMonth: '2026-09',
      balance: 70000,
    });
    expect(plan.months.map((row) => row.period)).toEqual(['2026-09']);
    expect(plan.excluded).toBe(1);
    expect(plan.simulatedTotal).toBe(70000);
  });

  it('el integrante con titular no duplica la cuota del grupo', () => {
    const plan = planReinstatementMonths({
      months: [month('2026-08', 70000)],
      role: 'member',
      titularKnown: true,
      balance: 0,
    });
    expect(plan.simulatedTotal).toBe(0);
    expect(plan.coveredByTitular).toBe(1);
    expect(plan.klass).toBe('G');
  });

  it('separa no socio, grupo sin titular y saldo sin meses', () => {
    expect(planReinstatementMonths({ role: 'non_member', balance: 45000 }).klass).toBe('E');
    expect(planReinstatementMonths({
      role: 'member',
      titularKnown: false,
      months: [month('2026-08', 70000)],
    }).klass).toBe('D');
    expect(planReinstatementMonths({ balance: 40000 }).klass).toBe('C');
    expect(planReinstatementMonths({ credit: 35000, balance: -35000 }).klass).toBe('H');
    expect(planReinstatementMonths({ special: true, months: [month('2026-08', 70000)] }).klass).toBe('F');
  });
});
