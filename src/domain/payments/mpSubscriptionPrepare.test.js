import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { describe, expect, it } from 'vitest';
import { memberMayOperate } from '../../../supabase/functions/_shared/operationalMember.ts';
import * as settlement from '../../../supabase/functions/_shared/mpSettlement.js';
import * as combined from '../../../supabase/functions/_shared/mpCombinedCharge.js';
import * as subscriptionRules from '../../../supabase/functions/_shared/mpSubscriptionRules.js';
import * as subscriptionPayer from '../../../supabase/functions/_shared/mpSubscriptionPayer.js';
import * as subscriptionAdmin from '../../../supabase/functions/_shared/mpSubscriptionAdmin.js';
import { approvedPoolGuestCheckout } from '../../../supabase/functions/_shared/mpPoolGuestCheckout.js';
import { inspectSubscriptions } from '../../../supabase/functions/_shared/mpSubscriptionInspect.js';

// Ejecuta el endpoint desplegable; los dobles reemplazan sólo sus límites de red.
const source = stripTypeScriptTypes(readFileSync(
  new URL('../../../supabase/functions/mp-create/index.ts', import.meta.url), 'utf8',
).replace(/^import[\s\S]*?;\s*/gm, ''));

const SOURCE_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';
const NEW_ID = '44444444-4444-4444-8444-444444444444';
const PAYER = 'persona@example.com';
const DATE = '2026-12-11T15:00:00.000Z';
const member = {
  id: MEMBER_ID, member_number: '10991', status: 'active', tier: 'activo',
  outstanding_balance: 70000, profile_id: null, email: PAYER, meta: {},
};
const original = {
  id: SOURCE_ID, kind: 'subscription', member_id: MEMBER_ID, member_number: '10991',
  status: 'cancelled', amount: 70000, preapproval_id: 'previous-preapproval',
  payer_email: PAYER, init_point: 'https://mp.example/old', meta: {}, created_at: DATE,
};

function fixture(options = {}) {
  const tables = {
    members: [{ ...member, ...options.member }],
    mp_intents: [{ ...original, ...options.original }, ...(options.pending ? [options.pending] : [])],
    app_settings: [
      { key: 'mercadopago', value: { enabled: true } },
      { key: 'member_tiers', value: [{ id: 'activo', isActive: true, monthlyDues: 70000 }] },
    ],
    member_dues_periods: options.periods || [{ member_id: MEMBER_ID, due_on: '2026-12-10', capital_open: 70000 }],
    fee_ledger_lines: options.ledger || [{ member_number: '10991', line_date: '2026-12-10', type_label: 'Cuota social', pending: 70000 }],
    profiles: [{ id: ACTOR_ID, email: 'staff@example.com' }],
  };
  if (options.fallbackMember) tables.members.push(options.fallbackMember);
  const reads = [], writes = [], rpcCalls = [], fetchCalls = [], clients = [];
  const admin = {
    from(table) {
      const filters = [], where = [], state = { operation: 'select', values: null, limit: Infinity };
      const query = {
        select() { return query; },
        eq(key, value) { where.push([key, value]); filters.push(row => row[key] === value); return query; },
        in(key, values) { filters.push(row => values.includes(row[key])); return query; },
        gt(key, value) { filters.push(row => Number(row[key]) > value); return query; },
        is(key, value) { filters.push(row => (row[key] ?? null) === value); return query; },
        neq(key, value) { filters.push(row => row[key] !== value); return query; },
        order() { return query; },
        limit(value) { state.limit = value; return query; },
        insert(values) { state.operation = 'insert'; state.values = values; return query; },
        update(values) { state.operation = 'update'; state.values = values; return query; },
        maybeSingle() { return execute(true); },
        single() { return execute(true); },
        then(resolve, reject) { return execute(false).then(resolve, reject); },
      };
      async function execute(single) {
        const operation = { table, ...state, where };
        (state.operation === 'select' ? reads : writes).push(operation);
        const failure = options.databaseFailure?.(operation, reads);
        if (failure) return { data: null, error: { message: failure } };
        const rows = tables[table];
        if (!rows) throw new Error(`Tabla inesperada: ${table}`);
        let selected = rows.filter(row => filters.every(filter => filter(row))).slice(0, state.limit);
        if (state.operation === 'insert') {
          const row = { id: NEW_ID, created_at: DATE, ...state.values };
          const occupied = row.kind === 'subscription' && rows.some(existing => existing.member_id === row.member_id
            && ['pending', 'in_process', 'authorized', 'approved'].includes(existing.status));
          if (occupied) return { data: null, error: { code: '23505', message: 'one_open_subscription' } };
          rows.push(row);
          selected = [row];
        } else if (state.operation === 'update') {
          selected.forEach(row => Object.assign(row, state.values));
        }
        return { data: structuredClone(single ? selected[0] || null : selected), error: null };
      }
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push({ client: 'service', name, args });
      if (name === 'member_social_month_fully_covered') return { data: options.covered ?? false, error: null };
      if (name === 'member_id_is_dues_exempt') return { data: false, error: null };
      if (name === 'assert_social_recovery_checkout') return {
        data: null, error: options.recoveryBlocked ? { code: 'P0001', message: 'La cuota social todavía está en recuperación.' } : null,
      };
      throw new Error(`RPC inesperado: ${name}`);
    },
  };
  const userClient = {
    auth: { getUser: async () => ({
      data: { user: options.authenticated === false ? null : { id: ACTOR_ID, email: 'staff@example.com' } }, error: null,
    }) },
    async rpc(name, args) {
      rpcCalls.push({ client: 'user', name, args });
      if (name === 'has_staff_access') return { data: options.staff ?? true, error: options.staffError || null };
      if (name === 'has_capability') return {
        data: args.p_capability === 'payments.collect' ? options.collect ?? true : options.liquidate ?? false,
        error: options.capabilityError || null,
      };
      throw new Error(`Permiso inesperado: ${name}`);
    },
  };
  let handler;
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [DATE])); }
    static now() { return Date.parse(DATE); }
  }
  const dependencies = {
    ...settlement, ...combined, ...subscriptionRules, ...subscriptionPayer, ...subscriptionAdmin,
    memberMayOperate, approvedPoolGuestCheckout, inspectSubscriptions,
    Date: FixedDate,
    createClient(url, key) { clients.push(key); return key === 'test-anon' ? userClient : admin; },
    Deno: { serve(fn) { handler = fn; }, env: { get: name => ({
      SUPABASE_URL: 'https://supabase.example', SUPABASE_SERVICE_ROLE_KEY: 'test-service',
      SUPABASE_ANON_KEY: 'test-anon', MP_ACCESS_TOKEN: 'test-mp',
    })[name] || '' } },
    async fetch(url, init = {}) {
      const path = String(url).replace('https://api.mercadopago.com', '');
      const call = { path, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null };
      fetchCalls.push(call);
      const custom = options.mpResponse?.(call);
      if (custom !== undefined) return Response.json(custom);
      if (path === '/preapproval/previous-preapproval') return Response.json({
        id: 'previous-preapproval', external_reference: SOURCE_ID, status: 'cancelled', ...options.remoteOriginal,
      });
      if (path === '/preapproval/current-preapproval') return Response.json({
        id: 'current-preapproval', external_reference: NEW_ID, status: 'pending',
        auto_recurring: { currency_id: 'ARS', transaction_amount: 70000 }, ...options.remotePending,
      });
      if (path === '/preapproval' && call.method === 'POST') return Response.json({
        id: 'new-preapproval', init_point: 'https://mp.example/new', external_reference: call.body.external_reference,
        status: 'pending', auto_recurring: call.body.auto_recurring,
      });
      throw new Error(`Petición inesperada: ${call.method} ${path}`);
    },
  };
  new Function(...Object.keys(dependencies), source)(...Object.values(dependencies));
  return {
    tables, reads, writes, rpcCalls, fetchCalls, clients,
    async request(overrides = {}) {
      const response = await handler(new Request('https://supabase.example/functions/v1/mp-create', {
        method: 'POST', headers: { Authorization: 'Bearer test-user', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'subscription_prepare', intentId: SOURCE_ID, payerEmail: PAYER, ...overrides }),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

function replacement(overrides = {}) {
  return {
    ...original, id: NEW_ID, status: 'pending', preapproval_id: 'current-preapproval',
    init_point: 'https://mp.example/current', meta: { preparation: { sourceIntent: SOURCE_ID } }, ...overrides,
  };
}

function expectNoProviderMutation(edge) {
  expect(edge.fetchCalls.filter(call => call.method !== 'GET')).toEqual([]);
}

describe('mp-create real: preparación administrativa de adhesiones', () => {
  it.each([
    ['sin sesión', { authenticated: false }, 401],
    ['socio con permiso ajeno', { staff: false }, 403],
    ['staff sin permiso de cobro', { collect: false }, 403],
    ['permiso que falló', { capabilityError: { message: 'unavailable' } }, 403],
  ])('rechaza %s antes de usar el cliente privilegiado', async (_, options, status) => {
    const edge = fixture(options);
    expect((await edge.request()).status).toBe(status);
    expect(edge.clients).toEqual(['test-anon']);
    expect(edge.fetchCalls).toEqual([]);
    expect(edge.writes).toEqual([]);
  });

  it.each([{ collect: true }, { collect: false, liquidate: true }])('prepara sólo la tarifa y socio verificados con permiso %j', async options => {
    const edge = fixture(options);
    const result = await edge.request({ amount: 1, memberNumber: '99999', status: 'authorized', actorId: 'intruso' });
    expect(result).toMatchObject({ status: 200, body: { amount: 70000, status: 'pending', initPoint: 'https://mp.example/new' } });
    const inserted = edge.writes.find(call => call.operation === 'insert').values;
    expect(inserted).toMatchObject({ member_id: MEMBER_ID, amount: 70000, created_by: ACTOR_ID,
      meta: { preparation: { amount: 70000, period: '2026-12', dueOn: '2026-12-10', sourceIntent: SOURCE_ID, actorId: ACTOR_ID } },
    });
    const create = edge.fetchCalls.find(call => call.method === 'POST');
    expect(create).toMatchObject({ path: '/preapproval', body: { status: 'pending', payer_email: PAYER,
      auto_recurring: { transaction_amount: 70000, currency_id: 'ARS', billing_day_proportional: false },
    } });
    expect(edge.rpcCalls.find(call => call.name === 'assert_social_recovery_checkout')).toMatchObject({
      args: { p_member_id: MEMBER_ID, p_items: [{ scope: 'cuota_social', dueOn: '2026-12-10' }], p_subscription: true },
    });
    expect(edge.rpcCalls.some(call => /^apply_|record_|send_/.test(call.name))).toBe(false);
  });

  it.each([
    ['mes cubierto', { covered: true }],
    ['deuda adicional', { member: { outstanding_balance: 140000 } }],
    ['cuota parcialmente pagada', { periods: [{ member_id: MEMBER_ID, due_on: '2026-12-10', capital_open: 20000 }] }],
    ['período anterior', { periods: [{ member_id: MEMBER_ID, due_on: '2026-11-10', capital_open: 70000 }] }],
    ['saldo de otro servicio', { ledger: [{ member_number: '10991', line_date: '2026-12-10', type_label: 'Tenis', pending: 70000 }] }],
  ])('bloquea %s sin modificar adhesiones ni proveedor', async (_, options) => {
    const edge = fixture(options);
    expect((await edge.request()).status).toBe(409);
    expect(edge.writes).toEqual([]);
    expect(edge.fetchCalls).toEqual([]);
  });

  it('falla cerrado si no puede leer la obligación social', async () => {
    const edge = fixture({ databaseFailure: call => call.table === 'member_dues_periods' ? 'unavailable' : '' });
    expect((await edge.request()).status).toBe(503);
    expect(edge.writes).toEqual([]);
    expect(edge.fetchCalls).toEqual([]);
  });

  it.each(['pending', 'authorized', 'paused'])('no reemplaza la adhesión remota %s', async status => {
    const edge = fixture({ remoteOriginal: { status } });
    expect((await edge.request()).status).toBe(409);
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });

  it('rechaza una preaprobación ajena aun si está cancelada', async () => {
    const edge = fixture({ remoteOriginal: { external_reference: NEW_ID } });
    expect((await edge.request()).status).toBe(409);
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });

  it('mantiene el bloqueo de recuperación antes de insertar o emitir la adhesión', async () => {
    const edge = fixture({ recoveryBlocked: true });
    expect(await edge.request()).toMatchObject({ status: 409, body: { error: 'La cuota social todavía está en recuperación.' } });
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });

  it('verifica recuperación antes de cerrar incluso una adhesión incompleta', async () => {
    const edge = fixture({
      original: { status: 'pending', preapproval_id: null, init_point: null }, recoveryBlocked: true,
    });
    expect((await edge.request()).status).toBe(409);
    expect(edge.tables.mp_intents[0].status).toBe('pending');
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });

  it('repetir la preparación recupera el mismo enlace sin cancelar ni crear otra adhesión', async () => {
    const edge = fixture({ pending: replacement() });
    expect(await edge.request()).toMatchObject({ status: 200, body: { id: NEW_ID, reused: true, initPoint: 'https://mp.example/current' } });
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
    expect(edge.fetchCalls.map(call => call.path)).toEqual(['/preapproval/previous-preapproval', '/preapproval/current-preapproval']);
  });

  it('si MP creó la adhesión pero falla guardar el enlace, informa 503 y el reintento no crea otra', async () => {
    const edge = fixture({
      databaseFailure: call => call.table === 'mp_intents' && call.operation === 'update'
        && call.values.preapproval_id ? 'unavailable' : '',
    });
    const result = await edge.request();
    expect(result.status).toBe(503);
    expect(result.body.error).toMatch(/no pudo guardar el enlace/);
    expect(result.body.initPoint).toBeUndefined();
    expect(JSON.stringify(result.body)).not.toContain('https://mp.example/new');
    expect(edge.tables.mp_intents.find(row => row.id === NEW_ID)).toMatchObject({ status: 'pending' });
    expect(edge.tables.mp_intents.find(row => row.id === NEW_ID).preapproval_id).toBeUndefined();
    expect((await edge.request()).status).toBe(409);
    expect(edge.fetchCalls.filter(call => call.method !== 'GET')).toHaveLength(1);
    expect(edge.fetchCalls.find(call => call.method !== 'GET').method).toBe('POST');
    expect(edge.writes.filter(call => call.operation === 'insert')).toHaveLength(1);
  });

  it.each([
    ['otra preparación', { pending: replacement({ meta: {} }) }],
    ['otro mail', { pending: replacement({ payer_email: 'otro@example.com' }) }],
    ['enlace todavía no guardado', { pending: replacement({ init_point: null }) }],
    ['importe remoto distinto', { pending: replacement(), remotePending: { auto_recurring: { transaction_amount: 65000, currency_id: 'ARS' } } }],
    ['moneda remota distinta', { pending: replacement(), remotePending: { auto_recurring: { transaction_amount: 70000, currency_id: 'USD' } } }],
    ['ya autorizada en MP', { pending: replacement(), remotePending: { status: 'authorized' } }],
  ])('el reintento bloquea %s sin cancelar el enlace nuevo', async (_, options) => {
    const edge = fixture(options);
    expect((await edge.request()).status).toBe(409);
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });

  it('no cae al socio del staff si la segunda lectura del socio seleccionado falla', async () => {
    let memberReads = 0;
    const edge = fixture({
      fallbackMember: { ...member, id: 'fallback-member', member_number: '77777', profile_id: ACTOR_ID },
      databaseFailure(call) {
        if (call.table === 'members' && ++memberReads === 2) return 'changed';
        return '';
      },
    });
    const result = await edge.request();
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(edge.writes).toEqual([]);
    expectNoProviderMutation(edge);
  });
});
