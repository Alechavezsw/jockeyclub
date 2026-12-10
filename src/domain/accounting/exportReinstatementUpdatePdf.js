import { loadAutoTable, loadJsPdf } from '../../lib/office.js';
import { formatISODateLongAR, todayISODateAR } from '../../lib/arDate.js';
import { BRAND, drawReportFooter, drawReportHeader, loadClubLogoDataUrl } from '../reports/pdfBrand.js';

export const UPDATE_STATUS = {
  full: 'Mes completo', partial: 'Remanente de un pago parcial', settled: 'Saldado · no se reabre',
  excluded: 'Posterior a la baja · no se cobra',
};
const month = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

export function updatePeriodLabel(period) {
  return month.format(new Date(`${period}-15T12:00:00Z`));
}

export function updateTotals(update) {
  return [
    ['Capital de los meses documentados', update.capitalTotal],
    ['Recargos de los meses documentados', update.surchargeTotal],
    ['Saldo sin período conservado', update.unallocatedBalance],
    ...(update.creditsPreserved > 0 ? [['Crédito ya reflejado en el saldo', update.creditsPreserved]] : []),
    ['Cambio respecto del saldo actual', update.adjustment],
    ['Total actualizado', update.balanceAfter],
  ];
}

/** Exporta la revisión que ya devolvió el servidor, sin recalcular ni confirmar el trámite. */
export async function downloadReinstatementUpdatePdf({ member, balance, update, applied = false, asOf = new Date() }) {
  const [{ jsPDF }, { default: autoTable }, logoDataUrl] = await Promise.all([
    loadJsPdf(), loadAutoTable(), loadClubLogoDataUrl(),
  ]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const day = todayISODateAR(asOf);
  const status = applied ? 'Actualización aplicada' : update.available ? 'Propuesta de actualización · no acredita pago' : 'Propuesta pendiente de revisión · no acredita pago';
  const heading = {
    title: 'Actualización de deuda', subtitle: `Nº ${member.memberNumber} · ${member.name}`,
    metaLine: `${status} · Emitido el ${formatISODateLongAR(day)}`, logoDataUrl,
  };
  const table = {
    margin: { top: 48, bottom: 18, left: 14, right: 14 },
    theme: 'striped', styles: { font: 'helvetica', fontSize: 9, cellPadding: 2.2, overflow: 'linebreak' },
    headStyles: { fillColor: BRAND.green }, rowPageBreak: 'avoid',
    willDrawPage: () => drawReportHeader(doc, heading),
  };
  const amount = n => {
    if (!Number.isFinite(n)) throw new Error('Falta verificar un importe de la actualización.');
    return money.format(n);
  };
  const detailed = Array.isArray(update.rows) && update.rows.length > 0;
  const totals = detailed ? [['Saldo antes de la actualización', Number(balance)], ...updateTotals(update)] : [['Saldo actual', Number(balance)]];
  const manualRows = (update.rows || []).filter(row => row.source === 'manual');
  if (manualRows.length) {
    const addedTotal=manualRows.reduce((sum,row)=>sum+row.total,0);
    totals.splice(1,0,[`Cuotas agregadas (${manualRows.length}) · subtotal incluido en el total`,addedTotal]);
  }
  autoTable(doc, { ...table, startY: 50, head: [['Resumen', 'Importe']],
    body: totals.map(([label, n]) => [label, amount(n)]), columnStyles: { 1: { halign: 'right' } } });
  const rows = (update.rows || []).map(row => {
    const undated = row.status === 'unallocated';
    return [undated ? 'Sin período' : updatePeriodLabel(row.period),
      `${amount(row.originalTotal)}\nCapital: ${amount(row.originalCapital)}\nRecargo: ${amount(row.originalSurcharge)}`,
      undated ? '—' : amount(row.capital), undated ? '—' : amount(row.surcharge), amount(row.total),
      [undated ? 'Saldo pendiente de conciliación' : row.source === 'manual' ? 'Cuota agregada' : UPDATE_STATUS[row.status], row.reason].filter(Boolean).join('\n')];
  });
  autoTable(doc, { ...table, startY: doc.lastAutoTable.finalY + 5,
    head: detailed ? [['Período', 'Pendiente anterior', 'Capital propuesto', 'Recargo propuesto', 'Total', 'Detalle']] : [['Estado de la actualización']],
    body: detailed ? rows : [[update.reason || 'Pendiente de conciliación.']],
    foot: detailed && update.reason ? [[{ content: update.reason, colSpan: 6 }]] : [],
    showFoot: 'lastPage', footStyles: { fillColor: [242, 246, 244], textColor: BRAND.muted, fontStyle: 'normal' },
    columnStyles: detailed ? { 0: { cellWidth: 30 }, 1: { cellWidth: 44 }, 2: { cellWidth: 34, halign: 'right' },
      3: { cellWidth: 33, halign: 'right' }, 4: { cellWidth: 33, halign: 'right' } } : {} });
  drawReportFooter(doc);
  const name = `actualizacion-deuda-${String(member.memberNumber).replace(/[^\w.-]/g, '_')}-${day}.pdf`;
  doc.save(name);
  return name;
}
