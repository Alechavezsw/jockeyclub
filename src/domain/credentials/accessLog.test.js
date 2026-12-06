import { describe, expect, it } from 'vitest';
import {
  accessCountsByDay,
  accessLogsForClubDay,
  buildAccessLogEntry,
  filterAccessLogs,
  dedupeAccessLogs,
  mergeAccessLogsWithPool,
  poolIngressToAccessLog,
  recentEntryFor,
  recentEntryLabel,
  tierToGroup,
} from './accessLog';

describe('buildAccessLogEntry', () => {
  it('arma un log con hora SQL-safe, grupo y actividad', () => {
    const at = new Date('2026-08-12T15:15:42.000Z');
    const log = buildAccessLogEntry({
      memberName: 'Alejandro',
      memberId: '2026887744320988',
      role: 'Socio Royal',
      group: 'Royal',
      activity: 'Ingreso sede',
      status: 'granted',
      notes: 'OK',
      at,
    });
    expect(log.id).toMatch(/^log-/);
    expect(log.date).toBe('2026-08-12');
    expect(log.time).toBe('12:15:42');
    expect(log.memberId).toBe('2026887744320988');
    expect(log.status).toBe('granted');
    expect(log.group).toBe('Royal');
    expect(log.activity).toBe('Ingreso sede');
  });
});

describe('tierToGroup', () => {
  it('mapea tiers del padrón', () => {
    expect(tierToGroup('socio_individual')).toBe('SOCIO INDIVIDUAL');
    expect(tierToGroup('grupo_familiar_familiar')).toBe('GRUPO FAMILIAR (Familiar)');
    expect(tierToGroup('')).toBe('—');
  });
});

describe('filterAccessLogs', () => {
  it('el filtro Acceso denegado incluye los rechazos por deuda y mora', () => {
    const logs = ['Acceso denegado · deuda', 'Acceso denegado · mora', 'Ingreso sede'].map(activity => ({ activity }));
    expect(filterAccessLogs(logs, { activity: 'Acceso denegado' })).toHaveLength(2);
  });
  const logs = [
    buildAccessLogEntry({
      memberName: 'Ana',
      memberId: '1',
      group: 'Gold',
      activity: 'Ingreso sede',
      status: 'granted',
      at: new Date('2026-08-10T12:00:00'),
    }),
    buildAccessLogEntry({
      memberName: 'Bruno',
      memberId: '2',
      group: 'Royal',
      activity: 'Acceso denegado',
      status: 'denied',
      at: new Date('2026-08-11T15:00:00'),
    }),
  ];

  it('filtra por búsqueda y estado', () => {
    expect(filterAccessLogs(logs, { query: 'bru' })).toHaveLength(1);
    expect(filterAccessLogs(logs, { status: 'granted' })).toHaveLength(1);
    expect(filterAccessLogs(logs, { group: 'Royal' })[0].memberName).toBe('Bruno');
    expect(filterAccessLogs([
      ...logs,
      buildAccessLogEntry({
        memberName: 'Luis',
        memberId: '10146',
        status: 'granted',
        at: new Date('2026-08-10T13:00:00'),
      }),
    ], { query: '10.146' })[0].memberName).toBe('Luis');
  });

  it('filtra por día', () => {
    expect(filterAccessLogs(logs, { day: '2026-08-10' })).toHaveLength(1);
  });
});

describe('accessLogsForClubDay', () => {
  it('deja solo el día pedido y arranca vacío otro día', () => {
    const logs = [
      buildAccessLogEntry({
        memberName: 'Ana',
        status: 'granted',
        at: new Date('2026-09-14T15:00:00.000Z'),
      }),
      buildAccessLogEntry({
        memberName: 'Bruno',
        status: 'denied',
        at: new Date('2026-09-13T15:00:00.000Z'),
      }),
    ];
    expect(accessLogsForClubDay(logs, '2026-09-14').map((l) => l.memberName)).toEqual(['Ana']);
    expect(accessLogsForClubDay(logs, '2026-09-15')).toEqual([]);
  });

  it('trae lecturas viejas de la noche (fecha UTC del día siguiente) al día del club', () => {
    const logs = [
      {
        id: 'old-1',
        date: '2026-09-15',
        time: '21:44:28',
        memberName: 'Desconocido',
        status: 'denied',
        notes: 'QR no válido',
      },
    ];
    expect(accessLogsForClubDay(logs, '2026-09-14')).toHaveLength(1);
    expect(accessLogsForClubDay(logs, '2026-09-15')).toEqual([]);
  });
});

describe('dedupeAccessLogs', () => {
  it('deja una sola lectura cuando el mismo clientId se grabó dos veces', () => {
    const a = {
      id: '7b5bf552-147a-4583-97b1-36826a9390b6',
      clientId: 'pool-log-pool-muohsum4',
      memberName: 'Paula Castro',
      memberId: '9040',
      date: '2026-09-30',
      time: '16:22:47',
      status: 'granted',
      notes: 'Pileta · canon',
    };
    const b = { ...a, id: '0c1dd848-1f2b-45d5-8f9a-071e90c76bbc' };
    expect(dedupeAccessLogs([a, b])).toHaveLength(1);
    expect(dedupeAccessLogs([a, b])[0].id).toBe(a.id);
  });
});

describe('mergeAccessLogsWithPool', () => {
  it('el cobro sin ingreso y sus copias históricas se excluyen conservando la asistencia real', () => {
    const charge = {
      id: 'cargo-en-base', clientId: 'cargo-local', memberId: '42', memberName: 'Socia',
      kind: 'member', status: 'active', date: '2026-12-05', entered: false,
      payment: { method: 'efectivo', scope: 'season', amount: 90000 },
    };
    const attendance = {
      ...charge, id: 'asistencia-en-base', clientId: 'asistencia-local', entered: true,
      source: 'attendance', payment: { method: 'asistencia', amount: 0 },
    };
    const oldLog = {
      id: 'registro-historico', clientId: 'pool-log-cargo-local', memberId: '42',
      memberName: 'Socia', date: charge.date, source: 'pool', activity: 'Ingreso pileta',
      status: 'granted',
    };
    const gate = { ...oldLog, id: 'puerta', clientId: 'lector', source: 'access_gate', activity: 'Ingreso sede' };
    expect(poolIngressToAccessLog(charge)).toBeNull();
    expect(mergeAccessLogsWithPool([oldLog, gate], [charge])).toEqual([gate]);
    expect(mergeAccessLogsWithPool([{ ...oldLog, clientId: 'pool-log-cargo-en-base' }], [charge])).toEqual([]);
    expect(mergeAccessLogsWithPool([gate, oldLog], [charge, attendance]))
      .toEqual([poolIngressToAccessLog(attendance), gate]);
    expect(mergeAccessLogsWithPool([oldLog], [])).toEqual([oldLog]);
  });

  it('suma ingresos de pileta a los del molinete sin duplicar', () => {
    const gate = buildAccessLogEntry({
      memberName: 'Ana',
      memberId: '1',
      activity: 'Ingreso sede',
      status: 'granted',
      at: new Date('2026-09-12T10:00:00'),
    });
    const pool = {
      id: 'pool-a-1',
      date: '2026-09-12',
      kind: 'member',
      memberId: '5747',
      memberName: 'Benjamin B Bonilla Peralta',
      status: 'active',
      source: 'attendance',
      payment: { method: 'asistencia', amount: 0 },
      enabledAt: '2026-09-12T14:20:00',
    };
    const merged = mergeAccessLogsWithPool(
      [gate, poolIngressToAccessLog(pool)],
      [pool],
    );
    expect(merged.filter((l) => l.activity === 'Ingreso pileta')).toHaveLength(1);
    expect(merged).toHaveLength(2);
    expect(merged.find((l) => l.memberId === '5747').notes).toMatch(/asistió/i);
  });
});

describe('accessCountsByDay', () => {
  it('agrupa por día del mes', () => {
    const logs = [
      { date: '2026-08-11', status: 'granted' },
      { date: '2026-08-11', status: 'denied' },
      { date: '2026-07-01', status: 'granted' },
    ];
    const map = accessCountsByDay(logs, 2026, 7); // agosto = 7
    expect(map['2026-08-11'].total).toBe(2);
    expect(map['2026-08-11'].granted).toBe(1);
    expect(map['2026-08-11'].denied).toBe(1);
    expect(map['2026-07-01']).toBeUndefined();
  });
});

describe('recentEntryFor: ya ingresó hace poco', () => {
  const t0 = new Date('2026-10-20T15:00:00-03:00');
  const minutesAfter = (min) => new Date(t0.getTime() + min * 60_000);
  const entry = (extra = {}) => buildAccessLogEntry({
    memberName: 'Ana Pérez',
    memberId: '1001',
    status: 'granted',
    activity: 'Ingreso sede',
    at: t0,
    ...extra,
  });

  it('avisa si la misma credencial ya entró dentro de la ventana', () => {
    const hit = recentEntryFor([entry()], '1001', { now: minutesAfter(7) });
    expect(hit.minutesAgo).toBe(7);
    expect(recentEntryLabel(hit)).toBe('Ya ingresó hace 7 min');
  });

  it('no avisa pasada la ventana, ni de otro socio, ni si fue denegado o de pileta', () => {
    expect(recentEntryFor([entry()], '1001', { now: minutesAfter(25) })).toBeNull();
    expect(recentEntryFor([entry()], '2002', { now: minutesAfter(3) })).toBeNull();
    expect(recentEntryFor([entry({ status: 'denied', activity: 'Acceso denegado' })], '1001', { now: minutesAfter(3) })).toBeNull();
    expect(recentEntryFor([entry({ activity: 'Ingreso pileta' })], '1001', { now: minutesAfter(3) })).toBeNull();
  });

  it('cuenta también el ingreso con deuda', () => {
    expect(recentEntryFor([entry({ activity: 'Ingreso con deuda' })], '1001', { now: minutesAfter(2) }).minutesAgo).toBe(2);
  });

  it('toma la lectura más reciente', () => {
    const logs = [entry({ at: new Date(t0.getTime() + 60_000) }), entry()];
    expect(recentEntryFor(logs, '1001', { now: minutesAfter(5) }).minutesAgo).toBe(4);
  });

  it('segundos después se dice «hace instantes»', () => {
    const hit = recentEntryFor([entry()], '1001', { now: new Date(t0.getTime() + 20_000) });
    expect(recentEntryLabel(hit)).toBe('Ya ingresó hace instantes');
  });

  it('sin socio o sin logs no rompe', () => {
    expect(recentEntryFor([], '1001')).toBeNull();
    expect(recentEntryFor([entry()], '')).toBeNull();
    expect(recentEntryLabel(null)).toBe('');
  });

  it('el operador queda anotado en la lectura', () => {
    expect(entry({ operator: 'Marta Gómez' }).operator).toBe('Marta Gómez');
    expect(entry().operator).toBeUndefined();
  });
});
