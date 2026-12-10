import { describe, expect, it } from 'vitest';
import { DEFAULT_CHART_OF_ACCOUNTS } from '../accounting/chartOfAccounts';
import {
  DEFAULT_CONCESSIONS,
  buildCanonJournalEntry,
  buildExpiryCalendar,
  checklistProgress,
  createCanonPayment,
  createConcession,
  clubConcessionSeedsToPersist,
  ensureClubConcessions,
  sanitizeConcessionsList,
  exportConcessionsCsv,
  findConcessionByPortalCode,
  findSpaceOverlap,
  getCanonDebt,
  getConcessionExpiryStatus,
  missingRequiredDocuments,
  renewConcession,
  setChecklistItem,
  summarizeConcessions,
  syncConcessionAlerts,
  syncConcessionExpiryAlerts,
} from './concessions';

describe('getConcessionExpiryStatus', () => {
  it('marca vencida / por vencer / vigente', () => {
    const today = new Date('2026-07-24T12:00:00');
    expect(getConcessionExpiryStatus({ endDate: '2026-07-01', noticeDays: 30 }, { today }).status).toBe('expired');
    expect(getConcessionExpiryStatus({ endDate: '2026-08-10', noticeDays: 30 }, { today }).status).toBe('expiring');
    expect(getConcessionExpiryStatus({ endDate: '2027-01-01', noticeDays: 30 }, { today }).status).toBe('active');
  });
});

describe('syncConcessionExpiryAlerts / syncConcessionAlerts', () => {
  it('genera alertas solo para vencidas o por vencer', () => {
    const today = new Date('2026-07-24T12:00:00');
    const alerts = syncConcessionExpiryAlerts(
      [{ id: 'manual', source: 'manual', isActive: true }],
      [
        { id: 'a', name: 'A', concessionaire: 'X', endDate: '2026-07-01', monthlyFee: 1, noticeDays: 30 },
        { id: 'b', name: 'B', concessionaire: 'Y', endDate: '2027-01-01', monthlyFee: 1, noticeDays: 30, documents: [
          { id: 'd1', type: 'contrato', name: 'c' },
          { id: 'd2', type: 'seguro', name: 's' },
          { id: 'd3', type: 'habilitacion', name: 'h' },
        ] },
      ],
      today
    );
    expect(alerts.filter((a) => a.source === 'concession_expiry')).toHaveLength(1);
    expect(alerts.some((a) => a.source === 'manual')).toBe(true);
  });

  it('genera alertas de documentación faltante', () => {
    const today = new Date('2026-07-24T12:00:00');
    const alerts = syncConcessionAlerts(
      [],
      [
        {
          id: 'c3',
          name: 'Parking',
          concessionaire: 'Parking SA',
          endDate: '2027-01-01',
          noticeDays: 30,
          monthlyFee: 100,
          documents: [{ id: 'd1', type: 'contrato', name: 'c' }],
        },
      ],
      today
    );
    const docAlerts = alerts.filter((a) => a.source === 'concession_docs');
    expect(docAlerts).toHaveLength(1);
    expect(docAlerts[0].metadata.missingDocs).toContain('seguro');
    expect(docAlerts[0].metadata.missingDocs).toContain('habilitacion');
  });
});

describe('summarizeConcessions / renew', () => {
  it('renueva extendiendo endDate', () => {
    const renewed = renewConcession(
      { endDate: '2026-08-01', monthlyFee: 100000 },
      { months: 12, today: new Date('2026-07-24T12:00:00') }
    );
    expect(renewed.endDate >= '2027-07-01').toBe(true);
    expect(renewed.statusManual).toBe('active');
  });

  it('append renewalHistory con fee y renewedBy', () => {
    const renewed = renewConcession(
      { endDate: '2026-08-01', monthlyFee: 100000, renewalHistory: [] },
      { months: 6, today: new Date('2026-07-24T12:00:00'), monthlyFee: 120000, renewedBy: 'admin' }
    );
    expect(renewed.renewalHistory).toHaveLength(1);
    expect(renewed.renewalHistory[0].previousFee).toBe(100000);
    expect(renewed.renewalHistory[0].newFee).toBe(120000);
    expect(renewed.renewalHistory[0].renewedBy).toBe('admin');
    expect(renewed.renewalHistory[0].months).toBe(6);
    expect(renewed.monthlyFee).toBe(120000);
  });

  it('resume totales', () => {
    const { totals } = summarizeConcessions(
      [
        { id: '1', endDate: '2026-07-01', noticeDays: 30, monthlyFee: 100, statusManual: 'active' },
        { id: '2', endDate: '2027-01-01', noticeDays: 30, monthlyFee: 200, statusManual: 'active' },
      ],
      new Date('2026-07-24T12:00:00')
    );
    expect(totals.expired).toBe(1);
    expect(totals.active).toBe(1);
  });
});

describe('findSpaceOverlap', () => {
  const concessions = [
    {
      id: 'a',
      spaceId: 'space-pavilion',
      startDate: '2025-01-01',
      endDate: '2026-06-30',
      statusManual: 'active',
    },
    {
      id: 'b',
      spaceId: 'space-proshop',
      startDate: '2025-01-01',
      endDate: '2026-12-31',
      statusManual: 'active',
    },
  ];

  it('detecta solapamiento en el mismo espacio', () => {
    const conflict = findSpaceOverlap(concessions, {
      spaceId: 'space-pavilion',
      startDate: '2026-05-01',
      endDate: '2027-05-01',
    });
    expect(conflict?.id).toBe('a');
  });

  it('ignora excludeId y espacios distintos', () => {
    expect(findSpaceOverlap(concessions, {
      spaceId: 'space-pavilion',
      startDate: '2026-05-01',
      endDate: '2027-05-01',
      excludeId: 'a',
    })).toBeNull();

    expect(findSpaceOverlap(concessions, {
      spaceId: 'space-proshop',
      startDate: '2026-05-01',
      endDate: '2026-06-01',
    })?.id).toBe('b');
  });
});

describe('checklist', () => {
  it('calcula progreso de alta/baja', () => {
    let conc = { checklist: {} };
    conc = setChecklistItem(conc, 'contrato', true);
    conc = setChecklistItem(conc, 'seguro', true);
    const progress = checklistProgress(conc);
    expect(progress.done).toBe(2);
    expect(progress.entry.done).toBe(2);
    expect(progress.exit.done).toBe(0);
    expect(progress.pct).toBe(25);
  });
});

describe('canon debt', () => {
  it('calcula meses impagos hasta today', () => {
    const conc = {
      id: 'conc-1',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      monthlyFee: 100000,
    };
    const payments = [
      createCanonPayment({ concessionId: 'conc-1', amount: 100000, period: '2026-01' }),
      createCanonPayment({ concessionId: 'conc-1', amount: 100000, period: '2026-03' }),
    ];
    const debt = getCanonDebt(conc, payments, { today: new Date('2026-07-15') });
    expect(debt.expectedMonths).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07',
    ]);
    expect(debt.unpaidMonths).toEqual(['2026-02', '2026-04', '2026-05', '2026-06', '2026-07']);
    expect(debt.totalDebt).toBe(500000);
  });

  it('sin canon mensual no inventa deuda ni meses impagos', () => {
    const debt = getCanonDebt(
      { id: 'c1', startDate: '2026-01-01', endDate: '2026-12-31', monthlyFee: 0 },
      [],
      { today: new Date('2026-07-15') },
    );
    expect(debt.noFeeConfigured).toBe(true);
    expect(debt.unpaidMonths).toEqual([]);
    expect(debt.totalDebt).toBe(0);
  });

  it('saca Proveduría del listado', () => {
    const next = sanitizeConcessionsList([
      { id: '1', name: 'La Kelita' },
      { id: '2', name: 'Proveduría' },
      { id: '3', name: 'Proveeduría' },
    ]);
    expect(next.map((c) => c.name)).toEqual(['La Kelita']);
  });

  it('guarda quién y cuándo cargó el canon', () => {
    const payment = createCanonPayment({
      concessionId: 'conc-kelita',
      amount: 150000,
      period: '2026-11',
      method: 'cash',
      recordedBy: 'user-1',
      recordedByName: 'Ana Admin',
      recordedAt: '2026-11-11T21:05:00.000Z',
    });
    expect(payment.recordedByName).toBe('Ana Admin');
    expect(payment.recordedAt).toBe('2026-11-11T21:05:00.000Z');
    expect(payment.amount).toBe(150000);
  });

  it('genera asiento contable de canon', () => {
    const conc = DEFAULT_CONCESSIONS[0];
    const payment = createCanonPayment({
      concessionId: conc.id,
      amount: 150000,
      period: '2026-11',
      method: 'transfer',
      date: '2026-11-11',
    });
    const entry = buildCanonJournalEntry(payment, conc, DEFAULT_CHART_OF_ACCOUNTS);
    expect(entry.status).toBe('posted');
    expect(entry.lines.some((l) => l.accountId === 'coa-1.1.01' && l.debit === 150000)).toBe(true);
    expect(entry.lines.some((l) => l.accountId === 'coa-4.1.04' && l.credit === 150000)).toBe(true);
  });

  it('el pago lleva un uuid real, que es también el origen de su asiento', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const conc = DEFAULT_CONCESSIONS[0];
    const a = createCanonPayment({ concessionId: conc.id, amount: 1225000, period: '2026-12', method: 'mercadopago' });
    const b = createCanonPayment({ concessionId: conc.id, amount: 1225000, period: '2026-12', method: 'mercadopago' });
    expect(a.id).toMatch(uuid);
    expect(b.id).not.toBe(a.id);
    expect(buildCanonJournalEntry(a, conc, DEFAULT_CHART_OF_ACCOUNTS).sourceId).toBe(a.id);
  });
});

describe('calendar and csv', () => {
  it('lista vencimientos del mes de las concesiones del club', () => {
    const december = buildExpiryCalendar(DEFAULT_CONCESSIONS, { year: 2026, month: 11 });
    expect(december.some((e) => e.concessionId === 'conc-kelita' && e.date === '2026-12-31')).toBe(true);
    expect(december.every((e) => e.type === 'expiry')).toBe(true);
  });

  it('exporta CSV con BOM y locales precargados', () => {
    const csv = exportConcessionsCsv(DEFAULT_CONCESSIONS);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain('La Kelita');
    expect(csv).toContain('KEL-1001');
    expect(csv).toContain('Escuela Fanzolato');
  });
});

describe('portal code and documents', () => {
  it('encuentra concesión por portal code', () => {
    expect(findConcessionByPortalCode(DEFAULT_CONCESSIONS, 'kel-1001')?.id).toBe('conc-kelita');
    expect(findConcessionByPortalCode(DEFAULT_CONCESSIONS, 'INVALID')).toBeNull();
  });

  it('createConcession asigna spaceId y portalCode', () => {
    const conc = createConcession({
      name: 'Test',
      concessionaire: 'Test SA',
      endDate: '2027-01-01',
      spaceId: 'space-eventos',
    });
    expect(conc.spaceId).toBe('space-eventos');
    expect(conc.portalCode).toMatch(/^EVT-\d{4}$/);
    expect(conc.checklist).toBeDefined();
  });

  it('seed del club viene sin documentos (checklist pendiente)', () => {
    expect(DEFAULT_CONCESSIONS.map((c) => c.name)).toEqual([
      'La Kelita',
      'Paddle',
      'Escuela Santa Teresita',
      'Escuela Fanzolato',
    ]);
    expect(missingRequiredDocuments(DEFAULT_CONCESSIONS[0])).toEqual(['contrato', 'seguro', 'habilitacion']);
  });

  it('ensureClubConcessions completa los locales faltantes', () => {
    const next = ensureClubConcessions([{ id: 'x', name: 'La Kelita' }]);
    expect(next.some((c) => c.name === 'Paddle')).toBe(true);
    expect(next.filter((c) => /kelita/i.test(c.name))).toHaveLength(1);
  });

  it('no vuelve a sembrar un local que ya existe por portal o espacio', () => {
    const stored = [{
      id: 'db-kelita',
      name: 'Cantina Kelita',
      portalCode: 'KEL-1001',
      spaceId: 'space-kelita',
    }];
    const next = ensureClubConcessions(stored);
    expect(next.filter((row) => row.portalCode === 'KEL-1001' || row.spaceId === 'space-kelita')).toHaveLength(1);
    expect(clubConcessionSeedsToPersist(stored).map((row) => row.portalCode)).not.toContain('KEL-1001');
  });

  it('una lista vacía no dispara el alta de las semillas', () => {
    expect(clubConcessionSeedsToPersist([])).toEqual([]);
    expect(clubConcessionSeedsToPersist(DEFAULT_CONCESSIONS)).toEqual([]);
    const missingPaddle = DEFAULT_CONCESSIONS.filter((row) => row.name !== 'Paddle');
    expect(clubConcessionSeedsToPersist(missingPaddle).map((row) => row.name)).toEqual(['Paddle']);
  });
});
