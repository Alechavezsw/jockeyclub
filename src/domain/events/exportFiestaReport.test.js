import { describe, expect, it, vi } from 'vitest';
import { buildFiestaReport, createLocalTicketSale } from './fiestaTables';
import { exportFiestaReportPdf, exportFiestaReportXlsx } from './exportFiestaReport';

vi.mock('../reports/pdfBrand', () => ({ loadClubLogoDataUrl: async () => null, CLUB_NAME: 'Jockey Club San Juan' }));

const z1 = { id: 'z1', code: 1, name: 'Zona 1', color: '#ec6a12', capacity: 20, price: 1000, tablesCount: 2, seatsPerTable: 10 };
const z2 = { id: 'z2', code: 2, name: 'Zona 2', color: '#f2c200', capacity: 30, price: 500, tablesCount: 0, seatsPerTable: null };
const event = { id: 'ev', title: 'Cena de Navidad', startsAt: '2026-12-24T21:30:00-03:00', zones: [z1, z2] };
const ana = { id: 'ana', memberId: '10001', name: 'Ana Pérez' };
const regs = [
  createLocalTicketSale({ event, zone: z1, titular: ana, quantity: 4, tables: [{ table: 1, seats: 4 }], tenders: [{ method: 'efectivo', amount: 4000 }] }),
  createLocalTicketSale({ event, zone: z2, titular: ana, quantity: 2, tenders: [{ method: 'transferencia', amount: 1000, bankId: 'macro' }] }),
];
const report = buildFiestaReport(event, regs, (id) => (id === 'ana' ? ana : null));

describe('reporte de la fiesta', () => {
  it('arma el PDF con zonas, mesas, compradores y monto final', async () => {
    const doc = await exportFiestaReportPdf(report, { download: false });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(1);
    expect(doc.output('arraybuffer').byteLength).toBeGreaterThan(3000);
  });

  it('arma el Excel con cuatro hojas', async () => {
    const wb = await exportFiestaReportXlsx(report, { download: false });
    expect(wb.SheetNames).toEqual(['Resumen', 'Mesas', 'Compradores', 'Ventas']);
    const XLSX = await import('xlsx');
    const mesas = XLSX.utils.sheet_to_json(wb.Sheets.Mesas, { header: 1 });
    expect(mesas[1]).toEqual(['Zona 1', 1, 10, 4, 6, 'Ana Pérez (4)', 4000]);
    expect(mesas.at(-1)).toEqual(['Zona 2', 'Sin mesa', '', 2, '', 'Ana Pérez', 1000]);
    const resumen = XLSX.utils.sheet_to_json(wb.Sheets.Resumen, { header: 1 });
    expect(resumen.at(-1)).toEqual(['Monto final', 5000]);
  });
});
