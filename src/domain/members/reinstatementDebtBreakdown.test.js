import { describe, expect, it } from 'vitest';
import { reinstatementDebtBreakdown } from './reinstatementDebtBreakdown.js';

const member = {
  id: '358c4926-60b1-4114-92cc-d5b64c8039ec',
  memberId: '90001',
  outstandingBalance: 500000,
  familyPrincipalNumber: '90001',
};

function historicalPlan(overrides = {}) {
  return {
    member_id: member.id,
    member_number: member.memberId,
    klass: 'B',
    month_count: 8,
    original_capital: 480000,
    original_surcharge: 20000,
    simulated_capital: 560000,
    credits_applied: 10000,
    simulated_total: 550000,
    blocked_amount: 480000,
    block_reason: 'Verificar categoría y saldos acumulados.',
    flags: ['accumulated', 'contradictory_category'],
    built_at: '2026-12-01T12:00:00Z',
    periods: [
      ['2026-02', 50000], ['2026-03', 50000], ['2026-04', 50000],
      ['2026-05', 90000], ['2026-06', 60000], ['2026-07', 60000],
      ['2026-08', 60000], ['2026-09', 60000],
    ].map(([period, capital]) => ({
      period, capital, blocked: true, complete: false, evidence: 'deudas-mes',
      lineKind: period === '2026-05' ? 'accumulated' : 'monthly',
    })),
    ...overrides,
  };
}

const corte = { total: 500000, capital: 480000, recargos: 20000, intereses: 0, sinImputar: 0, periodos: 8, corte: '2026-11-03' };
const corteWithCredit = {
  total: 740000.45, capital: 751000, recargos: 24000.45,
  intereses: 0, sinImputar: -35000, periodos: 16, corte: '2026-11-03',
};

function historyWithCredit() {
  return historicalPlan({
    month_count: 16, original_capital: 751000, original_surcharge: 24000.45,
    credits_applied: 0, flags: ['contradictory_category'],
    periods: [
      ['2025-03', 35000], ['2025-04', 41000], ['2025-05', 41000], ['2025-06', 41000],
      ['2025-07', 41000], ['2025-08', 41000], ['2025-09', 41000], ['2025-10', 50000],
      ['2025-11', 50000], ['2025-12', 50000], ['2026-01', 50000], ['2026-02', 50000],
      ['2026-03', 50000], ['2026-04', 50000], ['2026-05', 60000], ['2026-06', 60000],
    ].map(([period, capital]) => ({
      period, capital, blocked: true, complete: false, evidence: 'deudas-mes', lineKind: 'monthly',
    })),
  });
}

describe('reinstatementDebtBreakdown', () => {
  it('explica los $500.000 de una cuenta de prueba con importes históricos sin usar la simulación ni fabricar cuotas', () => {
    const plan = historicalPlan();
    const before = structuredClone({ member, plan, corte });
    const breakdown = reinstatementDebtBreakdown(member, {
      plan, corte,
      ledgerLines: [{ id: 'paid', date: '2026-01-01', type: 'Cuota', amount: 50000, collected: 50000, pending: 0 }],
    });
    expect(breakdown.balance).toBe(500000);
    expect(breakdown.current.rows).toEqual([]);
    expect(breakdown.history.total).toBe(500000);
    expect(breakdown.history.documentedTotal).toBe(500000);
    expect(breakdown.history.difference).toBe(0);
    expect(breakdown.history.rows.filter(row => row.period).map(row => [row.period, row.amount])).toEqual([
      ['2026-02', 50000], ['2026-03', 50000], ['2026-04', 50000], ['2026-05', 90000],
      ['2026-06', 60000], ['2026-07', 60000], ['2026-08', 60000], ['2026-09', 60000],
    ]);
    expect(breakdown.history.rows.find(row => row.period === '2026-05')).toMatchObject({
      periodLabel: 'Mayo de 2026', concept: 'Saldo acumulado', status: 'Pendiente de revisión',
    });
    expect(breakdown.history.rows.at(-1)).toMatchObject({
      concept: 'Recargos históricos', period: '', amount: 20000,
    });
    expect(breakdown.history.rows.every(row => !Object.hasOwn(row, 'pending'))).toBe(true);
    expect(breakdown.history.flags).toContain('La categoría histórica difiere de la categoría de la ficha.');
    expect({ member, plan, corte }).toEqual(before);
  });

  it('mantiene en cero una ficha conciliada aunque el libro y el antecedente conserven importes viejos', () => {
    const result = reinstatementDebtBreakdown({ ...member, outstandingBalance: 0 }, {
      plan: historicalPlan(), corte,
      ledgerLines: [{ id: 'old', date: '2026-02-01', amount: 50000, pending: 50000 }],
    });
    expect(result.balance).toBe(0);
    expect(result.current).toEqual({ rows: [], total: 0, difference: 0 });
    expect(result.history.total).toBe(500000);
    expect(result.history.difference).toBe(-500000);
    const credit = reinstatementDebtBreakdown({ ...member, outstandingBalance: -5000 }, { plan: historicalPlan() });
    expect(credit.balance).toBe(-5000);
    expect(credit.current.total).toBe(0);
  });

  it('muestra cada remanente real y la diferencia sin exigir que coincida todo el libro', () => {
    const result = reinstatementDebtBreakdown({ ...member, outstandingBalance: 95000 }, {
      ledgerLines: [
        { id: 'social', memberNumber: '90001', date: '', description: 'Noviembre del 2026', type: 'Cuota social', amount: 70000, collected: 20000, pending: 50000 },
        { id: 'tennis', memberNumber: '90001', date: '2026-11-01', type: 'Abono tenis', amount: 12000, collected: 0, pending: 12000 },
      ],
    });
    expect(result.current.total).toBe(62000);
    expect(result.current.difference).toBe(33000);
    expect(result.current.rows[0]).toMatchObject({ period: '2026-11', amount: 70000, collected: 20000, pending: 50000 });
    expect(result.current.rows[1].concept).toBe('Abono tenis');
    expect(result.history).toBeNull();
  });

  it('un ajuste con fecha de registro no se convierte en una cuota de ese mes', () => {
    const result = reinstatementDebtBreakdown(member, {
      ledgerLines: [{
        id: 'adjustment', date: '2026-11-23', type: 'AJUSTE ADMINISTRATIVO',
        description: 'Saldo histórico existente', source: 'connect_admin_reconciliation_20261123',
        amount: 500000, pending: 500000,
      }],
    });
    expect(result.current.rows[0]).toMatchObject({ period: '', periodLabel: 'Sin período identificado', pending: 500000 });
  });

  it('no incorpora el antecedente ni las líneas de otro integrante o del titular', () => {
    const dependent = { ...member, memberId: '90003', outstandingBalance: 12000 };
    const result = reinstatementDebtBreakdown(dependent, {
      plan: historicalPlan(),
      ledgerLines: [
        { id: 'principal', memberNumber: '90001', amount: 500000, pending: 500000 },
        { id: 'own', memberNumber: '090003', type: 'Abono tenis', date: '2026-12-01', amount: 12000, pending: 12000 },
      ],
    });
    expect(result.history).toBeNull();
    expect(result.current.total).toBe(12000);
    expect(result.isDependent).toBe(true);
    expect(result.principalNumber).toBe('90001');
    const wrongId = reinstatementDebtBreakdown(member, { plan: historicalPlan({ member_id: 'other' }) });
    expect(wrongId.history).toBeNull();
  });

  it('explica por concepto un corte sin meses, sin repartir el capital por tarifa', () => {
    const result = reinstatementDebtBreakdown(member, { corte });
    expect(result.history.rows).toHaveLength(2);
    expect(result.history.rows.every(row => row.period === '')).toBe(true);
    expect(result.history.rows.find(row => row.key === 'history:unallocated').amount).toBe(480000);
    expect(result.history.documentedTotal).toBe(500000);
  });

  it('no cuenta dos veces un registro idéntico y conserva visible cualquier discrepancia histórica', () => {
    const plan = historicalPlan();
    plan.periods.push({ ...plan.periods[0] });
    const duplicate = reinstatementDebtBreakdown(member, { plan, corte });
    expect(duplicate.history.documentedTotal).toBe(500000);
    plan.periods.push({ ...plan.periods[0], capital: 10000 });
    const conflicting = reinstatementDebtBreakdown(member, { plan, corte });
    expect(conflicting.history.total).toBe(500000);
    expect(conflicting.history.documentedTotal).toBe(510000);
    expect(conflicting.history.flags).toContain('Hay más de un registro para el mismo período; deben revisarse antes de cobrar.');
    expect(conflicting.history.flags).toContain('La suma del detalle histórico difiere del total del antecedente. Requiere conciliación.');
  });

  it('no duplica sinImputar ni asigna un mes inválido y preserva los centavos', () => {
    const result = reinstatementDebtBreakdown({ ...member, outstandingBalance: 100.51 }, {
      plan: historicalPlan({
        original_capital: 80.11, original_surcharge: 10.20,
        periods: [{ period: '2026-13', capital: 40.11, lineKind: 'partial', blocked: true }],
      }),
      corte: { capital: 80.11, recargos: 10.20, intereses: 0, sinImputar: 10.20, total: 100.51 },
    });
    expect(result.history.rows[0].period).toBe('');
    expect(result.history.documentedTotal).toBe(100.51);
    expect(result.history.unallocated).toBe(50.20);
    expect(result.history.difference).toBe(0);
  });

  it('desglosa 751.000 + 24.000,45 − 35.000 como 740.000,45 sin cambiar saldo ni meses', () => {
    const account = { ...member, outstandingBalance: 740000.45 };
    const plan = historyWithCredit();
    const before = structuredClone({ account, plan, corteWithCredit });
    const result = reinstatementDebtBreakdown(account, { plan, corte: corteWithCredit });
    expect(result.balance).toBe(740000.45);
    expect(result.current.rows).toEqual([]);
    expect(result.history).toMatchObject({
      capital: 751000, surcharge: 24000.45, credit: 35000, unallocated: 0,
      total: 740000.45, documentedTotal: 740000.45, difference: 0,
    });
    expect(result.history.rows.filter(row => row.period)).toHaveLength(16);
    expect(result.history.rows.find(row => row.key === 'history:credit')).toMatchObject({
      period: '', concept: 'Crédito histórico incluido en el total', amount: -35000,
      detail: 'Importe acreedor informado en el corte de LILA, ya descontado del total histórico.',
    });
    expect(result.history.flags).not.toContain('La suma del detalle histórico difiere del total del antecedente. Requiere conciliación.');
    expect({ account, plan, corteWithCredit }).toEqual(before);
  });

  it('explica el mismo crédito con un corte sin meses, sin descontarlo dos veces del capital', () => {
    const result = reinstatementDebtBreakdown({ ...member, outstandingBalance: 740000.45 }, { corte: corteWithCredit });
    expect(result.history.rows).toHaveLength(3);
    expect(result.history.rows.every(row => row.period === '')).toBe(true);
    expect(result.history.rows.find(row => row.key === 'history:unallocated').amount).toBe(751000);
    expect(result.history.rows.find(row => row.key === 'history:credit').amount).toBe(-35000);
    expect(result.history.documentedTotal).toBe(740000.45);
    expect(result.history.difference).toBe(0);
  });

  it('conserva una discrepancia real aunque el corte también documente un crédito', () => {
    const plan = historyWithCredit();
    plan.periods[0].capital += 1000;
    const result = reinstatementDebtBreakdown({ ...member, outstandingBalance: 740000.45 }, { plan, corte: corteWithCredit });
    expect(result.history.credit).toBe(35000);
    expect(result.history.total).toBe(740000.45);
    expect(result.history.documentedTotal).toBe(741000.45);
    expect(result.history.flags).toContain('La suma del detalle histórico difiere del total del antecedente. Requiere conciliación.');
  });

  it('sin corte no convierte el crédito simulado del plan en una deducción histórica', () => {
    const result = reinstatementDebtBreakdown(member, { plan: historicalPlan({ credits_applied: 35000 }) });
    expect(result.history.credit).toBe(0);
    expect(result.history.rows.some(row => row.key === 'history:credit')).toBe(false);
    expect(result.history.total).toBe(500000);
    expect(result.history.documentedTotal).toBe(500000);
  });
});
