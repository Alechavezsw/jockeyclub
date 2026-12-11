/**
 * Comprobante de una venta de lugares de fiesta, con el QR que se controla en
 * portería. El QR lleva el código secreto de la venta: sólo el servidor puede
 * confirmar que es auténtico, y sirve para un único ingreso del grupo.
 */

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QRCodeCanvas } from 'qrcode.react';
import { loadJsPdf } from '../../lib/office.js';
import { loadClubLogoDataUrl, CLUB_NAME } from '../reports/pdfBrand';
import {
  fiestaTicketPayload,
  formatTicketCode,
  guestLabel,
  salePaymentLabel,
} from './fiestaZones.js';
import { tablesLabel } from './fiestaTables.js';

const NAVY = [17, 38, 74];
const CREAM = [244, 233, 207];
const INK = [24, 28, 36];
const MUTED = [96, 104, 118];

function hexToRgb(hex = '#2f9a3c') {
  const v = String(hex).replace('#', '');
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) || 0);
}

function textOn(rgb) {
  const [r, g, b] = rgb.map((c) => c / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.62 ? [61, 47, 0] : [255, 255, 255];
}

/** Dibuja el QR en un canvas fuera de pantalla y lo devuelve como imagen. */
function qrDataUrl(value, size = 720) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;';
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() => {
      root.render(createElement(QRCodeCanvas, { value, size, level: 'M', marginSize: 2 }));
    });
    const canvas = host.querySelector('canvas');
    return canvas ? canvas.toDataURL('image/png') : null;
  } finally {
    root.unmount();
    host.remove();
  }
}

function money(n) {
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(Number(n) || 0);
}

function eventWhen(startsAt) {
  if (!startsAt) return '';
  const d = new Date(startsAt);
  if (Number.isNaN(d.getTime())) return '';
  const opts = { timeZone: 'America/Argentina/Buenos_Aires' };
  const day = d.toLocaleDateString('es-AR', { ...opts, weekday: 'long', day: 'numeric', month: 'long' });
  const time = d.toLocaleTimeString('es-AR', { ...opts, hour: '2-digit', minute: '2-digit', hour12: false });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} · ${time} h`;
}

function stamp(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('es-AR', {
    timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

/** Arma el PDF. Devuelve el documento (para pruebas) y lo descarga salvo `download: false`. */
export async function exportFiestaTicketPdf({ sale, event, zone, titularName, download = true }) {
  const payload = fiestaTicketPayload(sale);
  if (!payload) throw new Error('Esta venta no tiene código de comprobante.');
  const { jsPDF } = await loadJsPdf();
  const [logo, qr] = await Promise.all([loadClubLogoDataUrl(), Promise.resolve(qrDataUrl(payload))]);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [120, 200] });
  const W = doc.internal.pageSize.getWidth();
  const cx = W / 2;

  // Banda superior, como el flyer: azul pileta con el escudo en medalla blanca.
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, W, 50, 'F');
  if (logo) {
    doc.setFillColor(255, 255, 255);
    doc.circle(cx, 14, 9.6, 'F');
    doc.addImage(logo, 'PNG', cx - 8.4, 5.6, 16.8, 16.8);
  }
  doc.setTextColor(...CREAM);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.5);
  doc.text('ENTRADA · SECTOR PILETA', cx, 29, { align: 'center', charSpace: 0.6 });
  doc.setFont('times', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(255, 255, 255);
  doc.text(event?.title || 'Fiesta', cx, 37, { align: 'center', maxWidth: W - 16 });
  doc.setFont('times', 'italic');
  doc.setFontSize(9.5);
  doc.setTextColor(...CREAM);
  doc.text(eventWhen(event?.startsAt), cx, 44, { align: 'center' });

  // Zona con su color.
  const zoneRgb = hexToRgb(zone?.color);
  const where = tablesLabel(sale.tableSeats);
  const label = [(zone?.name || 'Zona').toUpperCase(), where ? where.toUpperCase() : null,
    `${sale.guestsCount} ${sale.guestsCount === 1 ? 'ENTRADA' : 'ENTRADAS'}`].filter(Boolean).join('  ·  ');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  const pillW = doc.getTextWidth(label) + 14;
  doc.setFillColor(...zoneRgb);
  doc.roundedRect(cx - pillW / 2, 55, pillW, 9, 4.5, 4.5, 'F');
  doc.setTextColor(...textOn(zoneRgb));
  doc.text(label, cx, 61, { align: 'center' });

  // QR.
  const qrSize = 58;
  if (qr) doc.addImage(qr, 'PNG', cx - qrSize / 2, 68, qrSize, qrSize);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...MUTED);
  doc.text('Presentá este QR en la entrada. Vale para un solo ingreso del grupo.', cx, 130, { align: 'center' });

  // Código secreto en grupos, para verificarlo a mano si hace falta.
  doc.setFont('courier', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(...INK);
  const groups = formatTicketCode(sale.ticketCode).split(' ');
  doc.text(groups.slice(0, 8).join(' '), cx, 136, { align: 'center' });
  doc.text(groups.slice(8).join(' '), cx, 140, { align: 'center' });

  // Datos de la compra.
  let y = 148;
  doc.setDrawColor(220, 214, 198);
  doc.setLineWidth(0.3);
  doc.line(10, y - 3, W - 10, y - 3);
  const row = (k, v) => {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(...MUTED);
    doc.text(k, 12, y);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...INK);
    doc.text(String(v || '—'), W - 12, y, { align: 'right', maxWidth: W - 44 });
    y += 5;
  };
  row('Compra', `${titularName || sale.memberName || 'Socio'}${sale.memberNumber ? ` · Nº ${sale.memberNumber}` : ''}`);
  row('Pagó', `${money(sale.amountPaid)} · ${salePaymentLabel(sale, money)}`);
  row('Fecha', stamp(sale.registeredAt));
  if (where) row('Mesa', `${zone?.name || 'Zona'} · ${where}`);
  row('Venta', String(sale.id).slice(0, 8).toUpperCase());

  // Quiénes van: los invitados sin nombre se agrupan.
  const people = sale.attendees || [];
  if (people.length) {
    const named = people.filter((p) => guestLabel(p) !== 'Invitado sin nombre').map((p) => (
      p.kind === 'socio' ? `${p.name}${p.memberNumber ? ` (Nº ${p.memberNumber})` : ''}` : `${p.name} (invitado)`
    ));
    const unnamed = people.length - named.length;
    if (unnamed > 0) named.push(`${unnamed} ${unnamed === 1 ? 'invitado sin nombre' : 'invitados sin nombre'}`);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...MUTED);
    doc.text('Van', 12, y + 1);
    doc.setTextColor(...INK);
    const lines = doc.splitTextToSize(named.join(' · '), W - 34);
    doc.text(lines.slice(0, 5), 22, y + 1);
  }

  // Pie.
  doc.setFillColor(...NAVY);
  doc.rect(0, 192, W, 8, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.4);
  doc.setTextColor(...CREAM);
  doc.text(CLUB_NAME.toUpperCase(), cx, 197, { align: 'center', charSpace: 0.5 });

  if (download) {
    const who = (titularName || sale.memberName || 'socio').replace(/[^\p{L}\p{N} ]/gu, '').trim();
    doc.save(`Entrada ${event?.title || 'fiesta'} - ${who}.pdf`);
  }
  return doc;
}
