import { describe, expect, it } from 'vitest';
import {
  listPoolSeasonHousehold,
  memberHasPoolSeasonPass,
  quoteHouseholdPoolSeason,
  quotePersonPoolSeason,
  selectHouseholdCanonIds,
  householdCanonSelectable,
  chosenCanonAmount,
  toggleHouseholdCanonSelection,
} from './poolSeasonBilling';
import { attachPoolMedical, evaluatePoolAccess, mergePoolSettings, poolEntranceVerdict, recordPoolAttendance } from './poolAccess';

const settings = mergePoolSettings({});

describe('mergePoolSettings temporada', () => {
  it('default $90.000, máx 4, menores de 4 libres', () => {
    expect(settings.memberSeasonFee).toBe(90000);
    expect(settings.memberDayFee).toBe(90000);
    expect(settings.maxPayingPerHousehold).toBe(4);
    expect(settings.freeUnderAgeYears).toBe(4);
  });

  it('migra el viejo canon diario $5.000 a temporada $90.000', () => {
    expect(mergePoolSettings({ memberDayFee: 5000 }).memberSeasonFee).toBe(90000);
  });
});

describe('quoteHouseholdPoolSeason', () => {
  const titular = {
    memberId: '100',
    name: 'Ana Titular',
    tier: 'socio_familiar',
    birthDate: '1980-01-15',
    status: 'active',
  };
  const adulto = {
    memberId: '101',
    name: 'Luis Adulto',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2005-06-01',
    status: 'active',
  };
  const chico = {
    memberId: '102',
    name: 'Mia Chica',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2018-03-10',
    status: 'active',
  };
  const bebe = {
    memberId: '103',
    name: 'Tomi Bebe',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2024-08-01',
    status: 'active',
  };
  const quinto = {
    memberId: '104',
    name: 'Quinto',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2010-01-01',
    status: 'active',
  };

  it('arma el hogar titular + integrantes', () => {
    const people = listPoolSeasonHousehold(titular, [titular, adulto, bebe]);
    expect(people.map((p) => p.memberId)).toEqual(['100', '101', '103']);
  });

  it('cobra $90.000 por persona pagadora; menor de 4 gratis', () => {
    const quote = quoteHouseholdPoolSeason(titular, {
      today: '2026-12-15',
      settings,
      members: [titular, adulto, chico, bebe],
    });
    expect(quote.open).toBe('2026-12-01');
    expect(quote.close).toBe('2027-03-31');
    expect(quote.feePerPerson).toBe(90000);
    const byId = Object.fromEntries(quote.people.map((p) => [p.memberId, p]));
    expect(byId['100'].amount).toBe(90000);
    expect(byId['101'].amount).toBe(90000);
    expect(byId['102'].amount).toBe(90000);
    expect(byId['103'].amount).toBe(0);
    expect(byId['103'].reason).toMatch(/menor/i);
    expect(quote.payingCount).toBe(3);
    expect(quote.total).toBe(270000);
  });

  it('la exclusión de cuota social no exime el canon de pileta ni cambia el saldo histórico', () => {
    const excluded = { ...titular, outstandingBalance: 70000, meta: { socialBillingExcluded: true } };
    const opts = { today: '2026-12-15', settings, members: [excluded, adulto, chico, bebe] };
    const quote = quoteHouseholdPoolSeason(excluded, opts);
    expect(quote.total).toBe(270000);
    expect(quote.people.find((p) => p.memberId === '100').amount).toBe(90000);
    expect(excluded.outstandingBalance).toBe(70000);
  });

  it('tope 4 personas que pagan; la 5.ª queda libre', () => {
    const quote = quoteHouseholdPoolSeason(titular, {
      today: '2026-12-15',
      settings,
      members: [titular, adulto, chico, quinto, {
        memberId: '105',
        name: 'Sexto adulto',
        familyPrincipalNumber: '100',
        birthDate: '1990-01-01',
      }],
    });
    const payers = quote.people.filter((p) => p.pays);
    const freeCap = quote.people.filter((p) => /tope/i.test(p.reason));
    expect(payers).toHaveLength(4);
    expect(freeCap.length).toBeGreaterThanOrEqual(1);
    expect(quote.total).toBe(360000);
  });

  it('acumula cuatro personas distintas, aunque paguen en otro orden o en otra tanda', () => {
    const today = '2026-12-15';
    const extra = { ...adulto, memberId: '106' };
    const members = [titular, adulto, chico, quinto, extra, bebe];
    const pass = (person, payment = { amount: 90000, scope: 'season' }) => ({
      memberId: person.memberId, date: '2026-11-30', kind: 'member', status: 'active', payment,
    });
    const accesses = [pass(extra), pass(extra), pass(chico), pass(quinto, { scope: 'season', amount: 0, previouslyConfirmed: true }),
      pass(bebe, { amount: 0, scope: 'season' }), { ...pass(titular), status: 'revoked' },
      { ...pass(titular), date: '2026-03-31' }];
    const opts = { members, today, settings: { ...settings, maxPayingPerHousehold: 8 }, accesses };
    expect(quoteHouseholdPoolSeason(titular, opts)).toMatchObject({ paidCount: 3, slotsLeft: 1, total: 90000 });
    expect(quotePersonPoolSeason(adulto, opts).amount).toBe(90000);
    const medical = attachPoolMedical(titular, { talonario: '9', uploadedAt: '2026-12-01T12:00:00Z' });
    expect(() => recordPoolAttendance({ member: medical, ...opts })).toThrow(/canon/);
    accesses.push(pass(adulto));
    expect(quoteHouseholdPoolSeason(titular, opts)).toMatchObject({ paidCount: 4, slotsLeft: 0, total: 0 });
    expect(householdCanonSelectable(quotePersonPoolSeason(titular, opts))).toBe(false);
    expect(poolEntranceVerdict(medical, evaluatePoolAccess(medical, opts)).title).toBe('PUEDE INGRESAR');
    expect(recordPoolAttendance({ member: medical, ...opts }).entry.payment.amount).toBe(0);
  });

  it('un menor pasa sin canon hasta el día anterior a cumplir cuatro, sin consumir un lugar', () => {
    const child = attachPoolMedical({ ...bebe, birthDate: '2022-12-16' }, {
      talonario: '2', uploadedAt: '2026-12-01T12:00:00Z',
    });
    const opts = { members: [titular, child], settings: { freeUnderAgeYears: 1 }, today: '2026-12-15' };
    expect(quoteHouseholdPoolSeason(titular, opts)).toMatchObject({ paidCount: 0, payingCount: 1 });
    expect(poolEntranceVerdict(child, evaluatePoolAccess(child, opts)).title).toBe('PUEDE INGRESAR');
    expect(recordPoolAttendance({ member: child, ...opts }).entry.payment.amount).toBe(0);
    expect(quotePersonPoolSeason(child, { ...opts, today: '2026-12-16' }).amount).toBe(90000);
  });

  it('comisión y su grupo familiar no pagan canon de pileta', () => {
    const comision = { ...titular, memberId: '200', tier: 'comision', cuotaCategories: ['COMISION'] };
    const familiar = { ...adulto, memberId: '201', familyPrincipalNumber: '200' };
    const quote = quoteHouseholdPoolSeason(familiar, {
      today: '2026-12-15',
      settings,
      members: [comision, familiar],
    });
    expect(quote.total).toBe(0);
    expect(quote.people.every((row) => row.amount === 0)).toBe(true);
    expect(quote.people.every((row) => /comisión/i.test(row.reason))).toBe(true);
    expect(householdCanonSelectable(quote.people[0], { freeUnderAgeYears: 4 })).toBe(false);
    expect(chosenCanonAmount(quote.people[0], { selected: true, fee: 90000, freeUnderAgeYears: 4 })).toBe(0);
    const alone = quotePersonPoolSeason(comision, {
      today: '2026-12-15',
      settings,
      members: [comision],
    });
    expect(alone.amount).toBe(0);
    const solo = quotePersonPoolSeason(
      { memberId: '10202', name: 'Humberto Benito Coria', tier: 'comision', cuotaCategories: ['COMISION'] },
      { today: '2026-12-15', settings, members: [] },
    );
    expect(solo.amount).toBe(0);
    expect(solo.reason).toMatch(/comisión/i);
    const marked = quotePersonPoolSeason({
      memberId: '3616',
      name: 'Martina',
      tier: 'grupo_familiar_familiar',
      familyPrincipalNumber: '9910',
      birthDate: '1990-01-01',
      commissionHousehold: true,
    }, { today: '2026-12-15', settings, members: [] });
    expect(marked.amount).toBe(0);
    expect(marked.reason).toMatch(/comisión/i);
    expect(chosenCanonAmount(marked, { selected: true, fee: 90000, freeUnderAgeYears: 4 })).toBe(0);
  });

  it('una ficha exenta de canon no paga y el resto del grupo sí', () => {
    const celina = {
      memberId: '10733',
      name: 'Celina Bustelo',
      tier: 'socio_familiar',
      birthDate: '1982-03-08',
      status: 'active',
      poolCanonExempt: true,
    };
    const hija = {
      memberId: '3478',
      name: 'Josefina',
      familyPrincipalNumber: '10733',
      birthDate: '2014-01-01',
      poolCanonExempt: true,
    };
    const padre = {
      memberId: '4350',
      name: 'Cesar',
      familyPrincipalNumber: '10733',
      birthDate: '1980-04-04',
    };
    const quote = quoteHouseholdPoolSeason(celina, {
      today: '2026-12-15',
      settings,
      members: [celina, hija, padre],
    });
    const byId = Object.fromEntries(quote.people.map((row) => [row.memberId, row]));
    expect(byId['10733'].amount).toBe(0);
    expect(byId['3478'].amount).toBe(0);
    expect(byId['4350'].amount).toBe(90000);
    expect(byId['3478'].reason).toMatch(/sin canon/i);
    expect(householdCanonSelectable(byId['3478'], { freeUnderAgeYears: 4 })).toBe(false);
    const alone = quotePersonPoolSeason({
      memberId: '100920',
      name: 'Laura Montero',
      tier: 'socio_familiar',
      poolCanonExempt: true,
    }, { today: '2026-12-15', settings, members: [] });
    expect(alone.amount).toBe(0);
    expect(alone.reason).toMatch(/sin canon/i);
  });

  it('si ya pagó la temporada, el importe a cobrar es 0', () => {
    const accesses = [{
      kind: 'member',
      memberId: '100',
      date: '2026-12-02',
      status: 'active',
      payment: { amount: 90000, scope: 'season', concept: 'Canon pileta temporada' },
    }];
    expect(memberHasPoolSeasonPass(accesses, '100', '2026-12-15', settings)).toBe(true);
    const person = quotePersonPoolSeason(titular, {
      today: '2026-12-15',
      settings,
      members: [titular],
      accesses,
    });
    expect(person.amount).toBe(0);
    expect(person.alreadyPaid).toBe(true);
  });

  it('el canon cobrado el 30/11 cuenta para la temporada que abre el 1/12', () => {
    const accesses = [{
      kind: 'member',
      memberId: '9174',
      date: '2026-11-30',
      status: 'active',
      payment: { amount: 90000, scope: 'season', concept: 'Canon pileta temporada' },
    }];
    expect(memberHasPoolSeasonPass(accesses, '9174', '2026-12-01', settings)).toBe(true);
    expect(memberHasPoolSeasonPass(accesses, '9174', '2027-03-15', settings)).toBe(true);
    expect(memberHasPoolSeasonPass(accesses, '9174', '2026-11-30', settings)).toBe(true);
  });
});

describe('selectHouseholdCanonIds', () => {
  it('marca a quienes deben hasta el tope y deja afuera el sin cargo', () => {
    const snaps = [
      { person: { memberId: '1' }, snap: { canPayCanon: true } },
      { person: { memberId: '2' }, snap: { canPayCanon: true } },
      { person: { memberId: '3' }, snap: { canPayCanon: false } },
      { person: { memberId: '4' }, snap: { canPayCanon: true } },
    ];
    expect(selectHouseholdCanonIds(snaps, 2)).toEqual(['1', '2']);
    expect(selectHouseholdCanonIds(snaps, 4)).toEqual(['1', '2', '4']);
  });
});

describe('elección manual del canon', () => {
  const capped = {
    age: 30,
    alreadyPaid: false,
    pays: false,
    reason: 'Tope 4 personas por grupo · sin cargo',
  };

  it('cualquier adulto del grupo se puede marcar; el menor y el ya pago no', () => {
    expect(householdCanonSelectable(capped, { freeUnderAgeYears: 4 })).toBe(true);
    expect(householdCanonSelectable(
      { age: 3, alreadyPaid: false, reason: 'Menor de 4 años · sin cargo' },
      { freeUnderAgeYears: 4 },
    )).toBe(false);
    expect(householdCanonSelectable(
      { age: 40, alreadyPaid: true, reason: 'Temporada ya abonada' },
      { freeUnderAgeYears: 4 },
    )).toBe(false);
    expect(householdCanonSelectable(capped, { payBlocked: true, freeUnderAgeYears: 4 })).toBe(false);
  });

  it('el socio pasado el tope automático se cobra a tarifa si el operador lo marca', () => {
    expect(chosenCanonAmount(capped, { selected: true, fee: 90000, freeUnderAgeYears: 4 })).toBe(90000);
    expect(chosenCanonAmount(capped, { selected: false, fee: 90000, freeUnderAgeYears: 4 })).toBe(0);
  });

  it('con el tope lleno conserva los nombres hasta desmarcar uno', () => {
    expect(toggleHouseholdCanonSelection(['1', '2', '3', '4'], '5', 4)).toEqual(['1', '2', '3', '4']);
    expect(toggleHouseholdCanonSelection(['2', '3', '4', '5'], '2', 4)).toEqual(['3', '4', '5']);
    expect(toggleHouseholdCanonSelection([], '5', 0)).toEqual([]);
  });
});
