import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { correctionAmount, correctionChangesFromDraft, correctionDraftFromState, correctionMonthRange } from './memberDuesCorrectionDraft';

const state = { balance: 140000, dueDay: 10, periods: [
  { dueOn: '2026-10-10', capital: 70000, capitalOpen: 70000, amountMode: 'tariff' },
  { dueOn: '2026-11-10', capital: 70000, capitalOpen: 30000, amountMode: 'tariff' },
], coveredDueOns: ['2026-09-10'], permissions: { canCorrect: true, canSetBalance: false }, unallocatedLines: [] };

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00')); });
afterEach(() => vi.useRealTimers());

describe('borrador de corrección de deuda', () => {
  it('lee pesos argentinos sin convertir miles en centavos y rechaza números ambiguos', () => {
    expect(correctionAmount('70.000')).toBe(70000);
    expect(correctionAmount('$ 1.234.567,89')).toBe(1234567.89);
    expect(correctionAmount('70000.50')).toBe(70000.5);
    expect(correctionAmount('70.00.0')).toBeNull();
    expect(correctionAmount('')).toBeNull();
    expect(correctionAmount('-50')).toBeNull();
    expect(correctionAmount('-50', { allowNegative: true })).toBe(-50);
  });

  it('agrega solamente meses explícitos ya iniciados con su vencimiento de categoría', () => {
    expect(correctionMonthRange('2026-07', '2026-09', '2026-12-11', 18))
      .toEqual(['2026-07-18', '2026-08-18', '2026-09-18']);
    expect(() => correctionMonthRange('2026-12', '2027-01', '2026-12-11')).toThrow(/ya comenzaron/);
    expect(() => correctionMonthRange('2026-13')).toThrow(/rango/);
  });

  it('preserva el saldo por defecto y manda sólo cambios, con motivo y sin inventar pagos', () => {
    const draft = correctionDraftFromState(state);
    draft.reason = 'Corrección documentada';
    draft.rows[0] = { ...draft.rows[0], capital: '40.000', amountMode: 'fixed', action: 'set' };
    const changes = correctionChangesFromDraft(draft, state);
    expect(changes).toMatchObject({ targetBalance: null, unallocatedTransfers: [], paymentPlan: { action: 'keep' } });
    expect(changes.periods).toEqual([{ dueOn: '2026-10-10', action: 'set', capital: 40000, amountMode: 'fixed' }]);
    expect(draft.rows[1].capital).toBe('30000');
  });

  it('no permite reabrir un mes cubierto ni modificar saldo sin permiso', () => {
    const draft = correctionDraftFromState(state, { reason: 'Corrección documentada',
      periods: [{ dueOn: '2026-09-10', action: 'set', capital: 30000, amountMode: 'fixed' }] });
    expect(() => correctionChangesFromDraft(draft, state)).toThrow(/saldado/);
    const balanceDraft = correctionDraftFromState(state, { reason: 'Corrección documentada', targetBalance: 1 });
    expect(() => correctionChangesFromDraft(balanceDraft, state)).toThrow(/no puede modificar el saldo/);
  });

  it('exige una fuente real y disponible para distribuir saldo sin duplicarlo', () => {
    const withSource = { ...state, unallocatedLines: [{ id: 'origin', pending: 60000 }] };
    const draft = correctionDraftFromState(withSource, { reason: 'Distribución documentada',
      periods: [{ dueOn: '2026-10-10', action: 'set', capital: 40000, amountMode: 'fixed' }],
      unallocatedTransfers: [{ lineId: 'origin', amount: 60000 }] });
    expect(correctionChangesFromDraft(draft, withSource).unallocatedTransfers).toEqual([{ lineId: 'origin', amount: 60000 }]);
    draft.transfers.origin = '60.001';
    expect(() => correctionChangesFromDraft(draft, withSource)).toThrow(/disponible/);
  });

  it('conserva pagos reales del plan y el vencimiento AMET sin crear deuda de cuotas futuras', () => {
    const withPlan = { ...state, dueDay: 18, periods: [{ dueOn: '2026-11-18', capital: 70000, capitalOpen: 30000 }],
      paymentPlan: { installments: [{ dueOn: '2026-11-18', payable: 70000, paid: 40000 }] } };
    const draft = correctionDraftFromState(withPlan, { reason: 'Plan documentado', paymentPlan: { action: 'replace', value: {
      installments: [
        { dueOn: '2026-11-10', capital: 70000, payable: 70000, paid: 0, linkedToDues: true },
        { dueOn: '2027-01-10', capital: 40000, payable: 40000, paid: 999, linkedToDues: true },
        { dueOn: '2026-12-10', capital: 10000, payable: 10000, paid: 0, linkedToDues: false },
      ],
    } } });
    expect(draft.paymentPlan.value.installments[0]).toMatchObject({ dueOn: '2026-11-18', paid: 40000 });
    expect(draft.paymentPlan.value.installments[1]).toMatchObject({ dueOn: '2027-01-18', paid: 0 });
    expect(draft.paymentPlan.value.installments[2]).toMatchObject({ dueOn: '2026-12-10', linkedToDues: false });
    expect(correctionChangesFromDraft(draft, withPlan).periods).toEqual([
      { dueOn: '2026-11-18', action: 'set', capital: 30000, amountMode: 'fixed' },
    ]);
  });
});
