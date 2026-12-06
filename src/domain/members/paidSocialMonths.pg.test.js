import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
import { collectionPeriodChoices, confirmedTennisRemainder } from './dues.js';

const readMigration = name => readFileSync(new URL('../../../supabase/migrations/' + name, import.meta.url), 'utf8');
const member = '00000000-0000-4000-8000-000000000001';
const profile = '00000000-0000-4000-8000-000000000002';
let db;
const query = (sql, args) => db.pool.query(sql, args);
const coverage = async () => (await query("select public.member_social_month_fully_covered($1,'2026-12') as paid", [member])).rows[0].paid;
const dates = async () => (await query('select public.member_social_standing($1) as s', [member])).rows[0].s;
async function receipt({ scope = 'social', status = 'paid', amount = 70000, imputed = true, open = 0, voided = false } = {}) {
  const { rows } = await query(`insert into member_payments(member_id,amount,concept,period_label,meta)
    values($1,$2,'Cuota social','2026-12',$3) returning id`, [member, amount, { chargeScope: scope, status }]);
  if (imputed) await query(`insert into dues_imputations(member_id,payment_id,due_on,capital,capital_open,voided_at)
    values($1,$2,'2026-12-10',$3,$4,case when $5 then now() end)`, [member, rows[0].id, amount, open, voided]);
}
async function ledger(pending, tennis = 0) {
  await query(`insert into fee_ledger_lines values ('T','2026-12-01','Cuota (SOCIO FAMILIAR)',70000,70000-$1,$1),
    ('T','2026-12-01','Cuota (ABONO TENIS)',$2,0,$2)`, [pending, tennis]);
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'social-month-coverage' });
  await query(`
    create schema auth; create schema app_private;
    create role anon; create role authenticated; create role service_role;
    create function auth.uid() returns uuid language sql stable as $$select '${profile}'::uuid$$;
    create function public.has_staff_access() returns boolean language sql as $$select false$$;
    create table members(id uuid primary key,member_number text unique,profile_id uuid,tier text,status text,
      meta jsonb default '{}',outstanding_balance numeric default 0,next_due_date date,overdue_since date);
    create table member_dues_periods(member_id uuid,due_on date,capital numeric,capital_open numeric,late_base numeric);
    create table member_payments(id uuid primary key default gen_random_uuid(), member_id uuid,amount numeric,concept text,period_label text,meta jsonb);
    create table dues_imputations(id bigint generated always as identity,member_id uuid,payment_id uuid,due_on date,
      capital numeric,capital_open numeric,voided_at timestamptz,created_at timestamptz default now());
    create table fee_ledger_lines(member_number text,line_date date,type_label text,amount numeric,collected numeric,pending numeric);
    create table dues_period_adjustments(member_id uuid,due_on date,action text,capital numeric,voided_at timestamptz,applied_payment_ids uuid[] default '{}');
    create table member_dues_frozen_agreements(id uuid,status text);
    create table member_dues_frozen_periods(member_id uuid,agreement_id uuid,due_on date);
    create function member_is_dues_exempt(members) returns boolean language sql as $$select false$$;
    create function member_is_amet_dues(m members) returns boolean language sql as $$select m.tier='amet'$$;
    create function club_today() returns date language sql as $$select date '2026-12-06'$$;
  `);
  const guard = readMigration('20261122153000_registrar_cobro_reject_ineligible_due_ons.sql');
  await query(guard.slice(guard.indexOf('create or replace function public.cobro_admin_clear_rows'),
    guard.indexOf('create or replace function public.rollback_')));
  const coverageBase = readMigration('20261129120000_social_month_coverage.sql');
  await query(coverageBase.split('-- Marcas autorizadas.')[0]);
  await query(readMigration('20261206130135_cuota_social_acreditada_por_mes.sql'));
}, 180000);
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); });
beforeEach(async () => {
  await query('truncate members,member_payments,member_dues_periods,dues_imputations,fee_ledger_lines,dues_period_adjustments');
  await query("insert into members(id,member_number,profile_id,tier,status,next_due_date) values($1,'T',$2,'familiar','active','2026-12-10')", [member, profile]);
});
describe('Cuota acreditada por mes', () => {
  it('el alta AMET con recibo el 10 cubre diciembre completo y respeta un vencimiento guardado posterior', async () => {
    await receipt({ amount: 68250 });
    await query("update members set tier='amet',next_due_date='2027-02-18'");
    expect(await coverage()).toBe(true);
    expect((await dates()).nextDue).toBe('2027-02-18');
    expect((await query('select public.settled_social_due_dates($1)::text as d', [member])).rows).toEqual([{ d: '2026-12-18' }]);
  });
  it('reconoce el recibo importado y el libro saldado sin crear una obligación', async () => {
    await receipt({ imputed: false });
    expect(await coverage()).toBe(false);
    await ledger(0);
    expect(await coverage()).toBe(true);
    expect((await dates()).nextDue).toBe('2027-01-10');
    expect((await query('select count(*)::int as n from member_dues_periods')).rows[0].n).toBe(0);
  });
  it.each([{scope:'abono_tenis'}, {scope:'pileta'}, {status:'void'}, {voided:true}, {open:30000}])(
    'mantiene sin cubrir la cuota con evidencia insuficiente %o', async opts => {
      await receipt(opts);
      expect(await coverage()).toBe(false);
    });
  it('respeta la regularización parcial y el nuevo remanente de Administración', async () => {
    await receipt();
    await query(`update members set meta='{"feeLedgerAdminPartialReconcile":[{"period":"2026-12"}]}'`);
    expect(await coverage()).toBe(false);
    await query("update members set meta='{}'");
    await query("insert into dues_period_adjustments(member_id,due_on,action,capital) values($1,'2026-12-10','set',8000)", [member]);
    expect(await coverage()).toBe(false);
  });
  it('un saldo parcial real y una línea de tenis no prueban que se pagó la cuota', async () => {
    await receipt({ open: 12000 });
    await ledger(12000,12000);
    await query("insert into member_dues_periods values($1,'2026-12-10',82000,12000,70000)",[member]);
    expect(await coverage()).toBe(false);
  });
  it('Caja impide otro cobro social y conserva el cobro del remanente de tenis', async () => {
    await receipt({ open:12000 });
    await ledger(0,12000);
    await query("insert into member_dues_periods values($1,'2026-12-10',82000,12000,70000)", [member]);
    expect(await coverage()).toBe(true);
    const collect = scope => query(`select public.cobro_assert_due_ons_collectable($1,'["2026-12-10"]',$2,12000)`,
      [member, { chargeScope:scope, schedule:[{dueOn:'2026-12-10',capital:12000}] }]);
    await expect(collect('social')).rejects.toThrow(/cuota social.*cubierta/);
    await expect(collect('abono_tenis')).resolves.toBeTruthy();
  });
  it('un socio no puede consultar la cobertura de otra ficha', async () => {
    await query('update members set profile_id=gen_random_uuid()');
    await expect(query('select public.settled_social_due_dates($1)', [member])).rejects.toMatchObject({code:'42501'});
  });
  it('el portal separa solamente la parte de tenis documentada en el mismo mes', () => {
    const account = {memberId:'T',status:'active',tier:'socio_familiar',settledSocialDueOns:['2026-12-18'],
      outstandingBalance:12000,duesOpenPeriods:[{dueOn:'2026-12-10',capital:82000,capitalOpen:12000}],
      feeLedgerLines:[{type:'Cuota (ABONO TENIS)',date:'2026-12-01',pending:12000,amount:12000}]};
    expect(confirmedTennisRemainder(account)).toBe(12000);
    expect(confirmedTennisRemainder({...account,settledSocialDueOns:['2026-11-10']})).toBe(0);
    expect(collectionPeriodChoices(account,new Date('2026-12-06T12:00:00Z'),{chargeScope:'social'})).toEqual([]);
  });
});
