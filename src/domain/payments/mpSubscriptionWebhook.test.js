import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import * as settlement from '../../../supabase/functions/_shared/mpSettlement.js';
import { intentHasValidatedCombinedCharge } from '../../../supabase/functions/_shared/mpCombinedCharge.js';
import { settleSubscriptionCharge } from '../../../supabase/functions/_shared/mpSubscriptionCharge.js';
import { reconcileSubscriptions } from '../../../supabase/functions/_shared/mpSubscriptionReconcile.js';
import { inspectSubscriptions } from '../../../supabase/functions/_shared/mpSubscriptionInspect.js';
import { hydrateSubscriptionPayment } from '../../../supabase/functions/_shared/mpSubscriptionPayment.js';

const source = stripTypeScriptTypes(readFileSync(
  new URL('../../../supabase/functions/mp-webhook/index.ts', import.meta.url), 'utf8',
).replace(/^import[\s\S]*?;\s*/gm, ''));

function database(seed) {
  const rows = seed.map((row) => ({ ...row }));
  const rpcCalls = [];
  return {
    rows, rpcCalls,
    from(table) {
      if (table !== 'mp_intents') throw new Error(`Lectura inesperada ${table}`);
      const filters = [];
      const query = {
        select() { return query; },
        eq(key, value) { filters.push((row) => row[key] === value); return query; },
        neq(key, value) { filters.push((row) => row[key] !== value); return query; },
        in(key, values) { filters.push((row) => values.includes(row[key])); return query; },
        contains(key, value) { filters.push((row) => Object.entries(value).every(([k, v]) => row[key]?.[k] === v)); return query; },
        order() { return query; },
        maybeSingle() { return Promise.resolve({ data: rows.find((row) => filters.every((filter) => filter(row))) || null, error: null }); },
        range(from, to) { return Promise.resolve({ data: rows.filter((row) => filters.every((filter) => filter(row))).slice(from, to + 1), error: null }); },
      };
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'apply_mp_subscription') {
        const row = rows.find((item) => item.id === args.p_intent_id);
        row.status = args.p_status;
        return { data: { ok: true, adhesion: args.p_status }, error: null };
      }
      if (name === 'apply_mp_subscription_charge' || name === 'apply_mp_approved_payment') {
        return { data: { applied: args.p_status === 'approved' }, error: null };
      }
      throw new Error(`RPC inesperado ${name}`);
    },
  };
}

function webhook(admin, routes = {}) {
  const fetchCalls = [];
  const receiptCalls = [];
  let handler;
  const dependencies = {
    ...settlement,
    intentHasValidatedCombinedCharge, settleSubscriptionCharge, reconcileSubscriptions, inspectSubscriptions, hydrateSubscriptionPayment,
    createClient: () => admin,
    Deno: { serve(fn) { handler = fn; }, env: { get: (name) => ({
      SUPABASE_URL: 'https://supabase.example', SUPABASE_SERVICE_ROLE_KEY: 'test-service', MP_ACCESS_TOKEN: 'test-mp',
    })[name] || '' } },
    async fetch(url) {
      fetchCalls.push(url);
      const path = String(url).replace('https://api.mercadopago.com', '');
      if (!(path in routes)) throw new Error(`Petición inesperada ${url}`);
      return { ok: true, json: async () => routes[path] };
    },
    async settleMpReceipt(args) { receiptCalls.push(args.intentId); return { sent: true }; },
    deliverMpReceipt: () => { throw new Error('No debe enviar'); },
    mpReceiptDeliverableEmail: (value) => value || '',
    mpReceiptMoney: String,
  };
  const run = new Function(...Object.keys(dependencies), `${source}\nreturn { applyCheckoutPayment, applyPaymentId, notifyDebitFailed, hydrateWebhookSubscriptionPayment };`);
  return { ...run(...Object.values(dependencies)), handler, fetchCalls, receiptCalls };
}

const parent = {
  id: 'sub-1', kind: 'subscription', status: 'pending', member_id: 'member-1',
  member_number: '10991', amount: 70000, preapproval_id: 'pre-1', meta: {},
};

describe('webhook real: adhesión separada de pagos y avisos', () => {
  it.each(['approved', 'rejected'])('un pago %s nunca se acredita sobre la fila de adhesión', async (status) => {
    const admin = database([parent]);
    const edge = webhook(admin);
    const result = await edge.applyCheckoutPayment(admin, parent.id, 'pay-1', status, 70000, 'ARS');
    expect(result).toMatchObject({ applied: false, ignored: true, reason: 'subscription-adhesion-not-payment' });
    expect(admin.rpcCalls).toEqual([]);
    expect(admin.rows[0].status).toBe('pending');
    expect(edge.receiptCalls).toEqual([]);
  });

  it('el aviso de pago rechazado consulta la preaprobación y conserva su estado pendiente', async () => {
    const admin = database([parent]);
    const edge = webhook(admin, {
      '/v1/payments/pay-1': { id: 'pay-1', external_reference: 'sub-1', status: 'rejected', transaction_amount: 70000, currency_id: 'ARS' },
      '/preapproval/pre-1': { id: 'pre-1', external_reference: 'sub-1', status: 'pending' },
    });
    const result = await edge.applyPaymentId(admin, 'test-token', 'pay-1');
    expect(result.kind).toBe('subscription_payment_notice');
    expect(result.results[0]).toMatchObject({ before: 'pending', remote: 'pending', after: 'pending' });
    expect(admin.rpcCalls).toEqual([]);
    expect(admin.rows[0].provider_payment_id).toBeUndefined();
    expect(edge.receiptCalls).toEqual([]);
  });

  it('el rechazo legado se cierra con el estado cancelado real sin acreditar el pago', async () => {
    const admin = database([{ ...parent, status: 'rejected', provider_payment_id: 'pay-1' }]);
    const edge = webhook(admin, {
      '/v1/payments/pay-1': { id: 'pay-1', external_reference: 'sub-1', status: 'rejected' },
      '/preapproval/pre-1': { id: 'pre-1', external_reference: 'sub-1', status: 'cancelled' },
    });
    const result = await edge.applyPaymentId(admin, 'test-token', 'pay-1', { notifications: false });
    expect(result.results[0].after).toBe('cancelled');
    expect(admin.rpcCalls.map((call) => call.name)).toEqual(['apply_mp_subscription']);
    expect(edge.receiptCalls).toEqual([]);
  });

  it('un débito hijo usa la protección por período y no inicia recibos si se suprimen avisos', async () => {
    const charge = { ...parent, id: 'charge-1', kind: 'dues', status: 'pending', meta: { from_subscription: 'sub-1', channel: 'subscription' } };
    const admin = database([charge]);
    const edge = webhook(admin);
    const result = await edge.applyCheckoutPayment(admin, charge.id, 'pay-1', 'approved', 70000, 'ARS', undefined, { notifications: false });
    expect(result).toMatchObject({ applied: true, receipt: { skipped: true, reason: 'notifications-disabled' } });
    expect(admin.rpcCalls).toEqual([{
      name: 'apply_mp_subscription_charge',
      args: { p_intent_id: 'charge-1', p_provider_payment_id: 'pay-1', p_status: 'approved', p_paid_amount: 70000, p_notifications: false },
    }]);
    expect(edge.receiptCalls).toEqual([]);
    expect(edge.fetchCalls).toEqual([]);
  });

  it('el pago normal conserva su RPC y el envío habitual de comprobante', async () => {
    const charge = { ...parent, id: 'charge-1', kind: 'dues', status: 'pending', meta: {} };
    const admin = database([charge]);
    const edge = webhook(admin);
    const result = await edge.applyCheckoutPayment(admin, charge.id, 'pay-1', 'approved', 70000, 'ARS');
    expect(result.applied).toBe(true);
    expect(admin.rpcCalls[0].name).toBe('apply_mp_approved_payment');
    expect(edge.receiptCalls).toEqual(['charge-1']);
  });

  it('el webhook completa el pago aprobado con GET conservando el mes de la factura', async () => {
    const admin = database([parent]);
    const edge = webhook(admin, {
      '/v1/payments/pay-1': { id: 'pay-1', external_reference: parent.id, status: 'approved',
        transaction_amount: 70000, currency_id: 'ARS', date_approved: '2026-12-02T15:00:00Z' },
    });
    const pay = await edge.hydrateWebhookSubscriptionPayment(admin, 'test-token', 'invoice-1', {
      id: 'invoice-1', preapproval_id: parent.preapproval_id, debit_date: '2026-11-10T15:00:00Z',
      payment: { id: 'pay-1', status: 'approved' },
    });
    expect(pay.debit_date).toBe('2026-11-10T15:00:00Z');
    expect(pay.payment.date_approved).toBe('2026-12-02T15:00:00Z');
    expect(admin.rpcCalls).toEqual([]);
    expect(edge.receiptCalls).toEqual([]);
  });

  it('suprimir un aviso de débito fallido evita correo, mensaje y escritura de metadatos', async () => {
    const admin = { from() { throw new Error('No se debe escribir'); } };
    const edge = webhook(admin);
    const result = await edge.notifyDebitFailed(admin, { member_id: 'member-1' }, { status: 'rejected', amount: 70000 }, { notifications: false });
    expect(result).toEqual({ emailed: false, messaged: false, suppressed: true });
    expect(edge.fetchCalls).toEqual([]);
  });

  it('el inspector interno rechaza una petición sin credencial de servicio', async () => {
    const admin = { from() { throw new Error('No debe consultar sin autorización'); } };
    const edge = webhook(admin);
    const response = await edge.handler(new Request('https://supabase.example/functions/v1/mp-webhook', {
      method: 'POST', body: JSON.stringify({ repair: true, inspect: true, subscriptions: true }),
      headers: { 'Content-Type': 'application/json' },
    }));
    expect(response.status).toBe(401);
    expect(edge.fetchCalls).toEqual([]);
  });
});
