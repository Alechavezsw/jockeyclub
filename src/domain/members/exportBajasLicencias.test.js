import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';

const written = [];

vi.mock('../../lib/office.js', async () => {
  const XLSX = await import('xlsx');
  return {
    loadXlsx: async () => ({
      ...XLSX,
      writeFile(workbook, fileName) {
        written.push({ workbook, fileName });
      },
    }),
  };
});

import { exportBajasLicenciasExcel } from './exportBajasLicencias';

function sheetRows(workbook, name) {
  return XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, raw: false });
}

describe('exportBajasLicenciasExcel', () => {
  beforeEach(() => {
    written.length = 0;
  });

  it('arma dos hojas: las bajas en una y las licencias en la otra', async () => {
    const result = await exportBajasLicenciasExcel([
      {
        memberId: '10798',
        name: 'Monica Vives',
        documentNumber: '27111222',
        date: '2026-08-03',
        effectiveOn: '2026-09-01',
        motivo: 'Licencia',
        actorName: 'Secretaría',
      },
      {
        memberId: '10446',
        name: 'Andrea Calvo',
        documentNumber: '30123456',
        date: '2026-08-11',
        motivo: 'BAJA POR NO PAGAR',
        actorName: 'Caja',
      },
    ]);

    expect(written).toHaveLength(1);
    expect(result.fileName).toMatch(/^jockey_club_bajas_y_licencias_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(result).toMatchObject({ bajas: 1, licencias: 1 });
    expect(written[0].workbook.SheetNames).toEqual(['Bajas', 'Licencias']);

    const bajas = sheetRows(written[0].workbook, 'Bajas');
    const licencias = sheetRows(written[0].workbook, 'Licencias');
    expect(bajas[0]).toEqual(['Número', 'Nombre', 'DNI', 'Fecha', 'Vigencia', 'Motivo', 'Clasificación', 'Registró']);
    expect(bajas[1][0]).toBe('10446');
    expect(bajas[1][1]).toBe('Andrea Calvo');
    expect(bajas[1][6]).toBe('Mora / falta de pago');
    expect(licencias[1]).toEqual([
      '10798',
      'Monica Vives',
      '27111222',
      '03/08/2026',
      '01/09/2026',
      'Licencia',
      'Licencia',
      'Secretaría',
    ]);
  });
});
