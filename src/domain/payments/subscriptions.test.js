import { describe, expect, it } from 'vitest';
import {
  buildSubscriptionRows,
  findBlockingSubscription,
  memberOwesDuesBeforeSubscription,
  subscriptionBlocksNewAdhesion,
  subscriptionStatusLabel,
  subscriptionChargeIsCredited,
  subscriptionChargeStatusLabel,
  subscriptionCheckoutUrl,
  subscriptionNeedsReconciliation,
  summarizeSubscriptionRows,
} from './subscriptions';

describe('suscripciones de cuota', () => {
  it('nombra el estado y junta el último débito de cada socio', () => {
    expect(subscriptionStatusLabel('authorized')).toBe('Activa');
    const rows = buildSubscriptionRows(
      [
        {
          id: 'sub-1',
          status: 'authorized',
          preapproval_id: 'mp-sub-1',
          member_id: 'm1',
          member_number: '10500',
          amount: 70000,
          payer_email: 'socio@mail.com',
          applied_at: '2026-11-01T12:00:00Z',
        },
        {
          id: 'sub-2',
          status: 'pending',
          member_id: 'm2',
          amount: 40000,
          created_at: '2026-11-11T12:00:00Z',
          preapproval_id: 'mp-sub-2',
        },
      ],
      [
        {
          id: 'pay-old',
          status: 'approved',
          amount: 70000,
          concept: 'Cuota social · Octubre de 2026',
          applied_at: '2026-10-10T12:00:00Z',
          meta: { from_subscription: 'sub-1', channel: 'subscription' },
        },
        {
          id: 'pay-new',
          status: 'approved',
          amount: 70000,
          concept: 'Cuota social · Noviembre de 2026',
          applied_at: '2026-11-10T12:00:00Z',
          meta: { from_subscription: 'sub-1', channel: 'subscription' },
        },
      ],
      [{ id: 'm1', full_name: 'Familiar de prueba', member_number: '10500', phone: '264111', tier: 'Familiar' }],
    );
    expect(rows.map((row) => row.statusLabel)).toEqual(['Activa', 'Pendiente']);
    expect(rows[0].name).toBe('Familiar de prueba');
    expect(rows[0].phone).toBe('264111');
    expect(rows[0].amount).toBe(70000);
    expect(rows[0].chargeCount).toBe(2);
    expect(rows[0].creditedCount).toBe(2);
    expect(rows[0].lastCharge.concept).toMatch(/Noviembre de 2026/);
    expect(rows[0].lastCharge.credited).toBe(true);
    expect(rows[1].lastCharge).toBeNull();
  });

  it('oculta adhesiones repetidas del mismo socio y deja la más reciente', () => {
    const rows = buildSubscriptionRows(
      [
        {
          id: 'old',
          status: 'pending',
          member_id: 'm9',
          member_number: '100630',
          amount: 70000,
          created_at: '2026-11-19T10:00:00Z',
          preapproval_id: 'aaaa1111bbbb2222cccc3333',
        },
        {
          id: 'new',
          status: 'pending',
          member_id: 'm9',
          member_number: '100630',
          amount: 70000,
          created_at: '2026-11-19T18:00:00Z',
          preapproval_id: 'zzzz9999yyyy8888xxxx7777',
        },
      ],
      [],
      [{ id: 'm9', full_name: 'Noelia', member_number: '100630' }],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('new');
    expect(rows[0].hasDuplicates).toBe(true);
    expect(rows[0].duplicateTotal).toBe(2);
    expect(rows[0].preapprovalShort).toMatch(/zzzz99/);

    const all = buildSubscriptionRows(
      [
        {
          id: 'old',
          status: 'pending',
          member_id: 'm9',
          amount: 70000,
          created_at: '2026-11-19T10:00:00Z',
        },
        {
          id: 'new',
          status: 'pending',
          member_id: 'm9',
          amount: 70000,
          created_at: '2026-11-19T18:00:00Z',
        },
      ],
      [],
      [{ id: 'm9', full_name: 'Noelia', member_number: '100630' }],
      { hideDuplicates: false },
    );
    expect(all).toHaveLength(2);
    expect(all.filter((row) => row.duplicateOf)).toHaveLength(1);
  });

  it('no deja adherirse si hay deuda de cuota', () => {
    expect(memberOwesDuesBeforeSubscription({ outstanding: 0 })).toBe(false);
    expect(memberOwesDuesBeforeSubscription({ outstanding: 70000 })).toBe(true);
    expect(memberOwesDuesBeforeSubscription({ monthsBehind: 1 })).toBe(true);
    expect(memberOwesDuesBeforeSubscription({ payable: 40000 })).toBe(true);
  });

  it('bloquea una segunda adhesión si ya hay una abierta', () => {
    expect(subscriptionBlocksNewAdhesion('pending')).toBe(true);
    expect(subscriptionBlocksNewAdhesion('authorized')).toBe(true);
    expect(subscriptionBlocksNewAdhesion('cancelled')).toBe(false);
    const blocking = findBlockingSubscription([
      { id: 'a', kind: 'subscription', status: 'pending', created_at: '2026-11-19T10:00:00Z' },
      { id: 'b', kind: 'subscription', status: 'pending', created_at: '2026-11-19T18:00:00Z' },
      { id: 'c', kind: 'subscription', status: 'cancelled', created_at: '2026-11-20T10:00:00Z' },
    ]);
    expect(blocking.id).toBe('b');
    expect(findBlockingSubscription([
      { id: 'p', kind: 'subscription', status: 'pending', created_at: '2026-11-19T18:00:00Z' },
      { id: 'a', kind: 'subscription', status: 'authorized', created_at: '2026-11-01T10:00:00Z' },
    ]).id).toBe('a');
  });

  it('resume activas, pendientes y monto mensual', () => {
    const summary = summarizeSubscriptionRows([
      { active: true, statusLabel: 'Activa', amount: 70000, chargeCount: 1, creditedCount: 1, hasDuplicates: false },
      { active: false, statusLabel: 'Pendiente', amount: 70000, chargeCount: 0, hasDuplicates: true },
      { active: false, statusLabel: 'Cancelada', amount: 40000, chargeCount: 0, hasDuplicates: false },
    ]);
    expect(summary).toMatchObject({
      total: 3,
      active: 1,
      pending: 1,
      cancelled: 1,
      monthlyActive: 70000,
      withCharges: 1,
      duplicates: 1,
    });
  });
});

describe('separación entre adhesión, pago y acreditación', () => {
  it('no cuenta una autorización ni un pago aún sin registrar como dinero en Connect', () => {
    const rows = buildSubscriptionRows([{ id: 's1', member_id: 'm1', status: 'authorized', amount: 70000, preapproval_id: 'mp-1' }], [
      { id: 'c1', status: 'authorized', applied_at: '2026-12-10T10:00:00Z', amount: 70000, meta: { from_subscription: 's1' } },
      { id: 'c2', status: 'approved', applied_at: null, created_at: '2026-12-10T12:00:00Z', amount: 70000, meta: { from_subscription: 's1' } },
      { id: 'c3', status: 'rejected', created_at: '2026-12-11T10:00:00Z', amount: 70000, meta: { from_subscription: 's1' } },
    ]);
    expect(rows[0].creditedCount).toBe(0);
    expect(rows[0].lastCharge.credited).toBe(false);
    expect(rows[0].lastCharge.statusLabel).toBe('Pago rechazado');
    expect(summarizeSubscriptionRows(rows).withCharges).toBe(0);
    expect(subscriptionChargeIsCredited({ status: 'approved', appliedAt: '2026-12-10T12:00:00Z' })).toBe(true);
    expect(subscriptionChargeStatusLabel({ status: 'approved' }, { remote: true })).toBe('Aprobado en MP · falta registrar');
  });

  it('prioriza el estado real de MP y mantiene independiente la cobertura del mes', () => {
    const inspection = {
      intentId: 's1', localStatus: 'pending', remoteStatus: 'authorized', remoteAmount: 70000,
      billingDay: 10, nextPaymentDate: '2027-01-10T12:00:00Z', monthCovered: true,
      charges: [{ paymentId: 'p1', status: 'approved', amount: 70000, debitDate: '2026-12-10', applied: false }],
    };
    const [row] = buildSubscriptionRows([{ id: 's1', member_id: 'm1', status: 'pending', preapproval_id: 'mp-1', amount: 70000 }], [], [], {
      inspections: [inspection], period: '2026-12', inspectedAt: '2026-12-11T10:00:00Z',
    });
    expect(row).toMatchObject({ localStatus: 'pending', remoteStatus: 'authorized', active: true, monthCovered: true, period: '2026-12', nextPaymentDate: '2027-01-10T12:00:00Z', needsReconciliation: true });
    expect(row.lastRemoteCharge.credited).toBe(false);
    expect(row.creditedCount).toBe(0);
    expect(summarizeSubscriptionRows([row]).withCharges).toBe(0);
  });

  it('un error de consulta conserva incertidumbre y no pide autorizar por inferencia', () => {
    const [row] = buildSubscriptionRows([{ id: 's1', status: 'pending', preapproval_id: 'mp-1', amount: 70000 }], [], [], {
      inspections: [{ intentId: 's1', errors: ['Mercado Pago no respondió'], error: 'Mercado Pago no respondió' }],
    });
    expect(row.statusLabel).toBe('Pendiente');
    expect(row.remoteStatus).toBe('');
    expect(row.monthCovered).toBeNull();
    expect(row.needsReconciliation).toBe(false);
    expect(row.inspectionErrors).toEqual(['Mercado Pago no respondió']);
  });

  it('distingue una solicitud incompleta de una pendiente con enlace', () => {
    const rows = buildSubscriptionRows([
      { id: 'incomplete', member_id: 'm1', status: 'pending', amount: 70000 },
      { id: 'pending', member_id: 'm2', status: 'pending', preapproval_id: 'mp-2', init_point: 'https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=mp-2' },
    ], [], [], { inspections: [{ intentId: 'pending', localStatus: 'pending', remoteStatus: 'pending' }] });
    expect(rows.find((row) => row.id === 'incomplete')).toMatchObject({ incomplete: true, statusLabel: 'Adhesión incompleta', checkoutUrl: '' });
    expect(rows.find((row) => row.id === 'pending')).toMatchObject({ incomplete: false, statusLabel: 'Falta completar adhesión' });
    expect(summarizeSubscriptionRows(rows)).toMatchObject({ pending: 2, incomplete: 1 });
  });

  it('respeta AMET día 18 y una fecha efectiva informada por MP', () => {
    const [amet] = buildSubscriptionRows([{ id: 's1', member_id: 'm1', status: 'pending', preapproval_id: 'mp-1' }], [], [{ id: 'm1', tier: 'socio_familiar_amet' }]);
    expect(amet.billingDay).toBe(18);
    const [remote] = buildSubscriptionRows([{ id: 's1', member_id: 'm1', status: 'pending', preapproval_id: 'mp-1' }], [], [{ id: 'm1', tier: 'socio_familiar_amet' }], {
      inspections: [{ intentId: 's1', remoteStatus: 'authorized', billingDay: 18, nextPaymentDate: '2026-12-18T12:00:00Z' }],
    });
    expect(remote.nextPaymentDate).toBe('2026-12-18T12:00:00Z');
  });

  it('no anuncia como próximo débito la fecha vieja que MP devuelve para pendientes o canceladas', () => {
    for (const [remoteStatus, label] of [['pending', 'Pendiente de autorización'], ['cancelled', 'Débito cancelado'], ['paused', 'Débito pausado']]) {
      const [row] = buildSubscriptionRows([{ id: 's1', status: 'pending', preapproval_id: 'mp-1' }], [], [], {
        inspections: [{ intentId: 's1', remoteStatus, nextPaymentDate: '2026-11-19T12:00:00Z' }],
      });
      expect(row.nextPaymentDate).toBeNull();
      expect(row.nextPaymentLabel).toBe(label);
    }
  });

  it('un pago vinculado a la adhesión antigua no cuenta como pago conciliado', () => {
    const [row] = buildSubscriptionRows([{ id: 'legacy', status: 'rejected', preapproval_id: 'mp-legacy', applied_at: '2026-11-28' }], [], [], {
      inspections: [{ intentId: 'legacy', localStatus: 'rejected', remoteStatus: 'authorized', charges: [], legacyPayment: { paymentId: 'p-old', status: 'approved', amount: 70000, approvedAt: '2026-11-28' } }],
    });
    expect(row.active).toBe(true);
    expect(row.needsReconciliation).toBe(true);
    expect(row.lastRemoteCharge.credited).toBe(false);
    expect(row.lastRemoteCharge.statusLabel).toBe('Pago vinculado anterior · por conciliar');
    expect(summarizeSubscriptionRows([row]).withCharges).toBe(0);
  });

  it('muestra el rechazo del pago antiguo sin presentarlo como pendiente de acreditación', () => {
    const [row] = buildSubscriptionRows([{ id: 'legacy', status: 'rejected', preapproval_id: 'mp-legacy' }], [], [], {
      inspections: [{ intentId: 'legacy', localStatus: 'rejected', remoteStatus: 'cancelled', charges: [], legacyPayment: { paymentId: 'p-old', status: 'rejected', statusDetail: 'cc_rejected_high_risk', amount: 70000 } }],
    });
    expect(row.lastRemoteCharge.statusLabel).toBe('Pago rechazado · vinculado anterior');
    expect(row.lastRemoteCharge.credited).toBe(false);
    expect(row.unrecordedPaymentCount).toBe(0);
  });

  it('ofrece conciliación solo con evidencia de estado o pago que falta', () => {
    expect(subscriptionNeedsReconciliation({ localStatus: 'authorized', remoteStatus: 'authorized', charges: [{ status: 'authorized' }] })).toBe(false);
    expect(subscriptionNeedsReconciliation({ localStatus: 'approved', remoteStatus: 'authorized', charges: [{ status: 'approved', applied: true }] })).toBe(false);
    expect(subscriptionNeedsReconciliation({ localStatus: 'rejected', remoteStatus: 'authorized', charges: [] })).toBe(true);
    expect(subscriptionNeedsReconciliation({ localStatus: 'authorized', remoteStatus: 'authorized', charges: [{ status: 'approved', appliedAt: null }] })).toBe(true);
    expect(subscriptionNeedsReconciliation({ error: 'Sin respuesta' })).toBe(false);
  });

  it('rechaza enlaces ajenos o ejecutables al presentar la adhesión', () => {
    expect(subscriptionCheckoutUrl('javascript:alert(1)')).toBe('');
    expect(subscriptionCheckoutUrl('https://mercadopago.com.ar.ejemplo.com/checkout')).toBe('');
    expect(subscriptionCheckoutUrl('http://www.mercadopago.com.ar/subscriptions/checkout')).toBe('');
    expect(subscriptionCheckoutUrl('https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_id=mp1')).toContain('preapproval_id=mp1');
  });
});
