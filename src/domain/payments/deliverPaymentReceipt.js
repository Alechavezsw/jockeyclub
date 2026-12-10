/**
 * Regla absoluta: comprobante automático (MD + mail) cuando un cobro de socio queda acreditado.
 * Ver `.cursor/rules/comprobante-automatico.mdc`.
 */

import { isDuesExemptMember } from '../members/dues';
import { sendDuesReceiptMessage } from '../members/duesReceiptDelivery';
import { sendCashPaymentReceipt } from '../accounting/cashPaymentReceiptDelivery';

/**
 * @param {object} args
 * @param {object} [args.member] Socio destinatario
 * @param {object} [args.payment] Pago de cuota / genérico ({ amount, date, method, receiptNumber, concept, period })
 * @param {object} [args.cashDetail] Detalle de caja (buildCashPaymentDetail)
 * @param {function} [args.onSendMessage] Mensajería interna
 * @param {boolean} [args.deliverReceipt=true] Envío elegido por el operador del cobro
 * @param {'cuota'|'reserva'|'porteria'|'pileta'|'otro'|string} [args.kind]
 */
export function deliverMemberDuesReceipts(saved, onSendMessage) {
  const jobs = [
    deliverPaymentReceipt({
      member: saved?.member,
      payment: saved?.payment,
      onSendMessage,
      kind: 'cuota',
    }),
  ];
  if (saved?.also?.payment) {
    jobs.push(deliverPaymentReceipt({
      member: saved.also.member || saved.member,
      payment: saved.also.payment,
      onSendMessage,
      kind: 'cuota',
    }));
  }
  return Promise.all(jobs);
}

export async function deliverPaymentReceipt({
  member,
  payment,
  cashDetail,
  onSendMessage,
  kind = 'otro',
  deliverReceipt = true,
} = {}) {
  if (deliverReceipt === false) {
    return { emailed: false, messaged: false, reason: 'operator-opt-out' };
  }
  // Cuota: exentos nunca reciben comprobante de cuota.
  if (kind === 'cuota' && member && isDuesExemptMember(member)) {
    return { emailed: false, messaged: false, reason: 'dues-exempt' };
  }

  if (cashDetail?.memberNumber) {
    return sendCashPaymentReceipt({ detail: cashDetail, onSendMessage });
  }

  if (member?.memberId && payment) {
    const result = await sendDuesReceiptMessage({ member, payment, onSendMessage });
    return { emailed: Boolean(result?.emailed), messaged: Boolean(result?.messaged), kind };
  }

  return { emailed: false, messaged: false, reason: 'sin-destino' };
}

/** Medios / orígenes que disparan comprobante automático. */
export const PAYMENT_RECEIPT_TRIGGERS = Object.freeze([
  'debito_automatico',
  'app_socio',
  'efectivo',
  'a_cuenta',
  'mercadopago',
  'tarjeta',
  'transferencia',
  'mixto',
  'reserva',
  'cuota',
  'porteria',
  'pileta',
  'otro_ingreso',
]);
