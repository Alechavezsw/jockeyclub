import { describe, expect, it } from 'vitest';
import { reservationFromRow, reservationToRow } from '../../data/mappers';
import {
  buildBookingPaymentReceipt,
  buildBookingReceiptFromReservation,
  reservationPaidInFull,
} from './bookingReceipt';

describe('buildBookingPaymentReceipt', () => {
  const member = { memberId: '11017', name: 'Ana' };
  const facility = { id: 'salon', name: 'Salón Maurín', defaultPrice: 200000 };

  it('arma comprobante de seña con saldo pendiente', () => {
    const payment = buildBookingPaymentReceipt({
      member,
      facility,
      date: '2026-12-01',
      time: '21:00',
      method: 'transferencia',
      payFull: false,
      today: '2026-11-06',
    });
    expect(payment.kind).toBe('reserva');
    expect(payment.bookingScope).toBe('deposit');
    expect(payment.amount).toBe(100000);
    expect(payment.totalPrice).toBe(200000);
    expect(payment.balanceRemaining).toBe(100000);
    expect(payment.concept).toMatch(/Seña 50 %/i);
    expect(payment.receiptNumber).toMatch(/^RSV-SEN-/);
    expect(payment.period).toContain('2026-12-01');
  });

  it('arma comprobante de alquiler total saldado', () => {
    const payment = buildBookingPaymentReceipt({
      member,
      facility,
      date: '2026-12-01',
      time: '21:00',
      method: 'efectivo',
      payFull: true,
      today: '2026-11-06',
    });
    expect(payment.bookingScope).toBe('total');
    expect(payment.amount).toBe(200000);
    expect(payment.balanceRemaining).toBe(0);
    expect(payment.concept).toMatch(/Alquiler total/i);
    expect(payment.receiptNumber).toMatch(/^RSV-TOT-/);
  });

  it('reimprime desde una fila de reserva', () => {
    const seña = buildBookingReceiptFromReservation({
      memberId: '11017',
      memberName: 'Ana',
      facilityName: 'Salón Bustos',
      date: '2026-11-22',
      time: '20:00',
      estimatedPrice: 200000,
      depositAmount: 100000,
      paymentMethod: 'transferencia',
      createdAt: '2026-11-06T18:00:00.000Z',
    }, { payFull: false });
    expect(seña.amount).toBe(100000);
    expect(seña.balanceRemaining).toBe(100000);
    expect(seña.facilityName).toBe('Salón Bustos');

    const total = buildBookingReceiptFromReservation({
      memberId: '11017',
      memberName: 'Ana',
      facilityName: 'Salón Bustos',
      date: '2026-11-22',
      time: '20:00',
      estimatedPrice: 200000,
      chargedPrice: 200000,
    }, { payFull: true });
    expect(total.amount).toBe(200000);
    expect(total.balanceRemaining).toBe(0);
  });

  it('conserva los centavos realmente cobrados y solo reimprime pagos documentados', () => {
    const row = { estimatedPrice: 200.51, depositAmount: 100.26, chargedPrice: 100.26 };
    expect(buildBookingReceiptFromReservation(row)).toMatchObject({ amount: 100.26, balanceRemaining: 100.25 });
    expect(() => buildBookingReceiptFromReservation(row, { payFull: true })).toThrow(/todavía/);
    expect(() => buildBookingReceiptFromReservation({ estimatedPrice: 200, paymentMethod: 'cuenta' })).toThrow();
  });

  it('reimprime la misma operación con los medios e importes guardados en el libro', () => {
    const row = { id: 'turno-persistido', created_at: '2026-12-03T02:00:00Z', member_number: '11017',
      meta: { estimatedPrice: 60000.21, chargedPrice: 60000.21, depositAmount: 30000.10,
        paymentMethod: 'transferencia', balanceAmount: 30000.11, balancePaymentMethod: 'efectivo', balancePaidAt: '2026-12-05' } };
    const res = reservationFromRow(row);
    expect(reservationToRow(res).meta.balancePaymentMethod).toBe('efectivo');
    const total = buildBookingReceiptFromReservation(res, { payFull: true });
    expect(total).toMatchObject({ amount: 60000.21, method: 'mixto', date: '2026-12-05',
      paymentSplits: [{method:'transferencia',amount:30000.10},{method:'efectivo',amount:30000.11}] });
    const deposit = buildBookingReceiptFromReservation(res);
    expect(deposit).toMatchObject({ amount:30000.10, method:'transferencia',date:'2026-12-02',balanceRemaining:30000.11 });
    expect(buildBookingReceiptFromReservation({...res,id:'otro-turno'},{payFull:true}).receiptNumber).not.toBe(total.receiptNumber);
    expect(buildBookingPaymentReceipt({reservationId:res.id,member,today:'2026-12-02'}).receiptNumber).toBe(deposit.receiptNumber);
  });

  it('respeta un saldo cobrado de una vez y los medios faltantes en reservas antiguas', () => {
    const res={id:'turno-1',estimatedPrice:60000,chargedPrice:60000,paymentMethod:'cuenta_corriente',
      depositAmount:30000,balanceAmount:60000,balancePaymentMethod:'efectivo',balancePaidAt:'2026-12-05'};
    expect(buildBookingReceiptFromReservation(res,{payFull:true})).toMatchObject({amount:60000,method:'efectivo'});
    expect(() => buildBookingReceiptFromReservation(res)).toThrow(/no registra una seña/);
    const legacy={...res,paymentMethod:'transferencia',balanceAmount:30000,balancePaymentMethod:null};
    expect(buildBookingReceiptFromReservation(legacy,{payFull:true}).paymentSplits[1]).toEqual({method:'Medio sin registrar',amount:30000});
    expect(buildBookingReceiptFromReservation({...legacy,balanceAmount:null},{payFull:true}).methodLabel).toBe('Desglose sin registrar');
  });

  it('detecta pago total vs seña', () => {
    expect(reservationPaidInFull({
      estimatedPrice: 200000,
      chargedPrice: 200000,
    })).toBe(true);
    expect(reservationPaidInFull({
      estimatedPrice: 200000,
      chargedPrice: 100000,
    })).toBe(false);
    expect(reservationPaidInFull({
      estimatedPrice: 200000,
      chargedPrice: 100000,
      notes: 'Pago: total alquiler',
    })).toBe(true);
  });
});
