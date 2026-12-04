import { describe, expect, it } from 'vitest';
import { MAILBOX } from '../messaging/messages';
import { bookingPaymentNotice, duesBoletoMessage, duesDebitFailedMessage, duesPaymentNotice, duesReceiptMessage } from './duesPaymentNotice';
import { buildOnlineDuesBoleto, paymentReceiptShareTargets } from './duesReceiptDelivery';
import { paymentBoletoPdfFile } from './exportPaymentReceiptPdf';

describe('duesPaymentNotice', () => {
  it('el QR avisa a administración con alias y referencia', () => {
    const msg = duesPaymentNotice({
      memberName: 'Ana',
      memberId: '111',
      amountLabel: '$ 10.000',
      method: 'mercadopago',
      qrRef: 'JCSJ-111',
    });
    expect(msg.recipientId).toBe(MAILBOX.OPERATIONS);
    expect(msg.subject).toBe('Operación Mercado Pago · cuota');
    expect(msg.meta.paymentAuto).toBe(true);
    expect(msg.content).not.toMatch(/jockey\.club\.sj\.mp/);
    expect(msg.content).toMatch(/JCSJ-111/);
  });

  it('arma un boleto con número del día, sin marcarlo como cobrado', () => {
    const boleto = buildOnlineDuesBoleto({
      member: { memberId: '111' },
      amount: 10000,
      dueLabel: '10 sep 2026',
    });
    expect(boleto.method).toBe('mercadopago');
    expect(boleto.status).toBe('issued');
    expect(boleto.amount).toBe(10000);
    expect(boleto.receipt).toMatch(/^BOL-111-\d{8}$/);
    expect(boleto.period).toBe('10 sep 2026');
  });

  it('el PDF del boleto se arma y dice boleto, no recibo cobrado', async () => {
    const boleto = buildOnlineDuesBoleto({
      member: { memberId: '111', name: 'Ana' },
      amount: 10000,
      dueLabel: '10 sep 2026',
    });
    const file = await paymentBoletoPdfFile({
      member: { memberId: '111', name: 'Ana' },
      boleto,
    });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const head = String.fromCharCode(...bytes.slice(0, 5));
    expect(file.type).toBe('application/pdf');
    expect(file.name).toMatch(/^boleto-BOL-/);
    expect(head).toBe('%PDF-');
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).toMatch(/BOLETO DE PAGO/);
    expect(text).not.toMatch(/constancia de pago/);
  });

  it('el boleto de Mercado Pago va al socio, no a caja', () => {
    const msg = duesBoletoMessage({
      member: { name: 'Ana', memberId: '111' },
      boleto: { amount: 10000, receiptNumber: 'BOL-111-20260929', period: '10 sep 2026' },
    });
    expect(msg.recipientId).toBe('111');
    expect(msg.subject).toBe('Boleto de pago de cuota');
    expect(msg.content).toMatch(/Mercado Pago/);
    expect(msg.content).toMatch(/BOL-111-20260929/);
    expect(msg.meta.kind).toBe('dues_boleto');
  });

  it('la transferencia lleva el nombre del comprobante', () => {
    const msg = duesPaymentNotice({
      memberName: 'Ana',
      memberId: '111',
      method: 'transferencia',
      attachment: { name: 'recibo.jpg', path: 'uid/recibo.jpg' },
    });
    expect(msg.subject).toBe('Solicitud de pago · transferencia');
    expect(msg.content).toMatch(/recibo.jpg/);
    expect(msg.meta.paymentRequest).toBe(true);
    expect(msg.meta.attachment.path).toBe('uid/recibo.jpg');
  });

  it('el recibo dice cuota e interés y no el saldo que queda', () => {
    const msg = duesReceiptMessage({
      member: { name: 'Ana', memberId: '111' },
      payment: { concept: 'cuota social', quota: 40000, surcharge: 4000, amount: 44000, date: '2026-10-20', receiptNumber: 'R-1' },
    });
    expect(msg.content).toMatch(/Cuota:/);
    expect(msg.content).toMatch(/Interés:/);
    expect(msg.content).toMatch(/Total:/);
    expect(msg.content).not.toMatch(/saldo/i);
  });

  it('el comprobante a cuenta dice entregado y deuda restante', () => {
    const msg = duesReceiptMessage({
      member: { name: 'Dario', memberId: '10896' },
      payment: {
        method: 'a_cuenta',
        concept: 'A cuenta · Septiembre de 2026',
        amount: 50000,
        balanceRemaining: 929000,
        date: '2026-11-12',
        receiptNumber: 'RC-10896',
      },
    });
    expect(msg.subject).toMatch(/a cuenta/i);
    expect(msg.content).toMatch(/Entregado:/);
    expect(msg.content).toMatch(/Deuda restante:/);
    expect(msg.content).toMatch(/50\.000|50000/);
    expect(msg.content).toMatch(/929\.000|929000/);
  });

  it('el recibo nombra el descuento y su detalle', () => {
    const msg = duesReceiptMessage({
      member: { name: 'Ana', memberId: '111' },
      payment: {
        concept: 'Cuota social · Noviembre de 2026',
        quota: 36000,
        surcharge: 3600,
        discount: 1000,
        discountDetail: 'Convenio de caja',
        amount: 38600,
        date: '2026-11-11',
        receiptNumber: 'R-2',
      },
    });
    expect(msg.content).toMatch(/Descuento:.*Convenio de caja/);
    expect(msg.content).toMatch(/Cuota:/);
    expect(msg.content).toMatch(/Interés:/);
    expect(msg.content).toMatch(/Noviembre de 2026/);
    expect(msg.content).toMatch(/Total:/);
  });

  it('a cuenta también desglosa cuota, interés y descuento', () => {
    const msg = duesReceiptMessage({
      member: { name: 'Dario', memberId: '10896' },
      payment: {
        method: 'a_cuenta',
        concept: 'A cuenta · Noviembre de 2026',
        quota: 70000,
        surcharge: 7000,
        discount: 5000,
        discountDetail: 'Convenio de caja',
        amount: 72000,
        balanceRemaining: 0,
        date: '2026-11-12',
        receiptNumber: 'RC-10896',
      },
    });
    expect(msg.content).toMatch(/Cuota:/);
    expect(msg.content).toMatch(/Interés:/);
    expect(msg.content).toMatch(/Descuento:.*Convenio de caja/);
    expect(msg.content).toMatch(/Entregado:/);
  });

  it('avisa al socio si no pasó el débito', () => {
    const msg = duesDebitFailedMessage({
      member: { name: 'Ana', memberId: '111' },
      amount: 40000,
    });
    expect(msg.subject).toMatch(/débito/i);
    expect(msg.content).toMatch(/jockeyclubsj\.com\.ar\/cuenta/);
    expect(msg.meta.kind).toBe('dues_debit_failed');
  });

  it('la reserva avisa el salón y el horario', () => {
    const msg = bookingPaymentNotice({
      memberName: 'Ana',
      memberId: '111',
      amountLabel: '$ 170.000',
      facilityName: 'Salón Bustos',
      dateLabel: 'jueves, 24 de septiembre',
      time: '18:00',
      method: 'mercadopago',
      qrRef: 'JCSJ-111',
    });
    expect(msg.recipientId).toBe(MAILBOX.OPERATIONS);
    expect(msg.subject).toBe('Operación Mercado Pago · reserva');
    expect(msg.meta.paymentAuto).toBe(true);
    expect(msg.content).toMatch(/Salón Bustos/);
    expect(msg.content).toMatch(/18:00/);
    expect(msg.meta.kind).toBe('booking_payment');
  });

  it('arma links de WhatsApp y mail para reenviar un comprobante', () => {
    const share = paymentReceiptShareTargets(
      { name: 'Ana', memberId: '111', phone: '2645550101', email: 'ana@ejemplo.com' },
      { amount: 70000, receiptNumber: 'RC-111', concept: 'Cuota social', date: '2026-11-06', method: 'transferencia' },
    );
    expect(share.whatsappUrl).toContain('https://wa.me/5492645550101');
    expect(decodeURIComponent(share.whatsappUrl)).toMatch(/RC-111/);
    expect(share.mailUrl).toContain('mailto:ana@ejemplo.com');
    expect(share.message).toMatch(/jockeyclubsj\.com\.ar\/cuenta/);
  });
});