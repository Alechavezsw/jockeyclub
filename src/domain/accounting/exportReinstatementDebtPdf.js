/** Consulta de reincorporación: saldo vigente y antecedentes, sin recalcular cobranzas. */
import { loadAutoTable, loadJsPdf } from '../../lib/office.js';
import { formatISODateLongAR, formatInstantAR, todayISODateAR } from '../../lib/arDate';
import {
  BRAND,
  CLUB_SEDE,
  drawReportFooter,
  drawReportHeader,
  loadClubLogoDataUrl,
} from '../reports/pdfBrand.js';

const ARS = new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2,
});

function formatMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) {
    throw new Error('Falta verificar un importe del desglose antes de generar el PDF.');
  }
  return ARS.format(Number(value));
}

/** El modelo es el mismo que se revisó en pantalla; no consulta ni reconstruye otras cuotas. */
export async function downloadReinstatementDebtPdf({ member, breakdown, asOf = new Date() }) {
  if (!member || !breakdown || !Array.isArray(breakdown.current?.rows)
      || (breakdown.history && !Array.isArray(breakdown.history.rows))) {
    throw new Error('Consultá el estado de cuenta antes de generar el PDF.');
  }
  formatMoney(breakdown.balance);
  const [{ jsPDF }, { default: autoTable }, logoDataUrl] = await Promise.all([
    loadJsPdf(), loadAutoTable(), loadClubLogoDataUrl(),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const memberNumber = String(member.memberId || member.memberNumber || '').trim();
  const name = String(member.name || 'Socio').trim();
  const day = todayISODateAR(asOf);
  let lastHeaderPage = 0;
  const header = () => {
    lastHeaderPage = doc.getNumberOfPages();
    return drawReportHeader(doc, {
      title: 'Detalle de cuenta · Reincorporación',
      subtitle: `${CLUB_SEDE} · Nº ${memberNumber || '—'}`,
      metaLine: `Consulta al ${formatISODateLongAR(day)}`,
      logoDataUrl,
    });
  };
  let y = header() + 2;

  function ensureSpace(height) {
    if (y + height > pageH - 20) {
      doc.addPage();
      y = header() + 2;
    }
  }

  function paragraph(text, { bold = false, size = 9, color = [40, 40, 40], gap = 3 } = {}) {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    const lines = doc.splitTextToSize(String(text), pageW - 28);
    for (const line of lines) {
      ensureSpace(5);
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(size);
      doc.setTextColor(...color);
      doc.text(line, 14, y);
      y += 4.8;
    }
    y += gap;
  }

  function amountLine(label, amount, bold = false) {
    const value = formatMoney(amount);
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9);
    const lines = doc.splitTextToSize(label, pageW - 80);
    ensureSpace(lines.length * 5 + 3);
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...(bold ? BRAND.green : [40, 40, 40]));
    doc.text(lines, 14, y);
    doc.text(value, pageW - 14, y, { align: 'right' });
    y += lines.length * 5 + 3;
  }

  function table(head, body, columnStyles) {
    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14, top: 52, bottom: 20 },
      head: [head],
      body,
      theme: 'striped',
      styles: { font: 'helvetica', fontSize: 8, cellPadding: 2.2, overflow: 'linebreak' },
      headStyles: { fillColor: BRAND.green, textColor: [255, 255, 255] },
      alternateRowStyles: { fillColor: [247, 249, 248] },
      columnStyles,
      rowPageBreak: 'avoid',
      willDrawPage: () => { if (doc.getNumberOfPages() > lastHeaderPage) header(); },
    });
    y = doc.lastAutoTable.finalY + 7;
  }

  paragraph(`Nº ${memberNumber || '—'} · ${name}`, { bold: true, size: 11, color: BRAND.green });
  if (member.documentNumber) paragraph(`Documento: ${member.documentNumber}`);
  amountLine('Saldo actual en Connect', breakdown.balance, true);
  if (breakdown.balance < -0.009) {
    paragraph('La ficha tiene saldo a favor. El antecedente histórico no vuelve a generar deuda.');
  } else if (breakdown.balance <= 0.009) {
    paragraph('La ficha no registra deuda en su saldo actual. Los antecedentes se conservan para consulta.');
  }
  if (breakdown.isDependent) {
    paragraph(`La cuota social familiar corresponde al titular Nº ${breakdown.principalNumber}. Este informe muestra la cuenta propia del integrante y no suma la del titular.`);
  }

  const current = breakdown.current;
  if (current.rows.length) {
    ensureSpace(24);
    paragraph('Movimientos pendientes documentados', { bold: true, size: 10, color: BRAND.green });
    table(
      ['Período', 'Concepto / observación', 'Importe original', 'Cobrado', 'Pendiente'],
      current.rows.map(row => [
        row.periodLabel || 'Sin período',
        [row.concept, row.status, row.detail].filter(Boolean).join('\n'),
        formatMoney(row.amount), formatMoney(row.collected), formatMoney(row.pending),
      ]),
      { 0: { cellWidth: 27 }, 1: { cellWidth: 65 }, 2: { halign: 'right', cellWidth: 30 }, 3: { halign: 'right', cellWidth: 30 }, 4: { halign: 'right', cellWidth: 30 } },
    );
    amountLine('Total pendiente documentado en el libro', current.total);
    if (Math.abs(current.difference) > 0.009) {
      amountLine('Diferencia entre el saldo actual y el libro', current.difference);
      paragraph('Esta diferencia requiere conciliación; no se distribuye entre meses sin respaldo.', { color: BRAND.muted });
    }
  } else if (breakdown.balance > 0.009) {
    paragraph('El libro actual no contiene un desglose mensual de este saldo.', { color: BRAND.muted });
  }

  const history = breakdown.history;
  if (history) {
    ensureSpace(30);
    paragraph('Antecedente histórico de deuda', { bold: true, size: 10, color: BRAND.green });
    paragraph('Importes del historial de LILA. Explican el origen de la cuenta y no se suman al saldo actual.', { color: BRAND.muted });
    if (history.builtAt) paragraph(`Reconstrucción del historial: ${formatInstantAR(history.builtAt)}`, { size: 8, color: BRAND.muted });
    if (history.rows.length) {
      table(
        ['Período informado', 'Concepto', 'Importe histórico', 'Estado / observación'],
        history.rows.map(row => [
          row.periodLabel || 'Sin período',
          row.concept || 'Antecedente de deuda',
          formatMoney(row.amount),
          [row.status, row.detail].filter(Boolean).join('\n'),
        ]),
        { 0: { cellWidth: 30 }, 1: { cellWidth: 46 }, 2: { halign: 'right', cellWidth: 33 }, 3: { cellWidth: 73 } },
      );
    } else {
      paragraph('El antecedente disponible no identifica períodos mensuales.');
    }
    amountLine('Total del antecedente histórico', history.total, true);
    if (Math.abs(Number(history.total) - Number(history.documentedTotal)) > 0.009) {
      amountLine('Suma del detalle histórico disponible', history.documentedTotal);
      amountLine('Diferencia del antecedente respecto de su detalle', Number(history.total) - Number(history.documentedTotal));
    }
    amountLine('Diferencia entre deuda actual e histórico', history.difference);
    const observations = [...new Set([...(history.flags || []), history.blockReason].filter(Boolean))];
    if (observations.length) {
      ensureSpace(14);
      paragraph('Observaciones del historial', { bold: true, color: BRAND.green });
      for (const observation of observations) paragraph(observation, { size: 8, color: BRAND.muted });
    }
    paragraph('Los saldos acumulados y los importes sin período conservan su identificación. Los recargos históricos no se aplican como un nuevo cargo.', { size: 8, color: BRAND.muted });
  } else {
    paragraph('No hay un antecedente histórico desglosado disponible para esta ficha.', { color: BRAND.muted });
  }
  paragraph('Consulta informativa de la cuenta. No registra un pago ni modifica cuotas o saldos.', { size: 8, color: BRAND.muted });
  drawReportFooter(doc);
  const safeNumber = memberNumber.replace(/[^\w.-]+/g, '_') || 'sin_numero';
  const fileName = `deuda_reincorporacion_${safeNumber}_${day}.pdf`;
  doc.save(fileName);
  return fileName;
}
