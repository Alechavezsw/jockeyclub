import { describe, it, expect } from 'vitest';
import {
  getMedicalStatus,
  attachPoolMedical,
  evaluatePoolAccess,
  poolSearchFlags,
  enableMemberPoolAccess,
  enableGuestPoolAccess,
  recordPoolAttendance,
  poolDayStats,
  poolSeasonStats,
  poolAccessReportRows,
  searchPoolMembers,
  mergePoolSearchHits,
  memberPoolHistory,
  poolEntranceVerdict,
  poolCanonByDay,
  isPoolDayCashOpen,
} from './poolAccess.js';

const member = {
  memberId: '123',
  name: 'Ana Pérez',
  status: 'active',
};

describe('poolAccess', () => {
  it('detecta revisación faltante y vigente', () => {
    expect(getMedicalStatus(member).ok).toBe(false);
    const withMed = attachPoolMedical(member, {
      fileName: 'apto.pdf',
      uploadedAt: '2026-01-15T10:00:00.000Z',
      validityDays: 365,
    });
    const status = getMedicalStatus(withMed, { today: '2026-08-30' });
    expect(status.ok).toBe(true);
    expect(status.expiresAt).toBe('2027-01-15');
  });

  it('marca revisación con el número del talonario, sin archivo', () => {
    const withMed = attachPoolMedical(member, {
      talonario: '45821',
      uploadedAt: '2026-12-01T12:00:00.000Z',
      validityDays: 365,
      actorName: 'Caja pileta',
    });
    expect(withMed.meta.poolMedicalTalonario).toBe('45821');
    expect(withMed.meta.poolMedicalSource).toBe('talonario');
    const status = getMedicalStatus(withMed, { today: '2026-12-15' });
    expect(status.ok).toBe(true);
    expect(status.label).toMatch(/talón 45821/i);
    expect(status.doc.talonario).toBe('45821');
  });

  it('exige talonario o archivo', () => {
    expect(() => attachPoolMedical(member, {})).toThrow(/talonario|archivo/i);
  });

  it('habilita socio con médico, cobra temporada y registra invitado', () => {
    const withMed = attachPoolMedical(member, { fileName: 'apto.pdf', uploadedAt: '2026-08-01T12:00:00.000Z' });
    const eval_ = evaluatePoolAccess(withMed, { today: '2026-12-05', accesses: [] });
    expect(eval_.canEnable).toBe(true);
    expect(eval_.seasonAmountDue).toBe(90000);

    const { entry, accesses } = enableMemberPoolAccess({
      member: withMed,
      accesses: [],
      method: 'efectivo',
      today: '2026-12-05',
    });
    expect(entry.kind).toBe('member');
    expect(entry.payment.method).toBe('efectivo');
    expect(entry.payment.amount).toBe(90000);
    expect(entry.payment.scope).toBe('season');

    const again = evaluatePoolAccess(withMed, { today: '2026-12-20', accesses });
    expect(again.seasonPaid).toBe(true);
    expect(again.seasonAmountDue).toBe(0);

    const guest = enableGuestPoolAccess({
      host: withMed,
      guestName: 'Juan Invitado',
      accesses,
      method: 'mercadopago',
      today: '2026-12-05',
    });
    expect(guest.entry.kind).toBe('guest');
    expect(poolDayStats(guest.accesses, '2026-12-05').total).toBe(2);
  });

  it('da veredicto de entrada según canon y apto', () => {
    const socio = { memberId: '1', name: 'Ana', status: 'active' };
    expect(poolEntranceVerdict(socio, { alreadyIn: true, paidToday: true }).title).toBe('ASISTIÓ');
    expect(poolEntranceVerdict(socio, {
      alreadyIn: false,
      paidToday: false,
      blockers: ['Sin revisación médica'],
    }).title).toBe('NO INGRESA');
    const waived = poolEntranceVerdict(socio, {
      alreadyIn: false,
      paidToday: false,
      seasonPaid: false,
      seasonAmountDue: 0,
      seasonReason: 'Comisión · sin canon de pileta',
      medical: { ok: true },
      blockers: [],
    }, 77000);
    expect(waived.status).toBe('granted');
    expect(waived.title).toBe('PUEDE INGRESAR');
    expect(waived.detail).toMatch(/sin canon/i);
    const flags = poolSearchFlags({
      seasonPaid: false,
      paidToday: false,
      seasonAmountDue: 0,
      seasonReason: 'Comisión · sin canon de pileta',
      medical: { ok: true },
    }, 0);
    expect(flags.some((flag) => /impaga|debe/i.test(flag.label))).toBe(false);
    expect(flags.some((flag) => /comisión/i.test(flag.label))).toBe(true);
    const exento = poolEntranceVerdict(socio, {
      alreadyIn: false,
      paidToday: false,
      seasonPaid: false,
      seasonAmountDue: 0,
      seasonReason: 'Exento · sin canon de pileta',
      medical: { ok: true },
      blockers: [],
    }, 70000);
    expect(exento.status).toBe('granted');
    expect(exento.detail).toBe('Sin canon');
    const exentoFlags = poolSearchFlags({
      seasonPaid: false,
      paidToday: false,
      seasonAmountDue: 0,
      seasonReason: 'Exento · sin canon de pileta',
      medical: { ok: true },
    }, 0);
    expect(exentoFlags.some((flag) => flag.label === 'Sin canon')).toBe(true);
    expect(exentoFlags.some((flag) => /comisión/i.test(flag.label))).toBe(false);
  });

  it('busca socio por nombre, DNI o número', () => {
    const list = [
      { memberId: '10192', name: 'Oscar Fabian Mercado', documentNumber: '22159037' },
      { memberId: '5158', name: 'Martha Zapata', documentNumber: '17554932' },
      { memberId: '88', name: 'Luis Gómez', lastName: 'Gómez', documentNumber: '30111222' },
    ];
    expect(searchPoolMembers(list, 'mercado')).toHaveLength(1);
    expect(searchPoolMembers(list, '10192')[0].name).toMatch(/Oscar/);
    expect(searchPoolMembers(list, '17.554.932')[0].memberId).toBe('5158');
    expect(searchPoolMembers(list, 'gomez')[0].memberId).toBe('88');
    expect(searchPoolMembers(list, '30.111.222')[0].name).toMatch(/Luis/);
    expect(searchPoolMembers(list, 'mercado oscar')[0].memberId).toBe('10192');
    expect(searchPoolMembers(list, 'fab merc')[0].memberId).toBe('10192');
  });

  it('encuentra el nombre aunque el apellido vaya primero', () => {
    const list = [
      { memberId: '10485', name: 'Lucrecia Del Valle Aracena Bordonaro', status: 'active' },
      { memberId: '2', name: 'Lucrecia Pérez', status: 'active' },
    ];
    const hits = searchPoolMembers(list, 'Aracena Bordonaro Lucrecia Del Vall');
    expect(hits[0].memberId).toBe('10485');
    expect(hits.some((member) => member.memberId === '2')).toBe(false);
  });

  it('mezcla hits locales y remotos sin repetir socio', () => {
    const local = [{ memberId: '11268', name: 'Jose Pedro Bonilla' }];
    const remote = [
      { memberId: '11268', name: 'Jose Pedro Bonilla' },
      { memberId: '10146', name: 'Cristian Sergio Bonilla' },
    ];
    const merged = mergePoolSearchHits(local, remote);
    expect(merged).toHaveLength(2);
    expect(merged.map((m) => m.memberId)).toEqual(['11268', '10146']);
  });

  it('lista el historial de pileta del socio', () => {
    const history = memberPoolHistory([
      { id: 'a', memberId: '10192', date: '2026-09-10' },
      { id: 'b', memberId: '9', date: '2026-09-11' },
      { id: 'c', memberId: '10192', date: '2026-09-12' },
    ], '10192');
    expect(history.map((r) => r.id)).toEqual(['c', 'a']);
  });

  it('la puerta usa la configuración de pileta y comprueba el estado del socio', () => {
    const today = '2026-12-05';
    const child = attachPoolMedical({ ...member, birthDate: '2021-09-01' }, {
      talonario: '44', uploadedAt: '2026-12-01T12:00:00.000Z',
    });
    const input = { member: child, today, settings: { freeUnderAgeYears: 6 } };
    expect(recordPoolAttendance(input).entry.payment.amount).toBe(0);
    expect(() => recordPoolAttendance({ ...input, member: { ...child, status: 'inactive' } }))
      .toThrow(/activos/);
  });

  it('la asistencia pide apto y canon, y después cuenta el ingreso', () => {
    expect(() => recordPoolAttendance({ member, accesses: [], today: '2026-12-12' }))
      .toThrow(/revisaci/i);
    const withMed = attachPoolMedical(member, {
      talonario: '11',
      uploadedAt: '2026-12-01T12:00:00.000Z',
    });
    expect(() => recordPoolAttendance({ member: withMed, accesses: [], today: '2026-12-12' }))
      .toThrow(/canon/i);
    const paid = enableMemberPoolAccess({
      member: withMed,
      today: '2026-12-12',
      requireMedical: false,
    });
    expect(paid.entry.entered).toBe(false);
    expect(poolDayStats(paid.accesses, '2026-12-12')).toMatchObject({ members: 0, collected: 90000 });
    const { entry, accesses } = recordPoolAttendance({
      member: withMed,
      accesses: paid.accesses,
      today: '2026-12-12',
    });
    expect(entry.source).toBe('attendance');
    expect(entry.entered).toBe(true);
    expect(entry.payment.amount).toBe(0);
    const snap = evaluatePoolAccess(withMed, { accesses, today: '2026-12-12' });
    expect(snap.alreadyIn).toBe(true);
    expect(poolDayStats(accesses, '2026-12-12').members).toBe(1);
    expect(() => recordPoolAttendance({ member: withMed, accesses, today: '2026-12-12' }))
      .toThrow(/ya está anotado/i);
  });

  it('arma resumen de temporada y filas de tabla', () => {
    const accesses = [
      {
        id: 'm1',
        date: '2026-12-05',
        kind: 'member',
        memberId: '10192',
        memberName: 'Ana',
        status: 'active',
        payment: { amount: 90000, method: 'efectivo' },
        enabledAt: '2026-12-05T10:00:00.000Z',
      },
      {
        id: 'g1',
        date: '2026-12-05',
        kind: 'guest',
        guestName: 'Juan',
        memberName: 'Ana',
        hostMemberId: '10192',
        status: 'active',
        payment: { amount: 8000, method: 'mercadopago' },
        enabledAt: '2026-12-05T11:00:00.000Z',
      },
      {
        id: 'old',
        date: '2026-03-10',
        kind: 'member',
        memberId: '9',
        memberName: 'Viejo',
        status: 'active',
        payment: { amount: 90000, method: 'efectivo' },
      },
    ];
    const season = poolSeasonStats(accesses, '2026-12-05');
    expect(season.live).toBe(true);
    expect(season.dayMembers).toBe(1);
    expect(season.dayGuests).toBe(1);
    expect(season.seasonMembers).toBe(1);
    expect(season.seasonGuests).toBe(1);
    expect(season.seasonCollected).toBe(98000);
    const rows = poolAccessReportRows(accesses, { scope: 'season', today: '2026-12-05' });
    expect(rows).toHaveLength(2);
    expect(rows[0].who).toBe('Juan');
    expect(rows[0].kind).toBe('Invitado');
  });

  it('después del 10, con mora, no cobra pileta hasta regularizar', () => {
    const debtor = {
      ...attachPoolMedical(member, { fileName: 'apto.pdf', uploadedAt: '2026-09-01T12:00:00.000Z' }),
      tier: 'socio_familiar',
      outstandingBalance: 70000,
      nextDueDate: '2026-10-10', gateSocialPeriods: [{ dueOn: '2026-10-10', capital: 70000 }],
    };
    const snap = evaluatePoolAccess(debtor, { today: '2026-10-14', accesses: [] });
    expect(snap.payBlocked).toBe(true);
    expect(snap.canEnable).toBe(false);
    expect(() => enableMemberPoolAccess({ member: debtor, accesses: [], today: '2026-10-14' }))
      .toThrow(/mora/i);
    const flags = poolSearchFlags(snap, 70000, (n) => `$${n}`).map((f) => f.label);
    expect(flags[0]).toMatch(/mora/i);
    expect(flags.join(' ')).not.toMatch(/canon impago/i);
  });

  it('en temporada no habilita ni anota si debe la cuota del mes', () => {
    const debtor = {
      ...attachPoolMedical(member, { fileName: 'apto.pdf', uploadedAt: '2026-11-01T12:00:00.000Z' }),
      tier: 'socio_familiar',
      outstandingBalance: 70000,
      nextDueDate: '2026-12-10', gateSocialPeriods: [{ dueOn: '2026-12-10', capital: 70000 }],
    };
    const snap = evaluatePoolAccess(debtor, { today: '2026-12-12', accesses: [] });
    expect(snap.duesBlocked).toBe(true);
    expect(snap.canEnable).toBe(false);
    expect(() => enableMemberPoolAccess({ member: debtor, accesses: [], today: '2026-12-12' }))
      .toThrow(/mora/i);
    expect(() => recordPoolAttendance({ member: debtor, accesses: [], today: '2026-12-12' }))
      .toThrow(/mora/i);
  });

  it('bloquea invitado si el titular no está habilitado', () => {
    expect(() => enableGuestPoolAccess({
      host: member,
      guestName: 'X',
      accesses: [],
      today: '2026-08-30',
    })).toThrow(/titular/i);
  });

  it('junta el canon de pileta en un solo renglón por día', () => {
    const rows = poolCanonByDay([
      { date: '2026-09-30', status: 'active', payment: { amount: 8000 } },
      { date: '2026-09-30', status: 'active', payment: { amount: 4000 } },
      { date: '2026-09-29', status: 'active', payment: { amount: 8000 } },
      { date: '2026-09-30', status: 'revoked', payment: { amount: 8000 } },
      { date: '2026-08-30', status: 'active', payment: { amount: 8000 } },
    ], { month: '2026-09' });
    expect(rows).toEqual([
      { id: 'pool-canon-2026-09-30', date: '2026-09-30', label: 'Derecho a pileta · 2 ingresos', amount: 12000, source: 'pool' },
      { id: 'pool-canon-2026-09-29', date: '2026-09-29', label: 'Derecho a pileta · 1 ingreso', amount: 8000, source: 'pool' },
    ]);
  });

  it('la caja del día está abierta si hay sesión de Caja General', () => {
    expect(isPoolDayCashOpen(
      [{ status: 'open', cashRegisterId: 'caja-gen' }],
      [{ id: 'caja-gen', name: 'Caja General Secretaría', isActive: true }],
    )).toBe(true);
    expect(isPoolDayCashOpen(
      [{ status: 'closed', cashRegisterId: 'caja-gen', notes: 'Abierta al habilitar pileta' }],
      [{ id: 'caja-gen', name: 'Caja General Secretaría', isActive: true }],
    )).toBe(false);
  });
});

describe('ingreso de pileta con autorización individual', () => {
  const today = '2026-12-12';
  const child = { id: 'child-uuid', memberId: '11', name: 'Integrante', status: 'active',
    tier: 'grupo_familiar_familiar', familyPrincipalNumber: '10' };
  const holder = { id: 'holder-uuid', memberId: '10', status: 'active', tier: 'socio_familiar',
    outstandingBalance: 140000, gateSocialPeriods: [
      { dueOn: '2026-11-10', capital: 70000, kind: 'cuota_social' },
      { dueOn: '2026-12-10', capital: 70000, kind: 'cuota_social' },
    ], verifiedGateAdmissionExceptions: [{ memberId: child.id, memberNumber: child.memberId, holderId: 'holder-uuid',
      validFrom: '2026-12-12', validThrough: '2027-03-31', periods: [
        { dueOn: '2026-11-10', maxCapital: 70000 }, { dueOn: '2026-12-10', maxCapital: 70000 },
      ] }] };
  const pass = { id: 'pass', date: today, kind: 'member', memberId: child.memberId,
    status: 'active', entered: false, payment: { amount: 90000, scope: 'season' } };
  const withMedical = attachPoolMedical(child, { fileName: 'apto.pdf', uploadedAt: '2026-12-01T12:00:00Z' });
  it('habilita asistencia con pase previo y apto, sin habilitar otro cobro', () => {
    const opts = { today, members: [holder, withMedical], accesses: [pass] };
    const result = evaluatePoolAccess(withMedical, opts);
    expect(result).toMatchObject({ admissionException: true, seasonPaid: true, canEnable: true, canPayCanon: false });
    expect(recordPoolAttendance({ member: withMedical, ...opts }).entry.payment.amount).toBe(0);
  });
  it('mantiene el control médico y no habilita si falta el pase abonado', () => {
    expect(evaluatePoolAccess(child, { today, members: [holder, child], accesses: [pass] }).canEnable).toBe(false);
    expect(evaluatePoolAccess(withMedical, { today, members: [holder, withMedical], accesses: [] }).canEnable).toBe(false);
  });
});
