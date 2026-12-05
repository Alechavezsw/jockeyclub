/**
 * Cobro de Colonia → caja del día y asiento. Postgres descartable.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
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
create table if not exists public.member_dues_entries (
  id uuid primary key default gen_random_uuid(), member_id uuid, amount numeric(14,2)
);
create table if not exists public.dues_imputations (
  id uuid primary key default gen_random_uuid(), member_id uuid, amount numeric(14,2)
);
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
              ('4.1.01', 'Cuotas Sociales', 'income')`,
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
    it('confirma una inscripción pendiente de pago cuando queda completamente cubierta',async()=>{
      await query("update public.colonia_enrollments set status='pendiente_pago' where id=$1",[enrollment]);
      const first=await intent(await quote('2026-12-05','inscripcion',50000));
      await query('select public.colonia_apply_mp_intent($1)',[first]);
      const status=async()=>(await query('select status from public.colonia_enrollments where id=$1',[enrollment])).rows[0].status;
      expect(await status()).toBe('pendiente_pago');
      const second=await intent(await quote('2026-12-05','plan',360000));
      await query('select public.colonia_apply_mp_intent($1)',[second]);
      expect(await status()).toBe('confirmada');
    });
    it('revierte ambas altas si difiere el segundo importe y acredita una sola vez el grupo completo',async()=>{
      const request=randomUUID();
      const form={season,plan:'cuota',scope:'inscripcion',method:'transferencia',status:'confirmed',
        bank:'macro',reference:'PRUEBA-LOTE',guardian:{full_name:'Responsable de prueba',document_number:'99991590'},
        students:[{full_name:'Prueba Uno',birth_date:'2017-01-01',document_number:'99991591'},
          {full_name:'Prueba Dos',birth_date:'2018-01-01',document_number:'99991592'}],
        tenders:[{amount:50000,capital:230000},{amount:1,capital:230000}]};
      const submit=()=>asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[request,JSON.stringify(form)]));
      await expect(submit()).rejects.toThrow(/difiere de los cargos/);
      expect((await query("select id from public.colonia_students where document_number in ('99991591','99991592')")).rowCount).toBe(0);
      form.tenders[1].amount=50000;
      const created=(await submit()).rows[0].rows;
      expect(created).toHaveLength(2);
      expect((await submit()).rows[0].rows).toEqual(created);
      expect((await query('select id from public.colonia_payments where enrollment_id=any($1::uuid[]) and journal_entry_id is not null',[created.map(row=>row.id)])).rowCount).toBe(2);
    });
    it.each([[2,340000],[3,500000]])('cobra una promoción por %i hermanos no socios y una inscripción por alumno',async(count,promo)=>{
      const form={season,plan:'promo_'+count,scope:'todo',method:'transferencia',status:'confirmed',
        bank:'macro',reference:'PROMO-'+count,guardian:{full_name:'Tutor de prueba',document_number:'9999180'+count},
        students:Array.from({length:count},(_,i)=>({full_name:'Prueba '+i,birth_date:'2018-02-01',document_number:'999917'+count+i})),
        tenders:Array.from({length:count},(_,i)=>({amount:50000+(i===0?promo:0),capital:50000+(i===0?promo:0)}))};
      const ids=(await asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[randomUUID(),JSON.stringify(form)]))).rows[0].rows.map(row=>row.id);
      const sums=await query('select concept,count(*)::int n,sum(amount)::int total from public.colonia_charges where enrollment_id=any($1::uuid[]) group by concept order by concept',[ids]);
      expect(sums.rows).toEqual([{concept:'colonia_inscripcion',n:count,total:50000*count},{concept:'colonia_promocion',n:1,total:promo}]);
      const total=(await query('select sum(amount)::int total from public.colonia_payments where enrollment_id=any($1::uuid[])',[ids])).rows[0].total;
      expect(total).toBe(50000*count+promo);
      if (count===3) {
        const fourth={...form,plan:'hermano_4',scope:'inscripcion',
          students:[{full_name:'Cuarto de prueba',birth_date:'2018-01-01',document_number:'99991799'}],
          tenders:[{amount:50000,capital:50000}]};
        const fourthId=(await asAdmin(c=>c.query('select public.colonia_counter_enroll($1,$2::jsonb) as rows',[randomUUID(),JSON.stringify(fourth)]))).rows[0].rows[0].id;
        expect((await query('select concept,amount::int from public.colonia_charges where enrollment_id=$1',[fourthId])).rows).toEqual([{concept:'colonia_inscripcion',amount:50000}]);
      }
      await expect(query("insert into public.colonia_charges(season_id,enrollment_id,student_id,concept,plan_key,amount) select season_id,id,student_id,'colonia_promocion',plan_key,$2 from public.colonia_enrollments where id=$1",[ids[1],promo])).rejects.toThrow(/ya tiene una promoción/);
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
