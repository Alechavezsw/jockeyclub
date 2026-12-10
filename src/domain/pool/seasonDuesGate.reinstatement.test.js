import { describe, expect, it } from 'vitest';
import { accessDuesDebt, clubEntryGate, piletaPayAccess, seasonDuesGate } from './seasonDuesGate';

const member = (dueOn, others = []) => ({
  memberId: '99900001', status: 'active', tier: 'socio_familiar',
  outstandingBalance: 90000,
  gateSocialPeriods: [{ dueOn, capital: 30000, kind: 'reinstatement_plan' }, ...others],
});

describe('vencimientos reales del convenio de reincorporación', () => {
  it('una cuota que vence el 20 no bloquea el 11 ni el propio 20', () => {
    const account = member('2026-12-20');
    for (const today of ['2026-12-11', '2026-12-20']) {
      expect(clubEntryGate(account, { today }).blocked).toBe(false);
      expect(seasonDuesGate(account, { today }).blocked).toBe(false);
      expect(piletaPayAccess(account, { today }).canPay).toBe(true);
    }
    expect(clubEntryGate(account, { today: '2026-12-21' })).toMatchObject({ blocked: true, owed: 30000 });
  });
  it('una cuota del 5 bloquea desde el 6 y alcanza al grupo familiar', () => {
    const holder = member('2026-12-05');
    const dependent = { memberId: '99900002', status: 'active', tier: 'adherente', familyPrincipalNumber: holder.memberId };
    expect(accessDuesDebt(holder, [], { today: '2026-12-06' }).hasOverduePlan).toBe(true);
    expect(seasonDuesGate(holder, { today: '2026-12-06' }).blocked).toBe(true);
    expect(clubEntryGate(dependent, { today: '2026-12-06', members: [holder, dependent] }).blocked).toBe(true);
    expect(piletaPayAccess(holder, { today: '2026-12-06' }).canPay).toBe(false);
  });
  it('mantiene el vencimiento mensual de las cuotas sociales nuevas', () => {
    const account = member('2026-12-20', [{ dueOn: '2026-12-10', capital: 70000, kind: 'social' }]);
    expect(clubEntryGate(account, { today: '2026-12-10' }).blocked).toBe(false);
    expect(clubEntryGate(account, { today: '2026-12-11' })).toMatchObject({ blocked: true, owed: 70000 });
    expect(clubEntryGate(account, { today: '2026-12-21' }).owed).toBe(100000);
  });
  it('bloquea un residual revocado sin mes con una razón de conciliación y sin fabricar fecha', () => {
    const account = { ...member('2026-12-20'), gateSocialPeriods: [{ kind: 'reinstatement_hold', capital: 45000, dueOn: null }] };
    expect(accessDuesDebt(account, [], { today: '2026-12-01' })).toMatchObject({ owed: 45000, hasDebt: false, hasReinstatementHold: true });
    expect(clubEntryGate(account, { today: '2026-12-01' })).toMatchObject({ blocked: true, reason: 'Deuda de reincorporación pendiente de conciliación' });
    expect(seasonDuesGate(account, { today: '2026-12-01' }).blocked).toBe(true);
    expect(piletaPayAccess(account, { today: '2026-12-01' }).canPay).toBe(false);
    expect(account.gateSocialPeriods[0].dueOn).toBeNull();
  });
});
