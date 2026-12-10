import { beforeEach, describe, expect, it, vi } from 'vitest';
import { downloadReinstatementDebtPdf } from './exportReinstatementDebtPdf';

const pdf = vi.hoisted(() => ({ text: [], tables: [], headers: [], saved: [], pages: 1 }));
vi.mock('../../lib/office.js', () => ({
  loadJsPdf: async () => ({ jsPDF: class {
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    setFont() {}
    setFontSize() {}
    setTextColor() {}
    splitTextToSize(value) { return [String(value)]; }
    text(value) { pdf.text.push(Array.isArray(value) ? value.join('\n') : value); }
    addPage() { pdf.pages += 1; }
    getNumberOfPages() { return pdf.pages; }
    save(value) { pdf.saved.push(value); }
  } }),
  loadAutoTable: async () => ({ default: (doc, options) => {
    pdf.tables.push(options);
    doc.lastAutoTable = { finalY: options.startY + options.body.length * 8 + 10 };
  } }),
}));
vi.mock('../reports/pdfBrand.js', () => ({
  BRAND: { green: [9, 103, 85], muted: [100, 100, 100] },
  CLUB_SEDE: 'Sede Rivadavia',
  drawReportHeader: (_doc, options) => { pdf.headers.push(options); return 45; },
  drawReportFooter: vi.fn(),
  loadClubLogoDataUrl: async () => null,
}));

const member = { memberId: '90001', name: 'Socio de prueba', documentNumber: '30000000' };
const asOf = new Date('2026-12-10T01:30:00Z'); // En Argentina aún es 9/12.
const history = {
  rows: [
    { periodLabel: 'febrero de 2026', concept: 'Cuota social', amount: 50000, status: 'Revisar', detail: 'Categoría pendiente de revisión' },
    { periodLabel: 'mayo de 2026', concept: 'Saldo acumulado', amount: 90000, status: 'Revisar', detail: 'No equivale a una cuota mensual' },
    { periodLabel: 'Sin período', concept: 'Resto del capital histórico', amount: 340000, status: 'Revisar', detail: '' },
    { periodLabel: 'Sin período', concept: 'Recargos históricos', amount: 20000, status: 'Antecedente', detail: 'No se aplican como un cargo nuevo' },
  ],
  capital: 480000, surcharge: 20000, interest: 0, unallocated: 0,
  total: 500000, documentedTotal: 500000, difference: 0,
  builtAt: '2026-12-01T12:00:00Z',
  flags: ['Categoría pendiente de revisión'], blockReason: 'Verificar los saldos acumulados',
};
const base = {
  balance: 500000, principalNumber: '90001', isDependent: false,
  current: { rows: [], total: 0, difference: 500000 }, history,
};

beforeEach(() => { pdf.text = []; pdf.tables = []; pdf.headers = []; pdf.saved = []; pdf.pages = 1; });

describe('PDF de reincorporación', () => {
  it('exporta el mismo detalle histórico con sus observaciones y el saldo actual por separado', async () => {
    const original = structuredClone(base);
    const result = await downloadReinstatementDebtPdf({ member, breakdown: base, asOf });
    expect(result).toBe('deuda_reincorporacion_90001_2026-12-09.pdf');
    expect(pdf.saved).toEqual([result]);
    expect(pdf.headers[0].title).toBe('Detalle de cuenta · Reincorporación');
    expect(pdf.tables).toHaveLength(1);
    expect(pdf.tables[0].body).toEqual(history.rows.map(row => [row.periodLabel, row.concept,
      expect.stringContaining(Number(row.amount).toLocaleString('es-AR')),
      [row.status, row.detail].filter(Boolean).join('\n')]));
    const text = pdf.text.join('\n');
    expect(text).toContain('Saldo actual en Connect');
    expect(text).toContain('Total del antecedente histórico');
    expect(text).toContain('Categoría pendiente de revisión');
    expect(text).toContain('no se suman al saldo actual');
    expect(text).not.toMatch(/10 %|Total adeudado|1\.000\.000/);
    expect(base).toEqual(original);
  });

  it('un saldo actual cero conserva el antecedente como consulta sin volverlo deuda', async () => {
    await downloadReinstatementDebtPdf({ member, breakdown: {
      ...base, balance: 0, current: { rows: [], total: 0, difference: 0 },
      history: { ...history, difference: -500000 },
    }, asOf });
    expect(pdf.text.join('\n')).toContain('La ficha no registra deuda en su saldo actual');
    expect(pdf.text.join('\n')).not.toContain('Movimientos pendientes documentados');
    expect(pdf.tables).toHaveLength(1);
    expect(pdf.text.join('\n')).toMatch(/-\$\s*500\.000/);
    expect(pdf.text.join('\n')).not.toContain('Total adeudado');
  });

  it('conserva pagos parciales y la diferencia documentada sin recalcular tarifas', async () => {
    await downloadReinstatementDebtPdf({ member, breakdown: {
      ...base, balance: 28000, history: null,
      current: { rows: [{
        periodLabel: 'noviembre de 2026', concept: 'Cuota social', amount: 40000,
        collected: 15000, pending: 25000, status: 'Pago parcial', detail: 'Saldo del mes',
      }], total: 25000, difference: 3000 },
    }, asOf });
    expect(pdf.tables[0].body[0].slice(2)).toEqual([
      expect.stringContaining('40.000'), expect.stringContaining('15.000'), expect.stringContaining('25.000'),
    ]);
    expect(pdf.text.join('\n')).toContain('Diferencia entre el saldo actual y el libro');
    expect(pdf.text.join('\n')).toMatch(/3\.000/);
    expect(pdf.text.join('\n')).not.toMatch(/70\.000|77\.000/);
  });

  it('mantiene un crédito firmado y señala el titular sin sumar su cuenta a la del integrante', async () => {
    await downloadReinstatementDebtPdf({ member: { ...member, memberId: '201' }, breakdown: {
      ...base, balance: -7000, isDependent: true, principalNumber: '90001',
      current: { rows: [], total: 0, difference: 0 }, history: null,
    }, asOf });
    expect(pdf.text.join('\n')).toMatch(/-\$\s*7\.000/);
    expect(pdf.text.join('\n')).toContain('saldo a favor');
    expect(pdf.text.join('\n')).toContain('titular Nº 90001');
    expect(pdf.tables).toHaveLength(0);
  });

  it('rechaza datos sin revisar o importes inválidos y no guarda un documento falso', async () => {
    await expect(downloadReinstatementDebtPdf({ member, breakdown: null, asOf })).rejects.toThrow(/Consultá/);
    await expect(downloadReinstatementDebtPdf({ member, breakdown: { ...base, balance: NaN }, asOf })).rejects.toThrow(/importe/);
    await expect(downloadReinstatementDebtPdf({ member, breakdown: {
      ...base, history: { ...history, rows: [{ ...history.rows[0], amount: undefined }] },
    }, asOf })).rejects.toThrow(/importe/);
    expect(pdf.saved).toHaveLength(0);
  });
});
