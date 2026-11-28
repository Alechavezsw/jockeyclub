import { describe, expect, it } from 'vitest';
import {
  matchRows,
  parseDriveFolderHtml,
  rankArchiveFiles,
} from '../../../supabase/functions/jev-chat/driveRank.js';

const FILES = [
  { id: 'a', name: 'LILA - Saldos de cuentas corrientes al 2026-11-03.xlsx' },
  { id: 'b', name: 'LILA - Listado de socios 2026-11-03.xlsx' },
  { id: 'c', name: 'LILA - Reservas 2026-01-01 a 2026-11-03.xlsx' },
  { id: 'd', name: 'LILA - Saldos de grupos familiares al 2026-11-03.xlsx' },
  { id: 'e', name: 'LILA - Cobranzas 2026-01-01 a 2026-11-03.xlsx' },
  { id: 'f', name: 'LEEME.txt' },
];

describe('archivo histórico', () => {
  it('lee el listado público de la carpeta', () => {
    const html = '<div class="flip-entry" id="entry-abc123"><div class="flip-entry-title">LEEME.txt</div></div>';
    expect(parseDriveFolderHtml(html)).toEqual([{ id: 'abc123', name: 'LEEME.txt' }]);
  });

  it('manda el saldo viejo al Excel de cuentas y el de hoy no elige reservas', () => {
    expect(rankArchiveFiles(FILES, 'saldo de 111591 en el archivo')[0].name).toMatch(/cuentas corrientes/);
    expect(rankArchiveFiles(FILES, 'reservas de marzo')[0].name).toMatch(/Reservas/);
    expect(rankArchiveFiles(FILES, 'saldo del grupo familiar')[0].name).toMatch(/grupos familiares/);
    expect(rankArchiveFiles(FILES, '111591')[0].name).toMatch(/cuentas corrientes/);
  });

  it('encuentra la fila del socio y no devuelve el resto', () => {
    const grid = [
      ['Número', 'Nombre', 'Saldo'],
      ['111591', 'García', '70000'],
      ['100689', 'Cintia', '0'],
    ];
    const found = matchRows(grid, 'cómo estaba 111591 en el archivo');
    expect(found.total).toBe(1);
    expect(found.filas[0][0]).toBe('111591');
    expect(found.muestra).toBe(false);
  });
});
