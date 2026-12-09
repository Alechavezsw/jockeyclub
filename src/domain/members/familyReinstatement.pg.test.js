/** PostgreSQL descartable; datos ficticios y funciones/triggers de producción.
 * Las pruebas ejercitan la transacción real y sus efectos contables, no mocks RPC.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const id = n => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const actor = id(9999);
const memberNumber = n => String(90000 + n);
let db;
let client;
let seq = 0;
const query = (q, args) => client.query(q, args);
const number = v => Number(v);
const cash = amount => ({ amount, method: 'efectivo', verified: true, reference: '' });
async function isolated(q, args) {
  await query('savepoint call_boundary');
  try {
    const result = await query(q, args);
    await query('release savepoint call_boundary');
    return result;
  } catch (error) {
    await query('rollback to savepoint call_boundary');
    await query('release savepoint call_boundary');
    throw error;
  }
}
async function rpc(name, arg) {
  return (await isolated(`select public.${name}($1) as result`, [typeof arg === 'object' ? JSON.stringify(arg) : arg])).rows[0].result;
}
async function seed(n, balance = 100000, { status = 'inactive', tier = 'socio_familiar', meta = {}, profile = null } = {}) {
  const member = id(n);
  await query('insert into members(id,member_number,full_name,status,tier,outstanding_balance,meta,profile_id) values($1,$2,$3,$4,$5,0,$6,$7)',
    [member, memberNumber(n), `Socio ficticio ${n}`, status, tier, meta, profile]);
  if (balance) await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')", [member, balance, `opening:${n}`]);
  await query('update members set updated_at=now() where id=$1', [member]);
  return member;
}
async function month(member, due, capital = 50000) {
  const n = (await query('select member_number from members where id=$1', [member])).rows[0].member_number;
  await query('insert into member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,$2,$3,$3,$3)', [member, due, capital]);
  await query("insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,description,amount,collected,pending) values($1,'fixture-social',$2,$3,'CUOTA SOCIAL','Cuota social comprobada',$4,0,$4)", [`fixture:${n}:${due}`, n, due, capital]);
}
async function family(n, balance = 100000) {
  const parent = await seed(n, balance);
  const child = await seed(n + 1, 0, { tier: 'grupo_familiar_familiar', meta: { familyPrincipalNumber: memberNumber(n) } });
  if (balance > 0) { await month(parent, '2026-09-10', balance / 2); await month(parent, '2026-10-10', balance / 2); }
  return { parent, child };
}
async function payload(member, extra = {}) {
  const preview = await rpc('preparar_reincorporacion_familiar', member);
  return { memberId: preview.member.id, requestId: `fixture-request-${++seq}`, snapshot: preview.snapshot,
    expectedBalance: preview.balance, householdIds: [preview.member.id], updateDebt: false,
    discount: { amount: 0, reason: '' }, resolution: 'pay', payment: preview.balance > 0 ? cash(preview.balance) : null,
    plan: null, reason: 'Acta ficticia documentada', ...extra };
}
async function formal(member, extra = {}) {
  return rpc('confirmar_reincorporacion_familiar', await payload(member, { resolution: 'plan', payment: null,
    plan: { installments: [{ dueOn: '2026-12-20', amount: 50000 }, { dueOn: '2027-01-20', amount: 50000 }],
      documentReference: 'Convenio ficticio 2026', conditions: 'Capital sin intereses; cobro separado de cuota social' }, ...extra }));
}
async function collect(result, amount, overrides = {}) {
  const plan = await rpc('consultar_plan_reincorporacion', result.memberId);
  const installment = plan.installments.find(x => x.pending > 0);
  const p = { memberId: result.memberId, planId: plan.id, installmentId: installment.id,
    requestId: `fixture-collect-${++seq}`, expectedPending: installment.pending, payment: cash(amount), ...overrides };
  return { payload: p, result: await rpc('cobrar_cuota_plan_reincorporacion', p) };
}
async function balance(member) { return number((await query('select member_dues_balance($1) value', [member])).rows[0].value); }
async function role(value) { await query("select set_config('test.role',$1,true)", [value]); }
async function today(value) { await query("select set_config('test.today',$1,true)", [value]); }
async function assertBooks(member, receipts) {
  expect((await query('select count(*)::int n from member_payments where member_id=$1', [member])).rows[0].n).toBe(receipts);
  expect((await query("select j.id from journal_entries j join journal_lines l on l.journal_entry_id=j.id where j.status='posted' group by j.id having sum(l.debit)<>sum(l.credit) or sum(l.debit)<=0")).rows).toEqual([]);
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'family-reinstatement', poolMax: 2,
    clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='] } });
  client = await db.pool.connect();
  await query('create extension if not exists pgcrypto');
  await query(read('./fixtures/familyReinstatementSchema.sql'));
  await query(`
    insert into chart_of_accounts(code,name,account_type) values
      ('1.1.01','Caja General','asset'),('1.1.03','Banco Macro','asset'),('1.1.08','Mercado Pago','asset'),
      ('1.1.09','Tarjetas a cobrar','asset'),('4.1.01','Cuotas Sociales','income');
    insert into fiscal_periods(name,year,starts_on,ends_on) values('Ejercicio ficticio',2026,'2026-01-01','2027-12-31');
    insert into app_settings(key,value) values('member_tiers','[{"id":"socio_familiar","name":"SOCIO FAMILIAR","monthlyDues":70000,"isActive":true},{"id":"grupo_familiar_familiar","name":"GRUPO FAMILIAR","monthlyDues":0,"isActive":true}]');
    create function app_private.social_recovery_tracked(meta jsonb) returns boolean language sql stable as $$select meta ?| array['socialBillingExcluded','socialBillingResumeFrom']$$;
    create function app_private.social_recovery_approved_conflict(jsonb,text,jsonb,uuid) returns boolean language sql stable as $$select false$$;
    create function public.portal_identity_block_reason(uuid,text,text,uuid) returns text language sql stable as $$select null::text$$;
    create table public.mp_dues_void_reviews(payment_id uuid primary key,intent_id uuid not null unique,member_number text not null,
      provider_payment_id text,amount numeric not null,reason text not null,requested_by uuid not null,
      requested_at timestamptz not null default now(),resolved_at timestamptz);
  `);
  await query(read('./fixtures/familyReinstatementProductionFunctions.sql'));
  await query(read('./fixtures/familyReinstatementProductionTriggers.sql'));
  const migration = read('../../../supabase/migrations/20261209144714_reincorporacion_familiar_atomica.sql');
  await query(migration);
  await query(migration); // Reaplicar no duplica triggers ni inyecciones.
  const updateMigration = read('../../../supabase/migrations/20261209153754_reincorporacion_actualizacion_70000_por_mes.sql');
  await query(updateMigration);
  await query(updateMigration);
  const categoryMigration = read('../../../supabase/migrations/20261209161928_reincorporacion_categorias_familiares_verificadas.sql');
  await query(categoryMigration);
  await query(categoryMigration);
  const generalMigration = read('../../../supabase/migrations/20261209171100_reincorporacion_todos_los_grupos.sql');
  await query(generalMigration);
  await query(generalMigration);
}, 180000);
beforeEach(async () => {
  await query('begin');
  await query("select set_config('test.role','admin',true),set_config('test.uid',$1,true),set_config('test.today','2026-12-09',true)", [actor]);
});
afterEach(async () => { if (client) await query('rollback'); });
afterAll(async () => { client?.release(); if (db) await stopEmbeddedPostgres(db); }, 180000);

describe('reincorporación familiar atómica y plan formal', () => {
  it('cobra una vez, salda el origen, registra asiento balanceado y activa el grupo sin cuotas nuevas', async () => {
    const { parent, child } = await family(100);
    const p = await payload(parent, { householdIds: [parent, child] });
    const result = await rpc('confirmar_reincorporacion_familiar', p);
    expect(result).toMatchObject({ memberId: parent, operational: true, balanceBefore: 100000, balanceAfter: 0, plan: null });
    expect(result.payment).toMatchObject({ amount: 100000, method: 'efectivo', date: '2026-12-09', chargeScope: 'cuota_social' });
    expect((await query('select status from members order by member_number')).rows.map(r => r.status)).toEqual(['active', 'active']);
    expect((await query('select capital_open::float c from member_dues_periods order by due_on')).rows).toEqual([{ c: 0 }, { c: 0 }]);
    expect((await query('select pending::float c from fee_ledger_lines order by line_date')).rows).toEqual([{ c: 0 }, { c: 0 }]);
    expect((await rpc('confirmar_reincorporacion_familiar', p)).alreadyApplied).toBe(true);
    await expect(rpc('confirmar_reincorporacion_familiar', { ...p, reason: 'Motivo alterado' })).rejects.toMatchObject({ code: '23505' });
    await assertBooks(parent, 1);
  });

  it('formaliza sin fingir un pago, excluye deuda original de puerta y conserva cuotas nuevas', async () => {
    const { parent, child } = await family(200);
    const r = await formal(parent, { householdIds: [parent, child] });
    expect(r.balanceAfter).toBe(100000);
    expect(r.payment).toBeNull();
    expect(r.plan).toMatchObject({ status: 'active', remainingFinanced: 100000, outstandingAmount: 100000, accountBalance: 100000, overdueAmount: 0, nextDueOn: '2026-12-20' });
    expect(r.plan.coveredPeriods).toEqual([{ dueOn: '2026-09-10', amount: 50000, pending: 50000 }, { dueOn: '2026-10-10', amount: 50000, pending: 50000 }]);
    expect(await rpc('gate_social_standing', memberNumber(200))).toEqual([{ dueOn: '2026-12-20', capital: 50000, kind: 'reinstatement_plan' }, { dueOn: '2027-01-20', capital: 50000, kind: 'reinstatement_plan' }]);
    await month(parent, '2026-12-10', 70000);
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,70000,'charge','new-month-200','cuota_social')", [parent]);
    await query('update members set updated_at=now() where id=$1', [parent]);
    expect((await rpc('gate_social_standing', memberNumber(200)))[0]).toEqual({ dueOn: '2026-12-10', capital: 70000, kind: 'cuota_social' });
    await expect(isolated("select app_private.assert_reinstatement_collection($1,'[\"2026-09-10\"]')", [parent])).rejects.toThrow(/financiado/);
    await isolated("select app_private.assert_reinstatement_collection($1,'[\"2026-12-10\"]')", [parent]);
    await assertBooks(parent, 0);
  });

  it('Caja cobra parcialmente, repite sin duplicar y no puede formalizar reincorporaciones', async () => {
    const { parent } = await family(300);
    const r = await formal(parent);
    await role('cashier');
    const c = await collect(r, 20000);
    expect(c.result).toMatchObject({ balanceAfter: 80000, plan: { remainingFinanced: 80000 } });
    expect(c.result.plan.installments[0]).toMatchObject({ paid: 20000, pending: 30000 });
    expect((await rpc('cobrar_cuota_plan_reincorporacion', c.payload)).alreadyApplied).toBe(true);
    await expect(rpc('cobrar_cuota_plan_reincorporacion', { ...c.payload, requestId: 'different-collect-300' })).rejects.toMatchObject({ code: '40001' });
    await expect(rpc('confirmar_reincorporacion_familiar', {})).rejects.toMatchObject({ code: '42501' });
    expect((await query('select pending::float p from fee_ledger_lines order by line_date')).rows).toEqual([{ p: 30000 }, { p: 50000 }]);
    await assertBooks(parent, 1);
  });

  it('aplica pago completo posterior y la anulación real restaura cuota, fuente y asiento exactamente', async () => {
    const { parent } = await family(400);
    const r = await formal(parent);
    await collect(r, 50000);
    const last = await collect(r, 50000);
    expect(last.result.plan.status).toBe('paid');
    expect(await balance(parent)).toBe(0);
    await query("update members set next_due_date='2027-02-10',overdue_since=null where id=$1",[parent]);
    await isolated('select revert_dues_payment($1,$2)', [last.result.payment.id, 'Anulación ficticia comprobada']);
    const reopened = await rpc('consultar_plan_reincorporacion', parent);
    expect(reopened).toMatchObject({ status: 'active', remainingFinanced: 50000 });
    expect(reopened.installments.map(x => x.pending)).toEqual([0, 50000]);
    expect(await balance(parent)).toBe(50000);
    expect((await query('select next_due_date::text d,overdue_since from members where id=$1',[parent])).rows[0]).toEqual({d:'2027-02-10',overdue_since:null});
    expect((await query('select capital_open::float c from member_dues_periods order by due_on')).rows).toEqual([{ c: 0 }, { c: 50000 }]);
    expect((await query("select count(*)::int n from journal_entries where source_module='reincorporacion_anulacion'")).rows[0].n).toBe(1);
    await expect(isolated('select revert_dues_payment($1,$2)', [last.result.payment.id, 'Segundo intento ficticio'])).rejects.toThrow(/anulado/);
    await assertBooks(parent, 2);
  });

  it('rechaza descuento sin permiso; el autorizado reduce deuda, no crea un pago de descuento', async () => {
    const { parent } = await family(500);
    const p = await payload(parent, { discount: { amount: 10000, reason: 'Bonificación por acta ficticia' }, payment: cash(90000) });
    await expect(rpc('confirmar_reincorporacion_familiar', p)).rejects.toMatchObject({ code: '42501' });
    expect(await balance(parent)).toBe(100000);
    await role('superadmin');
    const result = await rpc('confirmar_reincorporacion_familiar', await payload(parent, { discount: p.discount, payment: cash(90000) }));
    expect(result).toMatchObject({ discount: 10000, balanceAfter: 0, payment: { amount: 90000 } });
    expect((await query("select amount::float from member_dues_entries where kind='regularizacion_administrativa'")).rows).toEqual([{ amount: -10000 }]);
    await assertBooks(parent, 1);
  });

  it('rolls back el recibo y el libro si falla la activación final', async () => {
    const { parent, child } = await family(600);
    await query(`create function pg_temp.reject_fixture_activation() returns trigger language plpgsql as $$begin if new.id='${child}' and new.status='active' then raise exception 'Fallo final sintético'; end if; return new; end$$;
      create trigger reject_fixture_activation before update on members for each row execute function pg_temp.reject_fixture_activation()`);
    await expect(rpc('confirmar_reincorporacion_familiar', await payload(parent, { householdIds: [parent, child] }))).rejects.toThrow(/Fallo final/);
    expect(await balance(parent)).toBe(100000);
    expect((await query("select count(*)::int n from members where status='active'")).rows[0].n).toBe(0);
    expect((await query('select count(*)::int n from app_private.reinstatement_cases')).rows[0].n).toBe(0);
    await assertBooks(parent, 0);
  });

  it('rechaza snapshot obsoleto, cuota mal sumada, otros grupos, saldo propio y conceptos sin clasificar', async () => {
    const { parent, child } = await family(700);
    const p = await payload(parent);
    await query("update members set meta=meta||'{\"revision\":true}' where id=$1", [child]);
    await expect(rpc('confirmar_reincorporacion_familiar', p)).rejects.toMatchObject({ code: '40001' });
    await expect(formal(parent, { plan: { installments: [{ dueOn: '2026-12-20', amount: 90000 }], documentReference: 'Acta ficticia', conditions: 'Capital comprobado' } })).rejects.toThrow(/no suma/);
    const unrelated = await seed(702, 0, { tier: 'grupo_familiar_familiar' });
    await expect(rpc('confirmar_reincorporacion_familiar', await payload(parent, { householdIds: [parent, unrelated] }))).rejects.toThrow(/otro grupo/);
    await query("update fee_ledger_lines set type_label='GIMNASIO',description='Servicio sin clasificación' where member_number='90700' and line_date='2026-09-10'");
    const blocked = await rpc('preparar_reincorporacion_familiar', parent);
    expect(blocked.blockers.join(' ')).toMatch(/clasificación social/);
    await assertBooks(parent, 0);
  });

  it('resuelve Mercado Pago por operación única aprobada; el estado del cliente no acredita', async () => {
    const { parent } = await family(800);
    await query("insert into mp_intents(id,member_id,member_number,kind,status,amount,currency,provider_payment_id,external_reference,meta) values($1,$2,'90800','dues','pending',100000,'ARS','MP-FICTICIO-800','fixture-800','{\"chargeScope\":\"cuota_social\"}')", [id(8000), parent]);
    const pay = { method: 'mercadopago', amount: 100000, reference: 'MP-FICTICIO-800', external_status: 'approved' };
    await expect(rpc('confirmar_reincorporacion_familiar', await payload(parent, { payment: pay }))).rejects.toThrow(/aprobada/);
    await query("update mp_intents set status='approved' where id=$1", [id(8000)]);
    const r = await rpc('confirmar_reincorporacion_familiar', await payload(parent, { payment: pay }));
    expect(r.payment).toMatchObject({ method: 'mercadopago', amount: 100000 });
    expect((await query('select applied_at is not null applied from mp_intents where id=$1', [id(8000)])).rows[0].applied).toBe(true);
    await assertBooks(parent, 1);
  });

  it('canonicaliza integrante, conserva plan al día y permite volver sin cobro adicional', async () => {
    const { parent, child } = await family(900);
    const first = await formal(parent);
    const preview = await rpc('preparar_reincorporacion_familiar', child);
    expect(preview).toMatchObject({ requestedMemberId: child, member: { id: parent }, activationOnly: true, canActivateWithoutPayment: true });
    const r = await rpc('confirmar_reincorporacion_familiar', await payload(child, { householdIds: [parent, child], payment: null }));
    expect(r.plan.id).toBe(first.plan.id);
    expect(r.balanceAfter).toBe(100000);
    expect((await rpc('consultar_plan_reincorporacion', child)).id).toBe(first.plan.id);
    await assertBooks(parent, 0);
  });

  it('reincorpora con saldo cero y cancela una baja futura sin generar recibos ni meses', async () => {
    const parent = await seed(1000, 0, { status: 'active', meta: { pendingBaja: true, bajaFecha: '2027-01-01' } });
    const p = await payload(parent, { payment: null });
    const r = await rpc('confirmar_reincorporacion_familiar', p);
    expect(r).toMatchObject({ operational: true, balanceAfter: 0, payment: null, plan: null });
    expect((await query('select meta from members where id=$1', [parent])).rows[0].meta).toMatchObject({ pendingBaja: false });
    expect((await query('select count(*)::int n from member_dues_periods')).rows[0].n).toBe(0);
  });

  it('usa el vencimiento real del plan y no suma recargos sobre capital financiado ni cambia el ancla mensual', async () => {
    const { parent } = await family(1100);
    await query('update members set profile_id=$1 where id=$2', [actor, parent]);
    await formal(parent);
    const anchor = (await query('select next_due_date::text d from members where id=$1', [parent])).rows[0].d;
    await today('2026-12-21');
    expect((await rpc('consultar_plan_reincorporacion', parent)).overdueAmount).toBe(50000);
    const s = (await isolated('select public.sync_own_dues_standing() s')).rows[0].s;
    expect(s.surcharge).toBe(0);
    expect(s.nextDue).toBe('2026-12-20');
    expect((await query('select next_due_date::text d from members where id=$1', [parent])).rows[0].d).toBe(anchor);
  });

  it('un convenio revocado sin períodos nunca queda al día y libera la guarda del plan anterior', async () => {
    const parent = await seed(1200, 100000);
    const r = await formal(parent);
    await query("update inactive_reinstatement_agreements set status='revocado' where id=(select agreement_id from app_private.reinstatement_plans where id=$1)", [r.plan.id]);
    expect(await rpc('consultar_plan_reincorporacion', parent)).toMatchObject({ status: 'revoked', remainingFinanced: 0 });
    expect(await rpc('member_social_standing', parent)).toMatchObject({ hold: true });
    expect(await rpc('gate_social_standing', memberNumber(1200))).toEqual([{ kind: 'reinstatement_hold', capital: 100000, dueOn: null }]);
    await expect(isolated('select * from app_private.gate_admission_periods((select m from members m where m.id=$1))',[parent])).rejects.toThrow(/conciliación/);
    await isolated("select app_private.assert_reinstatement_collection($1,'[]')", [parent]);
    expect((await query("select count(*)::int n from app_private.reinstatement_plans where status='active'")).rows[0].n).toBe(0);
  });

  it('un titular sólo lee su plan; no puede cobrar y no puede consultar otra familia', async () => {
    const { parent } = await family(1300);
    const r = await formal(parent);
    await query('update members set profile_id=$1 where id=$2', [actor, parent]);
    await role('member');
    expect((await rpc('consultar_plan_reincorporacion', parent)).id).toBe(r.plan.id);
    await expect(collect(r, 20000)).rejects.toMatchObject({ code: '42501' });
    const other = await seed(1302, 0);
    await expect(rpc('consultar_plan_reincorporacion', other)).rejects.toMatchObject({ code: '42501' });
  });

  it('MP cobra una cuota nueva a tarifa mayor sin imputar el histórico financiado ni reducir su capital', async () => {
    const { parent } = await family(1400);
    const r = await formal(parent);
    await month(parent, '2026-12-10', 60000);
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,60000,'charge','new-month-1400','cuota_social')", [parent]);
    await query('update members set updated_at=now() where id=$1', [parent]);
    await query("insert into mp_intents(id,member_id,member_number,kind,status,amount,currency,external_reference,meta) values($1,$2,'91400','dues','pending',70000,'ARS','fixture-1400',$3)",
      [id(14000), parent, { chargeScope: 'cuota_social', schedule: [{ dueOn: '2026-12-10', capital: 70000, lateBase: 60000 }] }]);
    const paid = (await isolated("select apply_mp_approved_payment($1,'MP-FICTICIO-1400','approved',70000) r", [id(14000)])).rows[0].r;
    expect(paid.applied).toBe(true);
    expect(await balance(parent)).toBe(100000);
    expect((await rpc('consultar_plan_reincorporacion', parent)).installments).toEqual(r.plan.installments);
    expect((await query('select due_on::text d,capital_open::float c from member_dues_periods order by due_on')).rows).toEqual([
      { d: '2026-09-10', c: 50000 }, { d: '2026-10-10', c: 50000 }, { d: '2026-12-10', c: 0 },
    ]);
    expect((await query('select due_on::text d,capital::float c from dues_imputations')).rows).toEqual([{ d: '2026-12-10', c: 60000 }]);
    await assertBooks(parent, 1);
  });

  it('un scope de servicio falsificado no evade imputación social y tenis independiente sigue cobrando', async () => {
    const { parent } = await family(1500);
    await formal(parent);
    await expect(isolated("insert into member_payments(member_id,amount,paid_at,method,concept,meta) values($1,50000,'2026-12-09','efectivo','Intento adversarial',$2)",
      [parent, { chargeScope: 'cuota_social', schedule: [{ dueOn: '2026-09-10', capital: 50000, scope: 'abono_tenis' }] }])).rejects.toThrow(/financiado/);
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,20000,'charge','tennis-1500','abono_tenis')", [parent]);
    await query('update members set updated_at=now() where id=$1', [parent]);
    await isolated("insert into member_payments(member_id,amount,paid_at,method,concept,meta) values($1,20000,'2026-12-09','efectivo','Abono tenis independiente','{\"chargeScope\":\"abono_tenis\"}')", [parent]);
    expect(await balance(parent)).toBe(100000);
    expect((await query('select sum(capital_open)::float c from member_dues_periods')).rows[0].c).toBe(100000);
    await expect(isolated("insert into member_dues_entries(member_id,amount,kind,source) values($1,-1,'adjustment','unsafe-1500')", [parent])).rejects.toThrow(/capital financiado/);
  });

  it('el débito recurrente usa el período validado del servidor aun sin schedule y no paga meses del plan', async () => {
    const { parent } = await family(1600);
    await formal(parent);
    await month(parent, '2026-12-10', 70000);
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,70000,'charge','new-month-1600','cuota_social')", [parent]);
    await query('update members set updated_at=now() where id=$1', [parent]);
    await query("insert into mp_intents(id,member_id,kind,status,amount,currency,external_reference,preapproval_id,meta) values($1,$2,'subscription','authorized',70000,'ARS','fixture-sub-1600','fixture-adhesion','{}')", [id(16000), parent]);
    await query("insert into mp_intents(id,member_id,member_number,kind,status,amount,currency,external_reference,preapproval_id,meta) values($1,$2,'91600','dues','pending',70000,'ARS','fixture-charge-1600','fixture-adhesion',$3)",
      [id(16001), parent, { from_subscription: id(16000), channel: 'subscription', periodDueOn: '2026-12-10', chargeScope: 'cuota_social' }]);
    const paid = (await isolated("select apply_mp_approved_payment($1,'MP-FICTICIO-1600','approved',70000) r", [id(16001)])).rows[0].r;
    expect(paid.applied).toBe(true);
    expect(await balance(parent)).toBe(100000);
    expect((await query('select due_on::text d from dues_imputations')).rows).toEqual([{ d: '2026-12-10' }]);
  });

  it('la devolución de pago total sin mes queda pendiente de conciliación, sin inventar una cuota', async () => {
    const parent = await seed(1700, 100000);
    const r = await rpc('confirmar_reincorporacion_familiar', await payload(parent));
    await isolated('select revert_dues_payment($1,$2)', [r.payment.id, 'Anulación ficticia documentada']);
    expect(await balance(parent)).toBe(100000);
    expect(await rpc('gate_social_standing', memberNumber(1700))).toEqual([{ kind: 'reinstatement_hold', capital: 100000, dueOn: null }]);
    expect((await query('select count(*)::int n from member_dues_periods')).rows[0].n).toBe(0);
  });

  it('la actualización verificada se aplica recién al confirmar y conserva el remanente con su fuente real', async () => {
    const parent = await seed(1800, 60000);
    await month(parent, '2026-10-10', 60000);
    await query("insert into inactive_debt_plan(member_id,member_number,klass,month_count,original_capital,simulated_capital,simulated_total,periods) values($1,'91800','A',1,60000,70000,70000,$2)",
      [parent, JSON.stringify([{ period: '2026-10', lineKind: 'monthly', blocked: false, capital: 60000, surcharge: 0 }])]);
    const preview = await rpc('preparar_reincorporacion_familiar', parent);
    expect(preview.update).toMatchObject({ available: true, balanceAfter: 77000, adjustment: 17000, periods: ['2026-10'] });
    expect(await balance(parent)).toBe(60000);
    expect((await query('select count(*)::int n from inactive_reinstatement_runs')).rows[0].n).toBe(0);
    const r = await formal(parent, { updateDebt: true, plan: { installments: [{ dueOn: '2026-12-20', amount: 77000 }],
      documentReference: 'Convenio ficticio actualizado', conditions: 'Capital actualizado documentado' } });
    expect(r.balanceAfter).toBe(77000);
    expect(r.plan).toMatchObject({ remainingFinanced: 77000, unallocatedFinanced: 0 });
    expect(r.plan.coveredPeriods).toEqual([{ dueOn: '2026-10-10', amount: 77000, pending: 77000 }]);
    expect((await query("select (quote->>'adjustment')::float a from app_private.reinstatement_update_runs")).rows).toEqual([{ a: 17000 }]);
    expect((await query('select count(*)::int n from member_dues_periods')).rows[0].n).toBe(1);
  });

  it('la entrega inicial es real y su anulación requiere revisar el plan, sin borrar capital del calendario', async () => {
    const { parent } = await family(1900);
    const r = await formal(parent, { payment: cash(20000), plan: { installments: [{ dueOn: '2026-12-20', amount: 80000 }],
      documentReference: 'Convenio ficticio con entrega', conditions: 'Entrega inicial y capital financiado' } });
    expect(r).toMatchObject({ balanceAfter: 80000, payment: { amount: 20000 }, plan: { originalAmount: 80000, remainingFinanced: 80000 } });
    expect(r.plan.coveredPeriods.map(x => x.pending)).toEqual([30000, 50000]);
    await expect(isolated('select revert_dues_payment($1,$2)', [r.payment.id, 'Anulación ficticia entrega'])).rejects.toThrow(/entrega inicial/);
    expect(await balance(parent)).toBe(80000);
    expect((await query('select meta->>\'status\' status from member_payments where id=$1', [r.payment.id])).rows[0].status).toBe('paid');
  });

  it('el titular inactivo sin deuda vuelve sin pago y las funciones privadas no quedan expuestas', async () => {
    const parent = await seed(2000, 0);
    const r = await rpc('confirmar_reincorporacion_familiar', await payload(parent));
    expect(r).toMatchObject({ operational: true, balanceAfter: 0, payment: null, plan: null });
    expect((await query("select has_function_privilege('anon','public.confirmar_reincorporacion_familiar(jsonb)','execute') a,has_function_privilege('authenticated','public.confirmar_reincorporacion_familiar(jsonb)','execute') b,has_function_privilege('authenticated','app_private.post_reinstatement_payment(uuid,jsonb,text,uuid,uuid)','execute') c")).rows[0]).toEqual({ a: false, b: true, c: false });
  });

  it('la revisión de devolución MP no anula el recibo ni reabre el capital del plan', async () => {
    const { parent } = await family(2100);
    const r = await formal(parent);
    await query("insert into mp_intents(id,member_id,member_number,kind,status,amount,currency,external_reference,provider_payment_id,meta) values($1,$2,'92100','dues','approved',50000,'ARS','fixture-plan-2100','MP-FICTICIO-2100','{\"chargeScope\":\"cuota_social\"}')", [id(21000), parent]);
    const c = await collect(r, 50000, { payment: { method: 'mercadopago', amount: 50000, reference: 'MP-FICTICIO-2100' } });
    const requested = (await isolated('select solicitar_anulacion_cobros($1,$2) result', [[c.result.payment.id], 'Pedido de devolución ficticio'])).rows[0].result;
    expect(requested).toEqual({ status: 'pending_review', count: 1 });
    expect(await balance(parent)).toBe(50000);
    expect((await rpc('consultar_plan_reincorporacion', parent)).installments[0].pending).toBe(0);
    await expect(isolated('select revert_dues_payment($1,$2)', [c.result.payment.id, 'Intento de anulación directa'])).rejects.toThrow(/Conciliación/);
    expect((await query('select count(*)::int n from app_private.reinstatement_voids')).rows[0].n).toBe(0);
  });

  it('no superpone un plan legado al formal ni reactiva fallecidos, duplicados o integrantes con saldo propio', async () => {
    const { parent, child } = await family(2200);
    await query("insert into member_dues_entries(member_id,amount,kind,source) values($1,1000,'opening','child-own-2201')",[child]);
    await query('update members set updated_at=now() where id=$1',[child]);
    await expect(rpc('confirmar_reincorporacion_familiar',await payload(parent,{householdIds:[parent,child]}))).rejects.toThrow(/saldo propio/);
    await query("insert into member_dues_entries(member_id,amount,kind,source) values($1,-1000,'adjustment','child-review-2201')",[child]);
    await query("update members set meta=meta||'{\"bajaMotivo\":\"Fallecimiento\"}' where id=$1",[child]);
    await expect(rpc('confirmar_reincorporacion_familiar',await payload(parent,{householdIds:[parent,child]}))).rejects.toThrow(/fallecimiento/);
    await query("update members set meta=(meta-'bajaMotivo')||'{\"historicalDuplicate\":true}' where id=$1",[child]);
    await expect(rpc('confirmar_reincorporacion_familiar',await payload(parent,{householdIds:[parent,child]}))).rejects.toThrow(/duplicada/);
    await formal(parent);
    await expect(isolated('insert into member_payment_plans(member_id) values($1)',[parent])).rejects.toMatchObject({code:'23505'});
    expect((await query('select count(*)::int n from member_payment_plans')).rows[0].n).toBe(0);
  });

  it('el residual sin fuente original no consume recargos ni líneas agregadas después del convenio', async () => {
    const parent = await seed(2300,70000);
    await month(parent,'2026-10-10',60000);
    const r = await formal(parent,{plan:{installments:[{dueOn:'2026-12-20',amount:70000}],documentReference:'Convenio ficticio residual',conditions:'Capital social comprobado y ajuste documentado'}});
    expect(r.plan.ledgerSources).toEqual([{id:'fixture:92300:2026-10-10',pending:60000}]);
    await query("insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,description,amount,pending) values('future-surcharge-2300','fixture-social','92300','2026-12-10','RECARGO SOCIAL','Recargo social nuevo',7000,7000)");
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,7000,'charge','new-surcharge-2300','cuota_social')",[parent]);
    await query('update members set updated_at=now() where id=$1',[parent]);
    const c = await collect(r,10000);
    expect(c.result.plan).toMatchObject({remainingFinanced:60000,unallocatedFinanced:0,ledgerSources:[{id:'fixture:92300:2026-10-10',pending:60000}]});
    expect((await query("select pending::float p from fee_ledger_lines where id='future-surcharge-2300'")).rows[0].p).toBe(7000);
    await collect(r,60000);
    expect(await balance(parent)).toBe(7000);
    expect((await query("select pending::float p from fee_ledger_lines where id='future-surcharge-2300'")).rows[0].p).toBe(7000);
  });
});
