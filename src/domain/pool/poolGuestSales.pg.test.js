/** PostgreSQL descartable; sólo fixtures, sin conexión a Supabase. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = file => readFileSync(new URL('../../../supabase/migrations/' + file, import.meta.url), 'utf8');
const ADMIN = '11111111-1111-4111-8111-000000000001';
const OTHER = '11111111-1111-4111-8111-000000000002';
const POOL_ONLY = '11111111-1111-4111-8111-000000000003';
const settings = { guestEnabled: true, guestTariffApproved: true, guestWithPoolFee: 40000,
  guestWithoutPoolFee: 20000, maxGuestsPerMember: 3, memberSeasonFee: 90000, maxPayingPerHousehold: 4 };
let db;
let sequence = 980000;
const query = (sql, params = []) => db.pool.query(sql, params);

async function asActor(sql, params = [], actor = ADMIN) {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('test.uid',$1,true)", [actor || '']);
    await client.query('set local role authenticated');
    const result = await client.query(sql, params);
    await client.query('commit');
    return result.rows[0]?.result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally { client.release(); }
}

async function host({ attended = true, status = 'active' } = {}) {
  const id = randomUUID(), number = String(sequence++);
  await query('insert into members(id,member_number,full_name,status,birth_date) values($1,$2,$3,$4,$5)',
    [id, number, 'Anfitrión ficticio', status, '1980-01-01']);
  if (attended) await query("insert into pool_accesses(access_date,kind,member_id,member_number,payment_method,meta) values(club_today(),'member',$1,$2,'asistencia','{\"entered\":true}')", [id, number]);
  return { id, number };
}

function input(person, overrides = {}) {
  return { request: randomUUID(), host: person.id, name: 'Invitado ficticio', withPool: true, total: 40000,
    tenders: [{ method: 'efectivo', amount: 20000 }, { method: 'transferencia', bankId: 'macro', amount: 20000 }], ...overrides };
}

const sale = (form, actor) => asActor('select record_pool_guest_sale($1,$2,$3,$4,$5,$6) result',
  [form.request, form.host, form.name, form.withPool, form.total, JSON.stringify(form.tenders)], actor);
const receipt = (journal, request = null, actor) => asActor('select pool_sale_receipt($1,$2) result', [journal, request], actor);
const configure = value => query("update app_settings set value=$1 where key='pool'", [value]);
async function written(request) {
  return (await query(`select
    (select count(*)::int from journal_entries where source_id=$1) journals,
    (select count(*)::int from cash_movements m join journal_entries j on j.id=m.journal_entry_id where j.source_id=$1) cash,
    (select count(*)::int from pool_accesses a join journal_entries j on j.id=a.journal_entry_id where j.source_id=$1) passes,
    (select count(*)::int from app_private.pool_counter_sales where request_id=$1) receipts`, [request])).rows[0];
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'jockey-pool-sales', poolMax: 4,
    clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='] } });
  await query(`
    create schema auth; create schema app_private;
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create function has_staff_access() returns boolean language sql stable as $$ select auth.uid() in ('${ADMIN}','${POOL_ONLY}') $$;
    create function has_capability(cap text) returns boolean language sql stable as $$
      select auth.uid()='${ADMIN}' or (auth.uid()='${POOL_ONLY}' and cap='pool.operate') $$;
    create function club_today() returns date language sql stable as $$ select (timestamptz '2026-12-10 01:30:00+00' at time zone 'America/Argentina/Buenos_Aires')::date $$;
    create table members(id uuid primary key,member_number text unique,full_name text,status text,birth_date date,
      meta jsonb default '{}',outstanding_balance numeric default 0,next_due_date date);
    create function member_is_operational(m members) returns boolean language sql stable as $$ select m.status='active' $$;
    create function member_household_has_commission(m members) returns boolean language sql stable as $$ select false $$;
    create function colonia_household_key(mid uuid) returns text language sql stable as $$
      select coalesce(nullif(meta->>'familyPrincipalNumber',''),member_number) from members where id=mid $$;
    create table app_settings(key text primary key,value jsonb);
    create table fiscal_periods(id uuid primary key default gen_random_uuid(),starts_on date,ends_on date,is_closed boolean default false);
    insert into fiscal_periods(starts_on,ends_on) values('2026-01-01','2026-12-31');
    create table chart_of_accounts(id uuid primary key default gen_random_uuid(),code text unique,name text,
      is_active boolean default true,is_postable boolean default true);
    insert into chart_of_accounts(code,name) values('1.1.01','Caja'),('1.1.03','Macro'),('1.1.08','MP'),('1.1.09','Tarjetas'),
      ('4.1.02','Pileta'),('4.1.03','Portería'),('4.1.05','Financiación');
    create table journal_entries(id uuid primary key default gen_random_uuid(),fiscal_period_id uuid,entry_date date,
      concept text,status text,source_module text,source_id uuid,created_by uuid,posted_at timestamptz,posted_by uuid,voided_at timestamptz);
    create unique index journal_source on journal_entries(source_module,source_id);
    create table journal_lines(id uuid primary key default gen_random_uuid(),journal_entry_id uuid references journal_entries,
      account_id uuid references chart_of_accounts,line_order int,debit numeric,credit numeric,memo text);
    create table cash_registers(id uuid primary key default gen_random_uuid(),account_id uuid,is_active boolean default true);
    insert into cash_registers(account_id) select id from chart_of_accounts where code='1.1.01';
    create table cash_sessions(id uuid primary key default gen_random_uuid(),cash_register_id uuid,status text,opened_at timestamptz default now());
    insert into cash_sessions(cash_register_id,status) select id,'open' from cash_registers;
    create table cash_movements(id uuid primary key default gen_random_uuid(),cash_session_id uuid,movement_type text,amount numeric,
      concept text,related_account_id uuid,member_id uuid,created_by uuid,journal_entry_id uuid references journal_entries);
    create table mp_intents(id uuid primary key,member_id uuid,status text,applied_at timestamptz,meta jsonb);
    create function record_pool_canon(numeric,text,uuid,date,text,text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    create function record_pool_canon_impl(numeric,text,uuid,date,text,text) returns jsonb language sql as $$ select '{}'::jsonb $$;
    grant execute on function record_pool_canon(numeric,text,uuid,date,text,text),record_pool_canon_impl(numeric,text,uuid,date,text,text) to service_role;
  `);
  await query(read('20260927190000_pool_accesses.sql'));
  const pos = read('20261121180000_pos_financing_server_authority.sql');
  await query(pos.slice(pos.indexOf('create or replace function public.payment_plans_catalog'),
    pos.indexOf('-- 4) Resolver cuenta')));
  await query(read('20261206092732_pileta_cobro_familiar_atomico.sql'));
  await query(read('20261206122537_pileta_tope_familiar_temporada.sql'));
  await query(read('20261209220000_pool_guest_sales_receipts.sql'));
  await query("insert into app_settings(key,value) values('pool',$1),('paymentPlans',$2)", [settings,
    JSON.stringify([{id:'a',label:'Plan A',installments:3,financingMode:'club_keeps',financingPercent:10},
      {id:'b',label:'Plan B',installments:12,financingMode:'issuer_keeps',financingPercent:10}])]);
}, 120000);
beforeEach(async () => { await configure(settings); });
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); }, 120000);

describe('invitados: operación atómica y permisos', () => {
  it.each(['guestEnabled','guestTariffApproved'])('no cobra si %s está deshabilitado y no inventa tarifas', async flag => {
    await configure({ ...settings, [flag]: false, guestWithPoolFee: null, guestDayFee: null });
    const f = input(await host());
    expect(await asActor('select pool_guest_sale_tariff(true) result')).toMatchObject({ enabled: false });
    await expect(sale(f)).rejects.toThrow(/deshabilitado|aprobada/);
    expect(await written(f.request)).toEqual({ journals: 0, cash: 0, passes: 0, receipts: 0 });
  });
  it('rechaza tarifa ausente o importe manipulado, sin reemplazarlos por defaults', async () => {
    const f = input(await host());
    await configure({ ...settings, guestWithPoolFee: null });
    await expect(sale(f)).rejects.toThrow(/Falta una tarifa/);
    await configure(settings);
    await expect(sale({ ...f, total: 1 })).rejects.toThrow(/Cambió la tarifa/);
  });
  it.each([{ attended: false }, { status: 'inactive' }])('verifica anfitrión y su ingreso actual: %j', async options => {
    await expect(sale(input(await host(options)))).rejects.toThrow(/anfitrión/);
  });
  it('no cobra un segundo tramo fallido ni deja el primer asiento parcial', async () => {
    const f = input(await host(), { tenders: [{method:'efectivo',amount:20000},{method:'transferencia',bankId:'otro',amount:20000}] });
    await expect(sale(f)).rejects.toThrow(/medio de pago/);
    expect(await written(f.request)).toEqual({ journals: 0, cash: 0, passes: 0, receipts: 0 });
  });
  it('no acepta financiación inventada en efectivo ni metadatos libres como cupón autorizado', async () => {
    const f = input(await host(),{tenders:[{method:'efectivo',amount:40000,cardFinancing:{financingAmount:999,voucherTotal:40999}}]});
    await expect(sale(f)).rejects.toThrow(/sólo corresponde/);
    expect(await written(f.request)).toEqual({journals:0,cash:0,passes:0,receipts:0});
    const saved = await sale({...f,tenders:[{method:'efectivo',amount:40000,voucherAmount:999999}]});
    expect(saved.tenders).toEqual([{method:'efectivo',amount:40000}]);
  });
  it('revierte caja y asiento si falla guardar el acceso', async () => {
    const f = input(await host(), { name: 'Falla guardar' });
    await query("alter table pool_accesses add constraint fixture_save_failure check (guest_name is distinct from 'Falla guardar')");
    try {
      await expect(sale(f)).rejects.toThrow(/fixture_save_failure/);
      expect(await written(f.request)).toEqual({ journals: 0, cash: 0, passes: 0, receipts: 0 });
    } finally { await query('alter table pool_accesses drop constraint fixture_save_failure'); }
  });
  it('dos reintentos concurrentes tras una respuesta perdida devuelven una sola operación y fecha Argentina', async () => {
    const f = input(await host());
    const [left,right] = await Promise.all([sale(f),sale(f)]);
    expect(right).toEqual(left);
    expect(await sale(f)).toEqual(left);
    expect(await written(f.request)).toEqual({ journals: 1, cash: 1, passes: 1, receipts: 1 });
    expect(left.journal.entry_date).toBe('2026-12-09');
    expect(left.passes[0]).toMatchObject({ kind:'guest',access_date:'2026-12-09',payment_amount:40000,payment_method:'mixto',meta:{entered:true} });
    expect(Number(left.movement.amount)).toBe(20000);
    expect(left.lines.reduce((sum,line) => sum + Number(line.debit)-Number(line.credit),0)).toBe(0);
    await configure({ ...settings, guestEnabled:false });
    expect(await sale(f)).toEqual(left);
    await expect(sale({...f,name:'Otra persona'})).rejects.toThrow(/otra operación/);
  });
  it('serializa el cupo del anfitrión y no duplica al mismo invitado con otro request', async () => {
    const h = await host();
    await configure({...settings,maxGuestsPerMember:1});
    const results = await Promise.allSettled([sale(input(h)),sale(input(h,{name:'Segundo invitado'}))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected').reason.message).toMatch(/máximo/);
    await configure(settings);
    const same = input(await host());
    await sale(same);
    await expect(sale({...same,request:randomUUID()})).rejects.toThrow(/ya tiene un ingreso/);
  });
  it('sin pileta usa la tarifa explícita y el ingreso de Portería', async () => {
    const saved = await sale(input(await host(), {withPool:false,total:20000,tenders:[{method:'debito',bankId:'macro',amount:20000}]}));
    const account = (await query('select a.code from chart_of_accounts a join journal_lines l on l.account_id=a.id where l.journal_entry_id=$1 and l.credit>0',[saved.journal.id])).rows;
    expect(account).toEqual([{code:'4.1.03'}]);
    expect(saved.journal.concept).toMatch(/sin pileta/);
    expect(saved.passes[0].meta.withPool).toBe(false);
  });
  it.each(['club_keeps','issuer_keeps'])('conserva cupón y contabilidad de la modalidad %s', async mode => {
    const card = {method:'tarjeta',amount:20000,planId:mode==='club_keeps'?'a':'b',
      cardFinancing:{mode,financingAmount:2000,voucherTotal:22000,receiptVoucher:22000.01}};
    const saved = await sale(input(await host(),{tenders:[{method:'efectivo',amount:20000},card]}));
    expect(saved.tenders[1].cardFinancing).toMatchObject({mode,receiptVoucher:22000.01,authorizedByServer:true});
    const accounts = (await query('select a.code,l.debit::float,l.credit::float from journal_lines l join chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1',[saved.journal.id])).rows;
    expect(accounts).toContainEqual({code:'1.1.09',debit:mode==='club_keeps'?22000:20000,credit:0});
    expect(accounts.filter(row=>row.code==='4.1.05').map(row=>row.credit)).toEqual(mode==='club_keeps'?[2000]:[]);
    expect((await receipt(saved.journal.id)).tenders).toEqual(saved.tenders);
  });
  it('niega socios/sin sesión y conserva sólo los accesos de servicio del legado', async () => {
    const f = input(await host());
    for (const actor of [OTHER,null]) {
      await expect(sale(f,actor)).rejects.toMatchObject({code:'42501'});
      await expect(receipt(randomUUID(),null,actor)).rejects.toMatchObject({code:'42501'});
      await expect(asActor('select pool_guest_sale_tariff(true) result',[],actor)).rejects.toMatchObject({code:'42501'});
    }
    const privileges = (await query("select proname,has_function_privilege('authenticated',oid,'EXECUTE') client,has_function_privilege('anon',oid,'EXECUTE') anon,has_function_privilege('service_role',oid,'EXECUTE') service from pg_proc where proname in ('record_pool_canon','record_pool_canon_impl') order by proname")).rows;
    expect(privileges.map(p=>[p.client,p.anon,p.service])).toEqual([[false,false,true],[false,false,true]]);
    const privateGuard = (await query("select has_function_privilege('authenticated','app_private.pool_assert_receipt_current(jsonb)','EXECUTE') client,has_function_privilege('anon','app_private.pool_assert_receipt_current(jsonb)','EXECUTE') anon")).rows[0];
    expect(privateGuard).toEqual({client:false,anon:false});
    await expect(asActor("select record_pool_canon(1,'x',null,club_today(),'efectivo',null) result")).rejects.toMatchObject({code:'42501'});
    await expect(sale(input(await host(),{tenders:[{method:'tarjeta',amount:40000,planId:'a',cardFinancing:{mode:'club_keeps',financingAmount:4000,voucherTotal:44000}}]}),POOL_ONLY)).rejects.toThrow(/autorizar financiación/);
  });
  it.each(['journal','pass'])('un %s anulado/revocado no revive al consultar ni reintentar', async kind => {
    const f = input(await host());
    const saved = await sale(f);
    if (kind==='journal') await query("update journal_entries set status='void',voided_at=now() where id=$1",[saved.journal.id]);
    else await query("update pool_accesses set status='revoked',revoked_at=now() where id=$1",[saved.passes[0].id]);
    await expect(sale(f)).rejects.toMatchObject({code:'JC003'});
    await expect(receipt(saved.journal.id)).rejects.toMatchObject({code:'JC003'});
    expect(await written(f.request)).toEqual({journals:1,cash:1,passes:1,receipts:1});
  });
  it('recupera el recibo familiar completo y su POS, no un pase individual; respeta revocación posterior', async () => {
    const h = await host(), child = await host({attended:false});
    await query("update members set meta=jsonb_build_object('familyPrincipalNumber',$2::text) where id=$1",[child.id,h.number]);
    const id = randomUUID(), tenders = [{method:'tarjeta',amount:180000,planId:'b',cardFinancing:{mode:'issuer_keeps',financingAmount:18000,voucherTotal:198000,receiptVoucher:198000.01}}];
    const args = [id,h.id,[h.number,child.number],180000,JSON.stringify(tenders),'2027-03-31',0];
    const saved = await asActor('select record_pool_season_sale($1,$2,$3,$4,$5,$6,$7) result',args);
    const restored = await receipt(saved.passes[1].journal_entry_id);
    expect(restored.passes).toHaveLength(2);
    expect(restored.passes.map(p=>Number(p.payment_amount))).toEqual([90000,90000]);
    expect(restored.tenders[0]).toMatchObject({amount:180000,cardFinancing:{voucherTotal:198000,receiptVoucher:198000.01,mode:'issuer_keeps'}});
    expect(restored.payer.id).toBe(h.id);
    await query("update pool_accesses set status='revoked' where id=$1",[saved.passes[1].id]);
    await expect(asActor('select record_pool_season_sale($1,$2,$3,$4,$5,$6,$7) result',args)).rejects.toMatchObject({code:'JC003'});
  });
  it('un asiento histórico sin recibo canónico sólo permite fallback explícito', async () => {
    const id = randomUUID();
    await query("insert into journal_entries(id,entry_date,status,source_module,concept) values($1,club_today(),'posted','pileta','Histórico')",[id]);
    expect(await receipt(id)).toEqual({legacy:true});
  });
});
