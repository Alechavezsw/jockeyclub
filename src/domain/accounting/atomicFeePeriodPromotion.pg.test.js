// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
let cluster; let client; let seq = 0;
const query = (sql, values) => client.query(sql, values);
const rpc = async (name, values, db = client) => (await db.query(`select ${name}(${values.map((_, i) => `$${i + 1}`).join(',')}) result`,
  values.map(value => Array.isArray(value) ? JSON.stringify(value) : value))).rows[0].result;
const preview = id => rpc('get_fee_period_promotion_preview', [id]);
const promote = (id, revision, db) => rpc('promote_fee_period_atomic', [id, revision], db);
const due = '2026-12-10';
const installment = (amount = 40000, paid = 0) => ({ dueOn: due, capital: amount, surcharge: 0, payable: amount, paid, linkedToDues: true });

async function member({ meta = {}, plan, status = 'active' } = {}) {
  const id = `80000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const number = `TEST-PROMO-${seq}`;
  await query('insert into members(id,member_number,full_name,status,meta) values($1,$2,$3,$4,$5)', [id, number, 'Socio de prueba', status, meta]);
  if (plan) await query("insert into member_payment_plans(member_id,status,origin,note,installments) values($1,'active','previo','Calendario autorizado de prueba',$2)", [id, JSON.stringify(plan)]);
  return { id, number };
}
const charge = (member, amount = 70000, tier = 'socio_familiar') => ({ memberId: member.number, addAmount: amount, dueOn: due, tierId: tier,
  category: tier === 'abono_tenis' ? 'ABONO TENIS' : tier.startsWith('interes_') ? 'INTERES AMET' : 'SOCIO FAMILIAR' });
async function closure(charges, overrides = {}) {
  const id = `period-test-${++seq}`;
  await query("insert into fee_period_closures(id,year,month,amount,status,pack) values($1,2026,12,$2,'pending',$3)",
    [id, charges.reduce((sum, c) => sum + c.addAmount, 0), { availableAt: '2026-12-01', charges, ...overrides }]);
  return id;
}
async function state(m, periodId) {
  return (await query(`select jsonb_build_object(
    'balance',(select outstanding_balance from members where id=$1),
    'entries',(select coalesce(sum(amount),0) from member_dues_entries where member_id=$1),
    'entryCount',(select count(*) from member_dues_entries where member_id=$1),
    'open',(select coalesce(sum(capital_open),0) from member_dues_periods where member_id=$1),
    'pending',(select coalesce(sum(pending),0) from fee_ledger_lines where member_number=$2),
    'collected',(select coalesce(sum(collected),0) from fee_ledger_lines where member_number=$2),
    'lineCount',(select count(*) from fee_ledger_lines where member_number=$2),
    'payments',(select count(*) from member_payments where member_id=$1),
    'imputations',(select count(*) from dues_imputations where member_id=$1),
    'agreement',(select to_jsonb(a) from member_dues_frozen_agreement_balances a where member_id=$1 and status='active'),
    'period',(select to_jsonb(p) from fee_period_closures p where id=$3)
  ) s`, [m.id, m.number, periodId || 'missing'])).rows[0].s;
}
async function collect(m, capital, scope = 'social') {
  const tennis = scope === 'abono_tenis';
  const form = { method: 'efectivo', paidAt: '2026-12-11', chargeScope: scope, dueOns: [due],
    tennisPeriodDueOns: tennis ? [due] : [], schedule: tennis ? [] : [{ dueOn: due, capital, lateBase: 0, frozenHistorical: true }],
    quota: capital, surcharge: 0, creditApplied: 0, discount: 0, receiptNumber: `TEST-PROMO-${++seq}` };
  return rpc('registrar_cobro', [m.id, capital, form, `cobro:fee-promotion-${seq}`]);
}

describe('promoción de liquidaciones completa sobre PostgreSQL descartable', () => {
  beforeAll(async () => {
    cluster = await startEmbeddedPostgres({ label: 'atomic-fee-promotion', poolMax: 3, clusterOptions: {
      initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='],
    } });
    client = await cluster.pool.connect();
    await query(read('../payments/fixtures/mpCombinedAtomicSchema.sql'));
    await query(`create schema auth;
      create function auth.role() returns text language sql stable as $$select coalesce(nullif(current_setting('fixture.jwt_role',true),''),'authenticated')$$;
      create function auth.uid() returns uuid language sql stable as $$select case when current_setting('fixture.anon',true)='true' or auth.role()='service_role' then null
        else 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid end$$;
      create function public.current_role() returns text language sql stable as $$select coalesce(nullif(current_setting('fixture.role',true),''),'accountant')$$;
      create function public.user_has_role(text) returns boolean language sql stable as $$select public.current_role()=$1$$;
      create function public.has_capability(text) returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin','accountant','cashier')$$;
      create function public.has_admin_access() returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin','admin_employee')$$;
      create function public.has_staff_access() returns boolean language sql stable as $$select public.current_role()<>'member'$$;
      create function public.has_accounting_access() returns boolean language sql stable as $$select public.current_role() in ('accountant','superadmin')$$;
      create or replace function public.club_today() returns date language sql stable as $$select date '2026-12-11'$$;
      create function public.member_is_dues_exempt(public.members) returns boolean language sql stable as $$select coalesce(($1.meta->>'syntheticDuesExempt')::boolean,false)$$;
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
    await query(read('../members/fixtures/cajaCreditTariffProductionFunctions.sql'));
    await query(frozen.slice(frozen.indexOf('create or replace function public.can_manage_frozen_dues_agreement'), frozen.indexOf('create or replace function public.revoke_frozen_dues_agreement')));
    await query(`create trigger fixture_member_balance before update on members for each row execute function keep_member_dues_balance();
      create trigger fixture_payment_posts after insert on member_payments for each row execute function member_payment_posts_dues()`);
    await query(read('../../../supabase/migrations/20261209221500_cobro_credito_canonico_tarifa_conjunta.sql'));
    await query(read('../../../supabase/migrations/20261210123000_excluir_saldo_historico_de_caja.sql'));
    await query(read('../../../supabase/migrations/20261211160000_atomic_dues_corrections.sql'));
    await query(`alter table fee_ledger_accounts add fee_categories text[] default '{}';
      update fee_ledger_accounts set fee_categories=array['SOCIO FAMILIAR','socio_familiar'];
      insert into fee_ledger_accounts(id,name,fee_categories) values('fca-tennis','ABONO TENIS',array['ABONO TENIS','abono_tenis']),
        ('fca-interest','INTERES AMET',array['INTERES AMET','interes_amet']);
      create table fee_period_closures(id text primary key,year integer,month integer,amount numeric,status text,
        generated_at timestamptz default now(),lines jsonb default '[]',pack jsonb default '{}',updated_at timestamptz default now());
      create table app_private.member_credit_future_allocations(id uuid primary key default gen_random_uuid(),
        member_id uuid,amount numeric,due_on date,status text,applied_at timestamptz);
      grant usage on schema auth to authenticated,service_role;
      grant all on fee_period_closures to authenticated,service_role;`);
    await query(read('./fixtures/feePromotionProductionFunctions.sql'));
    const legacyReopen = read('../../../supabase/migrations/20261103150000_fee_period_lock.sql');
    await query(legacyReopen.slice(legacyReopen.indexOf('create or replace function public.reopen_fee_period'),
      legacyReopen.indexOf('create or replace function public.nota_ajuste_cuota')));
    const legacyPeriods = read('../../../supabase/migrations/20261103210000_dues_imputations.sql');
    await query(legacyPeriods.slice(legacyPeriods.indexOf('create or replace function public.reverse_liquidated_dues_periods'),
      legacyPeriods.indexOf('create or replace function public.registrar_cobro')));
    await query(read('../../../supabase/migrations/20261211160200_atomic_fee_period_promotion.sql'));
  }, 60000);
  afterAll(async () => { client?.release(); if (cluster) await stopEmbeddedPostgres(cluster); });

  it('prepara sin escribir y registra obligación, libro y cierre juntos', async () => {
    const m = await member(); const id = await closure([charge(m)]);
    const before = await state(m, id); const p = await preview(id);
    expect(p).toMatchObject({ canPromote: true, amount: 70000, chargeCount: 1 });
    expect(await state(m, id)).toEqual(before);
    const result = await promote(id, p.revision);
    expect(result).toMatchObject({ applied: true, alreadyProcessed: false, period: { status: 'processed', amount: 70000 } });
    expect(await state(m, id)).toMatchObject({ balance: 70000, entries: 70000, open: 70000, pending: 70000,
      entryCount: 1, lineCount: 1, collected: 0, payments: 0, imputations: 0 });
  });

  it('dos clientes reclaman el mismo cierre y sólo uno lo imputa', async () => {
    const m = await member(); const id = await closure([charge(m)]); const p = await preview(id);
    const a = await cluster.pool.connect(); const b = await cluster.pool.connect();
    let results;
    try { results = await Promise.all([promote(id, p.revision, a), promote(id, p.revision, b)]); }
    finally { a.release(); b.release(); }
    expect(results.filter(r => r.applied)).toHaveLength(1);
    expect(results.filter(r => r.alreadyProcessed)).toHaveLength(1);
    expect(await state(m, id)).toMatchObject({ balance: 70000, entryCount: 1, lineCount: 1 });
  });

  it('un fallo del auxiliar revierte el asiento, el período y el cierre', async () => {
    const m = await member(); const id = await closure([charge(m)]); const p = await preview(id);
    await query(`create function fixture_reject_fee() returns trigger language plpgsql as $$begin
      raise exception 'Fallo auxiliar de prueba';end$$;
      create trigger fixture_reject_fee before insert on fee_ledger_lines for each row execute function fixture_reject_fee()`);
    try { await expect(promote(id, p.revision)).rejects.toThrow('Fallo auxiliar de prueba'); }
    finally { await query('drop trigger fixture_reject_fee on fee_ledger_lines;drop function fixture_reject_fee()'); }
    expect(await state(m, id)).toMatchObject({ balance: 0, entries: 0, open: 0, pending: 0, entryCount: 0, lineCount: 0,
      period: { status: 'pending' } });
  });

  it('un cambio financiero posterior a la vista previa obliga a revisar otra vez', async () => {
    const m = await member(); const id = await closure([charge(m)]); const p = await preview(id);
    await query("insert into member_payments(member_id,amount,paid_at,method,idempotency_key,meta) values($1,70000,'2026-12-11','efectivo','cobro:concurrent-fixture','{}')", [m.id]);
    const before = await state(m, id);
    await expect(promote(id, p.revision)).rejects.toThrow(/cambió desde la revisión/);
    expect(await state(m, id)).toEqual(before);
  });

  it.each([
    [{ duesCoveredThrough: '2026-12' }, 'covered'],
    [{ socialBillingExcluded: true }, 'social_excluded'],
    [{ familyPrincipalNumber: 'OTHER-HOLDER' }, 'dependent'],
    [{ syntheticDuesExempt: true }, 'exempt'],
  ])('omite meses cubiertos, exclusiones y dependientes sin perder su saldo fresco (%s)', async (meta, reason) => {
    const m = await member({ meta }); const id = await closure([charge(m)]); const p = await preview(id);
    expect(p).toMatchObject({ amount: 0, chargeCount: 0 });
    expect(p.skipped).toContainEqual(expect.objectContaining({ memberNumber: m.number, reason }));
    const result = await promote(id, p.revision);
    expect(result.balances).toContainEqual(expect.objectContaining({ memberDbId: m.id, outstandingBalance: 0 }));
    expect(result.period.pack.requestedCharges).toHaveLength(1);
    expect(result.period.pack.charges).toEqual([]);
    expect(await state(m, id)).toMatchObject({ balance: 0, entryCount: 0, lineCount: 0, open: 0 });
  });

  it('el cron activa el remanente fijo del calendario sin fabricar un pago ni un actor', async () => {
    const m = await member({ plan: [installment(40000)] }); const id = await closure([charge(m)]);
    await query("select set_config('fixture.jwt_role','service_role',false)");
    let result;
    try { const p = await preview(id); expect(p.amount).toBe(40000); result = await promote(id, p.revision); }
    finally { await query("select set_config('fixture.jwt_role','',false)"); }
    expect(await state(m, id)).toMatchObject({ balance: 40000, open: 40000, pending: 40000, payments: 0,
      agreement: { original_amount: 40000, remaining_amount: 40000, paid_amount: 0, authorized_by: null } });
    expect(result.balances[0].meta.frozenDuesAgreement.remaining_amount).toBe(40000);
    const quote = (await query('select app_private.caja_social_period_quote($1,$2) q,cobro_period_surcharge_open($1,$2,0,40000,club_today())::float8 surcharge', [m.id, due])).rows[0];
    expect(quote.q).toMatchObject({ capital: 40000, repriced: false }); expect(quote.surcharge).toBe(0);
    expect((await query('select installments from member_payment_plans where member_id=$1', [m.id])).rows[0].installments[0].paid).toBe(0);
    await collect(m, 40000);
    const again = await promote(id, 'stale-revision-is-ignored-only-when-processed');
    expect(again).toMatchObject({ applied: false, alreadyProcessed: true });
    expect(again.balances[0].outstandingBalance).toBe(0);
    expect(await state(m, id)).toMatchObject({ balance: 0, payments: 1, agreement: { remaining_amount: 0, paid_amount: 40000 } });
  });

  it('activa un plan con tenis y mantiene el acuerdo social separado al cobrar cada concepto', async () => {
    const m = await member({ plan: [installment()] }); const id = await closure([charge(m), charge(m, 12000, 'abono_tenis')]);
    const p = await preview(id); expect(p.amount).toBe(52000); await promote(id, p.revision);
    expect(await state(m, id)).toMatchObject({ balance: 52000, open: 52000, pending: 52000, lineCount: 2,
      agreement: { original_amount: 40000, remaining_amount: 40000, paid_amount: 0 } });
    await collect(m, 40000);
    expect(await state(m, id)).toMatchObject({ balance: 12000, open: 12000, pending: 12000,
      agreement: { original_amount: 40000, remaining_amount: 0, paid_amount: 40000 } });
    await collect(m, 12000, 'abono_tenis');
    expect(await state(m, id)).toMatchObject({ balance: 0, open: 0, pending: 0, collected: 52000, payments: 2,
      agreement: { original_amount: 40000, remaining_amount: 0, paid_amount: 40000 } });
  });

  it('no vuelve a generar un mes congelado y conserva un acuerdo ya pagado al agregar el mes nuevo', async () => {
    const m = await member({ plan: [installment()] });
    const agreement = (await query("insert into member_dues_frozen_agreements(member_id,original_amount,authorized_by_label) values($1,30000,'Autorización previa de prueba') returning id", [m.id])).rows[0].id;
    await query("insert into member_dues_periods values($1,'2026-11-10',30000,0,0)", [m.id]);
    await query("insert into member_dues_frozen_periods values($1,$2,'2026-11-10',30000)", [agreement, m.id]);
    const id = await closure([charge(m)]); const p = await preview(id); await promote(id, p.revision);
    expect(await state(m, id)).toMatchObject({ balance: 40000, agreement: { id: agreement, original_amount: 70000,
      remaining_amount: 40000, paid_amount: 30000 } });
    const duplicate = await closure([charge(m)]); const again = await preview(duplicate);
    expect(again.skipped[0].reason).toBe('frozen'); await promote(duplicate, again.revision);
    expect(await state(m, duplicate)).toMatchObject({ balance: 40000, entryCount: 1, lineCount: 1 });
  });

  it('una cuenta que no concilia queda omitida de forma visible y las otras sí se procesan', async () => {
    const bad = await member({ plan: [installment()] }); const good = await member();
    await query("insert into member_dues_periods values($1,'2026-12-10',12000,10000,0)", [bad.id]);
    await query("insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,amount,pending) values($1,'fca-tennis',$2,'2026-12-01','ABONO TENIS',12000,12000)", [`bad:${bad.id}`, bad.number]);
    const id = await closure([charge(bad, 12000, 'abono_tenis'), charge(bad), charge(good)]); const p = await preview(id);
    expect(p).toMatchObject({ amount: 70000, chargeCount: 1 });
    expect(p.skipped).toContainEqual(expect.objectContaining({ memberNumber: bad.number, reason: 'needs_reconciliation' }));
    await promote(id, p.revision);
    expect(await state(bad, id)).toMatchObject({ balance: 0, entryCount: 0, open: 10000, pending: 12000, agreement: null });
    expect(await state(good, id)).toMatchObject({ balance: 70000, open: 70000, pending: 70000 });
  });

  it('no habilita RPC por auth.uid nulo y bloquea el cambio directo de estado', async () => {
    const m = await member(); const id = await closure([charge(m)]);
    await query("select set_config('fixture.anon','true',false),set_config('fixture.role','member',false)");
    try { await expect(preview(id)).rejects.toThrow('Sin permiso'); }
    finally { await query("select set_config('fixture.anon','',false),set_config('fixture.role','',false)"); }
    await query('set role authenticated');
    try { await expect(query("update fee_period_closures set status='processed' where id=$1", [id])).rejects.toThrow(/promote_fee_period_atomic/); }
    finally { await query('reset role'); }
    expect((await state(m, id)).period.status).toBe('pending');
  });

  it('el endpoint anterior conserva restituciones sin períodos y rechaza cargos mensuales sueltos', async () => {
    const m = await member();
    await rpc('apply_member_balance_deltas', [[{ memberId: m.number, amount: 10000, periods: [] }]]);
    expect(await state(m)).toMatchObject({ balance: 10000, entries: 10000, open: 0 });
    await expect(rpc('apply_member_balance_deltas', [[{ memberId: m.number, amount: 70000,
      periods: [{ dueOn: due, capital: 70000, lateBase: 70000 }] }]])).rejects.toThrow(/cargos mensuales/);
    expect(await state(m)).toMatchObject({ balance: 10000, entryCount: 1, lineCount: 0 });
  });

  it.each(['active', 'closed'])('respeta la cuota del plan ya pagada sin inventar un recibo (%s)', async status => {
    const m = await member({ plan: [installment(40000, 40000)] });
    await query('update member_payment_plans set status=$2 where member_id=$1', [m.id, status]);
    const id = await closure([charge(m)]); const p = await preview(id);
    expect(p).toMatchObject({ amount: 0, chargeCount: 0 });
    expect(p.skipped[0].reason).toBe('plan_paid');
    const result = await promote(id, p.revision);
    expect(result.period).toMatchObject({ amount: 0, lines: [], pack: { total: 0, concepts: [], charges: [] } });
    expect(await state(m, id)).toMatchObject({ balance: 0, entryCount: 0, lineCount: 0, payments: 0, imputations: 0 });
  });

  it('un pago parcial documentado en el calendario conserva paid y sólo liquida su remanente', async () => {
    const m = await member({ plan: [installment(40000, 10000)] }); const id = await closure([charge(m)]);
    const p = await preview(id); expect(p.amount).toBe(30000); await promote(id, p.revision);
    expect(await state(m, id)).toMatchObject({ balance: 30000, pending: 30000, payments: 0, collected: 0,
      agreement: { original_amount: 30000, remaining_amount: 30000, paid_amount: 0 } });
    expect((await query('select installments from member_payment_plans where member_id=$1', [m.id])).rows[0].installments[0].paid).toBe(10000);
  });

  it('mantiene intereses como concepto separado y resume sólo los cargos aceptados', async () => {
    const regular = await member(); const fixed = await member({ plan: [installment()] });
    const id = await closure([charge(regular), charge(regular, 1750, 'interes_amet'), charge(fixed), charge(fixed, 1750, 'interes_amet')]);
    const p = await preview(id); expect(p.amount).toBe(111750); const result = await promote(id, p.revision);
    expect(result.period.lines.map(row => row.holders * row.unit).reduce((a, b) => a + b, 0)).toBe(111750);
    expect(result.period.pack.concepts.map(row => row.total).reduce((a, b) => a + b, 0)).toBe(111750);
    const lines = (await query('select type_label,amount::float8 amount from fee_ledger_lines where member_number=$1 order by amount', [regular.number])).rows;
    expect(lines).toEqual([{ type_label: 'Cuota (INTERES AMET)', amount: 1750 }, { type_label: 'Cuota (SOCIO FAMILIAR)', amount: 70000 }]);
    expect(await state(regular, id)).toMatchObject({ entryCount: 1, balance: 71750, open: 71750, pending: 71750, lineCount: 2 });
    expect(await state(fixed, id)).toMatchObject({ entryCount: 1, balance: 40000, open: 40000, pending: 40000, lineCount: 1 });
  });

  it('el portal conserva la separación social con el libro oculto y no consulta acuerdos ajenos', async () => {
    const own = await member({ plan: [installment()] }); const other = await member();
    const id = await closure([charge(own), charge(own, 12000, 'abono_tenis')]);
    const p = await preview(id); await promote(id, p.revision);
    await query("update members set profile_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' where id=$1", [own.id]);
    await query(`grant usage on schema app_private to authenticated;
      grant select on member_dues_frozen_agreements,member_dues_frozen_periods,fee_ledger_lines to authenticated;
      alter table member_dues_frozen_agreements enable row level security;
      alter table member_dues_frozen_periods enable row level security;
      alter table fee_ledger_lines enable row level security;
      create policy fixture_own_agreements on member_dues_frozen_agreements for select to authenticated
        using(member_id::text=current_setting('fixture.owner',true));
      create policy fixture_own_frozen on member_dues_frozen_periods for select to authenticated
        using(member_id::text=current_setting('fixture.owner',true));`);
    await query("select set_config('fixture.role','member',false),set_config('fixture.owner',$1,false)", [own.id]);
    await query('set session authorization authenticated');
    try {
      expect((await query('select count(*)::int n from fee_ledger_lines')).rows[0].n).toBe(0);
      expect((await query('select remaining_amount::float8 amount from member_dues_frozen_agreement_balances where member_id=$1', [own.id])).rows[0].amount).toBe(40000);
      await expect(query('select app_private.frozen_social_period_open($1,$2)', [other.id, due])).rejects.toThrow(/Sin acceso/);
    } finally { await query('reset session authorization'); await query("select set_config('fixture.role','',false)"); }
    await collect(own, 40000);
    await query("select set_config('fixture.role','member',false)"); await query('set session authorization authenticated');
    try {
      expect((await query('select remaining_amount::float8 amount from member_dues_frozen_agreement_balances where member_id=$1', [own.id])).rows[0].amount).toBe(0);
    } finally { await query('reset session authorization'); await query("select set_config('fixture.role','',false)"); }
  });

  it('el resumen conserva el cálculo anterior si el desglose no concilia', async () => {
    const m = await member({ plan: [installment()] }); const id = await closure([charge(m), charge(m, 12000, 'abono_tenis')]);
    const p = await preview(id); await promote(id, p.revision);
    await query('update member_dues_periods set capital_open=51000 where member_id=$1 and due_on=$2', [m.id, due]);
    expect((await state(m, id)).agreement.remaining_amount).toBe(51000);
  });

  it('la reapertura antigua no desarma un cierre completo ni deja un acuerdo sin obligación', async () => {
    const m = await member({ plan: [installment()] }); const id = await closure([charge(m)]);
    const p = await preview(id); await promote(id, p.revision);
    const before = await state(m, id);
    const accounts = (await query('select id,balance from fee_ledger_accounts order by id')).rows;
    await query("select set_config('fixture.role','superadmin',false)");
    try { await expect(rpc('reopen_fee_period', [id, 'Revisión de prueba autorizada'])).rejects.toThrow(/Usá Corregir deuda/); }
    finally { await query("select set_config('fixture.role','',false)"); }
    expect(await state(m, id)).toEqual(before);
    expect((await query('select id,balance from fee_ledger_accounts order by id')).rows).toEqual(accounts);
  });

  it.each(['pending', 'processed'])('conserva la reapertura anterior para cierres sin promoción completa (%s)', async status => {
    const id = await closure([]);
    if (status === 'processed') await query("update fee_period_closures set status='processed' where id=$1", [id]);
    await query("select set_config('fixture.role','superadmin',false)");
    try { expect(await rpc('reopen_fee_period', [id, 'Revisión de prueba autorizada'])).toMatchObject({ period: { status: 'draft' } }); }
    finally { await query("select set_config('fixture.role','',false)"); }
  });
});
