/** PostgreSQL local con identidades ficticias 93000+ y los triggers productivos.
 * La propuesta no escribe; la confirmación prueba saldo, fuentes e idempotencia.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const id = n => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;
const actor = id(9999);
const numberOf = n => String(93000 + n);
let db;
let client;
let sequence = 0;
const query = (sql, values) => client.query(sql, values);
const cents = value => Math.round(Number(value) * 100);

async function isolated(sql, values) {
  await query('savepoint update_call');
  try {
    const result = await query(sql, values);
    await query('release savepoint update_call');
    return result;
  } catch (error) {
    await query('rollback to savepoint update_call');
    await query('release savepoint update_call');
    throw error;
  }
}

async function rpc(name, arg) {
  return (await isolated(`select public.${name}($1) result`, [typeof arg === 'object' ? JSON.stringify(arg) : arg])).rows[0].result;
}

async function seed(n, amount, { tier = 'socio_familiar', meta = {} } = {}) {
  const member = id(n);
  await query('insert into members(id,member_number,full_name,status,tier,outstanding_balance,meta) values($1,$2,$3,\'inactive\',$4,0,$5)',
    [member, numberOf(n), `Actualización ficticia ${numberOf(n)}`, tier, meta]);
  if (amount !== 0) {
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope,created_at) values($1,$2,'opening',$3,'cuota_social','2026-11-03T12:00:00Z')",
      [member, amount, `opening:${member}`]);
  }
  await query('update members set updated_at=now() where id=$1', [member]);
  return member;
}

async function month(member, period, { capital = 60000, pending = capital, surcharge = 0, surchargePending = surcharge, withObligation = true } = {}) {
  const number = (await query('select member_number from members where id=$1', [member])).rows[0].member_number;
  const dueOn = `${period}-10`;
  if (withObligation) {
    await query('insert into member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,$2,$3,$4,$4)',
      [member, dueOn, capital, pending]);
  }
  const ledgerId = `update-fixture:${number}:${period}`;
  await query("insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,description,amount,collected,pending) values($1,'fixture-social',$2,$3,'CUOTA SOCIAL','Cuota social documentada',$4,$5,$6)",
    [ledgerId, number, dueOn, capital, capital - pending, pending]);
  if (surcharge > 0) {
    await query("insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,description,amount,collected,pending) values($1,'fixture-social',$2,$3,'RECARGO SOCIAL','Recargo de cuota social del mismo mes',$4,$5,$6)",
      [`${ledgerId}:surcharge`, number, dueOn, surcharge, surcharge - surchargePending, surchargePending]);
  }
  return ledgerId;
}

async function history(member, rows, { capital = rows.reduce((sum, row) => sum + row.capital, 0), surcharge = 0, credits = 0, flags = [], klass = 'A' } = {}) {
  const number = (await query('select member_number from members where id=$1', [member])).rows[0].member_number;
  await query(`insert into inactive_debt_plan(member_id,member_number,klass,month_count,original_capital,original_surcharge,
      credits_applied,simulated_capital,simulated_total,periods,flags,built_at)
    values($1,$2,$3,$4,$5,$6,$7,$5,$5::numeric+$6::numeric,$8,$9,'2026-12-01T12:00:00Z')`,
  [member, number, klass, rows.length, capital, surcharge, credits, JSON.stringify(rows), flags]);
}

const historicalMonth = (period, capital = 60000) => ({ period, capital, surcharge: 0, lineKind: 'monthly', blocked: false, complete: true, evidence: 'deudas-mes' });
const rowsOf = preview => preview.update.rows.filter(row => row.status !== 'unallocated');

function assertQuote(preview) {
  const { update } = preview;
  let capital = 0;
  let surcharge = 0;
  let adjustment = 0;
  let unallocated = 0;
  const months = new Set();
  for (const row of update.rows) {
    expect(cents(row.originalTotal)).toBe(cents(row.originalCapital) + cents(row.originalSurcharge));
    expect(cents(row.total)).toBe(cents(row.capital) + cents(row.surcharge));
    expect(cents(row.adjustment)).toBe(cents(row.total) - cents(row.originalTotal));
    if (row.status === 'unallocated') {
      expect(row.period).toBeNull();
      expect(row.dueOn).toBeNull();
      expect(row.adjustment).toBe(0);
      unallocated += cents(row.total);
    } else {
      expect(months.has(row.period)).toBe(false);
      months.add(row.period);
      capital += cents(row.capital);
      surcharge += cents(row.surcharge);
      adjustment += cents(row.adjustment);
    }
  }
  expect(cents(update.capitalTotal)).toBe(capital);
  expect(cents(update.surchargeTotal)).toBe(surcharge);
  expect(cents(update.unallocatedBalance)).toBe(unallocated);
  expect(cents(update.adjustment)).toBe(adjustment);
  expect(cents(update.balanceAfter)).toBe(cents(preview.balance) + adjustment);
  expect(cents(update.balanceAfter)).toBe(capital + surcharge + unallocated - cents(update.creditsPreserved));
}

function confirmation(preview, { payment = false } = {}) {
  const amount = preview.update.balanceAfter;
  return {
    memberId: preview.member.id, requestId: `fixture-update-${++sequence}`, snapshot: preview.snapshot,
    expectedBalance: preview.balance, householdIds: [preview.member.id], updateDebt: true,
    discount: { amount: 0, reason: '' }, resolution: payment ? 'pay' : 'plan',
    payment: payment ? { method: 'efectivo', amount, verified: true, reference: '' } : null,
    plan: payment ? null : { installments: [{ dueOn: '2027-02-20', amount }],
      documentReference: 'Convenio ficticio de actualización', conditions: 'Capital y recargo documentados, sin interés adicional' },
    reason: 'Reincorporación ficticia autorizada',
  };
}

async function books(member) {
  return (await query(`select public.member_dues_balance($1)::float balance,
    (select count(*)::int from member_dues_entries where member_id=$1) entries,
    (select count(*)::int from member_payments where member_id=$1) payments,
    (select count(*)::int from inactive_reinstatement_runs where member_id=$1) runs,
    (select count(*)::int from inactive_reinstatement_periods where member_id=$1) periods,
    (select count(*)::int from app_private.reinstatement_update_runs where member_id=$1) update_runs,
    (select count(*)::int from app_private.reinstatement_update_months where member_id=$1) update_months,
    (select count(*)::int from member_dues_periods where member_id=$1) obligations,
    (select count(*)::int from fee_ledger_lines where member_number=(select member_number from members where id=$1)) lines`, [member])).rows[0];
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'reinstatement-update', poolMax: 2,
    clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='] } });
  client = await db.pool.connect();
  await query('create extension if not exists pgcrypto');
  await query(read('./fixtures/familyReinstatementSchema.sql'));
  await query(`
    insert into chart_of_accounts(code,name,account_type) values
      ('1.1.01','Caja General','asset'),('1.1.03','Banco Macro','asset'),('1.1.08','Mercado Pago','asset'),
      ('1.1.09','Tarjetas a cobrar','asset'),('4.1.01','Cuotas Sociales','income');
    insert into fiscal_periods(name,year,starts_on,ends_on) values('Ejercicio ficticio',2026,'2026-01-01','2027-12-31');
    insert into app_settings(key,value) values('member_tiers','[
      {"id":"socio_familiar","name":"SOCIO FAMILIAR","monthlyDues":70000,"isActive":true},
      {"id":"grupo_familiar_familiar","name":"GRUPO FAMILIAR","monthlyDues":0,"isActive":true},
      {"id":"socio_individual","name":"SOCIO INDIVIDUAL","monthlyDues":40000,"isActive":true}]');
    create function app_private.social_recovery_tracked(meta jsonb) returns boolean language sql stable as $$select meta ?| array['socialBillingExcluded','socialBillingResumeFrom']$$;
    create function app_private.social_recovery_approved_conflict(jsonb,text,jsonb,uuid) returns boolean language sql stable as $$select false$$;
    create function public.portal_identity_block_reason(uuid,text,text,uuid) returns text language sql stable as $$select null::text$$;
    create table public.mp_dues_void_reviews(payment_id uuid primary key,intent_id uuid not null unique,member_number text not null,
      provider_payment_id text,amount numeric not null,reason text not null,requested_by uuid not null,
      requested_at timestamptz not null default now(),resolved_at timestamptz);
  `);
  await query(read('./fixtures/familyReinstatementProductionFunctions.sql'));
  await query(read('./fixtures/familyReinstatementProductionTriggers.sql'));
  await query(read('../../../supabase/migrations/20261209144714_reincorporacion_familiar_atomica.sql'));
  const migration = read('../../../supabase/migrations/20261209153754_reincorporacion_actualizacion_70000_por_mes.sql');
  if (!migration.trim()) throw new Error('La migración de actualización todavía está vacía.');
  await query(migration);
  await query(migration);
  const categoryMigration = read('../../../supabase/migrations/20261209161928_reincorporacion_categorias_familiares_verificadas.sql');
  await query(categoryMigration);
  await query(categoryMigration);
  const generalMigration = read('../../../supabase/migrations/20261209171100_reincorporacion_todos_los_grupos.sql');
  await query(generalMigration);
  await query(generalMigration);
  const lilaMigration = read('../../../supabase/migrations/20261210120000_reincorporacion_meses_lila_criterio_10617.sql');
  await query(lilaMigration);
  await query(lilaMigration);
  await query('create table public.dues_period_adjustments(member_id uuid,due_on date,action text,voided_at timestamptz)');
  await query(read('../../../supabase/migrations/20261209230552_reincorporacion_administrativa_con_deuda.sql'));
  const manualMigration=read('../../../supabase/migrations/20261210160000_reincorporacion_agregar_cuotas_manuales.sql');
  await query(manualMigration);
  await query(manualMigration);
  const limitsMigration=read('../../../supabase/migrations/20261210170000_reincorporacion_limites_meses_cotizacion.sql');
  await query(limitsMigration);
  await query(limitsMigration);
  const agreementMonthsMigration=read('../../../supabase/migrations/20261210180000_reincorporacion_meses_baja_por_acuerdo.sql');
  await query(agreementMonthsMigration);
  await query(agreementMonthsMigration);
}, 180000);

beforeEach(async () => {
  await query('begin');
  await query("select set_config('test.role','admin',true),set_config('test.uid',$1,true),set_config('test.today','2026-12-09',true)", [actor]);
});
afterEach(async () => { if (client) await query('rollback'); });
afterAll(async () => { client?.release(); if (db) await stopEmbeddedPostgres(db); }, 180000);

describe('actualización por mes exclusiva de reincorporación', () => {
  it.each([
    ['2026-09', 0, 70000, 10000],
    ['2026-10', 6000, 77000, 11000],
    ['2026-11', 6000, 77000, 11000],
  ])('%s respeta capital y recargo del mismo mes sin duplicarlo', async (period, previousSurcharge, expected, delta) => {
    const member = await seed(100, 60000 + previousSurcharge);
    await month(member, period, { surcharge: previousSurcharge });
    const before = await books(member);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, balanceAfter: expected, adjustment: delta, capitalTotal: 70000, surchargeTotal: expected - 70000 });
    expect(rowsOf(preview)).toEqual([expect.objectContaining({ period, status: 'full', originalCapital: 60000,
      originalSurcharge: previousSurcharge, originalTotal: 60000 + previousSurcharge, capital: 70000, total: expected, adjustment: delta })]);
    assertQuote(preview);
    expect(await books(member)).toEqual(before);
  });

  it.each([['2026-12-09', 70000], ['2026-12-10', 70000], ['2026-12-11', 77000]])('diciembre liquidado al %s propone %i', async (day, expected) => {
    await query("select set_config('test.today',$1,true)", [day]);
    const member = await seed(200, 60000);
    await month(member, '2026-12');
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, balanceAfter: expected });
    expect(rowsOf(preview)[0]).toMatchObject({ period: '2026-12', capital: 70000, surcharge: expected - 70000 });
    assertQuote(preview);
  });

  it('el cambio del día 10 al 11 invalida la revisión antes de cobrar', async () => {
    await query("select set_config('test.today','2026-12-10',true)");
    const member = await seed(300, 60000);
    await month(member, '2026-12');
    const old = await rpc('preparar_reincorporacion_familiar', member);
    const request = confirmation(old, { payment: true });
    await query("select set_config('test.today','2026-12-11',true)");
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toMatchObject({ code: '40001' });
    expect(await books(member)).toMatchObject({ balance: 60000, entries: 1, payments: 0, runs: 0 });
    const fresh = await rpc('preparar_reincorporacion_familiar', member);
    expect(fresh.snapshot).not.toBe(old.snapshot);
    expect(fresh.update.balanceAfter).toBe(77000);
  });

  it('un mensual pagado no reaparece aunque siga en el antecedente histórico', async () => {
    const member = await seed(400, 60000);
    await month(member, '2026-09', { pending: 0 });
    await month(member, '2026-11');
    await history(member, [historicalMonth('2026-09'), historicalMonth('2026-11')]);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update.balanceAfter).toBe(77000);
    expect(rowsOf(preview).filter(row => row.total > 0).map(row => row.period)).toEqual(['2026-11']);
    expect(preview.update.periods).not.toContain('2026-09');
    assertQuote(preview);
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect((await query("select capital_open::float amount from member_dues_periods where member_id=$1 and due_on='2026-09-10'", [member])).rows[0].amount).toBe(0);
  });

  it('el remanente parcial queda en 40000 y el otro mes completo sí se actualiza', async () => {
    const member = await seed(500, 100000);
    await month(member, '2026-09');
    await month(member, '2026-11', { pending: 40000 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, balanceAfter: 110000, adjustment: 10000 });
    expect(rowsOf(preview).find(row => row.period === '2026-11')).toMatchObject({ status: 'partial', originalTotal: 40000, capital: 40000, surcharge: 0, total: 40000, adjustment: 0 });
    assertQuote(preview);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect(result.balanceAfter).toBe(110000);
    expect((await query("select capital_open::float amount from member_dues_periods where member_id=$1 and due_on='2026-11-10'", [member])).rows[0].amount).toBe(40000);
  });

  it('conserva el crédito ya registrado y no descuenta credits_applied otra vez', async () => {
    const member = await seed(600, 120000);
    await month(member, '2026-09');
    await month(member, '2026-11');
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope,created_at) values($1,-10000,'credit','fixture-credit-93600','cuota_social','2026-11-04T12:00:00Z')", [member]);
    await query('update members set updated_at=now() where id=$1', [member]);
    await history(member, [historicalMonth('2026-09'), historicalMonth('2026-11')], { credits: 10000 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, capitalTotal: 140000, surchargeTotal: 7000, creditsPreserved: 10000, balanceAfter: 137000, adjustment: 27000 });
    assertQuote(preview);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect(result.balanceAfter).toBe(137000);
    expect((await query("select amount::float from member_dues_entries where source='fixture-credit-93600'")).rows).toEqual([{ amount: -10000 }]);
  });

  it('reduce el mes entero de 80000 a 70000 y conserva el recibo y lo cobrado de otro mes parcial', async () => {
    const member = await seed(650, 140000);
    const fullId = await month(member, '2026-09', { capital: 80000 });
    const partialId = await month(member, '2026-11', { pending: 40000 });
    // Antecedente real en recibos y libro: la asignación histórica ya está documentada.
    await query("update members set status='active' where id=$1", [member]);
    const payment = (await query(`insert into member_payments(member_id,amount,paid_at,method,concept,period_label,receipt_number,idempotency_key,meta)
      values($1,20000,'2026-11-10','efectivo','Cuota social parcial','2026-11','FICTICIO-93650','cobro:fixture-prior-93650',
        '{"chargeScope":"cuota_social","status":"paid"}') returning id`, [member])).rows[0].id;
    await query("insert into dues_imputations(payment_id,member_id,due_on,capital,capital_open,kind) values($1,$2,'2026-11-10',20000,40000,'payment')", [payment, member]);
    await query("update members set status='inactive' where id=$1", [member]);
    const receipt = (await query('select to_jsonb(p) data from member_payments p where id=$1', [payment])).rows[0].data;
    const imputation = (await query('select to_jsonb(i) data from dues_imputations i where payment_id=$1', [payment])).rows[0].data;
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.balance).toBe(120000);
    expect(preview.update).toMatchObject({ available: true, adjustment: -10000, balanceAfter: 110000 });
    expect(rowsOf(preview).find(row => row.period === '2026-09')).toMatchObject({ status: 'full', originalTotal: 80000, total: 70000, adjustment: -10000 });
    expect(rowsOf(preview).find(row => row.period === '2026-11')).toMatchObject({ status: 'partial', originalTotal: 40000, total: 40000, adjustment: 0 });
    assertQuote(preview);
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect((await books(member)).balance).toBe(110000);
    expect((await query('select to_jsonb(p) data from member_payments p where id=$1', [payment])).rows[0].data).toEqual(receipt);
    expect((await query('select to_jsonb(i) data from dues_imputations i where payment_id=$1', [payment])).rows[0].data).toEqual(imputation);
    expect((await query('select amount::float amount,collected::float collected,pending::float pending from fee_ledger_lines where id=$1', [partialId])).rows[0]).toEqual({ amount: 60000, collected: 20000, pending: 40000 });
    expect((await query('select amount::float amount,collected::float collected from fee_ledger_lines where id=$1', [fullId])).rows[0]).toEqual({ amount: 80000, collected: 0 });
  });

  it('un recargo ya cobrado conserva el mes como parcial y no se vuelve a agregar', async () => {
    const member = await seed(660, 120000);
    await month(member, '2026-09');
    const originalId = await month(member, '2026-11', { surcharge: 7000, surchargePending: 0 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, adjustment: 10000, balanceAfter: 130000 });
    expect(rowsOf(preview).find(row => row.period === '2026-11')).toMatchObject({ status: 'partial', originalCapital: 60000,
      originalSurcharge: 0, capital: 60000, surcharge: 0, total: 60000, adjustment: 0 });
    assertQuote(preview);
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect((await query('select amount::float amount,collected::float collected,pending::float pending from fee_ledger_lines where id=$1', [`${originalId}:surcharge`])).rows[0]).toEqual({ amount: 7000, collected: 7000, pending: 0 });
  });

  it('desmarcar la actualización no permite cobrar dejando un crédito sin reflejar en los meses', async () => {
    const member = await seed(670, 120000);
    await month(member, '2026-09');
    await month(member, '2026-11');
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,-10000,'credit','fixture-credit-93670','cuota_social')", [member]);
    await query('update members set updated_at=now() where id=$1', [member]);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, creditsPreserved: 10000 });
    const request = confirmation(preview, { payment: true });
    request.updateDebt = false;
    request.payment.amount = preview.balance;
    const before = await books(member);
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toMatchObject({ code: '22023' });
    expect(await books(member)).toEqual(before);
    expect((await query('select sum(capital_open)::float pending from member_dues_periods where member_id=$1', [member])).rows[0].pending).toBe(120000);
    expect((await query('select sum(pending)::float pending from fee_ledger_lines where member_number=$1', [numberOf(670)])).rows[0].pending).toBe(120000);
    expect((await query('select status from members where id=$1', [member])).rows[0].status).toBe('inactive');
    expect((await query('select count(*)::int n from journal_entries')).rows[0].n).toBe(0);
  });

  it('actualización, crédito existente y descuento dejan fuentes y plan por el saldo exacto', async () => {
    await query("select set_config('test.role','superadmin',true)");
    const member = await seed(680, 120000);
    await month(member, '2026-09');
    await month(member, '2026-11');
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,-10000,'credit','fixture-credit-93680','cuota_social')", [member]);
    await query('update members set updated_at=now() where id=$1', [member]);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview).toMatchObject({ canDiscount: true, balance: 110000, update: { balanceAfter: 137000, creditsPreserved: 10000 } });
    const request = confirmation(preview);
    request.discount = { amount: 7000, reason: 'Bonificación autorizada por acta ficticia' };
    request.plan.installments[0].amount = 130000;
    const result = await rpc('confirmar_reincorporacion_familiar', request);
    expect(result).toMatchObject({ balanceBefore: 110000, balanceAfter: 130000, discount: 7000, payment: null,
      plan: { status: 'active', originalAmount: 130000, outstandingAmount: 130000, remainingFinanced: 130000 } });
    expect(await books(member)).toMatchObject({ balance: 130000, payments: 0, update_runs: 1 });
    expect((await query('select sum(pending)::float pending from fee_ledger_lines where member_number=$1', [numberOf(680)])).rows[0].pending).toBe(130000);
    const sourceCapital = (await query("select sum(pending)::float pending from fee_ledger_lines l where member_number=$1 and app_private.reinstatement_update_ledger_kind(l)='capital'", [numberOf(680)])).rows[0].pending;
    expect((await query('select sum(capital_open)::float pending from member_dues_periods where member_id=$1', [member])).rows[0].pending).toBe(sourceCapital);
    expect((await query("select amount::float from member_dues_entries where source='fixture-credit-93680'")).rows).toEqual([{ amount: -10000 }]);
    expect((await query("select sum(amount)::float amount from member_dues_entries where member_id=$1 and kind='regularizacion_administrativa'", [member])).rows[0].amount).toBe(-7000);
    const installment = result.plan.installments[0];
    const paid = await rpc('cobrar_cuota_plan_reincorporacion', { memberId: member, planId: result.plan.id, installmentId: installment.id,
      requestId: 'fixture-collect-discount-93680', expectedPending: installment.pending,
      payment: { method: 'efectivo', amount: 130000, verified: true, reference: '' } });
    expect(paid).toMatchObject({ balanceAfter: 0, payment: { amount: 130000 }, plan: { status: 'paid', remainingFinanced: 0 } });
    expect((await query('select sum(capital_open)::float pending from member_dues_periods where member_id=$1', [member])).rows[0].pending).toBe(0);
    expect((await query('select sum(pending)::float pending from fee_ledger_lines where member_number=$1', [numberOf(680)])).rows[0].pending).toBe(0);
  });

  it('reconstruye los meses de LILA hasta la baja: el mes acumulado es una cuota y los recargos históricos no se suman', async () => {
    const member = await seed(700, 500000, { tier: 'socio_individual', meta: { bajaFecha: '2026-09-22' } });
    await month(member, '2026-01', { capital: 50000, pending: 0, withObligation: false });
    const months = ['2026-02', '2026-03', '2026-04', '2026-06', '2026-07', '2026-08', '2026-09'];
    const source = months.map((period, index) => ({ ...historicalMonth(period, index < 3 ? 50000 : 60000), blocked: true, complete: false }));
    source.push({ period: '2026-05', capital: 90000, lineKind: 'accumulated', blocked: true, complete: false, evidence: 'deudas-mes' });
    await history(member, source, { capital: 480000, surcharge: 20000, flags: ['accumulated', 'contradictory_category'], klass: 'B' });
    const before = await books(member);
    const catalog = (await query("select value from app_settings where key='member_tiers'")).rows[0].value;
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    const rebuilt = [...months, '2026-05'].sort();
    expect(preview.update).toMatchObject({ available: true, policy: 'reinstatement_70000_oct2026_lila', capitalTotal: 560000, surchargeTotal: 0, unallocatedBalance: 0, creditsPreserved: 0, balanceAfter: 560000, adjustment: 60000 });
    expect(rowsOf(preview).filter(row => row.total > 0).map(row => row.period)).toEqual(rebuilt);
    expect(preview.update.periods).toEqual(rebuilt);
    assertQuote(preview);
    expect(await books(member)).toEqual(before);
    const request = confirmation(preview);
    const result = await rpc('confirmar_reincorporacion_familiar', request);
    expect(result.balanceAfter).toBe(560000);
    expect(result.payment).toBeNull();
    expect((await query("select to_char(due_on,'YYYY-MM') period from member_dues_periods where member_id=$1 and capital_open>0 order by due_on", [member])).rows.map(row => row.period)).toEqual(rebuilt);
    expect((await query('select tier from members where id=$1', [member])).rows[0].tier).toBe('socio_individual');
    expect((await query("select value from app_settings where key='member_tiers'")).rows[0].value).toEqual(catalog);
    expect((await query('select original_capital::float capital,original_surcharge::float surcharge,periods from inactive_debt_plan where member_id=$1', [member])).rows[0]).toEqual({ capital: 480000, surcharge: 20000, periods: source });
    const afterUpdate = await books(member);
    expect((await rpc('confirmar_reincorporacion_familiar', request)).alreadyApplied).toBe(true);
    expect(await books(member)).toEqual(afterUpdate);
    const installment = result.plan.installments[0];
    const collect = { memberId: member, planId: result.plan.id, installmentId: installment.id,
      requestId: 'fixture-collect-materialized-93700', expectedPending: installment.pending,
      payment: { method: 'efectivo', amount: 560000, verified: true, reference: '' } };
    const paid = await rpc('cobrar_cuota_plan_reincorporacion', collect);
    expect(paid).toMatchObject({ balanceAfter: 0, payment: { amount: 560000 }, plan: { status: 'paid', outstandingAmount: 0, remainingFinanced: 0 } });
    expect((await query('select sum(capital_open)::float pending from member_dues_periods where member_id=$1', [member])).rows[0].pending).toBe(0);
    expect((await query('select sum(pending)::float pending from fee_ledger_lines where member_number=$1', [numberOf(700)])).rows[0].pending).toBe(0);
    expect((await query('select amount::float amount,collected::float collected,pending::float pending from fee_ledger_lines where id=$1', [`update-fixture:${numberOf(700)}:2026-01`])).rows[0]).toEqual({ amount: 50000, collected: 50000, pending: 0 });
    const afterPayment = await books(member);
    expect(afterPayment).toMatchObject({ balance: 0, payments: 1, update_runs: 1, update_months: 8, obligations: 8 });
    expect((await rpc('cobrar_cuota_plan_reincorporacion', collect)).alreadyApplied).toBe(true);
    expect(await books(member)).toEqual(afterPayment);
  });

  it('la tarifa especial no cambia la categoría individual ni el catálogo de cuotas normales', async () => {
    const member = await seed(800, 40000, { tier: 'socio_individual' });
    const ledgerId = await month(member, '2026-09', { capital: 40000 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, balanceAfter: 70000, adjustment: 30000 });
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect((await query('select tier from members where id=$1', [member])).rows[0].tier).toBe('socio_individual');
    expect((await query("select (t->>'monthlyDues')::int dues from app_settings s cross join lateral jsonb_array_elements(s.value)t where s.key='member_tiers' and t->>'id'='socio_individual'")).rows[0].dues).toBe(40000);
    expect((await query('select amount::float from fee_ledger_lines where id=$1', [ledgerId])).rows[0].amount).toBe(40000);
  });

  it('confirma actualización y cobro una vez y conserva los importes históricos', async () => {
    const member = await seed(900, 66000);
    const originalId = await month(member, '2026-11', { surcharge: 6000 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    const request = confirmation(preview, { payment: true });
    const first = await rpc('confirmar_reincorporacion_familiar', request);
    expect(first).toMatchObject({ balanceBefore: 66000, balanceAfter: 0, payment: { amount: 77000 }, plan: null, operational: true });
    const after = await books(member);
    expect(after).toMatchObject({ balance: 0, payments: 1, update_runs: 1, update_months: 1 });
    expect((await rpc('confirmar_reincorporacion_familiar', request)).alreadyApplied).toBe(true);
    expect(await books(member)).toEqual(after);
    await expect(rpc('confirmar_reincorporacion_familiar', { ...request, reason: 'Otra autorización ficticia' })).rejects.toMatchObject({ code: '23505' });
    expect((await query('select id,amount::float amount,pending::float pending from fee_ledger_lines where id=any($1) order by id', [[originalId, `${originalId}:surcharge`]])).rows).toEqual([
      { id: originalId, amount: 60000, pending: 0 }, { id: `${originalId}:surcharge`, amount: 6000, pending: 0 },
    ]);
    expect((await query("select j.id from journal_entries j join journal_lines l on l.journal_entry_id=j.id where j.status='posted' group by j.id having sum(l.debit)<>sum(l.credit) or sum(l.debit)<=0")).rows).toEqual([]);
  });

  it('un pago insuficiente revierte el ajuste, las fuentes, el recibo y la activación', async () => {
    const member = await seed(950, 66000);
    const originalId = await month(member, '2026-11', { surcharge: 6000 });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    const request = confirmation(preview, { payment: true });
    request.payment.amount = 66000;
    const before = await books(member);
    const sources = (await query('select to_jsonb(l) data from fee_ledger_lines l where id=any($1) order by id', [[originalId, `${originalId}:surcharge`]])).rows;
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toThrow();
    expect(await books(member)).toEqual(before);
    expect((await query('select to_jsonb(l) data from fee_ledger_lines l where id=any($1) order by id', [[originalId, `${originalId}:surcharge`]])).rows).toEqual(sources);
    expect((await query('select status from members where id=$1', [member])).rows[0].status).toBe('inactive');
    expect((await query('select count(*)::int n from app_private.reinstatement_cases where member_id=$1', [member])).rows[0].n).toBe(0);
    expect((await query('select count(*)::int n from journal_entries')).rows[0].n).toBe(0);
    request.payment.amount = 77000;
    expect(await rpc('confirmar_reincorporacion_familiar', request)).toMatchObject({ balanceAfter: 0, payment: { amount: 77000 } });
    expect(await books(member)).toMatchObject({ update_runs: 1, update_months: 1, payments: 1 });
  });

  it.each(['non_social', 'after_baja'])('no materializa un antecedente con riesgo %s mediante la excepción de categoría', async flag => {
    const member = await seed(1000, 60000, { tier: 'socio_individual', meta: { bajaFecha: '2026-09-22' } });
    await history(member, [{ ...historicalMonth('2026-08'), blocked: true, complete: false }], { flags: ['contradictory_category', flag], klass: 'B' });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update.available).toBe(false);
    expect(await books(member)).toMatchObject({ balance: 60000, entries: 1, obligations: 0, lines: 0 });
  });

  it('un saldo cero no se reabre desde el histórico y no fabrica una cuota futura', async () => {
    const member = await seed(1100, 0, { meta: { bajaFecha: '2026-09-22' } });
    await history(member, [historicalMonth('2026-08')]);
    await query("update members set next_due_date='2027-01-10' where id=$1", [member]);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update.available).toBe(false);
    expect(preview.update.balanceAfter).toBe(0);
    expect(await books(member)).toMatchObject({ balance: 0, entries: 0, obligations: 0, lines: 0 });
  });
});

describe('reconstrucción de los meses de LILA al reincorporar (criterio del 10617)', () => {
  const lilaRows = (spec) => spec.map(([period, capital, lineKind = 'monthly']) => ({
    period, capital, lineKind, blocked: lineKind !== 'monthly', complete: lineKind === 'monthly', evidence: 'deudas-mes' }));
  const total = rows => rows.reduce((sum, row) => sum + row.capital, 0);

  it('descuenta una sola vez el saldo a favor de LILA y deja fuentes y meses por el saldo exacto', async () => {
    const rows = lilaRows([['2025-09', 41000], ['2025-10', 50000], ['2025-11', 50000], ['2026-05', 60000], ['2026-06', 186000, 'accumulated']]);
    const capital = total(rows);
    const member = await seed(1200, capital + 9000 - 35037.46, { meta: { bajaFecha: '2026-06-18' } });
    await history(member, rows, { capital, surcharge: 9000, flags: ['accumulated', 'missing_baja', 'partial_payment'], klass: 'B' });
    const before = await books(member);
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, capitalTotal: 350000, surchargeTotal: 0, unallocatedBalance: 0,
      creditsPreserved: 35037.46, balanceAfter: 314962.54 });
    expect(rowsOf(preview).map(row => [row.period, row.status, row.total])).toEqual([
      ['2025-09', 'full', 70000], ['2025-10', 'full', 70000], ['2025-11', 'full', 70000], ['2026-05', 'full', 70000], ['2026-06', 'full', 70000]]);
    expect(rowsOf(preview).at(-1)).toMatchObject({ originalSurcharge: 9000, surcharge: 0 });
    assertQuote(preview);
    expect(await books(member)).toEqual(before);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect(result.balanceAfter).toBe(314962.54);
    const open = (await query("select to_char(due_on,'YYYY-MM') period,capital_open::float open from member_dues_periods where member_id=$1 order by due_on", [member])).rows;
    expect(open).toEqual([{ period: '2025-09', open: 34962.54 }, ...['2025-10', '2025-11', '2026-05', '2026-06'].map(period => ({ period, open: 70000 }))]);
    expect((await query('select sum(pending)::float pending from fee_ledger_lines where member_number=$1', [numberOf(1200)])).rows[0].pending).toBe(314962.54);
    expect((await query('select public.member_dues_balance($1)::float b', [member])).rows[0].b).toBe(314962.54);
  });

  it('no cobra los meses posteriores a la baja, conserva el remanente parcial y suma el recargo desde octubre', async () => {
    const rows = lilaRows([['2025-04', 38999.4, 'partial'], ['2025-05', 41000], ['2026-09', 60000], ['2026-10', 60000], ['2026-11', 60000]]);
    const capital = total(rows);
    const member = await seed(1300, capital + 4000.6, { meta: { bajaFecha: '2026-10-20' } });
    await history(member, rows, { capital, surcharge: 4000.6, flags: ['partial_payment', 'contradictory_category'], klass: 'B' });
    const preview = await rpc('preparar_reincorporacion_familiar', member);
    expect(preview.update).toMatchObject({ available: true, creditsPreserved: 0, unallocatedBalance: 0,
      capitalTotal: 38999.4 + 70000 * 3, surchargeTotal: 7000, balanceAfter: 38999.4 + 70000 * 3 + 7000 });
    expect(rowsOf(preview).map(row => [row.period, row.status, row.total])).toEqual([
      ['2025-04', 'partial', 38999.4], ['2025-05', 'full', 70000], ['2026-09', 'full', 70000], ['2026-10', 'full', 77000], ['2026-11', 'excluded', 0]]);
    expect(preview.update.periods).toEqual(['2025-05', '2026-09', '2026-10']);
    assertQuote(preview);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview));
    expect(result.balanceAfter).toBe(preview.update.balanceAfter);
    expect((await query("select to_char(due_on,'YYYY-MM') period from member_dues_periods where member_id=$1 order by due_on", [member])).rows.map(row => row.period))
      .toEqual(['2025-04', '2025-05', '2026-09', '2026-10']);
  });

  it('una cuenta con movimientos posteriores en Connect sigue con la cotización anterior', async () => {
    const rows = lilaRows([['2026-07', 60000], ['2026-08', 60000, 'accumulated']]);
    const member = await seed(1400, 120000, { meta: { bajaFecha: '2026-09-01' } });
    await history(member, rows, { capital: 120000, flags: ['accumulated'], klass: 'B' });
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,-1000,'admin_adjustment','fixture-connect','cuota_social')", [member]);
    await query('update members set updated_at=now() where id=$1', [member]);
    const quote = (await query('select app_private.reinstatement_update_quote($1) q', [member])).rows[0].q;
    expect(quote.policy).toBe('reinstatement_70000_oct2026');
    expect((await query('select app_private.reinstatement_lila_rebuild_quote($1) q', [member])).rows[0].q).toBeNull();
  });

  it('un saldo mayor que LILA (otro cargo) no se reconstruye', async () => {
    const rows = lilaRows([['2026-07', 60000], ['2026-08', 60000]]);
    const member = await seed(1500, 150000);
    await history(member, rows, { capital: 120000, klass: 'B' });
    expect((await query('select app_private.reinstatement_lila_rebuild_quote($1) q', [member])).rows[0].q).toBeNull();
  });
});

describe('Cuotas agregadas en actualización de reincorporación', () => {
  const additions = [
    {period:'2026-09',capital:70000,included:0,reason:'Antecedente mensual verificado'},
    {period:'2026-10',capital:40000,included:0,reason:'Antecedente mensual verificado'},
  ];
  async function quote(member, rows=additions) {
    return (await isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify(rows)])).rows[0].result;
  }
  function manualConfirm(preview, opts) {
    return {...confirmation(preview,opts),manualAdditions:preview.update.manualAdditions,manualQuoteHash:preview.update.manualQuoteHash};
  }
  it('cotiza 70.000 y 40.000 (+4.000 de mora) sin escribir, confirma un solo pago y reintenta sin duplicar', async () => {
    const member=await seed(801,0);
    const before=await books(member);
    const preview=await quote(member);
    assertQuote(preview);
    expect(preview.update.balanceAfter).toBe(114000);
    expect(preview.update.rows.map(r=>[r.period,r.capital,r.surcharge])).toEqual([['2026-09',70000,0],['2026-10',40000,4000]]);
    expect(await books(member)).toEqual(before);
    const payload=manualConfirm(preview,{payment:true});
    const result=await rpc('confirmar_reincorporacion_familiar',payload);
    expect(result.operational).toBe(true);
    expect(result.payment.amount).toBe(114000);
    expect((await rpc('confirmar_reincorporacion_familiar',payload)).alreadyApplied).toBe(true);
    expect(await books(member)).toMatchObject({payments:1,update_runs:1,update_months:2});
  });
  it('imputa $40.000 que ya estaban incluidos y formaliza un plan por $44.000, sin doble deuda', async () => {
    const member=await seed(802,40000);
    const preview=await quote(member,[{...additions[1],included:40000}]);
    assertQuote(preview);
    expect(preview.update.balanceAfter).toBe(44000);
    expect(preview.update.adjustment).toBe(4000);
    expect(preview.update.unallocatedBalance).toBe(0);
    const result=await rpc('confirmar_reincorporacion_familiar',manualConfirm(preview));
    expect(result.plan.originalAmount).toBe(44000);
    expect(await books(member)).toMatchObject({balance:44000,payments:0,update_months:1});
  });
  it('rechaza duplicados, cuotas registradas, fechas futuras, tarifa arbitraria y meses de baja', async () => {
    const member=await seed(803,60000,{meta:{bajaFecha:'2026-09-15'}});
    await month(member,'2026-09');
    await expect(quote(member,[additions[0]])).rejects.toThrow(/ya tiene registro/);
    await expect(quote(member,[additions[1]])).rejects.toThrow(/posterior a la baja/);
    await expect(quote(member,[{...additions[0],period:'2027-01'}])).rejects.toThrow(/mes transcurrido/);
    await expect(quote(member,[{...additions[0],period:'2026-08',capital:50000}])).rejects.toThrow(/40.000 o/);
    await expect(quote(member,[{...additions[0],period:'2026-08'},{...additions[0],period:'2026-08'}])).rejects.toThrow(/ya tiene registro/);
  });
  it('no revive un mes eliminado por Administración aun sin obligación previa',async()=>{
    const member=await seed(805,0);
    await query("insert into public.dues_period_adjustments(member_id,due_on,action) values($1,'2026-09-10','remove')",[member]);
    await expect(quote(member,[additions[0]])).rejects.toThrow(/ya tiene registro/);
    expect(await books(member)).toMatchObject({balance:0,payments:0,update_runs:0});
  });
  it('rechaza una cotización alterada sin tocar la ficha',async()=>{
    const member=await seed(804,0);
    const preview=await quote(member);
    const before=await books(member);
    await expect(rpc('confirmar_reincorporacion_familiar',{...manualConfirm(preview),manualQuoteHash:'otro'})).rejects.toThrow(/cotización.*cambió/);
    expect(await books(member)).toEqual(before);
  });
});

it('entrega los límites reales de baja y cotiza el mes de regreso sin escribir la cuenta',async()=>{
  const member=await seed(806,60000,{meta:{bajaFecha:'2026-07-17'}});
  await month(member,'2026-07');
  await query("select set_config('test.today','2026-12-10',true)");
  const base=await rpc('preparar_reincorporacion_familiar',member);
  expect(base.manualMonthLimits).toEqual({today:'2026-12-10',baja:'2026-07-17'});
  const before=await books(member);
  const selected=[{period:'2026-12',capital:70000,included:0,reason:'Mes de regreso verificado'}];
  const quoted=(await isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify(selected)])).rows[0].result;
  expect(quoted.manualMonthLimits).toEqual(base.manualMonthLimits);
  expect(quoted.update.balanceAfter).toBe(140000);
  assertQuote(quoted);
  await expect(isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify([{...selected[0],period:'2026-08'}])])).rejects.toThrow(/posterior a la baja/);
  expect(await books(member)).toEqual(before);
});

it.each([[70000,784000],[40000,658000]])('admite agosto-noviembre a %i por acuerdo después de la baja de julio y confirma sin duplicar',async(rate,total)=>{
  const member=await seed(rate===70000?807:808,434000,{tier:'socio_individual',meta:{bajaFecha:'2026-07-17'}});
  const historical=['01','02','03','04','05','06','07'].map((m,i)=>({
    ...historicalMonth('2026-'+m,[50000,50000,50000,50000,100000,60000,60000][i]),
    lineKind:m==='05'?'accumulated':'monthly',blocked:true,complete:false,evidence:'deudas-mes',
  }));
  await history(member,historical,{capital:420000,surcharge:14000,flags:['accumulated','contradictory_category'],klass:'B'});
  await query("select set_config('test.today','2026-12-10',true)");
  const base=await rpc('preparar_reincorporacion_familiar',member);
  expect(base.update.balanceAfter).toBe(490000);
  expect(base.update.periods).toHaveLength(7);
  const before=await books(member);
  const additions=['08','09','10','11'].map(m=>({period:'2026-'+m,capital:rate,included:0,
    reason:'Meses acordados por Administración',afterBaja:true}));
  const quote=async selected=>(await isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify(selected)])).rows[0].result;
  // El acuerdo debe ser explícito; no basta el solo hecho de estar inactivo.
  await expect(quote([{...additions[0],afterBaja:false}])).rejects.toThrow(/posterior a la baja/);
  await expect(quote([{...additions[0],period:'2027-01'}])).rejects.toThrow(/mes transcurrido/);
  await expect(quote([...additions,additions[0]])).rejects.toThrow(/ya tiene registro/);
  const preview=await quote(additions);
  assertQuote(preview);
  expect(preview.update.balanceAfter).toBe(total);
  expect(preview.update.manualAdditions).toEqual(additions);
  expect(preview.update.rows.filter(r=>r.source==='manual').map(r=>[r.period,r.total])).toEqual(
    additions.map(a=>[a.period,a.capital+(a.period>='2026-10'?a.capital*.10:0)]));
  expect(await books(member)).toEqual(before);
  const payload={...confirmation(preview,{payment:rate===70000}),manualAdditions:preview.update.manualAdditions,
    manualQuoteHash:preview.update.manualQuoteHash};
  const result=await rpc('confirmar_reincorporacion_familiar',payload);
  expect(result.operational).toBe(true);
  if(rate===70000) {
    expect(result.payment.amount).toBe(total);
    expect(await books(member)).toMatchObject({balance:0,payments:1,update_runs:1,update_months:11});
  } else {
    expect(result.plan.originalAmount).toBe(total);
    expect(await books(member)).toMatchObject({balance:total,payments:0,update_runs:1,update_months:11});
  }
  const after=await books(member);
  expect((await rpc('confirmar_reincorporacion_familiar',payload)).alreadyApplied).toBe(true);
  expect(await books(member)).toEqual(after);
});


describe('política uniforme de reincorporación: $70.000 sin recargo', () => {
  beforeEach(async () => {
    const policy = read('../../../supabase/migrations/20261210203115_reincorporacion_cuota_uniforme_sin_recargo.sql');
    await query(policy);
    await query(policy);
    await query("select set_config('test.today','2026-12-15',true)");
  });

  it.each(['2026-09','2026-10','2026-11','2026-12'])('%s vale 70.000 aunque esté vencido y tenga mora anterior', async period => {
    const member = await seed(8800,66000);
    await month(member,period,{surcharge:6000});
    const preview=await rpc('preparar_reincorporacion_familiar',member);
    expect(preview.update).toMatchObject({available:true,balanceAfter:70000,surchargeTotal:0,adjustment:4000});
    assertQuote(preview);
    const request=confirmation(preview,{payment:true});
    expect(await rpc('confirmar_reincorporacion_familiar',request)).toMatchObject({operational:true,balanceAfter:0,payment:{amount:70000}});
    expect((await rpc('confirmar_reincorporacion_familiar',request)).alreadyApplied).toBe(true);
  });

  it('reconstruye LILA y cotiza meses adicionales con el mismo valor sin escribir', async () => {
    const member=await seed(8801,50000,{meta:{bajaFecha:'2026-09-22'}});
    await history(member,[historicalMonth('2026-09',50000)]);
    const before=await books(member);
    const additions=['10','11','12'].map(month=>({period:'2026-'+month,capital:70000,included:0,reason:'Mes autorizado de reincorporación',...(month==='12'?{}:{afterBaja:true})}));
    const preview=(await isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify(additions)])).rows[0].result;
    expect(preview.update).toMatchObject({balanceAfter:280000,surchargeTotal:0});
    expect(preview.update.rows.filter(r=>r.status==='full').every(r=>r.total===70000)).toBe(true);
    expect(await books(member)).toEqual(before);
  });

  it('la reincorporación administrativa actualiza una sola deuda y conserva el monto por período',async()=>{
    await query("select set_config('test.role','superadmin',true)");
    const member=await seed(8802,66000);
    await month(member,'2026-11',{surcharge:6000});
    const preview=await rpc('preparar_reincorporacion_familiar',member);
    const request={...confirmation(preview),resolution:'administrative',payment:null,plan:null};
    expect(await rpc('confirmar_reincorporacion_familiar',request)).toMatchObject({balanceAfter:70000,operational:true});
    expect(await books(member)).toMatchObject({balance:70000,payments:0,update_runs:1});
    expect((await query('select capital_authorized::float capital from member_dues_frozen_periods where member_id=$1',[member])).rows).toEqual([{capital:70000}]);
    expect((await rpc('confirmar_reincorporacion_familiar',request)).alreadyApplied).toBe(true);
  });

  it('activa administrativamente con meses seleccionados durante la baja a 70.000 cada uno',async()=>{
    await query("select set_config('test.role','superadmin',true)");
    const member=await seed(8805,50000,{meta:{bajaFecha:'2026-09-22'}});
    await history(member,[historicalMonth('2026-09',50000)]);
    const additions=['10','11','12'].map(month=>({period:'2026-'+month,capital:70000,included:0,reason:'Mes autorizado de reincorporación',...(month==='12'?{}:{afterBaja:true})}));
    const preview=(await isolated('select public.cotizar_cuotas_reincorporacion($1,$2) result',[member,JSON.stringify(additions)])).rows[0].result;
    const request={...confirmation(preview),resolution:'administrative',payment:null,plan:null,
      manualAdditions:preview.update.manualAdditions,manualQuoteHash:preview.update.manualQuoteHash};
    expect(await rpc('confirmar_reincorporacion_familiar',request)).toMatchObject({balanceAfter:280000,operational:true});
    expect(await books(member)).toMatchObject({balance:280000,payments:0,update_months:4});
    expect((await query('select sum(capital_authorized)::float total from member_dues_frozen_periods where member_id=$1',[member])).rows[0].total).toBe(280000);
  });

  it('no permite omitir la actualización ni inflar un capital parcialmente pagado',async()=>{
    const member=await seed(8803,30000);
    await month(member,'2026-10',{pending:30000});
    const preview=await rpc('preparar_reincorporacion_familiar',member);
    expect(preview.update.rows[0]).toMatchObject({status:'partial',capital:30000,surcharge:0,total:30000});
    // La cotización sin meses completos no impone una cuota nueva.
    expect(preview.update.balanceAfter).toBe(30000);
    const full=await seed(8804,60000);
    await month(full,'2026-10');
    const next=await rpc('preparar_reincorporacion_familiar',full);
    await expect(rpc('confirmar_reincorporacion_familiar',{...confirmation(next),updateDebt:false})).rejects.toThrow(/70.000/);
    expect(await books(full)).toMatchObject({balance:60000,payments:0,update_runs:0});
  });
});
