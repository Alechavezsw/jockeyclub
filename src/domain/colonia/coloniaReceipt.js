/**
 * Comprobante de inscripción a Colonia. No es factura ni cuota social.
 */

import { coloniaMethodLabel, COLONIA_CHARGE_CONCEPTS } from './coloniaConstants';
import { allocateColoniaPayments, moneyArs } from './coloniaLedger';
import { coloniaPlanChargedPerPupil } from './coloniaTariffs';
import { loadJsPdf } from '../../lib/office';
import {
  CLUB_NAME,
  CLUB_SEDE,
  drawReportFooter,
  drawReportHeader,
  loadClubLogoDataUrl,
} from '../reports/pdfBrand';

const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

const PLAN_LABELS = {
  cuota: 'Mes a mes',
  temporada: 'Temporada',
  promo_2: '2 hermanos',
  promo_3: '3 hermanos',
  hermano_4: '4º hermano · solo inscripción',
};

export function coloniaPlanLabel(planKey) {
  return PLAN_LABELS[planKey] || String(planKey || 'Plan');
}

export function coloniaPlanIsPromo(planKey) {
  return planKey === 'promo_2' || planKey === 'promo_3' || planKey === 'hermano_4';
}

export function coloniaReceiptMonthLabel(planKey, when = new Date()) {
  if (planKey === 'temporada' || planKey === 'hermano_4') return 'Temporada 2026/2027';
  if (planKey === 'promo_2' || planKey === 'promo_3') return 'Colonia 2026/2027';
  let date = when instanceof Date ? when : new Date(when);
  if(date.getFullYear()===2026 && date.getMonth()===10) date=new Date(2026,11,1);
  const month = MONTHS[date.getMonth()] || '';
  const titled = month ? month.charAt(0).toUpperCase() + month.slice(1) : '—';
  return `${titled} de ${date.getFullYear()}`;
}

function money(n) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(n) || 0);
}

function pupilName(pupil) {
  return String(pupil?.fullName || pupil?.full_name || '').trim() || 'Alumno';
}

/** Detalle imprimible de una inscripción ya cobrada. */
export function buildColoniaEnrollmentReceipt({
  pupils = [],
  planKey = 'cuota',
  memberKind = 'socio',
  inscriptionAmount = 0,
  planAmount = 0,
  interestAmount = 0,
  socioName = '',
  socioNumber = '',
  method = 'efectivo',
  paymentStatus = 'confirmed',
  when = new Date(),
  cardPlanLabel = '',
  cardInstallments = 0,
  fourthIndex = 3,
  cardInterestFree = false,
  cardFinancingAmount = 0,
} = {}) {
  const month = coloniaReceiptMonthLabel(planKey, when);
  const promo = coloniaPlanIsPromo(planKey);
  const planLabel = coloniaPlanLabel(planKey);
  const names = (pupils || []).map(pupilName).filter(Boolean);
  const inscription = Math.round(Number(inscriptionAmount) || 0);
  const plan = planKey === 'hermano_4' ? 0 : Math.round(Number(planAmount) || 0);
  const perPupil = coloniaPlanChargedPerPupil(memberKind, planKey);
  const interest = Math.round(Number(interestAmount) || 0);
  const lines = [];
  for (const name of names) {
    if (inscription > 0) {
      lines.push({
        concept: 'Inscripción',
        detail: 'Incluye remera',
        alumno: name,
        mes: month,
        amount: inscription,
      });
    }
  }
  if (plan > 0) {
    const planNames = perPupil ? names.filter((_, index) => index !== fourthIndex) : [names.join(', ') || '—'];
    for (const name of planNames) {
      lines.push({
        concept: promo ? 'Promoción' : (planKey === 'temporada' ? 'Temporada' : 'Cuota Colonia'),
        detail: planLabel,
        alumno: name,
        mes: month,
        amount: plan,
      });
    }
  }
  if (interest > 0) {
    lines.push({
      concept: 'Interés',
      detail: '15 % desde diciembre, cuota después del 10',
      alumno: names.join(', ') || '—',
      mes: month,
      amount: interest,
    });
  }
  const total = lines.reduce((sum, line) => sum + line.amount, 0);
  const isSocio = memberKind !== 'no_socio';
  return {
    club: CLUB_NAME,
    concept: 'Colonia de Verano',
    fiscalNote: 'Recibo interno de Colonia. No es la cuota social ni una factura.',
    alumnos: names,
    socioName: String(socioName || '').trim() || '—',
    /** Etiqueta de la persona a cargo: Socio solo si la ficha es de socio. */
    responsibleLabel: isSocio ? 'Socio' : 'Responsable',
    socioNumber: isSocio ? (String(socioNumber || '').replace(/\D/g, '').replace(/^0+/, '') || '—') : '',
    socioKind: isSocio ? 'Socio' : 'No socio',
    isSocio,
    month,
    planKey,
    planLabel,
    promo,
    promoLabel: promo ? `Sí · ${planLabel}` : 'No',
    method: coloniaMethodLabel(method),
    methodKey: method,
    cardPlanLabel: String(cardPlanLabel || '').trim(),
    cardInstallments: Math.max(0, Math.round(Number(cardInstallments) || 0)),
    cardInterestFree: cardInterestFree === true,
    cardFinancingAmount: Math.round(Number(cardFinancingAmount) || 0),
    paymentStatus,
    paymentLabel: paymentStatus === 'confirmed' ? 'Acreditado' : 'Pendiente de confirmar',
    lines,
    total,
    when,
  };
}

function enrollmentRowId(row) {
  return row?.enrollment_id || row?.enrollmentId || null;
}

function isConfirmedColoniaPayment(payment) {
  const status = String(payment?.status || '');
  return status === 'confirmed' || status === 'confirmado';
}

function isLiveColoniaCharge(charge) {
  return String(charge?.status || 'posted') !== 'void';
}

/** Comprobante de una operación confirmada, no del saldo acumulado.
 * Si no existe detalle histórico imputable, conserva el importe real sin
 * inventar cargos, meses ni conceptos. Las operaciones conjuntas mantienen su recibo.
 */
export function buildColoniaPaidReceiptFromEnrollment({
  enrollment, charges = [], payments = [], paymentId = null,
  socioName = '', socioNumber = '', when = new Date(),
} = {}) {
  if (!enrollment?.id) return null;
  const student = enrollment.student || {};
  const guardian = enrollment.guardian || {};
  const planKey = enrollment.plan_key || enrollment.planKey || 'cuota';
  const kind = student.member_kind || student.memberKind || 'socio';
  const ownCharges = charges.filter(c => enrollmentRowId(c) === enrollment.id && isLiveColoniaCharge(c));
  const confirmed = payments.filter(p => enrollmentRowId(p) === enrollment.id && isConfirmedColoniaPayment(p));
  const paidAt = p => p.confirmed_at || p.confirmedAt || p.created_at || p.createdAt || '';
  const chosen = paymentId != null ? confirmed.find(p => String(p.id) === String(paymentId)) :
    confirmed.toSorted((a,b) => String(paidAt(b)).localeCompare(String(paidAt(a))) || String(b.id).localeCompare(String(a.id)))[0];
  if (!chosen) return null;
  if (chosen.meta?.accountReceiptId) return { accountReceiptId: chosen.meta.accountReceiptId };
  if (chosen.meta?.familyOperationId) return { familyId: chosen.meta.familyOperationId };
  const total = moneyArs(chosen.amount);
  if (total <= 0) return null;
  const ordered = confirmed.toSorted((a,b) => String(a.created_at || a.createdAt || '').localeCompare(String(b.created_at || b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
  const index = ordered.indexOf(chosen);
  const before = allocateColoniaPayments({ charges: ownCharges, payments: ordered.slice(0,index) });
  const after = allocateColoniaPayments({ charges: ownCharges, payments: ordered.slice(0,index+1) });
  const date = paidAt(chosen) ? new Date(paidAt(chosen)) : when;
  const base = buildColoniaEnrollmentReceipt({
    pupils: [student], planKey, memberKind: kind,
    socioName: socioName || guardian.full_name || guardian.fullName || '',
    socioNumber: socioNumber || student.member_number || student.memberNumber || '',
    method: chosen.method || 'efectivo', paymentStatus:'confirmed', when:date,
  });
  const lines = [];
  // El recibo de un anticipo documentado no cambia cuando se liquida el mes futuro.
  const advance=Math.min(total,Math.max(0,moneyArs(chosen.meta?.coloniaAdvanceCorrection?.amount)));
  let remaining = moneyArs(total-advance);
  for (let i=0;i<after.length;i++) {
    const row = after[i];
    const applied = Math.min(remaining, Math.max(0,moneyArs(row.paid - before[i].paid)));
    if (applied <= 0) continue;
    const label = row.concept === 'colonia_cuota' ? 'Cuota Colonia' : (COLONIA_CHARGE_CONCEPTS[row.concept] || row.label);
    const mes = row.month ? (row.concept === 'colonia_cuota' ? coloniaReceiptMonthLabel('cuota', new Date(row.month+'-15T12:00:00-03:00')) : row.month) : 'Sin período identificado';
    lines.push({ concept:label, detail:'', alumno:pupilName(student), mes, amount:applied });
    remaining=moneyArs(remaining-applied);
  }
  if (remaining>0) lines.push({concept:'Pago Colonia', detail:'Imputación histórica no identificada', alumno:pupilName(student), mes:'Sin período identificado', amount:remaining});
  if(advance>0) lines.push({concept:'Anticipo Colonia',detail:'Saldo a favor para próximas cuotas (rectificación de noviembre)',alumno:pupilName(student),mes:'Próxima mensualidad',amount:advance});
  const pos=chosen.meta?.pos || chosen.meta?.card || chosen.meta?.cardFinancing || {};
  const financing=moneyArs(pos.financingAmount);
  return {...base, lines, total, month:[...new Set(lines.map(l=>l.mes))].join(', '),
    receiptNumber:chosen.id ? 'COL-'+chosen.id : undefined, reference:chosen.external_reference || chosen.reference || '',
    paidOn:Number.isNaN(date.getTime())?'':date.toLocaleString('es-AR',{timeZone:'America/Argentina/San_Juan'}),
    cardPlanLabel:pos.planLabel || '', cardInstallments:Number(pos.installments)||0, cardInterestFree:pos.interestFree===true,
    cardFinancingAmount:financing, voucherTotal:pos.voucherTotal!=null?moneyArs(pos.voucherTotal):null,
  };
}

function fileSlug(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

/** Misma referencia y distribución para la impresión original y las copias por alumno. */
export function buildColoniaFamilyReceipt(group) {
  if (group?.state !== 'posted' || !group.items?.length) throw new Error('El cobro familiar todavía no está acreditado.');
  const pos = group.items.find(item => item.pos)?.pos;
  const receipt = buildColoniaEnrollmentReceipt({
    pupils:group.items.map(item => ({fullName:item.name})), planKey:group.plan,
    memberKind:group.memberKind, socioName:group.guardian, method:group.method,
    when:new Date(group.date + 'T12:00:00-03:00'), cardPlanLabel:pos?.planLabel,
    cardInstallments:pos?.installments, cardInterestFree:pos?.interestFree,
    cardFinancingAmount:group.items.reduce((sum,item) => sum + Number(item.pos?.financingAmount || 0),0),
  });
  const labels = {colonia_inscripcion:'Inscripción', colonia_cuota:'Cuota Colonia', colonia_temporada:'Temporada', colonia_promocion:'Promoción'};
  const lines = group.items.flatMap(({name,plan,quote}) => quote.items.flatMap(item => {
    const line = {alumno:name, mes:item.month, concept:labels[item.concept] || 'Colonia', detail:coloniaPlanLabel(plan), amount:Number(item.capital)};
    return Number(item.interest) > 0 ? [line,{...line,concept:'Interés Colonia',amount:Number(item.interest)}] : [line];
  }));
  const total = lines.reduce((sum,line) => sum + Math.round(line.amount * 100),0) / 100;
  if (total !== Number(group.amount)) throw new Error('El detalle del comprobante familiar no cuadra.');
  const financing = group.items.reduce((sum,item) => sum + Math.round(Number(item.pos?.financingAmount || 0)*100),0)/100;
  const plans = new Set(group.items.map(item => item.plan));
  const kinds = new Set(group.items.map(item => item.memberKind));
  const months = [...new Set(lines.map(line => line.mes).filter(Boolean))];
  return {
    ...receipt, lines, total, receiptNumber:group.receiptNumber, month:months.join(', '),
    cardFinancingAmount:financing, voucherTotal:financing > 0 ? Math.round((total + financing)*100)/100 : null,
    ...(plans.size>1 ? {planLabel:'Ver detalle por alumno',promoLabel:'Ver detalle por alumno'} : {}),
    ...(kinds.size>1 ? {socioKind:'Socios y no socios',responsibleLabel:'Responsable',socioNumber:''} : {}),
  };
}

export function coloniaEnrollmentReceiptFileName(receipt) {
  if (receipt?.receiptNumber) return fileSlug(receipt.receiptNumber) + '.pdf';
  const who = fileSlug(receipt?.alumnos?.[0] || 'alumno');
  const number = fileSlug(receipt?.socioNumber || 's-n');
  const day = receipt?.when instanceof Date
    ? `${receipt.when.getFullYear()}${String(receipt.when.getMonth() + 1).padStart(2, '0')}${String(receipt.when.getDate()).padStart(2, '0')}`
    : 'hoy';
  return `comprobante-colonia-${number}-${who}-${day}.pdf`;
}

export async function downloadColoniaEnrollmentReceipt(receipt) {
  if (!receipt?.lines?.length) throw new Error('No hay detalle para el comprobante.');
  const [{ jsPDF }, logoDataUrl] = await Promise.all([
    loadJsPdf(),
    loadClubLogoDataUrl(),
  ]);
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const startY = drawReportHeader(doc, {
    title: 'Comprobante de Colonia',
    subtitle: `${CLUB_NAME} · ${CLUB_SEDE}`,
    metaLine: `${receipt.concept} · ${receipt.month}`,
    logoDataUrl,
  });

  let y = startY + 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(9, 103, 85);
  doc.text(money(receipt.total), 14, y);
  y += 8;

  const facts = [
    ...(receipt.receiptNumber ? [['Comprobante', receipt.receiptNumber]] : []),
    ['Colonia', receipt.concept],
    ['Mes', receipt.month],
    ['Alumno', receipt.alumnos.join(', ') || '—'],
    [receipt.responsibleLabel || (receipt.isSocio === false ? 'Responsable' : 'Socio'), receipt.socioName],
    ...(receipt.isSocio === false || !String(receipt.socioNumber || '').trim()
      ? []
      : [['Nº de socio', receipt.socioNumber]]),
    ['Condición', receipt.socioKind],
    ['Promoción', receipt.promoLabel],
    ['Plan', receipt.planLabel],
    ['Método de pago', receipt.method],
    ...(receipt.reference ? [['Referencia', receipt.reference]] : []),
    ...(receipt.paidOn ? [['Fecha de pago', receipt.paidOn]] : []),
    ...(receipt.cardPlanLabel ? [['Plan tarjeta', receipt.cardPlanLabel]] : []),
    ...(receipt.cardInstallments > 1 ? [['Cuotas tarjeta', String(receipt.cardInstallments)]] : []),
    ...(receipt.cardInterestFree
      ? [['Interés', 'Sin interés']]
      : (receipt.cardFinancingAmount > 0
        ? [['Recargo tarjeta', money(receipt.cardFinancingAmount)]]
        : [])),
    ...(receipt.voucherTotal ? [['Total del cupón', money(receipt.voucherTotal)]] : []),
    ['Estado del pago', receipt.paymentLabel],
    ['Importe', money(receipt.total)],
  ];

  for (const [label, value] of facts) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(60, 60, 60);
    doc.text(`${label.toUpperCase()}:`, 16, y);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(30, 30, 30);
    const lines = doc.splitTextToSize(String(value || '—'), 120);
    doc.text(lines, 62, y);
    y += Math.max(6.2, lines.length * 4.6);
  }

  y += 3;
  doc.setDrawColor(9, 103, 85);
  doc.setLineWidth(0.3);
  doc.line(14, y, 196, y);
  y += 7;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(9, 103, 85);
  doc.text('Detalle', 14, y);
  y += 6;

  doc.setFontSize(8);
  doc.setTextColor(80, 80, 80);
  doc.text('CONCEPTO', 16, y);
  doc.text('ALUMNO', 62, y);
  doc.text('MES', 120, y);
  doc.text('IMPORTE', 196, y, { align: 'right' });
  y += 4;
  doc.line(14, y, 196, y);
  y += 5;

  for (const line of receipt.lines) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(30, 30, 30);
    const alumno = doc.splitTextToSize(line.alumno, 54);
    if (y + Math.max(16, alumno.length * 4.4 + 6) > 278) {
      doc.addPage();
      y = 18;
    }
    doc.text(doc.splitTextToSize(line.concept, 42), 16, y);
    doc.setFont('helvetica', 'normal');
    doc.text(alumno, 62, y);
    doc.text(doc.splitTextToSize(line.mes, 47), 120, y);
    doc.text(money(line.amount), 196, y, { align: 'right' });
    if (line.detail) {
      y += 4.2;
      doc.setFontSize(8);
      doc.setTextColor(100, 100, 100);
      doc.text(doc.splitTextToSize(line.detail, 178), 16, y);
    }
    y += Math.max(6.5, alumno.length * 4.4);
  }

  if (y + 18 > 278) { doc.addPage(); y = 18; }
  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(9, 103, 85);
  doc.text(`Total ${money(receipt.total)}`, 196, y, { align: 'right' });
  y += 10;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 100, 100);
  doc.text(receipt.fiscalNote, 14, y, { maxWidth: 180 });

  drawReportFooter(doc);
  doc.save(coloniaEnrollmentReceiptFileName(receipt));
  return receipt;
}
