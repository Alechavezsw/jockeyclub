/**
 * Migraciones 20261210220000/100/200: las reglas de acceso calculan los permisos
 * una vez por consulta. Prueba que no cambia quién ve ni quién escribe qué, que
 * no deja nada a medio envolver y que espera (sin romper) si la tabla está ocupada.
 * Sólo datos ficticios.
 */
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from './embeddedPostgresHarness.js';

const read = (name) => readFileSync(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
const MIGRATIONS = [
  '20261210220000_rls_una_vez_mensajes',
  '20261210220100_rls_una_vez_panel',
  '20261210220200_rls_una_vez_resto',
];
const STAFF = '00000000-0000-4000-8000-0000000000a1';
const ACCOUNTANT = '00000000-0000-4000-8000-0000000000a2';
const CASHIER = '00000000-0000-4000-8000-0000000000a3';
const SOCIO = '00000000-0000-4000-8000-0000000000a4';
const NOBODY = '';
const IDENTITIES = { STAFF, ACCOUNTANT, CASHIER, SOCIO, NOBODY };
const BARE = /(?<!SELECT )(\b(?:has_staff_access|has_accounting_access|has_admin_access|is_cashier_desk)\(\)|"current_role"\(\)|\b(?:has_capability|user_has_role)\('[a-z_.]+'::text\))/;

let db;
const q = (sql, params = []) => db.pool.query(sql, params);

async function as(uid, sql, params = []) {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('test.uid', $1, true)", [uid]);
    await client.query('set local role authenticated');
    const result = await client.query(sql, params);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const TABLES = ['messages', 'journal_entries', 'journal_lines', 'profiles', 'cash_registers', 'member_payments', 'reservations'];
async function visibility() {
  const out = {};
  for (const [who, uid] of Object.entries(IDENTITIES)) {
    out[who] = {};
    for (const table of TABLES) {
      out[who][table] = Number((await as(uid, `select count(*) n from public.${table}`)).rows[0].n);
    }
  }
  return out;
}

async function policies() {
  return (await q(`select tablename, policyname, cmd, roles::text, qual, with_check
    from pg_policies where schemaname = 'public' order by 1, 2`)).rows;
}

let before;
let policiesBefore;

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'rls-wrap', poolMax: 3 });
  await q(`
  create schema auth;
  create role anon nologin; create role authenticated nologin;
  create type public.app_role as enum ('member', 'cashier', 'accountant', 'admin', 'superadmin');
  create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid', true), '')::uuid$$;
  create table public.profiles(id uuid primary key, role public.app_role);
  create table public.profile_roles(profile_id uuid, role_key text, revoked_at timestamptz);
  create function public.user_has_role(p_role text) returns boolean language sql stable security definer as $$
    select exists (select 1 from public.profile_roles where profile_id = auth.uid() and revoked_at is null and role_key = p_role)
      or exists (select 1 from public.profiles where id = auth.uid() and role::text = p_role)$$;
  create function public."current_role"() returns public.app_role language sql stable security definer as $$
    select coalesce((select role from public.profiles where id = auth.uid()), 'member')$$;
  create function public.has_capability(p text) returns boolean language sql stable security definer as $$
    select case p when 'staff.access' then public.user_has_role('admin') or public.user_has_role('cashier')
                  when 'payments.read' then public.user_has_role('admin') or public.user_has_role('accountant')
                  else false end$$;
  create function public.has_staff_access() returns boolean language sql stable security definer as $$select public.has_capability('staff.access')$$;
  create function public.has_admin_access() returns boolean language sql stable security definer as $$select public.user_has_role('admin')$$;
  create function public.has_accounting_access() returns boolean language sql stable security definer as $$
    select public.user_has_role('accountant') or public.user_has_role('admin') or public.user_has_role('cashier')$$;
  create function public.is_cashier_desk() returns boolean language sql stable security definer as $$
    select public.user_has_role('cashier') and not public.has_admin_access()$$;

  create table public.members(id uuid primary key default gen_random_uuid(), member_number text, profile_id uuid);
  create table public.messages(id uuid primary key default gen_random_uuid(), sender_key text, recipient_key text, body text, created_at timestamptz default now());
  create table public.journal_entries(id uuid primary key default gen_random_uuid(), concept text);
  create table public.journal_lines(id uuid primary key default gen_random_uuid(), journal_entry_id uuid, debit numeric);
  create table public.cash_registers(id uuid primary key default gen_random_uuid(), name text);
  create table public.member_payments(id uuid primary key default gen_random_uuid(), member_id uuid, amount numeric);
  create table public.reservations(id uuid primary key default gen_random_uuid(), member_id uuid, member_number text);

  -- Reglas copiadas de producción (mismas formas: OR, AND NOT, subconsultas, ya envueltas, current_role).
  alter table public.profiles enable row level security;
  create policy profiles_select_own_or_staff on public.profiles for select using ((id = (select auth.uid())) or has_staff_access());
  alter table public.messages enable row level security;
  create policy messages_select on public.messages for select using (has_staff_access() or (sender_key = ((select auth.uid()))::text)
    or (recipient_key = ((select auth.uid()))::text) or (recipient_key = 'all')
    or (recipient_key in (select members.member_number from public.members where members.profile_id = (select auth.uid())))
    or (sender_key in (select members.member_number from public.members where members.profile_id = (select auth.uid())))
    or ((recipient_key = 'ops') and has_staff_access()));
  create policy messages_insert on public.messages for insert with check ((select auth.uid()) is not null);
  create policy messages_update on public.messages for update
    using (has_staff_access() or (recipient_key in (select members.member_number from public.members where members.profile_id = (select auth.uid()))))
    with check (has_staff_access() or (recipient_key in (select members.member_number from public.members where members.profile_id = (select auth.uid()))));
  alter table public.journal_entries enable row level security;
  create policy journal_select on public.journal_entries for select using (has_accounting_access());
  create policy journal_insert on public.journal_entries for insert with check (has_accounting_access());
  alter table public.journal_lines enable row level security;
  create policy journal_lines_select on public.journal_lines for select using (has_accounting_access());
  create policy journal_lines_write on public.journal_lines for all using (has_accounting_access()) with check (has_accounting_access());
  alter table public.cash_registers enable row level security;
  create policy cash_registers_select on public.cash_registers for select using (has_accounting_access());
  create policy cash_registers_write on public.cash_registers for all
    using (has_admin_access() or ("current_role"() = 'accountant'::public.app_role))
    with check (has_admin_access() or ("current_role"() = 'accountant'::public.app_role));
  alter table public.member_payments enable row level security;
  create policy member_payments_select on public.member_payments for select using ((select has_capability('payments.read'))
    or exists (select 1 from public.members m where m.id = member_payments.member_id and m.profile_id = (select auth.uid())));
  create policy member_payments_insert on public.member_payments for insert
    with check ((has_accounting_access() or has_admin_access()) and not is_cashier_desk());
  alter table public.reservations enable row level security;
  create policy reservations_select on public.reservations for select using (has_staff_access()
    or exists (select 1 from public.members m where m.id = reservations.member_id and m.profile_id = (select auth.uid())));
  create policy reservations_delete on public.reservations to authenticated using (user_has_role('admin'));

  insert into public.profiles values ('${STAFF}', 'admin'), ('${ACCOUNTANT}', 'accountant'), ('${CASHIER}', 'cashier'), ('${SOCIO}', 'member');
  insert into public.members(member_number, profile_id) values ('100', '${SOCIO}'), ('200', null);
  insert into public.messages(sender_key, recipient_key, body) values
    ('ops', '100', 'a'), ('ops', '200', 'b'), ('100', 'ops', 'c'), ('200', 'ops', 'd'), ('ops', 'all', 'e'), ('${SOCIO}', 'ops', 'f');
  insert into public.journal_entries(concept) values ('x'), ('y');
  insert into public.journal_lines(journal_entry_id, debit) select id, 1 from public.journal_entries;
  insert into public.cash_registers(name) values ('Caja');
  insert into public.member_payments(member_id, amount) select id, 10 from public.members;
  insert into public.reservations(member_id, member_number) select id, member_number from public.members;
  grant usage on schema auth, public to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  before = await visibility();
  policiesBefore = await policies();
}, 120000);

afterAll(async () => { if (db) await stopEmbeddedPostgres(db); });

describe('reglas de acceso calculadas una vez por consulta', () => {
  it('la primera tanda espera si la tabla está ocupada y aplica igual', async () => {
    const busy = await db.pool.connect();
    await busy.query('begin');
    await busy.query('select count(*) from public.messages');
    const release = new Promise((resolve) => setTimeout(async () => {
      await busy.query('commit');
      busy.release();
      resolve();
    }, 3000));
    const started = Date.now();
    await q(read(MIGRATIONS[0]));
    await release;
    expect(Date.now() - started).toBeGreaterThanOrEqual(2500);
  }, 60000);

  it('si una escritura tiene tomada la tabla, no la cancela: falla entera y no cambia nada', async () => {
    const writer = await db.pool.connect();
    await writer.query('begin');
    await writer.query("insert into public.journal_entries(concept) values ('en curso')");
    const snapshot = await policies();
    try {
      await expect(q(read(MIGRATIONS[1]))).rejects.toThrow(/lock timeout/);
      expect(await policies()).toEqual(snapshot);
      expect((await writer.query('select 1 ok')).rows[0].ok).toBe(1);
    } finally {
      await writer.query('rollback');
      writer.release();
    }
  }, 90000);

  it('cancela una lectura del panel que no suelta la tabla y aplica la segunda tanda', async () => {
    const reader = await db.pool.connect();
    const hung = reader.query('WITH pgrst_source AS ( SELECT "public"."profiles".* FROM "public"."profiles" ) SELECT count(*), pg_sleep(60) FROM pgrst_source');
    const outcome = hung.then(() => 'terminó', (error) => error.message);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const started = Date.now();
    await q(read(MIGRATIONS[1]));
    expect(Date.now() - started).toBeLessThan(30000);
    expect(await outcome).toMatch(/canceling statement/);
    reader.release();
  }, 90000);

  it('aplica la tercera tanda y no deja ninguna llamada por fila', async () => {
    await q(read(MIGRATIONS[2]));
    const after = await policies();
    const bare = after.filter((p) => BARE.test(`${p.qual || ''} ${p.with_check || ''}`));
    expect(bare).toEqual([]);
    expect(after.map((p) => [p.tablename, p.policyname, p.cmd, p.roles]))
      .toEqual(policiesBefore.map((p) => [p.tablename, p.policyname, p.cmd, p.roles]));
    const changed = after.filter((p, i) => p.qual !== policiesBefore[i].qual || p.with_check !== policiesBefore[i].with_check);
    expect(changed.map((p) => p.policyname).sort()).toEqual([
      'cash_registers_select', 'cash_registers_write', 'journal_insert', 'journal_lines_select', 'journal_lines_write',
      'journal_select', 'member_payments_insert', 'messages_select', 'messages_update', 'profiles_select_own_or_staff',
      'reservations_delete', 'reservations_select',
    ]);
    const cash = after.find((p) => p.policyname === 'cash_registers_write');
    expect(cash.qual).toContain('( SELECT "current_role"() AS "current_role")');
    expect((await q("select indexname from pg_indexes where tablename = 'messages' order by 1")).rows.map((r) => r.indexname))
      .toEqual(['messages_pkey', 'messages_recipient_created_idx', 'messages_sender_created_idx']);
  });

  it('cada perfil sigue viendo exactamente las mismas filas', async () => {
    const after = await visibility();
    expect(after).toEqual(before);
    expect(after.STAFF.messages).toBe(6);
    expect(after.SOCIO.messages).toBe(4);
    expect(after.NOBODY.messages).toBe(1);
    expect(after.CASHIER.journal_lines).toBe(2);
    expect(after.SOCIO.journal_lines).toBe(0);
  });

  it('las escrituras siguen permitidas o rechazadas igual que antes', async () => {
    await expect(as(SOCIO, "insert into public.journal_entries(concept) values ('no')")).rejects.toThrow(/row-level security/);
    await expect(as(CASHIER, 'insert into public.member_payments(amount) values (1)')).rejects.toThrow(/row-level security/);
    await as(ACCOUNTANT, 'insert into public.member_payments(amount) values (1)');
    await as(ACCOUNTANT, "insert into public.cash_registers(name) values ('Contador')");
    await expect(as(CASHIER, "insert into public.cash_registers(name) values ('Cajero')")).rejects.toThrow(/row-level security/);
    expect((await as(SOCIO, "update public.messages set body = 'leído' where recipient_key in ('100', '200') returning id")).rowCount).toBe(1);
    expect((await as(SOCIO, 'delete from public.reservations returning id')).rowCount).toBe(0);
    expect((await as(STAFF, 'delete from public.reservations returning id')).rowCount).toBe(2);
  });

  it('volver a correrlas no cambia nada', async () => {
    const snapshot = await policies();
    for (const name of MIGRATIONS) await q(read(name));
    expect(await policies()).toEqual(snapshot);
  });
});
