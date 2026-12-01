import { describe, expect, it } from 'vitest';
import {
  agreementAuthorizes,
  assertReinstatementChoice,
  planReinstatementMonths,
  quoteInactiveRegularization,
  REINSTATEMENT_SOCIAL_CAPITAL,
  reinstatementOptions,
  separateDebtAmounts,
} from './inactiveDebtPlan';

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

  it('si el saldo es el capital más el recargo histórico, el recargo no se cobra', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-02', 35000, { surcharge: 3500 })],
      balance: 38500,
      bajaMonth: '2026-09',
    });
    expect(plan.klass).toBe('A');
    expect(plan.simulatedTotal).toBe(70000);
    expect(plan.flags).toContain('surcharge_explained');
    const amounts = separateDebtAmounts(plan, 38500);
    expect(amounts.updatedCapital).toBe(70000);
    expect(amounts.historicalCapital).toBe(35000);
    expect(amounts.historicalSurcharge).toBe(3500);
    expect(amounts.unexplained).toBe(0);
    expect(amounts.updatedCapital + amounts.historicalCapital).not.toBe(amounts.historicalBalance);
  });

  it('un saldo acumulado deja la ordinaria solo sobre los meses comprobados', () => {
    const plan = planReinstatementMonths({
      months: [
        monthly('2026-06', 40000),
        { period: '2026-07', capital: 1114000, social: true, lineKind: 'accumulated' },
      ],
      balance: 1154000,
      bajaMonth: '2026-08',
    });
    const options = reinstatementOptions({ plan, balance: 1154000 });
    expect(plan.klass).toBe('B');
    expect(options.ordinary.available).toBe(true);
    expect(options.ordinary.amount).toBe(70000);
    expect(options.ordinary.posts).toBe(false);
    expect(options.amounts.accumulated).toBe(1114000);
    expect(options.debtRemains).toBe(true);
    expect(options.review.confirmationBlocked).toBe(true);
  });

  it('una simulación en cero con saldo histórico no significa que no deba', () => {
    const plan = planReinstatementMonths({
      months: [{ period: '2026-08', capital: 1114000, social: true, lineKind: 'accumulated' }],
      balance: 1114000,
      bajaMonth: '2026-08',
    });
    const options = reinstatementOptions({ plan, balance: 1114000 });
    expect(options.ordinary.available).toBe(false);
    expect(options.ordinary.amount).toBeNull();
    expect(options.debtRemains).toBe(true);
    expect(options.amounts.historicalBalance).toBe(1114000);
  });

  it('el acuerdo global exige documento distinto del acta', () => {
    const bare = { status: 'vigente', reference: 'ACTA 12', documentRef: 'ACTA 12', approvedOn: '2026-11-01', authorizedAmount: 150000, conditions: 'Importe global' };
    expect(agreementAuthorizes(bare)).toBe(false);
    const documented = { ...bare, documentRef: 'expediente-comision-12' };
    expect(agreementAuthorizes(documented)).toBe(true);
    expect(agreementAuthorizes({ ...documented, status: 'pendiente' })).toBe(false);
    expect(agreementAuthorizes({ ...documented, status: 'revocado' })).toBe(false);
    expect(agreementAuthorizes({ ...documented, status: 'incumplido' })).toBe(false);
    expect(agreementAuthorizes({ status: 'active', reference: 'x', documentRef: 'y', approvedOn: '2026-01-01', authorizedAmount: 1, conditions: 'congelada' })).toBe(false);
    const choice = assertReinstatementChoice('acuerdo', {
      plan: planReinstatementMonths({ balance: 1114000, bajaMonth: '2026-08' }),
      balance: 1114000,
      agreement: documented,
    });
    expect(choice.posts).toBe(false);
    expect(choice.amount).toBe(150000);
    expect(() => assertReinstatementChoice('acuerdo', {
      plan: planReinstatementMonths({ balance: 1114000, bajaMonth: '2026-08' }),
      agreement: bare,
    })).toThrow(/respaldo/);
  });

  it('la condonación documentada puede ser cero y la ordinaria no se habilita sin meses', () => {
    const condonation = {
      status: 'aprobado',
      reference: 'ACTA 4',
      documentRef: 'resolucion-4',
      approvedOn: '2026-10-02',
      authorizedAmount: 0,
      conditions: 'Condonación total de la deuda social histórica',
    };
    expect(agreementAuthorizes(condonation)).toBe(true);
    const plan = planReinstatementMonths({ balance: 40000, bajaMonth: '2026-01' });
    expect(plan.klass).toBe('C');
    expect(() => assertReinstatementChoice('ordinaria', { plan, balance: 40000 })).toThrow(/meses/);
    expect(assertReinstatementChoice('revision', { plan, balance: 40000 }).posts).toBe(false);
  });

  it('la categoría contradictoria y el no socio no habilitan la tarifa ordinaria', () => {
    const contradictory = planReinstatementMonths({
      months: [monthly('2026-02', 35000)],
      balance: 35000,
      contradictory: true,
      bajaMonth: '2026-09',
    });
    expect(reinstatementOptions({ plan: contradictory, balance: 35000 }).ordinary.available).toBe(false);
    const outsider = planReinstatementMonths({ role: 'non_member', balance: 45000, bajaMonth: '2026-01' });
    expect(reinstatementOptions({ plan: outsider, balance: 45000 }).ordinary.available).toBe(false);
    const missingTitular = planReinstatementMonths({
      months: [monthly('2026-08', 70000)],
      role: 'member',
      titularKnown: false,
      balance: 70000,
      bajaMonth: '2026-09',
    });
    expect(reinstatementOptions({ plan: missingTitular, balance: 70000 }).ordinary.available).toBe(false);
  });
});

describe('quoteInactiveRegularization', () => {
  const four = planReinstatementMonths({
    months: ['2026-06', '2026-07', '2026-08', '2026-09'].map((period) => monthly(period, 70000)),
    balance: 280000,
    bajaMonth: '2026-10',
  });

  it('cuatro cuotas de 70000 quedan en 280000 sin recargo ni cobro', () => {
    const quote = quoteInactiveRegularization({
      plan: four,
      balance: 280000,
      selectedPeriods: four.months.map((row) => row.period),
    });
    expect(quote.updatedCapital).toBe(280000);
    expect(quote.balanceAfter).toBe(280000);
    expect(quote.residual).toBe(0);
    expect(quote.surchargeAfter).toBe(0);
    expect(quote.paymentsCreated).toBe(0);
    expect(quote.reactivates).toBe(false);
  });

  it('descuenta el crédito una sola vez', () => {
    const plan = planReinstatementMonths({
      months: [monthly('2026-10', 40000), monthly('2026-11', 40000)],
      credit: 70000,
      balance: 80000,
      bajaMonth: '2026-12',
    });
    const quote = quoteInactiveRegularization({
      plan,
      balance: 80000,
      selectedPeriods: ['2026-10', '2026-11'],
    });
    expect(quote.updatedCapital).toBe(140000);
    expect(quote.creditsApplied).toBe(70000);
    expect(quote.balanceAfter).toBe(70000);
    const again = quoteInactiveRegularization({
      plan: { ...plan, creditsApplied: plan.creditsApplied },
      balance: 70000,
      selectedPeriods: ['2026-10'],
      consumedCredit: 70000,
      regularizedPeriods: ['2026-11'],
    });
    expect(again.creditsApplied).toBe(0);
  });

  it('la regularización parcial reemplaza solo los meses elegidos y conserva el resto', () => {
    const plan = planReinstatementMonths({
      months: [
        monthly('2026-01', 40000),
        monthly('2026-02', 40000),
        monthly('2026-03', 40000),
        { period: '2026-04', capital: 380000, social: true, lineKind: 'accumulated' },
      ],
      balance: 500000,
      bajaMonth: '2026-05',
    });
    const quote = quoteInactiveRegularization({
      plan,
      balance: 500000,
      selectedPeriods: ['2026-01', '2026-02', '2026-03'],
    });
    expect(quote.updatedCapital).toBe(210000);
    expect(quote.originalCapital).toBe(120000);
    expect(quote.residual).toBe(380000);
    expect(quote.balanceAfter).toBe(590000);
    expect(quote.balanceAfter).not.toBe(500000 + 210000);
  });

  it('un saldo acumulado y un pago parcial no se pueden elegir', () => {
    const plan = planReinstatementMonths({
      months: [
        { period: '2026-08', capital: 1114000, social: true, lineKind: 'accumulated' },
        { period: '2025-04', capital: 24000, social: true, lineKind: 'partial' },
      ],
      balance: 1138000,
      bajaMonth: '2026-08',
    });
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 1138000,
      selectedPeriods: ['2026-08'],
    })).toThrow(/comprobado/);
  });

  it('un acuerdo global no exige los meses y una condonación puede dejar el saldo en cero', () => {
    const documented = {
      status: 'vigente',
      reference: 'ACTA 12',
      documentRef: 'expediente-12',
      approvedOn: '2026-11-01',
      authorizedAmount: 150000,
      conditions: 'Importe global de reincorporación',
    };
    const quote = quoteInactiveRegularization({
      plan: planReinstatementMonths({ balance: 500000, bajaMonth: '2026-08' }),
      balance: 500000,
      modality: 'acuerdo',
      agreement: documented,
    });
    expect(quote.balanceAfter).toBe(150000);
    expect(quote.residual).toBe(0);
    expect(quote.periods).toEqual([]);
    const condoned = quoteInactiveRegularization({
      plan: planReinstatementMonths({ balance: 40000, bajaMonth: '2026-01' }),
      balance: 40000,
      modality: 'acuerdo',
      agreement: { ...documented, authorizedAmount: 0, conditions: 'Condonación total' },
    });
    expect(condoned.balanceAfter).toBe(0);
    expect(condoned.paymentsCreated).toBe(0);
  });

  it('rechaza acuerdo sin documento, revocado, período ya regularizado, saldo cambiado y socio operativo', () => {
    const plan = four;
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      modality: 'acuerdo',
      agreement: { status: 'vigente', reference: 'ACTA 1', documentRef: 'ACTA 1', approvedOn: '2026-01-01', authorizedAmount: 1, conditions: 'x' },
    })).toThrow(/respaldo/);
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      modality: 'acuerdo',
      agreement: { status: 'revocado', reference: 'ACTA 1', documentRef: 'exp', approvedOn: '2026-01-01', authorizedAmount: 1, conditions: 'x' },
    })).toThrow(/respaldo/);
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      selectedPeriods: ['2026-06'],
      regularizedPeriods: ['2026-06'],
    })).toThrow(/ya fue regularizado/);
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      expectedBalance: 1000,
      selectedPeriods: ['2026-06'],
    })).toThrow(/saldo cambió/);
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      operational: true,
      selectedPeriods: ['2026-06'],
    })).toThrow(/operativo/);
    expect(() => quoteInactiveRegularization({
      plan,
      balance: 280000,
      selectedPeriods: ['2026-06'],
      frozenPeriods: ['2026-06'],
    })).toThrow(/convenio vigente/);
  });

  it('no habilita la ordinaria a un no socio, un integrante sin titular ni una categoría contradictoria', () => {
    expect(() => quoteInactiveRegularization({
      plan: planReinstatementMonths({ role: 'non_member', balance: 45000, bajaMonth: '2026-01' }),
      balance: 45000,
      selectedPeriods: ['2026-01'],
    })).toThrow(/no permiten/);
    expect(() => quoteInactiveRegularization({
      plan: planReinstatementMonths({
        months: [monthly('2026-02', 35000)],
        balance: 35000,
        contradictory: true,
        bajaMonth: '2026-09',
      }),
      balance: 35000,
      selectedPeriods: ['2026-02'],
    })).toThrow(/no permiten/);
  });

  it('un socio sin meses comprobados no tiene regularización ordinaria', () => {
    expect(() => quoteInactiveRegularization({
      plan: planReinstatementMonths({ balance: 0, bajaMonth: '2026-01' }),
      balance: 0,
      selectedPeriods: [],
    })).toThrow(/períodos/);
  });
});
