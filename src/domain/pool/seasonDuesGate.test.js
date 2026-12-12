import { describe, expect, it } from 'vitest';
import {
  accessDuesDebt,
  accountHolderOf,
  clubEntryGate,
  hasPriorMonthDuesDebt,
  isCurrentMonthDuesUnpaid,
  piletaPayAccess,
  seasonDuesGate,
} from './seasonDuesGate';

const socialPeriod = (dueOn, capital = 70000) => ({ dueOn, capital, chargeScope: 'cuota_social' });

const familiar = {
  memberId: '1',
  name: 'Ana Pérez',
  duesOpenPeriods: [socialPeriod('2026-12-10')],
  status: 'active',
  tier: 'socio_familiar',
  outstandingBalance: 70000,
  nextDueDate: '2026-12-10',
};

describe('seasonDuesGate', () => {
  it('el día 10 todavía no corta, aunque deba', () => {
    expect(isCurrentMonthDuesUnpaid(familiar, '2026-12-09')).toBe(false);
    expect(isCurrentMonthDuesUnpaid(familiar, '2026-12-10')).toBe(false);
    expect(seasonDuesGate(familiar, { today: '2026-12-10' }).blocked).toBe(false);
  });

  it('en temporada, desde el 11, mora bloquea sede y pileta', () => {
    const gate = seasonDuesGate(familiar, { today: '2026-12-11' });
    expect(gate.blocked).toBe(true);
    expect(gate.inSeason).toBe(true);
    expect(gate.reason).toMatch(/mora/i);
  });

  it('fuera de temporada no bloquea', () => {
    expect(seasonDuesGate(familiar, { today: '2026-10-10' }).blocked).toBe(false);
    expect(seasonDuesGate(familiar, { today: '2026-10-10' }).inSeason).toBe(false);
  });

  it('al día entra, vitalicio no paga cuota', () => {
    expect(seasonDuesGate({
      ...familiar,
      outstandingBalance: 0,
      duesOpenPeriods: [],
      lastPaymentDate: '2026-12-10',
      nextDueDate: '2027-01-10',
    }, { today: '2026-12-15' }).blocked).toBe(false);
    expect(seasonDuesGate({
      memberId: '2',
      tier: 'socio_vitalicio',
      outstandingBalance: 0,
      status: 'active',
    }, { today: '2026-12-15' }).blocked).toBe(false);
    expect(seasonDuesGate({
      memberId: '8377',
      tier: 'comision',
      cuotaCategories: ['COMISION'],
      outstandingBalance: 1466000,
      status: 'active',
    }, { today: '2026-12-15' }).blocked).toBe(false);
  });

  it('se puede apagar la regla', () => {
    expect(seasonDuesGate(familiar, {
      today: '2026-12-15',
      settings: { seasonBlocksUnpaidDues: false },
    }).blocked).toBe(false);
  });
});

describe('piletaPayAccess', () => {
  it('en temporada, mora no puede pagar pileta', () => {
    const access = piletaPayAccess(familiar, { today: '2026-12-15' });
    expect(access.canPay).toBe(false);
    expect(access.label).toMatch(/no puede pagar pileta/i);
  });

  it('después del 10, con saldo, no paga pileta hasta regularizar', () => {
    const access = piletaPayAccess({ ...familiar, duesOpenPeriods: [socialPeriod('2026-10-10')] }, { today: '2026-10-14' });
    expect(access.canPay).toBe(false);
    expect(access.detail).toMatch(/mora/i);
  });

  it('el 1, con solo diciembre abierto, puede pagar pileta aunque nextDue haya quedado viejo', () => {
    const access = piletaPayAccess({
      memberId: '1004',
      name: 'Socio individual',
      status: 'active',
      tier: 'socio_individual',
      outstandingBalance: 40000,
      nextDueDate: '2026-11-10',
      duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 40000, capitalOpen: 40000, lateBase: 40000 }],
    }, { today: '2026-12-01' });
    expect(access.canPay).toBe(true);
    expect(access.mora).toBe(false);
    expect(access.detail).not.toMatch(/mora/i);
  });

  it('un mes anterior todavía abierto sigue en mora antes del 10', () => {
    const access = piletaPayAccess({
      ...familiar,
      outstandingBalance: 140000,
      nextDueDate: '2026-12-10',
      duesOpenPeriods: [
        socialPeriod('2026-11-10'),
        socialPeriod('2026-12-10'),
      ],
    }, { today: '2026-12-01' });
    expect(access.canPay).toBe(false);
    expect(access.detail).toMatch(/mora/i);
  });

  it('antes del 10, con solo la cuota del mes en curso, no está en mora de pileta', () => {
    const access = piletaPayAccess({
      ...familiar,
      outstandingBalance: 70000,
      nextDueDate: '2026-11-10',
      lastPaymentDate: '2026-10-10',
    }, { today: '2026-11-09' });
    expect(access.canPay).toBe(true);
    expect(access.mora).toBe(false);
    expect(access.detail).not.toMatch(/mora/i);
  });

  it('con deuda de un mes anterior no paga pileta aunque aún no sea el 10', () => {
    const access = piletaPayAccess({
      ...familiar,
      nextDueDate: '2026-09-10',
      duesOpenPeriods: [socialPeriod('2026-09-10')],
    }, { today: '2026-10-05' });
    expect(access.canPay).toBe(false);
  });

  it('al día puede pagar pileta', () => {
    const access = piletaPayAccess({
      ...familiar,
      outstandingBalance: 0,
      duesOpenPeriods: [],
      lastPaymentDate: '2026-10-01',
      nextDueDate: '2026-11-10',
      status: 'active',
    }, { today: '2026-10-14' });
    expect(access.canPay).toBe(true);
    expect(access.label).toMatch(/puede pagar pileta/i);
  });

  it('suspendido no puede pagar pileta', () => {
    const access = piletaPayAccess({ ...familiar, status: 'suspended' }, { today: '2026-10-14' });
    expect(access.canPay).toBe(false);
  });
});

describe('adherente: la mora es la del titular', () => {
  const titular = { ...familiar, memberId: '1001' };
  const adherente = {
    memberId: '1002',
    name: 'Luis Pérez',
    status: 'active',
    tier: 'socio_familiar',
    familyPrincipalNumber: '1001',
    outstandingBalance: 0,
  };
  const members = [titular, adherente];

  it('el titular en mora bloquea la sede a todo el grupo, en temporada', () => {
    const gate = seasonDuesGate(adherente, { today: '2026-12-15', members });
    expect(gate.blocked).toBe(true);
    expect(gate.reason).toMatch(/titular/i);
  });

  it('el adherente no puede pagar pileta si el titular está en mora', () => {
    const access = piletaPayAccess(adherente, { today: '2026-12-14', members });
    expect(access.canPay).toBe(false);
    expect(access.detail).toMatch(/titular/i);
  });

  it('con el titular al día, el adherente entra y paga', () => {
    const alDia = {
      ...titular,
      outstandingBalance: 0,
      duesOpenPeriods: [],
      lastPaymentDate: '2026-12-10',
      nextDueDate: '2027-01-10',
    };
    expect(seasonDuesGate(adherente, { today: '2026-12-15', members: [alDia, adherente] }).blocked).toBe(false);
    expect(piletaPayAccess(adherente, { today: '2026-12-15', members: [alDia, adherente] }).canPay).toBe(true);
  });

  it('si el titular no está en la lista, no se inventa una mora', () => {
    expect(accountHolderOf(adherente, [adherente])).toBe(adherente);
    expect(seasonDuesGate(adherente, { today: '2026-12-15', members: [adherente] }).blocked).toBe(false);
  });

  it('un titular se evalúa a sí mismo', () => {
    expect(accountHolderOf(titular, members)).toBe(titular);
  });
});

describe('clubEntryGate', () => {
  it('con deuda de meses anteriores no ingresa', () => {
    const gate = clubEntryGate({
      ...familiar,
      nextDueDate: '2026-09-10',
      duesOpenPeriods: [socialPeriod('2026-09-10', 140000)],
      outstandingBalance: 140000,
    }, { today: '2026-10-15' });
    expect(gate.blocked).toBe(true);
    expect(gate.hasDebt).toBe(true);
    expect(gate.title).toMatch(/DEUDA/i);
  });

  it('bloquea todo el año aunque esté desactivado el control de pileta', () => {
    const opts = { settings: { seasonBlocksUnpaidDues: false } };
    const pending = { ...familiar, nextDueDate: '2026-10-10', duesOpenPeriods: [socialPeriod('2026-10-10')] };
    expect(clubEntryGate(pending, { ...opts, today: new Date('2026-10-11T02:59:59Z') }).blocked).toBe(false);
    expect(clubEntryGate(pending, { ...opts, today: new Date('2026-10-11T03:00:00Z') }).blocked).toBe(true);
  });

  it('no bloquea por fecha vieja con saldo cero ni por un período futuro', () => {
    const opts = { today: '2026-12-11' };
    expect(clubEntryGate({ ...familiar, outstandingBalance: 0, duesOpenPeriods: [], nextDueDate: '2026-10-10' }, opts).blocked).toBe(false);
    expect(clubEntryGate({ ...familiar, duesOpenPeriods: [socialPeriod('2027-01-10')] }, opts).blocked).toBe(false);
  });

  it('un mes anterior regularizado no adelanta el corte del mes corriente', () => {
    const member = { ...familiar, nextDueDate: '2026-11-10',
      duesOpenPeriods: [socialPeriod('2026-11-10'), socialPeriod('2026-12-10')],
      duesEntries: [{ adminRegularization: true, periodDueOns: ['2026-11-10'], amount: -70000 }],
    };
    expect(clubEntryGate(member, { today: '2026-12-10' }).blocked).toBe(false);
    expect(clubEntryGate(member, { today: '2026-12-11' }).blocked).toBe(true);
  });

  it('en temporada, desde el 11 la mora del mes corriente cierra la sede', () => {
    const gate = clubEntryGate({
      ...familiar,
      outstandingBalance: 70000,
      nextDueDate: '2026-12-10',
    }, { today: '2026-12-15' });
    expect(gate.blocked).toBe(true);
    expect(gate.title).toMatch(/MORA/i);
    expect(gate.season.blocked).toBe(true);
    expect(gate.currentMonthOnly).toBe(true);
  });

  it('en temporada, el día 10 con cuota del mes aún puede ingresar a la sede', () => {
    const gate = clubEntryGate({
      ...familiar,
      outstandingBalance: 70000,
      nextDueDate: '2026-12-10',
    }, { today: '2026-12-10' });
    expect(gate.blocked).toBe(false);
    expect(gate.season.blocked).toBe(false);
  });

  it('al día ingresa', () => {
    const gate = clubEntryGate({
      ...familiar,
      outstandingBalance: 0,
      duesOpenPeriods: [],
      lastPaymentDate: '2026-10-10',
      nextDueDate: '2026-11-10',
    }, { today: '2026-10-15' });
    expect(gate.blocked).toBe(false);
    expect(gate.hasDebt).toBe(false);
  });

  it('exento ingresa aunque el saldo esté sucio', () => {
    expect(clubEntryGate({
      memberId: '8377',
      tier: 'comision',
      cuotaCategories: ['COMISION'],
      outstandingBalance: 1466000,
      status: 'active',
    }, { today: '2026-10-15' }).blocked).toBe(false);
  });

  it('el familiar de comisión no sale con deuda en el QR aunque falte el titular', () => {
    const familiar = {
      memberId: '3616',
      name: 'Martina Quiroga',
      status: 'active',
      tier: 'grupo_familiar_familiar',
      familyPrincipalNumber: '9910',
      cuotaCategories: ['GRUPO FAMILIAR (Familiar)'],
      outstandingBalance: 77000,
      nextDueDate: '2026-10-10',
      duesOpenPeriods: [socialPeriod('2026-10-10')],
      commissionHousehold: true,
    };
    const debt = accessDuesDebt(familiar, [], { today: '2026-12-15' });
    expect(debt.owed).toBe(0);
    expect(debt.hasDebt).toBe(false);
    const gate = clubEntryGate(familiar, { today: '2026-12-15', members: [] });
    expect(gate.blocked).toBe(false);
    expect(gate.hasDebt).toBe(false);
    expect(gate.owed).toBe(0);
    expect(seasonDuesGate(familiar, { today: '2026-12-15', members: [] }).blocked).toBe(false);
    expect(piletaPayAccess(familiar, { today: '2026-12-15', members: [] }).mora).toBe(false);
    expect(hasPriorMonthDuesDebt(familiar, '2026-12-15')).toBe(false);
    expect(isCurrentMonthDuesUnpaid(familiar, '2026-12-15')).toBe(false);
  });

  it('el familiar hereda la exención del titular de comisión que sí está en la lista', () => {
    const titular = {
      memberId: '9910',
      tier: 'comision',
      cuotaCategories: ['COMISION'],
      status: 'active',
      familyPrincipalNumber: '9910',
      outstandingBalance: 70000,
      nextDueDate: '2026-10-10',
      duesOpenPeriods: [socialPeriod('2026-10-10')],
    };
    const familiar = {
      memberId: '3616',
      tier: 'grupo_familiar_familiar',
      familyPrincipalNumber: '9910',
      status: 'active',
      outstandingBalance: 77000,
      nextDueDate: '2026-10-10',
      duesOpenPeriods: [socialPeriod('2026-10-10')],
    };
    const gate = clubEntryGate(familiar, { today: '2026-12-15', members: [titular, familiar] });
    expect(gate.blocked).toBe(false);
    expect(gate.owed).toBe(0);
    expect(gate.hasDebt).toBe(false);
  });
});

describe('hasPriorMonthDuesDebt', () => {
  it('mes corriente solo no es prior', () => {
    expect(hasPriorMonthDuesDebt({
      ...familiar,
      nextDueDate: '2026-11-10',
      outstandingBalance: 70000,
    }, '2026-11-18')).toBe(false);
  });

  it('diciembre abierto no es deuda anterior aunque nextDue siga en noviembre', () => {
    expect(hasPriorMonthDuesDebt({
      ...familiar,
      tier: 'socio_individual',
      outstandingBalance: 40000,
      nextDueDate: '2026-11-10',
      duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 40000, capitalOpen: 40000 }],
    }, '2026-12-01')).toBe(false);
  });

  it('nextDue de un mes anterior sí es prior', () => {
    expect(hasPriorMonthDuesDebt({
      ...familiar,
      nextDueDate: '2026-09-10',
      duesOpenPeriods: [socialPeriod('2026-09-10', 140000)],
      outstandingBalance: 140000,
    }, '2026-11-18')).toBe(true);
  });
});

describe('accessDuesDebt', () => {
  it('exentos no tienen deuda aunque el saldo esté sucio', () => {
    expect(accessDuesDebt({
      memberId: '8377',
      tier: 'comision',
      cuotaCategories: ['COMISION'],
      outstandingBalance: 1466000,
      status: 'active',
    }, [], { today: '2026-10-15' }).hasDebt).toBe(false);
  });

  it('saldo a favor y unpaidCapital 0 son al día', () => {
    expect(accessDuesDebt({
      memberId: '1',
      tier: 'socio_individual',
      outstandingBalance: -5000,
      unpaidCapital: 0,
    }, [], { today: '2026-10-15' }).hasDebt).toBe(false);
  });

  it('adherente hereda deuda prior del titular', () => {
    const titular = {
      ...familiar,
      memberId: '1001',
      nextDueDate: '2026-09-10',
      duesOpenPeriods: [socialPeriod('2026-09-10', 140000)],
      outstandingBalance: 140000,
    };
    const adherente = {
      memberId: '1002',
      tier: 'socio_familiar',
      familyPrincipalNumber: '1001',
      outstandingBalance: 0,
    };
    const debt = accessDuesDebt(adherente, [titular, adherente], { today: '2026-10-15' });
    expect(debt.hasDebt).toBe(true);
    expect(debt.owed).toBe(140000);
    expect(debt.holder).toBe(titular);
  });

  it('solo mes corriente no bloquea (hasDebt false)', () => {
    const debt = accessDuesDebt({
      ...familiar,
      nextDueDate: '2026-10-10',
      duesOpenPeriods: [socialPeriod('2026-10-10')],
      outstandingBalance: 70000,
    }, [], { today: '2026-10-20' });
    expect(debt.hasDebt).toBe(false);
    expect(debt.currentMonthOnly).toBe(true);
    expect(debt.owed).toBe(70000);
  });
});

describe('AMET vence el 18', () => {
  const amet = {
    memberId: '1004',
    name: 'Julia Rivas',
    status: 'active',
    tier: 'socio_individual_amet',
    outstandingBalance: 68250,
    lastPaymentDate: '2026-11-18',
    nextDueDate: '2026-12-18',
    duesOpenPeriods: [socialPeriod('2026-12-18', 68250)],
  };

  it('entre el 10 y el 17 no está en mora', () => {
    expect(isCurrentMonthDuesUnpaid(amet, '2026-12-15')).toBe(false);
    expect(seasonDuesGate(amet, { today: '2026-12-15' }).blocked).toBe(false);
  });

  it('el día 18 todavía puede pagar al día; desde el 19 sin pagar, sí mora', () => {
    expect(clubEntryGate(amet, { today: '2026-12-18' }).blocked).toBe(false);
    expect(clubEntryGate(amet, { today: '2026-12-19' }).blocked).toBe(true);
    expect(isCurrentMonthDuesUnpaid(amet, '2026-12-18')).toBe(false);
    expect(isCurrentMonthDuesUnpaid(amet, '2026-12-19')).toBe(true);
    expect(seasonDuesGate(amet, { today: '2026-12-19' }).blocked).toBe(true);
  });
});

describe('solo la cuota social condiciona el ingreso', () => {
  const child = { memberId: '2', familyPrincipalNumber: '1', status: 'active' };
  it.each(['2026-12-05', '2026-12-11', '2026-12-19'])('tenis no bloquea al titular ni al integrante el %s', today => {
    const holder = { ...familiar, outstandingBalance: 24000, nextDueDate: '2026-09-10',
      duesOpenPeriods: [{ dueOn: '2026-09-10', capital: 24000, chargeScope: 'abono_tenis' }],
      gateSocialPeriods: [] };
    for (const member of [holder, child]) {
      const opts = { today, members: [holder, child] };
      expect(clubEntryGate(member, opts)).toMatchObject({ blocked: false, owed: 0 });
      expect(piletaPayAccess(member, opts).canPay).toBe(true);
    }
  });

  it('el saldo sin concepto ni período social no causa mora', () => {
    const member = { ...familiar, outstandingBalance: 12000, nextDueDate: '2026-01-10', duesOpenPeriods: [] };
    expect(clubEntryGate(member, { today: '2026-12-20' }).blocked).toBe(false);
    expect(piletaPayAccess(member, { today: '2026-12-20' }).mora).toBe(false);
  });

  it('al cancelar la parte social del titular el hijo recupera ambos accesos aun debiendo tenis', () => {
    const holder = { ...familiar, outstandingBalance: 82000, gateSocialPeriods: [{ dueOn: '2026-12-10', capital: 70000 }] };
    const opts = { today: '2026-12-11', members: [holder, child] };
    expect(clubEntryGate(child, opts)).toMatchObject({blocked: true, owed: 70000});
    expect(piletaPayAccess(child, opts).mora).toBe(true);
    const paid = { ...opts, members: [{ ...holder, outstandingBalance: 12000, gateSocialPeriods: [] }, child] };
    expect(clubEntryGate(child, paid)).toMatchObject({blocked: false, owed: 0});
    expect(piletaPayAccess(child, paid).canPay).toBe(true);
  });
});

describe('autorización individual de ingreso', () => {
  const holder = { ...familiar, id: 'holder-uuid', memberId: '10', familyPrincipalNumber: '10',
    gateSocialPeriods: [
      { dueOn: '2026-11-10', capital: 70000, kind: 'cuota_social' },
      { dueOn: '2026-12-10', capital: 70000, kind: 'cuota_social' },
    ],
    verifiedGateAdmissionExceptions: [{ memberId: 'dependent-uuid', memberNumber: '11',
      holderId: 'holder-uuid', validFrom: '2026-12-12', validThrough: '2027-03-31',
      periods: [{ dueOn: '2026-11-10', maxCapital: 70000 }, { dueOn: '2026-12-10', maxCapital: 70000 }] }],
  };
  const child = { id: 'dependent-uuid', memberId: '11', familyPrincipalNumber: '10', status: 'active', tier: 'grupo_familiar_familiar' };
  const gate = (member = child, account = holder, today = '2026-12-12') => clubEntryGate(member, {
    today, members: [member, account], allowIndividualAdmissionException: true,
  });
  it('permite solo el ingreso del beneficiario y conserva la deuda y el bloqueo de cobros', () => {
    expect(gate()).toMatchObject({ blocked: false, admissionException: true, owed: 140000 });
    expect(clubEntryGate(child, { today: '2026-12-12', members: [child, holder] }).blocked).toBe(true);
    expect(accessDuesDebt(child, [child, holder], { today: '2026-12-12' }).owed).toBe(140000);
    expect(piletaPayAccess(child, { today: '2026-12-12', members: [child, holder] }).canPay).toBe(false);
  });
  it('no habilita a la titular, otro integrante, fichas suspendidas ni períodos nuevos vencidos', () => {
    expect(gate(holder).blocked).toBe(true);
    expect(gate({ ...child, id: 'other-uuid', memberId: '12' }).blocked).toBe(true);
    expect(gate({ ...child, status: 'suspended' }).blocked).toBe(true);
    expect(gate(child, { ...holder, gateSocialPeriods: [...holder.gateSocialPeriods,
      { dueOn: '2027-01-10', capital: 70000, kind: 'cuota_social' }] }, '2027-01-11').blocked).toBe(true);
  });
  it('vence y no confía en metadata de una ficha no verificada', () => {
    expect(gate(child, holder, '2027-04-01').blocked).toBe(true);
    expect(gate(child, { ...holder, verifiedGateAdmissionExceptions: undefined, gateAdmissionExceptions: holder.verifiedGateAdmissionExceptions }).blocked).toBe(true);
    expect(gate(child, { ...holder, gateSocialPeriods: [...holder.gateSocialPeriods, { dueOn: '2026-12-10', capital: 1000, kind: 'reinstatement_hold' }] }).blocked).toBe(true);
  });
});

describe('autorización expresa del grupo familiar', () => {
  const today = '2026-12-12';
  const principal = { id: 'holder-uuid', memberId: '10', familyPrincipalNumber: '10', status: 'active',
    tier: 'socio_familiar', outstandingBalance: 140000,
    gateSocialPeriods: [
      { dueOn: '2026-11-10', capital: 70000, kind: 'cuota_social' },
      { dueOn: '2026-12-10', capital: 70000, kind: 'cuota_social' },
    ],
  };
  const dependent = { id: 'child-uuid', memberId: '11', familyPrincipalNumber: '10', status: 'active', tier: 'grupo_familiar_familiar' };
  const grant = person => ({ memberId: person.id, memberNumber: person.memberId, holderId: principal.id,
    validFrom: today, validThrough: '2027-03-31', periods: [
      { dueOn: '2026-11-10', maxCapital: 70000 }, { dueOn: '2026-12-10', maxCapital: 70000 },
    ] });
  const holder = { ...principal, verifiedGateAdmissionExceptions: [grant(principal), grant(dependent)] };
  const gate = member => clubEntryGate(member, { today, members: [holder, dependent], allowIndividualAdmissionException: true });
  it('autoriza al titular solo si tiene una autorización propia y al integrante expresamente incluido', () => {
    expect(gate(holder)).toMatchObject({ blocked: false, admissionException: true, owed: 140000 });
    expect(gate(dependent)).toMatchObject({ blocked: false, admissionException: true, owed: 140000 });
    expect(gate({ ...dependent, id: 'new-member-uuid', memberId: '12' }).blocked).toBe(true);
    expect(clubEntryGate(holder, { today, members: [holder] }).blocked).toBe(true);
    expect(accessDuesDebt(holder, [holder], { today }).owed).toBe(140000);
    expect(piletaPayAccess(holder, { today, members: [holder] }).canPay).toBe(false);
  });
});
