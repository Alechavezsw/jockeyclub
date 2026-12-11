import { describe, expect, it } from 'vitest';
import { reconcileSubscriptions } from '../../../supabase/functions/_shared/mpSubscriptionReconcile.js';

function memoryAdmin(seed = []) {
  const intents = seed.map((row) => ({ ...row }));
  const rpcCalls = [];

  function query() {
    const filters = [];
    const api = {
      select() { return api; },
      eq(column, value) { filters.push((row) => row[column] === value); return api; },
      in(column, values) { filters.push((row) => values.includes(row[column])); return api; },
      not(column, op, value) {
        if (op !== 'is' || value !== null) throw new Error('filtro no soportado');
        filters.push((row) => row[column] !== null && row[column] !== undefined);
        return api;
      },
      contains(column, value) {
        filters.push((row) => Object.entries(value).every(([key, v]) => row[column]?.[key] === v));
        return api;
      },
      order() { return api; },
      range(from, to) {
        const data = intents.filter((row) => filters.every((fn) => fn(row))).slice(from, to + 1);
        return Promise.resolve({ data, error: null });
      },
      maybeSingle() {
        const data = intents.find((row) => filters.every((fn) => fn(row))) || null;
        return Promise.resolve({ data, error: null });
      },
    };
    return api;
  }

  return {
    intents,
    rpcCalls,
    from(table) {
      if (table !== 'mp_intents') throw new Error(table);
      return { select() { return query(); } };
    },
    rpc(name, args) {
      rpcCalls.push({ name, args });
      const row = intents.find((item) => item.id === args.p_intent_id);
      const adhesion = ['authorized', 'approved'].includes(args.p_status) ? 'authorized' : args.p_status;
      if (row) row.status = adhesion;
      return Promise.resolve({ data: { ok: true, adhesion, intent_id: args.p_intent_id }, error: null });
    },
  };
}

function mpStub(routes) {
  const calls = [];
  const mpGet = async (path) => {
    calls.push(path);
    if (!(path in routes)) throw new Error(`Mercado Pago 404 ${path}`);
    return routes[path];
  };
  return { mpGet, calls };
}

const SUB = {
  id: 'sub-1',
  kind: 'subscription',
  status: 'pending',
  member_id: 'm-1',
  member_number: '100315',
  preapproval_id: 'pre-1',
  created_at: '2026-12-06T03:31:04Z',
};

describe('reconcileSubscriptions', () => {
  it('activa la adhesión autorizada en MP y liquida sus débitos', async () => {
    const admin = memoryAdmin([SUB]);
    const settled = [];
    const { mpGet } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 7001 }] },
      '/authorized_payments/7001': { id: 7001, preapproval_id: 'pre-1', payment: { status: 'approved' } },
    });

    const results = await reconcileSubscriptions({
      admin,
      mpGet,
      settleCharge: async (remoteId, pay) => {
        settled.push({ remoteId, pay });
        return { http: 200, body: { ok: true, kind: 'subscription_charge' } };
      },
    });

    expect(admin.rpcCalls).toEqual([{
      name: 'apply_mp_subscription',
      args: { p_intent_id: 'sub-1', p_preapproval_id: 'pre-1', p_status: 'authorized' },
    }]);
    expect(admin.intents[0].status).toBe('authorized');
    expect(settled.map((row) => row.remoteId)).toEqual(['7001']);
    expect(results[0]).toMatchObject({ before: 'pending', remote: 'authorized', after: 'authorized' });
    expect(results[0].charges[0]).toMatchObject({ remoteId: '7001', ok: true, kind: 'subscription_charge' });
  });

  it('deja quieta la adhesión que sigue pendiente en MP y no busca débitos', async () => {
    const admin = memoryAdmin([SUB]);
    const { mpGet, calls } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'pending', external_reference: 'sub-1' },
    });
    const results = await reconcileSubscriptions({ admin, mpGet, settleCharge: async () => { throw new Error('no'); } });
    expect(admin.rpcCalls).toEqual([]);
    expect(calls).toEqual(['/preapproval/pre-1']);
    expect(results[0]).toMatchObject({ after: 'pending' });
    expect(results[0].charges).toBeUndefined();
  });

  it('no toca una adhesión si el preapproval apunta a otra', async () => {
    const admin = memoryAdmin([SUB]);
    const { mpGet } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'otra' },
    });
    const results = await reconcileSubscriptions({ admin, mpGet, settleCharge: async () => ({}) });
    expect(admin.rpcCalls).toEqual([]);
    expect(results[0]).toMatchObject({ skipped: true, reason: 'preapproval-de-otra-adhesion' });
  });

  it('salta adhesiones sin preapproval, cerradas o de otro tipo', async () => {
    const admin = memoryAdmin([
      { ...SUB, id: 'sin-pre', preapproval_id: null },
      { ...SUB, id: 'cancelada', status: 'cancelled', preapproval_id: 'pre-2' },
      { ...SUB, id: 'cuota', kind: 'dues', preapproval_id: 'pre-3' },
    ]);
    const { mpGet, calls } = mpStub({});
    const results = await reconcileSubscriptions({ admin, mpGet, settleCharge: async () => ({}) });
    expect(results).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('consulta un rechazo legado y lo cierra sólo si MP confirma cancelación', async () => {
    const admin = memoryAdmin([{ ...SUB, status: 'rejected', provider_payment_id: 'pago-anterior' }]);
    const mp = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'cancelled', external_reference: 'sub-1' },
    });
    const result = await reconcileSubscriptions({ admin, mpGet: mp.mpGet, settleCharge: async () => { throw new Error('no debe cobrar'); } });
    expect(result[0]).toMatchObject({ before: 'rejected', remote: 'cancelled', after: 'cancelled' });
    expect(admin.rpcCalls).toEqual([{
      name: 'apply_mp_subscription',
      args: { p_intent_id: 'sub-1', p_preapproval_id: 'pre-1', p_status: 'cancelled' },
    }]);
    expect(mp.calls).toEqual(['/preapproval/pre-1']);
  });

  it('expone la revisión necesaria cuando la guarda impide reabrir un rechazo', async () => {
    const admin = memoryAdmin([{ ...SUB, status: 'rejected' }]);
    admin.rpc = async () => ({ data: { ok: true, ignored: true, reason: 'stale_after_close' }, error: null });
    const mp = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
    });
    const result = await reconcileSubscriptions({ admin, mpGet: mp.mpGet, settleCharge: async () => { throw new Error('no debe cobrar'); } });
    expect(result[0]).toMatchObject({ after: 'rejected', requiresReview: true, reason: 'stale_after_close' });
    expect(mp.calls).toEqual(['/preapproval/pre-1']);
  });

  it('no reactiva una adhesión cancelada aunque se seleccione expresamente', async () => {
    const admin = memoryAdmin([{ ...SUB, status: 'cancelled' }]);
    const mp = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
    });
    const result = await reconcileSubscriptions({
      admin, mpGet: mp.mpGet, preapprovalIds: ['pre-1'], settleCharge: async () => { throw new Error('no debe cobrar'); },
    });
    expect(result[0]).toMatchObject({ after: 'cancelled', requiresReview: true, reason: 'adhesion-cerrada-protegida' });
    expect(admin.rpcCalls).toEqual([]);
  });

  it('un error de MP en una adhesión no frena las demás', async () => {
    const admin = memoryAdmin([
      { ...SUB, id: 'falla', preapproval_id: 'pre-x' },
      { ...SUB, id: 'sub-1' },
    ]);
    const { mpGet } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'cancelled', external_reference: 'sub-1' },
    });
    const results = await reconcileSubscriptions({ admin, mpGet, settleCharge: async () => ({}) });
    expect(results[0]).toMatchObject({ intentId: 'falla', error: 'Mercado Pago 404 /preapproval/pre-x' });
    expect(results[1]).toMatchObject({ intentId: 'sub-1', remote: 'cancelled', after: 'cancelled' });
  });

  it('ignora un débito que MP devuelve de otra adhesión', async () => {
    const admin = memoryAdmin([{ ...SUB, status: 'authorized' }]);
    const settled = [];
    const { mpGet } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 9 }] },
      '/authorized_payments/9': { id: 9, preapproval_id: 'pre-otro' },
    });
    const results = await reconcileSubscriptions({
      admin,
      mpGet,
      settleCharge: async (id) => { settled.push(id); return {}; },
    });
    expect(admin.rpcCalls).toEqual([]);
    expect(settled).toEqual([]);
    expect(results[0].charges).toEqual([{ remoteId: '9', skipped: true, reason: 'debito-de-otra-adhesion' }]);
  });
  it('recorre todas las adhesiones abiertas, no solo la primera página', async () => {
    const seed = Array.from({ length: 120 }, (_, i) => ({ ...SUB, id: 'sub-' + i, preapproval_id: 'pre-' + i }));
    const routes = Object.fromEntries(seed.map((row) => [
      '/preapproval/' + row.preapproval_id,
      { id: row.preapproval_id, status: 'pending', external_reference: row.id },
    ]));
    const results = await reconcileSubscriptions({ admin: memoryAdmin(seed), mpGet: mpStub(routes).mpGet, settleCharge: async () => ({}) });
    expect(results).toHaveLength(120);
    expect(new Set(results.map((row) => row.intentId)).size).toBe(120);
  });

  it('no vuelve a avisar un débito fallido que MP sigue dando por fallido', async () => {
    const admin = memoryAdmin([
      { ...SUB, status: 'authorized' },
      { id: 'cobro-1', kind: 'dues', status: 'rejected', applied_at: null, meta: { authorized_payment_id: '50' } },
      { id: 'cobro-2', kind: 'dues', status: 'approved', applied_at: '2026-11-10', meta: { authorized_payment_id: '51' } },
    ]);
    const settled = [];
    const { mpGet, calls } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 50 }, { id: 51 }] },
      '/authorized_payments/50': { id: 50, preapproval_id: 'pre-1', payment: { status: 'rejected' } },
    });
    const results = await reconcileSubscriptions({
      admin, mpGet, settleCharge: async (id) => { settled.push(id); return {}; },
    });
    expect(settled).toEqual([]);
    expect(calls).not.toContain('/authorized_payments/51');
    expect(results[0].charges).toEqual([
      { remoteId: '50', skipped: true, reason: 'debito-fallido-ya-avisado' },
      { remoteId: '51', skipped: true, reason: 'debito-ya-acreditado' },
    ]);
  });

  it('liquida de nuevo un débito fallido que MP reintentó y aprobó', async () => {
    const admin = memoryAdmin([
      { ...SUB, status: 'authorized' },
      { id: 'cobro-1', kind: 'dues', status: 'rejected', applied_at: null, meta: { authorized_payment_id: '50' } },
    ]);
    const settled = [];
    const { mpGet } = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 50 }] },
      '/authorized_payments/50': { id: 50, preapproval_id: 'pre-1', payment: { status: 'approved' } },
    });
    await reconcileSubscriptions({ admin, mpGet, settleCharge: async (id) => { settled.push(id); return {}; } });
    expect(settled).toEqual(['50']);
  });

  it('consulta el pago real antes de liquidar un resumen aprobado y conserva debit_date', async () => {
    const admin = memoryAdmin([{ ...SUB, status: 'authorized' }]);
    const mp = mpStub({
      '/preapproval/pre-1': { id: 'pre-1', status: 'authorized', external_reference: 'sub-1' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 50 }] },
      '/authorized_payments/50': { id: 50, preapproval_id: 'pre-1', debit_date: '2026-11-10T15:00:00Z',
        payment: { id: 9001, status: 'approved' } },
      '/v1/payments/9001': { id: 9001, status: 'approved', external_reference: 'sub-1', date_approved: '2026-12-02T15:00:00Z',
        transaction_amount: 70000, currency_id: 'ARS' },
    });
    const settled = [];
    await reconcileSubscriptions({ admin, mpGet: mp.mpGet, settleCharge: async (id, pay) => { settled.push({ id, pay }); return {}; } });
    expect(mp.calls).toContain('/v1/payments/9001');
    expect(settled[0]).toMatchObject({ id: '50', pay: {
      debit_date: '2026-11-10T15:00:00Z', payment: { date_approved: '2026-12-02T15:00:00Z' },
    } });
  });
});
