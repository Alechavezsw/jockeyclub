import { describe, expect, it } from 'vitest';
import { allocateCombinedCharge, combinedChargeJournalCredits } from './combinedChargeAllocation';

describe('una operación / varios conceptos / una recaudación', () => {
  it('cobro total: $82.000 se imputa a social $70.000 y tenis $12.000', () => {
    const a = allocateCombinedCharge({ amount: 82000, socialCapital: 70000, tennisCapital: 12000 });
    expect(a).toEqual({
      amount: 82000, socialAmount: 70000, surchargeAmount: 0, tennisAmount: 12000,
      conceptScope: 'social_tenis', pendingSocial: 0, pendingTennis: 0,
    });
    const credits = combinedChargeJournalCredits(a);
    expect(credits).toEqual([
      { account: 'Cuotas Sociales', type: 'credit', amount: 70000 },
      { account: 'Abonos de Tenis', type: 'credit', amount: 12000 },
    ]);
    expect(credits.reduce((s, row) => s + row.amount, 0)).toBe(82000);
  });

  it('parcial social primero: el tenis no queda cobrado sin dinero', () => {
    const a = allocateCombinedCharge({ amount: 50000, socialCapital: 70000, tennisCapital: 12000 });
    expect(a.socialAmount).toBe(50000);
    expect(a.tennisAmount).toBe(0);
    expect(a.pendingSocial).toBe(20000);
    expect(a.pendingTennis).toBe(12000);
  });

  it('parcial repartido: no duplica ingreso', () => {
    const a = allocateCombinedCharge({ amount: 76000, socialCapital: 70000, tennisCapital: 12000 });
    expect(a.socialAmount).toBe(70000);
    expect(a.tennisAmount).toBe(6000);
    expect(a.pendingTennis).toBe(6000);
    expect(combinedChargeJournalCredits(a).reduce((s, v) => s + v.amount, 0)).toBe(76000);
  });

  it('recargo sólo sobre social y tenis sin mora', () => {
    const a = allocateCombinedCharge({ amount: 89000, socialCapital: 70000, socialSurcharge: 7000, tennisCapital: 12000 });
    expect(a).toMatchObject({ socialAmount: 70000, surchargeAmount: 7000, tennisAmount: 12000 });
    expect(combinedChargeJournalCredits(a)).toEqual([
      { account: 'Cuotas Sociales', type: 'credit', amount: 77000 },
      { account: 'Abonos de Tenis', type: 'credit', amount: 12000 },
    ]);
  });

  it('un solo concepto sigue funcionando', () => {
    expect(allocateCombinedCharge({ amount: 12000, tennisCapital: 12000 }).conceptScope).toBe('abono_tenis');
    expect(allocateCombinedCharge({ amount: 70000, socialCapital: 70000 }).conceptScope).toBe('social');
  });

  it('no permite montos inválidos ni inventa anticipos', () => {
    expect(() => allocateCombinedCharge({ amount: 83000, socialCapital: 70000, tennisCapital: 12000 })).toThrow(/supera/);
    expect(() => allocateCombinedCharge({ amount: -5, socialCapital: 70000 })).toThrow(/válidos/);
  });
});
