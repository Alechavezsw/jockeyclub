import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accessEntryClock, dayAccessRows, exportDayAccessPdf } from './exportDayAccessPdf';

const pdf = vi.hoisted(() => ({
  savedName: '',
  table: null,
  header: null,
}));

vi.mock('../../lib/office.js', () => ({
  loadJsPdf: async () => ({
    jsPDF: class {
      internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
      setFont() {}
      setFontSize() {}
      setTextColor() {}
      setDrawColor() {}
      setLineWidth() {}
      text() {}
      line() {}
      addImage() {}
      getNumberOfPages() { return 1; }
      setPage() {}
      save(name) { pdf.savedName = name; }
    },
  }),
  loadAutoTable: async () => ({
    default: (_doc, opts) => { pdf.table = opts; },
  }),
}));

vi.mock('../reports/pdfBrand', () => ({
  BRAND: { green: [9, 103, 85], cream: [245, 230, 180], muted: [100, 100, 100], gold: [202, 57, 12] },
  drawReportHeader: (_doc, opts) => {
    pdf.header = opts;
    return 42;
  },
  drawReportFooter: () => {},
  loadClubLogoDataUrl: async () => null,
}));

function log(partial) {
  return {
    id: partial.id || `log-${partial.memberName || 'x'}-${partial.time || '00'}`,
    date: '2026-11-29',
    daySource: 'ar',
    time: '18:07:41',
    memberName: 'Ana',
    memberId: '10',
    status: 'granted',
    group: 'Socio',
    activity: 'Ingreso sede',
    notes: '',
    ...partial,
  };
}

describe('accessEntryClock', () => {
  it.each([
    ['18:07:41', '18:07'],
    ['18:07', '18:07'],
    ['9:07', '09:07'],
    ['9:07:03', '09:07'],
    ['00:00:00', '00:00'],
    ['00:59', '00:59'],
    ['23:59:59', '23:59'],
    ['  8:30:00 ', '08:30'],
    ['hora 14:05:03.120', '14:05'],
    ['24:10', '23:10'],
    ['99:01', '23:01'],
  ])('deja %s como %s', (raw, expected) => {
    expect(accessEntryClock(raw)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    '   ',
    '—',
    '14',
    '14:5',
    'mediodía',
    '7pm',
    '::',
    'ab:cd',
  ])('no inventa minutos para %s', (raw) => {
    expect(accessEntryClock(raw)).toBe('—');
  });
});

describe('dayAccessRows', () => {
  it('un día vacío no arma filas', () => {
    expect(dayAccessRows([], '2026-11-29')).toEqual([]);
    expect(dayAccessRows(null, '2026-11-29')).toEqual([]);
    expect(dayAccessRows(undefined, '2026-11-29')).toEqual([]);
  });

  it('deja la hora con minutos y ordena de la primera entrada a la última', () => {
    const rows = dayAccessRows([
      log({ memberName: 'Zoe', time: '18:07:41', memberId: '3' }),
      log({ memberName: 'Ana', time: '09:03:00', memberId: '1' }),
      log({ memberName: 'Luis', time: '09:03:40', memberId: '2' }),
    ], '2026-11-29');
    expect(rows.map((row) => row.time)).toEqual(['09:03', '09:03', '18:07']);
    expect(rows.map((row) => row.member)).toEqual(['Ana', 'Luis', 'Zoe']);
    expect(rows.every((row) => /^\d{2}:\d{2}$/.test(row.time))).toBe(true);
  });

  it('no mezcla otro día y conserva la pileta en su fecha', () => {
    const rows = dayAccessRows([
      log({ memberName: 'Hoy', time: '10:15:00' }),
      log({ memberName: 'Ayer', date: '2026-11-28', time: '10:15:00' }),
      log({ memberName: 'Mañana', date: '2026-11-30', time: '08:00:00' }),
      log({
        id: 'pool-log-1',
        memberName: 'Pileta',
        source: 'pool',
        date: '2026-11-29',
        time: '22:40:00',
        activity: 'Ingreso pileta',
      }),
    ], '2026-11-29');
    expect(rows.map((row) => row.member)).toEqual(['Hoy', 'Pileta']);
    expect(rows[1].time).toBe('22:40');
    expect(rows[1].activity).toBe('Ingreso pileta');
  });

  it('un ingreso viejo de después de las 21 cae en el día anterior del club', () => {
    const night = {
      id: 'legacy-1',
      date: '2026-11-29',
      time: '21:30:00',
      memberName: 'Noche',
      memberId: '7',
      status: 'granted',
    };
    expect(dayAccessRows([night], '2026-11-29')).toEqual([]);
    expect(dayAccessRows([night], '2026-11-28').map((row) => row.member)).toEqual(['Noche']);
    const before = { ...night, id: 'legacy-2', time: '20:59:00', memberName: 'Temprano' };
    expect(dayAccessRows([before], '2026-11-29').map((row) => row.time)).toEqual(['20:59']);
  });

  it('marca autorizado y denegado, y completa los huecos', () => {
    const rows = dayAccessRows([
      log({
        memberName: '',
        memberId: null,
        status: 'denied',
        group: '',
        activity: '',
        notes: '',
        role: 'QR inválido',
        time: '11:02:00',
      }),
      log({
        memberName: 'Bruno',
        status: 'granted',
        notes: 'Mes en curso',
        role: 'Socio',
        time: '11:01:00',
      }),
    ], '2026-11-29');
    expect(rows[0]).toMatchObject({
      time: '11:01',
      member: 'Bruno',
      memberId: '10',
      status: 'Autorizado',
      granted: true,
      detail: 'Mes en curso',
    });
    expect(rows[1]).toMatchObject({
      time: '11:02',
      member: '—',
      memberId: '—',
      group: 'QR inválido',
      activity: 'Acceso denegado',
      status: 'Denegado',
      granted: false,
      detail: 'QR inválido',
    });
  });

  it('usa el grupo y la actividad que ya trae el molinete', () => {
    const [row] = dayAccessRows([
      log({
        group: 'Invitado',
        activity: 'Pase invitado',
        status: 'granted',
        notes: 'Pase 44',
      }),
    ], '2026-11-29');
    expect(row.group).toBe('Invitado');
    expect(row.activity).toBe('Pase invitado');
    expect(row.detail).toBe('Pase 44');
    expect(row.granted).toBe(true);
  });

  it('un horario sin minutos queda como raya y no rompe el orden del resto', () => {
    const rows = dayAccessRows([
      log({ memberName: 'Sin hora', time: '' }),
      log({ memberName: 'Con hora', time: '07:45:10' }),
    ], '2026-11-29');
    expect(rows.map((row) => [row.member, row.time])).toEqual([
      ['Sin hora', '—'],
      ['Con hora', '07:45'],
    ]);
  });
});

describe('exportDayAccessPdf', () => {
  beforeEach(() => {
    pdf.savedName = '';
    pdf.table = null;
    pdf.header = null;
  });

  const dayLogs = [
    log({ memberName: 'Zoe', memberId: '30', time: '18:07:41', group: 'Socio', activity: 'Ingreso sede', notes: 'OK' }),
    log({ memberName: 'Ana', memberId: '10', time: '09:03:00', status: 'denied', notes: 'Deuda', activity: 'Acceso denegado' }),
  ];

  it('arma el PDF del día con hora y minutos, y lo nombra con la fecha', async () => {
    const name = await exportDayAccessPdf(dayLogs, { day: '2026-11-29' });
    expect(name).toBe('jockey_club_ingresos_20261129.pdf');
    expect(pdf.savedName).toBe(name);
    expect(pdf.header.title).toBe('Ingresos del día');
    expect(pdf.header.subtitle).toMatch(/2026/);
    expect(pdf.header.subtitle.toLowerCase()).toMatch(/noviembre/);
    expect(pdf.header.metaLine).toMatch(/2 ingresos/);
    expect(pdf.header.metaLine).toMatch(/1 autorizados/);
    expect(pdf.header.metaLine).toMatch(/1 denegados/);
    expect(pdf.table.head).toEqual([['Hora', 'Socio', 'Nº', 'Grupo', 'Actividad', 'Estado', 'Detalle']]);
    expect(pdf.table.body).toEqual([
      ['09:03', 'Ana', '10', 'Socio', 'Acceso denegado', 'Denegado', 'Deuda'],
      ['18:07', 'Zoe', '30', 'Socio', 'Ingreso sede', 'Autorizado', 'OK'],
    ]);
  });

  it('un solo ingreso no pluraliza y respeta el nombre de archivo', async () => {
    const name = await exportDayAccessPdf([dayLogs[1]], { day: '2026-11-29', fileName: 'porteria.pdf' });
    expect(name).toBe('porteria.pdf');
    expect(pdf.header.metaLine).toMatch(/^1 ingreso  ·  0 autorizados  ·  1 denegados/);
    expect(pdf.table.body).toHaveLength(1);
    expect(pdf.table.body[0][0]).toBe('09:03');
  });

  it('un día sin ingresos igual descarga la planilla', async () => {
    const name = await exportDayAccessPdf([], { day: '2026-12-01' });
    expect(name).toBe('jockey_club_ingresos_20261201.pdf');
    expect(pdf.header.metaLine).toMatch(/^0 ingresos/);
    expect(pdf.table.body).toEqual([['—', 'Sin ingresos este día', '', '', '', '', '']]);
  });

  it('sin fecha usa un nombre genérico', async () => {
    const name = await exportDayAccessPdf([], {});
    expect(name).toBe('jockey_club_ingresos_dia.pdf');
    expect(pdf.header.subtitle).toBe('');
  });

  it('pinta de rojo solo la fila denegada', async () => {
    await exportDayAccessPdf(dayLogs, { day: '2026-11-29' });
    const paint = (row, col) => {
      const cell = { section: 'body', column: { index: col }, row: { index: row }, cell: { styles: {} } };
      pdf.table.didParseCell(cell);
      return cell.cell.styles.textColor;
    };
    expect(paint(0, 5)).toEqual([180, 40, 40]);
    expect(paint(1, 5)).toEqual([20, 120, 80]);
    expect(paint(0, 0)).toBeUndefined();
  });

  it('la planilla vacía no intenta pintar un estado', async () => {
    await exportDayAccessPdf([], { day: '2026-11-29' });
    const cell = { section: 'body', column: { index: 5 }, row: { index: 0 }, cell: { styles: { textColor: 'igual' } } };
    pdf.table.didParseCell(cell);
    expect(cell.cell.styles.textColor).toBe('igual');
  });
});
