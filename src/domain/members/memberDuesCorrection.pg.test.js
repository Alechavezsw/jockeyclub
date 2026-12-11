// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
let cluster; let client; let seq = 0;
const query = (sql, params) => client.query(sql, params);
const rpc = async (name, values) => (await query(`select ${name}(${values.map((_, i) => `$${i + 1}`).join(',')}) result`, values)).rows[0].result;
const changes = extra => ({ version: 1, reason: 'Rectificación documentada de prueba', periods: [], ...extra });
const current = id => rpc('get_member_dues_correction_state', [id]);
const preview = (id, value) => rpc('preview_member_dues_correction', [id, value]);
const apply = (id, value, revision, request = `test-correction-${++seq}`) => rpc('apply_member_dues_correction', [id, value, revision, request]);
async function asRole(role, run) {
  await query("select set_config('fixture.role',$1,false)", [role]);
  try { return await run(); } finally { await query("select set_config('fixture.role','',false)"); }
}

async function member({ balance = 0, periods = [], opening = 0, meta = {}, tier = 'socio_familiar' } = {}) {
  const id = `90000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const number = `TEST-CORR-${seq}`;
  await query('insert into members(id,member_number,outstanding_balance,tier,meta) values($1,$2,$3,$4,$5)', [id, number, balance, tier, meta]);
  await query("insert into member_dues_entries(member_id,amount,kind,source) values($1,$2,'opening',$3)", [id, balance, `opening:${id}`]);
  for (const [due, amount, paid = 0] of periods) {
    await query('insert into member_dues_periods values($1,$2,$3,$4,$4)', [id, due, amount, amount - paid]);
    await query(`insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,amount,pending,collected,source)
      values($1,'fca-test',$2,$3,'Cuota social',$4,$5,$6,'fixture')`, [`period:${id}:${due}`, number, due, amount, amount - paid, paid]);
  }
  if (opening) await query(`insert into fee_ledger_lines(id,account_id,member_number,type_label,amount,pending,collected,source)
    values($1,'fca-test',$2,'Saldo histórico sin mes',$3,$3,0,'connect_admin_reconciliation_fixture')`, [`opening:${id}`, number, opening]);
  return id;
}

async function collect(id, quote, key = `payment-${++seq}`, extra = {}) {
  const form = { method: 'efectivo', paidAt: quote.paidAt, chargeScope: 'social', dueOns: quote.dueOns,
    schedule: quote.schedule, quota: quote.capital, surcharge: quote.surcharge, creditApplied: 0, discount: 0,
    receiptNumber: `TEST-${seq}`, ...extra };
  return rpc('registrar_cobro', [id, form.quota + form.surcharge, form, `cobro:${key}`]);
}

describe('rectificación completa de cuotas sobre PostgreSQL descartable', () => {
  beforeAll(async () => {
    cluster = await startEmbeddedPostgres({ label: 'member-dues-correction', clusterOptions: {
      initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='],
    } });
    client = await cluster.pool.connect();
    await query(read('../payments/fixtures/mpCombinedAtomicSchema.sql'));
    await query(`create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select case when current_setting('fixture.anon',true)='true' then null
        else 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid end$$;
      create function public.current_role() returns text language sql stable as $$select coalesce(nullif(current_setting('fixture.role',true),''),'accountant')$$;
      create function public.user_has_role(text) returns boolean language sql stable as $$select public.current_role()=$1$$;
      create function public.has_capability(text) returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin','accountant','cashier')$$;
      create function public.has_admin_access() returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin','admin_employee')$$;
      create function public.has_staff_access() returns boolean language sql stable as $$select public.current_role()<>'member'$$;
      create function public.has_accounting_access() returns boolean language sql stable as $$select public.current_role() in ('accountant','superadmin')$$;
      create or replace function public.club_today() returns date language sql stable as $$select date '2026-12-11'$$;
      create function public.member_is_dues_exempt(public.members) returns boolean language sql stable as $$select false$$;
      create function app_private.reinstatement_remaining(uuid) returns numeric language sql stable as $$select 0::numeric$$;
      create function app_private.social_recovery_tracked(jsonb) returns boolean language sql stable as $$select false$$;
      create function app_private.social_recovery_period_blocked(jsonb,date) returns boolean language sql stable as $$select false$$;
      create function app_private.assert_reinstatement_collection(uuid,jsonb) returns void language plpgsql as $$begin return;end$$;
      create function app_private.gate_social_periods(public.members) returns table(due_on date,capital numeric) language sql stable as $$select null::date,0::numeric where false$$;
      create function app_private.acreditacion_mp_del_recibo(public.member_payments) returns uuid language sql stable as $$select null::uuid$$;
      create table app_private.reinstatement_cases(id uuid,member_id uuid);
      create table app_private.reinstatement_plans(id uuid,member_id uuid,status text);
      create table app_private.reinstatement_allocations(payment_id uuid,installment_id uuid);
      create table public.inactive_reinstatement_periods(member_id uuid,period text);
      create table app_private.caja_detalle_imputado(payment_id uuid primary key,auxiliares jsonb,periodos jsonb);
      create table public.profiles(id uuid primary key,full_name text,email text);
      insert into public.profiles values('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Operador de prueba','operador@example.test');
      create table public.app_settings(key text primary key,value jsonb);
      insert into public.app_settings values('member_tiers','[{"id":"socio_familiar","monthlyDues":70000,"isActive":true},{"id":"socio_familiar_amet","monthlyDues":71750,"isActive":true}]');
      alter table public.members add tier text default 'socio_familiar',add full_name text,add document_number text,add profile_id uuid;
      alter table public.journal_entries add reference text,add created_by uuid,add posted_by uuid;
      alter table public.audit_logs add actor_id uuid;
      alter table public.dues_imputations add created_at timestamptz default now();
      alter table public.fee_ledger_lines add description text,add source text,add date_label text,add member_name text,add dni text;
      create table public.fee_ledger_accounts(id text primary key,name text,is_active boolean default true,balance numeric default 0);
      insert into public.fee_ledger_accounts values('fca-test','SOCIO FAMILIAR',true,0);
      alter table public.fee_ledger_lines add foreign key(account_id) references public.fee_ledger_accounts(id);
      create unique index fixture_journal_by_payment on public.journal_entries(source_module,source_id) where voided_at is null;
      create unique index fixture_payment_key on public.member_payments((meta->>'idempotencyKey'));
      insert into public.chart_of_accounts(code,name) values ('1.1.01','Caja General'),('1.1.02','Banco Macro'),
        ('1.1.09','Tarjetas a cobrar'),('4.1.07','Abonos de Tenis'),('4.1.08','Ingresos por financiación tarjetas');
      create function public.member_social_month_fully_covered(uuid,text) returns boolean language sql stable as $$select false$$;
      create function public.payment_plans_catalog() returns jsonb language sql stable as $$select '[]'::jsonb$$;`);
    await query(read('../../../supabase/migrations/20261125170000_dues_period_adjustments.sql'));
    await query(read('../../../supabase/migrations/20261204180000_member_payment_plans.sql'));
    const amet = read('../../../supabase/migrations/20261020190000_amet_due_day.sql');
    await query(amet.slice(0, amet.indexOf('create or replace function public.members_pending_due_notice')));
    const frozen = read('../../../supabase/migrations/20261126120000_frozen_historical_dues_agreement.sql');
    await query(frozen.slice(frozen.indexOf('create table if not exists public.member_dues_frozen_agreements'), frozen.indexOf('alter table public.member_dues_frozen_agreements enable row level security')));
    await query(read('../../../supabase/migrations/20261130120000_regularizar_deuda_administrativa.sql'));
    await query(read('../../../supabase/migrations/20261104040000_dues_delta_reason.sql'));
    await query(read('../../../supabase/migrations/20261130250000_dues_snapshot_no_ghost_mora.sql'));
    await query(read('../../../supabase/migrations/20261203223000_titularidad_solo_admin.sql'));
    // Después de las migraciones legacy se cargan los cuerpos financieros
    // actuales, igual que en la suite Caja: no restaurar un trigger antiguo.
    await query(read('./fixtures/cajaCreditTariffProductionFunctions.sql'));
    await query(frozen.slice(frozen.indexOf('create or replace function public.can_manage_frozen_dues_agreement'), frozen.indexOf('create or replace function public.revoke_frozen_dues_agreement')));
    await query(`create trigger fixture_member_balance before update on members for each row execute function keep_member_dues_balance();
      create trigger fixture_payment_posts after insert on member_payments for each row execute function member_payment_posts_dues()`);
    await query(read('../../../supabase/migrations/20261209221500_cobro_credito_canonico_tarifa_conjunta.sql'));
    await query(read('../../../supabase/migrations/20261210123000_excluir_saldo_historico_de_caja.sql'));
    await query(read('../../../supabase/migrations/20261211160000_atomic_dues_corrections.sql'));
  }, 60000);
  afterAll(async () => { client?.release(); if (cluster) await stopEmbeddedPostgres(cluster); });

  it('la vista previa no escribe y traslada saldo histórico sin generar deuda nueva', async () => {
    const id = await member({ balance: 100000, opening: 100000 });
    await query("insert into member_dues_periods values($1,'1900-01-10',100000,100000,0)", [id]);
    const before = await current(id);
    const value = changes({ reason: 'Reclasificación de saldo anterior a mayo y junio, sin ingreso',
      periods: ['2026-05-10', '2026-06-10'].map(dueOn => ({ dueOn, action: 'set', capital: 50000, amountMode: 'fixed' })),
      unallocatedTransfers: [{ lineId: `opening:${id}`, amount: 100000 }] });
    const proposed = await preview(id, value);
    expect(await current(id)).toEqual(before);
    expect(proposed.collectionQuote).toMatchObject({ capital: 100000, surcharge: 0, total: 100000 });
    const done = await apply(id, value, proposed.revision, `transfer-${id}`);
    expect(done.state).toMatchObject({ balance: 100000, auxiliaryBalance: 100000, unallocatedTotal: 0 });
    expect(done.state.periods.find(p => p.dueOn === '1900-01-10').capitalOpen).toBe(0);
    expect((await query('select count(*)::int n from member_dues_entries where member_id=$1', [id])).rows[0].n).toBe(1);
    expect(done.collectionQuote).toEqual(proposed.collectionQuote);
    expect(done.state.member.meta.frozenDuesAgreement.id).toBe(done.state.frozenAgreement.id);
  });

  it('respeta la diferencia entre tarifa exigible y saldo de ficha', async () => {
    const id = await member({ balance: 60000, periods: [['2026-11-10', 60000]] });
    const value = changes({ periods: [{ dueOn: '2026-11-10', action: 'set', capital: 60000, amountMode: 'tariff' }] });
    const p = await preview(id, value);
    expect(p.collectionQuote).toMatchObject({ capital: 70000, surcharge: 7000, total: 77000 });
    const done = await apply(id, value, p.revision);
    expect(done.state.balance).toBe(60000);
    expect(done.collectionQuote.total).toBe(77000);
  });

  it('reconcilia ocho meses explícitos y cobra 574000 con abril cubierto, sin generar un pago al corregir', async () => {
    const id = await member({ balance: 574000, opening: 364000, meta: { duesCoveredThrough: '2026-04' },
      periods: ['2026-10-10', '2026-11-10', '2026-12-10'].map(d => [d, 70000]) });
    const approved = [['2026-05-10', 70000], ['2026-06-10', 70000], ['2026-07-10', 70000], ['2026-08-10', 70000],
      ['2026-09-10', 70000], ['2026-10-10', 77000], ['2026-11-10', 77000], ['2026-12-10', 70000]];
    const value = changes({ periods: approved.map(([dueOn, capital]) => ({ dueOn, capital, action: 'set', amountMode: 'fixed' })),
      coveredDueOns: ['2026-04-10'], unallocatedTransfers: [{ lineId: `opening:${id}`, amount: 364000 }] });
    const p = await preview(id, value); const key = `eight-months-${id}`;
    const done = await apply(id, value, p.revision, key);
    expect(done.collectionQuote.total).toBe(574000);
    expect(done.collectionQuote.dueOns).toHaveLength(8);
    expect(done.collectionQuote.dueOns).not.toContain('2026-04-10');
    expect((await query('select count(*)::int n from member_payments where member_id=$1', [id])).rows[0].n).toBe(0);
    const paymentKey = `eight-months-payment-${id}`;
    const paid = await collect(id, done.collectionQuote, paymentKey);
    expect(paid.outstandingBalance).toBe(0);
    expect(paid.imputations.map(i => [i.dueOn, i.capital, i.surcharge])).toEqual(approved.map(([due, amount]) => [due, amount, 0]));
    expect((await collect(id, done.collectionQuote, paymentKey)).payment.id).toBe(paid.payment.id);
    const repeated = await apply(id, value, p.revision, key);
    expect(repeated).toMatchObject({ idempotent: true, correctionId: done.correctionId, state: { balance: 0 }, collectionQuote: { total: 0 } });
    expect((await query('select count(*)::int n from member_payments where member_id=$1', [id])).rows[0].n).toBe(1);
  });

  it('mantiene un pago parcial y sustituye el acuerdo con su nuevo remanente autorizado', async () => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    const first = changes({ periods: [{ dueOn: '2026-11-10', capital: 70000, action: 'set', amountMode: 'fixed' }] });
    const p = await preview(id, first); const original = await apply(id, first, p.revision);
    await collect(id, { ...original.collectionQuote, capital: 30000, total: 30000,
      schedule: [{ dueOn: '2026-11-10', capital: 30000, lateBase: 0, surcharge: 0, frozenHistorical: true }] });
    const payments = (await query('select to_jsonb(p) p from member_payments p where member_id=$1', [id])).rows;
    const imputed = (await query('select to_jsonb(i) i from dues_imputations i where member_id=$1', [id])).rows;
    const second = changes({ targetBalance: 35000, replaceFrozen: true,
      periods: [{ dueOn: '2026-11-10', capital: 35000, action: 'set', amountMode: 'fixed' }] });
    const p2 = await preview(id, second); const done = await apply(id, second, p2.revision);
    expect(done.state.balance).toBe(35000);
    expect(done.collectionQuote.total).toBe(35000);
    expect(done.state.member.meta.frozenDuesAgreement.id).toBe(done.state.frozenAgreement.id);
    expect(done.state.frozenAgreement.id).not.toBe(original.state.frozenAgreement.id);
    expect((await query('select to_jsonb(p) p from member_payments p where member_id=$1', [id])).rows).toEqual(payments);
    expect((await query('select to_jsonb(i) i from dues_imputations i where member_id=$1', [id])).rows).toEqual(imputed);
    expect((await query('select collected::float8 collected from fee_ledger_lines where id=$1', [`period:${id}:2026-11-10`])).rows[0].collected).toBe(30000);
  });

  it.each([10000, 20000])('fija el remanente parcial en %i sin editar su cobro ni duplicar capital histórico', async fixedAmount => {
    const id = await member({ balance: 60000, periods: [['2026-11-10', 60000]] });
    const paid = await collect(id, { paidAt: '2026-12-11', dueOns: ['2026-11-10'], capital: 50000, surcharge: 0,
      schedule: [{ dueOn: '2026-11-10', capital: 70000, lateBase: 0 }] });
    expect(paid.outstandingBalance).toBe(10000);
    const preserved = (await query('select to_jsonb(p) p from member_payments p where id=$1', [paid.payment.id])).rows[0].p;
    const value = changes({ periods: [{ dueOn: '2026-11-10', capital: fixedAmount, action: 'set', amountMode: 'fixed' }] });
    const p = await preview(id, value); const done = await apply(id, value, p.revision);
    expect(done.collectionQuote).toMatchObject({ capital: fixedAmount, surcharge: 0, total: fixedAmount });
    expect(done.state.balance).toBe(10000);
    expect((await query('select to_jsonb(p) p from member_payments p where id=$1', [paid.payment.id])).rows[0].p).toEqual(preserved);
    expect((await collect(id, done.collectionQuote)).outstandingBalance).toBe(0);
  });

  it('el plan se liquida una vez en la TX de un cobro mixto con varias imputaciones y se recompone al anularlo', async () => {
    const id = await member({ balance: 120000, periods: [['2026-08-10', 60000], ['2026-09-10', 60000]] });
    const installments = ['2026-08-10', '2026-09-10'].map(dueOn => ({ dueOn, capital: 60000, surcharge: 0,
      payable: 60000, paid: 0, linkedToDues: true }));
    const value = changes({ paymentPlan: { action: 'replace', value: { status: 'active', origin: 'previo', note: 'Plan de prueba', installments } } });
    const p = await preview(id, value); const done = await apply(id, value, p.revision);
    const key = `mixed-plan-${id}`;
    const splits = [{ method: 'efectivo', amount: 50000, capitalAmount: 50000, surchargeAmount: 0 },
      { method: 'transferencia', amount: 70000, capitalAmount: 70000, surchargeAmount: 0, bankId: 'macro' }];
    const paid = await collect(id, done.collectionQuote, key, { method: 'mixto', paymentSplits: splits });
    const state = await current(id);
    expect(state.paymentPlan.status).toBe('closed');
    expect(state.paymentPlan.installments.map(i => i.paid)).toEqual([60000, 60000]);
    expect(state.member.meta.duesPaymentPlan.installments.map(i => i.paid)).toEqual([60000, 60000]);
    await collect(id, done.collectionQuote, key, { method: 'mixto', paymentSplits: splits });
    expect((await current(id)).paymentPlan.installments.map(i => i.paid)).toEqual([60000, 60000]);
    await rpc('revert_dues_payment', [paid.payment.id, 'Anulación autorizada de prueba']);
    const reversed = await current(id);
    expect(reversed.paymentPlan.status).toBe('active');
    expect(reversed.paymentPlan.installments.map(i => i.paid)).toEqual([0, 0]);
    expect(reversed.balance).toBe(120000);
  });

  it.each([
    { duesCoveredThrough: '2026-04' },
    { prepaidSocialDueOns: ['2026-04-10'] },
    { feeLedgerAdminReconcile: [{ period: '2026-04', amount: 70000, status: 'regularizado' }] },
  ])('la función real de cobertura impide reabrir abril: %j', async meta => {
    const definition = (await query("select pg_get_functiondef('public.member_social_month_fully_covered(uuid,text)'::regprocedure) body")).rows[0].body;
    expect(definition).toContain('social_month_payment_evidence');
    expect(definition).toContain('prepaidSocialDueOns');
    const id = await member({ meta });
    const before = await current(id);
    await expect(preview(id, changes({ targetBalance: 70000,
      periods: [{ dueOn: '2026-04-10', action: 'set', capital: 70000, amountMode: 'fixed' }] }))).rejects.toThrow(/pago|cubierto/);
    expect(await current(id)).toEqual(before);
  });

  it('un pago real posterior invalida la vista previa y el mes pagado no se reabre', async () => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    const value = changes({ periods: [] }); const p = await preview(id, value);
    await collect(id, p.collectionQuote);
    await expect(apply(id, value, p.revision)).rejects.toThrow(/cuenta cambió/);
    await expect(preview(id, changes({ periods: [{ dueOn: '2026-11-10', action: 'set', capital: 70000, amountMode: 'fixed' }] }))).rejects.toThrow(/pago|cubierto/);
    expect((await current(id)).balance).toBe(0);
  });

  it('rechaza cambios de payload después de la vista previa y reuso de clave con otro pedido', async () => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    const value = changes({ periods: [{ dueOn: '2026-11-10', capital: 70000, action: 'set', amountMode: 'fixed' }] });
    const p = await preview(id, value);
    await expect(apply(id, { ...value, reason: 'Otro motivo no revisado' }, p.revision)).rejects.toThrow(/cuenta cambió/);
    const key = `same-key-${id}`; await apply(id, value, p.revision, key);
    await expect(apply(id, { ...value, reason: 'Otro motivo no revisado' }, p.revision, key)).rejects.toThrow(/otra corrección/);
  });

  it('mantiene permisos diferenciados, bloquea anónimos y revoca escrituras directas de planes', async () => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    await asRole('admin', async () => {
      expect((await current(id)).permissions).toEqual({ canCorrect: true, canSetBalance: false });
      await expect(preview(id, changes({ targetBalance: 60000 }))).rejects.toThrow(/contador|superadmin/);
      const value = changes({ periods: [{ dueOn: '2026-11-10', action: 'set', capital: 70000, amountMode: 'fixed' }] });
      const p = await preview(id, value); expect((await apply(id, value, p.revision)).state.balance).toBe(70000);
    });
    await asRole('admin_employee', () => expect(current(id)).rejects.toThrow(/permiso/));
    await query("select set_config('fixture.anon','true',false)");
    try { await expect(current(id)).rejects.toThrow(/permiso/); } finally { await query("select set_config('fixture.anon','false',false)"); }
    const rights = (await query(`select has_function_privilege('anon','public.apply_member_dues_correction(uuid,jsonb,text,text)','execute') anon,
      has_table_privilege('authenticated','public.member_payment_plans','update') direct,
      has_function_privilege('authenticated','app_private.project_member_dues_correction(uuid,jsonb)','execute') helper`)).rows[0];
    expect(rights).toEqual({ anon: false, direct: false, helper: false });
  });

  it('normaliza AMET al18, conserva vencimiento documentado y deja futuro sólo como calendario', async () => {
    const id = await member({ balance: 71750, periods: [['2026-11-18', 71750]], tier: 'socio_familiar_amet' });
    expect((await current(id)).dueDay).toBe(18);
    const value = changes({ paymentPlan: { action: 'replace', value: { status: 'active', origin: 'connect', installments: [
      { dueOn: '2026-11-10', capital: 71750, surcharge: 0, payable: 71750, paid: 0, linkedToDues: true },
      { dueOn: '2027-01-10', capital: 71750, surcharge: 0, payable: 71750, paid: 0, linkedToDues: true },
    ] } } });
    const p = await preview(id, value); const done = await apply(id, value, p.revision);
    expect(done.collectionQuote.dueOns).toEqual(['2026-11-18']);
    expect(done.state.periods.map(row => row.dueOn)).toEqual(['2026-11-18']);
    expect(done.state.paymentPlan.installments.map(row => row.dueOn)).toEqual(['2026-11-18', '2027-01-18']);
    expect(done.state.balance).toBe(71750);
  });

  it('notas personales conservan cobertura, acuerdos, plan, crédito y demás decisiones financieras actuales', async () => {
    const meta = { duesCoveredThrough: '2026-04', prepaidSocialDueOns: ['2026-05-10'],
      unpaidSurcharges: 2500, unpaidInterest: 100, unallocatedBalance: 900, creditBalance: 500,
      adminOperationalClears: [{ dueOn: '2026-04-10', amount: 70000 }], notes: 'Antes' };
    const id = await member({ meta });
    const saved = await rpc('guardar_meta_socio', [id, { notes: 'Nota personal nueva', duesCoveredThrough: '2025-01',
      prepaidSocialDueOns: [], creditBalance: 999999, frozenDuesAgreement: { id: 'inventado' } }]);
    expect(saved).toMatchObject({ ...meta, notes: 'Nota personal nueva' });
    expect(saved).not.toHaveProperty('frozenDuesAgreement');
  });

  it.each([{}, { action: null }, { action: 'invalid' }, { action: 'set', capital: 'NaN' }])('rechaza una acción mal formada sin escribir: %j', async fields => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] }); const before = await current(id);
    await expect(preview(id, changes({ periods: [{ dueOn: '2026-11-10', ...fields }] }))).rejects.toThrow();
    expect(await current(id)).toEqual(before);
  });

  it('los caminos legacy conservan control de saldo, cotización y auditoría y la migración se puede reaplicar', async () => {
    await query(read('../../../supabase/migrations/20261211160000_atomic_dues_corrections.sql'));
    const id = await member({ balance: 100000, opening: 100000 });
    expect(Number(await rpc('post_member_dues_delta', [id, -10000, 'ajuste', `legacy-test:${id}`, 'Ajuste global autorizado de prueba']))).toBe(90000);
    expect(Number(await rpc('post_member_dues_delta', [id, -10000, 'ajuste', `legacy-test:${id}`, 'Ajuste global autorizado de prueba']))).toBe(90000);
    const state = await current(id); expect(state).toMatchObject({ balance: 90000, auxiliaryBalance: 90000 });
    const m = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    const removed = await asRole('admin', () => rpc('ajustar_cuota_periodo', [m, '2026-11-10', 'remove', null, 'Mes equivocado documentado']));
    expect(removed.action).toBe('remove');
    const after = await current(m); expect(after.balance).toBe(70000); expect(after.unallocatedTotal).toBe(70000);
    expect(after.periods.find(row => row.dueOn === '2026-11-10').capitalOpen).toBe(0);
    const regularized = await rpc('regularizar_deuda_administrativa', [id, -10000, 90000, 90000,
      'Regularización documentada de prueba', `regularize-${id}`]);
    expect(regularized.state).toMatchObject({ balance: 80000, auxiliaryBalance: 80000 });
    expect(regularized.collectionQuote.total).toBe(0);
  });

  it('conserva cuotas no vinculadas y su fecha incluso para AMET; no permite convertirlas en deuda social', async () => {
    const id = await member({ tier: 'socio_familiar_amet' });
    const old = { dueOn: '2027-01-10', capital: 50000, surcharge: 0, payable: 50000, paid: 0, linkedToDues: false };
    const plan = { status: 'active', origin: 'previo', note: 'Calendario independiente', installments: [old] };
    await query("insert into member_payment_plans(member_id,status,origin,note,installments) values($1,'active','previo',$2,$3)", [id, plan.note, JSON.stringify(plan.installments)]);
    const value = changes({ paymentPlan: { action: 'replace', value: plan } });
    const p = await preview(id, value); const done = await apply(id, value, p.revision);
    expect(done.state.paymentPlan.installments).toEqual([old]);
    expect(done.state.periods).toEqual([]); expect(done.state.balance).toBe(0);
    await expect(preview(id, changes({ paymentPlan: { action: 'replace', value: { ...plan,
      installments: [{ ...old, linkedToDues: true }] } } }))).rejects.toThrow(/no vinculada/);
    await expect(preview(id, changes({ paymentPlan: { action: 'replace', value: { ...plan,
      installments: [{ ...old, payable: 'NaN' }] } } }))).rejects.toThrow();
  });

  it('revierte todas las fuentes si falla el cierre de auditoría después de aplicar los cambios', async () => {
    const id = await member({ balance: 70000, opening: 70000 }); const before = await current(id);
    const accountBefore = (await query("select balance::float8 balance from fee_ledger_accounts where id='fca-test'")).rows[0].balance;
    const value = changes({ periods: [{ dueOn: '2026-08-10', action: 'set', capital: 70000, amountMode: 'fixed' }],
      unallocatedTransfers: [{ lineId: `opening:${id}`, amount: 70000 }] });
    const p = await preview(id, value);
    await query(`create function public.fixture_reject_correction_audit() returns trigger language plpgsql as $$begin
      if new.action='member_dues_correction' and current_setting('fixture.fail_final',true)='true' then raise exception 'fallo final de prueba'; end if;
      return new; end$$;
      create trigger fixture_reject_correction_audit before insert on audit_logs for each row execute function fixture_reject_correction_audit()`);
    await query("select set_config('fixture.fail_final','true',false)");
    try { await expect(apply(id, value, p.revision, `rollback-${id}`)).rejects.toThrow('fallo final de prueba'); }
    finally { await query("select set_config('fixture.fail_final','false',false)"); }
    expect(await current(id)).toEqual(before);
    expect((await query("select balance::float8 balance from fee_ledger_accounts where id='fca-test'")).rows[0].balance).toBe(accountBefore);
    expect((await query('select count(*)::int n from app_private.member_dues_corrections where member_id=$1', [id])).rows[0].n).toBe(0);
    expect((await apply(id, value, p.revision, `rollback-${id}`)).applied).toBe(true);
  });

  it('serializa contra un cobro concurrente y obliga a revisar su nuevo saldo', async () => {
    const id = await member({ balance: 70000, periods: [['2026-11-10', 70000]] });
    const value = changes({}); const p = await preview(id, value);
    const other = await cluster.pool.connect();
    const pid = (await query('select pg_backend_pid() pid')).rows[0].pid;
    try {
      await other.query('begin');
      const quote = p.collectionQuote;
      await other.query('select registrar_cobro($1,$2,$3,$4)', [id, quote.total,
        { paidAt: quote.paidAt, method: 'efectivo', chargeScope: 'social', dueOns: quote.dueOns,
          schedule: quote.schedule, quota: quote.capital, surcharge: quote.surcharge, creditApplied: 0, discount: 0 },
        `cobro:concurrent-${id}`]);
      const pending = apply(id, value, p.revision).then(result => ({ result }), error => ({ error }));
      let waiting = false;
      for (let n = 0; n < 50; n += 1) {
        waiting = (await other.query('select wait_event_type from pg_stat_activity where pid=$1', [pid])).rows[0]?.wait_event_type === 'Lock';
        if (waiting) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await other.query('commit');
      expect((await pending).error).toMatchObject({ code: '40001' });
      expect((await current(id)).balance).toBe(0);
      expect((await query('select count(*)::int n from app_private.member_dues_corrections where member_id=$1', [id])).rows[0].n).toBe(0);
    } finally { await other.query('rollback'); other.release(); }
  });
});
