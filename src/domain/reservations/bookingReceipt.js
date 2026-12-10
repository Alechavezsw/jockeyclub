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
  reservationId,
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
  const receipt = reservationId ? `RSV-${tag}-${reservationId}` : `RSV-${tag}-${memberKey}-${dayKey}`;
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
  const balance = money(reservation?.balanceAmount);
  const hasSettlement = Boolean(reservation?.balancePaidAt || reservation?.balancePaymentMethod || balance > 0);
  const initialMethod = reservation?.paymentMethod || '';
  const balanceMethod = reservation?.balancePaymentMethod || '';
  const hasInitialMethod = !['', 'cuenta', 'cuenta_corriente'].includes(initialMethod);
  const splitKnown = hasSettlement && balance > 0 && balance <= collected;
  const initialAmount = splitKnown ? money(collected - balance) : collected;
  if (!payFull && collected >= total && (!splitKnown || initialAmount <= 0)) {
    throw new Error('El alquiler está saldado y no registra una seña separada para reimprimir.');
  }
  const charged = payFull ? collected : initialAmount;
  const paidOn = (payFull && reservation?.balancePaidAt) || reservation?.createdAt || reservation?.date || today;
  const payment = buildBookingPaymentReceipt({
    reservationId: reservation?.id,
    member: member || {
      memberId: reservation?.memberId,
      name: reservation?.memberName,
    },
    facilityName: reservation?.facilityName,
    date: reservation?.date,
    time: reservation?.time,
    method: initialMethod || 'sin_registrar',
    payFull,
    total,
    charged,
    deposit: money(reservation?.depositAmount) || initialAmount,
    balanceAfter: payFull ? 0 : money(total - charged),
    today: todayAR(paidOn),
  });
  if (payFull && hasSettlement) {
    if (!splitKnown) return { ...payment, method: 'sin_registrar', methodLabel: 'Desglose sin registrar' };
    if (initialAmount === 0 || (balanceMethod && initialMethod === balanceMethod)) {
      return balanceMethod
        ? { ...payment, method: balanceMethod }
        : { ...payment, method: 'sin_registrar', methodLabel: 'Medio sin registrar' };
    }
    return {
      ...payment,
      method: 'mixto',
      methodLabel: 'Pago en dos tramos',
      paymentSplits: [
        { method: hasInitialMethod ? initialMethod : 'Medio sin registrar', amount: initialAmount },
        { method: balanceMethod || 'Medio sin registrar', amount: balance },
      ],
    };
  }
  if (!hasInitialMethod) return { ...payment, method: 'sin_registrar', methodLabel: 'Medio sin registrar' };
  return payment;
}
