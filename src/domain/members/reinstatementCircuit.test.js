import { describe, expect, it } from 'vitest';
import { collectGate, nextSocialDue, reinstatementGate } from './reinstatementCircuit';

describe('reinstatementCircuit', () => {
  it('acepta efectivo y rechaza transferencia pendiente y Mercado Pago sin aprobar', () => {
    expect(collectGate({ method: 'efectivo', amount: 70000, balance: 280000 }).ok).toBe(true);
    expect(collectGate({ method: 'transferencia', verified: false, amount: 100, balance: 100 }).ok).toBe(false);
    expect(collectGate({ method: 'mercadopago', externalStatus: 'pending', amount: 100, balance: 100 }).ok).toBe(false);
    expect(collectGate({ method: 'mercadopago', externalStatus: 'approved', amount: 100, balance: 100 }).account).toBe('Mercado Pago');
    expect(collectGate({ method: 'efectivo', amount: 300000, balance: 280000 }).ok).toBe(false);
  });

  it('no reactiva con saldo si no hay acuerdo, y sí cuando el acuerdo está vigente', () => {
    expect(reinstatementGate({ balance: 380000, hasEconomicDecision: true }).ok).toBe(false);
    expect(reinstatementGate({ balance: 150000, hasEconomicDecision: true, agreementLive: true }).ok).toBe(true);
    expect(reinstatementGate({ balance: 0, hasEconomicDecision: true }).ok).toBe(true);
    expect(reinstatementGate({ balance: 0, nonMember: true, hasEconomicDecision: true }).ok).toBe(false);
    expect(reinstatementGate({ operational: true, balance: 0, hasEconomicDecision: true }).ok).toBe(false);
  });

  it('la próxima cuota no repite un mes ya regularizado', () => {
    expect(nextSocialDue('2026-12-01', [])).toBe('2026-12-10');
    expect(nextSocialDue('2026-12-15', [])).toBe('2027-01-10');
    expect(nextSocialDue('2026-12-01', ['2026-12'])).toBe('2027-01-10');
  });
});
