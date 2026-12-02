/** Detalle de pagos en efectivo cruzando movimientos de caja + cobranzas. */

import { periodLabelFromKey } from './detailedCurrentAccounts';
import { formatAccessinCashDate } from './cashLedger';
import { duesAmountForMember, duesDueDayForMember, duesPayableForMember, toWhatsAppPhone } from '../members/dues';
import { duesMonthKeepsFlatCapital } from '../members/duesImputations';
import { money } from '../money';

export function isCashMemberPayment(movement) {
  return /pago con efectivo/i.test(String(movement?.typeLabel || ''));
}

function methodFamily(movement) {
  const label = String(movement?.typeLabel || '').toLowerCase();
  if (/efectivo/.test(label)) return 'efectivo';
  if (/cheque/.test(label)) return 'cheques';
  if (/electr[oó]nico|macro click|click de pago/.test(label)) return 'electronico';
  if (/transfer/.test(label)) return 'transferencia';
  return '';
}

function receiptMethodAmount(row, family) {
  if (family === 'efectivo') return Number(row?.cashAmount) || 0;
  if (family === 'electronico') return Number(row?.electronicAmount) || 0;
  if (family === 'transferencia') return Number(row?.transferAmount) || 0;
  if (family === 'cheques') return Number(row?.checkAmount) || 0;
  return 0;
}

function firstText(...values) {
  for (const value of values) {
    const text = String(value || '').trim();
    if (text) return text;
  }
  return '';
}

export function matchCobranzasForCashMovement(movement, cobranzas = []) {
  if (!movement) return [];
  const memberNumber = String(movement.memberNumber || movement.description || '').replace(/\D/g, '');
  const date = String(movement.date || '').slice(0, 10);
  const amount = Number(movement.amount) || 0;
  if (!memberNumber || !date) return [];

  const family = methodFamily(movement);
  const sameMemberDate = (cobranzas || []).filter((c) => (
    String(c.memberNumber || '').replace(/\D/g, '') === memberNumber
    && String(c.date || '').slice(0, 10) === date
    && (!family || !c.paymentMethod || c.paymentMethod === family || c.paymentMethod === 'otros')
  ));

  if (!sameMemberDate.length) return [];

  const byReceipt = new Map();
  sameMemberDate.forEach((row) => {
    const key = row.receiptId || row.id;
    if (!byReceipt.has(key)) byReceipt.set(key, []);
    byReceipt.get(key).push(row);
  });

  let best = sameMemberDate;
  let bestScore = -1;
  byReceipt.forEach((lines) => {
    const methodAmt = receiptMethodAmount(lines[0], family);
    const lineSum = lines.reduce((s, l) => s + (Number(l.amount) || 0), 0);
    let score = 1;
    if (family && lines[0]?.paymentMethod === family) score = 2;
    if (methodAmt === amount || lineSum === amount) score = 4;
    if (score > bestScore) {
      bestScore = score;
      best = lines;
    }
  });

  return best.toSorted((a, b) => String(a.date || '').localeCompare(String(b.date || ''))
    || String(a.type || '').localeCompare(String(b.type || '')));
}

function shiftMonth(year, month, delta) {
  const date = new Date(year, month - 1 + delta, 1);
  return { year: date.getFullYear(), month: date.getMonth() + 1 };
}

function periodKeyOf(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Cuota del período y, si el pago cae después del 10, el recargo del 10 %. Incluye adelantos (mes siguiente). */
export function feeImputationLines(movement, member) {
  const paidOn = String(movement?.date || '').slice(0, 10);
  const amount = money(movement?.amount);
  const match = paidOn.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match || !(amount > 0) || !member) return [];
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const current = { year, month };
  const previous = shiftMonth(year, month, -1);
  const next = shiftMonth(year, month, 1);
  const next2 = shiftMonth(year, month, 2);
  const dueDay = duesDueDayForMember(member);
  // Primero mes/atrasada; después adelantos (posteriores).
  const order = day <= dueDay
    ? [previous, current, next, next2]
    : [current, previous, next, next2];
  // Exacto primero (evita que un adelanto se coma una atrasada más cara).
  // Solo una cuota anterior a octubre queda en capital y empata en importe con
  // el mes al día o con un adelanto. Ese empate no corre en octubre ni después.
  const exact = [];
  for (const period of order) {
    const lines = linesForFeePeriod(member, period, paidOn, amount, 'exact');
    if (lines.length) exact.push({ period, lines });
  }
  if (exact.length === 1) return exact[0].lines;
  if (exact.length > 1) {
    const dueOnOf = (period) => `${periodKeyOf(period.year, period.month)}-${String(dueDay).padStart(2, '0')}`;
    const flatCollision = exact.some((row) => duesMonthKeepsFlatCapital(dueOnOf(row.period)));
    if (flatCollision) {
      const keyOf = (period) => periodKeyOf(period.year, period.month);
      const pick = (key) => exact.find((row) => keyOf(row.period) === key);
      const currentHit = pick(periodKeyOf(current.year, current.month));
      const nextHit = pick(periodKeyOf(next.year, next.month));
      if (day <= dueDay && currentHit) return currentHit.lines;
      if (day > dueDay && (currentHit || nextHit)) return (currentHit || nextHit).lines;
    }
    return exact[0].lines;
  }
  // De más: cubre el período; el sobrante es saldo a favor (no va al recaudado).
  for (const period of order) {
    const lines = linesForFeePeriod(member, period, paidOn, amount, 'overpay');
    if (lines.length) return lines;
  }
  return [];
}

/**
 * Cuota del mes calendario cobrada en ese mes.
 * Un pago de un mes anterior, el recargo y el resto de la caja no entran.
 */
export function currentMonthFeeCollected(movements = [], members = [], monthKey = '') {
  const byNumber = new Map();
  for (const member of members || []) {
    const digits = String(member?.memberId || member?.member_number || member?.memberNumber || '').replace(/\D/g, '');
    if (digits && !byNumber.has(digits)) byNumber.set(digits, member);
  }
  const seen = new Set();
  let total = 0;
  for (const row of movements || []) {
    const date = String(row?.date || '').slice(0, 10);
    if (!monthKey || !date.startsWith(monthKey)) continue;
    const movementType = String(row?.movementType || 'income');
    if (movementType === 'expense' || movementType === 'transfer_out') continue;
    if (row?.status === 'void' || row?.status === 'cancelled') continue;
    const amount = Number(row?.amount) || 0;
    if (amount <= 0) continue;
    const id = String(row?.accessinId ?? row?.id ?? '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    const digits = String(row?.memberNumber || row?.description || '').replace(/\D/g, '');
    const member = byNumber.get(digits);
    if (!member) continue;
    for (const line of feeImputationLines(row, member)) {
      if (!String(line.date || '').startsWith(monthKey)) continue;
      if (String(line.type || '') !== 'Cuota') continue;
      total += Number(line.amount) || 0;
    }
  }
  return money(total);
}

function paymentDate(payment) {
  return String(payment?.date || payment?.paidAt || '').slice(0, 10);
}

function memberDigits(memberOrMovement) {
  return String(
    memberOrMovement?.memberId
    || memberOrMovement?.member_number
    || memberOrMovement?.memberNumber
    || memberOrMovement?.description
    || '',
  ).replace(/\D/g, '');
}

/**
 * Cuota del mes, con la misma imputación de LILA, más los cobros cargados
 * en el club que todavía no están en la caja. Un mismo pago no se suma dos veces.
 * `afterDate` deja solo lo posterior a un corte ya contabilizado.
 */
export function liveMonthFeeCollected({
  movements = [],
  members = [],
  monthKey = '',
  afterDate = '',
} = {}) {
  const cut = String(afterDate || '').slice(0, 10);
  const inWindow = (date) => Boolean(monthKey) && date.startsWith(monthKey) && (!cut || date > cut);
  const covered = new Set();
  const windowMoves = [];
  for (const row of movements || []) {
    const date = String(row?.date || '').slice(0, 10);
    if (!inWindow(date)) continue;
    windowMoves.push(row);
    const digits = memberDigits(row);
    const amount = Number(row?.amount) || 0;
    if (digits && amount > 0) covered.add(`${digits}|${date}|${amount}`);
  }
  for (const member of members || []) {
    const digits = memberDigits(member);
    if (!digits) continue;
    for (const payment of member.paymentHistory || []) {
      const date = paymentDate(payment);
      if (!inWindow(date)) continue;
      if (payment?.status === 'void' || payment?.status === 'cancelled') continue;
      const amount = Number(payment?.amount) || 0;
      if (amount <= 0) continue;
      const key = `${digits}|${date}|${amount}`;
      if (covered.has(key)) continue;
      covered.add(key);
      windowMoves.push({
        id: payment.id || `pay-${key}`,
        date,
        amount,
        memberNumber: digits,
        movementType: 'income',
      });
    }
  }
  return currentMonthFeeCollected(windowMoves, members, monthKey);
}

function roundCollected(value) {
  return money(value);
}

function movementBlob(row) {
  return `${row?.typeLabel || ''} ${row?.description || ''} ${row?.note || ''} ${row?.concept || ''}`;
}

/** Portería y estacionamiento no entran al recaudado. */
function isExcludedOpsMovement(row) {
  if (row?.group === 'porteria' || row?.incomeGroup === 'porteria') return true;
  if (/^porter[ií]a$/i.test(String(row?.type || ''))) return true;
  return /porter[ií]a|estacionamiento|playa\s*(de\s*)?estac|rendici[oó]n\s+porter/i.test(movementBlob(row));
}

function isReservationMovement(row) {
  const blob = movementBlob(row);
  return /reserva|sal[oó]n|alquiler/i.test(blob) && !isExcludedOpsMovement(row);
}

function collectWindowMoves({ movements = [], members = [], monthKey = '', afterDate = '', onDate = '' } = {}) {
  const cut = String(afterDate || '').slice(0, 10);
  const day = String(onDate || '').slice(0, 10);
  const inWindow = (date) => {
    if (!monthKey || !date.startsWith(monthKey)) return false;
    if (day) return date === day;
    return !cut || date > cut;
  };
  const covered = new Set();
  const windowMoves = [];
  for (const row of movements || []) {
    const date = String(row?.date || '').slice(0, 10);
    if (!inWindow(date)) continue;
    windowMoves.push(row);
    const digits = memberDigits(row);
    const amount = Number(row?.amount) || 0;
    if (digits && amount > 0) covered.add(`${digits}|${date}|${amount}`);
  }
  for (const member of members || []) {
    const digits = memberDigits(member);
    if (!digits) continue;
    for (const payment of member.paymentHistory || []) {
      const date = paymentDate(payment);
      if (!inWindow(date)) continue;
      if (payment?.status === 'void' || payment?.status === 'cancelled') continue;
      const amount = Number(payment?.amount) || 0;
      if (amount <= 0) continue;
      const key = `${digits}|${date}|${amount}`;
      if (covered.has(key)) continue;
      covered.add(key);
      windowMoves.push({
        id: payment.id || `pay-${key}`,
        date,
        amount,
        memberNumber: digits,
        movementType: 'income',
        typeLabel: payment.concept || '',
        description: payment.concept || '',
      });
    }
  }
  return windowMoves;
}

/**
 * Recaudado del mes (tesorería):
 * ENTRA: cuota del mes + atrasadas + posteriores (adelantos) + recargos + reservas de salón.
 * NO ENTRA: portería, estacionamiento, transferencias u otros cobros sin imputar.
 * El % de cobrabilidad del tablero usa cuota del mes / liquidado.
 */
export function splitMonthDuesCollection({
  movements = [],
  members = [],
  monthKey = '',
  afterDate = '',
  onDate = '',
} = {}) {
  const byNumber = new Map();
  for (const member of members || []) {
    const digits = memberDigits(member);
    if (digits && !byNumber.has(digits)) byNumber.set(digits, member);
  }
  const seen = new Set();
  let cuotaMes = 0;
  let atrasadas = 0;
  let posteriores = 0;
  let recargos = 0;
  let reservas = 0;
  let porteria = 0;
  for (const row of collectWindowMoves({ movements, members, monthKey, afterDate, onDate })) {
    const movementType = String(row?.movementType || 'income');
    if (movementType === 'expense' || movementType === 'transfer_out') continue;
    if (row?.status === 'void' || row?.status === 'cancelled') continue;
    const amount = Number(row?.amount) || 0;
    if (amount <= 0) continue;
    const id = String(row?.accessinId ?? row?.id ?? '');
    if (id && seen.has(id)) continue;
    if (id) seen.add(id);
    // Portería / estacionamiento: se muestran aparte, no suman al recaudado.
    if (isExcludedOpsMovement(row)) {
      porteria += amount;
      continue;
    }
    const member = byNumber.get(memberDigits(row));
    const lines = member ? feeImputationLines(row, member) : [];
    if (lines.length) {
      for (const line of lines) {
        const value = Number(line.amount) || 0;
        if (/recargo/i.test(String(line.type || ''))) {
          recargos += value;
          continue;
        }
        const lineMonth = String(line.date || '').slice(0, 7);
        if (lineMonth === monthKey) cuotaMes += value;
        else if (lineMonth && lineMonth < monthKey) atrasadas += value;
        else if (lineMonth && lineMonth > monthKey) posteriores += value;
      }
      continue;
    }
    // Sin imputación a cuota: solo reserva de salón. Transferencias sin socio no entran.
    if (isReservationMovement(row)) reservas += amount;
  }
  const cuotaMesR = roundCollected(cuotaMes);
  const atrasadasR = roundCollected(atrasadas);
  const posterioresR = roundCollected(posteriores);
  const recargosR = roundCollected(recargos);
  const reservasR = roundCollected(reservas);
  const porteriaR = roundCollected(porteria);
  return {
    cuotaMes: cuotaMesR,
    atrasadas: atrasadasR,
    posteriores: posterioresR,
    recargos: recargosR,
    reservas: reservasR,
    porteria: porteriaR,
    recaudado: roundCollected(cuotaMesR + atrasadasR + posterioresR + recargosR + reservasR),
  };
}

function linesForFeePeriod(member, period, paidOn, amount, mode = 'exact') {
  const key = periodKeyOf(period.year, period.month);
  const on = new Date(period.year, period.month - 1, 1);
  const dueOn = `${key}-${String(duesDueDayForMember(member)).padStart(2, '0')}`;
  const cuota = money(duesAmountForMember(member, on));
  if (!(cuota > 0)) return [];
  const payable = money(duesPayableForMember(member, { paidOn, dueOn, on }));
  if (mode === 'exact') {
    if (Math.abs(payable - amount) > 0.009) return [];
  } else if (amount <= payable + 0.009) {
    return [];
  }
  const label = periodLabelFromKey(key);
  const recargo = money(payable - cuota);
  const rows = [{
    id: `cuota-${key}`,
    date: `${key}-01`,
    type: 'Cuota',
    description: label,
    amount: cuota,
    cancelled: cuota,
  }];
  if (recargo > 0) {
    rows.push({
      id: `recargo-${key}`,
      date: `${key}-10`,
      type: 'Recargo de Cuota (10.00 %)',
      description: label,
      amount: recargo,
      cancelled: recargo,
    });
  }
  return rows;
}

function includesRecargo(rows) {
  return (rows || []).some((row) => /recargo/i.test(String(row.type || row.description || '')));
}

/** Etiqueta corta del recibo (oculta UUIDs largos en la grilla). */
export function cashReceiptLabel(receiptId) {
  const raw = String(receiptId || '').trim();
  if (!raw) return '';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return raw.slice(0, 8);
  }
  return raw.replace(/^0+/, '') || raw;
}

function memberDigitsOf(value) {
  return String(value?.memberId || value?.member_number || value?.memberNumber || '').replace(/\D/g, '');
}

/** Busca el pago del padrón que originó esta cobranza (mismo día, monto y socio). */
export function matchMemberPaymentForCobranza(row, members = []) {
  const digits = memberDigitsOf(row);
  const date = String(row?.date || '').slice(0, 10);
  const amount = Number(row?.amount) || 0;
  if (!digits || !date || !(amount > 0)) return null;
  const member = (members || []).find((m) => memberDigitsOf(m) === digits);
  if (!member) return null;
  const payment = (member.paymentHistory || []).find((pay) => {
    if (pay?.status === 'void' || pay?.status === 'cancelled') return false;
    const payDate = String(pay.date || pay.paidAt || '').slice(0, 10);
    return payDate === date && Math.abs((Number(pay.amount) || 0) - amount) < 0.009;
  });
  return payment ? { member, payment } : null;
}

/** Arma el detalle de recibo desde una fila de cobranzas (Accessin o vivo). */
export function buildCashPaymentDetailFromCobranza(row, members = []) {
  if (!row) return null;
  const matched = matchMemberPaymentForCobranza(row, members);
  const movement = {
    id: row.id,
    date: row.date,
    amount: row.amount,
    memberNumber: row.memberNumber,
    typeLabel: row.paymentMethodLabel || row.type || 'Ingreso',
    description: row.concept || row.description || '',
    accessinId: /^\d+$/.test(String(row.receiptId || '')) ? row.receiptId : null,
    paymentNumber: firstText(
      matched?.payment?.receiptNumber,
      matched?.payment?.receipt,
      cashReceiptLabel(row.receiptId),
      row.receiptId,
    ),
    voucher: row.voucher || row.comprobante || matched?.payment?.receipt || '',
  };
  return buildCashPaymentDetail(movement, [row], members);
}

export function buildCashPaymentDetail(movement, cobranzas = [], members = []) {
  if (!movement) return null;
  const lines = matchCobranzasForCashMovement(movement, cobranzas);
  const memberFromLines = lines[0];
  const memberNumber = String(movement.memberNumber || memberFromLines?.memberNumber || '').trim();
  const memberDigits = memberNumber.replace(/\D/g, '');
  const member = (members || []).find((row) => (
    String(row.memberId || row.member_number || '').replace(/\D/g, '') === memberDigits
  ));
  const memberName = memberFromLines?.memberName || member?.name || '';
  const receiptId = memberFromLines?.receiptId || '';
  const paymentTotal = Number(movement.amount) || 0;
  const sourced = (Array.isArray(movement.allocations) && movement.allocations.length
    ? movement.allocations
    : lines
  ).map((line) => ({
    id: line.id,
    date: line.date,
    type: line.type,
    description: line.description || line.concept || line.type,
    amount: Number(line.amount) || 0,
    cancelled: Number(line.cancelled ?? line.amount) || 0,
  }));
  const fromFees = feeImputationLines(movement, member);
  const applied = sourced.length && (includesRecargo(sourced) || !fromFees.length)
    ? sourced
    : (fromFees.length ? fromFees : sourced);
  const appliedSum = applied.reduce((s, l) => s + l.amount, 0);
  const paymentNumber = firstText(
    movement.paymentNumber,
    receiptId ? String(receiptId).replace(/^0+/, '') : '',
    movement.accessinId,
  );
  const methodLabel = firstText(movement.typeLabel, memberFromLines?.paymentMethodLabel, 'Pago');

  return {
    movementId: movement.id,
    accessinId: movement.accessinId,
    paymentNumber,
    date: movement.date,
    dateLabel: formatAccessinCashDate(movement.date),
    memberNumber,
    memberName,
    phone: member?.phone || '',
    email: member?.email || '',
    title: `Pago #${paymentNumber}${memberNumber ? ` - Socio - ${memberNumber}` : ''} - ${formatAccessinCashDate(movement.date)}`,
    description: firstText(
      movement.paymentDescription,
      movement.note,
      memberFromLines?.paymentNote,
      methodLabel,
    ),
    voucher: firstText(movement.voucher, movement.comprobante, memberFromLines?.voucher),
    applied,
    creditApplied: Number(movement.creditApplied) || 0,
    surplus: applied.length ? Math.max(0, money(paymentTotal - appliedSum)) : 0,
    paymentTotal,
    paymentMethods: [
      {
        id: String(movement.accessinId || methodLabel),
        label: methodLabel,
        reference: movement.accessinId ? String(movement.accessinId) : '',
        amount: paymentTotal,
      },
    ],
    typeLabel: movement.typeLabel,
    rawDescription: movement.description,
  };
}

/** WhatsApp al celular del socio y mail a su correo, con el texto del recibo. */
export function cashPaymentShareTargets(detail, formatMoney) {
  if (!detail) return { message: '', whatsappUrl: null, mailUrl: null };
  const total = typeof formatMoney === 'function'
    ? formatMoney(detail.paymentTotal)
    : String(detail.paymentTotal ?? '');
  const greeting = detail.memberName ? `Hola ${detail.memberName}` : 'Hola';
  const message = [
    `${greeting}, te saludamos del Jockey Club San Juan.`,
    '',
    detail.title || 'Recibo de pago',
    detail.description || null,
    `Total: ${total}`,
  ].filter((line) => line != null).join('\n');
  const phone = toWhatsAppPhone(detail.phone);
  const mail = String(detail.email || '').trim();
  const subject = detail.title || 'Recibo de pago';
  return {
    message,
    phone: detail.phone || '',
    email: mail,
    whatsappUrl: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : null,
    mailUrl: mail
      ? `mailto:${mail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`
      : null,
  };
}

export function cashMovementsSaldo(movements = []) {
  return money((movements || []).reduce((s, m) => s + (Number(m.amount) || 0), 0));
}
