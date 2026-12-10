/** Reincorporación general: cuatro familias, categorías, exenciones y auditoría reales.
 * Datos sintéticos; nunca consulta ni modifica registros productivos.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
import { buildFeePeriodCharges } from '../accounting/feeBilling.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const id = n => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const number = n => String(97000 + n);
const actor = id(9999);
const cash = amount => ({ method: 'efectivo', amount, verified: true, reference: '' });
let db;
let client;
let sequence = 0;
const query = (sql, values) => client.query(sql, values);

async function isolated(sql, values) {
  await query('savepoint general_call');
  try {
    const result = await query(sql, values);
    await query('release savepoint general_call');
    return result;
  } catch (error) {
    await query('rollback to savepoint general_call');
    await query('release savepoint general_call');
    throw error;
  }
}

async function rpc(name, value) {
  return (await isolated(`select public.${name}($1) result`, [typeof value === 'object' ? JSON.stringify(value) : value])).rows[0].result;
}

async function seed(n, { balance = 0, principal = number(n), categories = ['SOCIO FAMILIAR'],
  tier = 'socio_individual', status = 'inactive' } = {}) {
  const meta = { familyGroupName: `Familia ficticia ${principal || number(n)}`,
    cuotaCategories: categories, fechaAltaRaw: '2020-03-05',
    regularidadCertificates: [{ year: 2026, status: 'verified' }] };
  if (principal) meta.familyPrincipalNumber = principal;
  if (status === 'inactive') Object.assign(meta, { bajaFecha: '2026-09-22', bajaMotivo: 'Baja voluntaria ficticia' });
  await query(`insert into members(id,member_number,full_name,status,tier,joined_at,birth_date,meta)
    values($1,$2,$3,$4,$5,'2020-03-05',$6,$7)`,
  [id(n), number(n), `Persona ficticia ${number(n)}`, status, tier,
    principal === number(n) ? '1990-01-15' : '2015-01-15', meta]);
  if (balance) {
    await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')", [id(n), balance, `general-opening:${number(n)}`]);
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
  [`general-month:${memberNumber}`, memberNumber, amount]);
}

const TYPES = [
  { name: 'familiar', principalTier: 'socio_familiar', childTier: 'grupo_familiar_familiar',
    principalCategory: 'SOCIO FAMILIAR', childCategory: 'GRUPO FAMILIAR (Familiar)', nextFee: 70000 },
  { name: 'AMET', principalTier: 'socio_familiar_amet', childTier: 'grupo_familiar_amet',
    principalCategory: 'SOCIO FAMILIAR (AMET)', childCategory: 'GRUPO FAMILIAR (AMET)', nextFee: 68250 },
  { name: 'vitalicio', principalTier: 'socio_vitalicio', childTier: 'grupo_familiar_vitalicio',
    principalCategory: 'SOCIO (Vitalicio)', childCategory: 'GRUPO FAMILIAR (Vitalicio)', nextFee: 0 },
  { name: 'fundador', principalTier: 'fundador', childTier: 'grupo_familiar_fundador',
    principalCategory: 'FUNDADOR', childCategory: 'GRUPO FAMILIAR FUNDADOR', nextFee: 0 },
];

async function family(n, type = TYPES[0], { legacy = false, legacyPrincipal = legacy, legacyChild = legacy, active = false, balance = type.nextFee ? 60000 : 0,
  principalServices = [], childServices = [], childFirst = false } = {}) {
  const holderN = n + (childFirst ? 1 : 0);
  const childN = n + (childFirst ? 0 : 1);
  const principal = await seed(holderN, { balance, categories: [type.principalCategory, ...principalServices],
    tier: legacyPrincipal ? 'socio_individual' : type.principalTier, status: active ? 'active' : 'inactive' });
  const child = await seed(childN, { principal: number(holderN), categories: [type.childCategory, ...childServices],
    tier: legacyChild ? 'socio_individual' : type.childTier });
  return { principal, children: [child], child, ids: [principal, child], principalNumber: number(holderN), type };
}

function confirmation(preview, ids, { plan = false } = {}) {
  return { memberId: preview.member.id, requestId: `fixture-general-${++sequence}`, snapshot: preview.snapshot,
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
    'plans',(select jsonb_agg(to_jsonb(p) order by p.id) from app_private.reinstatement_plans p),
    'installments',(select jsonb_agg(to_jsonb(i) order by i.id) from app_private.reinstatement_installments i),
    'agreements',(select jsonb_agg(to_jsonb(a) order by a.id) from inactive_reinstatement_agreements a),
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
  db = await startEmbeddedPostgres({ label: 'family-reinstatement-general', poolMax: 2,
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
      {"id":"socio_familiar","name":"SOCIO FAMILIAR (Titular)","monthlyDues":70000,"isActive":true},
      {"id":"socio_familiar_amet","name":"SOCIO FAMILIAR (AMET)","monthlyDues":70000,"isActive":true},
      {"id":"socio_individual","name":"SOCIO INDIVIDUAL","monthlyDues":40000,"isActive":true},
      {"id":"socio_vitalicio","name":"SOCIO (Vitalicio)","monthlyDues":0,"isActive":true},
      {"id":"fundador","name":"FUNDADOR","monthlyDues":0,"isActive":true},
      {"id":"grupo_familiar_familiar","name":"GRUPO FAMILIAR","monthlyDues":70000,"isActive":true},
      {"id":"grupo_familiar_amet","name":"GRUPO FAMILIAR (AMET)","monthlyDues":70000,"isActive":true},
      {"id":"grupo_familiar_vitalicio","name":"GRUPO FAMILIAR (Vitalicio)","monthlyDues":0,"isActive":true},
      {"id":"grupo_familiar_fundador","name":"GRUPO FAMILIAR FUNDADOR","monthlyDues":0,"isActive":true},
      {"id":"turf","name":"TURF","monthlyDues":0,"isActive":true},
      {"id":"abono_tenis","name":"ABONO TENIS","monthlyDues":12000,"isActive":true}]');
    create table public.member_adherents(id uuid primary key, member_id uuid references public.members);
    create table public.profiles(id uuid primary key,full_name text);
    create table public.lila_grupo_familiar(member_number text primary key,principal_number text,corte date default '2026-11-03');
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
  // La exención productiva contempla también cuotaCategories y la comisión del hogar.
  const exemptions = read('../../../supabase/migrations/20261203110000_comision_hogar_sin_cuota.sql');
  await query(exemptions.slice(0, exemptions.indexOf('insert into public.member_dues_entries')));
  // Cargamos el tipo/vista y las funciones reales de auditoría, sin duplicar su trigger/eventos.
  const originalAudit = read('../../../supabase/migrations/20261206100729_auditoria_familias_inactivos.sql');
  await query(originalAudit.slice(originalAudit.indexOf('create view app_private.family_audit_cases')));
  const scopedAudit = read('../../../supabase/migrations/20261206104205_acelerar_busqueda_padron_y_auditoria.sql');
  await query(scopedAudit.slice(scopedAudit.indexOf('create function app_private.family_audit_cases_for')));
  await query(read('../../../supabase/migrations/20261209144714_reincorporacion_familiar_atomica.sql'));
  await query(read('../../../supabase/migrations/20261209153754_reincorporacion_actualizacion_70000_por_mes.sql'));
  await query(read('../../../supabase/migrations/20261209161928_reincorporacion_categorias_familiares_verificadas.sql'));
  const migration = read('../../../supabase/migrations/20261209171100_reincorporacion_todos_los_grupos.sql');
  if (!migration.trim()) throw new Error('La migración general todavía está vacía.');
  await query(migration);
  await query(migration);
  const administrative = read('../../../supabase/migrations/20261209230552_reincorporacion_administrativa_con_deuda.sql');
  await query(administrative);
  await query(administrative);
  await query(read('../../../supabase/migrations/20261210001819_reincorporacion_familia_en_un_tramite.sql'));
  await query(read('../../../supabase/migrations/20261210120000_reincorporacion_meses_lila_criterio_10617.sql'));
  const suggestions = read('../../../supabase/migrations/20261210130000_reincorporacion_integrantes_sugeridos_lila.sql');
  await query(suggestions);
  await query(suggestions);
  await query('truncate app_private.family_link_suggestions');
}, 180000);

beforeEach(async () => {
  await query('begin');
  await query("select set_config('test.role','admin',true),set_config('test.uid',$1,true),set_config('test.today','2026-12-09',true)", [actor]);
});
afterEach(async () => { if (client) await query('rollback'); });
afterAll(async () => { client?.release(); if (db) await stopEmbeddedPostgres(db); }, 180000);

describe('reincorporación general de grupos familiares', () => {
  it.each([false, true])('prepara el grupo sin escrituras, revierte un cierre fallido y reintenta una sola vez (histórico %s)', async historical => {
    const holder = await seed(710, { balance: 60000, categories: historical ? ['SOCIO FAMILIAR'] : ['SOCIO INDIVIDUAL'] });
    const child = await seed(711, { principal: null, categories: historical ? ['GRUPO FAMILIAR'] : ['SOCIO INDIVIDUAL'] });
    const promote = !historical;
    let historyVersion = null;
    if (historical) {
      await query('insert into lila_grupo_familiar(member_number,principal_number) values($1,$2)', [number(711), number(710)]);
      historyVersion = (await query('select version from app_private.family_audit_cases_for(array[$1::uuid])', [child])).rows[0].version;
    }
    const before = await members([holder, child]);
    const preview = await rpc('preparar_reincorporacion_familiar', holder);
    const check = (await isolated('select public.revisar_integrante_reincorporacion($1,$2,$3,$4) as person',
      [holder, child, promote, historyVersion])).rows[0].person;
    expect(check.toTier).toBe('grupo_familiar_familiar');
    expect(await members([holder, child])).toEqual(before);
    const payload = { ...confirmation(preview, [holder, child]), familyDraft: { promote, links: [
      { id: child, version: check.version, historyVersion, reason: 'Vínculo documentado para la prueba' },
    ] } };
    const confirm = input => rpc('confirmar_reincorporacion_con_vinculos', input);
    await expect(confirm({ ...payload, payment: cash(1) })).rejects.toThrow();
    expect(await members([holder, child])).toEqual(before);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
    const saved = await confirm(payload);
    expect(saved.balanceAfter).toBe(0);
    expect(saved.familyChanges.find(row => row.memberId === child).toPrincipal).toBe(number(710));
    expect((await query('select status,tier,meta from members where id=$1', [child])).rows[0]).toMatchObject({
      status: 'active', tier: 'grupo_familiar_familiar', meta: { familyPrincipalNumber: number(710) },
    });
    expect((await confirm(payload)).alreadyApplied).toBe(true);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(1);
    await expect(confirm({ ...payload, reason: 'Otro motivo diferente' })).rejects.toMatchObject({ code: '23505' });
  });

  it('reincorpora dos integrantes seleccionados con una regularización y conserva íntegra la deuda del titular', async () => {
    await query("select set_config('test.role','superadmin',true)");
    const holder = await seed(730,{categories:['SOCIO INDIVIDUAL'],balance:60000});
    const children = [await seed(731,{principal:null,categories:['SOCIO INDIVIDUAL']}),
      await seed(732,{principal:null,categories:['SOCIO INDIVIDUAL'],status:'active'})];
    const preview = await rpc('preparar_reincorporacion_familiar',holder);
    const links = [];
    for (const child of children) {
      const check = (await query('select public.revisar_integrante_reincorporacion($1,$2,true,null) p',[holder,child])).rows[0].p;
      links.push({id:child,version:check.version,reason:'Solicitud familiar verificada'});
    }
    const input = {...confirmation(preview,[holder,...children]), payment:null,resolution:'administrative',familyDraft:{promote:true,links}};
    const saved = await rpc('confirmar_reincorporacion_con_vinculos',input);
    expect(saved.familyChanges).toHaveLength(3);
    expect(saved.balanceAfter).toBe(60000);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
    expect((await members(children)).every(c => c.status==='active' && c.meta.familyPrincipalNumber===number(730))).toBe(true);
  });

  it('rechaza otra titularidad, un saldo propio y la selección desactualizada antes de registrar el grupo', async () => {
    const h = await seed(720, { tier: 'socio_familiar' });
    let c = await seed(721, { principal: number(722), categories: ['GRUPO FAMILIAR'] });
    const inspect = () => isolated('select public.revisar_integrante_reincorporacion($1,$2,false,null) as person', [h,c]);
    await expect(inspect()).rejects.toThrow(/grupo anterior/);
    await query("update members set meta=meta-'familyPrincipalNumber' where id=$1", [c]);
    await expect(inspect()).rejects.toThrow(/grupo anterior/);
    c = await seed(723, { principal: null, categories: ['GRUPO FAMILIAR'] });
    const preview = await rpc('preparar_reincorporacion_familiar',h);
    const candidate = (await inspect()).rows[0].person;
    const payload = { ...confirmation(preview,[h,c]), familyDraft:{ promote:false,
      links:[{ id:c, version:candidate.version, reason:'Identidad verificada' }] } };
    await query("update members set full_name='Nombre corregido' where id=$1",[c]);
    await expect(rpc('confirmar_reincorporacion_con_vinculos',payload)).rejects.toMatchObject({code:'40001'});
    await month(c,12000);
    await expect(inspect()).rejects.toThrow(/pendientes/);
    await query("select set_config('test.role','cashier',true)");
    await expect(inspect()).rejects.toMatchObject({code:'42501'});
    await expect(rpc('confirmar_reincorporacion_con_vinculos',payload)).rejects.toMatchObject({code:'42501'});
  });

  it('reactiva con deuda exigible solo bajo autorización administrativa y conserva todas las partidas', async () => {
    const group = await family(600, TYPES[0], { balance: 416000.06 });
    const prepare = () => rpc('preparar_reincorporacion_familiar', group.principal);
    const confirm = payload => rpc('confirmar_reincorporacion_familiar', payload);
    let preview = await prepare();
    expect(preview.canReinstateWithOpenDebt).toBe(false);
    const requestFor = data => ({ ...confirmation(data, group.ids), resolution: 'administrative', payment: null });
    await expect(confirm(requestFor(preview))).rejects.toMatchObject({ code: '42501' });
    await query("select set_config('test.role','superadmin',true)");
    preview = await prepare();
    expect(preview.canReinstateWithOpenDebt).toBe(true);
    const request = requestFor(preview);
    for (const extra of [{ payment: cash(1) }, { updateDebt: true }, { plan: {} }, { discount: { amount: 1 } }]) {
      await expect(confirm({ ...request, ...extra })).rejects.toMatchObject({ code: '22023' });
    }
    const before = await snapshot();
    const result = await confirm(request);
    expect(result).toMatchObject({ resolution: 'administrative', operational: true, balanceAfter: 416000.06, payment: null, plan: null });
    expect((await members(group.ids)).every(row => row.status === 'active')).toBe(true);
    const after = await snapshot();
    for (const key of ['entries','ledger','periods','payments','plans','installments','journals','cases']) {
      expect(after[key]).toEqual(before[key]);
    }
    await assertOneDebt(group.principal, group.children, 416000.06);
    expect((await confirm(request)).alreadyApplied).toBe(true);
    expect(await snapshot()).toEqual(after);
  });

  it.each(TYPES)('confirma la familia $name ya categorizada sin exigir acuerdos propios a sus integrantes', async type => {
    const household = await family(100, type);
    const preview = await rpc('preparar_reincorporacion_familiar', household.child);
    expect(preview).toMatchObject({ member: { id: household.principal }, needsFamilyReview: false, blockers: [] });
    expect(preview.household.every(person => person.eligible)).toBe(true);
    const request = confirmation(preview, household.ids);
    const result = await rpc('confirmar_reincorporacion_familiar', request);
    expect(result).toMatchObject({ operational: true, balanceAfter: 0, categoryCorrections: [] });
    expect(result.payment).toEqual(type.nextFee ? expect.objectContaining({ amount: 60000 }) : null);
    const rows = await members(household.ids);
    expect(rows.map(row => [row.status, row.tier])).toEqual([['active', type.principalTier], ['active', type.childTier]]);
    expect((await query('select count(*)::int n from inactive_reinstatement_agreements where member_id=$1', [household.child])).rows[0].n).toBe(0);
    await assertOneDebt(household.principal, household.children, 0);
    const charges = futureCharges(rows);
    if (type.nextFee) expect(charges).toEqual([expect.objectContaining({ memberId: household.principalNumber, tierId: type.principalTier, addAmount: type.nextFee })]);
    else expect(charges).toEqual([]);
    const saved = await snapshot();
    expect((await rpc('confirmar_reincorporacion_familiar', request)).alreadyApplied).toBe(true);
    expect(await snapshot()).toEqual(saved);
  });

  it.each(TYPES)('normaliza la familia $name documentada que fue migrada como individual, sin alterar su exención', async type => {
    const household = await family(200, type, { legacy: true });
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview).toMatchObject({ needsFamilyReview: false, blockers: [] });
    expect(preview.member.categoryCorrection).toMatchObject({ fromTier: 'socio_individual', toTier: type.principalTier });
    expect(preview.household.find(person => person.id === household.child)).toMatchObject({
      eligible: true, categoryCorrection: { fromTier: 'socio_individual', toTier: type.childTier },
    });
    expect(await snapshot()).toEqual(before);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids));
    expect(result.categoryCorrections).toHaveLength(2);
    const rows = await members(household.ids);
    expect(rows.map(row => [row.tier, row.status])).toEqual([[type.principalTier, 'active'], [type.childTier, 'active']]);
    expect(rows[0].meta.cuotaCategories).toEqual([type.principalCategory]);
    expect(rows[1].meta.cuotaCategories).toEqual([type.childCategory]);
    expect(rows.every(row => row.meta.familyPrincipalNumber === household.principalNumber)).toBe(true);
    await assertOneDebt(household.principal, household.children, 0);
    const charges = futureCharges(rows);
    expect(charges).toEqual(type.nextFee
      ? [expect.objectContaining({ memberId: household.principalNumber, tierId: type.principalTier, addAmount: type.nextFee })]
      : []);
  });

  it.each(TYPES)('acepta la familia $name con titular migrado y un integrante ya categorizado correctamente', async type => {
    const household = await family(250, type, { legacyPrincipal: true });
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview.blockers).toEqual([]);
    expect(preview.household.find(person => person.id === household.child)).toMatchObject({
      eligible: true, categoryCorrection: null,
    });
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids));
    expect(result).toMatchObject({ operational: true, balanceAfter: 0 });
    expect(result.categoryCorrections.map(row => row.memberId)).toEqual([household.principal]);
    const rows = await members(household.ids);
    expect(rows.map(row => [row.tier, row.status])).toEqual([[type.principalTier, 'active'], [type.childTier, 'active']]);
    await assertOneDebt(household.principal, household.children, 0);
  });

  it.each(TYPES)('con titular $name activo, reincorpora al integrante sin otro cobro ni cambio en la cuenta del titular', async type => {
    const household = await family(300, type, { active: true, balance: 0 });
    const principalBefore = (await members([household.principal]))[0];
    const preview = await rpc('preparar_reincorporacion_familiar', household.child);
    expect(preview).toMatchObject({ activationOnly: true, canActivateWithoutPayment: true, blockers: [] });
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids));
    expect(result).toMatchObject({ payment: null, plan: null, operational: true });
    expect((await members([household.principal]))[0]).toEqual(principalBefore);
    expect((await members([household.child]))[0]).toMatchObject({ tier: type.childTier, status: 'active' });
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
    expect((await query('select count(*)::int n from inactive_reinstatement_agreements')).rows[0].n).toBe(0);
  });

  it.each(TYPES.slice(0, 2))('financia la deuda de la familia $name sin crear un pago ficticio ni cuotas sociales en integrantes', async type => {
    const household = await family(400, type, { legacy: true });
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids, { plan: true }));
    expect(result).toMatchObject({ payment: null, balanceAfter: 60000, operational: true, plan: { status: 'active', remainingFinanced: 60000 } });
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
    expect((await query('select count(*)::int n from inactive_reinstatement_agreements where member_id=$1', [household.child])).rows[0].n).toBe(0);
    expect((await rpc('consultar_plan_reincorporacion', household.child)).id).toBe(result.plan.id);
    await assertOneDebt(household.principal, household.children, 60000);
    expect(futureCharges(await members(household.ids))).toEqual([
      expect.objectContaining({ memberId: household.principalNumber, tierId: type.principalTier, addAmount: type.nextFee }),
    ]);
  });

  it.each(['TURF', 'ESCUELA TENIS (Socio)'])('conserva el servicio %s y el abono de tenis al corregir la categoría social', async service => {
    const household = await family(500, TYPES[0], { legacy: true, principalServices: [service], childServices: ['ABONO TENIS'] });
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview.blockers).toEqual([]);
    expect(preview.household.every(person => person.eligible)).toBe(true);
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids));
    const rows = await members(household.ids);
    expect(rows[0].meta.cuotaCategories).toEqual(['SOCIO FAMILIAR', service]);
    expect(rows[1].meta.cuotaCategories).toEqual(['GRUPO FAMILIAR (Familiar)', 'ABONO TENIS']);
    expect(futureCharges(rows)).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberId: household.principalNumber, tierId: 'socio_familiar', addAmount: 70000 }),
      expect.objectContaining({ memberId: household.principalNumber, tierId: 'abono_tenis', addAmount: 12000 }),
    ]));
    expect(futureCharges(rows)).toHaveLength(2);
  });

  it.each([
    ['otra categoría social', ['SOCIO FAMILIAR', 'SOCIO INDIVIDUAL']],
    ['servicio desconocido', ['SOCIO FAMILIAR', 'SERVICIO FICTICIO SIN CATEGORÍA']],
    ['categoría no socio', ['SOCIO FAMILIAR', 'COLONIA (No Socio)']],
  ])('no usa %s como permiso para recategorizar una familia', async (_label, categories) => {
    const household = await family(600, TYPES[0], { legacy: true });
    await query("update members set meta=jsonb_set(meta,'{cuotaCategories}',$2) where id=$1", [household.principal, JSON.stringify(categories)]);
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    expect(preview.member.categoryCorrection).toBeNull();
    expect(preview.household.find(person => person.id === household.child).eligible).toBe(false);
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids))).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it.each(TYPES)('deriva al integrante $name sin titular hacia la auditoría y no lo convierte en titular individual', async type => {
    const orphan = await seed(700, { principal: null, categories: [type.childCategory] });
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', orphan);
    expect(preview).toMatchObject({ needsFamilyReview: true, member: { id: orphan, tier: 'socio_individual', categoryCorrection: null } });
    expect(preview.blockers.join(' ')).toMatch(/titular|vínculo/i);
    expect(preview.household.find(person => person.id === orphan).eligible).toBe(false);
    const row = (await query('select * from app_private.family_audit_cases_for($1)', [[orphan]])).rows[0];
    expect(row.signals).toContain('integrante_sin_titular');
    expect(row.candidate).toBeNull();
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, [orphan]))).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it.each(['ausente', 'cadena'])('un titular externo %s devuelve revisión orientada, incluso si falta el antecedente de categoría', async issue => {
    const targetNumber = number(760);
    if (issue === 'cadena') await seed(760, { principal: number(762), categories: [] });
    const orphan = await seed(761, { principal: targetNumber, categories: [] });
    const before = await snapshot();
    const preview = await rpc('preparar_reincorporacion_familiar', orphan);
    expect(preview.needsFamilyReview).toBe(true);
    expect(preview.blockers.join(' ')).toMatch(/vínculo|titular/i);
    expect(preview.blockers.join(' ')).toMatch(/Revisión vínculos/);
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, [...new Set([preview.member.id, orphan])]))).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it('la auditoría corrige un vínculo documentado y permite luego reincorporar sin asignar deuda al integrante', async () => {
    const principal = await seed(800, { tier: 'socio_familiar', status: 'active' });
    const orphan = await seed(801, { principal: null, categories: ['GRUPO FAMILIAR (Familiar)'] });
    await query('insert into lila_grupo_familiar(member_number,principal_number) values($1,$2)', [number(801), number(800)]);
    const before = (await members([orphan]))[0];
    const review = (await query('select * from app_private.family_audit_cases_for($1)', [[orphan]])).rows[0];
    expect(review).toMatchObject({ candidate: number(800), block_reason: null });
    expect(review.signals).toContain('integrante_sin_titular');
    await query("select resolver_auditoria_familiar($1,$2,'corregir',$3,'Constancia familiar ficticia verificada')", [orphan, review.version, number(800)]);
    const linked = (await members([orphan]))[0];
    expect(linked).toMatchObject({ status: before.status, tier: before.tier, outstanding_balance: before.outstanding_balance });
    expect(linked.meta.cuotaCategories).toEqual(before.meta.cuotaCategories);
    expect(linked.meta.familyPrincipalNumber).toBe(number(800));
    const preview = await rpc('preparar_reincorporacion_familiar', orphan);
    expect(preview).toMatchObject({ needsFamilyReview: false, blockers: [], member: { id: principal }, activationOnly: true });
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview, [principal, orphan]));
    expect((await members([orphan]))[0]).toMatchObject({ status: 'active', tier: 'grupo_familiar_familiar' });
    await assertOneDebt(principal, [orphan], 0);
    expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
  });

  it('un fallo final de activación AMET revierte plan, categorías, auditoría y fichas completas', async () => {
    const household = await family(900, TYPES[1], { legacy: true });
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    await query("create function pg_temp.reject_general_activation() returns trigger language plpgsql as $$begin if new.tier='grupo_familiar_amet' and new.status='active' then raise exception 'Fallo final general ficticio'; end if; return new; end$$; create trigger reject_general_activation before update on members for each row execute function pg_temp.reject_general_activation()");
    const before = await snapshot();
    await expect(rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids, { plan: true }))).rejects.toThrow(/Fallo final general/);
    expect(await snapshot()).toEqual(before);
  });

  it('normaliza y activa una familia AMET aunque el UUID del integrante preceda al titular', async () => {
    const household = await family(1000, TYPES[1], { legacy: true, childFirst: true });
    expect(household.child < household.principal).toBe(true);
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    const result = await rpc('confirmar_reincorporacion_familiar', confirmation(preview, household.ids, { plan: true }));
    expect(result).toMatchObject({ operational: true, payment: null, plan: { remainingFinanced: 60000 } });
    expect((await members(household.ids)).every(row => row.status === 'active')).toBe(true);
    expect((await members([household.child]))[0].tier).toBe('grupo_familiar_amet');
    expect((await members([household.principal]))[0].tier).toBe('socio_familiar_amet');
    await assertOneDebt(household.principal, household.children, 60000);
  });

  it('la llamada directa legacy no puede reincorporar sólo al hijo AMET con titular inactivo y deuda sin resolver', async () => {
    const household = await family(1050, TYPES[1]);
    const before = await snapshot();
    await expect(isolated('select reincorporar_socio($1,$2,$3)', [household.child, [household.child], 'fixture-direct-child-only'])).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it('un acuerdo previo del integrante no elude la deuda exigible del titular activo en legacy', async () => {
    const household = await family(1070, TYPES[1], { active: true, balance: 60000 });
    await query("select register_inactive_reinstatement_agreement($1,'fixture-child-approval','aprobado',0,'Documento ficticio de integrante',public.club_today(),'Acuerdo individual histórico ficticio','{}'::text[],$2)", [household.child, household.principalNumber]);
    const before = await snapshot();
    await expect(isolated('select reincorporar_socio($1,$2,$3)', [household.principal, household.ids, 'fixture-direct-active-debt'])).rejects.toMatchObject({ code: '22023' });
    expect(await snapshot()).toEqual(before);
  });

  it.each(['al día', 'vencido', 'saldo no cubierto'])('la llamada legacy respeta el plan del titular activo: %s', async scenario => {
    const household = await family(1080, TYPES[1]);
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    await rpc('confirmar_reincorporacion_familiar', confirmation(preview, [household.principal], { plan: true }));
    if (scenario === 'vencido') await query("select set_config('test.today','2027-02-21',true)");
    if (scenario === 'saldo no cubierto') {
      await query("insert into member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,1000,'charge','general-new-social-balance','cuota_social')", [household.principal]);
      await query('update members set updated_at=now() where id=$1', [household.principal]);
    }
    const principalBefore = (await members([household.principal]))[0];
    const before = await snapshot();
    const call = () => isolated('select reincorporar_socio($1,$2,$3)', [household.principal, household.ids, 'fixture-direct-active-plan']);
    if (scenario === 'al día') {
      await call();
      expect((await members([household.child]))[0]).toMatchObject({ status: 'active', tier: 'grupo_familiar_amet' });
      expect((await members([household.principal]))[0]).toEqual(principalBefore);
      expect((await query('select count(*)::int n from member_payments')).rows[0].n).toBe(0);
      expect((await query('select count(*)::int n from app_private.reinstatement_plans')).rows[0].n).toBe(1);
    } else {
      await expect(call()).rejects.toMatchObject({ code: '22023' });
      expect(await snapshot()).toEqual(before);
    }
  });

  it('sigue reservando preparación y confirmación a Administración y Superadmin', async () => {
    const household = await family(1100, TYPES[1]);
    const preview = await rpc('preparar_reincorporacion_familiar', household.principal);
    const request = confirmation(preview, household.ids);
    await query("select set_config('test.role','cashier',true)");
    const before = await snapshot();
    await expect(rpc('preparar_reincorporacion_familiar', household.principal)).rejects.toMatchObject({ code: '42501' });
    await expect(rpc('confirmar_reincorporacion_familiar', request)).rejects.toMatchObject({ code: '42501' });
    expect(await snapshot()).toEqual(before);
  });
});

describe('integrantes sugeridos por la baja familiar de LILA', () => {
  const suggest = async (child, holder, method = 'misma_baja_y_apellido') => query(
    'insert into app_private.family_link_suggestions(member_number,principal_number,method) values($1,$2,$3)', [child, holder, method]);

  it('propone a los integrantes sin vínculo y, tras revisarlos, reincorpora el grupo con su categoría familiar', async () => {
    const holder = await seed(900, { categories: ['SOCIO FAMILIAR'], balance: 60000 });
    const children = [await seed(901, { principal: null, categories: ['GRUPO FAMILIAR (Familiar)'] }),
      await seed(902, { principal: null, categories: ['GRUPO FAMILIAR (Familiar)', 'ABONO TENIS'] })];
    const linkedElsewhere = await seed(903, { principal: number(800), categories: ['GRUPO FAMILIAR (Familiar)'] });
    const activeOne = await seed(904, { principal: null, categories: ['GRUPO FAMILIAR (Familiar)'], status: 'active' });
    for (const n of [901, 902, 903, 904]) await suggest(number(n), number(900));
    await suggest(number(902), number(899), 'uno_de_varios_candidatos');
    const before = await snapshot();
    const rows = await rpc('sugerir_integrantes_reincorporacion', holder);
    expect(rows.map(row => row.memberNumber)).toEqual([number(901), number(902)]);
    expect(rows.find(row => row.memberNumber === number(902))).toMatchObject({ method: 'misma_baja_y_apellido', otherCandidates: 1, balance: 0 });
    expect(rows.some(row => [linkedElsewhere, activeOne].includes(row.id))).toBe(false);
    expect(await snapshot()).toEqual(before);
    const preview = await rpc('preparar_reincorporacion_familiar', holder);
    const links = [];
    for (const child of children) {
      const check = (await query('select public.revisar_integrante_reincorporacion($1,$2,false,null) p', [holder, child])).rows[0].p;
      expect(check).toMatchObject({ toTier: 'grupo_familiar_familiar', eligible: true });
      links.push({ id: child, version: check.version, reason: 'Misma fecha de baja familiar y mismo apellido que el titular' });
    }
    const saved = await rpc('confirmar_reincorporacion_con_vinculos', { ...confirmation(preview, [holder, ...children]), familyDraft: { promote: false, links } });
    expect(saved.balanceAfter).toBe(0);
    const after = await members([holder, ...children]);
    expect(after.map(m => [m.member_number, m.status, m.tier, m.meta.familyPrincipalNumber])).toEqual([
      [number(900), 'active', 'socio_familiar', number(900)],
      [number(901), 'active', 'grupo_familiar_familiar', number(900)],
      [number(902), 'active', 'grupo_familiar_familiar', number(900)]]);
    expect(await rpc('sugerir_integrantes_reincorporacion', holder)).toEqual([]);
  });

  it('sólo Administración consulta las sugerencias', async () => {
    const holder = await seed(910, { categories: ['SOCIO FAMILIAR'] });
    await query("select set_config('test.role','socio',true)");
    await expect(rpc('sugerir_integrantes_reincorporacion', holder)).rejects.toMatchObject({ code: '42501' });
  });
});
