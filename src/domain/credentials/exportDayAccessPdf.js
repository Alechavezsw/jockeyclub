import { loadAutoTable, loadJsPdf } from '../../lib/office.js';
import {
  BRAND,
  drawReportFooter,
  drawReportHeader,
  loadClubLogoDataUrl,
} from '../reports/pdfBrand';
import { clubDayOfAccessLog, normalizeAccessLog } from './accessLog';

/** Hora de ingreso en 24 h, con minutos. «14:5» o «14:05:03» quedan «14:05». */
export function accessEntryClock(time) {
  const match = String(time || '').match(/(\d{1,2}):(\d{2})/);
  if (!match) return '—';
  const hour = Math.min(23, Number(match[1]));
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

function dayHeading(iso) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  if (!y || !m || !d) return iso || '';
  const label = new Date(y, m - 1, d, 12).toLocaleDateString('es-AR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function dayAccessRows(logs = [], day) {
  return (logs || [])
    .map(normalizeAccessLog)
    .filter((log) => clubDayOfAccessLog(log) === day)
    .toSorted((a, b) => accessEntryClock(a.time).localeCompare(accessEntryClock(b.time))
      || String(a.memberName || '').localeCompare(String(b.memberName || ''), 'es'))
    .map((log) => ({
      time: accessEntryClock(log.time),
      member: log.memberName || '—',
      memberId: log.memberId ? String(log.memberId) : '—',
      group: log.group || '—',
      activity: log.activity || '—',
      status: log.status === 'granted' ? 'Autorizado' : 'Denegado',
      granted: log.status === 'granted',
      detail: log.notes || log.role || '—',
    }));
}

/** PDF del día: cada ingreso con la hora y los minutos. */
export async function exportDayAccessPdf(logs = [], { day, fileName } = {}) {
  const [{ jsPDF }, autoTableMod, logoDataUrl] = await Promise.all([
    loadJsPdf(),
    loadAutoTable(),
    loadClubLogoDataUrl(),
  ]);
  const autoTable = autoTableMod.default;
  const rows = dayAccessRows(logs, day);
  const granted = rows.filter((row) => row.granted).length;
  const denied = rows.length - granted;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const generatedAt = new Date().toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const stamp = String(day || '').replace(/-/g, '');
  const downloadName = fileName || `jockey_club_ingresos_${stamp || 'dia'}.pdf`;

  const startY = drawReportHeader(doc, {
    title: 'Ingresos del día',
    subtitle: dayHeading(day),
    metaLine: `${rows.length} ingreso${rows.length === 1 ? '' : 's'}  ·  ${granted} autorizados  ·  ${denied} denegados  ·  ${generatedAt}`,
    logoDataUrl,
  });

  autoTable(doc, {
    startY,
    head: [['Hora', 'Socio', 'Nº', 'Grupo', 'Actividad', 'Estado', 'Detalle']],
    body: rows.length
      ? rows.map((row) => [row.time, row.member, row.memberId, row.group, row.activity, row.status, row.detail])
      : [['—', 'Sin ingresos este día', '', '', '', '', '']],
    styles: {
      fontSize: 8,
      cellPadding: 1.8,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: BRAND.green,
      textColor: BRAND.cream,
      fontStyle: 'bold',
    },
    alternateRowStyles: { fillColor: [248, 246, 240] },
    columnStyles: {
      0: { cellWidth: 16, fontStyle: 'bold', halign: 'center' },
      1: { cellWidth: 42 },
      2: { cellWidth: 18 },
      3: { cellWidth: 22 },
      4: { cellWidth: 28 },
      5: { cellWidth: 24 },
      6: { cellWidth: 'auto', fontSize: 7.5 },
    },
    margin: { left: 12, right: 12 },
    didParseCell(data) {
      if (data.section !== 'body' || data.column.index !== 5 || !rows.length) return;
      const grantedRow = rows[data.row.index]?.granted;
      data.cell.styles.textColor = grantedRow === false ? [180, 40, 40] : [20, 120, 80];
    },
  });

  drawReportFooter(doc);
  doc.save(downloadName);
  return downloadName;
}
