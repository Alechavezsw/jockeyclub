import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, afterAll, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const migration = readFileSync(new URL('../../../supabase/migrations/20261210105413_purgar_saldo_historico_sin_periodo.sql', import.meta.url), 'utf8');
const member = 'ad000000-0000-4000-8000-000000000001';
const actor = 'ad000000-0000-4000-8000-000000000002';
const request = 'ad000000-0000-4000-8000-000000000003';
let db;
let c;

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'historical-purge', poolMax: 5 });
  c = await db.pool.connect();
  await c.query(`
    create role authenticated; create role anon; create schema auth; create schema app_private;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create function public.current_role() returns text language sql stable as $$ select current_setting('test.role',true) $$;
    create function public.user_has_role(text) returns boolean language sql stable as $$ select public.current_role()=$1 $$;
    create table members(id uuid primary key,member_number text unique,meta jsonb default '{}',outstanding_balance numeric,updated_at timestamptz);
    create table member_dues_entries(id uuid primary key default gen_random_uuid(),member_id uuid,amount numeric,kind text,source text unique);
    create table fee_ledger_lines(id text primary key,member_number text,line_date date,type_label text,description text,source text,amount numeric,collected numeric,pending numeric);
    create table member_dues_periods(member_id uuid,due_on date,capital_open numeric);
    create table club_snapshots(name text primary key,payload jsonb);
    create table member_dues_frozen_agreement_balances(member_id uuid,status text,remaining_amount numeric,periods jsonb);
    create table member_payment_plans(member_id uuid,status text,installments jsonb);
    create table audit_logs(actor_id uuid,action text,entity_type text,entity_id uuid,payload jsonb);
    create table member_payments(id uuid primary key,amount numeric);
    create function public.club_today() returns date language sql stable as $$ select date '2026-12-10' $$;
    create function public.member_dues_balance(uuid) returns numeric language sql stable as $$ select coalesce(sum(amount),0) from public.member_dues_entries where member_id=$1 $$;
    create function public.member_social_month_fully_covered(uuid,text) returns boolean language sql stable as $$ select false $$;
    create function app_private.reinstatement_plan_json(uuid) returns jsonb language sql stable as $$ select nullif(current_setting('test.plan',true),'')::jsonb $$;
    create function public.sync_balance() returns trigger language plpgsql as $$ begin new.outstanding_balance:=public.member_dues_balance(new.id); return new; end $$;
    create trigger test_balance before update on members for each row execute function public.sync_balance();
  `);
  await c.query(migration);
});
afterAll(async () => { c?.release(); if (db) await stopEmbeddedPostgres(db); });
beforeEach(async () => {
  await c.query('truncate members,member_dues_entries,fee_ledger_lines,member_dues_periods,club_snapshots,audit_logs,member_payments,member_payment_plans');
  await c.query("select set_config('test.uid',$1,false), set_config('test.role','accountant',false),set_config('test.plan','',false)",[actor]);
  await c.query("insert into members values ($1,'999999','{}',185000,now())",[member]);
  await c.query("insert into member_dues_entries(member_id,amount,kind,source) values($1,185000,'opening','opening-test')",[member]);
  await c.query("insert into member_dues_periods values ($1,'2026-11-10',40000),($1,'2026-12-10',70000)",[member]);
  await c.query(`insert into fee_ledger_lines values
    ('historical','999999',null,'AJUSTE ADMINISTRATIVO',null,'connect_admin_reconciliation_20261123',75000,0,75000),
    ('partial','999999','2026-11-01','Cuota',null,'liquidation',70000,30000,40000),
    ('current','999999','2026-12-01','Cuota',null,'liquidation',70000,0,70000),
    ('paid','999999','2026-10-01','Cuota',null,'liquidation',70000,70000,0);
    insert into club_snapshots values ('accessinDetailedCurrentAccounts','{"ACCESSIN_DETAILED_CC_HISTORY":[]}');
    insert into member_payments values (gen_random_uuid(),30000)`);
});
async function preview() {
  return (await c.query('select public.preparar_purga_historica($1) q',[member])).rows[0].q;
}
async function apply(q, key=request, amount=q.amount) {
  return (await c.query('select public.purgar_saldo_historico($1,$2,$3,$4,$5) r',
    [member,amount,q.version,'Saldo histórico revisado y autorizado',key])).rows[0].r;
}

it('ajusta sólo el histórico y registra una sola operación ante reintentos', async () => {
  const q = await preview();
  expect(q).toMatchObject({balance:185000, amount:75000, after:110000});
  const result = await apply(q);
  expect(result).toMatchObject({before:185000,after:110000,alreadyApplied:false});
  expect(await apply(q)).toMatchObject({entryId:result.entryId,alreadyApplied:true});
  expect((await c.query('select id,pending::float as pending from fee_ledger_lines order by id')).rows)
    .toEqual([{id:'current',pending:70000},{id:'historical',pending:0},{id:'paid',pending:0},{id:'partial',pending:40000}]);
  expect((await c.query('select count(*)::int n from audit_logs')).rows[0].n).toBe(1);
  expect((await c.query('select amount::float as a from member_payments')).rows).toEqual([{a:30000}]);
  expect((await c.query('select capital_open::float as cap from member_dues_periods order by due_on')).rows).toEqual([{cap:40000},{cap:70000}]);
  expect(await preview()).toMatchObject({balance:110000,amount:0});
});

it('reserva los meses que explica LILA y rechaza importes modificados o vistas vencidas', async () => {
  const stale = await preview();
  const history = [['999999','2026-09-01','Cuota','Septiembre del 2026',60000],
    ['999999','2026-09-11','Recargo','Septiembre del 2026',6000],
    ['999999','2026-09-15','Pago','Septiembre 2026',-10000]];
  await c.query("update club_snapshots set payload=jsonb_build_object('ACCESSIN_DETAILED_CC_HISTORY',$1::jsonb)",[JSON.stringify(history)]);
  const q = await preview();
  expect(q.amount).toBe(19000);
  await expect(apply(stale)).rejects.toThrow(/cambió/);
  await expect(apply(q,request,75000)).rejects.toThrow(/cambió/);
  expect(await apply(q)).toMatchObject({after:166000});
  expect(await preview()).toMatchObject({amount:0});
});

it('protege las partidas de convenio y deniega a Caja aunque invoque la operación directamente', async () => {
  const q = await preview();
  await c.query("select set_config('test.plan',$1,false)",[JSON.stringify({remainingFinanced:75000,unallocatedFinanced:75000,ledgerSources:[{id:'historical',pending:75000}]})]);
  expect((await preview()).amount).toBe(0);
  await expect(apply(q)).rejects.toThrow(/cambió/);
  await c.query("select set_config('test.role','cashier',false)");
  await expect(preview()).rejects.toThrow(/Solo Contaduría/);
  await expect(apply(q)).rejects.toThrow(/Solo Contaduría/);
  expect((await c.query('select count(*)::int n from audit_logs')).rows[0].n).toBe(0);
});

it('un fallo de auditoría revierte la partida, el asiento y la ficha', async () => {
  const q=await preview();
  await c.query("alter table audit_logs add constraint reject_demo check (action <> 'purga_saldo_historico')");
  try {
    await expect(apply(q)).rejects.toThrow();
    expect(await preview()).toMatchObject({version:q.version,amount:75000,balance:185000});
    expect((await c.query('select count(*)::int n from member_dues_entries')).rows[0].n).toBe(1);
  } finally { await c.query('alter table audit_logs drop constraint reject_demo'); }
});

it('protege obligaciones de meses diferentes aunque provengan de libros distintos', async () => {
  await c.query("insert into member_dues_periods values ($1,'2026-08-10',50000)",[member]);
  expect(await preview()).toMatchObject({balance:185000,amount:25000,after:160000});
});

it('dos confirmaciones concurrentes de la misma vista producen un solo asiento', async () => {
  const q=await preview();
  const other=await db.pool.connect();
  try {
    await other.query("select set_config('test.uid',$1,false),set_config('test.role','accountant',false)",[actor]);
    const submits = await Promise.allSettled([apply(q),other.query('select public.purgar_saldo_historico($1,$2,$3,$4,$5)',
      [member,q.amount,q.version,'Otra confirmación concurrente','ad000000-0000-4000-8000-000000000004'])]);
    expect(submits.filter(row => row.status === 'fulfilled')).toHaveLength(1);
    expect((await c.query('select count(*)::int n from audit_logs')).rows[0].n).toBe(1);
    expect(await preview()).toMatchObject({amount:0,balance:110000});
  } finally { other.release(); }
});
