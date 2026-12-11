import { describe, expect, it } from 'vitest';
import { quoteColoniaPos, splitColoniaPosMeta } from './coloniaPayments';
import { buildColoniaEnrollmentReceipt, buildColoniaPaidReceiptFromEnrollment } from './coloniaReceipt';
import {
  COLONIA_ACCOUNT_HEADERS,
  COLONIA_ACCOUNT_SHEETS,
  COLONIA_REPORT_HEADERS,
  COLONIA_REPORT_SHEETS,
  coloniaAccountCells,
  coloniaAccountOnSheet,
  coloniaAccountStatus,
  coloniaPaymentsToComplete,
  coloniaSearchPattern,
  coloniaDayHeading,
  coloniaHasAllergy,
  coloniaPickup,
  coloniaReminderCopy,
  coloniaReportCells,
  coloniaReportRows,
  coloniaShirtTally,
  coloniaSocioHits,
  enrollmentMatchesRoster,
  householdKids,
  householdSearchPool,
  planChildSlots,
} from './coloniaDesk';
import {
  assertColoniaFinanceIsolation,
  buildColoniaAccountRows,
  buildColoniaCharge,
  buildColoniaEnrollmentsCsv,
  buildColoniaMonthRows,
  buildColoniaReceipt,
  coloniaAccountMonths,
  coloniaMissingCuotaMonths,
  coloniaAmountForPayScope,
  coloniaCollectableScopes,
  coloniaConceptsForScope,
  coloniaNextMonthLabel,
  summarizeColoniaAccount,
} from './coloniaLedger';
import {
  buildColoniaPaymentDraft,
  coloniaEnrollPayReady,
  coloniaMpPayable,
  coloniaSettlementAccount,
  initialPaymentStatus,
  validateColoniaPaymentInput,
} from './coloniaPayments';
import { coloniaGroupChargeProblem, enrollmentIdentityKey, validateEnrollmentDraft } from './coloniaEnrollment';
import { validateColoniaAge } from './coloniaAge';
import { COLONIA_PLAN_KEYS, COLONIA_SEASON_2026_2027, COLONIA_SECTIONS } from './coloniaConstants';
import { COLONIA_OFFICIAL_TARIFFS_2026_2027, evaluatePromotionCharge, planAmountFor } from './coloniaTariffs';

const pad = [
  { id: 'a', memberId: '8770', fullName: 'Titular Gómez', phone: '2644001122' },
  { id: 'b', memberId: '10632', fullName: 'Ana López', documentNumber: '30111222' },
  { id: 'c', memberId: '9001', fullName: 'Bruno Díaz', documentNumber: '8770' },
];

const roster = [
  {
    id: 'e1',
    source: 'admin',
    status: 'confirmada',
    plan_key: 'cuota',
    student: { full_name: 'Ana López', member_kind: 'socio', member_number: '10632', document_number: '30111222' },
    guardian: { full_name: 'Marta López', phone: '2644111222', email: 'marta@correo.com' },
  },
  {
    id: 'e2',
    source: 'portal',
    status: 'pendiente',
    plan_key: 'temporada',
    student: { full_name: 'Bruno Díaz', member_kind: 'socio', member_number: '9001', document_number: '40999888' },
    guardian: { full_name: 'Luis Díaz', phone: '2644222333' },
  },
  {
    id: 'e3',
    source: 'external',
    status: 'cancelada',
    plan_key: 'cuota',
    student: { full_name: 'Cami Ruiz', member_kind: 'no_socio', document_number: '50111000' },
    guardian: { full_name: 'Eva Ruiz', phone: '2644333444' },
  },
  {
    id: 'e4',
    source: 'admin',
    status: 'observada',
    plan_key: 'promo_2',
    student: { full_name: 'Delfina Paz', member_kind: 'socio', member_number: '1200' },
    guardian: { full_name: 'Nora Paz' },
  },
  {
    id: 'e5',
    source: 'portal',
    status: 'confirmada',
    plan_key: 'cuota',
    student: { full_name: 'Elena Soto', member_kind: 'socio', member_number: '1300', document_number: '44111222' },
    guardian: { full_name: 'Rita Soto', phone: '2644555666' },
  },
];

describe('administración Colonia — padrón y fichas', () => {
  it('el número exacto encuentra al socio aunque lleve ceros', () => {
    expect(coloniaSocioHits(pad, '10632').map((row) => row.memberId)).toEqual(['10632']);
    expect(coloniaSocioHits(pad, '010632').map((row) => row.memberId)).toEqual(['10632']);
    expect(coloniaSocioHits(pad, '0010632').map((row) => row.memberId)).toEqual(['10632']);
  });

  it('un prefijo o una letra no inventan el número', () => {
    expect(coloniaSocioHits(pad, '877')).toEqual([]);
    expect(coloniaSocioHits(pad, '08770a')).toEqual([]);
  });

  it('el DNI entero sí entra, aunque coincida con otro número de socio', () => {
    expect(coloniaSocioHits(pad, '30111222').map((row) => row.memberId)).toEqual(['10632']);
    const both = coloniaSocioHits(pad, '8770').map((row) => row.memberId);
    expect(both).toContain('8770');
    expect(both).toContain('9001');
  });

  it('la ficha busca por nombre, número o DNI y no por un pedazo', () => {
    expect(roster.filter((row) => enrollmentMatchesRoster(row, 'ana')).map((row) => row.id)).toEqual(['e1']);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, '10632')).map((row) => row.id)).toEqual(['e1']);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, '010632')).map((row) => row.id)).toEqual(['e1']);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, '50111000')).map((row) => row.id)).toEqual(['e3']);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, '106'))).toEqual([]);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, ''))).toHaveLength(roster.length);
  });

  it('el grupo familiar deja afuera al titular y a quien está fuera de edad', () => {
    const anchor = { memberId: '100', meta: { familyPrincipalNumber: '100' } };
    const list = [
      anchor,
      { memberId: '101', meta: { familyPrincipalNumber: '100' }, birthDate: '2016-04-01' },
      { memberId: '102', meta: { familyPrincipalNumber: '100' }, birthDate: '2018-01-01' },
      { memberId: '103', meta: { familyPrincipalNumber: '100' }, birthDate: '1990-01-01' },
    ];
    expect(householdKids(list, anchor, '2026-12-14').map((row) => row.memberId)).toEqual(['101', '102']);
  });

  it('el buscador del hijo solo mira el grupo del socio elegido', () => {
    const anchor = { memberId: '100', name: 'Titular Gómez', meta: { familyPrincipalNumber: '100' } };
    const ana = { memberId: '101', name: 'Ana Gómez', documentNumber: '30111222', meta: { familyPrincipalNumber: '100' }, birthDate: '2016-04-01' };
    const bruno = { memberId: '102', name: 'Bruno Gómez', meta: { familyPrincipalNumber: '100' }, birthDate: '2018-01-01' };
    const ajeno = { memberId: '8770', name: 'Otro Club', meta: { familyPrincipalNumber: '8770' }, birthDate: '2015-01-01' };
    const pool = householdSearchPool([anchor, ana, bruno, ajeno], anchor, '2026-12-14');
    expect(pool.map((row) => row.memberId)).toEqual(['101', '102']);
    expect(coloniaSocioHits(pool, '30111222').map((row) => row.memberId)).toEqual(['101']);
    expect(coloniaSocioHits(pool, '8770')).toEqual([]);
    expect(householdSearchPool([anchor], anchor, '2026-12-14')).toEqual([]);
  });

  it('los planes piden uno, dos o tres hijos', () => {
    expect(planChildSlots(COLONIA_PLAN_KEYS.cuota)).toBe(1);
    expect(planChildSlots(COLONIA_PLAN_KEYS.temporada)).toBe(1);
    expect(planChildSlots(COLONIA_PLAN_KEYS.hermano_4)).toBe(1);
    expect(planChildSlots(COLONIA_PLAN_KEYS.promo_2)).toBe(2);
    expect(planChildSlots(COLONIA_PLAN_KEYS.promo_3)).toBe(3);
  });
});

describe('administración Colonia — cuenta y hojas', () => {
  const rows = buildColoniaAccountRows({
    enrollments: roster,
    charges: [
      { enrollment_id: 'e1', concept: 'colonia_cuota', amount: 150000, status: 'posted' },
      { enrollment_id: 'e2', concept: 'colonia_temporada', amount: 390000, status: 'posted' },
      { enrollment_id: 'e4', concept: 'colonia_promocion', amount: 280000, status: 'posted' },
      { enrollment_id: 'e5', concept: 'colonia_cuota', amount: 150000, status: 'posted' },
    ],
    payments: [
      { enrollment_id: 'e2', amount: 390000, status: 'confirmed' },
      { enrollment_id: 'e1', amount: 150000, status: 'confirmed' },
      { enrollment_id: 'e1', amount: 10000, status: 'pending' },
      { enrollment_id: 'e5', amount: 150000, status: 'confirmed' },
    ],
    tariffs: COLONIA_OFFICIAL_TARIFFS_2026_2027,
    today: new Date(2026, 10, 24),
  });

  it('arma la cola de pagos por comprobar y deja Mercado Pago aparte', () => {
    const queue = coloniaPaymentsToComplete([
      {
        id: 'p-nuevo',
        enrollment_id: 'e1',
        amount: 10000,
        status: 'pending',
        method: 'transferencia',
        external_reference: 'TR-9',
        created_at: '2026-12-01T12:00:00',
      },
      {
        id: 'p-viejo',
        enrollment_id: 'e2',
        amount: 50000,
        status: 'pending',
        method: 'debito',
        created_at: '2026-11-30T10:00:00',
      },
      { id: 'p-ok', enrollment_id: 'e1', amount: 150000, status: 'confirmed', method: 'efectivo' },
      { id: 'p-mp', enrollment_id: 'e2', amount: 8000, status: 'pending', method: 'mercadopago', created_at: '2026-12-02' },
      { enrollment_id: 'e1', amount: 1, status: 'pending', method: 'efectivo' },
    ], roster);
    expect(queue.map((row) => row.id)).toEqual(['p-viejo', 'p-nuevo', 'p-mp']);
    expect(queue[0]).toMatchObject({
      studentName: 'Bruno Díaz',
      canComplete: true,
      amount: 50000,
      method: 'debito',
    });
    expect(queue[1]).toMatchObject({
      studentName: 'Ana López',
      reference: 'TR-9',
      canComplete: true,
    });
    expect(queue[2].canComplete).toBe(false);
  });

  it('separa falta, pago por confirmar, próximo mes y pagó', () => {
    const byId = Object.fromEntries(rows.map((row) => [row.enrollment.id, row.status]));
    expect(byId.e1).toBe('pendiente');
    expect(byId.e2).toBe('pago');
    expect(byId.e3).toBeUndefined();
    expect(byId.e4).toBe('falta');
    expect(byId.e5).toBe('proximo');
  });

  it('las hojas de cuenta filtran sin perder a nadie en Todos', () => {
    expect(COLONIA_ACCOUNT_SHEETS.map((sheet) => sheet.key)).toEqual(['falta', 'proximo', 'pagaron', 'todos']);
    const falta = rows.filter((row) => coloniaAccountOnSheet(row, 'falta'));
    expect(falta.map((row) => row.enrollment.id).sort()).toEqual(['e1', 'e4']);
    expect(rows.filter((row) => coloniaAccountOnSheet(row, 'pagaron')).map((row) => row.enrollment.id)).toEqual(['e2']);
    expect(rows.filter((row) => coloniaAccountOnSheet(row, 'proximo')).map((row) => row.enrollment.id)).toEqual(['e5']);
    expect(rows.filter((row) => coloniaAccountOnSheet(row, 'todos'))).toHaveLength(rows.length);
  });

  it('la fila de Excel nombra el estado y no mezcla la cuota social', () => {
    const ana = rows.find((row) => row.enrollment.id === 'e1');
    const cells = coloniaAccountCells(ana);
    expect(cells[0]).toBe('Ana López');
    expect(cells[13]).toBe('Pago por confirmar');
    expect(COLONIA_ACCOUNT_HEADERS).toContain('Falta');
    expect(COLONIA_ACCOUNT_HEADERS).not.toContain('Cuota social');
    expect(coloniaAccountStatus({ status: 'proximo' })).toBe('Próximo mes');
  });

  it('el aviso de WhatsApp, MD y mail habla de Colonia y no de la cuota social', () => {
    const text = coloniaReminderCopy({
      name: 'Ana López',
      amountLabel: '$ 150.000',
      nextLabel: 'diciembre',
      status: 'falta',
    });
    expect(text).toContain('cuenta de Colonia');
    expect(text).toContain('aparte de la cuota social');
    expect(text).toContain('Ana López');
    const next = coloniaReminderCopy({
      name: 'Ana López',
      amountLabel: '$ 150.000',
      nextLabel: 'diciembre',
      status: 'proximo',
    });
    expect(next).toContain('diciembre');
  });

  it('la temporada saldada no anuncia el mes que viene', () => {
    const bruno = rows.find((row) => row.enrollment.id === 'e2');
    expect(bruno.nextAmount).toBe(0);
    expect(bruno.owed).toBe(0);
  });

  it('la hoja Próximo mes lleva el importe de la cuota ya saldada', () => {
    const elena = rows.find((row) => row.enrollment.id === 'e5');
    const cells = coloniaAccountCells(elena);
    expect(cells[11].toLowerCase()).toContain('diciembre');
    expect(cells[12]).toBe(150000);
    expect(cells[13]).toBe('Próximo mes');
  });
});

describe('administración Colonia — cuenta por mes', () => {
  const season = COLONIA_SEASON_2026_2027;
  const enrollments = [
    {
      id: 'mes',
      status: 'confirmada',
      plan_key: 'cuota',
      student: { full_name: 'Ana López', member_kind: 'socio' },
    },
    {
      id: 'temp',
      status: 'confirmada',
      plan_key: 'temporada',
      student: { full_name: 'Bruno Díaz', member_kind: 'socio' },
    },
    {
      id: 'herm',
      status: 'confirmada',
      plan_key: 'hermano_4',
      student: { full_name: 'Cami Ruiz', member_kind: 'socio' },
    },
  ];

  it('las mensualidades de verano van de diciembre a febrero', () => {
    expect(coloniaAccountMonths(season, new Date(2026, 10, 24)).map((month) => month.key))
      .toEqual(['2026-12', '2027-01', '2027-02']);
  });

  it('un pago anticipado cubre diciembre y no genera una cuota de noviembre', () => {
    const shared = {
      enrollments,
      charges: [
        { enrollment_id: 'temp', amount: 440000, status: 'posted', created_at: '2026-12-02' },
        { enrollment_id: 'herm', amount: 410000, status: 'posted', created_at: '2026-11-24' },
      ],
      payments: [{ enrollment_id: 'mes', amount: 200000, status: 'confirmed', confirmed_at: '2026-12-05' }],
      tariffs: COLONIA_OFFICIAL_TARIFFS_2026_2027,
      season,
    };
    const november = buildColoniaMonthRows({ ...shared, monthKey: '2026-11', today: new Date(2026, 11, 15) });
    const december = buildColoniaMonthRows({ ...shared, monthKey: '2026-12', today: new Date(2026, 11, 15) });
    const january = buildColoniaMonthRows({ ...shared, monthKey: '2027-01', today: new Date(2026, 11, 15) });
    const anaNov = november.find((row) => row.enrollment.id === 'mes');
    const anaDec = december.find((row) => row.enrollment.id === 'mes');
    const anaJan = january.find((row) => row.enrollment.id === 'mes');
    expect(anaNov).toBeUndefined();
    expect(anaDec).toMatchObject({ status: 'pago', owed: 0, summary: { totalCollected: 200000 } });
    expect(anaJan).toMatchObject({ status: 'proximo', owed: 0, nextAmount: 150000 });
    expect(december.map((row) => row.enrollment.id)).toContain('temp');
    expect(january.map((row) => row.enrollment.id)).not.toContain('temp');
    expect(november).toEqual([]);
    expect(december.find((row) => row.enrollment.id === 'herm')).toMatchObject({ status: 'falta', owed: 410000 });
  });

  it('la cuota de cada mes entra en la cuenta y no se suma dos veces en el mismo mes', () => {
    const charges = [
      { concept: 'colonia_inscripcion', amount: 50000, status: 'posted', created_at: '2026-11-30' },
      { concept: 'colonia_cuota', amount: 180000, status: 'posted', created_at: '2026-11-30', note: 'Plan cuota' },
      { concept: 'colonia_cuota', amount: 180000, status: 'posted', created_at: '2026-12-01', note: 'Cuota 2026-12' },
    ];
    expect(coloniaMissingCuotaMonths({
      charges,
      season,
      today: new Date(2026, 11, 1),
    })).toEqual([]);
    expect(coloniaMissingCuotaMonths({
      charges: charges.slice(0, 2),
      season,
      today: new Date(2026, 11, 1),
    })).toEqual([]);
    const december = buildColoniaMonthRows({
      enrollments: [{
        id: 'mes',
        status: 'confirmada',
        plan_key: 'cuota',
        student: { full_name: 'Iola', member_kind: 'no_socio' },
      }],
      charges: [charges[0],charges[2]].map((row) => ({ ...row, enrollment_id: 'mes' })),
      payments: [{ enrollment_id: 'mes', amount: 230000, status: 'confirmed' }],
      tariffs: COLONIA_OFFICIAL_TARIFFS_2026_2027,
      season,
      monthKey: '2026-12',
      today: new Date(2026, 11, 1),
    });
    expect(december[0]).toMatchObject({ status: 'pago', owed: 0, summary:{totalCollected:230000} });
  });

  it('el segundo hermano no repite el plan y un pago pendiente no se da por cobrado', () => {
    const shared = {
      enrollments: [
        {
          id: 'mayor',
          status: 'confirmada',
          plan_key: 'promo_2',
          student: { full_name: 'Mayor', member_kind: 'socio' },
        },
        {
          id: 'menor',
          status: 'confirmada',
          plan_key: 'promo_2',
          student: { full_name: 'Menor', member_kind: 'no_socio' },
        },
      ],
      charges: [
        { enrollment_id: 'mayor', concept: 'colonia_inscripcion', amount: 50000, status: 'posted', created_at: '2026-11-24' },
        { enrollment_id: 'mayor', concept: 'colonia_promocion', amount: 280000, status: 'posted', created_at: '2026-11-24' },
        { enrollment_id: 'menor', concept: 'colonia_inscripcion', amount: 50000, status: 'posted', created_at: '2026-11-24' },
        { enrollment_id: 'menor', concept: 'colonia_cuota', amount: 180000, status: 'void', created_at: '2026-11-24' },
      ],
      payments: [
        { enrollment_id: 'mayor', amount: 330000, status: 'confirmed' },
        { enrollment_id: 'mayor', amount: 10000, status: 'pending' },
      ],
      tariffs: COLONIA_OFFICIAL_TARIFFS_2026_2027,
      periodicity: 'monthly',
      season,
      today: new Date(2026, 10, 24),
    };
    const november = buildColoniaMonthRows({ ...shared, monthKey: '2026-11' });
    const december = buildColoniaMonthRows({ ...shared, monthKey: '2026-12' });
    expect(november).toEqual([]);
    expect(december.find((row) => row.enrollment.id === 'mayor')).toMatchObject({
      status: 'pendiente', owed: 0, summary:{totalCollected:330000},
    });
    expect(december.find((row) => row.enrollment.id === 'menor')).toMatchObject({status:'falta',owed:50000});
  });
});

describe('administración Colonia — reportes', () => {
  it('cada hoja recorta el padrón de inscriptos', () => {
    expect(COLONIA_REPORT_SHEETS).toHaveLength(10);
    expect(coloniaReportRows(roster, 'admin').map((row) => row.id)).toEqual(['e1', 'e4']);
    expect(coloniaReportRows(roster, 'portal').map((row) => row.id)).toEqual(['e2', 'e5']);
    expect(coloniaReportRows(roster, 'externas').map((row) => row.id)).toEqual([]);
    expect(coloniaReportRows(roster, 'pendientes').map((row) => row.id).sort()).toEqual(['e2', 'e4']);
    expect(coloniaReportRows(roster, 'confirmadas').map((row) => row.id)).toEqual(['e1', 'e5']);
    expect(coloniaReportRows(roster, 'canceladas').map((row) => row.id)).toEqual(['e3']);
    expect(coloniaReportRows(roster, 'no_socios').map((row) => row.id)).toEqual([]);
    expect(coloniaReportRows(roster, 'socios')).toHaveLength(4);
    expect(coloniaReportRows(roster, 'resumen')).toHaveLength(4);
    expect(coloniaReportRows(roster, 'inscriptos').map((row) => row.id)).not.toContain('e3');
    expect(coloniaReportRows(roster, 'inscriptos')).toHaveLength(4);
  });

  it('la celda de reporte distingue socio y no socio', () => {
    const cells = coloniaReportCells(roster[2]);
    expect(cells[0]).toBe('Cami Ruiz');
    expect(cells[1]).toBe('No socio');
    expect(cells[6]).toBe('external');
    expect(COLONIA_REPORT_HEADERS[0]).toBe('Alumno');
  });

  it('el CSV de inscriptos sale en español', () => {
    const csv = buildColoniaEnrollmentsCsv(roster);
    expect(csv.split('\n')[0]).toContain('alumno');
    expect(csv).toContain('Ana López');
    expect(csv).toContain('no_socio');
  });
});

describe('administración Colonia — inscripción y cobro', () => {
  const season = {
    enrollmentOpensOn: '2026-11-01',
    enrollmentClosesOn: '2026-12-20',
    activitiesStartOn: '2026-12-14',
    ageMin: 3,
    ageMax: 15,
  };

  it('la inscripción de secretaría exige alumno, edad y responsable', () => {
    const bad = validateEnrollmentDraft({
      student: { fullName: '', birthDate: '2025-01-01' },
      guardian: {},
      season,
      todayIso: '2026-11-24',
    });
    expect(bad.ok).toBe(false);
    const ok = validateEnrollmentDraft({
      student: {
        fullName: 'Ana López',
        birthDate: '2016-04-01',
        documentNumber: '30111222',
        memberKind: 'socio',
        memberNumber: '10632',
      },
      guardian: { fullName: 'Marta López', phone: '2644111222' },
      planKey: 'cuota',
      season,
      todayIso: '2026-11-24',
    });
    expect(ok.ok).toBe(true);
  });

  it('la promo de hermanos publicada se cobra sin leyenda de periodicidad', () => {
    const promo = evaluatePromotionCharge({
      planKey: 'promo_2',
      season: { promotionPeriodicity: null },
      siblingCount: 2,
      memberKinds: ['socio', 'socio'],
    });
    expect(promo.ok).toBe(true);
    expect(promo.errors.some((error) => error.code === 'promo_periodicity_undefined')).toBe(false);
  });

  it('los medios de caja confirman y Mercado Pago sigue bloqueado', () => {
    expect(initialPaymentStatus('efectivo')).toBe('confirmed');
    expect(validateColoniaPaymentInput({
      method: 'efectivo',
      amount: 50000,
      enrollmentId: 'e1',
    }).ok).toBe(true);
    for (const method of ['tarjeta', 'pos']) {
      expect(initialPaymentStatus(method, { operatorConfirmed: true })).toBe('confirmed');
      expect(validateColoniaPaymentInput({
        method,
        amount: 50000,
        enrollmentId: 'e1',
        operatorConfirmed: true,
      }).ok).toBe(true);
    }
    const debit = validateColoniaPaymentInput({
      method: 'debito',
      amount: 50000,
      enrollmentId: 'e1',
      externalReference: 'DB-1',
      bankId: 'macro',
    });
    expect(debit.ok).toBe(true);
    expect(debit.status).toBe('confirmed');
    const transfer = validateColoniaPaymentInput({
      method: 'transferencia',
      amount: 50000,
      enrollmentId: 'e1',
      externalReference: 'TR-1',
    });
    expect(transfer.ok).toBe(true);
    expect(transfer.status).toBe('confirmed');
    expect(coloniaSettlementAccount('efectivo')).toBe('Caja General');
    expect(coloniaSettlementAccount('tarjeta')).toBe('Tarjetas a cobrar');
    expect(coloniaSettlementAccount('pos')).toBe('Tarjetas a cobrar');
    expect(coloniaSettlementAccount('transferencia', 'macro')).toBe('Banco Macro');
    expect(coloniaSettlementAccount('debito', 'mercadopago')).toBe('Mercado Pago');
    expect(coloniaSettlementAccount('mercadopago')).toBe('Mercado Pago');
    const mp = validateColoniaPaymentInput({
      method: 'mercadopago',
      amount: 50000,
      enrollmentId: 'e1',
    });
    expect(mp.ok).toBe(false);
    expect(mp.errors[0].code).toBe('mp_adapter_pending');
    expect(coloniaEnrollPayReady({ method: 'efectivo', amount: 200000 }).status).toBe('confirmed');
    expect(coloniaEnrollPayReady({ method: 'tarjeta', amount: 200000 }).ok).toBe(false);
    expect(coloniaEnrollPayReady({ method: 'tarjeta', amount: 200000, operatorConfirmed: true }).ok).toBe(true);
    expect(coloniaEnrollPayReady({ method: 'transferencia', amount: 200000, externalReference: 'TR-9' }).status).toBe('confirmed');
    expect(coloniaEnrollPayReady({ method: 'debito', amount: 200000 }).ok).toBe(false);
    expect(coloniaEnrollPayReady({ method: 'debito', amount: 200000, externalReference: 'DB-9' }).status).toBe('confirmed');
    expect(coloniaEnrollPayReady({ method: 'mercadopago', amount: 200000 }).ok).toBe(false);
    expect(coloniaEnrollPayReady({ method: 'mercadopago', amount: 200000, mpApproved: true }).ok).toBe(true);
    expect(coloniaMpPayable(200000, 50000)).toBe(150000);
    expect(coloniaMpPayable(10000, 10000)).toBe(0);
  });

  it('el cargo y el recibo viven en la cuenta de Colonia', () => {
    const charge = buildColoniaCharge({
      enrollmentId: 'e1',
      concept: 'colonia_inscripcion',
      amount: 50000,
    });
    expect(charge.concept).toBe('colonia_inscripcion');
    expect(charge.amount).toBe(50000);
    const receipt = buildColoniaReceipt({
      payment: { status: 'confirmed', amount: 50000, method: 'efectivo' },
      student: { full_name: 'Ana López' },
    });
    expect(receipt.conceptLabel).toBe('Colonia de Verano');
    expect(receipt.fiscalClaim).toBe(false);
    expect(buildColoniaReceipt({ payment: { status: 'pending', amount: 50000 } })).toBeNull();
    const summary = summarizeColoniaAccount({
      charges: [charge],
      payments: [{ amount: 20000, status: 'confirmed' }],
    });
    expect(summary.balanceDue).toBe(30000);
    expect(summary.inscriptionOpen).toBe(30000);
    expect(summary.planOpen).toBe(0);
    expect(() => assertColoniaFinanceIsolation({ affectsMemberOutstandingBalance: true })).toThrow(/outstanding_balance/i);
  });

  it('inscripción y mes se pueden cobrar por separado sobre la misma cuenta', () => {
    const charges = [
      { concept: 'colonia_inscripcion', amount: 50000, status: 'posted' },
      { concept: 'colonia_cuota', amount: 180000, status: 'posted' },
    ];
    const none = coloniaCollectableScopes({ charges, payments: [] });
    expect(none.inscriptionOpen).toBe(50000);
    expect(none.planOpen).toBe(180000);
    expect(none.totalOpen).toBe(230000);
    expect(coloniaAmountForPayScope('inscripcion', { inscriptionAmount: 50000, planAmount: 180000 })).toBe(50000);
    expect(coloniaAmountForPayScope('plan', { inscriptionAmount: 50000, planAmount: 180000 })).toBe(180000);
    expect(coloniaAmountForPayScope('todo', { inscriptionAmount: 50000, planAmount: 180000 })).toBe(230000);

    const afterInscription = coloniaCollectableScopes({
      charges,
      payments: [{ amount: 50000, status: 'confirmed' }],
    });
    expect(afterInscription.inscriptionOpen).toBe(0);
    expect(afterInscription.planOpen).toBe(180000);
    expect(afterInscription.totalOpen).toBe(180000);

    const settled = coloniaCollectableScopes({
      charges,
      payments: [
        { amount: 50000, status: 'confirmed' },
        { amount: 180000, status: 'confirmed' },
      ],
    });
    expect(settled.totalOpen).toBe(0);
    expect(settled.canPayAll).toBe(false);
  });

  it('un cobro de mes no cancela la inscripción, y el interés no paga capital', () => {
    const charges = [
      { concept: 'colonia_inscripcion', amount: 50000, status: 'posted' },
      { concept: 'colonia_cuota', amount: 180000, status: 'posted' },
      { concept: 'colonia_interes', amount: 27000, status: 'posted' },
    ];
    const month = coloniaCollectableScopes({
      charges,
      payments: [{
        amount: 207000,
        status: 'confirmed',
        meta: { interestAmount: 27000, appliesTo: coloniaConceptsForScope('plan', { interest: 27000 }) },
      }],
    });
    expect(month.inscriptionOpen).toBe(50000);
    expect(month.planOpen).toBe(0);
    expect(coloniaConceptsForScope('inscripcion')).toEqual(['colonia_inscripcion']);
    expect(coloniaConceptsForScope('todo')).toBeNull();
    expect(coloniaSearchPattern('Díaz')).toBe('%d__z%');
  });

  it('el borrador de pago no acepta un medio ajeno', () => {
    expect(() => buildColoniaPaymentDraft({
      method: 'mixto',
      amount: 1000,
      enrollmentId: 'e1',
    })).toThrow(/no habilitado/i);
  });

  it('cobranzas salió del menú y configuración vive en el sistema', () => {
    expect(COLONIA_SECTIONS.map((item) => item.key)).not.toContain('cobranzas');
    expect(COLONIA_SECTIONS.map((item) => item.key)).not.toContain('configuracion');
    expect(COLONIA_SECTIONS[0].key).toBe('hoy');
    expect(COLONIA_SECTIONS.at(-1).key).toBe('resumen');
    expect(COLONIA_SECTIONS.some((item) => item.key === 'cuenta')).toBe(true);
  });

  it('el día de hoy cuenta presentes, retiro y remeras sin mezclar cancelados', () => {
    expect(coloniaDayHeading('2026-11-25')).toBe('miércoles 25 de noviembre');
    expect(coloniaPickup({ authorized_pickup: 'Abuela', phone: '2644001122' })).toEqual({
      who: 'Abuela',
      phone: '2644001122',
    });
    expect(coloniaHasAllergy('  maní ')).toBe(true);
    expect(coloniaHasAllergy('   ')).toBe(false);
    expect(coloniaShirtTally([
      { status: 'confirmada', student: { shirt_size: 'm' } },
      { status: 'confirmada', student: { shirtSize: '10' } },
      { status: 'confirmada', student: { shirt_size: '10' } },
      { status: 'confirmada', student: { shirt_size: '' } },
      { status: 'cancelada', student: { shirt_size: '10' } },
    ])).toEqual([
      { size: '10', count: 2, missing: false },
      { size: 'M', count: 1, missing: false },
      { size: 'Sin talle', count: 1, missing: true },
    ]);
  });

  it('las tarifas de socio y no socio no se cruzan', () => {
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'socio', 'cuota')).toBe(150000);
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'no_socio', 'cuota')).toBe(180000);
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'socio', 'temporada')).toBe(390000);
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'no_socio', 'promo_3')).toBe(500000);
  });

  it('la ficha también encuentra al responsable y ignora un acento', () => {
    expect(roster.filter((row) => enrollmentMatchesRoster(row, 'marta')).map((row) => row.id)).toEqual(['e1']);
    expect(roster.filter((row) => enrollmentMatchesRoster(row, 'Díaz')).map((row) => row.id)).toEqual(['e2']);
  });

  it('si ningún chico entra en edad, el grupo igual deja elegir al resto', () => {
    const anchor = { memberId: '100', meta: { familyPrincipalNumber: '100' } };
    const list = [
      anchor,
      { memberId: '201', meta: { familyPrincipalNumber: '100' }, birthDate: '1988-01-01' },
    ];
    expect(householdKids(list, anchor, '2026-12-14').map((row) => row.memberId)).toEqual(['201']);
  });

  it('la edad de Colonia incluye los 3 y los 15 y deja afuera los 2 y los 16', () => {
    const bounds = { activitiesStartOn: '2026-12-14', ageMin: 3, ageMax: 15 };
    expect(validateColoniaAge('2023-12-14', bounds).ok).toBe(true);
    expect(validateColoniaAge('2011-12-14', bounds).ok).toBe(true);
    expect(validateColoniaAge('2024-12-15', bounds).ok).toBe(false);
    expect(validateColoniaAge('2010-12-13', bounds).ok).toBe(false);
  });

  it('no se inscribe dos veces al mismo DNI ni fuera de la ventana', () => {
    const again = validateEnrollmentDraft({
      student: {
        fullName: 'Ana López',
        birthDate: '2016-04-01',
        documentNumber: '30111222',
        memberKind: 'socio',
        memberNumber: '10632',
      },
      guardian: { fullName: 'Marta López', phone: '2644111222' },
      planKey: 'cuota',
      season,
      todayIso: '2026-11-24',
      existingKeys: [enrollmentIdentityKey({ fullName: 'Ana López', documentNumber: '30111222', birthDate: '2016-04-01' })],
    });
    expect(again.ok).toBe(false);
    expect(again.errors.some((error) => error.code === 'duplicate_enrollment')).toBe(true);
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberNumber: '101', familyPrincipalNumber: '100' },
      { fullName: 'Bruno', memberNumber: '102', familyPrincipalNumber: '200' },
    ])).toMatch(/mismo grupo familiar/);
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberNumber: '101', familyPrincipalNumber: '100' },
      { fullName: 'Externo' },
    ])).toMatch(/socio y un no socio/);
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberNumber: '101', familyPrincipalNumber: '100' },
      { fullName: 'Bruno', memberNumber: '102', familyPrincipalNumber: '100' },
    ])).toBe('');
    const late = validateEnrollmentDraft({
      student: {
        fullName: 'Ana López',
        birthDate: '2016-04-01',
        documentNumber: '30111222',
        memberKind: 'socio',
        memberNumber: '10632',
      },
      guardian: { fullName: 'Marta López', phone: '2644111222' },
      planKey: 'cuota',
      season,
      todayIso: '2026-12-21',
    });
    expect(late.errors.some((error) => error.code === 'outside_enrollment_window')).toBe(true);
  });

  it('no exige hogar del padrón a no socios con números o vínculos antiguos', () => {
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberKind: 'no_socio', memberNumber: '101', familyPrincipalNumber: '100' },
      { full_name: 'Bruno', member_kind: 'no_socio', member_number: '202', family_principal: '200' },
    ])).toBe('');
  });

  it('los hijos adicionales heredan No socio aunque quede una referencia de padrón', () => {
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberKind: 'no_socio' },
      { fullName: 'Bruno', memberNumber: '202', familyPrincipalNumber: '200' },
    ], 'no_socio')).toBe('');
  });

  it('conserva las guardas de hogares socios y de condiciones realmente distintas', () => {
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberKind: 'socio', memberNumber: '101', familyPrincipalNumber: '100' },
      { fullName: 'Bruno', memberKind: 'socio', memberNumber: '202', familyPrincipalNumber: '200' },
    ])).toMatch(/mismo grupo familiar/);
    expect(coloniaGroupChargeProblem([
      { fullName: 'Ana', memberKind: 'socio', memberNumber: '101', familyPrincipalNumber: '100' },
      { fullName: 'Bruno', memberKind: 'no_socio', memberNumber: '102', familyPrincipalNumber: '100' },
    ], 'no_socio')).toMatch(/socio y un no socio/);
  });

  it('tarjeta sin confirmar y transferencia sin referencia no se acreditan', () => {
    expect(validateColoniaPaymentInput({
      method: 'tarjeta',
      amount: 50000,
      enrollmentId: 'e1',
    }).errors.some((error) => error.code === 'card_confirmation_required')).toBe(true);
    expect(validateColoniaPaymentInput({
      method: 'transferencia',
      amount: 50000,
      enrollmentId: 'e1',
    }).errors.some((error) => error.code === 'transfer_reference_required')).toBe(true);
    expect(validateColoniaPaymentInput({
      method: 'efectivo',
      amount: 0,
      enrollmentId: 'e1',
    }).ok).toBe(false);
  });

  it('un cargo anulado no suma y un cargo negativo no existe', () => {
    const summary = summarizeColoniaAccount({
      charges: [
        { amount: 50000, status: 'posted' },
        { amount: 99999, status: 'void' },
      ],
      payments: [],
    });
    expect(summary.totalContracted).toBe(50000);
    expect(() => buildColoniaCharge({
      enrollmentId: 'e1',
      concept: 'colonia_inscripcion',
      amount: -1,
    })).toThrow(/negativo/i);
  });

  it('el cuarto hermano exige cuatro integrantes y no inventa cuota', () => {
    const promo = evaluatePromotionCharge({
      planKey: 'hermano_4',
      season: { promotionPeriodicity: 'season' },
      siblingCount: 4,
      memberKinds: ['socio', 'socio', 'socio', 'socio'],
    });
    expect(promo.ok).toBe(true);
    expect(promo.warnings.some((warning) => warning.code === 'fourth_sibling_inscription_only')).toBe(true);
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'socio', 'hermano_4')).toBe(0);
    expect(planAmountFor(COLONIA_OFFICIAL_TARIFFS_2026_2027, 'no_socio', 'hermano_4')).toBe(0);
  });

  it('el comprobante desde ficha junta inscripción + mes con el pago acreditado', () => {
    const receipt = buildColoniaPaidReceiptFromEnrollment({
      enrollment: {
        id: 'enr-1',
        plan_key: 'cuota',
        student: {
          full_name: 'Emilia Daher Ferrero',
          member_kind: 'socio',
          member_number: '10146',
        },
        guardian: {
          full_name: 'Cristian Sergio Bonilla',
          phone: '2646602683',
        },
      },
      charges: [
        { enrollment_id: 'enr-1', concept: 'colonia_inscripcion', amount: 50000, status: 'posted' },
        { enrollment_id: 'enr-1', concept: 'colonia_cuota', amount: 150000, status: 'posted' },
      ],
      payments: [
        {
          enrollment_id: 'enr-1',
          amount: 200000,
          status: 'confirmed',
          method: 'tarjeta',
          confirmed_at: '2026-11-25T12:00:00.000Z',
        },
      ],
      socioName: 'Cristian Sergio Bonilla',
      socioNumber: '10146',
    });
    expect(receipt.socioName).toBe('Cristian Sergio Bonilla');
    expect(receipt.lines.map((line) => [line.concept, line.amount])).toEqual([
      ['Inscripción', 50000],
      ['Cuota Colonia', 150000],
    ]);
    expect(receipt.total).toBe(200000);
    expect(receipt.paymentLabel).toBe('Acreditado');
    expect(buildColoniaPaidReceiptFromEnrollment({
      enrollment: { id: 'enr-2', plan_key: 'cuota', student: { full_name: 'X' } },
      payments: [{ enrollment_id: 'enr-2', status: 'pending', amount: 1 }],
    })).toBeNull();
  });

  it('el comprobante de inscripción detalla alumno, titular, mes, promo e importe', () => {
    const receipt = buildColoniaEnrollmentReceipt({
      pupils: [{ fullName: 'Emilia Daher Ferrero' }],
      planKey: 'cuota',
      memberKind: 'socio',
      inscriptionAmount: 50000,
      planAmount: 150000,
      socioName: 'Cristian Sergio Bonilla',
      socioNumber: '10146',
      method: 'tarjeta',
      paymentStatus: 'confirmed',
      when: new Date(2026, 10, 25),
    });
    expect(receipt.concept).toBe('Colonia de Verano');
    expect(receipt.alumnos).toEqual(['Emilia Daher Ferrero']);
    expect(receipt.socioName).toBe('Cristian Sergio Bonilla');
    expect(receipt.socioNumber).toBe('10146');
    expect(receipt.month).toBe('Diciembre de 2026');
    expect(receipt.promoLabel).toBe('No');
    expect(receipt.method).toBe('Pago POS');
    expect(receipt.lines.map((line) => [line.concept, line.alumno, line.amount])).toEqual([
      ['Inscripción', 'Emilia Daher Ferrero', 50000],
      ['Cuota Colonia', 'Emilia Daher Ferrero', 150000],
    ]);
    expect(receipt.total).toBe(200000);

    const promo = buildColoniaEnrollmentReceipt({
      pupils: [{ fullName: 'Cuarto' }],
      planKey: 'hermano_4',
      inscriptionAmount: 50000,
      planAmount: 410000,
      socioName: 'Titular',
      socioNumber: '010146',
      method: 'efectivo',
      when: new Date(2026, 10, 25),
    });
    expect(promo.promo).toBe(true);
    expect(promo.promoLabel).toBe('Sí · 4º hermano · solo inscripción');
    expect(promo.month).toBe('Temporada 2026/2027');
    expect(promo.socioNumber).toBe('10146');
    expect(promo.lines.map((line) => [line.concept, line.amount])).toEqual([
      ['Inscripción', 50000],
    ]);
    expect(promo.total).toBe(50000);

    const externo = buildColoniaEnrollmentReceipt({
      pupils: [{ fullName: 'Rodriguez Gaspar Leon' }],
      planKey: 'cuota',
      memberKind: 'no_socio',
      inscriptionAmount: 50000,
      planAmount: 180000,
      socioName: 'Rodriguez Yamila',
      socioNumber: '',
      method: 'debito',
      paymentStatus: 'confirmed',
      when: new Date(2026, 10, 25),
    });
    expect(externo.responsibleLabel).toBe('Responsable');
    expect(externo.socioKind).toBe('No socio');
    expect(externo.isSocio).toBe(false);
    expect(externo.socioNumber).toBe('');
  });

  it('el mes que viene se nombra en español', () => {
    expect(coloniaNextMonthLabel(new Date(2026, 10, 24)).toLowerCase()).toContain('diciembre');
    expect(coloniaNextMonthLabel(new Date(2026, 11, 1)).toLowerCase()).toContain('enero');
  });
});

describe('Pago POS de Colonia', () => {
  const plans = [{
    id: 'visa-3-club',
    label: 'Visa 3 cuotas',
    cardBrand: 'Visa',
    installments: 3,
    active: true,
    financingMode: 'club_keeps',
    financingPercent: 10,
    allowOperatorOverride: true,
  }];

  it('la modalidad A suma la financiación al cupón y pide confirmación', () => {
    const pending = quoteColoniaPos({
      amount: 200000,
      plans,
      planId: 'visa-3-club',
      confirmed: false,
    });
    expect(pending.ok).toBe(false);
    expect(pending.quote.financingAmount).toBe(20000);
    expect(pending.quote.voucherTotal).toBe(220000);
    expect(pending.quote.mode).toBe('club_keeps');
    const ready = quoteColoniaPos({
      amount: 200000,
      plans,
      planId: 'visa-3-club',
      confirmed: true,
    });
    expect(ready.ok).toBe(true);
    expect(ready.meta.baseAmount).toBe(200000);
    expect(ready.meta.financingAmount).toBe(20000);
  });

  it('reparte la financiación entre los alumnos del mismo cupón', () => {
    const ready = quoteColoniaPos({
      amount: 200000,
      plans,
      planId: 'visa-3-club',
      confirmed: true,
    });
    const parts = splitColoniaPosMeta(ready.meta, [150000, 50000]);
    expect(parts.map((row) => row.financingAmount)).toEqual([15000, 5000]);
    expect(parts.map((row) => row.voucherTotal)).toEqual([165000, 55000]);
    expect(parts.reduce((sum, row) => sum + row.baseAmount, 0)).toBe(200000);
  });
});

describe('Colonia: comprobante por operación y destino real',()=>{
  const enrollment={id:'e',plan_key:'cuota',student:{full_name:'Alumno',member_kind:'socio'}};
  const charges=[
    {id:'i',enrollment_id:'e',concept:'colonia_inscripcion',amount:50000,created_at:'2026-11-26'},
    {id:'n',enrollment_id:'e',concept:'colonia_cuota',amount:150000,created_at:'2026-11-26'},
    {id:'d',enrollment_id:'e',concept:'colonia_cuota',amount:150000,created_at:'2026-12-10',note:'Cuota 2026-12'},
  ];
  const payments=[
    {id:'a',enrollment_id:'e',status:'confirmed',amount:50000,method:'transferencia',created_at:'2026-11-26T15:00:00Z'},
    {id:'b',enrollment_id:'e',status:'confirmed',amount:150000,method:'efectivo',created_at:'2026-12-10T14:16:09Z',meta:{appliesTo:['colonia_cuota']}},
    {id:'c',enrollment_id:'e',status:'confirmed',amount:150000,method:'transferencia',created_at:'2026-12-10T15:58:23Z',external_reference:'REF-PRUEBA'},
  ];
  it('el último comprobante no suma los otros pagos ni cambia su medio',()=>{
    const receipt=buildColoniaPaidReceiptFromEnrollment({enrollment,charges,payments});
    expect(receipt.total).toBe(150000);
    expect(receipt.methodKey).toBe('transferencia');
    expect(receipt.reference).toBe('REF-PRUEBA');
    expect(receipt.lines.map(l=>[l.amount,l.mes])).toEqual([[150000,'Diciembre de 2026']]);
    expect(buildColoniaPaidReceiptFromEnrollment({enrollment,charges,payments,paymentId:'b'})).toMatchObject({total:150000,methodKey:'efectivo'});
    expect(buildColoniaPaidReceiptFromEnrollment({enrollment,charges,payments,paymentId:'a'}).total).toBe(50000);
  });
  it('no inventa importes cuando el detalle de los cargos falta',()=>{
    expect(buildColoniaPaidReceiptFromEnrollment({enrollment,charges:[],payments,paymentId:'c'})).toMatchObject({total:150000,lines:[{concept:'Pago Colonia',amount:150000}]});
  });
  it('un pago con destino cuota no salda una inscripción pendiente',()=>{
    const rows=buildColoniaMonthRows({enrollments:[enrollment],charges:[charges[0],charges[2]],payments:[payments[1]],monthKey:'2026-12',
      season:{activities_start_on:'2026-11-30',activities_end_on:'2027-02-28'},today:new Date('2026-12-10T12:00:00-03:00')});
    expect(rows[0].summary).toMatchObject({totalCollected:150000,balanceDue:50000});
  });
  it('preserva el comprobante del anticipo y no anuncia otra cuota ya cubierta',()=>{
    const corrected=[charges[0],{...charges[2]}];
    const fixedPayments=[payments[0],payments[1],{...payments[2],meta:{appliesTo:['colonia_cuota'],coloniaAdvanceCorrection:{amount:150000}}}];
    const season={code:'2026-2027',activities_start_on:'2026-11-30',activities_end_on:'2027-02-28'};
    const now=new Date('2026-12-10T12:00:00-03:00');
    expect(summarizeColoniaAccount({charges:corrected,payments:fixedPayments})).toMatchObject({balanceDue:-150000,totalCollected:350000,totalContracted:200000});
    const report=buildColoniaMonthRows({enrollments:[enrollment],charges:corrected,payments:fixedPayments,monthKey:'2027-01',season,today:now});
    expect(report[0]).toMatchObject({status:'proximo',nextAmount:0});
    const january={...charges[2],id:'j',note:'Cuota 2027-01',created_at:'2027-01-01'};
    expect(summarizeColoniaAccount({charges:[...corrected,january],payments:fixedPayments}).balanceDue).toBe(0);
    for(const list of [corrected,[...corrected,january]]){
      expect(buildColoniaPaidReceiptFromEnrollment({enrollment,charges:list,payments:fixedPayments,paymentId:'c'})).toMatchObject({
        total:150000,methodKey:'transferencia',reference:'REF-PRUEBA',lines:[{concept:'Anticipo Colonia',amount:150000}]});
    }
  });
});
