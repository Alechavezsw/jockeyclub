import { money } from '../money.js';
import { todayAR } from '../../lib/arDate';
import {
  reservationCollectedAmount,
  reservationDepositAmount,
  reservationTotalPrice,
} from './bookingRules';

/**
 * Armado del pago para comprobante PDF / mail / MD de una reserva.
 * Seña: muestra lo abonado y el saldo. Total: alquiler saldado.
 */
export function buildBookingPaymentReceipt({
  member,
  facility,
  facilityName,
  date,
  time,
  method,
  payFull = false,
  total: totalArg,
  charged: chargedArg,
  deposit: depositArg,
  balanceAfter: balanceArg,
  today = todayAR(),
} = {}) {
  const total = Number(totalArg) > 0
    ? money(Number(totalArg))
    : reservationTotalPrice(facility);
  const deposit = Number(depositArg) > 0
    ? money(Number(depositArg))
    : reservationDepositAmount(facility || total);
  const charged = Number(chargedArg) > 0
    ? money(Number(chargedArg))
    : (payFull ? total : deposit);
  const balanceRemaining = payFull
    ? 0
    : (balanceArg != null && Number.isFinite(Number(balanceArg))
      ? Math.max(0, money(Number(balanceArg)))
      : money(Math.max(0,total-charged)));
  const place = String(facilityName || facility?.name || 'Instalación').trim() || 'Instalación';
  const tag = payFull ? 'TOT' : 'SEN';
  const memberKey = String(member?.memberId || 'SOCIO').replace(/\W/g, '').slice(-6) || 'SOCIO';
  const dayKey = String(today || todayAR()).replace(/\D/g, '').slice(0, 8);
  const receipt = `RSV-${tag}-${memberKey}-${dayKey}`;
  const eventBits = [String(date || '').slice(0, 10), time ? `${time} hs` : ''].filter(Boolean);
  return {
    id: receipt,
    receipt,
    receiptNumber: receipt,
    date: String(today || todayAR()).slice(0, 10),
    amount: charged,
    method: method || 'caja',
    concept: payFull ? `Alquiler total · ${place}` : `Seña${charged === money(total / 2) ? " 50 %" : ""} · ${place}`,
    period: eventBits.join(' · ') || place,
    kind: 'reserva',
    bookingScope: payFull ? 'total' : 'deposit',
    facilityName: place,
    eventDate: String(date || '').slice(0, 10) || null,
    eventTime: time || null,
    totalPrice: total,
    depositAmount: deposit,
    balanceRemaining,
  };
}

/** True si el cobro cargado cubre el alquiler completo (no solo la seña). */
export function reservationPaidInFull(reservation) {
  const total = reservationTotalPrice(null, reservation);
  if (!(total > 0)) return false;
  return reservationCollectedAmount(reservation) >= total;
}

/** Reimprime seña o total desde una fila del libro de reservas. */
export function buildBookingReceiptFromReservation(reservation, {
  member = null,
  payFull = false,
  today = todayAR(),
} = {}) {
  const total = reservationTotalPrice(null, reservation);
  const collected = reservationCollectedAmount(reservation);
  if (collected <= 0 || (payFull && collected < total)) {
    throw new Error('El importe solicitado todavía no figura cobrado en esta reserva.');
  }
  const deposit = money(reservation?.depositAmount) || collected;
  const paidOn = String(reservation?.createdAt || reservation?.date || today).slice(0, 10);
  return buildBookingPaymentReceipt({
    member: member || {
      memberId: reservation?.memberId,
      name: reservation?.memberName,
    },
    facilityName: reservation?.facilityName,
    date: reservation?.date,
    time: reservation?.time,
    method: reservation?.paymentMethod || 'caja',
    payFull,
    total,
    charged: collected,
    deposit,
    balanceAfter: payFull ? 0 : money(Math.max(0, total - collected)),
    today: paidOn || today,
  });
}
