/**
 * Reporte completo de una fiesta: por mesa cuántas personas y de quién, importes
 * por zona, medios de cobro y monto final. En PDF (para imprimir) y en Excel
 * (para trabajar los números).
 */
import { loadAutoTable, loadJsPdf, loadXlsx } from '../../lib/office.js';
import { loadClubLogoDataUrl, CLUB_NAME } from '../reports/pdfBrand';
import { paymentMethodLabel } from './fiestaZones.js';
import { tablesLabel } from './fiestaTables.js';

const NAVY = [17, 38, 74];
const CREAM = [244, 233, 207];
const INK = [24, 28, 36];
const MUTED = [96, 104, 118];

function money(n) {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Number(n) || 0);
}

function hexToRgb(hex = '#2f9a3c') {
  const v = String(hex).replace('#', '');
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) || 0);
}

/** El color de la zona como texto sobre fondo claro: los colores claros se oscurecen. */
function readableOnWhite(hex) {
  const rgb = hexToRgb(hex);
  const lum = (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
  return lum > 0.55 ? rgb.map((c) => Math.round(c * 0.62)) : rgb;
}

function byName(rows) {
  return [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name), 'es'));
}

function when(iso, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
  });
}

function fileBase(event) {
  return `Reporte ${event?.title || 'fiesta'}`.replace(/[^\p{L}\p{N} ._-]/gu, '').trim();
}

/** PDF A4: portada con totales, una tabla por zona con sus mesas, compradores y medios de cobro. */
export async function exportFiestaReportPdf(report, { download = true } = {}) {
  const [{ jsPDF }, autoTableMod, logo] = await Promise.all([loadJsPdf(), loadAutoTable(), loadClubLogoDataUrl()]);
  const autoTable = autoTableMod.default || autoTableMod.autoTable;
  const { event, zones, totals, byMethod, buyers } = report;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const W = doc.internal.pageSize.getWidth();
  const M = 14;

  doc.setFillColor(...NAVY);
  doc.rect(0, 0, W, 34, 'F');
  if (logo) {
    doc.setFillColor(255, 255, 255);
    doc.circle(M + 9, 17, 10, 'F');
    doc.addImage(logo, 'PNG', M + 1.5, 9.5, 15, 15);
  }
  doc.setTextColor(...CREAM);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.text('REPORTE DE VENTAS · FIESTA', M + 24, 13, { charSpace: 0.5 });
  doc.setFont('times', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(255, 255, 255);
  doc.text(event?.title || 'Fiesta', M + 24, 21, { maxWidth: W - M * 2 - 24 });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...CREAM);
  doc.text(`${when(event?.startsAt)} h${event?.location ? ` · ${event.location}` : ''}`, M + 24, 27.5);
  doc.text(`Emitido ${when(new Date().toISOString())}`, W - M, 27.5, { align: 'right' });

  // Totales del evento.
  const cards = [
    ['Entradas vendidas', `${totals.sold} de ${totals.capacity}`],
    ['Compradores', String(totals.buyers)],
    ['Mesas ocupadas', totals.tables ? `${totals.tablesUsed} de ${totals.tables}` : '—'],
    ['Monto final', money(totals.amount)],
  ];
  const cw = (W - M * 2 - 9) / 4;
  cards.forEach(([k, v], i) => {
    const x = M + i * (cw + 3);
    doc.setFillColor(245, 242, 234);
    doc.roundedRect(x, 40, cw, 17, 2.5, 2.5, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(k.toUpperCase(), x + 3.5, 45.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(i === 3 ? 12.5 : 12);
    doc.setTextColor(...INK);
    doc.text(v, x + 3.5, 53);
  });

  const head = { fillColor: NAVY, textColor: 255, fontStyle: 'bold', fontSize: 8 };
  const base = { fontSize: 8, cellPadding: 1.8, textColor: INK, lineColor: [225, 220, 208], lineWidth: 0.1 };

  // Importes por zona.
  autoTable(doc, {
    startY: 63,
    head: [['Zona', 'Precio', 'Vendidas', 'Libres', 'Mesas', 'Importe']],
    body: zones.map((z) => [z.name, money(z.price), String(z.sold), String(z.free),
      z.tables.length ? `${z.tables.filter((t) => t.sold > 0).length} de ${z.tables.length}` : '—', money(z.amount)]),
    foot: [['Total', '', String(totals.sold), String(totals.free), totals.tables ? `${totals.tablesUsed} de ${totals.tables}` : '—', money(totals.amount)]],
    headStyles: head,
    footStyles: { ...head, fillColor: [234, 228, 212], textColor: INK },
    styles: base,
    columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'center' }, 5: { halign: 'right' } },
    margin: { left: M, right: M },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 0) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = readableOnWhite(zones[data.row.index]?.color);
      }
      if (data.section === 'foot' && data.column.index > 0) data.cell.styles.halign = data.column.index === 4 ? 'center' : 'right';
    },
  });

  // Medios de cobro.
  const methods = Object.entries(byMethod).filter(([, v]) => v > 0);
  if (methods.length) {
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 6,
      head: [['Medio de cobro', 'Importe']],
      body: methods.map(([m, v]) => [paymentMethodLabel(m), money(v)]),
      foot: [['Monto final', money(totals.amount)]],
      headStyles: head,
      footStyles: { ...head, fillColor: [234, 228, 212], textColor: INK },
      styles: base,
      columnStyles: { 1: { halign: 'right' } },
      didParseCell: (data) => { if (data.section === 'foot' && data.column.index === 1) data.cell.styles.halign = 'right'; },
      tableWidth: 90,
      margin: { left: M },
    });
  }

  // Mesas de cada zona.
  for (const z of zones) {
    if (!z.tables.length && !z.unassigned.length) continue;
    let y = doc.lastAutoTable.finalY + 9;
    if (y > 260) { doc.addPage(); y = 18; }
    const rgb = hexToRgb(z.color);
    doc.setFillColor(...rgb);
    doc.roundedRect(M, y - 4.5, 3, 6, 1, 1, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    doc.text(`${z.name} · mesas`, M + 5, y);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...MUTED);
    doc.text(`${z.sold} personas · ${money(z.amount)}`, W - M, y, { align: 'right' });
    const body = z.tables.length
      ? z.tables.map((t) => [`Mesa ${t.number}`, `${t.sold} / ${t.seats}`, t.buyers.map((b) => `${b.name} (${b.seats})`).join(', ') || 'Libre', money(t.amount)])
      : z.unassigned.map((u) => ['Sin mesa', String(u.seats), u.name, money(u.amount)]);
    autoTable(doc, {
      startY: y + 3,
      head: [['Mesa', 'Personas', 'Socios que compraron', 'Importe']],
      body,
      headStyles: { ...head, fillColor: rgb, textColor: z.ink === '#ffffff' ? 255 : [61, 47, 0] },
      styles: base,
      columnStyles: { 0: { cellWidth: 20, fontStyle: 'bold' }, 1: { cellWidth: 20, halign: 'center' }, 3: { cellWidth: 26, halign: 'right' } },
      margin: { left: M, right: M },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 2 && data.cell.raw === 'Libre') data.cell.styles.textColor = MUTED;
      },
    });
  }

  // Compradores.
  if (buyers.length) {
    let y = doc.lastAutoTable.finalY + 9;
    if (y > 255) { doc.addPage(); y = 18; }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...INK);
    doc.text('Compradores', M, y);
    autoTable(doc, {
      startY: y + 3,
      head: [['Socio', 'Nº', 'Ubicación', 'Entradas', 'Compras', 'Pagó']],
      body: byName(buyers).map((b) => [b.name, b.number || '—',
        b.places.map((p) => `${p.zone?.name || 'Zona'}${p.table ? ` · Mesa ${p.table}` : ''} (${p.seats})`).join(', '),
        String(b.tickets), String(b.purchases.length), money(b.paid)]),
      headStyles: head,
      styles: base,
      columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right' } },
      margin: { left: M, right: M },
    });
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(...MUTED);
    doc.text(`${CLUB_NAME} · ${event?.title || ''}`, M, 290);
    doc.text(`Página ${i} de ${pages}`, W - M, 290, { align: 'right' });
  }
  if (download) doc.save(`${fileBase(event)}.pdf`);
  return doc;
}

/** Excel con cuatro hojas: Resumen, Mesas, Compradores y Ventas (una fila por compra). */
export async function exportFiestaReportXlsx(report, { download = true } = {}) {
  const XLSX = await loadXlsx();
  const { event, zones, totals, byMethod, buyers } = report;
  const wb = XLSX.utils.book_new();

  const resumen = [
    [event?.title || 'Fiesta'],
    [`${when(event?.startsAt)} h`],
    [],
    ['Zona', 'Precio por entrada', 'Lugares', 'Vendidas', 'Libres', 'Mesas', 'Mesas ocupadas', 'Importe'],
    ...zones.map((z) => [z.name, z.price, z.capacity, z.sold, z.free, z.tables.length, z.tables.filter((t) => t.sold > 0).length, z.amount]),
    ['Total', '', totals.capacity, totals.sold, totals.free, totals.tables, totals.tablesUsed, totals.amount],
    [],
    ['Medio de cobro', 'Importe'],
    ...Object.entries(byMethod).filter(([, v]) => v > 0).map(([m, v]) => [paymentMethodLabel(m), v]),
    ['Monto final', totals.amount],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumen), 'Resumen');

  const mesas = [['Zona', 'Mesa', 'Lugares', 'Personas', 'Libres', 'Socios que compraron', 'Importe']];
  for (const z of zones) {
    for (const t of z.tables) {
      mesas.push([z.name, t.number, t.seats, t.sold, t.free, t.buyers.map((b) => `${b.name} (${b.seats})`).join(', '), t.amount]);
    }
    for (const u of z.unassigned) mesas.push([z.name, 'Sin mesa', '', u.seats, '', u.name, u.amount]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mesas), 'Mesas');

  const compradores = [['Socio', 'Nº', 'Ubicación', 'Entradas', 'Compras', 'Pagó']];
  for (const b of byName(buyers)) {
    compradores.push([b.name, b.number, b.places.map((p) => `${p.zone?.name || 'Zona'}${p.table ? ` · Mesa ${p.table}` : ''} (${p.seats})`).join(', '),
      b.tickets, b.purchases.length, b.paid]);
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(compradores), 'Compradores');

  const ventas = [['Fecha', 'Socio', 'Nº', 'Zona', 'Mesa', 'Entradas', 'Importe', 'Medio', 'Ingresó']];
  for (const b of byName(buyers)) {
    for (const { sale, zone } of [...b.purchases].reverse()) {
      ventas.push([when(sale.registeredAt), b.name, b.number, zone?.name || '', tablesLabel(sale.tableSeats) || '—',
        Number(sale.guestsCount) || 0, Number(sale.amountPaid) || 0, paymentMethodLabel(sale.paymentMethod),
        sale.checkedInAt ? when(sale.checkedInAt) : '']);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ventas), 'Ventas');

  if (download) XLSX.writeFile(wb, `${fileBase(event)}.xlsx`);
  return wb;
}
