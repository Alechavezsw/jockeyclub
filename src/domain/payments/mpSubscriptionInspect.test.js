import { describe, expect, it } from 'vitest';
import { inspectSubscriptions, listRemoteSubscriptionCharges } from '../../../supabase/functions/_shared/mpSubscriptionInspect.js';

const NOW = new Date('2026-12-11T12:00:00Z');
const SUB = {
  id: 'sub-1', kind: 'subscription', status: 'pending', member_id: 'member-1',
  member_number: '10991', amount: 70000, preapproval_id: 'pre-1',
};

function readOnlyAdmin(intents = [SUB], { covered = false, balance = 70000 } = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      calls.push({ table });
      const filters = [];
      const select = {
        select() { return select; },
        eq(key, value) { filters.push((row) => row[key] === value); return select; },
        in(key, values) { filters.push((row) => values.includes(row[key])); return select; },
        contains(key, value) {
          filters.push((row) => Object.entries(value).every(([name, expected]) => row[key]?.[name] === expected));
          return select;
        },
        order() { return select; },
        range(start, end) {
          if (table !== 'mp_intents') throw new Error('Tabla no prevista');
          return Promise.resolve({ data: intents.filter((row) => filters.every((filter) => filter(row))).slice(start, end + 1), error: null });
        },
        maybeSingle() {
          if (table === 'members') return Promise.resolve({ data: { outstanding_balance: balance }, error: null });
          if (table === 'mp_intents') return Promise.resolve({
            data: intents.find((row) => filters.every((filter) => filter(row))) || null, error: null,
          });
          throw new Error('Tabla no prevista');
        },
      };
      // No insert/update/delete: cualquier intento de escribir falla esta prueba.
      return select;
    },
    async rpc(name, args) {
      calls.push({ rpc: name, args });
      if (name !== 'member_social_month_fully_covered') throw new Error('Se intentó un RPC de escritura');
      return { data: covered, error: null };
    },
  };
}

function provider(routes) {
  const calls = [];
  return {
    calls,
    async mpGet(path, ...extra) {
      if (extra.length) throw new Error('No se permiten opciones de escritura');
      calls.push(path);
      if (!(path in routes)) throw new Error(`Ruta inesperada ${path}`);
      const value = routes[path];
      if (value instanceof Error) throw value;
      return value;
    },
  };
}

const preapproval = {
  id: 'pre-1', external_reference: 'sub-1', status: 'pending',
  payer_email: 'privado@example.com', card_id: 'tarjeta-privada',
  next_payment_date: '2027-01-10T15:00:00Z',
  auto_recurring: { transaction_amount: 70000, currency_id: 'ARS', billing_day: 10 },
};

describe('consulta de suscripciones sin efectos externos', () => {
  it('consulta MP y cobertura sin modificar adhesión ni exponer correo o tarjeta', async () => {
    const admin = readOnlyAdmin();
    const mp = provider({
      '/preapproval/pre-1': preapproval,
      '/authorized_payments/search?preapproval_id=pre-1': { results: [] },
    });
    const result = await inspectSubscriptions({ admin, mpGet: mp.mpGet, now: NOW });
    expect(result).toMatchObject({ ok: true, mode: 'inspect', period: '2026-12', count: 1 });
    expect(result.results[0]).toMatchObject({
      localStatus: 'pending', remoteStatus: 'pending', billingDay: 10,
      nextPaymentDate: '2027-01-10T15:00:00Z', monthCovered: false,
      outstandingBalance: 70000, charges: [], errors: [],
    });
    expect(admin.calls.filter((call) => call.rpc).map((call) => call.rpc)).toEqual(['member_social_month_fully_covered']);
    expect(JSON.stringify(result)).not.toContain('privado@example.com');
    expect(JSON.stringify(result)).not.toContain('tarjeta-privada');
  });

  it('incluye el rechazo legado y separa su pago anterior de la autorización real', async () => {
    const admin = readOnlyAdmin([{ ...SUB, status: 'rejected', provider_payment_id: 'pay-old' }], { covered: true, balance: 0 });
    const mp = provider({
      '/preapproval/pre-1': { ...preapproval, status: 'authorized' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [] },
      '/v1/payments/pay-old': {
        id: 'pay-old', external_reference: 'sub-1', status: 'rejected',
        status_detail: 'cc_rejected_other_reason', transaction_amount: 70000, currency_id: 'ARS',
        payer: { email: 'privado@example.com' }, card: { last_four_digits: '1234' },
      },
    });
    const result = await inspectSubscriptions({ admin, mpGet: mp.mpGet, now: NOW });
    expect(result.results[0]).toMatchObject({
      localStatus: 'rejected', remoteStatus: 'authorized', monthCovered: true,
      charges: [], legacyPayment: { paymentId: 'pay-old', status: 'rejected', amount: 70000 },
    });
    expect(JSON.stringify(result)).not.toContain('1234');
    expect(result.results[0].legacyPayment.applied).toBeUndefined();
  });

  it('muestra por separado dinero aprobado y acreditación registrada en Connect', async () => {
    const admin = readOnlyAdmin([
      SUB,
      { id: 'charge-local', kind: 'dues', meta: { authorized_payment_id: 'auth-1' }, status: 'approved', applied_at: null },
    ]);
    const mp = provider({
      '/preapproval/pre-1': { ...preapproval, status: 'authorized' },
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 'auth-1' }] },
      '/authorized_payments/auth-1': {
        id: 'auth-1', preapproval_id: 'pre-1', debit_date: '2026-12-10',
        payment: { id: 'pay-1', status: 'approved' },
      },
      '/v1/payments/pay-1': { id: 'pay-1', external_reference: SUB.id, status: 'approved', transaction_amount: 70000,
        currency_id: 'ARS', date_approved: '2026-12-11T09:00:00Z' },
    });
    const result = await inspectSubscriptions({ admin, mpGet: mp.mpGet, now: NOW });
    expect(result.results[0].charges).toEqual([{
      authorizedPaymentId: 'auth-1', paymentId: 'pay-1', status: 'approved', statusDetail: null,
      amount: 70000, currency: 'ARS', debitDate: '2026-12-10', approvedAt: '2026-12-11T09:00:00Z', appliedAt: null, applied: false,
    }]);
  });

  it('rechaza referencias ajenas antes de consultar sus pagos', async () => {
    const mp = provider({ '/preapproval/pre-1': { ...preapproval, external_reference: 'otro-intent' } });
    const result = await inspectSubscriptions({ admin: readOnlyAdmin(), mpGet: mp.mpGet, now: NOW });
    expect(result.results[0].error).toMatch(/no corresponde/);
    expect(mp.calls).toEqual(['/preapproval/pre-1']);
  });

  it('una adhesión caída no impide consultar las demás y oculta correos de errores', async () => {
    const admin = readOnlyAdmin([SUB, { ...SUB, id: 'sub-2', preapproval_id: 'pre-2' }]);
    const mp = provider({
      '/preapproval/pre-1': new Error('Falla para privado@example.com'),
      '/preapproval/pre-2': { ...preapproval, id: 'pre-2', external_reference: 'sub-2' },
      '/authorized_payments/search?preapproval_id=pre-2': { results: [] },
    });
    const result = await inspectSubscriptions({ admin, mpGet: mp.mpGet, now: NOW });
    expect(result.results).toHaveLength(2);
    expect(result.results[0].error).toContain('[correo oculto]');
    expect(result.results[1].remoteStatus).toBe('pending');
  });

  it('consulta una adhesión explícita sin arrastrar otros socios', async () => {
    const admin = readOnlyAdmin([SUB, { ...SUB, id: 'sub-2', preapproval_id: 'pre-2' }]);
    const mp = provider({
      '/preapproval/pre-2': { ...preapproval, id: 'pre-2', external_reference: 'sub-2' },
      '/authorized_payments/search?preapproval_id=pre-2': { results: [] },
    });
    const result = await inspectSubscriptions({ admin, mpGet: mp.mpGet, intentIds: ['sub-2'], now: NOW });
    expect(result.count).toBe(1);
    expect(result.results[0].intentId).toBe('sub-2');
  });

  it('trae páginas adicionales del historial remoto sin duplicar débitos', async () => {
    const mp = provider({
      '/authorized_payments/search?preapproval_id=pre-1': { results: [{ id: 1 }, { id: 2 }], paging: { total: 3 } },
      '/authorized_payments/search?preapproval_id=pre-1&offset=2&limit=50': { results: [{ id: 3 }], paging: { total: 3 } },
    });
    expect((await listRemoteSubscriptionCharges(mp.mpGet, 'pre-1')).map((row) => row.id)).toEqual([1, 2, 3]);
  });
});
