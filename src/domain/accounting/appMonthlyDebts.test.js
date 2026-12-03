import { describe, expect, it } from 'vitest';
import { listDebtPeriods, listMonthlyDebtors } from './monthlyDebts';
import {
  appMonthlyDebtForMember,
  buildAppMonthlyDebts,
  duesStandingDisplayAmount,
  duesStandingDisplayHint,
  memberDuesStandingSummary,
} from './appMonthlyDebts';

const TODAY = '2026-10-17';

function familiar(extra = {}) {
  return {
    memberId: '4240',
    name: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    documentNumber: '30111222',
    tier: 'socio_familiar',
    status: 'active',
    lastPaymentDate: '2026-09-13',
    nextDueDate: '2026-10-10',
    outstandingBalance: 70000,
    ...extra,
  };
}

describe('appMonthlyDebts', () => {
  it('desde el 11 la cuota del mes impaga está en mora', () => {
    expect(appMonthlyDebtForMember(familiar(), { today: new Date('2026-10-11T12:00:00') }).standing).toBe('En mora');
  });

  it('parte octubre con recargo del 10 % después del día 10', () => {
    const row = appMonthlyDebtForMember(familiar(), { today: TODAY });
    expect(row.months).toHaveLength(1);
    expect(row.months[0].periodKey).toBe('2026-10');
    expect(row.months[0].periodLabel).toBe('Octubre de 2026');
    expect(row.months[0].capital).toBe(70000);
    expect(row.months[0].interest).toBe(7000);
    expect(row.totalDebt).toBe(77000);
    expect(row.unallocated).toBe(0);
    expect(row.standing).toBe('En mora');
  });

  it('el alta de un socio individual es $ 40.000 y no se parte en octubre', () => {
    const member = {
      memberId: '111678',
      name: 'Lahoz Piantanida',
      tier: 'socio_individual',
      status: 'active',
      joinDate: '2026-11-19',
      lastPaymentDate: null,
      nextDueDate: '2026-12-10',
      outstandingBalance: 40000,
      duesOpenPeriods: [{ dueOn: '1899-12-10', capital: 40000, lateBase: 0, kind: 'alta' }],
    };
    const today = new Date('2026-11-19T15:00:00');
    const row = appMonthlyDebtForMember(member, { today });
    expect(row.months).toHaveLength(1);
    expect(row.months[0].periodLabel).toBe('Primera cuota social');
    expect(row.months[0].capital).toBe(40000);
    expect(row.months[0].interest).toBe(0);
    expect(row.unallocated).toBe(0);
    expect(row.totalDebt).toBe(40000);
  });

  it('el alta de un grupo familiar es $ 70.000 y no se parte en octubre', () => {
    const member = {
      memberId: '111678',
      name: 'Lahoz Piantanida',
      tier: 'socio_familiar',
      status: 'active',
      joinDate: '2026-11-19',
      lastPaymentDate: null,
      nextDueDate: '2026-12-10',
      outstandingBalance: 70000,
      duesOpenPeriods: [{ dueOn: '1899-12-10', capital: 70000, lateBase: 0, kind: 'alta' }],
    };
    const today = new Date('2026-11-19T15:00:00');
    const row = appMonthlyDebtForMember(member, { today });
    expect(row.months).toHaveLength(1);
    expect(row.months[0].periodLabel).toBe('Primera cuota social');
    expect(row.months[0].capital).toBe(70000);
    expect(row.months[0].interest).toBe(0);
    expect(row.unallocated).toBe(0);
    expect(row.totalDebt).toBe(70000);
    const standing = memberDuesStandingSummary(member, { today });
    expect(duesStandingDisplayHint(standing, (n) => `$${n}`)).toBe('Primera cuota social · $70000');
    expect(duesStandingDisplayAmount(standing, (n) => `$${n}`)).toBe('$70000');
  });

  it('quien ingresó antes del 10 paga octubre con el recargo ordinario', () => {
    const row = appMonthlyDebtForMember(
      familiar({ joinDate: '2026-10-04' }),
      { today: TODAY },
    );
    expect(row.months).toHaveLength(1);
    expect(row.months[0].periodLabel).toBe('Octubre de 2026');
    expect(row.months[0].capital).toBe(70000);
    expect(row.months[0].interest).toBe(7000);
    expect(row.totalDebt).toBe(77000);
    const standing = memberDuesStandingSummary(
      familiar({ joinDate: '2026-10-04' }),
      { today: TODAY },
    );
    expect(duesStandingDisplayHint(standing, (n) => `$${n}`)).toBe('Octubre de 2026 · $77000');
    expect(standing.totalDebt).toBe(77000);
  });

  it('un caso con duesCapitalOnly deja la cuenta en 70.000', () => {
    const row = appMonthlyDebtForMember(
      familiar({ duesCapitalOnly: true }),
      { today: TODAY },
    );
    expect(row.capital).toBe(70000);
    expect(row.interest).toBe(0);
    expect(row.totalDebt).toBe(70000);
    const standing = memberDuesStandingSummary(
      familiar({ duesCapitalOnly: true }),
      { today: TODAY },
    );
    expect(standing.totalDebt).toBe(70000);
    expect(standing.interest).toBe(0);
  });

  it('sin next_due en noviembre lista noviembre, no inventa octubre', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: null,
        nextDueDate: null,
        outstandingBalance: 70000,
        unpaidCapital: 70000,
      }),
      { today: new Date('2026-11-16T12:00:00') },
    );
    expect(row.months).toHaveLength(1);
    expect(row.months[0].periodKey).toBe('2026-11');
    expect(row.months[0].periodLabel).toBe('Noviembre de 2026');
    expect(row.months[0].capital).toBe(70000);
    expect(row.months[0].interest).toBe(7000);
    expect(row.totalDebt).toBe(77000);
  });

  it('noviembre ya figura desde el día 1 aunque el 10 no haya llegado', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: null,
        nextDueDate: null,
        outstandingBalance: 70000,
      }),
      { today: new Date('2026-11-05T12:00:00') },
    );
    expect(row.months.map((m) => m.periodKey)).toEqual(['2026-11']);
    expect(row.months[0].interest).toBe(0);
    expect(row.totalDebt).toBe(70000);
  });

  it('next_due en diciembre no reabre noviembre: el saldo viejo va hacia atrás', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: '2026-11-05',
        nextDueDate: '2026-12-10',
        outstandingBalance: 140000,
      }),
      { today: new Date('2026-11-16T12:00:00') },
    );
    expect(row.months.map((m) => m.periodKey)).toEqual(['2026-09', '2026-10']);
    expect(row.months.every((m) => m.periodKey !== '2026-11')).toBe(true);
  });

  it('no aplica recargo a AMET y usa la tarifa de octubre', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        tier: 'socio_familiar_amet',
        nextDueDate: '2026-10-18',
        outstandingBalance: 68250,
      }),
      { today: '2026-10-19' },
    );
    expect(row.months[0].capital).toBe(68250);
    expect(row.months[0].interest).toBe(0);
    expect(row.totalDebt).toBe(68250);
    expect(row.dueDay).toBe(18);
  });

  it('reparte saldo de capital en meses enteros y suma el 10 % encima en cada mes en mora', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: '2026-08-13',
        nextDueDate: '2026-09-10',
        outstandingBalance: 500000,
      }),
      { today: TODAY },
    );
    expect(row.months.map((m) => m.periodKey)).toEqual([
      '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-09', '2026-10',
    ]);
    const sep = row.months.find((m) => m.periodKey === '2026-09');
    const oct = row.months.find((m) => m.periodKey === '2026-10');
    const jul = row.months.find((m) => m.periodKey === '2026-07');
    expect(sep).toMatchObject({ capital: 70000, interest: 0 });
    expect(oct).toMatchObject({ capital: 70000, interest: 7000 });
    expect(jul).toMatchObject({ capital: 70000, interest: 0 });
    expect(row.capital).toBe(490000);
    expect(row.interest).toBe(7000);
    expect(row.unallocated).toBe(10000);
    expect(row.totalDebt).toBe(507000);
    expect(row.standing).toBe('En mora');
  });

  it('no inventa un mes a resto: el sobrante queda sin imputar', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: '2026-08-13',
        nextDueDate: '2026-09-10',
        outstandingBalance: 376000,
      }),
      { today: new Date('2026-11-12T12:00:00') },
    );
    expect(row.months.every((m) => m.capital === 70000)).toBe(true);
    expect(row.months.find((m) => m.periodKey === '2026-10')).toMatchObject({ capital: 70000, interest: 7000 });
    expect(row.months.find((m) => m.periodKey === '2026-11')).toMatchObject({ capital: 70000, interest: 7000 });
    expect(row.unallocated).toBe(26000);
    expect(row.capital).toBe(350000);
    expect(row.interest).toBe(14000);
  });

  it('si ya pagó este mes, el saldo previo se parte hacia atrás con mora de cada mes vencido', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        lastPaymentDate: '2026-10-12',
        nextDueDate: '2026-11-10',
        outstandingBalance: 140000,
      }),
      { today: TODAY },
    );
    expect(row.months.map((m) => m.periodKey)).toEqual(['2026-08', '2026-09']);
    expect(row.months[0]).toMatchObject({ capital: 70000, interest: 0 });
    expect(row.months[1]).toMatchObject({ capital: 70000, interest: 0 });
    expect(row.unallocated).toBe(0);
    expect(row.totalDebt).toBe(140000);
    expect(row.standing).toBe('Con saldo');
  });

  it('ficha en $0 no inventa deuda aunque el vencimiento haya pasado', () => {
    // Antes se sintetizaba una cuota por nextDue/meses. Eso reabría deudas Lila
    // ficticias. Sin períodos abiertos, outstanding = 0 → null.
    expect(appMonthlyDebtForMember(
      familiar({ outstandingBalance: 0, unpaidCapital: null }),
      { today: TODAY },
    )).toBeNull();
    expect(appMonthlyDebtForMember(
      familiar({ outstandingBalance: 0, unpaidCapital: 0 }),
      { today: TODAY },
    )).toBeNull();
  });

  it('ficha en $0 con duesOpenPeriods positivos sí genera deuda (no clear falso)', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        outstandingBalance: 0,
        unpaidCapital: 0,
        nextDueDate: '2026-11-10',
        lastPaymentDate: '2026-10-05',
        duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
      }),
      { today: TODAY },
    );
    expect(row).not.toBeNull();
    expect(row.capital).toBe(70000);
    expect(row.totalDebt).toBeGreaterThan(0);
  });

  it('unpaidCapital 0 no oculta deuda nueva con períodos abiertos', () => {
    const row = appMonthlyDebtForMember(
      familiar({
        outstandingBalance: 70000,
        unpaidCapital: 0,
        nextDueDate: '2026-11-10',
        lastPaymentDate: '2026-10-08',
        duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000 }],
      }),
      { today: TODAY },
    );
    expect(row).not.toBeNull();
    expect(row.capital).toBe(70000);
  });

  it('omite comisión aunque tenga saldo de padrón', () => {
    expect(appMonthlyDebtForMember(
      familiar({
        memberId: '8377',
        tier: 'comision',
        cuotaCategories: ['COMISION'],
        outstandingBalance: 1466000,
        nextDueDate: null,
      }),
      { today: TODAY },
    )).toBeNull();
  });

  it('omite al socio al día y al vitalicio sin saldo', () => {
    expect(appMonthlyDebtForMember(
      familiar({
        outstandingBalance: 0,
        lastPaymentDate: '2026-10-12',
        nextDueDate: '2026-11-10',
      }),
      { today: TODAY },
    )).toBeNull();
    expect(appMonthlyDebtForMember(
      familiar({
        tier: 'socio_vitalicio',
        outstandingBalance: 0,
        lastPaymentDate: '2026-09-13',
      }),
      { today: TODAY },
    )).toBeNull();
  });

  it('memberDuesStandingSummary alinea capital + recargo con Consultar deuda', () => {
    const standing = memberDuesStandingSummary(familiar(), { today: TODAY });
    expect(standing.clear).toBe(false);
    expect(standing.totalDebt).toBe(77000);
    expect(standing.capital).toBe(70000);
    expect(standing.interest).toBe(7000);
    expect(standing.monthsPhrase).toMatch(/Octubre de 2026/);
    expect(duesStandingDisplayAmount(standing, (n) => `$${n}`)).toBe('$77000');

    const clear = memberDuesStandingSummary(
      familiar({
        outstandingBalance: 0,
        lastPaymentDate: '2026-10-12',
        nextDueDate: '2026-11-10',
      }),
      { today: TODAY },
    );
    expect(clear.clear).toBe(true);
    expect(clear.title).toBe('Al día');
    expect(duesStandingDisplayAmount(clear)).toBe('Al día');
  });

  it('memberDuesStandingSummary muestra saldo a favor', () => {
    const standing = memberDuesStandingSummary(
      {
        ...familiar(),
        outstandingBalance: -15000,
        unpaidCapital: 0,
        nextDueDate: '2026-12-10',
        lastPaymentDate: '2026-11-05',
        paymentHistory: [{
          id: 'p1',
          status: 'paid',
          amount: 85000,
          periodDueOns: ['2026-11-10'],
          date: '2026-11-05',
        }],
      },
      { today: TODAY },
    );
    expect(standing.kind).toBe('credit');
    expect(standing.credit).toBe(15000);
    expect(duesStandingDisplayAmount(standing, (n) => `$${n}`)).toBe('$15000');
    expect(duesStandingDisplayHint(standing)).toMatch(/próximo cobro/i);
  });

  it('familiar + abono tenis $12.000: 11 meses = $979.000', () => {
    const standing = memberDuesStandingSummary(
      familiar({
        memberId: '10896',
        cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
        outstandingBalance: 902000,
        unpaidCapital: 902000,
        nextDueDate: '2026-01-10',
        lastPaymentDate: null,
      }),
      { today: new Date('2026-11-12T15:00:00-03:00') },
    );
    expect(standing.clear).toBe(false);
    expect(standing.months).toHaveLength(11);
    expect(standing.capital).toBe(902000);
    expect(standing.interest).toBe(14000);
    expect(standing.totalDebt).toBe(916000);
    expect(standing.months.every((row) => row.capital === 82000)).toBe(true);
    expect(standing.months.filter((row) => row.periodKey >= '2026-10').every((row) => row.interest === 7000)).toBe(true);
    expect(standing.months.filter((row) => row.periodKey < '2026-10').every((row) => row.interest === 0)).toBe(true);
  });

  it('incluye baja con deuda previa y arma el listado filtrable por mes', () => {
    const snapshot = buildAppMonthlyDebts(
      [
        familiar({ memberId: '10', outstandingBalance: 70000 }),
        familiar({
          memberId: '20',
          name: 'Luis Gómez',
          documentNumber: '22999888',
          lastPaymentDate: '2026-08-13',
          nextDueDate: '2026-09-10',
          outstandingBalance: 140000,
        }),
        familiar({
          memberId: '30',
          status: 'inactive',
          outstandingBalance: 40000,
          lastPaymentDate: '2026-10-12',
          nextDueDate: '2026-11-10',
        }),
        familiar({
          memberId: '40',
          outstandingBalance: 0,
          lastPaymentDate: '2026-10-12',
          nextDueDate: '2026-11-10',
        }),
      ],
      {
        today: TODAY,
        accountEntries: [
          {
            id: 'mae-1',
            memberNumber: '10',
            date: '2026-10-10',
            type: 'cuota',
            typeLabel: 'Cuota',
            description: 'Cuota octubre',
            value: 70000,
            isActive: true,
          },
        ],
      },
    );

    expect(snapshot.memberCount).toBe(3);
    expect(snapshot.asOf).toBe(TODAY);
    expect(listDebtPeriods(snapshot.byNumber).some((p) => p.periodKey === '2026-10')).toBe(true);

    const oct = listMonthlyDebtors({ byNumber: snapshot.byNumber, periodKey: '2026-10' });
    expect(oct.map((m) => m.memberNumber).sort()).toEqual(['10', '20']);
    const ana = oct.find((m) => m.memberNumber === '10');
    expect(ana.capital).toBe(70000);
    expect(ana.interest).toBe(7000);
    expect(ana.lines).toHaveLength(1);
    expect(ana.lines[0].type).toBe('Cuota');

    const search = listMonthlyDebtors({ byNumber: snapshot.byNumber, query: '22999888' });
    expect(search.map((m) => m.memberNumber)).toEqual(['20']);
  });
});
