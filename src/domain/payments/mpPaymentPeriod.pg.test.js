/**
 * La etiqueta del cobro de Mercado Pago sale de las imputaciones.
 * paid_at queda en el día del dinero. No se reescriben cobros históricos.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const paymentFn = readFileSync(join(root, 'supabase/tests/fixtures/apply_mp_approved_payment.production.sql'), 'utf8');
const migrationSql = readFileSync(join(root, 'supabase/migrations/20261130160000_mp_payment_period_integrity.sql'), 'utf8');

const MONTHS = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const MEMBER = '11111111-1111-4111-8111-111111111111';

let cluster;
let databaseDir;
let pool;

function query(text, params) {
  return pool.query(text, params);
}

function phrase(items, paidAt) {
  const paidMonth = String(paidAt).slice(0, 7);
  const labels = items.map((item) => {
    const due = String(item.dueOn).slice(0, 10);
    const name = `${MONTHS[Number(due.slice(5, 7)) - 1]} de ${due.slice(0, 4)}`;
    const partial = Number(item.capitalOpen || 0) > 0.009;
    const advance = !partial && due.slice(0, 7) > paidMonth && Number(item.surcharge || 0) <= 0.009;
    if (partial) return `${name} (parcial)`;
    if (advance) return `${name} (adelanto)`;
    return name;
  });
  if (labels.length <= 1) return labels[0] || '';
  if (labels.length === 2) return `${labels[0]} y ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')} y ${labels[labels.length - 1]}`;
}

async function counts() {
  const [payments, journals, lines, cash, entries] = await Promise.all([
    query('select count(*)::int as n from public.member_payments'),
    query('select count(*)::int as n from public.journal_entries'),
    query('select count(*)::int as n from public.journal_lines'),
    query('select count(*)::int as n from public.cash_movements'),
    query('select count(*)::int as n from public.member_dues_entries'),
  ]);
  return {
    payments: payments.rows[0].n,
    journals: journals.rows[0].n,
    lines: lines.rows[0].n,
    cash: cash.rows[0].n,
    entries: entries.rows[0].n,
  };
}

async function apply(intentId, providerId, status, amount) {
  const result = await query(
    'select public.apply_mp_approved_payment($1, $2, $3, $4)::jsonb as result',
    [intentId, providerId, status, amount],
  );
  return result.rows[0].result;
}

describe('períodos del cobro de Mercado Pago', () => {
  beforeAll(async () => {
    const ctx = await startEmbeddedPostgres({ label: 'jockey-mp-periods', poolMax: 4 });
    cluster = ctx.cluster;
    databaseDir = ctx.databaseDir;
    pool = ctx.pool;

    await query(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      grant service_role to postgres;

      create table public.members (
        id uuid primary key,
        member_number text,
        full_name text,
        outstanding_balance numeric(14, 2) default 0,
        next_due_date date,
        overdue_since date,
        payment_method text,
        meta jsonb default '{}'::jsonb
      );
      create table public.mp_intents (
        id uuid primary key,
        kind text,
        amount numeric(14, 2),
        concept text,
        status text,
        applied_at timestamptz,
        provider_payment_id text,
        member_id uuid,
        member_number text,
        currency text,
        preapproval_id text,
        meta jsonb default '{}'::jsonb,
        updated_at timestamptz
      );
      create table public.chart_of_accounts (
        id uuid primary key default gen_random_uuid(),
        code text,
        name text,
        is_active boolean default true
      );
      create table public.fiscal_periods (
        id uuid primary key default gen_random_uuid(),
        starts_on date,
        ends_on date
      );
      create table public.journal_entries (
        id uuid primary key default gen_random_uuid(),
        fiscal_period_id uuid,
        entry_date date,
        concept text,
        status text,
        source_module text,
        source_id uuid,
        posted_at timestamptz,
        entry_number integer
      );
      create table public.journal_lines (
        id uuid primary key default gen_random_uuid(),
        journal_entry_id uuid,
        account_id uuid,
        line_order integer,
        debit numeric(14, 2),
        credit numeric(14, 2),
        memo text
      );
      create table public.member_payments (
        id uuid primary key default gen_random_uuid(),
        member_id uuid,
        amount numeric(14, 2),
        paid_at date,
        method text,
        concept text,
        period_label text,
        receipt_number text,
        journal_entry_id uuid,
        meta jsonb default '{}'::jsonb
      );
      create table public.dues_imputations (
        id uuid primary key default gen_random_uuid(),
        payment_id uuid,
        member_id uuid,
        due_on date,
        capital numeric(14, 2),
        surcharge numeric(14, 2),
        capital_open numeric(14, 2),
        surcharge_open numeric(14, 2),
        late_base_taken numeric(14, 2),
        kind text,
        voided_at timestamptz
      );
      create table public.member_dues_entries (
        id uuid primary key default gen_random_uuid(),
        member_id uuid,
        amount numeric(14, 2),
        kind text,
        source text,
        charge_scope text
      );
      create table public.fee_ledger_lines (
        id text primary key,
        member_number text,
        line_date date,
        description text,
        amount numeric(14, 2),
        collected numeric(14, 2),
        pending numeric(14, 2),
        source text
      );
      create table public.cash_movements (
        id uuid primary key default gen_random_uuid(),
        member_id uuid,
        amount numeric(14, 2)
      );
      create table public.reservations (
        id uuid primary key default gen_random_uuid(),
        meta jsonb
      );

      insert into public.members (id, member_number, full_name, outstanding_balance)
      values ('${MEMBER}', '100527', 'Natalia Correa', 154000);
      insert into public.chart_of_accounts (code, name) values
        ('1.1.08', 'Mercado Pago'),
        ('4.1.01', 'Cuotas Sociales'),
        ('4.1.02', 'Reservas e Instalaciones'),
        ('5.1.07', 'Descuentos sobre cuotas');
      insert into public.fiscal_periods (starts_on, ends_on)
      values (date '2020-01-01', date '2035-12-31');

      create function public.member_is_dues_exempt(m public.members)
      returns boolean language sql stable as $fn$ select false $fn$;
      create function public.member_dues_balance(mid uuid)
      returns numeric language sql stable as $fn$ select 0::numeric $fn$;
      create function public.mp_next_dues_date(p date)
      returns date language sql stable as $fn$
        select (date_trunc('month', p) + interval '1 month' + interval '9 days')::date
      $fn$;

      create function public.test_mp_impute_schedule()
      returns trigger language plpgsql as $fn$
      declare
        item jsonb;
      begin
        if jsonb_typeof(new.meta->'schedule') <> 'array' then
          return new;
        end if;
        for item in select value from jsonb_array_elements(new.meta->'schedule') loop
          insert into public.dues_imputations (
            payment_id, member_id, due_on, capital, surcharge, capital_open,
            surcharge_open, late_base_taken, kind
          ) values (
            new.id,
            new.member_id,
            left(item->>'dueOn', 10)::date,
            round(coalesce(item->>'capital', '0')::numeric, 2),
            round(coalesce(item->>'surcharge', '0')::numeric, 2),
            round(coalesce(item->>'capitalOpen', '0')::numeric, 2),
            0, 0,
            coalesce(nullif(item->>'kind', ''), 'payment')
          );
        end loop;
        return new;
      end
      $fn$;
      create trigger test_mp_impute_schedule
        after insert on public.member_payments
        for each row execute function public.test_mp_impute_schedule();
    `);

    await query(paymentFn);
    await query(migrationSql);
  }, 120000);

  afterAll(async () => {
    await stopEmbeddedPostgres({ cluster, databaseDir, pool });
  });

  it('deja de armar el período con el mes del cobro', async () => {
    const def = await query(
      `select pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure) as def`,
    );
    expect(def.rows[0].def).not.toContain("to_char(current_date, 'MM/YYYY')");
    expect(def.rows[0].def).toContain('sync_member_payment_period_label(v_payment)');
    expect(migrationSql).not.toMatch(/update\s+public\.member_payments[\s\S]{0,80}member_number/i);
  });

  it('nombra el mes anterior y no el día en que entró el dinero', async () => {
    const today = (await query('select current_date::text as today')).rows[0].today;
    const previous = (await query(
      `select (date_trunc('month', current_date) - interval '1 month' + interval '9 days')::date::text as due`,
    )).rows[0].due;
    const id = '22222222-2222-4222-8222-222222222222';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 77000, 'Cuota social', 'pending', $2, '100527', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({ schedule: [{ dueOn: previous, capital: 70000, surcharge: 7000, capitalOpen: 0 }] })],
    );
    const before = await counts();
    const applied = await apply(id, 'pay-prev', 'approved', 77000);
    const payment = (await query(
      'select paid_at::text as paid_at, period_label, amount::text as amount, journal_entry_id from public.member_payments where meta->>\'mp_intent_id\' = $1',
      [id],
    )).rows[0];
    const label = phrase([{ dueOn: previous, capitalOpen: 0, surcharge: 7000 }], payment.paid_at);
    expect(applied.applied).toBe(true);
    expect(payment.paid_at).toBe(today);
    expect(payment.period_label).toBe(label);
    expect(payment.period_label).not.toBe(`${today.slice(5, 7)}/${today.slice(0, 4)}`);
    expect(payment.period_label.startsWith(MONTHS[Number(previous.slice(5, 7)) - 1])).toBe(true);
    expect((await counts()).payments).toBe(before.payments + 1);
    expect((await counts()).journals).toBe(before.journals + 1);
  });

  it('junta varios meses en orden y sin repetir', async () => {
    const dues = (await query(`
      select (date_trunc('month', current_date) - interval '1 month' + interval '9 days')::date::text as older,
             (date_trunc('month', current_date) + interval '9 days')::date::text as current
    `)).rows[0];
    const schedule = [
      { dueOn: dues.current, capital: 40000, surcharge: 4000, capitalOpen: 0 },
      { dueOn: dues.older, capital: 40000, surcharge: 4000, capitalOpen: 0 },
      { dueOn: dues.older, capital: 40000, surcharge: 4000, capitalOpen: 0 },
    ];
    const id = '33333333-3333-4333-8333-333333333333';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 88000, 'Cuota social', 'pending', $2, '100714', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({ schedule })],
    );
    await apply(id, 'pay-many', 'approved', 88000);
    const payment = (await query(
      `select id, paid_at::text as paid_at, period_label from public.member_payments where meta->>'mp_intent_id' = $1`,
      [id],
    )).rows[0];
    const fresh = await query('select public.payment_period_label($1) as label', [payment.id]);
    expect(payment.period_label).toBe(phrase(
      [{ dueOn: dues.older, surcharge: 4000, capitalOpen: 0 }, { dueOn: dues.current, surcharge: 4000, capitalOpen: 0 }],
      payment.paid_at,
    ));
    expect(fresh.rows[0].label).toBe(payment.period_label);
    expect(payment.period_label.split(MONTHS[Number(dues.older.slice(5, 7)) - 1]).length - 1).toBe(1);
  });

  it('marca el mes que quedó abierto como parcial', async () => {
    const due = (await query(
      `select (date_trunc('month', current_date) + interval '9 days')::date::text as due`,
    )).rows[0].due;
    const id = '44444444-4444-4444-8444-444444444444';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 50000, 'Cuota social', 'pending', $2, '10160', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({ schedule: [{ dueOn: due, capital: 50000, surcharge: 0, capitalOpen: 15000 }] })],
    );
    await apply(id, 'pay-partial', 'approved', 50000);
    const payment = (await query(
      `select period_label from public.member_payments where meta->>'mp_intent_id' = $1`,
      [id],
    )).rows[0];
    expect(payment.period_label).toBe(`${MONTHS[Number(due.slice(5, 7)) - 1]} de ${due.slice(0, 4)} (parcial)`);
  });

  it('marca el mes futuro sin recargo como adelanto', async () => {
    const due = (await query(
      `select (date_trunc('month', current_date) + interval '1 month' + interval '9 days')::date::text as due`,
    )).rows[0].due;
    const id = '55555555-5555-4555-8555-555555555555';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 70000, 'Cuota social', 'pending', $2, '9779', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({ schedule: [{ dueOn: due, capital: 70000, surcharge: 0, capitalOpen: 0, kind: 'adelanto' }] })],
    );
    await apply(id, 'pay-advance', 'approved', 70000);
    const payment = (await query(
      `select paid_at::text as paid_at, period_label from public.member_payments where meta->>'mp_intent_id' = $1`,
      [id],
    )).rows[0];
    expect(payment.period_label).toBe(`${MONTHS[Number(due.slice(5, 7)) - 1]} de ${due.slice(0, 4)} (adelanto)`);
    expect(payment.paid_at.slice(0, 7) < due.slice(0, 7)).toBe(true);
  });

  it('cruza el año en orden cronológico', async () => {
    const schedule = [
      { dueOn: '2027-01-10', capital: 70000, surcharge: 0, capitalOpen: 0 },
      { dueOn: '2026-12-10', capital: 70000, surcharge: 0, capitalOpen: 0 },
    ];
    const id = '66666666-6666-4666-8666-666666666666';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 140000, 'Cuota social', 'pending', $2, '10160', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({ schedule })],
    );
    await apply(id, 'pay-year', 'approved', 140000);
    const payment = (await query(
      `select paid_at::text as paid_at, period_label from public.member_payments where meta->>'mp_intent_id' = $1`,
      [id],
    )).rows[0];
    expect(payment.period_label).toBe(phrase(schedule.slice().reverse(), payment.paid_at));
    expect(payment.period_label.indexOf('Diciembre de 2026')).toBeLessThan(payment.period_label.indexOf('Enero de 2027'));
    expect(payment.period_label).not.toMatch(/12\/2026|01\/2027/);
  });

  it('un webhook repetido no crea otro pago ni otro asiento', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const before = await counts();
    const again = await apply(id, 'pay-prev', 'approved', 77000);
    const after = await counts();
    expect(again.already).toBe(true);
    expect(after).toEqual(before);
  });

  it('un estado que no está aprobado no imputa ni etiqueta un mes', async () => {
    const id = '77777777-7777-4777-8777-777777777777';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 77000, 'Cuota social', 'pending', $2, '9779', 'ARS', '{"schedule":[{"dueOn":"2026-10-10","capital":70000}]}'::jsonb)`,
      [id, MEMBER],
    );
    const before = await counts();
    const result = await apply(id, 'pay-cancel', 'cancelled', 77000);
    expect(result.applied).toBe(false);
    expect(await counts()).toEqual(before);
  });

  it('el descuento no inventa un mes ni un segundo cobro', async () => {
    const due = (await query(
      `select (date_trunc('month', current_date) - interval '1 month' + interval '9 days')::date::text as due`,
    )).rows[0].due;
    const id = '88888888-8888-4888-8888-888888888888';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'dues', 76000, 'Cuota social', 'pending', $2, '9779', 'ARS', $3::jsonb)`,
      [id, MEMBER, JSON.stringify({
        discount: 1000,
        discountDetail: 'mostrador',
        schedule: [{ dueOn: due, capital: 70000, surcharge: 7000, capitalOpen: 0 }],
      })],
    );
    const before = await counts();
    await apply(id, 'pay-discount', 'approved', 76000);
    const payment = (await query(
      `select id, amount::text as amount, period_label, journal_entry_id from public.member_payments where meta->>'mp_intent_id' = $1`,
      [id],
    )).rows[0];
    const lineCount = (await query(
      'select count(*)::int as n from public.journal_lines where journal_entry_id = $1',
      [payment.journal_entry_id],
    )).rows[0].n;
    const after = await counts();
    expect(payment.amount).toBe('76000.00');
    expect(payment.period_label).toBe(`${MONTHS[Number(due.slice(5, 7)) - 1]} de ${due.slice(0, 4)}`);
    expect(payment.period_label).not.toMatch(/descuento/i);
    expect(lineCount).toBe(3);
    expect(after.payments).toBe(before.payments + 1);
    expect(after.journals).toBe(before.journals + 1);
    expect(after.entries).toBe(before.entries);
  });

  it('una reserva no recibe el mes de la cuota', async () => {
    const id = '99999999-9999-4999-8999-999999999999';
    await query(
      `insert into public.mp_intents (id, kind, amount, concept, status, member_id, member_number, currency, meta)
       values ($1, 'booking', 25000, 'Seña reserva · Mercado Pago', 'pending', $2, '100527', 'ARS', '{}'::jsonb)`,
      [id, MEMBER],
    );
    const before = await counts();
    const applied = await apply(id, 'pay-booking', 'approved', 25000);
    const after = await counts();
    const journal = (await query(
      `select source_module from public.journal_entries where source_id = $1`,
      [id],
    )).rows[0];
    expect(applied.applied).toBe(true);
    expect(journal.source_module).toBe('reservas');
    expect(after.payments).toBe(before.payments);
    expect(after.journals).toBe(before.journals + 1);
    expect(after.cash).toBe(before.cash);
  });

  it('un servicio que no es cuota no hereda el mes corriente', async () => {
    const payment = await query(
      `insert into public.member_payments (member_id, amount, paid_at, method, concept, period_label, meta)
       values ($1, 12000, current_date, 'mercadopago', 'Abono tenis', '11/2026', '{"chargeScope":"abono_tenis"}'::jsonb)
       returning id`,
      [MEMBER],
    );
    const label = await query('select public.payment_period_label($1) as label', [payment.rows[0].id]);
    expect(label.rows[0].label).toBe('Abono tenis');
  });

  it('no reetiqueta un cobro anulado ni toca su asiento', async () => {
    const journal = await query(
      `insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, entry_number)
       select id, date '2026-11-16', 'Cobro anulado', 'posted', 'cuotas', 900
       from public.fiscal_periods limit 1
       returning id`,
    );
    const payment = await query(
      `insert into public.member_payments (member_id, amount, paid_at, method, concept, period_label, journal_entry_id, meta)
       values ($1, 77000, date '2026-11-16', 'mercadopago', 'Cuota social', '11/2026', $2, '{"status":"void"}'::jsonb)
       returning id`,
      [MEMBER, journal.rows[0].id],
    );
    await query(
      `insert into public.dues_imputations (payment_id, member_id, due_on, capital, surcharge, capital_open, kind, voided_at)
       values ($1, $2, date '2026-10-10', 70000, 7000, 0, 'payment', now())`,
      [payment.rows[0].id, MEMBER],
    );
    await query(
      `insert into public.cash_movements (member_id, amount) values ($1, 77000)`,
      [MEMBER],
    );
    const before = await counts();
    const synced = await query(
      'select public.sync_member_payment_period_label($1)::jsonb as result',
      [payment.rows[0].id],
    );
    const row = (await query(
      'select period_label, paid_at::text as paid_at, amount::text as amount, journal_entry_id from public.member_payments where id = $1',
      [payment.rows[0].id],
    )).rows[0];
    expect(synced.rows[0].result.skipped).toBe('void');
    expect(row.period_label).toBe('11/2026');
    expect(row.paid_at).toBe('2026-11-16');
    expect(row.amount).toBe('77000.00');
    expect(row.journal_entry_id).toBe(journal.rows[0].id);
    expect(await counts()).toEqual(before);
  });

  it('corregir la etiqueta no crea pago, asiento, caja ni crédito', async () => {
    const journal = await query(
      `insert into public.journal_entries (entry_date, concept, status, source_module, entry_number)
       values (date '2026-11-22', 'Cuota octubre', 'posted', 'cuotas', 338)
       returning id`,
    );
    const payment = await query(
      `insert into public.member_payments (member_id, amount, paid_at, method, concept, period_label, journal_entry_id, receipt_number, meta)
       values ($1, 77000, date '2026-11-22', 'mercadopago', 'Cuota social · Octubre de 2026', '11/2026', $2, 'MP-95d7faf4', '{}'::jsonb)
       returning id`,
      [MEMBER, journal.rows[0].id],
    );
    await query(
      `update public.dues_imputations set voided_at = now() where payment_id = $1`,
      [payment.rows[0].id],
    );
    await query(
      `insert into public.dues_imputations (payment_id, member_id, due_on, capital, surcharge, capital_open, kind)
       values ($1, $2, date '2026-10-10', 70000, 7000, 0, 'payment')`,
      [payment.rows[0].id, MEMBER],
    );
    const before = await counts();
    const synced = await query(
      'select public.sync_member_payment_period_label($1)::jsonb as result',
      [payment.rows[0].id],
    );
    const row = (await query(
      'select period_label, paid_at::text as paid_at, amount::text as amount, journal_entry_id, receipt_number from public.member_payments where id = $1',
      [payment.rows[0].id],
    )).rows[0];
    expect(synced.rows[0].result.payments_created).toBe(0);
    expect(synced.rows[0].result.journal_entries_created).toBe(0);
    expect(synced.rows[0].result.cash_movements_created).toBe(0);
    expect(row.period_label).toBe('Octubre de 2026');
    expect(row.paid_at).toBe('2026-11-22');
    expect(row.amount).toBe('77000.00');
    expect(row.journal_entry_id).toBe(journal.rows[0].id);
    expect(row.receipt_number).toBe('MP-95d7faf4');
    expect(await counts()).toEqual(before);
  });

  it('el libro de noviembre con ficha en cero se informa y no se toca', async () => {
    await query(
      `insert into public.members (id, member_number, full_name, outstanding_balance)
       values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '10592', 'Lucas Robero Kricak', 0)`,
    );
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, collected, pending, source)
       values ('fll-nov-10592', '10592', date '2026-11-01', 'Noviembre del 2026', 70000, 0, 70000, 'liquidation')`,
    );
    const before = await counts();
    const drift = await query(
      `select member_number, outstanding_balance::text as balance, pending::text as pending, description
       from public.audit_fee_ledger_against_ficha('10592')`,
    );
    const line = (await query(
      `select amount::text as amount, collected::text as collected, pending::text as pending
       from public.fee_ledger_lines where id = 'fll-nov-10592'`,
    )).rows[0];
    expect(drift.rows).toEqual([{
      member_number: '10592',
      balance: '0.00',
      pending: '70000.00',
      description: 'Noviembre del 2026',
    }]);
    expect(line).toEqual({ amount: '70000.00', collected: '0.00', pending: '70000.00' });
    expect(await counts()).toEqual(before);
  });
});
