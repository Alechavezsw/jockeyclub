import { describe, expect, it } from 'vitest';
import { settleSubscriptionCharge } from '../../../supabase/functions/_shared/mpSubscriptionCharge.js';

function memoryAdmin(seed = []) {
  const intents = seed.map((row) => ({ ...row, meta: { ...(row.meta || {}) } }));
  const rpcCalls = [];
  const notices = [];
  const receipts = [];
  const applyQueue = new Map();
  let insertChain = Promise.resolve();

  function matched(filters) {
    return intents.filter((row) => filters.every((fn) => fn(row)));
  }

  function query(update = null) {
    const filters = [];
    const api = {
      select() { return api; },
      eq(column, value) {
        filters.push((row) => row[column] === value);
        return api;
      },
      in(column, values) {
        filters.push((row) => values.includes(row[column]));
        return api;
      },
      is(column, value) {
        filters.push((row) => (row[column] ?? null) === value);
        return api;
      },
      then(resolve, reject) {
        const rows = matched(filters);
        if (update) rows.forEach((row) => Object.assign(row, update));
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
      contains(column, expected) {
        filters.push((row) => Object.entries(expected).every(([key, value]) => row[column]?.[key] === value));
        return api;
      },
      order() { return api; },
      limit() { return api; },
      maybeSingle() {
        const found = matched(filters).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
        return Promise.resolve({ data: found[0] || null, error: null });
      },
      single() {
        return api.maybeSingle().then((result) => {
          if (!result.data) return { data: null, error: { message: 'no row' } };
          return result;
        });
      },
    };
    return api;
  }

  return {
    intents,
    rpcCalls,
    notices,
    receipts,
    from(table) {
      if (table !== 'mp_intents') throw new Error(table);
      return {
        select() { return query(); },
        update(row) { return query(row); },
        insert(row) {
          const run = insertChain.then(async () => {
            const taken = intents.some((item) => item.meta?.authorized_payment_id
              && item.meta.authorized_payment_id === row.meta?.authorized_payment_id);
            if (taken) return { data: null, error: { code: '23505', message: 'duplicate key' } };
            const saved = {
              ...row,
              id: row.id || crypto.randomUUID(),
              applied_at: null,
              created_at: new Date().toISOString(),
            };
            intents.push(saved);
            return { data: saved, error: null };
          });
          insertChain = run.then(() => {}, () => {});
          return {
            select() {
              return { single: () => run };
            },
          };
        },
      };
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name !== 'apply_mp_approved_payment') return { data: null, error: null };
      const intent = intents.find((row) => row.id === args.p_intent_id);
      if (!intent) return { data: null, error: { message: 'missing' } };
      if (String(args.p_status) !== 'approved') {
        intent.status = args.p_status;
        return { data: { applied: false }, error: null };
      }
      return { data: null, error: { message: 'approved debe pasar por applyCheckoutPayment' } };
    },
    async applyCheckoutPayment(intentId) {
      const previous = applyQueue.get(intentId) || Promise.resolve();
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      applyQueue.set(intentId, previous.then(() => gate));
      await previous;
      try {
        const intent = intents.find((row) => row.id === intentId);
        if (!intent) return { error: 'Intent no encontrado.' };
        if (intent.applied_at) return { ok: true, already: true, applied: false };
        if (intent.meta.subscriptionSettlementIssue) {
          intent.status = 'approved';
          intent.meta.reconciliationState = 'pending';
          return { ok: true, applied: false, reconciliationPending: true, reason: intent.meta.subscriptionSettlementIssue };
        }
        intent.applied_at = new Date().toISOString();
        intent.status = 'approved';
        receipts.push(intentId);
        return { ok: true, applied: true, receipt: { intentId } };
      } finally {
        release();
      }
    },
    async notifyDebitFailed(subscription, info) {
      notices.push({ subscription: subscription.id, ...info });
      return { emailed: false };
    },
  };
}

const memberA = '11111111-1111-4111-8111-111111111111';
const memberB = '22222222-2222-4222-8222-222222222222';
const subscription = {
  id: '33333333-3333-4333-8333-333333333333',
  kind: 'subscription',
  status: 'authorized',
  member_id: memberA,
  member_number: '10500',
  amount: 40000,
  payer_email: 'socio@example.com',
  preapproval_id: 'pre-1',
  created_at: '2026-11-01T12:00:00.000Z',
  meta: {},
};

function debit(status, extra = {}) {
  return {
    preapproval_id: 'pre-1',
    debit_date: '2026-11-20',
    payment: {
      id: 'pay-1',
      status,
      transaction_amount: 40000,
      currency_id: 'ARS',
      date_approved: '2026-11-20T15:00:00.000Z',
      ...extra,
    },
  };
}

async function settle(admin, pay, remoteId = 'auth-1') {
  return settleSubscriptionCharge({
    admin,
    remoteId,
    pay,
    applyCheckoutPayment: (...args) => admin.applyCheckoutPayment(...args),
    notifyDebitFailed: (...args) => admin.notifyDebitFailed(...args),
  });
}

describe('débito recurrente de Mercado Pago', () => {
  it('la adhesión authorized no genera pago ni recibo', async () => {
    const admin = memoryAdmin([subscription]);
    const result = await settle(admin, debit('authorized'), 'auth-adhesion');
    expect(result.http).toBe(200);
    expect(result.body.applied).toBe(false);
    expect(admin.receipts).toEqual([]);
    expect(admin.rpcCalls.filter((row) => row.name === 'apply_mp_approved_payment').map((row) => row.args.p_status)).toEqual(['authorized']);
    expect(admin.intents.find((row) => row.kind === 'dues')?.applied_at ?? null).toBeNull();
  });

  it('pending y rejected no acreditan', async () => {
    const pending = memoryAdmin([subscription]);
    const pendingResult = await settle(pending, debit('pending'), 'auth-pending');
    expect(pendingResult.body.applied).toBe(false);
    expect(pending.receipts).toEqual([]);
    expect(pending.rpcCalls.find((row) => row.name === 'apply_mp_approved_payment').args.p_status).toBe('pending');

    const rejected = memoryAdmin([subscription]);
    const rejectedResult = await settle(rejected, debit('rejected'), 'auth-rejected');
    expect(rejectedResult.body.kind).toBe('subscription_charge_failed');
    expect(rejected.receipts).toEqual([]);
    expect(rejected.notices).toHaveLength(1);
  });

  it('un débito approved genera un solo recibo y el repetido no suma otro', async () => {
    const admin = memoryAdmin([subscription]);
    const first = await settle(admin, debit('approved'));
    const second = await settle(admin, debit('approved'));
    expect(first.body.applied).toBe(true);
    expect(first.body.receipt.intentId).toBeTruthy();
    expect(second.body.applied).toBe(false);
    expect(second.body.already).toBe(true);
    expect(admin.receipts).toHaveLength(1);
    expect(admin.intents.filter((row) => row.kind === 'dues')).toHaveLength(1);
    const charge = admin.intents.find((row) => row.kind === 'dues');
    expect(charge.member_id).toBe(memberA);
    expect(charge.meta.chargeScope).toBe('cuota_social');
    expect(charge.concept).toBe('Cuota social · Noviembre de 2026');
  });

  it('dos webhooks concurrentes dejan un solo recibo', async () => {
    const admin = memoryAdmin([subscription]);
    const [left, right] = await Promise.all([
      settle(admin, debit('approved'), 'auth-race'),
      settle(admin, debit('approved'), 'auth-race'),
    ]);
    const applied = [left, right].filter((row) => row.body.applied === true);
    expect(applied).toHaveLength(1);
    expect(admin.receipts).toHaveLength(1);
    expect(admin.intents.filter((row) => row.kind === 'dues')).toHaveLength(1);
  });

  it('un importe distinto del capital de la adhesión no acredita', async () => {
    const admin = memoryAdmin([subscription]);
    const wrong = await settle(admin, debit('approved', { transaction_amount: 77000 }));
    expect(wrong.body.applied).toBe(false);
    expect(wrong.body.permanent).toBe(true);
    expect(wrong.body.error).toMatch(/capital de la adhesión/);
    expect(admin.intents.filter((row) => row.kind === 'dues')).toHaveLength(0);
    expect(admin.receipts).toEqual([]);

    const foreign = memoryAdmin([subscription]);
    const dollars = await settle(foreign, debit('approved', { currency_id: 'USD' }));
    expect(dollars.body.applied).toBe(false);
    expect(foreign.receipts).toEqual([]);
  });

  it('no imputa el débito al socio de otra suscripción', async () => {
    const admin = memoryAdmin([
      subscription,
      {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'dues',
        member_id: memberB,
        applied_at: null,
        meta: { authorized_payment_id: 'auth-1' },
      },
    ]);
    const result = await settle(admin, debit('approved'));
    expect(result.http).toBe(200);
    expect(result.body.applied).toBe(false);
    expect(result.body.error).toMatch(/socio de la suscripción/);
    expect(admin.receipts).toEqual([]);
  });

  it('un reintento cobrado en enero conserva diciembre y la fecha real de enero', async () => {
    const admin = memoryAdmin([subscription]);
    const pay = { ...debit('rejected', { date_approved: null }), debit_date: '2026-12-10' };
    await settle(admin, pay, 'retry-december');
    const approved = { ...pay, payment: { ...pay.payment, status: 'approved', id: 'retry-payment', date_approved: '2027-01-03T01:00:00-03:00' } };
    expect((await settle(admin, approved, 'retry-december')).body.applied).toBe(true);
    const child = admin.intents.find((row) => row.kind === 'dues');
    expect(child.meta.periodDueOn).toBe('2026-12-10');
    expect(child.meta.providerPaidAt).toBe('2027-01-03T04:00:00.000Z');
    expect(child.concept).toBe('Cuota social · Diciembre de 2026');
    expect(admin.receipts).toHaveLength(1);
  });

  it.each([undefined, '', 'nunca', '2026-02-30'])('no adivina el mes cuando debit_date=%s', async (date) => {
    const admin = memoryAdmin([subscription]);
    const result = await settle(admin, { ...debit('approved'), debit_date: date });
    expect(result.body).toMatchObject({ applied: false, reconciliationPending: true, reason: 'missing_or_invalid_debit_date' });
    const child = admin.intents.find((row) => row.kind === 'dues');
    expect(child.status).toBe('approved');
    expect(child.meta.periodDueOn).toBeNull();
    expect(admin.receipts).toEqual([]);
  });

  it.each([undefined, '2026-11-20', 'fecha inválida', '2026-02-30T15:00:00Z'])('no inventa la fecha de aprobación %s', async (date) => {
    const admin = memoryAdmin([subscription]);
    const result = await settle(admin, debit('approved', { date_approved: date }));
    expect(result.body).toMatchObject({ applied: false, reconciliationPending: true, reason: 'missing_or_invalid_approval_date' });
    expect(admin.receipts).toEqual([]);
  });

  it('conserva el vencimiento AMET y respeta el mes local del débito', async () => {
    const admin = memoryAdmin([{ ...subscription, meta: { billingDay: 18 } }]);
    await settle(admin, { ...debit('approved'), debit_date: '2026-12-01T01:00:00Z' });
    const child = admin.intents.find((row) => row.kind === 'dues');
    expect(child.meta.periodDueOn).toBe('2026-11-18');
  });

  it('no reemplaza un mes de factura ya identificado', async () => {
    const admin = memoryAdmin([subscription]);
    await settle(admin, debit('rejected'));
    const result = await settle(admin, { ...debit('approved'), debit_date: '2026-12-10' });
    expect(result.body).toMatchObject({ applied: false, reconciliationPending: true, reason: 'invoice_period_changed' });
    expect(admin.intents.find((row) => row.kind === 'dues').meta.periodDueOn).toBe('2026-11-10');
    expect(admin.receipts).toEqual([]);
  });

  it('el id de factura no sustituye un payment_id ausente', async () => {
    const admin = memoryAdmin([subscription]);
    const result = await settle(admin, debit('approved', { id: null }));
    expect(result.body).toMatchObject({ applied: false, permanent: true });
    expect(admin.receipts).toEqual([]);
  });

  it('un rechazo atrasado no degrada un aprobado retenido ni envía aviso de fracaso', async () => {
    const admin = memoryAdmin([subscription]);
    await settle(admin, { ...debit('approved'), debit_date: undefined });
    const result = await settle(admin, debit('rejected'));
    expect(result.body).toMatchObject({ applied: false, reconciliationPending: true });
    expect(admin.intents.find((row) => row.kind === 'dues').status).toBe('approved');
    expect(admin.notices).toEqual([]);
  });

  it('un rechazo legado vinculado a la adhesión no duplica el payment_id en un hijo', async () => {
    const admin = memoryAdmin([{ ...subscription, status: 'cancelled', provider_payment_id: 'pay-1' }]);
    const result = await settle(admin, debit('rejected'));
    expect(result.body).toMatchObject({ applied: false, legacy: true, reason: 'legacy-payment-on-subscription', status: 'rejected' });
    expect(admin.intents).toHaveLength(1);
    expect(admin.intents[0].provider_payment_id).toBe('pay-1');
    expect(admin.receipts).toEqual([]);
    expect(admin.notices).toEqual([]);
  });
});
