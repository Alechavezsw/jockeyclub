import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import { buildFeePeriodCharges, aggregateFeeChargeDeltas } from './feeBilling';
import { duesAmountForMember, duesTennisAbonoAmountForAccount } from '../members/dues';
import { attachHouseholdToMembers } from '../members/households';

// Ejecuta los mismos cálculos que el cron; sólo reemplaza su servidor y lecturas de red.
const cronSource = stripTypeScriptTypes(readFileSync(
  new URL('../../../supabase/functions/auto-fee-liquidation/index.ts', import.meta.url), 'utf8',
).replace(/^import[^\n]*\n/gm, ''));
const cron = new Function('Deno', `${cronSource}; return { buildCharges, aggregateDeltas, loadMembers };`)(
  { serve() {} },
);

const PERIOD = { year: 2027, month: 1 };
const TODAY = new Date('2027-01-01T12:00:00-03:00');

function family() {
  return [
    { id: 'parent', memberId: '100', name: 'Titular', status: 'active', tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'], adherents: [], meta: {} },
    { id: 'legacy', memberId: '101', name: 'Integrante anterior', status: 'active', tier: 'grupo_familiar_familiar',
      familyPrincipalNumber: '100', cuotaCategories: ['GRUPO FAMILIAR (Familiar)', 'ABONO TENIS'], meta: {} },
    { id: 'personal', memberId: '102', name: 'Integrante con abono propio', status: 'active', tier: 'grupo_familiar_familiar',
      familyPrincipalNumber: '100', cuotaCategories: ['GRUPO FAMILIAR (Familiar)', 'ABONO TENIS'], meta: { tennisBillingOwner: 'member' } },
  ];
}

async function cronMembers(members) {
  const rows = members.map(member => ({
    id: member.id, member_number: member.memberId, status: member.status, tier: member.tier,
    joined_at: null,
    meta: { ...member.meta, cuotaCategories: member.cuotaCategories, familyPrincipalNumber: member.familyPrincipalNumber },
  }));
  const admin = {
    from(table) {
      const query = {
        select() { return query; }, eq() { return query; }, order() { return query; },
        async range() { return { data: table === 'members' ? rows : [], error: null }; },
      };
      return query;
    },
  };
  return cron.loadMembers(admin);
}

describe('abono personal de un integrante en la liquidación mensual', () => {
  it('cobra una sola cuota familiar y conserva cada abono en su cuenta, también en el cron', async () => {
    const members = family();
    const charges = buildFeePeriodCharges(members, PERIOD, TODAY, []);
    const deltas = aggregateFeeChargeDeltas(charges);
    expect(deltas).toEqual([
      { memberId: '100', amount: 94000, periods: [{ dueOn: '2027-01-10', capital: 94000, lateBase: 70000, tennisCapital: 24000 }] },
      { memberId: '102', amount: 12000, addOnOnly: true, periods: [{ dueOn: '2027-01-10', capital: 12000, lateBase: 0 }] },
    ]);
    const loaded = await cronMembers(members);
    expect(loaded.find(member => member.memberId === '102').tennisBillingOwner).toBe('member');
    expect(loaded.find(member => member.memberId === '100').adherents.find(row => row.memberId === '102').tennisBillingOwner)
      .toBe('member');
    expect(cron.aggregateDeltas(cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(deltas);
  });

  it('la marca personal no genera otra cuota social aunque el integrante conserve una categoría social', async () => {
    const members = family().filter(member => member.memberId !== '101');
    members[1].cuotaCategories = ['SOCIO FAMILIAR', 'ABONO TENIS'];
    const charges = buildFeePeriodCharges(members, PERIOD, TODAY, []);
    expect(charges.filter(row => row.memberId === '102')).toEqual([
      { memberId: '102', addAmount: 12000, tierId: 'abono_tenis', category: 'ABONO TENIS', dueOn: '2027-01-10' },
    ]);
    const loaded = await cronMembers(members);
    expect(cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set()).filter(row => row.memberId === '102'))
      .toEqual(charges.filter(row => row.memberId === '102'));
    expect(duesAmountForMember(members[1], TODAY, { chargeScope: 'social' })).toBe(0);
  });

  it('sin la marca conserva la facturación de los integrantes en el titular', async () => {
    const members = family();
    members[2].meta = {};
    const deltas = aggregateFeeChargeDeltas(buildFeePeriodCharges(members, PERIOD, TODAY, []));
    expect(deltas).toEqual([
      { memberId: '100', amount: 106000, periods: [{ dueOn: '2027-01-10', capital: 106000, lateBase: 70000, tennisCapital: 36000 }] },
    ]);
    expect(cron.aggregateDeltas(cron.buildCharges(await cronMembers(members), 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(deltas);
  });

  it('el importe mensual mostrado tampoco suma al titular el abono personal del integrante', () => {
    const members = attachHouseholdToMembers(family());
    expect(duesTennisAbonoAmountForAccount(members[0], TODAY)).toBe(24000);
    expect(duesTennisAbonoAmountForAccount(members[1], TODAY)).toBe(0);
    expect(duesTennisAbonoAmountForAccount(members[2], TODAY)).toBe(12000);
    expect(members[0].adherents.find(row => row.memberId === '102').tennisBillingOwner).toBe('member');
  });

  it('un integrante inactivo no genera su abono ni lo desplaza a la cuenta del titular', async () => {
    const members = family();
    members[2].status = 'inactive';
    const charges = buildFeePeriodCharges(members, PERIOD, TODAY, []);
    expect(charges.filter(row => row.memberId === '102')).toEqual([]);
    expect(charges.find(row => row.tierId === 'abono_tenis')?.addAmount).toBe(24000);
    const loaded = await cronMembers(members);
    const cronCharges = cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set());
    expect(cronCharges.filter(row => row.memberId === '102')).toEqual([]);
    expect(cronCharges.find(row => row.tierId === 'abono_tenis')?.addAmount).toBe(24000);
  });
});
