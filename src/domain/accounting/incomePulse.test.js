import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_OF_ACCOUNTS } from './chartOfAccounts';
import { gaugeCeiling, incomePulse } from './incomePulse';

const chart = DEFAULT_CHART_OF_ACCOUNTS;

describe('incomePulse', () => {
  it('suma solo ingresos del día y los parte por rubro', () => {
    const pulse = incomePulse({
      chartOfAccounts: chart,
      today: '2026-12-03',
      scope: 'day',
      journalEntries: [
        {
          id: 'j1',
          status: 'posted',
          date: '2026-12-03',
          concept: 'Cuota social',
          lines: [
            { accountId: 'coa-1.1.01', debit: 70000, credit: 0 },
            { accountId: 'coa-4.1.01', debit: 0, credit: 70000 },
          ],
        },
        {
          id: 'j2',
          status: 'posted',
          date: '2026-12-03',
          concept: 'Alquiler salón',
          lines: [
            { accountId: 'coa-1.1.01', debit: 15000, credit: 0 },
            { accountId: 'coa-4.1.02', debit: 0, credit: 15000 },
          ],
        },
        {
          id: 'ayer',
          status: 'posted',
          date: '2026-12-02',
          lines: [
            { accountId: 'coa-4.1.01', debit: 0, credit: 40000 },
          ],
        },
        {
          id: 'gasto',
          status: 'posted',
          date: '2026-12-03',
          lines: [
            { accountId: 'coa-5.1.04', debit: 8000, credit: 0 },
          ],
        },
      ],
    });

    expect(pulse.total).toBe(85000);
    expect(pulse.parts.map((part) => part.id)).toEqual(['cuotas', 'reservas']);
    expect(pulse.source).toBe('diario');
  });

  it('el mes incluye los días del mismo mes y deja afuera el anterior', () => {
    const pulse = incomePulse({
      chartOfAccounts: chart,
      today: '2026-12-03',
      scope: 'month',
      journalEntries: [
        {
          id: 'd1',
          date: '2026-12-01',
          lines: [{ accountId: 'coa-4.1.01', debit: 0, credit: 10000 }],
        },
        {
          id: 'nov',
          date: '2026-11-30',
          lines: [{ accountId: 'coa-4.1.01', debit: 0, credit: 99999 }],
        },
      ],
    });
    expect(pulse.total).toBe(10000);
  });

  it('si el diario no tiene ingresos del período, usa la caja', () => {
    const pulse = incomePulse({
      chartOfAccounts: chart,
      today: '2026-12-03',
      scope: 'day',
      journalEntries: [],
      cashMovements: [
        { id: 'c1', movementType: 'income', amount: 12000, concept: 'Derecho de pileta', createdAt: '2026-12-03T15:00:00.000Z' },
        { id: 'c2', movementType: 'expense', amount: 5000, concept: 'Insumos', createdAt: '2026-12-03T16:00:00.000Z' },
      ],
    });
    expect(pulse.total).toBe(12000);
    expect(pulse.parts[0].id).toBe('pileta');
    expect(pulse.source).toBe('caja');
  });

  it('la pileta no se cuenta como reserva aunque comparten cuenta', () => {
    const pulse = incomePulse({
      chartOfAccounts: chart,
      today: '2026-12-04',
      scope: 'month',
      journalEntries: [
        {
          id: 'pileta',
          date: '2026-12-04',
          sourceModule: 'pileta',
          concept: 'Cuota de pileta',
          lines: [
            { accountId: 'coa-1.1.09', debit: 90000, credit: 0 },
            { accountId: 'coa-4.1.02', debit: 0, credit: 90000 },
          ],
        },
        {
          id: 'salon',
          date: '2026-12-02',
          sourceModule: 'reservas',
          lines: [
            { accountId: 'coa-1.1.03', debit: 200000, credit: 0 },
            { accountId: 'coa-4.1.02', debit: 0, credit: 200000 },
          ],
        },
        {
          id: 'estacionamiento',
          date: '2026-12-03',
          sourceModule: 'otros_ingresos',
          concept: 'Rendición estacionamiento',
          lines: [
            { accountId: 'coa-1.1.01', debit: 26000, credit: 0 },
            { accountId: 'coa-4.1.03', debit: 0, credit: 26000 },
          ],
        },
      ],
    });
    const byId = Object.fromEntries(pulse.parts.map((part) => [part.id, part.amount]));
    expect(byId.pileta).toBe(90000);
    expect(byId.reservas).toBe(200000);
    expect(byId.cuotas).toBeUndefined();
    expect(byId.porteria).toBe(26000);
    expect(pulse.total).toBe(316000);
  });

  it('un día vacío no inventa un monto', () => {
    const pulse = incomePulse({
      chartOfAccounts: chart,
      today: '2026-12-03',
      journalEntries: [],
      cashMovements: [],
    });
    expect(pulse.total).toBe(0);
    expect(pulse.parts).toEqual([]);
    expect(pulse.source).toBe('vacio');
    expect(gaugeCeiling(0)).toBe(20000);
  });
});
