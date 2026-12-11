import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
  buildFeePeriodCharges, aggregateFeeChargeDeltas, feePackLinesFromMembers,
  liquidateFeePeriod, prepareFeePeriodDraft, refreshFeePeriodWithDiscounts,
} from './feeBilling';
import { duesAmountForMember, duesTennisAbonoAmountForAccount } from '../members/dues';
import { attachHouseholdToMembers } from '../members/households';

// Ejecuta los mismos cálculos que el cron; sólo reemplaza su servidor y lecturas de red.
const cronSource = stripTypeScriptTypes(readFileSync(
  new URL('../../../supabase/functions/auto-fee-liquidation/index.ts', import.meta.url), 'utf8',
).replace(/^import[^\n]*\n/gm, ''));
const cron = new Function('Deno', `${cronSource}; return { buildCharges, loadMembers };`)(
  { serve() {} },
);

const PERIOD = { year: 2027, month: 1 };
const TODAY = new Date('2027-01-01T12:00:00-03:00');

// Compare the actual charge payloads sent to the atomic promotion RPC, not the removed cron aggregator.
const sortedCharges = rows => [...rows].sort((a, b) =>
  JSON.stringify([a.memberId, a.dueOn, a.tierId, a.addAmount, a.category])
    .localeCompare(JSON.stringify([b.memberId, b.dueOn, b.tierId, b.addAmount, b.category])));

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
    expect(sortedCharges(cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(sortedCharges(charges));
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
    expect(sortedCharges(cron.buildCharges(await cronMembers(members), 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(sortedCharges(buildFeePeriodCharges(members, PERIOD, TODAY, [])));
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

describe('el abono emitido por el alta no se vuelve a liquidar', () => {
  const enrollment = { period: '2027-01', createdCharge: true };
  const tennisMember = (proof = enrollment) => ({
    id: 'enrolled', memberId: '200', name: 'Socio con alta de tenis', status: 'active',
    tier: 'socio_vitalicio', cuotaCategories: ['SOCIO (Vitalicio)', 'ABONO TENIS'],
    meta: { tennisBillingOwner: 'member', tennisEnrollment: proof },
  });

  it('conserva la cuota social del mes y vuelve a emitir tenis el mes siguiente, también en el cron', async () => {
    const member = { ...tennisMember(), tier: 'socio_individual',
      cuotaCategories: ['SOCIO INDIVIDUAL', 'ABONO TENIS'] };
    const loaded = await cronMembers([member]);
    expect(loaded[0].tennisEnrollment).toEqual(enrollment);
    const current = buildFeePeriodCharges([member], PERIOD, TODAY, []);
    expect(current).toEqual([
      { memberId: '200', addAmount: 40000, tierId: 'socio_individual', category: 'SOCIO INDIVIDUAL', dueOn: '2027-01-10' },
    ]);
    expect(cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set())).toEqual(current);
    const next = buildFeePeriodCharges([member], { year: 2027, month: 2 }, new Date('2027-02-01T12:00:00-03:00'), []);
    expect(next.map(row => [row.tierId, row.addAmount])).toEqual([
      ['abono_tenis', 12000], ['socio_individual', 40000],
    ]);
    expect(cron.buildCharges(loaded, 2027, 2, '2027-02-01', [], new Set()).toSorted((a, b) => a.tierId.localeCompare(b.tierId)))
      .toEqual(next);
    // La prueba de emisión no borra la categoría ni cambia la tarifa del servicio.
    expect(duesAmountForMember(member, TODAY)).toBe(52000);
    expect(member.cuotaCategories).toEqual(['SOCIO INDIVIDUAL', 'ABONO TENIS']);
  });

  it('omite solo el abono propio del titular y conserva el de los otros integrantes', async () => {
    const members = family();
    members[0].meta.tennisEnrollment = enrollment;
    const current = buildFeePeriodCharges(members, PERIOD, TODAY, []);
    expect(aggregateFeeChargeDeltas(current).map(row => [row.memberId, row.amount])).toEqual([
      ['100', 82000], ['102', 12000],
    ]);
    expect(sortedCharges(cron.buildCharges(await cronMembers(members), 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(sortedCharges(current));
  });

  it('un integrante con alta propia no genera otro abono ni lo traslada al titular', async () => {
    const members = family();
    members[2].meta.tennisEnrollment = enrollment;
    const current = buildFeePeriodCharges(members, PERIOD, TODAY, []);
    expect(current.filter(row => row.memberId === '102')).toEqual([]);
    expect(aggregateFeeChargeDeltas(current).map(row => [row.memberId, row.amount])).toEqual([['100', 94000]]);
    const loaded = await cronMembers(members);
    expect(loaded[0].adherents.find(row => row.memberId === '102').tennisEnrollment).toEqual(enrollment);
    expect(attachHouseholdToMembers(members)[0].adherents.find(row => row.memberId === '102').tennisEnrollment)
      .toEqual(enrollment);
    expect(sortedCharges(cron.buildCharges(loaded, 2027, 1, '2027-01-01', [], new Set())))
      .toEqual(sortedCharges(current));
  });

  it.each([
    undefined,
    { period: '2027-01' },
    { period: '2027-01', createdCharge: false },
    { period: '2027-01', createdCharge: 'true' },
    { createdCharge: true },
    { period: '2026-12', createdCharge: true },
  ])('no omite el abono sin prueba estricta de emisión del mismo mes: %j', async proof => {
    const member = tennisMember(null);
    member.meta.tennisEnrollment = proof;
    const current = buildFeePeriodCharges([member], PERIOD, TODAY, []);
    expect(current).toEqual([
      { memberId: '200', addAmount: 12000, tierId: 'abono_tenis', category: 'ABONO TENIS', dueOn: '2027-01-10' },
    ]);
    expect(cron.buildCharges(await cronMembers([member]), 2027, 1, '2027-01-01', [], new Set())).toEqual(current);
  });

  it('al refrescar el borrador respeta cero y elimina el concepto emitido; el mes siguiente vuelve normal', () => {
    const member = tennisMember();
    const draft = { id: 'fp-2027-01', ...PERIOD, source: 'app', status: 'draft', amount: 12000,
      pack: { total: 12000, concepts: [{ tierId: 'abono_tenis', total: 12000 }], charges: [] } };
    const refreshed = refreshFeePeriodWithDiscounts(draft, [member], { discountRules: [] }, TODAY);
    expect(refreshed.changed).toBe(true);
    expect(refreshed.period.amount).toBe(0);
    expect(refreshed.period.pack).toMatchObject({ total: 0, concepts: [], charges: [] });
    expect(refreshed.period.lines).toEqual([]);
    expect(feePackLinesFromMembers([member], TODAY, TODAY)).toEqual([]);
    const next = { ...draft, id: 'fp-2027-02', year: 2027, month: 2, amount: 0, pack: { total: 0, concepts: [] } };
    const february = new Date('2027-02-01T12:00:00-03:00');
    const following = refreshFeePeriodWithDiscounts(next, [member], { discountRules: [] }, february);
    expect(following.period.amount).toBe(12000);
    expect(following.period.pack.concepts.map(row => row.tierId)).toEqual(['abono_tenis']);
  });

  it('preparar, generar o refrescar un pendiente sin cargos no recupera el monto anterior', () => {
    const members = [tennisMember()];
    const draft = { id: 'fp-2027-01', ...PERIOD, source: 'app', status: 'draft', amount: 12000,
      pack: { total: 12000, concepts: [{ tierId: 'abono_tenis', total: 12000 }] } };
    expect(prepareFeePeriodDraft([draft], draft.id, members, TODAY, { discountRules: [] }).period.amount).toBe(0);
    const generated = liquidateFeePeriod([draft], draft.id, members, TODAY, { discountRules: [] });
    expect(generated.pendingCharges).toEqual([]);
    expect(generated.period.amount).toBe(0);
    expect(generated.period.pack.total).toBe(0);
    expect(generated.period.pack.history.at(-1).amount).toBe(0);
    const pending = { ...draft, status: 'pending', pack: { ...draft.pack,
      charges: [{ memberId: '200', addAmount: 12000, tierId: 'abono_tenis', dueOn: '2027-01-10' }] } };
    const refreshed = refreshFeePeriodWithDiscounts(pending, members, { discountRules: [] }, TODAY);
    expect(refreshed.period.amount).toBe(0);
    expect(refreshed.period.pack).toMatchObject({ total: 0, concepts: [], charges: [] });
  });
});
