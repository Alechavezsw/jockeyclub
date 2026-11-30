/**
 * Regularización administrativa contra la migración real, en PostgreSQL embebido.
 * No lee ni escribe la base del club.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '../../../supabase/migrations/20261130120000_regularizar_deuda_administrativa.sql'),
  'utf8',
);

const ACTOR = '11111111-1111-4111-8111-111111111111';
const MEMBER = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a1';
const OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000a2';

let db;
let client;

async function sql(text, params) {
  return client.query(text, params);
}

async function asActor(roles, appRole = '') {
  await sql(`select set_config('test.uid', $1, false), set_config('test.roles', $2, false), set_config('test.app_role', $3, false)`, [
    ACTOR,
    roles,
    appRole,
  ]);
}

function callRegularize({
  memberId = MEMBER,
  amount = -226300,
  expected = 226300,
  auxiliary = 226300,
  reason = 'Regularización autorizada de saldo histórico',
  key = 'regulariza-test-0001',
} = {}) {
  return sql(
    `select public.regularizar_deuda_administrativa($1, $2, $3, $4, $5, $6) as result`,
    [memberId, amount, expected, auxiliary, reason, key],
  );
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'jockey-regularizar', poolMax: 6 });
  client = await db.pool.connect();
  await sql(`
    create schema if not exists auth;
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('test.uid', true), '')::uuid
    $$;
    create or replace function public.user_has_role(p_role text) returns boolean
    language sql stable as $$
      select p_role = any (string_to_array(coalesce(current_setting('test.roles', true), ''), ','))
    $$;
    create or replace function public.current_role() returns text
    language sql stable as $$
      select nullif(current_setting('test.app_role', true), '')
    $$;
    create table public.members (
      id uuid primary key,
      member_number text,
      tier text,
      status text,
      years_active integer,
      profile_id text,
      outstanding_balance numeric,
      meta jsonb,
      updated_at timestamptz
    );
    create table public.member_dues_entries (
      id uuid primary key default gen_random_uuid(),
      member_id uuid not null references public.members(id),
      amount numeric not null,
      kind text,
      source text,
      charge_scope text,
      created_at timestamptz default now()
    );
    create table public.member_dues_periods (
      member_id uuid not null references public.members(id),
      due_on date not null,
      capital_open numeric not null default 0,
      late_base numeric not null default 0,
      primary key (member_id, due_on)
    );
    create table public.fee_ledger_lines (
      id text primary key,
      member_number text,
      line_date date,
      amount numeric,
      collected numeric,
      pending numeric,
      description text,
      source text
    );
    create table public.member_payments (
      id uuid primary key default gen_random_uuid(),
      member_id uuid
    );
    create table public.cash_movements (
      id uuid primary key default gen_random_uuid(),
      member_id uuid
    );
    create or replace function public.member_dues_balance(p_id uuid) returns numeric
    language sql stable as $$
      select coalesce(round(sum(amount), 2), 0)
      from public.member_dues_entries
      where member_id = p_id
    $$;
    create table public.audit_logs (
      id uuid primary key default gen_random_uuid(),
      actor_id uuid,
      action text,
      entity text,
      entity_id uuid,
      payload jsonb,
      created_at timestamptz default now()
    );
    create or replace function public.keep_member_dues_balance() returns trigger
    language plpgsql as $$
    begin
      new.outstanding_balance := public.member_dues_balance(new.id);
      return new;
    end;
    $$;
    create trigger trg_member_dues_balance
    before insert or update on public.members
    for each row execute function public.keep_member_dues_balance();
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then
        create role authenticated nologin;
      end if;
      if not exists (select 1 from pg_roles where rolname = 'anon') then
        create role anon nologin;
      end if;
    end $$;
  `);
  await sql(migrationSql);
  await sql(`
    insert into public.members (
      id, member_number, tier, status, years_active, profile_id, outstanding_balance, meta
    ) values (
      '${MEMBER}', '12572', 'socio_individual', 'active', 1, 'acceso-original', 226300,
      '{"unpaidCapital":"206000","familyGroupName":"Buigues","duesOpenPeriods":[{"dueOn":"2026-11-10","capital":40000,"capitalOpen":40000}]}'::jsonb
    );
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values ('${MEMBER}', 226300, 'opening', 'opening:${MEMBER}');
    update public.members set updated_at = now() where id = '${MEMBER}';
    insert into public.member_dues_periods (member_id, due_on, capital_open, late_base)
    values ('${MEMBER}', '2026-11-10', 40000, 4000);
    insert into public.fee_ledger_lines (id, member_number, line_date, amount, collected, pending, description, source)
    values
      ('nov', '12572', '2026-11-01', 40000, 0, 40000, 'Cuota noviembre', 'liquidation'),
      ('adj', '12572', '2026-11-23', 186300, 0, 186300, 'Ajuste histórico', 'connect_admin_reconciliation_20261123');
    insert into public.members (
      id, member_number, tier, status, years_active, outstanding_balance, meta
    ) values (
      '${OTHER}', '99999', 'socio_individual', 'active', 4, 1000, '{}'::jsonb
    );
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values ('${OTHER}', 1000, 'opening', 'opening:${OTHER}');
    update public.members set updated_at = now() where id = '${OTHER}';
  `);
}, 120000);

afterAll(async () => {
  if (client) client.release();
  if (!db) return;
  await stopEmbeddedPostgres(db);
});

describe('regularizar_deuda_administrativa', () => {
  it('rechaza una llamada sin usuario', async () => {
    await sql(`select set_config('test.uid', '', false)`);
    await expect(callRegularize()).rejects.toThrow(/entrar con tu usuario/i);
  });

  it('rechaza a administración y a caja', async () => {
    await asActor('admin', 'admin');
    await expect(callRegularize()).rejects.toThrow(/superadmin o contador/i);
    await asActor('cashier', 'cashier');
    await expect(callRegularize()).rejects.toThrow(/superadmin o contador/i);
  });

  it('rechaza motivo corto, importe a favor y saldo anterior distinto', async () => {
    await asActor('accountant', 'accountant');
    await expect(callRegularize({ reason: 'corto' })).rejects.toThrow(/motivo/i);
    await expect(callRegularize({ amount: 100 })).rejects.toThrow(/bajar deuda/i);
    await expect(callRegularize({ amount: -300000 })).rejects.toThrow(/saldo a favor/i);
    await expect(callRegularize({ expected: 1 })).rejects.toThrow(/saldo de la ficha cambió/i);
    await expect(callRegularize({ auxiliary: 1 })).rejects.toThrow(/saldo del libro cambió/i);
  });

  it('un rol sin permiso de ejecución no puede llamar la función', async () => {
    await sql(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'regularize_outsider') then
          create role regularize_outsider nologin;
        end if;
      end $$;
      grant usage on schema public to regularize_outsider;
    `);
    const client = await db.pool.connect();
    try {
      await client.query('set role regularize_outsider');
      await expect(client.query(
        `select public.regularizar_deuda_administrativa($1, $2, $3, $4, $5, $6)`,
        [MEMBER, -1, 226300, 226300, 'motivo suficiente', 'regulariza-test-outsider'],
      )).rejects.toThrow(/permission denied/i);
    } finally {
      await client.query('reset role');
      client.release();
    }
  });

  it('regulariza ficha y libro sin cobro, y la repetición no vuelve a bajar', async () => {
    await asActor('superadmin', 'superadmin');
    const first = await callRegularize();
    expect(first.rows[0].result).toMatchObject({
      already_applied: false,
      outstanding_balance: 0,
      auxiliary_balance: 0,
      amount: -226300,
    });

    const member = await sql(
      `select tier, status, years_active, profile_id, outstanding_balance, meta from public.members where id = $1`,
      [MEMBER],
    );
    expect(member.rows[0]).toMatchObject({
      tier: 'socio_individual',
      status: 'active',
      years_active: 1,
      profile_id: 'acceso-original',
    });
    expect(Number(member.rows[0].outstanding_balance)).toBe(0);
    expect(Number(member.rows[0].meta.unpaidCapital)).toBe(0);
    expect(member.rows[0].meta.familyGroupName).toBe('Buigues');
    expect(member.rows[0].meta.duesOpenPeriods).toEqual([]);

    const lines = await sql(
      `select id, amount, collected, pending, description from public.fee_ledger_lines where member_number = '12572' order by id`,
    );
    expect(lines.rows.map((row) => ({
      id: row.id,
      amount: Number(row.amount),
      collected: Number(row.collected),
      pending: Number(row.pending),
      description: row.description,
    }))).toEqual([
      { id: 'adj', amount: 186300, collected: 0, pending: 0, description: 'Ajuste histórico' },
      { id: 'nov', amount: 40000, collected: 0, pending: 0, description: 'Cuota noviembre' },
    ]);

    const opening = await sql(
      `select count(*)::int as n from public.member_dues_entries where member_id = $1 and kind = 'opening' and amount = 226300`,
      [MEMBER],
    );
    expect(opening.rows[0].n).toBe(1);

    const period = await sql(
      `select capital_open, late_base from public.member_dues_periods where member_id = $1`,
      [MEMBER],
    );
    expect(Number(period.rows[0].capital_open)).toBe(0);
    expect(Number(period.rows[0].late_base)).toBe(0);

    const payments = await sql(`select count(*)::int as n from public.member_payments`);
    const cash = await sql(`select count(*)::int as n from public.cash_movements`);
    expect(payments.rows[0].n).toBe(0);
    expect(cash.rows[0].n).toBe(0);

    const audit = await sql(
      `select actor_id, action, payload from public.audit_logs where entity_id = $1`,
      [MEMBER],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].action).toBe('regularizacion_administrativa');
    expect(audit.rows[0].actor_id).toBe(ACTOR);
    expect(audit.rows[0].payload).toMatchObject({
      old_outstanding_balance: 226300,
      new_outstanding_balance: 0,
      old_auxiliary_balance: 226300,
      new_auxiliary_balance: 0,
      payments_created: 0,
      cash_movements_created: 0,
    });

    const again = await callRegularize();
    expect(again.rows[0].result.already_applied).toBe(true);
    const entries = await sql(
      `select count(*)::int as n from public.member_dues_entries where member_id = $1 and kind = 'regularizacion_administrativa'`,
      [MEMBER],
    );
    expect(entries.rows[0].n).toBe(1);
    const audits = await sql(`select count(*)::int as n from public.audit_logs`);
    expect(audits.rows[0].n).toBe(1);

    const other = await sql(`select outstanding_balance from public.members where id = $1`, [OTHER]);
    expect(Number(other.rows[0].outstanding_balance)).toBe(1000);
  });

  it('si el saldo se mueve mientras tanto, la otra operación no pisa', async () => {
    await asActor('accountant', 'accountant');
    const holder = await db.pool.connect();
    const caller = await db.pool.connect();
    try {
      await caller.query(
        `select set_config('test.uid', $1, false), set_config('test.roles', 'accountant', false), set_config('test.app_role', 'accountant', false)`,
        [ACTOR],
      );
      await caller.query(`set statement_timeout = '4000ms'`);
      await holder.query('begin');
      await holder.query(`select id from public.members where id = $1 for update`, [OTHER]);
      const pending = caller.query(
        `select public.regularizar_deuda_administrativa($1, $2, $3, $4, $5, $6)`,
        [OTHER, -1000, 1000, 0, 'Regularización que llega tarde', 'regulariza-test-carrera'],
      );
      await holder.query(
        `insert into public.member_dues_entries (member_id, amount, kind, source) values ($1, -200, 'ajuste', 'carrera-other')`,
        [OTHER],
      );
      await holder.query(`update public.members set updated_at = now() where id = $1`, [OTHER]);
      await holder.query('commit');
      await expect(pending).rejects.toThrow(/saldo de la ficha cambió/i);
      const left = await sql(`select outstanding_balance from public.members where id = $1`, [OTHER]);
      expect(Number(left.rows[0].outstanding_balance)).toBe(800);
    } finally {
      await holder.query('rollback').catch(() => {});
      holder.release();
      caller.release();
    }
  });
});
