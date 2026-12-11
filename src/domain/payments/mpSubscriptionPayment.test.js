import { describe, expect, it } from 'vitest';
import { hydrateSubscriptionPayment } from '../../../supabase/functions/_shared/mpSubscriptionPayment.js';

const invoice = {
  id: 7001, preapproval_id: 'pre-1', external_reference: 'sub-1',
  debit_date: '2026-11-10T12:00:00-03:00', transaction_amount: 70000, currency_id: 'ARS',
  payment: { id: 9001, status: 'approved', status_detail: 'accredited' },
};
const fullPayment = {
  id: 9001, status: 'approved', status_detail: 'accredited', external_reference: 'sub-1',
  transaction_amount: 70000, currency_id: 'ARS', date_approved: '2026-12-02T12:00:00-03:00',
};
function run(pay = invoice, payment = fullPayment) {
  const paths = [];
  const result = hydrateSubscriptionPayment({
    pay, remoteId: '7001', preapprovalId: 'pre-1', intentId: 'sub-1',
    mpGet: async path => { paths.push(path); return payment; },
  });
  return { result, paths };
}

describe('detalle real del pago recurrente', () => {
  it('completa la fecha del dinero sin mover el mes facturado ni conservar datos personales', async () => {
    const { result, paths } = run(invoice, { ...fullPayment, payer: { email: 'privado@example.com' }, card: { last_four_digits: '1234' } });
    const hydrated = await result;
    expect(paths).toEqual(['/v1/payments/9001']);
    expect(hydrated.debit_date).toBe('2026-11-10T12:00:00-03:00');
    expect(hydrated.payment.date_approved).toBe('2026-12-02T12:00:00-03:00');
    expect(hydrated.payment.payer).toBeUndefined();
    expect(hydrated.payment.card).toBeUndefined();
    expect(invoice.payment.date_approved).toBeUndefined();
  });

  it.each([
    ['factura ajena', { ...invoice, id: 7002 }, fullPayment],
    ['preaprobación ajena', { ...invoice, preapproval_id: 'pre-otro' }, fullPayment],
    ['referencia de factura ajena', { ...invoice, external_reference: 'otra' }, fullPayment],
    ['pago ajeno', invoice, { ...fullPayment, id: 9002 }],
    ['referencia de pago ajena', invoice, { ...fullPayment, external_reference: 'otra' }],
    ['pago de otra preaprobación', invoice, { ...fullPayment, preapproval_id: 'pre-otro' }],
    ['estado ausente', invoice, { ...fullPayment, status: null }],
  ])('rechaza %s antes de conciliar', async (_, pay, payment) => {
    await expect(run(pay, payment).result).rejects.toThrow();
  });

  it('usa el estado reciente cuando un pago aprobado fue devuelto después', async () => {
    const { result } = run(invoice, { ...fullPayment, status: 'refunded' });
    expect((await result).payment.status).toBe('refunded');
  });

  it('una fecha ausente sigue ausente para que liquidación lo retenga en revisión', async () => {
    const { result } = run(invoice, { ...fullPayment, date_approved: undefined });
    expect((await result).payment.date_approved).toBeNull();
  });

  it('un pago rechazado conserva la evidencia de factura sin consultar un pago aprobado inexistente', async () => {
    const pay = { ...invoice, payment: { id: 9001, status: 'rejected', status_detail: 'cc_rejected_high_risk' } };
    const { result, paths } = run(pay);
    expect(await result).toBe(pay);
    expect(paths).toEqual([]);
  });

  it('si MP falla, no inventa un pago para pasar a liquidación', async () => {
    await expect(hydrateSubscriptionPayment({
      pay: invoice, remoteId: '7001', preapprovalId: 'pre-1', intentId: 'sub-1',
      mpGet: async () => { throw new Error('MP unavailable'); },
    })).rejects.toThrow('MP unavailable');
  });
});
