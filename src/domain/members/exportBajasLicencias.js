import { loadAutoTable, loadJsPdf, loadXlsx } from '../../lib/office.js';
import { todayAR } from '../../lib/arDate';
import {
  BRAND,
  drawReportFooter,
  drawReportHeader,
  loadClubLogoDataUrl,
} from '../reports/pdfBrand';
import {
  BAJA_LICENCIA_HEADERS,
  bajaLicenciaLists,
  bajaLicenciaTableRows,
} from './membershipMoves';

function stampName(ext) {
  return `jockey_club_bajas_y_licencias_${todayAR()}.${ext}`;
}

function sheetOf(XLSX, headers, rows) {
  const aoa = [headers, ...(rows.length ? rows : [['Sin registros']])];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = headers.map((header, index) => {
    const widest = aoa.reduce((max, line) => Math.max(max, String(line[index] ?? '').length), String(header).length);
    return { wch: Math.min(48, Math.max(12, widest + 2)) };
  });
  if (rows.length) {
    const lastCol = String.fromCharCode(64 + Math.min(headers.length, 26));
    ws['!autofilter'] = { ref: `A1:${lastCol}${aoa.length}` };
  }
  return ws;
}

/** Excel con una hoja de bajas y otra de licencias. */
export async function exportBajasLicenciasExcel(rows = []) {
  const XLSX = await loadXlsx();
  const { bajas, licencias } = bajaLicenciaLists(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, BAJA_LICENCIA_HEADERS, bajaLicenciaTableRows(bajas)), 'Bajas');
  XLSX.utils.book_append_sheet(wb, sheetOf(XLSX, BAJA_LICENCIA_HEADERS, bajaLicenciaTableRows(licencias)), 'Licencias');
  const fileName = stampName('xlsx');
  XLSX.writeFile(wb, fileName);
  return { fileName, bajas: bajas.length, licencias: licencias.length };
}

function tableBody(rows) {
  const body = bajaLicenciaTableRows(rows);
  return body.length ? body : [['Sin registros', '', '', '', '', '', '', '']];
}

/** PDF con las bajas y, a continuación, las licencias. */
export async function exportBajasLicenciasPdf(rows = []) {
  const [{ jsPDF }, autoTableMod, logoDataUrl] = await Promise.all([
    loadJsPdf(),
    loadAutoTable(),
    loadClubLogoDataUrl(),
  ]);
  const autoTable = autoTableMod.default;
  const { bajas, licencias } = bajaLicenciaLists(rows);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const generatedAt = new Date().toLocaleString('es-AR');
  const startY = drawReportHeader(doc, {
    title: 'Bajas y licencias',
    subtitle: 'Padrón de socios dados de baja y de socios con licencia',
    metaLine: `${bajas.length.toLocaleString('es-AR')} bajas · ${licencias.length.toLocaleString('es-AR')} licencias · ${generatedAt}`,
    logoDataUrl,
  });

  const table = {
    head: [BAJA_LICENCIA_HEADERS],
    styles: { fontSize: 8, cellPadding: 2, overflow: 'linebreak', valign: 'middle' },
    headStyles: { fillColor: BRAND.green, textColor: BRAND.cream, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [245, 247, 245] },
    margin: { left: 14, right: 14, bottom: 16 },
  };

  autoTable(doc, { ...table, startY, body: tableBody(bajas) });

  let y = (doc.lastAutoTable?.finalY || startY) + 8;
  if (y > doc.internal.pageSize.getHeight() - 40) {
    doc.addPage();
    y = 16;
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(20, 20, 20);
  doc.text('Licencias', 14, y);
  autoTable(doc, { ...table, startY: y + 3, body: tableBody(licencias) });

  drawReportFooter(doc);
  const fileName = stampName('pdf');
  doc.save(fileName);
  return { fileName, bajas: bajas.length, licencias: licencias.length };
}
