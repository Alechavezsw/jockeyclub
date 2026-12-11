import { describe, expect, it } from 'vitest';
import {
  collectionTennisPeriodChoices,
  collectionTennisPreview,
  confirmedTennisRemainder,
  memberCoveredTennisDueOns,
  memberHasTennisAbono,
} from './dues';
import { duesCollectionGate } from './memberPayments';

const TODAY = new Date('2026-11-26T12:00:00-03:00');

function gomez(overrides = {}) {
  return {
    id: 'd6b13d47-7696-4b2b-90f9-ae82f8d434e0',
    memberId: '10935',
    name: 'Miguel Angel Gomez Flores',
    tier: 'socio_familiar',
    status: 'active',
    outstandingBalance: 0,
    nextDueDate: '2026-12-10',
    cuotaCategories: ['ABONO TENIS', 'SOCIO FAMILIAR'],
    paymentHistory: [],
    feeLedgerLines: [
      {
        id: 'nov-tenis',
        date: '2026-11-01',
        type: 'Cuota (ABONO TENIS)',
        description: 'Noviembre del 2026 · Regularización administrativa autorizada 26/11/2026',
        amount: 12000,
        collected: 0,
        pending: 0,
        source: 'liquidation',
      },
    ],
    ...overrides,
  };
}

describe('abono tenis regularizado — socio 10935', () => {
  it('noviembre con pending 0 no se vuelve a cobrar y queda al día', () => {
    const member = gomez();
    expect(memberHasTennisAbono(member)).toBe(true);
    expect(member.cuotaCategories).toContain('ABONO TENIS');
    expect(memberCoveredTennisDueOns(member).has('2026-11-10')).toBe(true);

    const choices = collectionTennisPeriodChoices(member, TODAY);
    expect(choices).toEqual([]);
    expect(collectionTennisPreview(member, TODAY).cash).toBe(0);
    expect(collectionTennisPreview(member, TODAY).clear).toBe(true);

    const gate = duesCollectionGate(member, {
      amount: 12000,
      chargeScope: 'abono_tenis',
      paidOn: TODAY,
    });
    expect(gate.blocked).toBe(true);
    expect(gate.theoretical).toBe(0);
    expect(member.outstandingBalance).toBe(0);
    expect(member.paymentHistory).toEqual([]);
  });

  it('un pago exclusivo de cuota social no marca el tenis como pago', () => {
    const member = gomez({
      feeLedgerLines: [{ date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 }],
      paymentHistory: [{
        id: 'pay-social',
        status: 'paid',
        chargeScope: 'social',
        concept: 'Cuota social · Noviembre de 2026',
        periodDueOns: ['2026-11-10'],
        amount: 70000,
      }],
    });
    expect(memberCoveredTennisDueOns(member).has('2026-11-10')).toBe(false);
    const choices = collectionTennisPeriodChoices(member, TODAY);
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({ dueOn: '2026-11-10', capital: 12000, surcharge: 0 });
  });

  it('no crea meses de tenis desde la categoría, la cuota social o una tarifa enviada', () => {
    const member = gomez({
      outstandingBalance: 82000,
      nextDueDate: '2026-11-10',
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 82000, capitalOpen: 82000 }],
      feeLedgerLines: [{ date: '2026-11-01', type: 'Cuota (SOCIO FAMILIAR)', pending: 70000, amount: 70000 }],
    });
    expect(collectionTennisPeriodChoices(member, TODAY, { monthlyAmount: 12000 })).toEqual([]);
    expect(collectionTennisPreview(member, TODAY).cash).toBe(0);
  });

  it.each([
    { tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'] },
    { tier: 'grupo_familiar_familiar', familyPrincipalNumber: '12345', cuotaCategories: ['GRUPO FAMILIAR (Familiar)'] },
    { tier: 'fundador', cuotaCategories: ['FUNDADOR'], outstandingBalance: 0, duesOpenPeriods: [] },
  ])('conserva la deuda propia real de tenis para $tier aunque no tenga categoría', (identity) => {
    const member = gomez({
      ...identity,
      feeLedgerLines: [{ date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 5000, collected: 7000 }],
      paymentHistory: [{ id: 'partial', chargeScope: 'abono_tenis', amount: 7000, periodDueOns: ['2026-11-10'] }],
    });
    const choices = collectionTennisPeriodChoices(member, TODAY, { monthlyAmount: 99000 });
    expect(choices).toEqual([expect.objectContaining({ dueOn: '2026-11-10', capital: 5000, surcharge: 0, chargeScope: 'abono_tenis' })]);
    expect(collectionTennisPreview(member, TODAY).cash).toBe(5000);
  });

  it('solo muestra meses empezados y respeta el calendario de Argentina', () => {
    const member = gomez({ feeLedgerLines: [
      { date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000 },
      { date: '2026-12-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000 },
    ] });
    expect(collectionTennisPeriodChoices(member, new Date('2026-12-01T01:00:00Z')).map(row => row.dueOn))
      .toEqual(['2026-11-10']);
    expect(collectionTennisPeriodChoices(member, new Date('2026-12-01T03:01:00Z')).map(row => [row.dueOn, row.kind]))
      .toEqual([['2026-11-10', 'overdue'], ['2026-12-10', 'upcoming']]);
  });

  it('una lectura vacía vigente reemplaza un auxiliar viejo en meta', () => {
    const member = gomez({
      feeLedgerLines: [],
      meta: { feeLedgerLines: [{ date: '2026-11-01', type: 'Cuota (ABONO TENIS)', pending: 12000, amount: 12000 }] },
    });
    expect(collectionTennisPeriodChoices(member, TODAY)).toEqual([]);
  });

  it('un remanente se cobra solo, y otro mes pendiente se conserva', () => {
    const member = gomez({
      feeLedgerLines: [
        {
          date: '2026-10-01',
          type: 'Cuota (ABONO TENIS)',
          description: 'Octubre del 2026',
          amount: 12000,
          pending: 12000,
          collected: 0,
        },
        {
          date: '2026-11-01',
          type: 'Cuota (ABONO TENIS)',
          description: 'Noviembre del 2026',
          amount: 12000,
          pending: 5000,
          collected: 7000,
        },
      ],
    });
    const choices = collectionTennisPeriodChoices(member, TODAY);
    expect(choices.map((row) => [row.dueOn, row.capital])).toEqual([
      ['2026-10-10', 12000],
      ['2026-11-10', 5000],
    ]);
    expect(choices.every((row) => row.surcharge === 0)).toBe(true);
    const gate = duesCollectionGate(member, {
      amount: 17000,
      chargeScope: 'abono_tenis',
      paidOn: TODAY,
    });
    expect(gate.blocked).toBe(false);
    expect(duesCollectionGate(member, {
      amount: 17001,
      chargeScope: 'abono_tenis',
      paidOn: TODAY,
    }).blocked).toBe(true);
  });
});


describe('tenis de un titular en recuperación', () => {
  it('un período excluido con obligación deportiva comprobada no se muestra como social ni como pago', () => {
    const member = {
      memberId: '99999001', tier: 'socio_familiar', status: 'active', outstandingBalance: 12000,
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'], meta: {socialBillingExcluded:true},
      settledSocialDueOns: [], duesOpenPeriods: [{dueOn:'2026-12-10',capital:12000,capitalOpen:12000,lateBase:0}],
      feeLedgerLines:[{date:'2026-12-01',type:'Cuota (ABONO TENIS)',amount:12000,pending:12000,collected:0}],
    };
    expect(confirmedTennisRemainder(member)).toBe(12000);
    expect(collectionTennisPeriodChoices(member,new Date('2026-12-07T12:00:00-03:00')).map(r=>r.capital)).toEqual([12000]);
    expect(confirmedTennisRemainder({...member,meta:{socialBillingExcluded:false,socialBillingResumeFrom:'2027-01'}})).toBe(12000);
    expect(confirmedTennisRemainder({...member,meta:{}})).toBe(0);
    expect(confirmedTennisRemainder({...member,duesOpenPeriods:[{dueOn:'2026-12-10',capitalOpen:12000,lateBase:70000}]})).toBe(0);
    expect(confirmedTennisRemainder({...member,feeLedgerLines:[...member.feeLedgerLines,{date:'2026-12-01',type:'Cuota (SOCIO FAMILIAR)',amount:70000,pending:70000}]})).toBe(0);
    expect(member.settledSocialDueOns).toEqual([]);
  });
});
