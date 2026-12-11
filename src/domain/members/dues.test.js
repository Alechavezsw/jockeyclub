import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import {
  applyAutomaticDues,
  afterCollectDues,
  diffAutomaticDues,
  duesAmountForHousehold,
  duesAmountForMember,
  duesChargeBreakdown,
  duesPayableAmount,
  duesPayableForMember,
  getOverdueMembers,
  getDueTodayMembers,
  getUpcomingDuesMembers,
  quotaHeadline,
  isVitalicioMember,
  isDuesExemptMember,
  householdHasCommissionMember,
  isCommissionMember,
  dbMemberIsDuesExempt,
  toWhatsAppPhone,
  buildWhatsAppDuesUrl,
  nextDuesDueDate,
  pinDuesDueDate,
  duesDueMoment,
  monthsBehindOnDues,
  firstUnpaidDuesDate,
  formatMonthsBehind,
  unpaidSocialDuesAmount,
  canChargeSocialDues,
  isAmetDuesMember,
  memberHasTennisAbono,
  duesTennisAbonoAmount,
  collectionTennisPeriodChoices,
  collectionTennisPreview,
  memberCoveredDueOns,
  paymentIsTennisAbonoOnly,
  duesAmetQuotaAmount,
  duesAmetInterestAmount,
  duesDueDayForMember,
  duesOnJoin,
  duesPeriodChargeLines,
  isMemberBillingActive,
  collectionPeriodChoices,
  reactivateChargeQuote,
  memberDueFact,
  socialDuesStoredBalance,
  hasVerifiedOperationalClearEvidence,
  paymentAmountTowardDueOn,
  accumulatedPaymentCapitalTowardDueOn,
  listAdminOperationalClears,
  isValidAdminOperationalClear,
  openPeriodUncoveredCapital,
  shouldBlockCollectingDueOn,
  assertRequestedDuesPeriodsCollectable,
} from './dues';
import { accountPaymentPlan, collectionPreview, payMemberDues } from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';
import { setRuntimeDiscountRules } from '../accounting/discountApplication';
import { memberFromRow } from '../../data/mappers.js';

const testCatalog = [
  { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 32000, sortOrder: 1 },
  { id: 'grupo_familiar_familiar', name: 'GRUPO FAMILIAR (Familiar)', monthlyDues: 38000, sortOrder: 2 },
  { id: 'socio_vitalicio', name: 'SOCIO (Vitalicio)', monthlyDues: 45000, sortOrder: 3 },
];

beforeEach(() => setRuntimeTierCatalog(testCatalog));
afterEach(() => {
  setRuntimeTierCatalog(null);
  setRuntimeDiscountRules([]);
});

const members = [
  { memberId: '1', name: 'A', tier: 'socio_individual', outstandingBalance: 32000, status: 'active', nextDueDate: '2026-06-10' },
  { memberId: '2', name: 'B', tier: 'socio_familiar', outstandingBalance: 0, status: 'active', nextDueDate: '2026-08-10' },
  { memberId: '3', name: 'C', tier: 'socio_vitalicio', outstandingBalance: 0, status: 'active', nextDueDate: '2026-09-10' },
  { memberId: '4', name: 'D', tier: 'socio_individual', outstandingBalance: 0, status: 'active', nextDueDate: '2026-07-10' },
];

describe('dues classification', () => {
  const today = new Date('2026-07-23T12:00:00');

  it('detecta cuotas vencidas por saldo', () => {
    const overdue = getOverdueMembers(members, today);
    // Solo #1 tiene saldo; #4 tiene nextDue pasado pero ficha 0 → no mora inventada.
    expect(overdue.map((m) => m.memberId)).toContain('1');
    expect(overdue.map((m) => m.memberId)).not.toContain('4');
    expect(overdue.map((m) => m.memberId)).not.toContain('2');
  });

  it('después del 10 la cuota impaga está en mora', () => {
    const overdue = getOverdueMembers([
      {
        memberId: 'm',
        name: 'M',
        tier: 'socio_individual',
        outstandingBalance: 40000,
        unpaidCapital: 40000,
        status: 'active',
        nextDueDate: '2026-10-10',
      },
    ], new Date('2026-10-11T12:00:00'));
    expect(overdue).toHaveLength(1);
    expect(overdue[0].duesStatus).toBe('mora');
  });

  it('el día 10 todavía vence, no entra en mora', () => {
    const member = {
      memberId: 'm',
      name: 'M',
      tier: 'socio_individual',
      outstandingBalance: 40000,
      unpaidCapital: 40000,
      status: 'active',
      nextDueDate: '2026-10-10',
    };
    const today = new Date('2026-10-10T12:00:00');
    expect(getOverdueMembers([member], today)).toHaveLength(0);
    expect(getDueTodayMembers([member], today)[0]?.duesStatus).toBe('due');
    expect(getUpcomingDuesMembers([member], { today })).toHaveLength(0);
  });

  it('ficha en 0 con nextDue pasado no figura en mora ni vencido hoy', () => {
    const member = {
      memberId: 'z',
      name: 'Z',
      tier: 'socio_individual',
      outstandingBalance: 0,
      unpaidCapital: 0,
      status: 'active',
      nextDueDate: '2026-06-10',
    };
    const today = new Date('2026-10-11T12:00:00');
    expect(getOverdueMembers([member], today)).toHaveLength(0);
    expect(getDueTodayMembers([member], today)).toHaveLength(0);
  });

  it('el saldo de cuota del padrón cuenta como mora aunque no tenga vencimiento cargado', () => {
    const overdue = getOverdueMembers([
      { memberId: 'l', name: 'Lila', tier: 'socio_familiar', outstandingBalance: 77000, status: 'active' },
    ], new Date('2026-10-17T12:00:00'));
    expect(overdue).toHaveLength(1);
    expect(overdue[0].amountDue).toBe(77000);
  });

  it('débitos importados con unpaidCapital LILA en 0 no figuran en mora', () => {
    const overdue = getOverdueMembers([
      {
        memberId: '11147',
        name: 'Elizabeth Beatriz Onsalo',
        tier: 'socio_familiar',
        outstandingBalance: 70000,
        unpaidCapital: 0,
        duesOpenPeriods: [],
        lastPaymentDate: '2026-11-01',
        status: 'active',
      },
      {
        memberId: '10559',
        name: 'Egla Anabel Costa',
        tier: 'socio_familiar',
        outstandingBalance: 709000,
        unpaidCapital: 717000,
        status: 'active',
      },
    ], new Date('2026-11-08T12:00:00'));
    expect(overdue.map((m) => m.memberId)).toEqual(['10559']);
    // Manda la ficha (entries); unpaidCapital no infla la mora.
    expect(overdue[0].amountDue).toBe(709000);
  });

  it('ficha en 0 no reabre deuda con unpaidCapital viejo (padrón = cobro = Consultar deuda)', () => {
    expect(socialDuesStoredBalance({
      outstandingBalance: 0,
      unpaidCapital: 98000,
    })).toBe(0);
    expect(socialDuesStoredBalance({
      outstandingBalance: 0,
      unpaidCapital: 0,
    })).toBe(0);
    // Desync: unpaid alto no reemplaza el saldo de ficha.
    expect(socialDuesStoredBalance({
      outstandingBalance: 70000,
      unpaidCapital: 98000,
    })).toBe(70000);
  });

  it('período abierto con ficha 0 no queda oculto; unpaidCapital 0 no tapa deuda nueva', () => {
    // Sin pago de respaldo → obligación nueva legítima.
    expect(socialDuesStoredBalance({
      outstandingBalance: 0,
      unpaidCapital: 0,
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
    })).toBe(70000);
    expect(socialDuesStoredBalance({
      outstandingBalance: 70000,
      unpaidCapital: 0,
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
    })).toBe(70000);
    expect(socialDuesStoredBalance({
      outstandingBalance: -15000,
      unpaidCapital: 0,
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
    })).toBe(55000);
  });

  it('ficha $0 con pagos imputados a esos períodos no se reabre por auxiliares abiertos', () => {
    const member = {
      outstandingBalance: 0,
      unpaidCapital: 0,
      duesOpenPeriods: [
        { dueOn: '2026-10-10', capital: 70000 },
        { dueOn: '2026-11-10', capital: 70000 },
      ],
      paymentHistory: [
        {
          id: 'p1',
          amount: 77000,
          status: 'paid',
          concept: 'Cuota octubre',
          periodDueOns: ['2026-10-10'],
        },
        {
          id: 'p2',
          amount: 70000,
          status: 'paid',
          concept: 'Cuota noviembre',
          periodDueOns: ['2026-11-10'],
        },
      ],
    };
    expect(hasVerifiedOperationalClearEvidence(member)).toBe(true);
    expect(socialDuesStoredBalance(member)).toBe(0);
  });

  it('pago antiguo sin periodDueOns no cancela una cuota nueva abierta', () => {
    const member = {
      outstandingBalance: 0,
      unpaidCapital: 0,
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
      paymentHistory: [
        { id: 'old', amount: 70000, status: 'paid', concept: 'Cuota agosto', paidAt: '2026-08-05' },
      ],
    };
    expect(hasVerifiedOperationalClearEvidence(member)).toBe(false);
    expect(socialDuesStoredBalance(member)).toBe(70000);
  });

  it('mismo número de comprobante con distintos ids no se colapsa', () => {
    const member = {
      paymentHistory: [
        {
          id: 'pay-a',
          receiptNumber: 'RC-SHARED',
          amount: 30000,
          status: 'paid',
          periodDueOns: ['2026-11-10'],
          imputations: [{ dueOn: '2026-11-10', capital: 30000 }],
        },
        {
          id: 'pay-b',
          receiptNumber: 'RC-SHARED',
          amount: 40000,
          status: 'paid',
          periodDueOns: ['2026-11-10'],
          imputations: [{ dueOn: '2026-11-10', capital: 40000 }],
        },
      ],
      outstandingBalance: 0,
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
    };
    expect(accumulatedPaymentCapitalTowardDueOn(member, '2026-11-10')).toBe(70000);
    expect(socialDuesStoredBalance(member)).toBe(0);
  });

  it('paymentAmountTowardDueOn usa imputación y no asume cobertura plena multi-período', () => {
    expect(paymentAmountTowardDueOn({
      amount: 30000,
      status: 'paid',
      periodDueOns: ['2026-11-10'],
      imputations: [{ dueOn: '2026-11-10', capital: 30000 }],
    }, '2026-11-10')).toBe(30000);
    expect(paymentAmountTowardDueOn({
      amount: 70000,
      status: 'paid',
      periodDueOns: ['2026-10-10', '2026-11-10'],
    }, '2026-11-10')).toBe(0);
    const member = {
      paymentHistory: [
        {
          id: 'p1',
          amount: 30000,
          status: 'paid',
          periodDueOns: ['2026-11-10'],
          imputations: [{ dueOn: '2026-11-10', capital: 30000 }],
        },
        {
          id: 'p1',
          amount: 30000,
          status: 'paid',
          periodDueOns: ['2026-11-10'],
          imputations: [{ dueOn: '2026-11-10', capital: 30000 }],
        },
      ],
    };
    expect(accumulatedPaymentCapitalTowardDueOn(member, '2026-11-10')).toBe(30000);
  });

  it('listAdminOperationalClears lee el registro persistente de meta sin hardcode', () => {
    const clears = listAdminOperationalClears({
      memberNumber: '101600',
      meta: {
        adminOperationalClear: {
          memberNumber: '101600',
          dueOn: '2026-10-10',
          amount: 6363.64,
          authorizedBy: 'Administración · Tesorería',
          authorizedAt: '2026-11-21',
          reason: 'Remanente octubre',
        },
      },
    });
    expect(clears).toHaveLength(1);
    expect(clears[0].amount).toBe(6363.64);
    expect(listAdminOperationalClears({ memberNumber: '101600' })).toEqual([]);
  });

  it('memberFromRow no duplica adminOperationalClear al expandir meta', () => {
    const clear = {
      memberNumber: '101600',
      dueOn: '2026-10-10',
      periodDueOns: ['2026-10-10'],
      amount: 6363.64,
      reason: 'Remanente octubre 2026 autorizado en cero operativo · pendiente de conciliación',
      authorizedBy: 'Administración · Tesorería',
      authorizedAt: '2026-11-21',
    };
    const member = memberFromRow({
      id: 'db-101600',
      member_number: '101600',
      full_name: 'María Florencia Ramírez Pericas',
      tier: 'socio_familiar',
      status: 'active',
      outstanding_balance: 0,
      next_due_date: '2026-12-10',
      meta: {
        unpaidCapital: 0,
        lastPaymentDate: '2026-11-08',
        duesOpenPeriods: [{ dueOn: '2026-10-10', capital: 10000, capitalOpen: 10000 }],
        adminOperationalClear: clear,
      },
    }, [{
      id: 'pay-ramirez-nov',
      amount: 70000,
      status: 'paid',
      concept: 'Cuota social · Noviembre de 2026',
      periodDueOns: ['2026-11-10'],
      paid_at: '2026-11-08',
    }]);

    // memberFromRow deja la misma autorización en top-level y en meta.
    expect(member.adminOperationalClear).toEqual(clear);
    expect(member.meta.adminOperationalClear).toEqual(clear);
    expect(listAdminOperationalClears(member)).toHaveLength(1);
    expect(socialDuesStoredBalance(member)).toBe(3636.36);
    expect(openPeriodUncoveredCapital(member, '2026-10-10', 10000)).toBe(3636.36);
    expect(hasVerifiedOperationalClearEvidence(member)).toBe(false);
  });

  it('rechaza excepciones administrativas sin importe máximo válido', () => {
    expect(isValidAdminOperationalClear({
      dueOn: '2026-10-10',
      reason: 'sin monto',
      authorizedBy: 'Tesorería',
    })).toBe(false);
    expect(listAdminOperationalClears({
      meta: {
        adminOperationalClear: {
          periodDueOns: ['2026-10-10'],
          authorizedBy: 'Tesorería',
          authorizedAt: '2026-11-21',
        },
      },
      duesOpenPeriods: [{ dueOn: '2026-10-10', capital: 6363.64 }],
    })).toEqual([]);
    expect(socialDuesStoredBalance({
      outstandingBalance: 0,
      duesOpenPeriods: [{ dueOn: '2026-10-10', capital: 6363.64 }],
      meta: {
        adminOperationalClear: {
          periodDueOns: ['2026-10-10'],
          authorizedBy: 'Tesorería',
        },
      },
    })).toBe(6363.64);
  });

  it('el resto de un mes ya cobrado en parte sigue siendo cobrable', () => {
    const member = {
      memberId: '100132',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 12000,
      unpaidCapital: 12000,
      nextDueDate: '2026-12-10',
      duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 12000, lateBase: 0 }],
      paymentHistory: [{
        id: 'debito-dic',
        amount: 70000,
        status: 'paid',
        concept: 'Cuota social · Diciembre de 2026 · Débito Visa',
        chargeScope: 'social',
        periodDueOns: ['2026-12-10'],
      }],
    };
    expect(openPeriodUncoveredCapital(member, '2026-12-10', 12000)).toBe(12000);
    expect(shouldBlockCollectingDueOn(member, '2026-12-10')).toBe(false);
    expect(memberCoveredDueOns(member, { chargeScope: 'social' }).has('2026-12-10')).toBe(false);
    expect(assertRequestedDuesPeriodsCollectable(
      member,
      ['2026-12-10'],
      [{ dueOn: '2026-12-10', capital: 12000, payable: 12000, kind: 'overdue' }],
    )).toEqual(['2026-12-10']);
  });

  it('capital_open ya neteado no vuelve a descontar el pago imputado', () => {
    const member = {
      outstandingBalance: 0,
      unpaidCapital: 0,
      paymentHistory: [{
        id: 'pay-partial',
        amount: 30000,
        status: 'paid',
        concept: 'Cuota noviembre',
        periodDueOns: ['2026-11-10'],
        imputations: [{ dueOn: '2026-11-10', capital: 30000, capitalOpen: 40000 }],
      }],
      // capital = original; capitalOpen = remanente post-imputación.
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000, capitalOpen: 40000 }],
    };
    expect(socialDuesStoredBalance(member)).toBe(40000);
    expect(openPeriodUncoveredCapital(member, '2026-11-10', 40000, {
      periodRow: member.duesOpenPeriods[0],
    })).toBe(40000);
    expect(hasVerifiedOperationalClearEvidence(member)).toBe(false);
  });

  it('unpaidCapital 0 sin duesOpenPeriods hidratados no silencia ficha positiva', () => {
    expect(socialDuesStoredBalance({
      outstandingBalance: 70000,
      unpaidCapital: 0,
    })).toBe(70000);
    expect(socialDuesStoredBalance({
      outstandingBalance: 70000,
      unpaidCapital: 0,
      duesOpenPeriods: [],
    })).toBe(0);
  });

  it('un alquiler en la cuenta no es mora de cuota', () => {
    const overdue = getOverdueMembers([
      {
        memberId: 's',
        name: 'Salón',
        tier: 'socio_individual',
        outstandingBalance: 80000,
        status: 'active',
        lastPaymentDate: '2026-10-12',
        nextDueDate: '2026-11-10',
      },
    ], new Date('2026-10-17T12:00:00'));
    expect(overdue).toHaveLength(0);
  });

  it('detecta próximas a vencer antes del día 10', () => {
    const upcoming = getUpcomingDuesMembers(members, { withinDays: 20, today });
    expect(upcoming.map((m) => m.memberId)).toEqual(['2']);
  });

  it('genera deuda automática al vencer sin saldo previo', () => {
    const updated = applyAutomaticDues(members, today);
    // Solo capital en ficha; el 10 % se suma al cobrar.
    expect(updated.find((m) => m.memberId === '4').outstandingBalance).toBe(40000);
    // Socio 1 ya tenía saldo y dos meses vencidos: completa a $ 40.000 × 2.
    expect(updated.find((m) => m.memberId === '1').outstandingBalance).toBe(80000);
    expect(updated.find((m) => m.memberId === '2').outstandingBalance).toBe(0);
  });

  it('acumula varios meses vencidos cuando el saldo estaba en cero', () => {
    const updated = applyAutomaticDues([{
      memberId: 'multi',
      name: 'Multi',
      tier: 'socio_individual',
      outstandingBalance: 0,
      status: 'active',
      nextDueDate: '2026-06-10',
    }], today);
    // Jun + Jul: $ 40.000 × 2 de capital, también antes de octubre.
    expect(updated[0].outstandingBalance).toBe(80000);
  });

  it('ciclo: cuota + cuota sin pagar = 2; recargo solo si paga después del 10', () => {
    setRuntimeTierCatalog(null);
    // Octubre liquidado, no pagó. Noviembre se suma encima.
    const afterOct = {
      memberId: '111591',
      name: 'Chávez',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 40000,
      nextDueDate: '2026-10-10',
      lastPaymentDate: null,
      adherents: [],
    };
    const afterNov = {
      ...afterOct,
      outstandingBalance: afterOct.outstandingBalance + 40000, // liquidación 1º nov
    };
    expect(afterNov.outstandingBalance).toBe(80000);

    // Paga el 5/11 (antes del 10 de nov): recargo solo sobre octubre vencido.
    const beforeTen = duesChargeBreakdown(afterNov, { paidOn: '2026-11-05' });
    expect(beforeTen.quota).toBe(80000);
    expect(beforeTen.surcharge).toBe(4000); // 10 % de oct
    expect(beforeTen.total).toBe(84000);

    // Paga el 12/11: oct y nov vencidos → 10 % de cada uno.
    const afterTen = duesChargeBreakdown({
      ...afterNov,
      nextDueDate: '2026-10-10',
    }, { paidOn: '2026-11-12' });
    expect(afterTen.quota).toBe(80000);
    expect(afterTen.surcharge).toBe(8000);
    expect(afterTen.total).toBe(88000);

    // Paga el 10 exacto de octubre con una sola cuota: sin recargo.
    expect(duesChargeBreakdown({
      ...afterOct,
      outstandingBalance: 40000,
      nextDueDate: '2026-10-10',
    }, { paidOn: '2026-10-10' })).toMatchObject({
      quota: 40000,
      surcharge: 0,
      total: 40000,
    });
  });

  it('al cobrar programa el próximo vencimiento', () => {
    const paid = afterCollectDues(members[0], today);
    expect(paid.outstandingBalance).toBe(0);
    expect(paid.nextDueDate).toBe('2026-08-10');
  });

  it('todas las cuotas vencen el día 10', () => {
    expect(nextDuesDueDate('2026-09-12')).toBe('2026-10-10');
    expect(nextDuesDueDate('2026-10-05')).toBe('2026-10-10');
    expect(nextDuesDueDate('2026-10-10')).toBe('2026-10-10');
    expect(pinDuesDueDate('2026-10-25')).toBe('2026-10-10');
  });

  it('AMET vence el 18, sin recargo del 10 %', () => {
    const amet = {
      memberId: 'amet-1',
      name: 'AMET',
      tier: 'socio_familiar_amet',
      cuotaCategories: ['SOCIO FAMILIAR (AMET)'],
      outstandingBalance: 0,
      status: 'active',
      nextDueDate: '2026-10-10',
      adherents: [],
    };
    expect(isAmetDuesMember(amet)).toBe(true);
    expect(duesDueDayForMember(amet)).toBe(18);
    expect(pinDuesDueDate('2026-10-10', amet)).toBe('2026-10-18');
    expect(nextDuesDueDate('2026-10-12', amet)).toBe('2026-10-18');
    expect(nextDuesDueDate('2026-10-18', amet)).toBe('2026-10-18');
    expect(nextDuesDueDate('2026-10-19', amet)).toBe('2026-11-18');
    expect(duesPayableAmount(68250, { paidOn: '2026-10-19', dueOn: '2026-10-18', tier: 'socio_familiar_amet' })).toBe(68250);
    expect(getOverdueMembers([amet], new Date('2026-10-11T12:00:00'))).toHaveLength(0);
    expect(getOverdueMembers([{
      ...amet,
      outstandingBalance: 68250,
      nextDueDate: '2026-10-18',
    }], new Date('2026-10-25T12:00:00'))).toHaveLength(0);
    // AMET no entra en mora; con saldo sí puede figurar como vencido el día 18.
    expect(getDueTodayMembers([{
      ...amet,
      outstandingBalance: 68250,
      unpaidCapital: 68250,
      nextDueDate: '2026-10-18',
    }], new Date('2026-10-18T12:00:00'))).toHaveLength(1);
    const charged = applyAutomaticDues([{ ...amet, nextDueDate: '2026-10-18' }], new Date('2026-10-19T12:00:00'))[0];
    expect(charged.outstandingBalance).toBe(68250);
    expect(afterCollectDues(charged, new Date('2026-10-19T12:00:00')).nextDueDate).toBe('2026-11-18');
  });

  it('normaliza vencimientos guardados al día 10', () => {
    const updated = applyAutomaticDues([
      { memberId: 'n', name: 'N', tier: 'socio_individual', outstandingBalance: 0, status: 'active', nextDueDate: '2026-10-12' },
    ], new Date('2026-09-12T12:00:00'));
    expect(updated[0].nextDueDate).toBe('2026-10-10');
    expect(updated[0].outstandingBalance).toBe(0);
    expect(diffAutomaticDues(
      [{ memberId: 'n', outstandingBalance: 0, nextDueDate: '2026-10-12' }],
      updated,
    ).map((m) => m.memberId)).toEqual(['n']);
  });

  it('al alta el grupo tiene el valor único del titular, no suma cuota social de adherentes', () => {
    const october = new Date('2026-10-20T12:00:00');
    expect(duesAmountForHousehold('socio_individual', [], october)).toBe(40000);
    expect(duesAmountForHousehold('socio_individual', [
      { tier: 'socio_individual' },
      { tier: 'grupo_familiar_familiar' },
    ], october)).toBe(40000);
    expect(duesAmountForHousehold('socio_familiar', [
      { tier: 'grupo_familiar_familiar' },
      { tier: 'abono_tenis' },
    ], october)).toBe(82000);
  });

  it('calcula cuota del socio con adherentes activos', () => {
    const october = new Date('2026-10-20T12:00:00');
    expect(duesAmountForMember({
      tier: 'socio_vitalicio',
      adherents: [
        { tier: 'socio_vitalicio', status: 'active' },
        { tier: 'socio_individual', status: 'inactive' },
      ],
    }, october)).toBe(0);
    expect(duesAmountForMember({
      tier: 'socio_familiar',
      adherents: [
        { tier: 'socio_familiar', status: 'active' },
        { tier: 'grupo_familiar_familiar', status: 'active' },
        { tier: 'abono_tenis', status: 'active', cuotaCategories: ['ABONO TENIS'] },
      ],
    }, october)).toBe(82000);
    expect(duesAmountForMember({
      memberId: '3501',
      familyPrincipalNumber: '10009',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
    }, october)).toBe(0);
    expect(duesChargeBreakdown({
      tier: 'socio_familiar',
      adherents: [],
    }, { paidOn: '2026-10-11', dueOn: '2026-10-10', on: '2026-10-11' })).toEqual({
      quota: 70000,
      surcharge: 7000,
      total: 77000,
      capital: 70000,
      payable: 77000,
      waivedSurcharge: 0,
    });
  });

  it('excluye suspended y pending de mora y cuota automática', () => {
    const extra = [
      { memberId: 's', name: 'S', tier: 'socio_individual', outstandingBalance: 8000, status: 'suspended', nextDueDate: '2026-06-01' },
      { memberId: 'p', name: 'P', tier: 'socio_individual', outstandingBalance: 0, status: 'pending', nextDueDate: '2026-06-01' },
    ];
    const overdue = getOverdueMembers([...members, ...extra], today);
    expect(overdue.map((m) => m.memberId)).not.toContain('s');
    expect(overdue.map((m) => m.memberId)).not.toContain('p');
    const updated = applyAutomaticDues(extra, today);
    expect(updated.find((m) => m.memberId === 'p').outstandingBalance).toBe(0);
  });

  it('detecta diffs de cuotas automáticas para persistir', () => {
    const updated = applyAutomaticDues(members, today);
    const changed = diffAutomaticDues(members, updated);
    expect(changed.map((m) => m.memberId).toSorted()).toEqual(['1', '4']);
  });

  it('normaliza teléfonos AR para WhatsApp', () => {
    expect(toWhatsAppPhone('+54 9 264 555-1234')).toBe('5492645551234');
    expect(toWhatsAppPhone('2645551234')).toBe('5492645551234');
  });

  it('baja del padrón no figura «al día» aunque el saldo sea 0', () => {
    expect(quotaHeadline({ status: 'inactive', outstandingBalance: 0 }).title).toBe('Sin cuota');
    expect(quotaHeadline({ status: 'inactive', outstandingBalance: 0 }).kind).toBe('off');
    expect(quotaHeadline({ status: 'active', outstandingBalance: 0 }).title).toBe('Al día');
    expect(quotaHeadline({ status: 'inactive', outstandingBalance: 500 }).kind).toBe('debt');
  });

  it('detecta comisión en el padrón', () => {
    expect(isCommissionMember({ tier: 'comision', cuotaCategories: ['COMISION'] })).toBe(true);
    expect(isCommissionMember({ tier: 'socio_familiar', cuotaCategories: ['COMISION'] })).toBe(true);
    expect(isCommissionMember({ tier: 'socio_familiar' })).toBe(false);
  });

  it('el grupo de un miembro de comisión se reconoce entero', () => {
    const comision = { memberId: '6529', tier: 'comision', cuotaCategories: ['COMISION'], familyPrincipalNumber: '6529' };
    const familiar = { memberId: '7256', tier: 'grupo_familiar_familiar', familyPrincipalNumber: '6529' };
    const ajeno = { memberId: '10', tier: 'socio_familiar', familyPrincipalNumber: '10' };
    expect(householdHasCommissionMember(familiar, [comision, familiar, ajeno])).toBe(true);
    expect(householdHasCommissionMember(comision, [comision, familiar])).toBe(true);
    expect(householdHasCommissionMember(ajeno, [comision, familiar, ajeno])).toBe(false);
  });

  it('comisión y presidente no figuran en mora de cuota', () => {
    expect(isDuesExemptMember({ tier: 'comision', cuotaCategories: ['COMISION'] })).toBe(true);
    expect(isDuesExemptMember({
      tier: 'pileta_no_socio',
      cuotaCategories: ['PILETA (No socio)'],
    })).toBe(true);
    expect(isDuesExemptMember({
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'PILETA (No socio)'],
    })).toBe(false);
    expect(dbMemberIsDuesExempt('pileta_no_socio', { cuotaCategories: ['PILETA (No socio)'] })).toBe(true);
    expect(dbMemberIsDuesExempt('socio_familiar', { cuotaCategories: ['SOCIO FAMILIAR'] })).toBe(false);
    expect(isDuesExemptMember({
      tier: 'comision',
      cuotaCategories: ['COMISION', 'SOCIO FAMILIAR'],
    })).toBe(false);
    const overdue = getOverdueMembers([
      {
        memberId: '8377',
        name: 'Presidente',
        tier: 'comision',
        cuotaCategories: ['COMISION'],
        outstandingBalance: 1466000,
        status: 'active',
      },
    ], new Date('2026-10-17T12:00:00'));
    expect(overdue).toHaveLength(0);
    expect(quotaHeadline({
      status: 'active',
      outstandingBalance: 1466000,
      tier: 'comision',
      cuotaCategories: ['COMISION'],
    }).title).toBe('Comisión');
  });

  it('vitalicio no factura ni figura al día', () => {
    expect(isVitalicioMember({ tier: 'socio_vitalicio' })).toBe(true);
    expect(isVitalicioMember({ tier: 'grupo_familiar_vitalicio' })).toBe(true);
    expect(isVitalicioMember({ cuotaCategories: ['SOCIO (Vitalicio)'] })).toBe(true);
    expect(isVitalicioMember({ tier: 'socio_individual' })).toBe(false);
    const quota = quotaHeadline({ status: 'active', outstandingBalance: 0, tier: 'socio_vitalicio' });
    expect(quota.title).toBe('Vitalicio');
    expect(quota.billing).toBe(false);
    expect(quota.kind).toBe('off');
    expect(unpaidSocialDuesAmount({
      tier: 'socio_vitalicio',
      lastPaymentDate: '2026-07-13',
      nextDueDate: '2026-08-10',
      outstandingBalance: 32000,
    }, new Date('2026-10-20T12:00:00'))).toBe(0);
    expect(getOverdueMembers([{
      memberId: 'v1',
      name: 'Vitalicia',
      tier: 'socio_vitalicio',
      outstandingBalance: 32000,
      status: 'active',
      nextDueDate: '2026-08-10',
    }], new Date('2026-10-20T12:00:00'))).toHaveLength(0);
    expect(canChargeSocialDues({ status: 'active', tier: 'socio_vitalicio' })).toBe(false);
    expect(canChargeSocialDues({ status: 'active', tier: 'socio_individual' })).toBe(true);
    expect(canChargeSocialDues({
      status: 'active',
      tier: 'socio_familiar',
      memberId: '3501',
      familyPrincipalNumber: '10009',
    })).toBe(false);
    expect(duesAmountForMember({
      tier: 'socio_vitalicio',
      outstandingBalance: 32000,
      adherents: [{ tier: 'socio_familiar', status: 'active' }],
    }, new Date('2026-10-20T12:00:00'))).toBe(0);
    expect(buildWhatsAppDuesUrl({
      tier: 'socio_vitalicio',
      phone: '2645551234',
      amountDue: 32000,
    })).toBeNull();
  });

  it('fundador no abona cuota ni entra en mora', () => {
    expect(isDuesExemptMember({ tier: 'fundador' })).toBe(true);
    expect(isDuesExemptMember({ tier: 'grupo_familiar_fundador' })).toBe(true);
    expect(isDuesExemptMember({ cuotaCategories: ['FUNDADOR'] })).toBe(true);
    expect(isDuesExemptMember({
      tier: 'fundador',
      cuotaCategories: ['FUNDADOR', 'SOCIO FAMILIAR'],
    })).toBe(false);
    expect(dbMemberIsDuesExempt('vitalicio', { cuotaCategories: ['SOCIO FAMILIAR'] })).toBe(true);
    expect(dbMemberIsDuesExempt('socio_familiar', { cuotaCategories: ['SOCIO FAMILIAR'] })).toBe(false);
    expect(dbMemberIsDuesExempt('socio_familiar', { cuotaCategories: ['COMISION'] })).toBe(true);
    expect(dbMemberIsDuesExempt('comision', null)).toBe(true);
    expect(canChargeSocialDues({ status: 'active', tier: 'fundador' })).toBe(false);
    const quota = quotaHeadline({
      status: 'active',
      outstandingBalance: 50000,
      tier: 'fundador',
    });
    expect(quota.title).toBe('Fundador');
    expect(quota.hint).toMatch(/no abona cuota social/i);
    expect(quota.billing).toBe(false);
    expect(unpaidSocialDuesAmount({
      tier: 'fundador',
      outstandingBalance: 50000,
      nextDueDate: '2026-08-10',
    }, new Date('2026-10-20T12:00:00'))).toBe(0);
    expect(getOverdueMembers([{
      memberId: 'f1',
      name: 'Fundador',
      tier: 'fundador',
      outstandingBalance: 50000,
      status: 'active',
      nextDueDate: '2026-08-10',
    }], new Date('2026-10-20T12:00:00'))).toHaveLength(0);
    expect(duesAmountForMember({ tier: 'fundador', adherents: [] }, new Date('2026-10-20T12:00:00'))).toBe(0);
    expect(buildWhatsAppDuesUrl({
      tier: 'fundador',
      phone: '2645551234',
      amountDue: 50000,
    })).toBeNull();
    const before = {
      memberId: 'f2',
      name: 'Fundador',
      tier: 'fundador',
      status: 'active',
      outstandingBalance: 0,
      nextDueDate: '2026-09-10',
    };
    const after = applyAutomaticDues([before], new Date('2026-10-20T12:00:00'));
    expect(after[0].outstandingBalance).toBe(0);
  });

  it('vitalicio y fundador con ABONO TENIS siguen exentos de cuota pero liquidan tenis', () => {
    const october = new Date('2026-10-10T12:00:00');
    const vitalicio = {
      memberId: 'v-tenis',
      status: 'active',
      tier: 'socio_vitalicio',
      cuotaCategories: ['SOCIO (Vitalicio)', 'ABONO TENIS'],
      adherents: [],
      outstandingBalance: 0,
      paymentHistory: [],
    };
    const fundador = {
      memberId: 'f-tenis',
      status: 'active',
      tier: 'fundador',
      cuotaCategories: ['FUNDADOR', 'ABONO TENIS'],
      adherents: [],
      outstandingBalance: 12000,
      nextDueDate: '2026-10-10',
      paymentHistory: [],
      feeLedgerLines: [{ date: '2026-10-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 }],
    };
    expect(isDuesExemptMember(vitalicio)).toBe(true);
    expect(isDuesExemptMember(fundador)).toBe(true);
    expect(canChargeSocialDues(vitalicio)).toBe(false);
    expect(canChargeSocialDues(fundador)).toBe(false);
    expect(duesAmountForMember(vitalicio, october)).toBe(12000);
    expect(duesAmountForMember(fundador, october)).toBe(12000);
    expect(duesPayableForMember(vitalicio, { paidOn: '2026-10-11', dueOn: '2026-10-10', on: october })).toBe(12000);
    expect(duesOnJoin(vitalicio, october).outstandingBalance).toBe(12000);
    expect(quotaHeadline(vitalicio).hint).toMatch(/sí abono tenis/i);
    expect(quotaHeadline(fundador).title).toBe('Abono tenis');
    expect(collectionPeriodChoices(fundador, october)).toEqual([]);
    const tennisChoices = collectionTennisPeriodChoices(fundador, october);
    expect(tennisChoices.some((row) => row.dueOn === '2026-10-10')).toBe(true);
    expect(tennisChoices[0].capital).toBe(12000);
    expect(tennisChoices[0].surcharge).toBe(0);
    expect(getOverdueMembers([fundador], new Date('2026-10-20T12:00:00'))).toHaveLength(0);
  });

  it('un saldo de cuenta no es mora si la cuota todavía no venció', () => {
    const overdue = getOverdueMembers([
      { memberId: 'x', name: 'X', tier: 'socio_individual', outstandingBalance: 1000, status: 'active', nextDueDate: '2026-09-01' },
    ], today);
    expect(overdue).toHaveLength(0);
  });
});

describe('tarifa desde octubre 2026', () => {
  const october = new Date('2026-10-01T12:00:00');
  const afterDue = new Date('2026-10-11T12:00:00');

  it('cobra la liquidación de octubre de Lila, línea por línea', () => {
    expect(duesAmountForMember({ tier: 'socio_individual', adherents: [] }, october)).toBe(40000);
    expect(duesAmountForMember({ tier: 'socio_familiar', adherents: [] }, october)).toBe(70000);
    expect(duesAmountForMember({ tier: 'socio_individual_amet', adherents: [] }, october)).toBe(39000);
    expect(duesAmountForMember({ tier: 'socio_familiar_amet', adherents: [] }, october)).toBe(68250);
    // Con la línea Lila de interés en categorías, se cobra solo base − 2,5 % (no se suma el 2,5 %).
    expect(duesAmetQuotaAmount({
      tier: 'socio_familiar_amet',
      cuotaCategories: ['SOCIO FAMILIAR (AMET)', 'INTERES POR TRANSACCIÓN 2,5% GRUPO FAMILIAR (AMET)'],
      adherents: [],
    }, october)).toBe(68250);
    expect(duesAmountForMember({
      tier: 'socio_familiar_amet',
      cuotaCategories: ['SOCIO FAMILIAR (AMET)', 'INTERES POR TRANSACCIÓN 2,5% GRUPO FAMILIAR (AMET)'],
      adherents: [],
    }, october)).toBe(68250);
    expect(duesAmetInterestAmount({
      tier: 'socio_familiar_amet',
      cuotaCategories: ['SOCIO FAMILIAR (AMET)', 'INTERES POR TRANSACCIÓN 2,5% GRUPO FAMILIAR (AMET)'],
      adherents: [],
    }, october)).toBe(1750);
    expect(duesAmetQuotaAmount({
      tier: 'socio_individual_amet',
      cuotaCategories: ['SOCIO INDIVIDUAL (AMET)', 'INTERES POR TRANSACCIÓN 2,5% SOCIO INDIVIDUAL (AMET)'],
      adherents: [],
    }, october)).toBe(39000);
    expect(duesAmountForMember({
      tier: 'socio_individual_amet',
      cuotaCategories: ['SOCIO INDIVIDUAL (AMET)', 'INTERES POR TRANSACCIÓN 2,5% SOCIO INDIVIDUAL (AMET)'],
      adherents: [],
    }, october)).toBe(39000);
    expect(duesAmetInterestAmount({
      tier: 'socio_individual_amet',
      cuotaCategories: ['SOCIO INDIVIDUAL (AMET)', 'INTERES POR TRANSACCIÓN 2,5% SOCIO INDIVIDUAL (AMET)'],
      adherents: [],
    }, october)).toBe(1000);
    expect(duesAmountForMember({ tier: 'abono_tenis', adherents: [] }, october)).toBe(12000);
    expect(duesAmountForMember({ tier: 'grupo_familiar_familiar', adherents: [] }, october)).toBe(0);
    expect(duesAmountForMember({ tier: 'socio_vitalicio', adherents: [] }, october)).toBe(0);
    expect(duesAmountForMember({
      tier: 'interes_por_transaccion_25_grupo_familiar_amet',
      adherents: [],
    }, october)).toBe(0);
    expect(duesAmountForMember({
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      adherents: [],
    }, october)).toBe(82000);
  });

  it('detecta abono tenis y monto mensual sin mezclar cuota social', () => {
    const october = new Date('2026-10-10T12:00:00');
    const withTennis = {
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      adherents: [],
    };
    const without = { tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], adherents: [] };
    expect(memberHasTennisAbono(withTennis)).toBe(true);
    expect(memberHasTennisAbono(without)).toBe(false);
    expect(duesTennisAbonoAmount(withTennis, october)).toBe(12000);
    expect(duesTennisAbonoAmount(without, october)).toBe(0);
    expect(duesPayableAmount(12000, {
      paidOn: '2026-10-11',
      dueOn: '2026-10-10',
      tier: 'abono_tenis',
    })).toBe(12000);
  });

  it('abono tenis se ofrece y cobra aparte sin marcar la cuota del mes', () => {
    const today = new Date('2026-11-12T15:00:00-03:00');
    const member = {
      memberId: 't1',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      outstandingBalance: 82000,
      nextDueDate: '2026-11-10',
      adherents: [],
      paymentHistory: [],
      feeLedgerLines: [
        { date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 },
        { date: '2026-11-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
      ],
    };
    const tennis = collectionTennisPeriodChoices(member, today);
    expect(tennis.some((row) => row.dueOn === '2026-11-10')).toBe(true);
    expect(tennis[0].capital).toBe(12000);
    expect(tennis[0].surcharge).toBe(0);
    expect(collectionTennisPreview(member, today, {
      periodDueOns: ['2026-11-10'],
    }).cash).toBe(12000);

    const afterTennis = {
      ...member,
      outstandingBalance: 70000,
      feeLedgerLines: [
        { date: '2026-11-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 0, collected: 12000 },
        member.feeLedgerLines[1],
      ],
      paymentHistory: [{
        id: 'pay-tenis-1',
        status: 'paid',
        chargeScope: 'abono_tenis',
        concept: 'Abono tenis · Noviembre de 2026',
        periodDueOns: ['2026-11-10'],
        amount: 12000,
      }],
    };
    expect(paymentIsTennisAbonoOnly(afterTennis.paymentHistory[0])).toBe(true);
    expect(memberCoveredDueOns(afterTennis).has('2026-11-10')).toBe(false);
    const social = collectionPeriodChoices(afterTennis, today);
    const nov = social.find((row) => row.dueOn === '2026-11-10');
    expect(nov?.capital).toBe(70000);
  });

  it('abono tenis en meses previos a octubre también va a $ 12.000', () => {
    const september = new Date('2026-09-10T12:00:00');
    const june = new Date('2026-06-10T12:00:00');
    expect(duesAmountForMember({ tier: 'abono_tenis', adherents: [] }, september)).toBe(12000);
    expect(duesAmountForMember({
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      adherents: [],
    }, june)).toBe(82000);
    expect(duesPayableForMember({
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      adherents: [],
    }, { paidOn: afterDue, dueOn: '2026-09-10', on: '2026-09-10' })).toBe(82000);
  });

  it('familiar + tenis $12.000: 11 meses = $979.000 sin abrir diciembre de más', () => {
    const today = new Date('2026-11-12T15:00:00-03:00');
    const member = {
      memberId: '10896',
      name: 'Dario Sebastian Pereyra',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 902000,
      unpaidCapital: 902000,
      unpaidSurcharges: 77000,
      nextDueDate: '2026-01-10',
      cuotaCategories: ['ABONO TENIS', 'SOCIO FAMILIAR'],
      adherents: [],
    };
    const choices = collectionPeriodChoices(member, today);
    expect(choices).toHaveLength(11);
    expect(choices.every((row) => row.capital === 82000)).toBe(true);
    expect(choices.filter((row) => row.dueOn < '2026-10-01').every((row) => row.surcharge === 0 && row.payable === 82000)).toBe(true);
    expect(choices.filter((row) => row.dueOn >= '2026-10-01').every((row) => row.surcharge === 7000 && row.payable === 89000)).toBe(true);
    expect(choices[0].dueOn).toBe('2026-01-10');
    expect(choices[choices.length - 1].dueOn).toBe('2026-11-10');
    expect(choices.some((row) => String(row.dueOn).startsWith('2025-12'))).toBe(false);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(902000);
    expect(preview.surcharge).toBe(14000);
    expect(preview.cash).toBe(916000);
  });

  it('el individual es 40.000 en septiembre, en noviembre y en cualquier mes', () => {
    const member = { tier: 'socio_individual', adherents: [] };
    expect(duesAmountForMember(member, new Date('2026-09-29T12:00:00'))).toBe(40000);
    expect(duesAmountForMember(member, new Date('2026-11-10T12:00:00'))).toBe(40000);
    expect(duesAmountForMember(member, new Date('2026-06-10T12:00:00'))).toBe(40000);
  });

  it('el renglón del cobro separa cuota, recargo y abono de tenis', () => {
    setRuntimeTierCatalog(null);
    const familiar = {
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      adherents: [
        { tier: 'abono_tenis', status: 'active', cuotaCategories: ['ABONO TENIS'] },
      ],
    };
    const withTennis = duesPeriodChargeLines(familiar, {
      dueOn: '2026-10-10',
      capital: 82000,
      surcharge: 7000,
    });
    expect(withTennis).toEqual([
      { key: 'social', label: 'Cuota social', amount: 70000 },
      { key: 'surcharge', label: 'Recargo', amount: 7000 },
      { key: 'tennis', label: 'Abono tenis', amount: 12000 },
    ]);
    const individual = duesPeriodChargeLines(
      { tier: 'socio_individual', cuotaCategories: ['SOCIO INDIVIDUAL'] },
      { dueOn: '2026-11-10', capital: 40000, surcharge: 0 },
    );
    expect(individual).toEqual([
      { key: 'social', label: 'Cuota social', amount: 40000 },
    ]);
    const debit = duesPeriodChargeLines(familiar, {
      dueOn: '2026-10-10',
      capital: 82000,
      surcharge: 7000,
    }, { skipSurcharge: true });
    expect(debit.map((line) => line.key)).toEqual(['social', 'tennis']);
    const alta = duesPeriodChargeLines(
      { tier: 'socio_individual' },
      { dueOn: '1899-12-10', capital: 40000, surcharge: 4000 },
    );
    expect(alta).toEqual([{ key: 'alta', label: 'Primera cuota social', amount: 40000 }]);
  });

  it('desde octubre la cuota en mora después del 10 lleva 10 %', () => {
    expect(duesPayableAmount(40000, {
      paidOn: '2026-11-10',
      dueOn: '2026-11-10',
      tier: 'socio_individual',
    })).toBe(40000);
    expect(duesPayableAmount(40000, {
      paidOn: '2026-11-11',
      dueOn: '2026-11-10',
      tier: 'socio_individual',
    })).toBe(44000);
    expect(duesPayableAmount(40000, {
      paidOn: '2026-11-10',
      dueOn: '2026-10-10',
      tier: 'socio_individual',
    })).toBe(44000);
    expect(duesPayableAmount(70000, {
      paidOn: '2026-11-10',
      dueOn: '2026-10-10',
      tier: 'socio_familiar',
    })).toBe(77000);
    expect(duesPayableAmount(70000, {
      paidOn: '2026-10-10',
      dueOn: '2026-10-10',
      tier: 'socio_familiar',
    })).toBe(70000);
  });

  it('el recargo es el 10 % de cada mes vencido, por separado', () => {
    setRuntimeTierCatalog(null);
    const member = {
      memberId: '10',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      status: 'active',
      outstandingBalance: 130000,
      lastPaymentDate: '2026-08-13',
      nextDueDate: '2026-09-10',
      adherents: [],
    };
    expect(duesChargeBreakdown({
      ...member,
      outstandingBalance: 140000,
    }, { paidOn: '2026-10-22' })).toMatchObject({
      quota: 140000,
      surcharge: 14000,
      total: 154000,
    });
    expect(duesChargeBreakdown({
      ...member,
      outstandingBalance: 154000,
    }, { paidOn: '2026-10-22' })).toMatchObject({
      quota: 140000,
      surcharge: 14000,
      total: 154000,
    });
    expect(duesChargeBreakdown({
      ...member,
      outstandingBalance: 200000,
    }, { paidOn: '2026-10-22' }).surcharge).toBe(14000);
    expect(duesChargeBreakdown({
      ...member,
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
      outstandingBalance: 164000,
    }, { paidOn: '2026-10-22' })).toMatchObject({
      quota: 164000,
      surcharge: 14000,
      total: 178000,
    });
  });

  it('después del 10 suma el 10 % y el día 10 no', () => {
    const member = {
      memberId: '8',
      name: 'Octubre',
      tier: 'socio_individual',
      outstandingBalance: 0,
      status: 'active',
      nextDueDate: '2026-10-10',
      adherents: [],
    };
    expect(duesPayableAmount(40000, { paidOn: '2026-10-10', dueOn: '2026-10-10' })).toBe(40000);
    expect(duesPayableAmount(70000, { paidOn: '2026-10-11', dueOn: '2026-10-10', tier: 'socio_familiar' })).toBe(77000);
    const nightOfTheTenth = new Date('2026-11-10T23:30:00-03:00');
    expect(duesPayableAmount(70000, { paidOn: nightOfTheTenth, dueOn: '2026-11-10', tier: 'socio_familiar' })).toBe(70000);
    expect(duesPayableAmount(70000, { paidOn: nightOfTheTenth, tier: 'socio_familiar' })).toBe(70000);
    expect(duesPayableAmount(68250, { paidOn: '2026-10-11', dueOn: '2026-10-10', tier: 'socio_familiar_amet' })).toBe(68250);
    expect(duesPayableAmount(10000, { paidOn: '2026-10-11', dueOn: '2026-10-10', tier: 'abono_tenis' })).toBe(10000);
    expect(applyAutomaticDues([member], new Date('2026-10-10T12:00:00'))[0].outstandingBalance).toBe(0);
    // Ficha = capital; el 10 % aparece en duesChargeBreakdown / cobro, no en el saldo.
    expect(applyAutomaticDues([member], afterDue)[0].outstandingBalance).toBe(40000);
    expect(duesChargeBreakdown({
      ...member,
      outstandingBalance: 40000,
    }, { paidOn: afterDue })).toMatchObject({
      quota: 40000,
      surcharge: 4000,
      total: 44000,
    });
  });
});

describe('descuentos extras sobre la cuota viva', () => {
  const october = new Date('2026-10-01T12:00:00');
  const rule = {
    id: 'disc-9216',
    category: 'members',
    memberIds: ['9216'],
    memberNumber: '9216',
    valueType: 'percent',
    value: 100,
    validFrom: '2026-06-12',
    validTo: '2027-04-30',
    isActive: true,
  };

  it('un 100 % vigente deja la cuota y el recargo en cero', () => {
    const member = {
      memberId: '9216',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
      status: 'active',
      adherents: [],
    };
    expect(duesAmountForMember(member, october, { rules: [rule] })).toBe(0);
    expect(duesPayableForMember(member, {
      paidOn: '2026-10-11',
      dueOn: '2026-10-10',
      on: '2026-10-01',
      rules: [rule],
    })).toBe(0);
  });
});

describe('atraso desde último pago (vence el 10)', () => {
  const today = new Date('2026-09-21T12:00:00');

  it('pago del 13/08 cubre agosto: el 21/09 hay 1 mes atrasado', () => {
    expect(firstUnpaidDuesDate({ lastPaymentDate: '2026-08-13', today })).toBe('2026-09-10');
    expect(monthsBehindOnDues({ lastPaymentDate: '2026-08-13', today })).toBe(1);
    expect(formatMonthsBehind(1)).toBe('1 mes atrasado');
  });

  it('sin next_due ni último pago: ancla el mes en curso aunque ya pasó el 10', () => {
    expect(firstUnpaidDuesDate({
      today: new Date('2026-11-16T12:00:00'),
    })).toBe('2026-11-10');
    expect(monthsBehindOnDues({
      today: new Date('2026-11-16T12:00:00'),
    })).toBe(1);
  });

  it('nextDueDate gana: no reabre meses anteriores ya cerrados en ficha', () => {
    // lastPayment viejo no debe inventar jul–sep si el vencimiento abierto es octubre.
    expect(monthsBehindOnDues({
      lastPaymentDate: '2026-06-13',
      nextDueDate: '2026-10-10',
      today: new Date('2026-11-05T12:00:00'),
    })).toBe(1);
    expect(firstUnpaidDuesDate({
      lastPaymentDate: '2026-06-13',
      nextDueDate: '2026-10-10',
      today: new Date('2026-11-05T12:00:00'),
    })).toBe('2026-10-10');
  });

  it('pago de julio deja 2 meses atrasados en septiembre', () => {
    expect(monthsBehindOnDues({ lastPaymentDate: '2026-07-13', today })).toBe(2);
    expect(formatMonthsBehind(2)).toBe('2 meses atrasados');
  });

  it('pago en septiembre deja al día aunque sea antes del 10', () => {
    expect(monthsBehindOnDues({ lastPaymentDate: '2026-09-05', today })).toBe(0);
    expect(monthsBehindOnDues({ lastPaymentDate: '2026-09-13', today })).toBe(0);
  });
});

describe('memberDueFact', () => {
  it('en noviembre un nextDue de octubre con saldo es cuota vencida, no próximo', () => {
    const fact = memberDueFact({
      nextDueDate: '2026-10-10',
      outstandingBalance: 36000,
    }, new Date('2026-11-07T12:00:00'));
    expect(fact.label).toBe('Cuota vencida');
    expect(fact.overdue).toBe(true);
    expect(fact.hint).toBe('Pendiente de cobro');
  });

  it('una fecha futura sigue como próximo vencimiento', () => {
    const fact = memberDueFact({
      nextDueDate: '2026-12-10',
      outstandingBalance: 0,
    }, new Date('2026-11-07T12:00:00'));
    expect(fact.label).toBe('Próximo vencimiento');
    expect(fact.overdue).toBe(false);
  });
});

describe('duesDueMoment', () => {
  it('el 10 es el día de vencimiento', () => {
    const moment = duesDueMoment('2026-09-10');
    expect(moment.phase).toBe('today');
    expect(moment.dueLabel).toBe('10 de septiembre');
    expect(moment.daysUntil).toBe(0);
  });

  it('antes del 10 cuenta los días que faltan', () => {
    const moment = duesDueMoment('2026-09-09');
    expect(moment.phase).toBe('before');
    expect(moment.daysUntil).toBe(1);
  });

  it('después del 10 el vencimiento de ese mes ya pasó', () => {
    const moment = duesDueMoment('2026-09-27');
    expect(moment.phase).toBe('after');
    expect(moment.daysSince).toBe(17);
    expect(moment.dueLabel).toBe('10 de septiembre');
  });
});

describe('duesOnJoin', () => {
  it('la cuota de alta del individual es $ 40.000, sin recargo, y el mes siguiente es cuota social', () => {
    const alta = duesOnJoin({
      memberId: '1',
      status: 'active',
      tier: 'socio_individual',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      joinDate: '2026-10-15',
    }, '2026-10-15');
    expect(alta.outstandingBalance).toBe(40000);
    expect(alta.nextDueDate).toBe('2026-11-10');
    expect(alta.duesOpenPeriods).toEqual([
      {
        dueOn: '2026-10-10',
        capital: 40000,
        lateBase: 0,
        kind: 'alta',
        chargeScope: 'cuota_social',
        label: 'Primera cuota social — Octubre de 2026',
      },
    ]);
    const choices = collectionPeriodChoices({
      ...alta,
      memberId: '1',
      status: 'active',
      tier: 'socio_individual',
      joinDate: '2026-10-15',
    }, new Date('2026-11-19T12:00:00'));
    expect(choices).toHaveLength(1);
    expect(choices[0].label).toBe('Primera cuota social — Octubre de 2026');
    expect(choices[0].dueOn).toBe('2026-10-10');
    expect(choices[0].capital).toBe(40000);
    expect(choices[0].surcharge).toBe(0);
    expect(choices[0].payable).toBe(40000);
  });

  it('la cuota de alta del grupo familiar es $ 70.000', () => {
    const alta = duesOnJoin({
      memberId: '2',
      status: 'active',
      tier: 'socio_familiar',
    }, '2026-10-15');
    expect(alta.outstandingBalance).toBe(70000);
    expect(alta.duesOpenPeriods[0].capital).toBe(70000);
  });

  it('alta antes del 10 es la cuota de ese mes y vence ese día 10', () => {
    const alta = duesOnJoin({
      memberId: '1',
      status: 'active',
      tier: 'socio_individual',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
    }, '2026-10-05');
    expect(alta.outstandingBalance).toBe(40000);
    expect(alta.firstSocial.dueOn).toBe('2026-10-10');
    expect(alta.firstSocial.lateBase).toBe(40000);
    expect(alta.firstSocial.joinedAfterDue).toBe(false);
    expect(alta.nextDueDate).toBe('2026-11-10');
  });

  it('deja de facturar el día de la baja programada', () => {
    const member = {
      memberId: '1',
      status: 'active',
      bajaFecha: '2026-11-01',
      tier: 'socio_individual',
    };
    expect(isMemberBillingActive(member, new Date('2026-10-20T12:00:00'))).toBe(true);
    expect(isMemberBillingActive(member, new Date('2026-11-01T12:00:00'))).toBe(false);
  });
});

describe('buildWhatsAppDuesUrl', () => {
  it('arma wa.me si hay teléfono y omite si no', () => {
    const formatCurrency = (n) => `$${n}`;
    const url = buildWhatsAppDuesUrl({
      name: 'Ana',
      phone: '2644123456',
      amountDue: 12000,
      nextDueDate: '2026-08-01',
    }, formatCurrency);
    expect(url).toMatch(/^https:\/\/wa\.me\/5492644123456\?text=/);
    expect(buildWhatsAppDuesUrl({ name: 'Ana', phone: '' }, formatCurrency)).toBeNull();
  });
});

describe('collectionPeriodChoices vs saldo de ficha', () => {
  it('tras anular un cobro vuelve a ofrecer esos meses', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-15T12:00:00-03:00');
    const member = {
      memberId: '10950',
      name: 'Anulado',
      tier: 'socio_individual',
      status: 'active',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
      outstandingBalance: 40000,
      nextDueDate: '2026-11-10',
      paymentHistory: [{
        id: 'pay-void-1',
        status: 'void',
        voidedAt: '2026-11-15T15:00:00.000Z',
        amount: 40000,
        periodDueOns: ['2026-11-10'],
        imputations: [{ dueOn: '2026-11-10', capital: 40000 }],
      }],
    };
    try {
      expect([...memberCoveredDueOns(member)]).toEqual([]);
      const choices = collectionPeriodChoices(member, today);
      expect(choices.map((row) => row.dueOn)).toEqual(['2026-11-10']);
      const preview = collectionPreview(member, today);
      expect(preview.quota).toBe(40000);
      expect(preview.cash).toBeGreaterThan(0);
    } finally {
      setRuntimeTierCatalog(null);
    }
  });

  it('completa meses hacia atrás si el saldo supera el nextDueDate', () => {
    const member = {
      memberId: '111591',
      name: 'Manuel',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 152000,
      nextDueDate: '2026-10-10',
      overdueSince: '2026-10-10',
    };
    const today = new Date('2026-11-05T15:00:00-03:00');
    const choices = collectionPeriodChoices(member, today);
    // Solo cuotas enteras de $ 40.000: no inventa un resto de $ 32.000.
    const capital = choices.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
    expect(capital).toBe(120000);
    expect(choices.every((row) => row.capital === 40000)).toBe(true);
    expect(choices.length).toBe(3);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(120000);
    expect(preview.cash).toBeGreaterThan(120000);
  });

  it('no re-cobra jul–sep si el saldo y nextDue dicen solo octubre', () => {
    const member = {
      memberId: '111591',
      name: 'Manuel',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 36000,
      nextDueDate: '2026-10-10',
      lastPaymentDate: '2026-06-13',
    };
    const today = new Date('2026-11-07T15:00:00-03:00');
    const choices = collectionPeriodChoices(member, today);
    // Individual a $ 40.000: no inventa cobrar $ 36.000 de saldo viejo.
    expect(choices.map((row) => row.dueOn)).toEqual(['2026-10-10']);
    expect(choices[0].capital).toBe(40000);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(40000);
  });

  it('Alameda en noviembre: sep y oct a $70.000; noviembre ya pago no se ofrece', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '9624',
      name: 'Gustavo Ariel Alameda',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 130000,
      nextDueDate: '2026-09-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
      paymentHistory: [
        { date: '2026-11-05', amount: 70000, periodDueOns: ['2026-11-10'], concept: 'Cuota noviembre' },
      ],
    };
    const today = new Date(2026, 10, 9, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => ({ dueOn: row.dueOn, capital: row.capital, surcharge: row.surcharge }))).toEqual([
      { dueOn: '2026-09-10', capital: 70000, surcharge: 0 },
      { dueOn: '2026-10-10', capital: 70000, surcharge: 7000 },
    ]);
    expect(choices.some((row) => row.dueOn === '2026-11-10')).toBe(false);
    expect(choices.some((row) => row.dueOn === '2026-12-10')).toBe(false);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(140000);
    expect(preview.surcharge).toBe(7000);
    expect(preview.cash).toBe(147000);
  });

  it('en noviembre, con noviembre pago, no se cobra diciembre: sale en la liquidación', () => {
    const member = {
      memberId: '6136',
      name: 'Emilio Isern',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 0,
      unpaidCapital: 0,
      nextDueDate: '2026-12-10',
      lastPaymentDate: '2026-11-11',
      cuotaCategories: ['ABONO TENIS', 'SOCIO INDIVIDUAL'],
      paymentHistory: [{
        date: '2026-11-11',
        amount: 57200,
        status: 'paid',
        periodDueOns: ['2026-11-10'],
        concept: 'Cuota noviembre',
      }],
    };
    const preview = collectionPreview(member, new Date('2026-11-11T15:00:00-03:00'));
    expect(preview.periods).toEqual([]);
    expect(preview.cash).toBe(0);
    expect(preview.clear).toBe(true);
  });

  it('en noviembre un familiar con saldo de $70.000 cobra noviembre con el 10 %, no diciembre', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '1',
      name: 'Familiar',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 70000,
      nextDueDate: '2026-12-10',
    };
    const today = new Date('2026-11-11T12:00:00-03:00');
    const preview = collectionPreview(member, today);
    expect(preview.periods.map((row) => row.dueOn)).toEqual(['2026-11-10']);
    expect(preview.quota).toBe(70000);
    expect(preview.surcharge).toBe(7000);
    expect(preview.cash).toBe(77000);
    expect(preview.quota + preview.surcharge).toBe(preview.cash);
  });

  it('en diciembre sí ofrece la cuota de diciembre', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '9624',
      name: 'Gustavo Ariel Alameda',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 270000,
      nextDueDate: '2026-09-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const today = new Date(2026, 11, 5, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => row.dueOn)).toEqual([
      '2026-09-10',
      '2026-10-10',
      '2026-11-10',
      '2026-12-10',
    ]);
  });

  it('completa hacia atrás si el saldo pide meses atrasados', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '9624',
      name: 'Gustavo Ariel Alameda',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 260000,
      nextDueDate: '2026-10-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const today = new Date(2026, 10, 9, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => row.dueOn)).toContain('2026-08-10');
    expect(choices.map((row) => row.dueOn)).toContain('2026-09-10');
    expect(choices.map((row) => row.dueOn)).toContain('2026-10-10');
    expect(choices.map((row) => row.dueOn)).toContain('2026-11-10');
    expect(choices.some((row) => row.dueOn === '2026-12-10')).toBe(false);
    const capital = choices.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
    expect(capital).toBe(280000);
    const august = choices.find((row) => row.dueOn === '2026-08-10');
    const september = choices.find((row) => row.dueOn === '2026-09-10');
    expect(august).toMatchObject({ capital: 70000, surcharge: 0, payable: 70000 });
    expect(september).toMatchObject({ capital: 70000, surcharge: 0, payable: 70000 });
  });

  it('sin nextDue y con una cuota de saldo, el 10 de noviembre ofrece noviembre sin recargo', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '1205',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 70000,
      nextDueDate: null,
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const today = new Date(2026, 10, 10, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => ({ dueOn: row.dueOn, capital: row.capital, surcharge: row.surcharge, kind: row.kind }))).toEqual([
      { dueOn: '2026-11-10', capital: 70000, surcharge: 0, kind: 'upcoming' },
    ]);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(70000);
    expect(preview.surcharge).toBe(0);
    expect(preview.cash).toBe(70000);
  });

  it('un individual con apertura vieja cobra 40.000, no el saldo más bajo', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '8063',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 28000,
      unpaidCapital: 40000,
      nextDueDate: null,
      cuotaCategories: ['SOCIO INDIVIDUAL'],
    };
    const today = new Date(2026, 10, 10, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices).toHaveLength(1);
    expect(choices[0].dueOn).toBe('2026-11-10');
    expect(choices[0].capital).toBe(40000);
    expect(choices[0].surcharge).toBe(0);
  });

  it('un saldo sin vencimiento de tres cuotas de $40.000 no inventa septiembre a $36.000', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '101202',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 128000,
      unpaidCapital: 120400,
      unpaidSurcharges: 7600,
      nextDueDate: null,
      cuotaCategories: ['SOCIO INDIVIDUAL'],
    };
    const today = new Date(2026, 10, 10, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => ({
      dueOn: row.dueOn,
      capital: row.capital,
      surcharge: row.surcharge,
      kind: row.kind,
    }))).toEqual([
      { dueOn: '2026-09-10', capital: 40000, surcharge: 0, kind: 'overdue' },
      { dueOn: '2026-10-10', capital: 40000, surcharge: 4000, kind: 'overdue' },
      { dueOn: '2026-11-10', capital: 40000, surcharge: 0, kind: 'upcoming' },
    ]);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(120000);
    expect(preview.surcharge).toBe(4000);
    expect(preview.cash).toBe(124000);
  });

  it('capital con un mes a tarifa vieja no inventa agosto ni baja septiembre', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '7037',
      name: 'Ivana Campos',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 123600,
      unpaidCapital: 116000,
      unpaidSurcharges: 7600,
      nextDueDate: null,
      cuotaCategories: ['SOCIO INDIVIDUAL'],
    };
    const today = new Date(2026, 10, 10, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => ({
      dueOn: row.dueOn,
      capital: row.capital,
      surcharge: row.surcharge,
      kind: row.kind,
    }))).toEqual([
      { dueOn: '2026-09-10', capital: 40000, surcharge: 0, kind: 'overdue' },
      { dueOn: '2026-10-10', capital: 40000, surcharge: 4000, kind: 'overdue' },
      { dueOn: '2026-11-10', capital: 40000, surcharge: 0, kind: 'upcoming' },
    ]);
    expect(choices.map((row) => row.lateBase)).toEqual([40000, 40000, 40000]);
    expect(choices.some((row) => row.dueOn === '2026-08-10')).toBe(false);
  });

  it('un último pago viejo no reabre agosto cuando el saldo no tiene vencimiento', () => {
    setRuntimeTierCatalog([
      { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
    ]);
    const member = {
      memberId: '7037',
      name: 'Ivana Campos',
      tier: 'socio_individual',
      status: 'active',
      outstandingBalance: 123600,
      unpaidCapital: 116000,
      unpaidSurcharges: 7600,
      nextDueDate: null,
      lastPaymentDate: '2026-06-13',
      cuotaCategories: ['SOCIO INDIVIDUAL'],
    };
    const today = new Date(2026, 10, 10, 12, 0, 0);
    const choices = collectionPeriodChoices(member, today);
    const withoutTier = collectionPeriodChoices({ ...member, tier: '' }, today);
    expect(withoutTier.map((row) => row.lateBase)).toEqual([40000, 40000, 40000]);
    expect(choices.map((row) => row.dueOn)).toEqual(['2026-09-10', '2026-10-10', '2026-11-10']);
    expect(choices.some((row) => row.dueOn.startsWith('2026-08'))).toBe(false);
  });

  it('un capital de mes en la ficha no cambia la tarifa del resto del padrón', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-11T12:00:00-03:00');
    const member = {
      memberId: '11345',
      name: 'Maria Belen Gonzalez',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 420000,
      unpaidCapital: 420000,
      nextDueDate: '2026-06-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
      duesMonthCapital: { '2026-06': 70000, '2026-07': 70000 },
    };
    const choices = collectionPeriodChoices(member, today);
    expect(choices.map((row) => row.dueOn)).toEqual([
      '2026-06-10',
      '2026-07-10',
      '2026-08-10',
      '2026-09-10',
      '2026-10-10',
      '2026-11-10',
    ]);
    expect(choices.every((row) => row.capital === 70000)).toBe(true);
    expect(choices.filter((row) => row.dueOn < '2026-10-01').every((row) => row.surcharge === 0 && row.payable === 70000)).toBe(true);
    expect(choices.filter((row) => row.dueOn >= '2026-10-01').every((row) => row.surcharge === 7000 && row.payable === 77000)).toBe(true);
    expect(choices.some((row) => row.dueOn.startsWith('2026-05'))).toBe(false);
    const preview = collectionPreview(member, today);
    expect(preview.quota).toBe(420000);
    expect(preview.surcharge).toBe(14000);
    expect(preview.cash).toBe(434000);

    const other = collectionPeriodChoices({
      ...member,
      memberId: '1',
      name: 'Otra socia',
      duesMonthCapital: undefined,
      outstandingBalance: 60000,
      unpaidCapital: 60000,
      nextDueDate: '2026-07-10',
    }, today);
    const july = other.find((row) => row.dueOn === '2026-07-10');
    expect(july).toMatchObject({ capital: 70000, surcharge: 0, payable: 70000 });
  });

  it('junio, julio y deudas anteriores del familiar salen a $ 70.000 aunque estén vencidas', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-12T12:00:00-03:00');
    const member = {
      memberId: '2200',
      name: 'Familiar atrasado',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 180000,
      unpaidCapital: 180000,
      nextDueDate: '2026-06-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const choices = collectionPeriodChoices(member, today);
    const june = choices.find((row) => row.dueOn === '2026-06-10');
    const july = choices.find((row) => row.dueOn === '2026-07-10');
    expect(june).toMatchObject({ capital: 70000, surcharge: 0, payable: 70000 });
    expect(july).toMatchObject({ capital: 70000, surcharge: 0, payable: 70000 });
    expect(duesAmountForMember(member, new Date('2026-06-10T12:00:00'))).toBe(70000);
    expect(duesAmountForMember(member, new Date('2026-07-10T12:00:00'))).toBe(70000);
    expect(duesAmountForMember(member, new Date('2026-05-10T12:00:00'))).toBe(70000);
  });

  it('no inventa un noviembre a medio ($ 26.000) cuando el saldo no cierra en cuotas enteras', () => {
    setRuntimeTierCatalog([
      { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    ]);
    const today = new Date('2026-11-12T12:00:00-03:00');
    const member = {
      memberId: '10989',
      name: 'Carlos Abel Marinero Lampasona',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 376000,
      nextDueDate: null,
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const choices = collectionPeriodChoices(member, today);
    expect(choices.every((row) => row.capital === 70000)).toBe(true);
    expect(choices.filter((row) => row.dueOn < '2026-10-01').every((row) => row.surcharge === 0 && row.payable === 70000)).toBe(true);
    expect(choices.filter((row) => row.dueOn >= '2026-10-01').every((row) => row.surcharge === 7000 && row.payable === 77000)).toBe(true);
    expect(choices.some((row) => row.capital === 26000)).toBe(false);
    const november = choices.find((row) => row.dueOn === '2026-11-10');
    if (november) {
      expect(november).toMatchObject({ capital: 70000, surcharge: 7000, payable: 77000 });
    }
    const capital = choices.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
    expect(capital).toBeLessThanOrEqual(376000 + 40000 + 0.01);
  });

  it('un pago a cuenta descuenta la cuota más vieja y no recorta la más nueva', () => {
    const today = new Date('2026-11-11T12:00:00-03:00');
    const member = {
      memberId: '200',
      name: 'Pago a cuenta',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 210000,
      unpaidCapital: 210000,
      nextDueDate: '2026-09-10',
      cuotaCategories: ['SOCIO FAMILIAR'],
    };
    const plan = accountPaymentPlan(member, 10000, today);
    expect(plan.partial).toBe(true);
    expect(plan.touched).toHaveLength(1);
    expect(plan.touched[0]).toMatchObject({
      dueOn: '2026-09-10',
      capital: 10000,
      surcharge: 0,
      capitalOpen: 60000,
    });
    expect(plan.schedule.map((row) => row.dueOn)).toEqual(['2026-09-10', '2026-10-10', '2026-11-10']);

    const paid = payMemberDues(member, { amount: 10000, method: 'transferencia', today });
    expect(paid.payment.concept).toBe('Cuota social · Septiembre de 2026');
    expect(paid.member.duesOpenPeriods.map((row) => [row.dueOn, row.capital])).toEqual([
      ['2026-09-10', 60000],
      ['2026-10-10', 70000],
      ['2026-11-10', 70000],
    ]);
    expect(paid.member.unpaidCapital).toBe(200000);

    const nextChoices = collectionPeriodChoices({
      ...member,
      outstandingBalance: 200000,
      unpaidCapital: 200000,
      duesOpenPeriods: paid.member.duesOpenPeriods,
    }, today);
    expect(nextChoices.map((row) => [row.dueOn, row.capital])).toEqual([
      ['2026-09-10', 60000],
      ['2026-10-10', 70000],
      ['2026-11-10', 70000],
    ]);
    expect(nextChoices.some((row) => row.capital === 20000)).toBe(false);
  });

  it('un caso con la cuenta en capital no suma el 10 %', () => {
    const today = new Date('2026-11-16T12:00:00-03:00');
    const member = {
      memberId: '111638',
      tier: 'socio_familiar',
      status: 'active',
      outstandingBalance: 70000,
      unpaidCapital: 70000,
      duesCapitalOnly: true,
    };
    const choices = collectionPeriodChoices(member, today);
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({
      dueOn: '2026-11-10',
      capital: 70000,
      surcharge: 0,
      payable: 70000,
    });
    const other = collectionPeriodChoices({ ...member, duesCapitalOnly: false }, today);
    expect(other[0]).toMatchObject({ capital: 70000, surcharge: 7000, payable: 77000 });
  });

  it('si Connect está en cero, la deuda cobrable es la del corte', () => {
    const choices = collectionPeriodChoices({
      memberId: '10595',
      tier: 'socio_familiar',
      status: 'inactive',
      outstandingBalance: 0,
      lilaDeudaCorte: { total: 500000, capital: 480000, recargos: 20000, intereses: 0 },
    }, new Date('2026-12-04T12:00:00'));
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({
      dueOn: '2026-11-10',
      capital: 480000,
      payable: 500000,
      source: 'lila-corte',
    });
    const already = collectionPeriodChoices({
      memberId: '10595',
      tier: 'socio_familiar',
      status: 'inactive',
      outstandingBalance: 70000,
      lilaDeudaCorte: { total: 500000, capital: 480000, recargos: 20000 },
    }, new Date('2026-12-04T12:00:00'));
    expect(already.every((row) => row.source !== 'lila-corte')).toBe(true);
  });

  it('reactivar cobra el saldo de Connect y no reabre líneas viejas si está en cero', () => {
    const member = {
      memberId: '10418',
      tier: 'socio_familiar',
      status: 'inactive',
      outstandingBalance: 0,
      familyPrincipalNumber: '10418',
    };
    const viejas = [{ date: '2026-06-10', pending: 800100.78, type: 'Cuota', dateLabel: '10/06/2026' }];
    const corte = { total: 800100.78, capital: 800100.78, recargos: 0, intereses: 0 };
    const quote = reactivateChargeQuote(member, { ledgerLines: viejas, corte });
    expect(quote.source).toBe('corte');
    expect(quote.amount).toBe(800100.78);
    expect(quote.choices).toHaveLength(1);
    expect(quote.choices[0].label).toBe('Deuda al corte 3 de noviembre de 2026');

    const conSaldo = reactivateChargeQuote({
      ...member,
      outstandingBalance: 257000,
    }, {
      ledgerLines: [
        { date: '2026-08-10', pending: 70000, type: 'Cuota', dateLabel: '10/08/2026' },
        { date: '2026-09-10', pending: 70000, type: 'Cuota', dateLabel: '10/09/2026' },
        { date: '2026-10-10', pending: 70000, type: 'Cuota', dateLabel: '10/10/2026' },
        { date: '2026-11-10', pending: 47000, type: 'Cuota', dateLabel: '10/11/2026' },
      ],
      corte: { total: 800000, capital: 800000 },
    });
    expect(conSaldo.source).toBe('connect');
    expect(conSaldo.amount).toBe(257000);
    expect(conSaldo.choices.map((row) => row.payable)).toEqual([70000, 70000, 70000, 47000]);

    const desparejo = reactivateChargeQuote({
      ...member,
      outstandingBalance: 257000,
    }, {
      ledgerLines: viejas,
      corte,
    });
    expect(desparejo).toEqual({ amount: 257000, choices: [], source: 'connect' });

    const integrante = reactivateChargeQuote({
      memberId: '2232',
      tier: 'grupo_familiar_familiar',
      status: 'inactive',
      outstandingBalance: 0,
      familyPrincipalNumber: '8611',
    }, {
      ledgerLines: viejas,
      corte: null,
    });
    expect(integrante).toEqual({ amount: 0, choices: [], source: 'connect' });
  });
});
