import { loadXlsx } from '../../lib/office';
import {
  ARCHIVE_FOLDER_ID,
  matchRows,
  parseDriveFolderHtml,
  rankArchiveFiles,
} from '../../../supabase/functions/jev-chat/driveRank.js';

let indexCache = null;

async function folderIndex() {
  if (indexCache?.length) return indexCache;
  const response = await fetch(
    `https://drive.google.com/embeddedfolderview?id=${ARCHIVE_FOLDER_ID}`,
  );
  if (!response.ok) throw new Error('No pude abrir la carpeta de LILA.');
  const files = parseDriveFolderHtml(await response.text());
  if (!files.length) throw new Error('La carpeta de LILA no devolvió archivos.');
  indexCache = files;
  return files;
}

/** Busca el número en el archivo de LILA. Una sola planilla, las filas de ese socio. */
export async function searchLilaMember({ memberId, name }) {
  const consulta = [memberId, name, 'saldo grupo familiar'].filter(Boolean).join(' ');
  const files = await folderIndex();
  const ranked = rankArchiveFiles(files, consulta);
  const file = ranked[0];
  if (!file) {
    return { archivo: '', encabezado: [], filas: [], total: 0 };
  }
  const response = await fetch(
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(file.id)}&export=download&confirm=t`,
  );
  if (!response.ok) throw new Error('No pude bajar el archivo de LILA.');
  const XLSXNS = await loadXlsx();
  const XLSX = XLSXNS.default?.read ? XLSXNS.default : XLSXNS;
  const book = XLSX.read(await response.arrayBuffer(), { type: 'array' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '', blankrows: false });
  const found = matchRows(grid.slice(0, 12000), String(memberId || consulta), 12);
  return { archivo: file.name, ...found };
}
