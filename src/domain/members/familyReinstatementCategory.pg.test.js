/** Categorías familiares migradas: PostgreSQL real y liquidación JS real.
 * Identidades y comprobantes ficticios 96000+; ninguna fila de producción.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
import { buildFeePeriodCharges } from '../accounting/feeBilling.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const id = n => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
const number = n => String(96000 + n);
const actor = id(9999);
const cash = amount => ({ method: 'efectivo', amount, verified: true, reference: '' });
let db;
let client;
let sequence = 0;
const query = (sql, values) => client.query(sql, values);

async function isolated(sql, values) {
  await query('savepoint category_call');
  try {
    const result = await query(sql, values);
    await query('release savepoint category_call');
    return result;
  } catch (error) {
    await query('rollback to savepoint category_call');
    await query('release savepoint category_call');
    throw error;
  }
}

async function rpc(name, value) {
  return (await isolated(`select public.${name}($1) result`, [typeof value === 'object' ? JSON.stringify(value) : value])).rows[0].result;
}

async function seed(n, { balance = 0, principal = number(n), categories = ['SOCIO FAMILIAR'], tennis = false } = {}) {
  const meta = { familyPrincipalNumber: principal, familyGroupName: `Familia ficticia ${principal}`,
    cuotaCategories: [...categories, ...(tennis ? ['ABONO TENIS'] : [])],
    bajaFecha: '2026-09-22', bajaMotivo: 'Baja voluntaria ficticia', fechaAltaRaw: '2020-03-05',
    regularidadCertificates: [{ year: 2026, status: 'verified' }] };
  await query(`insert into members(id,member_number,full_name,status,tier,joined_at,birth_date,meta)
    values($1,$2,$3,'inactive','socio_individual','2020-03-05',$4,$5)`,
  [id(n), number(n), `Persona ficticia ${number(n)}`, principal === number(n) ? '1990-01-15' : '2015-01-15', meta]);
  if (balance) {
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')", [id(n), balance, `category-opening:${number(n)}`]);
    await query('update members set updated_at=now() where id=$1', [id(n)]);
    await month(id(n), balance);
  }
  return id(n);
}

async function month(member, amount) {
  const memberNumber = (await query('select member_number from members where id=$1', [member])).rows[0].member_number;
  await query("insert into member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-09-10',$2,$2,$2)", [member, amount]);
  await query(`insert into fee_ledger_lines(id,account_id,member_number,line_date,type_label,description,amount,pending)
    values($1,'fixture-social',$2,'2026-09-10','CUOTA SOCIAL','Cuota social ficticia documentada',$3,$3)`,
  [`category-month:${memberNumber}`, memberNumber, amount]);
}

async function family(n, { balance = 60000, tennis = false } = {}) {
  const principal = await seed(n, { balance });
  const children = [];
  for (let index = 1; index <= 3; index++) {
    children.push(await seed(n + index, { principal: number(n), categories: ['GRUPO FAMILIAR (Familiar)'], tennis: tennis && index === 1 }));
  }
  return { principal, children, ids: [principal, ...children], principalNumber: number(n) };
}

function confirmation(preview, ids, { plan = false } = {}) {
  return { memberId: preview.member.id, requestId: `fixture-category-${++sequence}`, snapshot: preview.snapshot,
    expectedBalance: preview.balance, householdIds: ids, updateDebt: false,
    discount: { amount: 0, reason: '' }, resolution: plan ? 'plan' : 'pay',
    payment: plan || preview.balance <= 0 ? null : cash(preview.balance),
    plan: plan ? { installments: [{ dueOn: '2027-02-20', amount: preview.balance }],
      documentReference: 'Convenio ficticio de familia', conditions: 'Capital social pendiente sin interés adicional' } : null,
    reason: 'Reincorporación familiar ficticia autorizada' };
}

async function members(ids) {
  return (await query('select * from members where id=any($1) order by member_number', [ids])).rows;
}

function futureCharges(rows) {
  return buildFeePeriodCharges(rows.map(row => ({
    id: row.id, memberId: row.member_number, name: row.full_name, status: row.status, tier: row.tier,
    familyPrincipalNumber: row.meta.familyPrincipalNumber, cuotaCategories: row.meta.cuotaCategories,
    outstandingBalance: Number(row.outstanding_balance), joinDate: row.joined_at, birthDate: row.birth_date,
    nextDueDate: row.next_due_date, meta: row.meta,
  })), { year: 2027, month: 1 }, new Date('2027-01-01T12:00:00-03:00'));
}

async function snapshot() {
  return (await query(`select jsonb_build_object(
    'members',(select jsonb_agg(to_jsonb(m) order by m.id) from members m),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from member_dues_entries e),
    'ledger',(select jsonb_agg(to_jsonb(l) order by l.id) from fee_ledger_lines l),
    'periods',(select jsonb_agg(to_jsonb(p) order by p.member_id,p.due_on) from member_dues_periods p),
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from member_payments p),
    'cases',(select jsonb_agg(to_jsonb(c) order by c.id) from app_private.reinstatement_cases c),
    'requests',(select jsonb_agg(to_jsonb(r) order by r.request_id) from app_private.reinstatement_requests r),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from journal_entries j),
    'familyAudit',(select jsonb_agg(to_jsonb(f) order by f.id) from app_private.family_audit_events f),
    'audit',(select jsonb_agg(to_jsonb(a) order by a.id) from audit_logs a)
  ) data`)).rows[0].data;
}

async function assertOneDebt(principal, children, balance) {
  expect((await query('select member_dues_balance($1)::float balance', [principal])).rows[0].balance).toBe(balance);
  expect((await query('select count(*)::int n from member_dues_entries where member_id=any($1)', [children])).rows[0].n).toBe(0);
  expect((await query('select count(*)::int n from member_dues_periods where member_id=any($1)', [children])).rows[0].n).toBe(0);
  expect((await query('select count(*)::int n from member_payments where member_id=any($1)', [children])).rows[0].n).toBe(0);
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'family-reinstatement-category', poolMax: 2,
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
      {"id":"socio_individual","name":"SOCIO INDIVIDUAL","monthlyDues":40000,"isActive":true},
      {"id":"grupo_familiar_familiar","name":"GRUPO FAMILIAR (Familiar)","monthlyDues":0,"isActive":true},
      {"id":"abono_tenis","name":"ABONO TENIS","monthlyDues":12000,"isActive":true}]');
    create function app_private.social_recovery_tracked(meta jsonb) returns boolean language sql stable as $$select meta ?| array['socialBillingExcluded','socialBillingResumeFrom']$$;
    create function app_private.social_recovery_approved_conflict(jsonb,text,jsonb,uuid) returns boolean language sql stable as $$select false$$;
    create function public.portal_identity_block_reason(uuid,text,text,uuid) returns text language sql stable as $$select null::text$$;
    create table public.mp_dues_void_reviews(payment_id uuid primary key,intent_id uuid not null unique,member_number text not null,
      provider_payment_id text,amount numeric not null,reason text not null,requested_by uuid not null,
      requested_at timestamptz not null default now(),resolved_at timestamptz);
    create table app_private.family_audit_events (
      id bigint generated always as identity primary key,member_id uuid not null,
      created_at timestamptz not null default clock_timestamp(),actor_id uuid,
      kind text not null check(kind in ('baja','cambio','conservar','corregir')),
      previous_principal text,next_principal text,reason text,case_version text);
  `);
  await query(read('./fixtures/familyReinstatementProductionFunctions.sql'));
  await query(read('./fixtures/familyReinstatementProductionTriggers.sql'));
  await query(read('../../../supabase/migrations/20261209144714_reincorporacion_familiar_atomica.sql'));
  await query(read('../../../supabase/migrations/20261209153754_reincorporacion_actualizacion_70000_por_mes.sql'));
  const migration = read('../../../supabase/migrations/20261209161928_reincorporacion_categorias_familiares_verificadas.sql');
  if (!migration.trim()) throw new Error('La migración correctiva de categorías todavía está vacía.');
  await query(migration);
  await query(migration);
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

describe('categoría familiar comprobada al confirmar reincorporación', () => {
  it('permite elegir los tres integrantes vinculados y muestra la corrección sin modificar fichas', async () => {
    const household = await family(100);
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview.blockers).toEqual([]);
    expect(preview.member).toMatchObject({ id: household.principal, tier: 'socio_individual',
      categoryCorrection: { fromTier: 'socio_individual', toTier: 'socio_familiar' } });
    expect(preview.household).toHaveLength(4);
    for (const child of household.children) {
      expect(preview.household.find(row => row.id === child)).toMatchObject({ eligible: true, operational: false, balance: 0,
        categoryCorrection: { fromTier: 'socio_individual', toTier: 'grupo_familiar_familiar' } });
    }
    const fromChild = await rpc('preparar_reincorporacion_familiar', household.children[0]);
    expect(fromChild).toMatchObject({ requestedMemberId: household.children[0], member: { id: household.principal } });
    expect(fromChild.snapshot).toBe(preview.snapshot);
    expect(await snapshot()).toEqual(before);
    expect((await members(household.ids)).every(row => row.status === 'inactive' && row.tier === 'socio_individual')).toBe(true);
  });

  it('cobra una sola deuda, corrige sólo seleccionados y liquida una cuota familiar más el servicio conservado', async () => {
    const household = await family(200, { tennis: true });
    const selected = [household.principal, ...household.children.slice(0, 2)];
    const omittedBefore = (await members([household.children[2]]))[0];
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    const request = confirmation(preview, selected);
    const result = await rpc('confirmar_reincorporacion_familiar', request);
    expect(result).toMatchObject({ balanceBefore: 60000, balanceAfter: 0, payment: { amount: 60000 }, plan: null, operational: true });
    expect(result.categoryCorrections.map(row => row.memberId).sort()).toEqual([...selected].sort());
    const rows = await members(household.ids);
    expect(rows[0]).toMatchObject({ tier: 'socio_familiar', status: 'active' });
    expect(rows[1]).toMatchObject({ tier: 'grupo_familiar_familiar', status: 'active' });
    expect(rows[2]).toMatchObject({ tier: 'grupo_familiar_familiar', status: 'active' });
    expect(rows[3]).toEqual(omittedBefore);
    expect(rows[1].meta.cuotaCategories).toEqual(['GRUPO FAMILIAR (Familiar)', 'ABONO TENIS']);
    expect(rows.every(row => row.meta.familyPrincipalNumber === household.principalNumber && row.meta.fechaAltaRaw === '2020-03-05')).toBe(true);
    expect(rows[1].meta.regularidadCertificates).toEqual([{ year: 2026, status: 'verified' }]);
    expect(futureCharges(rows)).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberId: household.principalNumber, tierId: 'socio_familiar', addAmount: 70000 }),
      expect.objectContaining({ memberId: household.principalNumber, tierId: 'abono_tenis', addAmount: 12000 }),
    ]));
    expect(futureCharges(rows)).toHaveLength(2);
    await assertOneDebt(household.principal, household.children, 0);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(1);
    expect((await query("select j.id from journal_entries j join journal_lines l on l.journal_entry_id=j.id where j.status='posted' group by j.id having sum(l.debit)<>sum(l.credit) or sum(l.debit)<=0")).rows).toEqual([]);
    const after = await snapshot();
    expect((await rpc('confirmar_reincorporacion_familiar', request)).alreadyApplied).toBe(true);
    expect(await snapshot()).toEqual(after);
  });

  it('el plan permite volver a los cuatro sin fingir cobro ni replicar deuda en integrantes', async () => {
    const household = await family(300);
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    const request = confirmation(preview, household.ids, { plan: true });
    const result = await rpc('confirmar_reincorporacion_familiar', request);
    expect(result).toMatchObject({ balanceAfter: 60000, payment: null, plan: { status: 'active', originalAmount: 60000, remainingFinanced: 60000 } });
    expect(result.categoryCorrections).toHaveLength(4);
    const rows = await members(household.ids);
    expect(rows.map(row => row.status)).toEqual(['active', 'active', 'active', 'active']);
    expect(rows.map(row => row.tier)).toEqual(['socio_familiar', 'grupo_familiar_familiar', 'grupo_familiar_familiar', 'grupo_familiar_familiar']);
    expect(futureCharges(rows)).toEqual([expect.objectContaining({ memberId: household.principalNumber, tierId: 'socio_familiar', addAmount: 70000 })]);
    await assertOneDebt(household.principal, household.children, 60000);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
    expect((await rpc('consultar_plan_reincorporacion', household.children[1])).id).toBe(result.plan.id);
    const after = await snapshot();
    expect((await rpc('confirmar_reincorporacion_familiar', request)).alreadyApplied).toBe(true);
    expect(await snapshot()).toEqual(after);
  });

  it('un fallo en la activación final revierte el cobro y todas las correcciones de categoría', async () => {
    const household = await family(400);
    const request = confirmation(await rpc('preparar_reincorporacion_familiar', household.principal), household.ids);
    await query(`create function pg_temp.reject_category_activation() returns trigger language plpgsql as $$begin
      if new.id='${household.children[2]}' and new.status='active' then raise exception 'Fallo final de familia ficticia'; end if;
      return new; end$$;
      create trigger reject_category_activation before update on members for each row execute function pg_temp.reject_category_activation()`);
    const before = await snapshot();
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toThrow(/Fallo final/);
    expect(await snapshot()).toEqual(before);
  });

  it('un pago insuficiente no corrige ni activa fichas y el mismo request fallido puede completarse', async () => {
    const household = await family(500);
    const request = confirmation(await rpc('preparar_reincorporacion_familiar', household.principal), household.ids);
    request.payment.amount = 50000;
    const before = await snapshot();
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
    request.payment.amount = 60000;
    expect(await rpc('confirmar_reincorporacion_familiar', request)).toMatchObject({ balanceAfter: 0, operational: true });
  });

  it('cambiar el antecedente después de revisar invalida el cierre antes de corregir categorías', async () => {
    const household = await family(600);
    const request = confirmation(await rpc('preparar_reincorporacion_familiar', household.principal), household.ids);
    await query("update members set meta=jsonb_set(meta,'{cuotaCategories}','[\"SOCIO INDIVIDUAL\"]') where id=$1", [household.children[0]]);
    const before = await snapshot();
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toMatchObject({ code: '40001' });
    expect(await snapshot()).toEqual(before);
  });

  it('reincorpora después un integrante pendiente sin volver a cobrar al titular ya operativo', async () => {
    const household = await family(700);
    await rpc('confirmar_reincorporacion_familiar', confirmation(await rpc('preparar_reincorporacion_familiar', household.principal), [household.principal]));
    const preview = await rpc('preparar_reincorporacion_familiar', household.children[0]);
    expect(preview).toMatchObject({ activationOnly: true, canActivateWithoutPayment: true, balance: 0 });
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, [household.principal, household.children[0]]));
    expect(result).toMatchObject({ balanceAfter: 0, payment: null, operational: true });
    expect(result.categoryCorrections.map(row => row.memberId)).toEqual([household.children[0]]);
    const rows = await members(household.ids);
    expect(rows.map(row => row.status)).toEqual(['active', 'active', 'inactive', 'inactive']);
    expect(rows.map(row => row.tier)).toEqual(['socio_familiar', 'grupo_familiar_familiar', 'socio_individual', 'socio_individual']);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(1);
    await assertOneDebt(household.principal, household.children, 0);
  });

  it('un antecedente antiguo no cambia al titular individual ya operativo ni habilita corregir su familia', async () => {
    const household = await family(750, { balance: 0 });
    await query("update members set status='active',meta=meta-'bajaFecha' where id=$1", [household.principal]);
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview).toMatchObject({ activationOnly: true, member: { tier: 'socio_individual', operational: true, categoryCorrection: null } });
    expect(preview.household.filter(row => !row.principal).every(row => !row.eligible && row.categoryCorrection === null)).toBe(true);
    expect(await snapshot()).toEqual(before);
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, [household.principal, household.children[0]]))).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it.each(['fallecimiento', 'duplicado', 'otro grupo', 'deuda propia', 'crédito propio', 'auxiliar abierto', 'no socio', 'categoría ambigua', 'sin antecedente'])(
    'conserva la guarda de %s aunque haya vínculo familiar', async problem => {
    const household = await family(800);
    const child = household.children[0];
    if (problem === 'fallecimiento') await query("update members set meta=meta||'{\"bajaMotivo\":\"Fallecimiento\"}' where id=$1", [child]);
    if (problem === 'duplicado') await query("update members set meta=meta||'{\"historicalDuplicate\":true}' where id=$1", [child]);
    if (problem === 'otro grupo') await query("update members set meta=meta||'{\"familyPrincipalNumber\":\"99998\"}' where id=$1", [child]);
    if (problem === 'deuda propia' || problem === 'crédito propio') {
      await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'adjustment','category-own-balance','cuota_social')", [child, problem === 'deuda propia' ? 1000 : -1000]);
      await query('update members set updated_at=now() where id=$1', [child]);
    }
    if (problem === 'auxiliar abierto') await month(child, 1000);
    if (problem === 'no socio') await query("update members set tier='pileta_no_socio' where id=$1", [child]);
    if (problem === 'categoría ambigua') await query("update members set meta=jsonb_set(meta,'{cuotaCategories}','[\"GRUPO FAMILIAR (Familiar)\",\"SOCIO INDIVIDUAL\"]') where id=$1", [child]);
    if (problem === 'sin antecedente') await query("update members set meta=meta-'cuotaCategories' where id=$1", [child]);
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    if (problem !== 'otro grupo') expect(preview.household.find(row => row.id === child).eligible).toBe(false);
    const before = await snapshot();
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, [household.principal, child]))).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });
});
