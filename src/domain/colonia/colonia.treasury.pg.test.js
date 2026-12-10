/**
 * Cobro de Colonia → caja del día y asiento. Postgres descartable.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const stripSeeds = (sql) => sql
  .replace(/insert into public\.chart_of_accounts[\s\S]*?on conflict \(code\) do update[\s\S]*?is_active = true;/, '')
  .replace(/insert into public\.role_capabilities[\s\S]*?on conflict do nothing;/g, '');

const mig1 = stripSeeds(readFileSync(join(root, 'supabase/migrations/20261124140000_colonia_verano_module.sql'), 'utf8'));
const mig2 = readFileSync(join(root, 'supabase/migrations/20261124150000_colonia_ops_hardening.sql'), 'utf8');
const mig3 = stripSeeds(readFileSync(join(root, 'supabase/migrations/20261124160000_colonia_prod_readiness.sql'), 'utf8'));
const treasurySql = readFileSync(join(root, 'supabase/migrations/20261124260000_colonia_caja_asientos.sql'), 'utf8');
const posCashSql = readFileSync(join(root, 'supabase/migrations/20261125120000_colonia_pos_entra_en_caja.sql'), 'utf8');
const mpSql = readFileSync(join(root, 'supabase/migrations/20261124270000_colonia_mercadopago.sql'), 'utf8');

let cluster;
let databaseDir;
let pool;
let actorId;
let enrollmentId;
let sessionId;

const paymentFixtures = join(root,'src/domain/payments/fixtures');
const accountSchema = readFileSync(join(paymentFixtures,'mpCombinedAtomicSchema.sql'),'utf8');
function paymentTable(name) {
  const start=accountSchema.indexOf('create table public.'+name);
  if (start<0) throw new Error('Tabla de prueba desconocida '+name);
  return accountSchema.slice(start,accountSchema.indexOf(');',start)+2);
}

const schemaSql = `
create extension if not exists pgcrypto;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create table if not exists public.members (
  id uuid primary key,
  member_number text unique,
  full_name text,
  outstanding_balance numeric(14,2) default 0
);
${paymentTable('member_dues_entries')}
${paymentTable('dues_imputations')}
create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(), member_id uuid, amount numeric(14,2)
);
create or replace function public.has_admin_access()
returns boolean language sql stable as $$
  select coalesce(current_setting('jc.is_admin', true), 'off') = 'on'
$$;
create or replace function public.has_capability(p_cap text)
returns boolean language sql stable as $$
  select coalesce(current_setting('jc.is_admin', true), 'off') = 'on'
$$;

do $$ begin
  create type public.account_type as enum ('asset', 'liability', 'equity', 'income', 'expense');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.entry_status as enum ('draft', 'posted', 'void');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.cash_session_status as enum ('open', 'closed', 'discrepancy');
exception when duplicate_object then null; end $$;

create table if not exists public.profiles (
  id uuid primary key
);
create table if not exists public.fiscal_periods (
  id uuid primary key,
  name text not null,
  year integer not null,
  starts_on date not null,
  ends_on date not null,
  is_closed boolean not null default false
);
create table if not exists public.chart_of_accounts (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  account_type public.account_type not null,
  parent_id uuid,
  level smallint not null default 3,
  is_postable boolean not null default true,
  is_cash_account boolean not null default false,
  is_active boolean not null default true
);
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  entry_number bigserial,
  fiscal_period_id uuid not null references public.fiscal_periods (id),
  entry_date date not null,
  concept text not null,
  reference text,
  status public.entry_status not null default 'draft',
  source_module text,
  source_id uuid,
  created_by uuid,
  posted_by uuid,
  posted_at timestamptz,
  voided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists journal_entries_source_uidx
  on public.journal_entries (source_module, source_id)
  where source_id is not null;
create table if not exists public.journal_lines (
  id uuid primary key default gen_random_uuid(),
  journal_entry_id uuid not null references public.journal_entries (id) on delete cascade,
  account_id uuid not null references public.chart_of_accounts (id),
  line_order smallint not null default 1,
  debit numeric(14, 2) not null default 0,
  credit numeric(14, 2) not null default 0,
  memo text
);
create table if not exists public.cash_registers (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  account_id uuid not null references public.chart_of_accounts (id),
  is_active boolean not null default true
);
create table if not exists public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  cash_register_id uuid not null references public.cash_registers (id),
  opened_by uuid not null references public.profiles (id),
  opened_at timestamptz not null default now(),
  status public.cash_session_status not null default 'open',
  opening_balance numeric(14,2) not null default 0
);
create table if not exists public.mp_intents (
  preference_id text,
  id uuid primary key default gen_random_uuid(),
  member_id uuid,
  member_number text,
  kind text,
  status text,
  amount numeric(14,2),
  currency text,
  concept text,
  provider_payment_id text,
  external_reference text,
  applied_at timestamptz,
  updated_at timestamptz,
  meta jsonb not null default '{}'::jsonb
);
create table if not exists public.cash_movements (
  id uuid primary key default gen_random_uuid(),
  cash_session_id uuid not null references public.cash_sessions (id),
  movement_type text not null,
  amount numeric(14,2) not null,
  concept text not null,
  related_account_id uuid,
  member_id uuid,
  created_by uuid,
  journal_entry_id uuid,
  created_at timestamptz not null default now()
);
`;

async function query(sql, params = []) {
  return pool.query(sql, params);
}

async function asAdmin(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [actorId]);
    await client.query(`select set_config('jc.is_admin', 'on', true)`);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    try { await client.query('rollback'); } catch { /* ignore */ }
    throw err;
  } finally {
    client.release();
  }
}

describe('colonia tesorería', () => {
  beforeAll(async () => {
    ({ cluster, databaseDir, pool } = await startEmbeddedPostgres({ label: 'colonia-caja' }));
    await query(schemaSql);
    await query(mig1);
    await query(mig2);
    await query(mig3);
    actorId = randomUUID();
    await query(`insert into public.profiles (id) values ($1)`, [actorId]);
    await query(
      `insert into public.members (id, member_number, full_name, outstanding_balance)
       values ($1, '88001', 'Socio Caja', 70000)`,
      [randomUUID()],
    );
    await query(
      `insert into public.fiscal_periods (id, name, year, starts_on, ends_on)
       values ($1, '2026', 2026, '2026-01-01', '2026-12-31')`,
      [randomUUID()],
    );
    await query(
      `insert into public.chart_of_accounts (code, name, account_type)
       values ('1.1.01', 'Caja General', 'asset'),
              ('1.1.03', 'Banco Macro', 'asset'),
              ('1.1.08', 'Mercado Pago', 'asset'),
              ('1.1.09', 'Tarjetas a cobrar', 'asset'),
              ('4.1.01', 'Cuotas Sociales', 'income'),
              ('4.1.05', 'Ingresos por financiación tarjetas', 'income')`,
    );
    const caja = await query(`select id from public.chart_of_accounts where code = '1.1.01'`);
    const register = await query(
      `insert into public.cash_registers (code, name, account_id)
       values ('GEN', 'Caja General', $1) returning id`,
      [caja.rows[0].id],
    );
    const session = await query(
      `insert into public.cash_sessions (cash_register_id, opened_by, status)
       values ($1, $2, 'open') returning id`,
      [register.rows[0].id, actorId],
    );
    sessionId = session.rows[0].id;
    await query(treasurySql);
    const financing=readFileSync(join(root,'supabase/migrations/20261125110000_colonia_pos_financiacion.sql'),'utf8');
    await query(financing.slice(financing.indexOf('do $patch$')));
    await query(posCashSql);
    await query(mpSql);

    const season = await query(`select id from public.colonia_seasons where code = '2026-2027'`);
    const guardianId = randomUUID();
    const studentId = randomUUID();
    enrollmentId = randomUUID();
    await query(
      `insert into public.colonia_guardians (id, full_name, phone) values ($1, 'Tutor', '2644000000')`,
      [guardianId],
    );
    await query(
      `insert into public.colonia_students (id, full_name, birth_date, member_kind, identity_key)
       values ($1, 'Hijo Caja', '2018-05-01', 'socio', 'dni:60111000')`,
      [studentId],
    );
    await query(
      `insert into public.colonia_enrollments (id, season_id, student_id, guardian_id, plan_key, status)
       values ($1, $2, $3, $4, 'cuota', 'confirmada')`,
      [enrollmentId, season.rows[0].id, studentId, guardianId],
    );
  }, 120_000);

  afterAll(async () => {
    await stopEmbeddedPostgres({ cluster, databaseDir, pool });
  });

  it('el efectivo entra a la caja y al asiento de Colonia, sin tocar la cuota', async () => {
    const pay = await asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'efectivo', 50000, 'confirmed', 'EFE-1', 'idem-caja-1', 'Cajero') as r`,
      [enrollmentId],
    ));
    const body = pay.rows[0].r;
    expect(body.journal_entry_id).toBeTruthy();
    expect(body.cash_movement_id).toBeTruthy();

    const lines = await query(
      `select a.code, l.debit, l.credit
       from public.journal_lines l
       join public.chart_of_accounts a on a.id = l.account_id
       where l.journal_entry_id = $1
       order by l.line_order`,
      [body.journal_entry_id],
    );
    expect(lines.rows).toEqual([
      { code: '1.1.01', debit: '50000.00', credit: '0.00' },
      { code: '4.1.06', debit: '0.00', credit: '50000.00' },
    ]);

    const movement = await query(
      `select cash_session_id, movement_type, amount from public.cash_movements where id = $1`,
      [body.cash_movement_id],
    );
    expect(movement.rows[0].cash_session_id).toBe(sessionId);
    expect(movement.rows[0].movement_type).toBe('income');
    expect(Number(movement.rows[0].amount)).toBe(50000);

    const social = await query(`select outstanding_balance from public.members where member_number = '88001'`);
    expect(Number(social.rows[0].outstanding_balance)).toBe(70000);

    const again = await asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'efectivo', 50000, 'confirmed', 'EFE-1', 'idem-caja-1', 'Cajero') as r`,
      [enrollmentId],
    ));
    expect(again.rows[0].r.duplicate).toBe(true);
    const journals = await query(
      `select count(*)::int as n from public.journal_entries where source_module = 'colonia'`,
    );
    expect(journals.rows[0].n).toBe(1);
  });

  it('la transferencia asienta en el banco y no mueve la caja', async () => {
    const pending = await asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'transferencia', 150000, 'pending', 'TR-1', 'idem-banco-1', 'Cajero') as r`,
      [enrollmentId],
    ));
    expect(pending.rows[0].r.journal_entry_id).toBeFalsy();

    const confirmed = await asAdmin((client) => client.query(
      `select public.colonia_confirm_payment($1, 'Cajero') as r`,
      [pending.rows[0].r.payment.id],
    ));
    const body = confirmed.rows[0].r;
    expect(body.cash_movement_id).toBeFalsy();
    const lines = await query(
      `select a.code, l.debit, l.credit
       from public.journal_lines l
       join public.chart_of_accounts a on a.id = l.account_id
       where l.journal_entry_id = $1
       order by l.line_order`,
      [body.journal_entry_id],
    );
    expect(lines.rows.map((row) => row.code)).toEqual(['1.1.03', '4.1.06']);
    expect(Number(lines.rows[0].debit)).toBe(150000);
  });

  it('la cuota con tarjeta entra en la caja del día', async () => {
    const pay = await asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'pos', 77000, 'confirmed', 'POS-1', 'idem-pos-1', 'Cajero') as r`,
      [enrollmentId],
    ));
    const body = pay.rows[0].r;
    const lines = await query(
      `select a.code, l.debit, l.credit from public.journal_lines l
       join public.chart_of_accounts a on a.id = l.account_id
       where l.journal_entry_id = $1
       order by l.line_order`,
      [body.journal_entry_id],
    );
    expect(lines.rows.map((row) => row.code)).toEqual(['1.1.01', '4.1.06']);
    expect(Number(lines.rows[0].debit)).toBe(77000);
    expect(body.cash_movement_id).toBeTruthy();
    const movement = await query(
      `select cash_session_id, movement_type, amount from public.cash_movements where id = $1`,
      [body.cash_movement_id],
    );
    expect(movement.rows[0].cash_session_id).toBe(sessionId);
    expect(movement.rows[0].movement_type).toBe('income');
    expect(Number(movement.rows[0].amount)).toBe(77000);
  });

  it('Mercado Pago acredita Colonia en 1.1.08 y no mueve la cuota ni la caja', async () => {
    const intentId = randomUUID();
    await query(
      `insert into public.mp_intents (id, kind, status, amount, currency, concept, provider_payment_id, meta)
       values ($1, 'colonia', 'approved', 40000, 'ARS', 'Colonia de Verano', 'pay-col-1', $2::jsonb)`,
      [intentId, JSON.stringify({ enrollmentId })],
    );
    const socialBefore = await query(`select outstanding_balance from public.members where member_number = '88001'`);
    const applied = await asAdmin((client) => client.query(
      `select public.colonia_apply_mp_intent($1) as r`,
      [intentId],
    ));
    const body = applied.rows[0].r;
    expect(body.applied).toBe(true);
    const lines = await query(
      `select a.code, l.debit, l.credit
       from public.journal_lines l
       join public.chart_of_accounts a on a.id = l.account_id
       where l.journal_entry_id = $1
       order by l.line_order`,
      [body.journal_entry_id],
    );
    expect(lines.rows.map((row) => row.code)).toEqual(['1.1.08', '4.1.06']);
    expect(Number(lines.rows[0].debit)).toBe(40000);
    const cash = await query(
      `select count(*)::int as n from public.cash_movements m
       join public.journal_entries e on e.id = m.journal_entry_id
       where e.source_id = $1`,
      [body.payment_id],
    );
    expect(cash.rows[0].n).toBe(0);
    const again = await asAdmin((client) => client.query(
      `select public.colonia_apply_mp_intent($1) as r`,
      [intentId],
    ));
    expect(again.rows[0].r.already).toBe(true);
    const journals = await query(
      `select count(*)::int as n from public.journal_entries where source_module = 'colonia' and source_id = $1`,
      [body.payment_id],
    );
    expect(journals.rows[0].n).toBe(1);
    const social = await query(`select outstanding_balance from public.members where member_number = '88001'`);
    expect(social.rows[0].outstanding_balance).toBe(socialBefore.rows[0].outstanding_balance);
  });

  it('sin caja abierta el efectivo no se acredita', async () => {
    await query(`update public.cash_sessions set status = 'closed' where id = $1`, [sessionId]);
    await expect(asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'efectivo', 1000, 'confirmed', null, 'idem-cerrada', 'Cajero')`,
      [enrollmentId],
    ))).rejects.toThrow(/caja del día/i);
    const leftover = await query(
      `select count(*)::int as n from public.colonia_payments where idempotency_key = 'idem-cerrada'`,
    );
    expect(leftover.rows[0].n).toBe(0);
  });
  describe('integración del portal, Caja y conciliación de Colonia', () => {
    const migration = (name) => readFileSync(join(root,'supabase/migrations',name+'.sql'),'utf8');
    const latest = migration('20261205125802_colonia_portal_cobros_conciliacion');
    const payerId = randomUUID();
    let child, enrollment, guardian, season;
    beforeAll(async () => {
      await query("alter table public.members add column profile_id uuid, add column meta jsonb default '{}'; alter table public.mp_intents add column created_at timestamptz default now()");
      await query(migration('20261124170000_colonia_portal_integration'));
      const tariff = migration('20261130190000_colonia_tariff_integrity');
      await query(tariff.slice(tariff.indexOf('create or replace function public.colonia_tariff_amount'),tariff.indexOf('create or replace function public.colonia_assert_sibling_plan')));
      const identity = migration('20261130233000_colonia_identity_interest');
      await query(identity.slice(identity.indexOf('create or replace function public.colonia_payment_matches_tariff'),identity.indexOf('create or replace function public.colonia_submit_portal_enrollment')));
      await query('create trigger trg_colonia_payment_matches_tariff before insert or update on public.colonia_payments for each row execute function public.colonia_payment_matches_tariff()');
      const monthly = migration('20261201120000_colonia_cuota_cada_mes');
      await query(monthly.slice(0,monthly.indexOf('create or replace function public.colonia_post_charge')));
      const confirm = migration('20261125140000_colonia_confirm_when_paid');
      await query(confirm.slice(0,confirm.indexOf('create or replace function public.colonia_record_payment')));
      await query(migration('20261125200000_colonia_cuota_interes_15'));
      await query("alter table public.members add column document_number text, add column status text default 'active'; create function public.member_is_operational(m public.members) returns boolean language sql as $$select m.status='active'$$");
      const security = migration('20261130220000_colonia_security_integrity');
      await query(security.slice(0,security.indexOf('create or replace function public.colonia_post_charge')));

      await query(identity.slice(0,identity.indexOf('create or replace function public.colonia_post_charge')));
      const each = migration('20261201133000_colonia_socio_cada_alumno');
      await query(each);
      await query(latest);
      await query(latest);
      await query(migration('20261205133253_colonia_cobro_familiar'));
      // Los dos circuitos comparten las tablas y los triggers contables del mismo PostgreSQL.
      for (const table of ['member_payments','member_dues_periods','fee_ledger_lines','audit_logs']) await query(paymentTable(table));
      await query(accountSchema.slice(accountSchema.indexOf('create function public.club_today()')));
      await query("alter table public.members add next_due_date date, add overdue_since date, add updated_at timestamptz; alter table public.mp_intents add created_by uuid; alter table public.chart_of_accounts add description text");
      await query("create unique index member_dues_entries_source on public.member_dues_entries(source) where source<>''");
      await query("insert into public.chart_of_accounts(code,name,account_type) values('2.1.08','Créditos sociales','liability'),('5.1.07','Descuentos','expense')");
      const frozen=migration('20261126120000_frozen_historical_dues_agreement');
      await query(frozen.slice(frozen.indexOf('create table if not exists'),frozen.indexOf('alter table public.member_dues_frozen_agreements enable')));
      await query(frozen.slice(frozen.indexOf('create or replace function public.cobro_due_is_frozen'),frozen.indexOf('create or replace function public.cobro_reject_frozen_manipulation')));
      await query(migration('20261205130000_abonos_tenis_cuenta_separada'));
      await query(migration('20261205143000_mp_combined_posting_quote'));
      await query(readFileSync(join(paymentFixtures,'mpProductionTriggers.sql'),'utf8'));
      await query("create trigger trg_member_dues_balance before update on public.members for each row execute function public.keep_member_dues_balance()");
      const atomic=migration('20261205144000_mp_combined_atomic_apply');
      await query(atomic.slice(0,atomic.indexOf('do $patch$')));
      await query(atomic.match(/execute \$apply\$([\s\S]*?)\$apply\$/)[1]);
      await query(atomic.match(/execute \$trigger\$([\s\S]*?)\$trigger\$/)[1]);
      await query('create trigger post_payment after insert on public.member_payments for each row execute function public.member_payment_posts_dues()');
      const notices=migration('20261114140000_mp_ops_payment_notice');
      await query(notices.slice(0,notices.indexOf('drop trigger')));
      await query(atomic.slice(atomic.indexOf('do $ops$')));
      await query(migration('20261205144100_mp_cuenta_colonia'));
      await query(migration('20261205144200_mp_cuenta_colonia_grupo'));
      await query(migration('20261205144300_colonia_conciliacion_mostrador'));
      await query(migration('20261206132551_colonia_cuatro_hermanos_una_operacion'));
      await query("alter table public.members add birth_date date, add tier text; create table if not exists public.app_settings(key text primary key,value jsonb)");
      const commission = migration('20261203110000_comision_hogar_sin_cuota');
      await query(commission.slice(0,commission.indexOf('insert into public.member_dues_entries')));
      await query("create function public.has_staff_access() returns boolean language sql as $$ select public.has_admin_access() $$");
      await query(migration('20260927190000_pool_accesses'));
      await query("insert into public.chart_of_accounts(code,name,account_type) values('4.1.02','Reservas e Instalaciones','income') on conflict do nothing");
      await query(migration('20261205150805_mp_pileta_temporada'));
      await query(migration('20261206141000_mp_meses_por_concepto'));
      const posAuthority = migration('20261121180000_pos_financing_server_authority');
      await query(posAuthority.slice(posAuthority.indexOf('create or replace function public.payment_plans_catalog'),
        posAuthority.indexOf('grant execute on function public.authorize_pos_card_financing')));
      await query(migration('20261206092732_pileta_cobro_familiar_atomico'));
      await query(migration('20261206122537_pileta_tope_familiar_temporada'));
      await query("alter table public.fee_ledger_lines add column description text default ''");
      const clear = migration('20261122153000_registrar_cobro_reject_ineligible_due_ons');
      await query(clear.slice(clear.indexOf('create or replace function public.cobro_admin_clear_rows'),
        clear.indexOf('create or replace function public.cobro_due_uncovered_capital')));
      const amet = migration('20261020190000_amet_due_day');
      await query(amet.slice(0,amet.indexOf('create or replace function public.members_pending_due_notice')));
      const coverage = migration('20261129120000_social_month_coverage');
      await query(coverage.slice(0,coverage.indexOf('create or replace function public.member_period_is_covered')));
      await query(migration('20261206114445_accesos_solo_cuota_social'));
      const ops = migration('20260726150000_ops_modules');
      await query(ops.slice(ops.indexOf('create table if not exists public.facilities'),ops.indexOf('create table if not exists public.reservations')));
      await query('alter table public.reservations add member_number text, add facility_id text, add time_slot text, add reservation_date date, add guests integer, add created_at timestamptz, add status text, add meta jsonb');
      const cashBalance = migration('20261118230000_pago_pos_tarjetas_a_cobrar');
      await query(cashBalance.slice(cashBalance.indexOf('create or replace function public.completar_pago_reserva')));
      await query(migration('20261205161000_mp_reserva_saldo'));
      await query(migration('20261210163500_colonia_sincronizar_pagos_acreditados'));
      await query(migration('20261210181500_colonia_primera_cuota_diciembre'));
      await query("update public.colonia_seasons set promotion_periodicity='season' where code='2026-2027'");
      season = (await query("select id from public.colonia_seasons where code='2026-2027'")).rows[0].id;
      await query("insert into public.members(id,member_number,profile_id,outstanding_balance) values ($1,'TEST-COLONIA',$2,70000)",[payerId,actorId]);
    });
    beforeEach(async () => {
      child=randomUUID(); enrollment=randomUUID(); guardian=randomUUID();
      await query("insert into public.colonia_guardians(id,full_name,member_id) values ($1,'Tutor de prueba',$2)",[guardian,payerId]);
      await query("insert into public.colonia_students(id,full_name,birth_date,member_kind,identity_key) values($1,'Alumno de prueba','2018-01-15','no_socio',$2)",[child,'test:'+child]);
      await query("insert into public.colonia_enrollments(id,season_id,student_id,guardian_id,plan_key,status) values($1,$2,$3,$4,'cuota','confirmada')",[enrollment,season,child,guardian]);
      await query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount,note) values ($1,$2,$3,'colonia_inscripcion',50000,'Alta'),($1,$2,$3,'colonia_cuota',180000,'Cuota 2026-12'),($1,$2,$3,'colonia_cuota',180000,'Cuota 2027-01')",[season,enrollment,child]);
    });
    it('impide generar noviembre y conserva la fecha de alta de una cuota anticipada',async()=>{
      await expect(query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount,note) values($1,$2,$3,'colonia_cuota',180000,'Cuota 2026-11')",[season,enrollment,child])).rejects.toThrow(/primera cuota de Colonia/);
      await expect(query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount,note,created_at) values($1,$2,$3,'colonia_cuota',180000,'Plan cuota','2026-11-25')",[season,enrollment,child])).rejects.toThrow(/ya está en la cuenta/);
      await query("update public.colonia_charges set status='void' where enrollment_id=$1 and note='Cuota 2026-12'",[enrollment]);
      const early=(await query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount,note,created_at) values($1,$2,$3,'colonia_cuota',180000,'Plan cuota','2026-11-25') returning note,created_at::text",[season,enrollment,child])).rows[0];
      expect(early.note).toMatch(/^Cuota 2026-12/);
      expect(early.created_at).toMatch(/^2026-11-25/);
    });
    it('corrige un cargo duplicado y consume el anticipo sin registrar un pago nuevo',async()=>{
      // Recrea exactamente una cuenta histórica: inscripción + dos cargos,
      // dos pagos reales. No se crea ninguna cuota futura para absorber el exceso.
      await query("alter table public.colonia_charges disable trigger colonia_billing_period_guard");
      try { await query("update public.colonia_charges set note='Cuota 2026-11' where enrollment_id=$1 and note='Cuota 2027-01'",[enrollment]); }
      finally { await query("alter table public.colonia_charges enable trigger colonia_billing_period_guard"); }
      const stamp=randomUUID();
      for(const [i,amount] of [230000,180000].entries()){
        const paymentId=(await query("insert into public.colonia_payments(season_id,enrollment_id,student_id,guardian_id,method,amount,status,idempotency_key,confirmed_at,created_at) values($1,$2,$3,$4,'transferencia',$5,'confirmed',$6,'2026-12-10',$7::timestamptz) returning id",[season,enrollment,child,guardian,amount,stamp+':'+i,'2026-12-10T'+(i===0?'12':'13')+':00:00Z'])).rows[0].id;
        const journal=(await query("insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id) select id,'2026-12-10','Colonia prueba','posted','colonia',$1 from public.fiscal_periods order by id limit 1 returning id",[paymentId])).rows[0].id;
        await query("update public.colonia_payments set journal_entry_id=$2 where id=$1",[paymentId,journal]);
      }
      const snapshot=()=>query("select id,amount::int,method,journal_entry_id from public.colonia_payments where enrollment_id=$1 order by created_at,id",[enrollment]).then(r=>r.rows);
      const before=await snapshot();
      await query(migration('20261210181500_colonia_primera_cuota_diciembre'));
      await query(migration('20261210181500_colonia_primera_cuota_diciembre'));
      expect(await snapshot()).toEqual(before);
      expect((await query("select note,status from colonia_charges where enrollment_id=$1 and concept='colonia_cuota' order by note",[enrollment])).rows).toEqual([
        {note:'Cuota 2026-11',status:'void'},{note:'Cuota 2026-12',status:'posted'}]);
      expect((await query("select meta->'coloniaAdvanceCorrection' as credit from public.colonia_payments where id=$1",[before[1].id])).rows[0].credit.amount).toBe(180000);
      expect((await query("select app_private.colonia_open_items($1,'2026-12-10') as items",[enrollment])).rows[0].items).toEqual([]);
      await query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount,note) values($1,$2,$3,'colonia_cuota',180000,'Cuota 2027-01')",[season,enrollment,child]);
      expect((await query("select app_private.colonia_open_items($1,'2027-01-11') as items",[enrollment])).rows[0].items).toEqual([]);
      expect(await snapshot()).toEqual(before);
    });
    it.each([70000,82000])('MP paga noviembre social y diciembre tenis con diciembre abierto por %i', async capitalDiciembre => {
      const member=randomUUID(), number='MP-'+member, id=randomUUID();
      await query("insert into public.members(id,member_number,outstanding_balance) values($1,$2,152000)",[member,number]);
      await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,152000,'opening',$2,'cuota_social')",[member,'apertura-'+id]);
      await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-11-10',70000,70000,70000),($1,'2026-12-10',$2,$2,70000)",[member,capitalDiciembre]);
      await query(`insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values
        ($1,$4,'2026-11-01','CUOTA SOCIAL',70000),($2,$4,'2026-12-01','CUOTA SOCIAL',70000),($3,$4,'2026-12-01','ABONO TENIS',12000)`,[id+'nov',id+'dic',id+'tenis',number]);
      const items=[{scope:'cuota_social',dueOn:'2026-11-10',capital:70000,surcharge:7000},
        {scope:'abono_tenis',dueOn:'2026-12-10',capital:12000,surcharge:0}];
      const breakdown={items,socialCapital:70000,socialSurcharge:7000,socialAmount:77000,tennisAmount:12000,creditApplied:0};
      const meta={chargeScope:'social_tenis',combinedQuoteValidated:true,chargeBreakdown:breakdown,socialAmount:77000,tennisAmount:12000};
      await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,concept,meta) values($1,$2,$3,'dues','pending',89000,'ARS','Cuota y tenis',$4)",[id,member,number,meta]);
      const result=await query("select public.apply_mp_approved_payment($1,$2,'approved',89000) as r",[id,'prueba-'+id]);
      expect(result.rows[0].r).toMatchObject({applied:true});
      const receipt=await query('select meta from public.member_payments where member_id=$1',[member]);
      expect(receipt.rows[0].meta).toMatchObject({periodDueOns:['2026-11-10'],addonPeriodDueOns:['2026-12-10']});
      const applied=await query("select due_on::text,capital::int from public.dues_imputations where member_id=$1",[member]);
      expect(applied.rows).toEqual([{due_on:'2026-11-10',capital:70000}]);
      const balances=await query('select due_on::text,capital_open::int from public.member_dues_periods where member_id=$1 order by due_on',[member]);
      expect(balances.rows.map(row=>row.capital_open)).toEqual([0,70000]);
      expect((await query('select pending::int from public.fee_ledger_lines where id=$1',[id+'dic'])).rows[0].pending).toBe(70000);
    });

    async function intent(quote) {
      const id=randomUUID();
      await query("insert into public.mp_intents(id,kind,member_id,status,amount,currency,provider_payment_id,meta) values($1,'colonia',$2,'approved',$3,'ARS',$4,$5::jsonb)",
        [id,payerId,quote.amount,'fixture-'+id,JSON.stringify({enrollmentId:enrollment,coloniaQuote:quote})]);
      return id;
    }
    async function quote(date,scope,amount) {
      return (await query('select app_private.colonia_charge_quote($1,$2,$3,$4) as q',[enrollment,date,scope,amount])).rows[0].q;
    }
    async function ownAccount() {
      const c=await pool.connect();
      try {
        await c.query('begin');
        await c.query("select set_config('request.jwt.claim.sub',$1,true)",[actorId]);
        await c.query('set local role authenticated');
        const result=await c.query('select public.colonia_checkout_details($1,$2) as account',[payerId,enrollment]);
        return result.rows[0].account;
      } finally { await c.query('rollback'); c.release(); }
    }
    describe('pileta de temporada por Mercado Pago', () => {
      let sequence = 0;
      async function family() {
        const payer = randomUUID(), child = randomUUID();
        const number = String(984100 + sequence++ * 2), other = String(Number(number)+1);
        await query("insert into public.members(id,member_number,full_name,status,birth_date,meta,next_due_date) values($1,$2,'Titular ficticio','active','1980-01-01','{}','2026-12-10'),($3,$4,'Familiar ficticio','active','2014-02-01',$5,null)",
          [payer,number,child,other,{familyPrincipalNumber:number}]);
        return {payer,number,child,other};
      }

      function counter(f, { request = randomUUID(), numbers = [f.number, f.other], balance = 0, tenders, total = numbers.length * 90000 } = {}) {
        return asAdmin(async client => {
          await client.query('set local role authenticated');
          return (await client.query('select public.record_pool_season_sale($1,$2,$3,$4,$5,$6,$7) sale',
            [request, f.payer, numbers, total, JSON.stringify(tenders || [{ method: 'transferencia', bankId: 'macro', amount: total }]),
              '2027-03-31', balance])).rows[0].sale;
        });
      }

      it('cuenta pagos por persona entre tandas, conserva anticipos confirmados y exime al menor de cuatro', async () => {
        const f = await family();
        const add = async (suffix, birthday) => {
          const n = f.number + suffix;
          await query("insert into public.members(id,member_number,full_name,status,birth_date,meta) values($1,$2,'Familiar de prueba','active',$3,$4)",
            [randomUUID(),n,birthday,{familyPrincipalNumber:f.number}]);
          return n;
        };
        const day = (await query("select club_today()::text as day")).rows[0].day;
        const birth = (await query("select (club_today()-interval '4 years'+interval '1 day')::date::text as day")).rows[0].day;
        const third = await add('1','2000-01-01'), fourth = await add('2','2001-01-01');
        const fifth = await add('3','2002-01-01'), baby = await add('4',birth);
        const original = (await query("select value from app_settings where key='pool'")).rows[0];
        try {
          await query("insert into app_settings(key,value) values('pool',$1) on conflict(key) do update set value=excluded.value",
            [{...original?.value, maxPayingPerHousehold:8,freeUnderAgeYears:1}]);
          await expect(counter(f,{numbers:[baby]})).rejects.toThrow(/Menor de 4/);
          const prior = (n,meta)=>query("insert into public.pool_accesses(access_date,kind,member_number,payment_amount,meta) values($1,'member',$2,0,$3)",
            [day,n,{paymentScope:'season',...meta}]);
          await prior(baby,{});
          await prior(third,{paymentPreviouslyConfirmed:true});
          await prior(third,{paymentPreviouslyConfirmed:true});
          await counter(f,{numbers:[fourth,f.other]});
          await counter(f,{numbers:[f.number]});
          await expect(counter(f,{numbers:[fifth]})).rejects.toThrow(/grupo ya está cubierto/);
          expect((await query('select count(*)::int n from pool_accesses where member_number=$1',[fifth])).rows[0].n).toBe(0);
        } finally {
          if (original) await query("update app_settings set value=$1 where key='pool'",[original.value]);
          else await query("delete from app_settings where key='pool'");
        }
      });

      it('dos cajas simultáneas y un reintento generan un solo asiento y dos pases con el mixto exacto', async () => {
        const f = await family(), requests = [randomUUID(), randomUUID()];
        const tenders = [{method:'efectivo',amount:120000},{method:'transferencia',bankId:'macro',amount:60000}];
        await query("update public.cash_sessions set status='open' where id=$1",[sessionId]);
        const results = await Promise.allSettled(requests.map(request => counter(f, { request, tenders })));
        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        const winner = results.findIndex(r => r.status === 'fulfilled');
        const sale = results[winner].value;
        expect(results[1-winner].reason.message).toMatch(/ya tiene pase/);
        expect(sale.movement.amount).toBe(120000);
        expect(sale.passes.map(p => p.meta.paymentSplits.map(s => s.amount))).toEqual([[90000],[30000,60000]]);
        expect(sale.passes.every(p => p.journal_entry_id === sale.journal.id && !p.meta.entered)).toBe(true);
        expect(sale.lines.reduce((sum,l) => sum+l.debit-l.credit,0)).toBe(0);
        expect(await counter(f,{request:requests[winner], tenders, numbers:[f.other,f.number]})).toEqual(sale);
        await expect(counter(f,{request:requests[winner]})).rejects.toThrow(/otra operación/);
        expect((await query('select id from public.journal_entries where source_id=any($1::uuid[])',[requests])).rowCount).toBe(1);
        expect((await query('select id from public.cash_movements where member_id=$1',[f.payer])).rowCount).toBe(1);
        expect((await query('select id from public.member_payments where member_id=$1',[f.payer])).rowCount).toBe(0);
      });

      it('rechaza el grupo entero si un beneficiario tiene un pase histórico identificado sólo por UUID', async () => {
        const f = await family();
        await query("insert into public.pool_accesses(access_date,kind,member_id,payment_amount,payment_concept) values('2026-12-04','member',$1,90000,'Temporada')",[f.child]);
        const request = randomUUID();
        await expect(counter(f,{request})).rejects.toThrow(/ya tiene pase/);
        expect((await query('select id from public.journal_entries where source_id=$1',[request])).rowCount).toBe(0);
        expect((await query('select id from public.pool_accesses where member_id=$1',[f.payer])).rowCount).toBe(0);
      });

      it('un error al guardar el último pase revierte la caja, el asiento y el primer pase', async () => {
        const f = await family(), request = randomUUID();
        await query("alter table public.pool_accesses add constraint fixture_last_pass check (member_id <> '" + f.child + "')");
        try {
          await expect(counter(f,{request,tenders:[{method:'efectivo',amount:180000}]})).rejects.toThrow(/fixture_last_pass/);
          expect((await query('select id from public.journal_entries where source_id=$1',[request])).rowCount).toBe(0);
          expect((await query('select id from public.cash_movements where member_id=$1',[f.payer])).rowCount).toBe(0);
          expect((await query('select id from public.pool_accesses where member_id=$1',[f.payer])).rowCount).toBe(0);
        } finally { await query('alter table public.pool_accesses drop constraint fixture_last_pass'); }
      });

      it('exige volver a revisar un saldo cambiado y respeta el cero administrativo aun con un período auxiliar viejo', async () => {
        const f = await family();
        await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-11-10',70000,70000,70000)",[f.payer]);
        await expect(counter(f,{balance:70000})).rejects.toThrow(/Cambió el saldo/);
        expect((await counter(f)).passes).toHaveLength(2);
        expect(Number((await query('select outstanding_balance from public.members where id=$1',[f.payer])).rows[0].outstanding_balance)).toBe(0);
      });

      it.each(['club_keeps','issuer_keeps'])('un cupón mixto financiado respeta el plan %s y su cuenta contable', async mode => {
        const f = await family(), planId = 'fixture-pileta';
        const plan = {id:planId,label:'3 cuotas',installments:3,financingMode:mode,financingPercent:10};
        await query("insert into public.app_settings(key,value) values('paymentPlans',$1) on conflict(key) do update set value=excluded.value",[JSON.stringify([plan])]);
        try {
          const bank = {method:'transferencia',bankId:'macro',amount:80000};
          const card = {method:'tarjeta',amount:100000,planId};
          await expect(counter(f,{tenders:[bank,card]})).rejects.toThrow(/Confirmá el importe/);
          const cardFinancing = {mode,financingAmount:10000,voucherTotal:110000};
          const sale = await counter(f,{tenders:[bank,{...card,cardFinancing}]});
          expect(sale.movement).toBeNull();
          expect(sale.tenders[1].cardFinancing).toMatchObject(cardFinancing);
          const accounts = await query('select a.code,l.debit::int debit,l.credit::int credit from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1',[sale.journal.id]);
          expect(accounts.rows).toContainEqual({code:'1.1.09',debit:mode === 'club_keeps' ? 110000 : 100000,credit:0});
          expect(accounts.rows.filter(l => l.code === '4.1.05').map(l => l.credit)).toEqual(mode === 'club_keeps' ? [10000] : []);
        } finally { await query("delete from public.app_settings where key='paymentPlans'"); }
      });

      it('el webhook concurrente espera el bloqueo de Caja y conserva el pago aprobado para conciliación', async () => {
        const f = await family(), id = randomUUID(), numbers = [f.number,f.other];
        const quote = (await query('select public.mp_pool_checkout_quote($1,$2) q',[f.payer,numbers])).rows[0].q;
        await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,meta) values($1,$2,$3,'pool','pending',180000,'ARS',$4)",
          [id,f.payer,f.number,{poolNumbers:numbers,poolQuote:quote}]);
        const desk = await pool.connect(), webhook = await pool.connect();
        let delivery;
        try {
          await desk.query('begin');
          await desk.query("select set_config('request.jwt.claim.sub',$1,true), set_config('jc.is_admin','on',true)",[actorId]);
          await desk.query("select public.record_pool_season_sale($1,$2,$3,180000,$4,'2027-03-31',0)",
            [randomUUID(),f.payer,numbers,JSON.stringify([{method:'transferencia',amount:180000,bankId:'macro'}])]);
          delivery = webhook.query("select public.apply_mp_approved_payment($1,$2,'approved',180000) r",[id,'fixture-'+id]);
          await expect.poll(async () => (await desk.query('select $1::int=any(pg_blocking_pids($2)) blocked',
            [desk.processID,webhook.processID])).rows[0].blocked).toBe(true);
          await desk.query('commit');
          expect((await delivery).rows[0].r.reconciliationPending).toBe(true);
          expect((await desk.query('select id from public.journal_entries where source_id=$1',[id])).rowCount).toBe(0);
        } finally {
          await desk.query('rollback');
          if (delivery) await delivery;
          webhook.release(); desk.release();
        }
      });

      it.each(['Caja primero','QR primero','QR aprobado sin imputar'])('%s acredita la temporada una sola vez', async scenario => {
        const f = await family(), id = randomUUID(), numbers = [f.number,f.other];
        const quote = (await query('select public.mp_pool_checkout_quote($1,$2) q',[f.payer,numbers])).rows[0].q;
        await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,meta) values($1,$2,$3,'pool',$4,180000,'ARS',$5)",
          [id,f.payer,f.number,scenario === 'QR aprobado sin imputar' ? 'approved' : 'pending',{poolNumbers:numbers,poolQuote:quote}]);
        const settle = async () => (await query("select public.apply_mp_approved_payment($1,$2,'approved',180000) r",[id,'fixture-'+id])).rows[0].r;
        if (scenario === 'Caja primero') {
          await counter(f);
          expect((await settle()).reconciliationPending).toBe(true);
        } else {
          if (scenario === 'QR primero') await settle();
          await expect(counter(f)).rejects.toThrow(/ya tiene pase|ya aprobó/);
          if (scenario === 'QR aprobado sin imputar') await settle();
        }
        expect((await query('select distinct journal_entry_id from public.pool_accesses where member_id=any($1)',[[f.payer,f.child]])).rowCount).toBe(1);
        expect((await query('select id from public.pool_accesses where member_id=any($1)',[[f.payer,f.child]])).rowCount).toBe(2);
      });

      it.each(['pileta','pileta y cuenta','pileta con crédito','pileta y tenis','pase pagado después','cambia la cuota','cambia la tarifa'])('%s', async scenario => {
        const {payer,number,child,other} = await family();
        const social = ['pileta y cuenta','pileta con crédito','cambia la cuota'].includes(scenario) ? 70000 : 0;
        const tennis = social || scenario==='pileta y tenis' ? 12000 : 0;
        const credit = scenario==='pileta con crédito' ? 5000 : 0;
        const items = [];
        if (social) items.push({scope:'cuota_social',dueOn:'2026-12-10',capital:social,surcharge:0});
        if (tennis) items.push({scope:'abono_tenis',dueOn:'2026-12-10',capital:tennis,surcharge:0});
        const mixed = items.length>0;
        const id=randomUUID(), numbers=[number,other];
        if (mixed) {
          for (const item of items) {
            await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,'2026-12-01',$3,$4)",
              [id+item.scope,number,item.scope==='cuota_social'?'SOCIO FAMILIAR':'ABONO TENIS',item.capital]);
            await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,$4)",[payer,item.capital,id+item.scope,item.scope]);
          }
          if (credit) await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')",[payer,-credit,id+'credit']);
          await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-12-10',$2,$2,$3)",[payer,social+tennis,social]);
          await query("update public.members set outstanding_balance=$2 where id=$1",[payer,social+tennis-credit]);
        }
        const quote = (await query(mixed ? 'select public.mp_pool_account_quote($1,$2,$3) q' : 'select public.mp_pool_checkout_quote($1,$2,$3) q',
          [payer,[other,number],JSON.stringify(items)])).rows[0].q;
        const poolQuote=mixed ? quote.pool : quote;
        expect(poolQuote).toMatchObject({payer,endsOn:'2027-03-31',amount:180000,people:[{id:payer,amount:90000},{id:child,amount:90000}]});
        const amount=180000+social+tennis-credit;
        const meta={channel:"onsite",poolNumbers:numbers,poolQuote,...(mixed?{poolAccountProof:quote,chargeScope:'cuenta_pileta',socialAmount:social,tennisAmount:tennis,creditApplied:credit,
          combinedQuoteValidated:true,chargeBreakdown:{items,poolAmount:180000,chargeScope:'cuenta_pileta',amount,socialAmount:social,socialCapital:social,socialSurcharge:0,tennisAmount:tennis,creditApplied:credit}}:{})};
        await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,concept,meta) values($1,$2,$3,$4,'pending',$5,'ARS','Pileta de prueba',$6)",
          [id,payer,number,mixed?'dues':'pool',amount,meta]);
        if (scenario==='pase pagado después') await query("insert into public.pool_accesses(access_date,kind,member_id,member_number,payment_amount,payment_concept) values('2026-12-05','member',$1,$2,90000,'Temporada')",[child,other]);
        if (scenario==='cambia la cuota') await query("update public.fee_ledger_lines set pending=60000 where id=$1",[id+'cuota_social']);
        if (scenario==='cambia la tarifa') await query("insert into public.app_settings(key,value) values('pool','{\"memberSeasonFee\":95000}') on conflict(key) do update set value=excluded.value");
        try {
          const settle=()=>query("select public.apply_mp_approved_payment($1,$2,'approved',$3) r",[id,'pool-'+id,amount]);
          if (scenario==='pileta y cuenta') {
            execFileSync(process.execPath,['--experimental-strip-types',join(root,'src/test/fixtures/coloniaQrSettlement.mjs'),
              new URL(pool.options.connectionString).port,id,'notification'],{stdio:'pipe'});
          }
          const results=await Promise.all([settle(),settle()]);
          const passes=(await query("select member_id,payment_amount::int amount,meta from public.pool_accesses where meta->>'mp_intent_id'=$1 order by member_number",[id])).rows;
          const entries=(await query("select id from public.journal_entries where source_id=$1",[id])).rows;
          const payments=(await query("select amount::int amount,meta from public.member_payments where member_id=$1",[payer])).rows;
          if (!['pase pagado después','cambia la cuota','cambia la tarifa'].includes(scenario)) {
            expect(entries).toHaveLength(1);
            expect(passes.map(p=>[p.member_id,p.amount,p.meta.entered])).toEqual([[payer,90000,false],[child,90000,false]]);
            expect(payments).toHaveLength(mixed?1:0);
            const lines=(await query('select a.code,l.debit::int debit,l.credit::int credit from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1',[entries[0].id])).rows;
            expect(lines).toContainEqual({code:'4.1.02',debit:0,credit:180000});
            expect(lines).toContainEqual({code:'1.1.08',debit:amount,credit:0});
            if(mixed) {
              if (social) expect(lines).toContainEqual({code:'4.1.01',debit:0,credit:social});
              if (credit) expect(lines).toContainEqual({code:'2.1.08',debit:credit,credit:0});
              expect(lines).toContainEqual({code:'4.1.07',debit:0,credit:12000});
              expect(payments[0]).toMatchObject({amount,meta:{chargeScope:'cuenta_pileta',poolQuote}});
            }
          } else {
            expect(results.every(r=>r.rows[0].r.reconciliationPending)).toBe(true);
            expect([entries.length,passes.length,payments.length]).toEqual([0,0,0]);
            if(mixed) expect((await query('select capital_open::int n from public.member_dues_periods where member_id=$1',[payer])).rows[0].n).toBe(82000);
          }
        } finally {
          if(scenario==='cambia la tarifa') await query("delete from public.app_settings where key='pool'");
        }
      });

      it('conserva para conciliación un QR de temporada anterior sin beneficiarios confirmados',async () => {
        const {payer,number}=await family(), id=randomUUID();
        await query("insert into public.mp_intents(id,member_id,member_number,kind,amount,status,currency,concept) values($1,$2,$3,'pool',90000,'pending','ARS','Derecho a pileta temporada')",[id,payer,number]);
        const result=await query("select public.apply_mp_approved_payment($1,$2,'approved',90000) r",[id,'anterior-'+id]);
        expect(result.rows[0].r.reconciliationPending).toBe(true);
        expect((await query('select id from public.journal_entries where source_id=$1',[id])).rowCount).toBe(0);
        expect((await query('select id from public.pool_accesses where member_id=$1',[payer])).rowCount).toBe(0);
      });

      it('exige toda la cuota vencida y permite cancelar el capital social aunque tenis quede pendiente', async () => {
        const {payer,number}=await family(), due='2026-11-10';
        await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,$2,82000,82000,70000)",[payer,due]);
        const ledgerKey=randomUUID();
        await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,$4,'SOCIO FAMILIAR',70000),($3,$2,$4,'ABONO TENIS',12000)",[ledgerKey,number,ledgerKey+'t',due]);
        const check=capital=>query('select public.mp_pool_checkout_quote($1,$2,$3) q',
          [payer,[number],JSON.stringify(capital ? [{scope:'cuota_social',capital,dueOn:due}] : [])]);
        await expect(check(0)).rejects.toThrow(/vencida/);
        await expect(check(60000)).rejects.toThrow(/vencida/);
        expect((await check(70000)).rows[0].q.amount).toBe(90000);
      });

      it('el molinete y el canon ignoran tenis, incluso con un saldo viejo o un período mixto desfasado', async () => {
        const {payer,number}=await family(), due='2026-11-10';
        const standing=()=>asAdmin(async c=>(await c.query('select public.gate_social_standing($1) s',[number])).rows[0].s);
        const quote=()=>query('select public.mp_pool_checkout_quote($1,$2)',[payer,[number]]);
        await query("insert into public.member_dues_entries(member_id,kind,amount,charge_scope) values($1,'debt',12000,'abono_tenis')",[payer]);
        await query("update public.members set outstanding_balance=12000,next_due_date='2026-09-10' where id=$1",[payer]);
        await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,$3,'Cuota (ABONO TENIS)',12000)",[randomUUID(),number,due]);
        expect(await standing()).toEqual([]);
        await quote();
        await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,$2,82000,12000,70000)",[payer,due]);
        expect(await standing()).toEqual([]);
        await quote();
        await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,$3,'Cuota (SOCIO FAMILIAR)',0),($4,$2,$3,'Cuota Colonia',180000)",[randomUUID(),number,due,randomUUID()]);
        expect(await standing()).toEqual([]);
        await quote();
        expect((await counter({payer,number},{numbers:[number],balance:12000})).passes).toHaveLength(1);
      });

      it('verifica el vencimiento AMET del titular y conserva las regularizaciones del mes', async () => {
        const {payer,number}=await family();
        await query("insert into public.member_dues_entries(member_id,kind,amount,charge_scope) values($1,'debt',68250,'cuota_social')",[payer]);
        await query("update public.members set outstanding_balance=68250,tier='socio_familiar_amet' where id=$1",[payer]);
        await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,'2026-12-01','Cuota social',68250)",[randomUUID(),number]);
        const standing=()=>asAdmin(async c=>(await c.query('select public.gate_social_standing($1) s',[number])).rows[0].s);
        expect(await standing()).toEqual([{dueOn:'2026-12-18',capital:68250}]);
        await query("update public.members set meta=$2 where id=$1",[payer,{adminOperationalClear:{id:'test',dueOn:'2026-12-18',amount:60000}}]);
        expect(await standing()).toEqual([{dueOn:'2026-12-18',capital:8250}]);
        await query("update public.members set meta=jsonb_build_object('feeLedgerAdminReconcile',jsonb_build_array(jsonb_build_object('period','2026-12'))) where id=$1",[payer]);
        expect(await standing()).toEqual([]);
        await expect(query('select public.gate_social_standing($1)',[number])).rejects.toMatchObject({code:'42501'});
      });

      it('valida la pertenencia, edad, exención y estado de cada beneficiario', async () => {
        const {payer,number,other,child}=await family();
        const foreign=await family();
        const quote=numbers=>query('select public.mp_pool_checkout_quote($1,$2)',[payer,numbers]);
        await expect(quote([foreign.other])).rejects.toThrow(/hogar/);
        await expect(quote([other,other])).rejects.toThrow(/una sola vez/);
        await query("update public.members set birth_date='2024-01-01' where id=$1",[child]);
        await expect(quote([number,other])).rejects.toThrow(/exento/);
        await query("update public.members set birth_date='2010-01-01',meta=meta||'{\"poolCanonExempt\":true}' where id=$1",[child]);
        await expect(quote([other])).rejects.toThrow(/exento/);
        await query("update public.members set status='inactive',meta=meta-'poolCanonExempt' where id=$1",[child]);
        await expect(quote([other])).rejects.toThrow(/habilitado/);
      });
    });
    it('muestra el catálogo y sólo la cuenta autorizada, incluso con tablas privadas al socio',async()=>{
      expect((await query('select public.colonia_portal_catalog() as c')).rows[0].c.seasons[0].id).toBe(season);
      expect((await ownAccount()).charges).toHaveLength(3);
      await query("insert into public.colonia_guardian_authorizations(member_id,student_id,relationship,can_pay,revoked_at) values($1,$2,'tutor',false,now())",[payerId,child]);
      await expect(ownAccount()).rejects.toThrow(/permiso/);
    });
    it('acredita una vez una cuota vencida y su interés, sin duplicar el asiento ni afectar la ficha',async()=>{
      const q=await quote('2026-12-11','plan',207000);
      expect(q).toMatchObject({amount:207000,interest:27000,items:[{month:'2026-12',capital:180000}]});
      const id=await intent(q);
      const apply=()=>query('select public.colonia_apply_mp_intent($1) as r',[id]);
      const responses=await Promise.all([apply(),apply()]);
      expect(responses.filter((r)=>r.rows[0].r.applied)).toHaveLength(1);
      const pay=(await query("select * from public.colonia_payments where idempotency_key=$1",['mp:'+id])).rows;
      expect(pay).toHaveLength(1);
      const lines=(await query('select a.code,l.debit::float as d,l.credit::float as c from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where journal_entry_id=$1 order by line_order',[pay[0].journal_entry_id])).rows;
      expect(lines).toEqual([{code:'1.1.08',d:207000,c:0},{code:'4.1.06',d:0,c:207000}]);
      expect((await quote('2026-12-11','todo',null)).amount).toBe(230000);
      expect(Number((await query('select outstanding_balance from public.members where id=$1',[payerId])).rows[0].outstanding_balance)).toBe(70000);
    });
    it('conserva un aprobado cambiado para conciliación y bloquea un segundo cobro de esa inscripción',async()=>{
      const q=await quote('2026-12-05','inscripcion',50000);
      const id=await intent(q);
      await query("update public.colonia_charges set status='void' where enrollment_id=$1 and concept='colonia_inscripcion'",[enrollment]);
      for(let n=0;n<2;n++){
        const r=await query('select public.colonia_apply_mp_intent($1) as r',[id]);
        expect(r.rows[0].r).toMatchObject({applied:false,reconciliationPending:true});
      }
      expect((await ownAccount()).held).toBe(id);
      await expect(asAdmin(c=>c.query("select public.colonia_record_targeted_payment($1,'transferencia',10000,'confirmed','REF','held','Fixture','macro',null,0,null)",[enrollment]))).rejects.toThrow(/conciliación/);
      expect((await query('select id from public.colonia_payments where enrollment_id=$1',[enrollment])).rowCount).toBe(0);
      expect((await query("select id from public.colonia_audit_logs where entity_id=$1 and action='colonia_mp_reconciliation'",[id])).rowCount).toBe(1);
    });
    it('reserva una transferencia por sus cargos y conserva el estado administrativo hasta la confirmación',async()=>{
      await query("update public.colonia_enrollments set status='observada' where id=$1",[enrollment]);
      const report=()=>asAdmin(c=>c.query("select public.colonia_report_portal_transfer($1,50000,'REF-PORTAL',null,'aviso-colonia') as r",[enrollment]));
      const reported=(await report()).rows[0].r.payment;
      expect(reported.status).toBe('pending');
      expect(reported.meta.coloniaTransferQuote.items[0].concept).toBe('colonia_inscripcion');
      expect((await report()).rows[0].r.duplicate).toBe(true);
      expect((await quote('2026-12-05','inscripcion',null)).amount).toBe(0);
      expect((await query('select status from public.colonia_enrollments where id=$1',[enrollment])).rows[0].status).toBe('observada');
    });
    it.each(['pendiente_pago','pendiente'])('confirma la inscripción %s de mostrador cuando queda cubierta',async(initialStatus)=>{
      await query("update public.colonia_enrollments set status=$2,source='admin' where id=$1",[enrollment,initialStatus]);
      const first=await intent(await quote('2026-12-05','inscripcion',50000));
      await query('select public.colonia_apply_mp_intent($1)',[first]);
      const status=async()=>(await query('select status from public.colonia_enrollments where id=$1',[enrollment])).rows[0].status;
      expect(await status()).toBe(initialStatus);
      const second=await intent(await quote('2026-12-05','plan',360000));
      await query('select public.colonia_apply_mp_intent($1)',[second]);
      expect(await status()).toBe('confirmada');
      await query("update public.colonia_enrollments set status='pendiente' where id=$1",[enrollment]);
      expect((await query('select app_private.colonia_confirm_paid_admin($1) ok',[enrollment])).rows[0].ok).toBe(true);
      expect(await status()).toBe('confirmada');
      await query("update public.colonia_enrollments set status='observada' where id=$1",[enrollment]);
      expect((await query('select app_private.colonia_confirm_paid_admin($1) ok',[enrollment])).rows[0].ok).toBe(false);
      expect(await status()).toBe('observada');
    });
    it.each(['efectivo','transferencia','tarjeta'])('revierte altas con importe diferente y contabiliza el grupo una vez por %s',async(method)=>{
      await query("update public.cash_sessions set status='open' where id=$1",[sessionId]);
      const doc={efectivo:'995811',transferencia:'995812',tarjeta:'995813'}[method];
      const request=randomUUID();
      const form={season,plan:'cuota',scope:'inscripcion',method,status:'confirmed',
        bank:'macro',reference:'PRUEBA-LOTE',guardian:{full_name:'Responsable de prueba',document_number:doc+'00'},
        students:[{full_name:'Prueba Uno',birth_date:'2017-01-01',document_number:doc+'01'},
          {full_name:'Prueba Dos',birth_date:'2018-01-01',document_number:doc+'02'}],
        tenders:[{amount:50000,capital:230000},{amount:1,capital:230000}]};
      const submit=()=>asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[request,JSON.stringify(form)]));
      await expect(submit()).rejects.toThrow(/difiere de los cargos/);
      expect((await query("select id from public.colonia_students where document_number in ($1,$2)",[doc+'01',doc+'02'])).rowCount).toBe(0);
      form.tenders[1].amount=50000;
      if (method==='tarjeta') form.tenders.forEach((item,i) => {
        item.pos={mode:'club_keeps',planId:'plan-ficticio',planLabel:'POS de prueba',financingAmount:(i+1)*1000};
      });
      const created=(await submit()).rows[0].rows;
      expect(created).toHaveLength(2);
      expect((await submit()).rows[0].rows).toEqual(created);
      const accounting=await query("select count(distinct p.journal_entry_id)::int n,sum(p.amount)::int total from public.colonia_payments p where p.enrollment_id=any($1::uuid[])",[created.map(row=>row.id)]);
      expect(accounting.rows[0]).toEqual({n:1,total:100000});
      if (method==='tarjeta') {
        const finance=await query("select l.debit::int debit,l.credit::int credit from public.journal_entries j join public.journal_lines l on l.journal_entry_id=j.id where j.source_id=$1 order by l.line_order",[request]);
        expect(finance.rows).toEqual([{debit:100000,credit:0},{debit:0,credit:100000},{debit:3000,credit:0},{debit:0,credit:3000}]);
      }
      if (method !== 'transferencia') {
        const cash = await query("select distinct cm.id,cm.amount::int amount from public.colonia_payments p join public.cash_movements cm on cm.id=p.cash_movement_id where p.enrollment_id=any($1::uuid[])",[created.map(row=>row.id)]);
        expect(cash.rows).toHaveLength(1);
        expect(cash.rows[0].amount).toBe(100000);
      }
      expect((await query("select id from public.journal_entries where source_module='colonia' and source_id=$1",[request])).rowCount).toBe(1);
      expect((await query('select id from public.colonia_payments where enrollment_id=any($1::uuid[]) and journal_entry_id is not null',[created.map(row=>row.id)])).rowCount).toBe(2);
    });
    it('Caja reúne hermanos ya inscriptos, reutiliza el QR entre operadores y valida el grupo y el total',async()=>{
      const second=randomUUID(), other=randomUUID();
      for(const [id,g] of [[second,guardian],[other,randomUUID()]]) {
        if (g!==guardian) await query("insert into public.colonia_guardians(id,full_name,document_number) values($1,'Otro tutor','99955099')",[g]);
        const student=randomUUID();
        await query("insert into public.colonia_students(id,full_name,birth_date,member_kind,identity_key) values($1,'Alumno ficticio','2016-01-01','no_socio',$2)",[student,'test:'+student]);
        await query("insert into public.colonia_enrollments(id,season_id,student_id,guardian_id,plan_key,status) values($1,$2,$3,$4,'cuota','confirmada')",[id,season,student,g]);
        await query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,amount) values($1,$2,$3,'colonia_inscripcion',50000)",[season,id,student]);
      }
      const prepare=(ids,total)=>asAdmin(c=>c.query("select public.colonia_prepare_family_qr($1::uuid[],'inscripcion',$2) as r",[ids,total]));
      await expect(prepare([enrollment,other],100000)).rejects.toThrow(/mismo grupo/);
      await expect(prepare([enrollment,second],999)).rejects.toThrow(/saldo familiar/);
      const candidates=await asAdmin(c=>c.query("select public.colonia_family_candidates($1,'inscripcion') as r",[enrollment]));
      expect(candidates.rows[0].r.map(x=>x.id)).toContain(second);
      expect(candidates.rows[0].r.map(x=>x.id)).not.toContain(other);
      const orders=await Promise.all([prepare([second,enrollment],100000),prepare([enrollment,second],100000)]);
      expect(orders[0].rows[0].r).toEqual(orders[1].rows[0].r);
      const recovered=await asAdmin(c=>c.query("select public.colonia_family_for_enrollment($1) as r",[second]));
      const {id,primaryId} = orders[0].rows[0].r;
      expect(recovered.rows[0].r).toMatchObject({id,state:'open',amount:100000});
      const release=()=>asAdmin(c=>c.query('select public.colonia_release_family_draft($1)',[id]));
      const ticket=(await asAdmin(c=>c.query("select public.colonia_family_checkout($1,$2,'inscripcion',100000) as r",[id,primaryId]))).rows[0].r.ticket;
      const issue=()=>query("insert into public.mp_intents(id,kind,status,currency,amount,meta) values($1,'colonia','pending','ARS',100000,$2::jsonb)",[ticket,JSON.stringify({coloniaFamilyId:id,enrollmentId:primaryId})]);
      await issue();
      await expect(release()).rejects.toThrow(/verificación/);
      await query("select public.colonia_store_family_qr($1,'orden-ficticia','qr-ficticio')",[ticket]);
      await query("select public.colonia_rotate_family_qr($1,$2,'orden-ficticia')",[id,ticket]);
      await release();
      await expect(issue()).rejects.toThrow(/selección familiar cambió/);
      expect((await prepare([second,enrollment],100000)).rows[0].r.id).not.toBe(id);
    });
    it('dos cajas comparten el QR mixto y sólo renuevan una orden vencida identificada',async()=>{
      const key=randomUUID();
      const ticket=async(previous=null,order=null)=>(await query('select public.mp_colonia_desk_ticket($1,$2,$3) as id',[key,previous,order])).rows[0].id;
      const [first,repeat]=await Promise.all([ticket(),ticket()]);
      expect(repeat).toBe(first);
      const meta={channel:'onsite',chargeScope:'cuenta_colonia'};
      await query("insert into public.mp_intents(id,kind,status,meta) values($1,'dues','pending',$2)",[first,meta]);
      await query("select public.colonia_store_family_qr($1,'qr-vencido','qr-ficticio')",[first]);
      await expect(ticket(first,'orden-distinta')).rejects.toThrow();
      const [renewed,again]=await Promise.all([ticket(first,'qr-vencido'),ticket(first,'qr-vencido')]);
      expect(renewed).not.toBe(first);
      expect(again).toBe(renewed);
      expect((await query('select status from public.mp_intents where id=$1',[first])).rows[0].status).toBe('cancelled');
      await query("insert into public.mp_intents(id,kind,status,meta,preference_id) values($1,'dues','approved',$2,'orden-pagada')",[renewed,meta]);
      await expect(ticket(renewed,'orden-pagada')).rejects.toThrow(/verificación/);
      const grants=await query("select has_function_privilege('authenticated','public.mp_colonia_desk_ticket(uuid,uuid,text)','EXECUTE') as rotate,has_function_privilege('authenticated','public.mp_cuenta_colonia_group_quote(uuid,uuid[],text,jsonb,date)','EXECUTE') as quote");
      expect(grants.rows[0]).toEqual({rotate:false,quote:false});
    });
    it.each(['sin cambios','cambia el segundo alumno'])('QR familiar con dos hermanos cuando %s',async (scenario)=>{
      const order=randomUUID();
      const doc=scenario==='sin cambios'?'995511':'995522';
      const form={season,plan:'promo_2',scope:'todo',method:'mercadopago',status:null,
        guardian:{full_name:'Tutor ficticio',document_number:doc+'00'},students:[
          {full_name:'Alumna Uno',birth_date:'2015-05-01',document_number:doc+'01'},
          {full_name:'Alumno Dos',birth_date:'2016-05-01',document_number:doc+'02'}],
        tenders:[{amount:390000,capital:390000},{amount:50000,capital:50000}]};
      const register=()=>asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as r',[order,JSON.stringify(form)]));
      const kids=(await register()).rows[0].r.map(row=>row.id);
      const details=()=>asAdmin(c=>c.query("select public.colonia_family_checkout($1,$2,'todo',440000) as r",[order,kids[0]]));
      const q=(await details()).rows[0].r;
      expect(q.quote.items.map(row=>row.student)).toEqual(['Alumna Uno','Alumna Uno','Alumno Dos']);
      expect(q.payer).toBeNull();
      expect((await details()).rows[0].r.ticket).toBe(q.ticket);
      await expect(query("select public.colonia_family_checkout($1,$2,'todo',440000)",[order,kids[0]])).rejects.toThrow(/permiso/);
      await query("insert into public.mp_intents(id,kind,status,currency,amount,provider_payment_id,meta) values($1,'colonia','approved','ARS',440000,$2,$3::jsonb)",
        [q.ticket,'MP-'+q.ticket,JSON.stringify({coloniaFamilyId:order,enrollmentId:kids[0],coloniaQuote:q.quote})]);
      if(scenario!=='sin cambios') await query("update public.colonia_charges set status='void' where enrollment_id=$1",[kids[1]]);
      const apply=()=>query('select public.colonia_apply_mp_intent($1) as r',[q.ticket]);
      const replies=await Promise.all([apply(),apply()]);
      const payments=(await query('select amount::int,journal_entry_id from public.colonia_payments where enrollment_id=any($1::uuid[]) order by amount',[kids])).rows;
      if(scenario==='sin cambios'){
        expect(replies.filter(r=>r.rows[0].r.applied)).toHaveLength(1);
        expect(payments.map(row=>row.amount)).toEqual([50000,390000]);
        expect(new Set(payments.map(row=>row.journal_entry_id)).size).toBe(1);
        const lines=await query('select a.code,l.debit::int,l.credit::int from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1 order by l.line_order',[payments[0].journal_entry_id]);
        expect(lines.rows).toEqual([{code:'1.1.08',debit:440000,credit:0},{code:'4.1.06',debit:0,credit:440000}]);
        expect((await details()).rows[0].r).toMatchObject({existing:q.ticket,applied:true});
        const receipt=await asAdmin(c=>c.query('select public.colonia_family_for_enrollment($1,$2) as r',[kids[1],order]));
        expect(receipt.rows[0].r).toMatchObject({receiptNumber:'COL-'+order,amount:440000,state:'posted'});
        expect(receipt.rows[0].r.items.map(item=>item.name)).toEqual(['Alumna Uno','Alumno Dos']);
      } else {
        expect(payments).toHaveLength(0);
        expect(replies.every(r=>r.rows[0].r.reconciliationPending)).toBe(true);
        const holds=await query('select app_private.colonia_family_hold(id) as held from unnest($1::uuid[]) id',[kids]);
        expect(holds.rows.map(row=>row.held)).toEqual([q.ticket,q.ticket]);
        expect((await query("select id from public.journal_entries where source_id=$1",[order])).rowCount).toBe(0);
      }
    });
    it.each([[2,340000],[3,500000],[4,500000]])('cobra una promoción por %i hermanos no socios y una inscripción por alumno',async(count,promo)=>{
      const form={season,plan:'promo_'+Math.min(count,3),scope:'todo',method:'transferencia',status:'confirmed',
        bank:'macro',reference:'PROMO-'+count,guardian:{full_name:'Tutor de prueba',document_number:'9999180'+count},
        students:Array.from({length:count},(_,i)=>({full_name:'Prueba '+i,birth_date:'2018-02-01',document_number:'999917'+count+i})),
        tenders:Array.from({length:count},(_,i)=>({amount:50000+(i===0?promo:0),capital:50000+(i===0?promo:0)}))};
      const ids=(await asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[randomUUID(),JSON.stringify(form)]))).rows[0].rows.map(row=>row.id);
      const sums=await query('select concept,count(*)::int n,sum(amount)::int total from public.colonia_charges where enrollment_id=any($1::uuid[]) group by concept order by concept',[ids]);
      expect(sums.rows).toEqual([{concept:'colonia_inscripcion',n:count,total:50000*count},{concept:'colonia_promocion',n:1,total:promo}]);
      const total=(await query('select sum(amount)::int total from public.colonia_payments where enrollment_id=any($1::uuid[])',[ids])).rows[0].total;
      expect(total).toBe(50000*count+promo);
      if (count===4) {
        expect((await query('select plan_key from public.colonia_enrollments where id=$1',[ids[3]])).rows[0].plan_key).toBe('hermano_4');
      }
      if (count===3) {
        const fourth={...form,plan:'hermano_4',scope:'inscripcion',
          students:[{full_name:'Cuarto de prueba',birth_date:'2018-01-01',document_number:'99991799'}],
          tenders:[{amount:50000,capital:50000}]};
        const fourthId=(await asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[randomUUID(),JSON.stringify(fourth)]))).rows[0].rows[0].id;
        expect((await query('select concept,amount::int from public.colonia_charges where enrollment_id=$1',[fourthId])).rows).toEqual([{concept:'colonia_inscripcion',amount:50000}]);
      }
      await expect(query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,plan_key,amount) select season_id,id,student_id,'colonia_promocion',plan_key,$2 from public.colonia_enrollments where id=$1",[ids[1],promo])).rejects.toThrow(/ya tiene una promoción/);
    });
    it.each([
      ['social',70000,0,0],['tenis',0,12000,0],['ambos',70000,12000,0],['tenis en auxiliar',70000,12000,0],
      ['con crédito',70000,12000,7000],['con mora',70000,0,0],['cambia Colonia',70000,12000,0],['revocación',70000,0,0],
      ['cambia cuota',70000,12000,0],['cambia tenis',0,12000,0],
      ['hermanos',70000,12000,0],['webhook QR',70000,12000,0],['recuperación QR',70000,12000,0],['cambia segundo hermano',70000,12000,0],['revocación de hermano',70000,12000,0],
    ])('un pago de cuenta y Colonia · %s',async(label,social,tennis,credit)=>{
      const id=randomUUID(),member=randomUUID(),number='M-'+member.slice(0,8);
      const late=label==='con mora', date=late?'2026-12-11':'2026-12-05', dueOn='2026-12-10';
      const groupScenario=['hermanos','cambia segundo hermano','revocación de hermano','webhook QR','recuperación QR'].indexOf(label);
      const grouped=groupScenario>=0;
      const colony=grouped?440000:late?207000:50000, surcharge=late?7000:0;
      if (late) await query("update public.colonia_charges set status='void' where enrollment_id=$1 and note='Cuota 2027-01'",[enrollment]);
      const items=[];
      if (social) items.push({scope:'cuota_social',capital:social,surcharge,dueOn});
      if (tennis) items.push({scope:'abono_tenis',capital:tennis,surcharge:0,dueOn});
      const cash=colony+social+surcharge+tennis-credit;
      await query("insert into public.members(id,member_number,full_name,status,outstanding_balance,next_due_date,meta) values($1,$2,'Titular ficticio','active',$3,$4,$5)",[member,number,social+tennis-credit,dueOn,{syntheticDuesExempt:!social}]);
      let kids=[enrollment], guardianOfPupils=guardian;
      if (grouped) {
        const order=randomUUID(), doc=String(99452600+groupScenario*10);
        const form={season,plan:'promo_2',scope:'todo',method:'mercadopago',status:null,
          guardian:{full_name:'Responsable ficticio',document_number:doc},students:[
            {full_name:'Alumna Uno',birth_date:'2015-05-01',document_number:String(Number(doc)+1)},
            {full_name:'Alumno Dos',birth_date:'2016-05-01',document_number:String(Number(doc)+2)}],
          tenders:[{amount:390000,capital:390000},{amount:50000,capital:50000}]};
        const rows=await asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as r',[order,JSON.stringify(form)]));
        kids=rows.rows[0].r.map(row=>row.id);
        await asAdmin(c=>c.query('select public.colonia_release_family_draft($1)',[order]));
        guardianOfPupils=(await query('select guardian_id from public.colonia_enrollments where id=$1',[kids[0]])).rows[0].guardian_id;
      }
      await query("update public.colonia_guardians set member_id=$1 where id=$2",[member,guardianOfPupils]);
      for (const item of items) {
        await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,'2026-12-01',$3,$4)",
          [id+item.scope,number,item.scope==='cuota_social'?'SOCIO FAMILIAR':'ABONO TENIS',item.capital]);
        await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,$4)",
          [member,item.capital,id+item.scope,item.scope]);
      }
      if(credit) await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')",[member,-credit,'credit-'+id]);
      const periodCapital=social+(label==='tenis en auxiliar'?0:tennis);
      await query('insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,$2,$3,$3,$4)',[member,dueOn,periodCapital,social]);
      const groupProof=(payer,ids)=>query("select public.mp_cuenta_colonia_group_quote($1,$2,'todo',$3,$4) as r",[payer,ids,JSON.stringify(items),date]);
      const getProof=payer=>grouped?groupProof(payer,kids):query("select public.mp_cuenta_colonia_quote($1,$2,$5,$3,$4) as r",[payer,enrollment,JSON.stringify(items),date,late?'plan':'inscripcion']);
      await expect(getProof(payerId)).rejects.toThrow(/autorización/);
      const proof=(await getProof(member)).rows[0].r;
      if(grouped){
        expect((await groupProof(member,[...kids].reverse())).rows[0].r).toEqual(proof);
        await expect(groupProof(member,[kids[0],kids[0]])).rejects.toThrow(/diferentes/);
        await expect(groupProof(member,[kids[0],enrollment])).rejects.toThrow(/familia|autorización/);
        const lookup=await asAdmin(c=>c.query("select public.mp_colonia_account_students(null,$1,'todo') as r",[kids[0]]));
        expect(lookup.rows[0].r.member).toMatchObject({id:member,memberId:number});
        expect(lookup.rows[0].r.students.map(row=>row.amount).sort((x,y)=>x-y)).toEqual([50000,390000]);
        await expect(query("select public.mp_colonia_account_students($1,$2,'todo')",[member,kids[0]])).rejects.toThrow(/Ingresá|permiso/);
      }
      const chargeBreakdown={items,chargeScope:'cuenta_colonia',socialCapital:social,socialAmount:social+surcharge,socialSurcharge:surcharge,
        tennisAmount:tennis,coloniaAmount:colony,amount:cash,creditApplied:credit};
      await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,concept,meta) values($1,$2,$3,'dues','pending',$4,'ARS','Colonia y cuenta',$5)",
        [id,member,number,cash,{chargeScope:'cuenta_colonia',combinedQuoteValidated:true,chargeBreakdown,accountColoniaProof:proof,enrollmentId:proof.colonia.enrollment,...(grouped?{enrollmentIds:kids,channel:'onsite'}:{}),socialAmount:social+surcharge,tennisAmount:tennis,creditApplied:credit}]);
      if(label==='cambia segundo hermano') await query("update public.colonia_charges set status='void' where enrollment_id=$1 and concept='colonia_inscripcion'",[kids[1]]);
      if(label==='revocación de hermano') {
        await query("insert into public.colonia_guardian_authorizations(member_id,student_id,relationship,can_pay,revoked_at) select $1,student_id,'tutor',false,now() from public.colonia_enrollments where id=$2",[member,kids[1]]);
        const available=await asAdmin(c=>c.query("select public.mp_colonia_account_students($1,$2,'todo') as r",[member,kids[0]]));
        expect(available.rows[0].r.students.map(row=>row.id)).toEqual([kids[0]]);
      }
      if(label==='cambia Colonia') await query("update public.colonia_charges set status='void' where enrollment_id=$1 and concept='colonia_inscripcion'",[enrollment]);
      if(label==='revocación') await query("insert into public.colonia_guardian_authorizations(member_id,student_id,relationship,can_pay,revoked_at) values($1,$2,'tutor',false,now())",[member,child]);
      if(label==='cambia cuota' || label==='cambia tenis') await query("update public.fee_ledger_lines set pending=pending-1000 where id=$1",[id+(label==='cambia cuota'?'cuota_social':'abono_tenis')]);
      const pendingCapital=()=>query('select sum(pending)::int n from public.fee_ledger_lines where member_number=$1',[number]).then(r=>r.rows[0].n);
      const capitalBefore=await pendingCapital();
      const apply=()=>query("select public.apply_mp_approved_payment($1,$2,'approved',$3) as r",[id,'MP-'+id,cash]);
      const replies=label.endsWith(' QR')
        ? JSON.parse(execFileSync(process.execPath,['--experimental-strip-types',join(root,'src/test/fixtures/coloniaQrSettlement.mjs'),
          new URL(pool.options.connectionString).port,id,label==='recuperación QR'?'repair':'notification'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}))
        : (await Promise.all([apply(),apply()])).map(r=>r.rows[0].r);
      const payments=(await query('select amount,journal_entry_id,meta from public.member_payments where member_id=$1',[member])).rows;
      const colonies=(await query('select amount,journal_entry_id,meta from public.colonia_payments where enrollment_id=any($1::uuid[]) order by amount',[kids])).rows;
      const entries=(await query('select id from public.journal_entries where source_id=$1',[id])).rows;
      if (label.startsWith('cambia') || label.startsWith('revocación')) {
        expect(replies.every(row=>row.reconciliationPending)).toBe(true);
        expect([payments.length,colonies.length,entries.length]).toEqual([0,0,0]);
        expect((await query('select app_private.colonia_family_hold(e) as id from unnest($1::uuid[]) e',[kids])).rows.map(row=>row.id)).toEqual(kids.map(()=>id));
        const desk=await asAdmin(c=>c.query('select public.colonia_cash_reconciliation(e) as r from unnest($1::uuid[]) e',[kids]));
        expect(desk.rows.map(row=>row.r)).toEqual(kids.map(()=>({id,amount:cash,providerPaymentId:'MP-'+id})));
        await expect(query('select public.colonia_cash_reconciliation($1)',[kids[0]])).rejects.toThrow(/permiso/);
        expect(await pendingCapital()).toBe(capitalBefore);
        return;
      }
      expect(replies.filter(row=>row.applied)).toHaveLength(1);
      expect([payments.length,colonies.length,entries.length]).toEqual([1,kids.length,1]);
      const printed=(await asAdmin(c=>c.query('select public.mp_colonia_receipt($1) as r',[id]))).rows[0].r;
      expect(printed.payment).toMatchObject({receipt_number:'MP-'+id,amount:cash,meta:{coloniaAmount:colony}});
      await expect(query('select public.mp_colonia_receipt($1)',[id])).rejects.toThrow(/permiso/);
      expect(Number(payments[0].amount)).toBe(cash);
      expect(colonies.reduce((total,row)=>total+Number(row.amount),0)).toBe(colony);
      if(grouped){
        expect(colonies.map(row=>Number(row.amount))).toEqual([50000,390000]);
        expect(colonies.every(row=>row.meta.accountReceiptId===id && row.journal_entry_id===entries[0].id)).toBe(true);
        expect(printed.payment.meta.coloniaQuote.items.map(item=>item.student).sort()).toEqual(['Alumna Uno','Alumna Uno','Alumno Dos']);
      }
      if (late) {
        expect(proof.colonia.interest).toBe(27000);
        expect((await query("select amount::int n from public.colonia_charges where enrollment_id=$1 and concept='colonia_interes'",[enrollment])).rows).toEqual([{n:27000}]);
      }
      expect(colonies[0].journal_entry_id).toBe(entries[0].id);
      expect(payments[0].journal_entry_id).toBe(entries[0].id);
      const lines=(await query("select code,debit::int,credit::int from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1 order by code",[entries[0].id])).rows;
      expect(lines).toEqual([
        {code:'1.1.08',debit:cash,credit:0},...(credit?[{code:'2.1.08',debit:credit,credit:0}]:[]),
        ...(social?[{code:'4.1.01',debit:0,credit:social+surcharge}]:[]),{code:'4.1.06',debit:0,credit:colony},
        ...(tennis?[{code:'4.1.07',debit:0,credit:tennis}]:[]),
      ]);
      expect((await query('select outstanding_balance::int balance from public.members where id=$1',[member])).rows[0].balance).toBe(0);
      expect((await query('select capital_open::int n from public.member_dues_periods where member_id=$1',[member])).rows[0].n).toBe(0);
    });
    it('guarda destino y pago de mostrador en una transacción, revierte un importe que excede su concepto',async()=>{
      const save=(amount,key)=>asAdmin(c=>c.query("select public.colonia_record_targeted_payment($1,'transferencia',$2,'confirmed','REF',$3,'Fixture','macro',null,0,'[\"colonia_inscripcion\"]'::jsonb) as r",[enrollment,amount,key]));
      await expect(save(60000,'target-over')).rejects.toThrow(/supera el saldo/);
      expect((await query("select id from public.colonia_payments where idempotency_key='target-over'")).rowCount).toBe(0);
      expect((await save(50000,'target-ok')).rows[0].r.payment.meta.appliesTo).toEqual(['colonia_inscripcion']);
      expect((await save(50000,'target-ok')).rows[0].r.duplicate).toBe(true);
    });
  });
});
