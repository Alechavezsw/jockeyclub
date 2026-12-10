import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness';

const sql = name => readFileSync(new URL('../../../supabase/migrations/' + name, import.meta.url), 'utf8');
const migration = sql('20261207014044_alta_grupo_familiar_atomica.sql');
let db;
const actor = randomUUID();
const person = (name, documentNumber) => ({ id: randomUUID(), name, documentNumber, birthDate: '2012-03-14', relationship: 'Hija' });
const query = (s, args) => db.pool.query(s, args);
const post = (host, value = null) => query('select * from public.sumar_integrantes_familia($1,$2)', [host, value]);
async function stage(host, people, paid = false, tier = 'socio_familiar') {
  return (await query('insert into members(member_number,full_name,tier,meta) values($1,$2,$3,$4) returning *',
    [host, 'Titular de prueba', tier, { solicitudAltaFamiliar: { integrantes: people, requiereCobro: paid } }])).rows[0];
}
beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'familia-inscripcion' });
  await query(`
    create schema auth; create schema app_private;
    create role anon; create role authenticated;
    create function auth.uid() returns uuid language sql as $$select '${actor}'::uuid$$;
    create function has_capability(text) returns boolean language sql as $$select coalesce(current_setting('test.sin_permiso',true),'') <> 'si'$$;
    create function club_today() returns date language sql as $$select current_date$$;
    create table members(id uuid primary key default gen_random_uuid(),member_number text unique not null,full_name text,
      meta jsonb default '{}',tier text,status text default 'active',joined_at date default current_date,birth_date date,
      document_type text,document_number text,phone text,email text,address text,city text,province text,postal_code text,
      payment_method text,photo_url text,disciplines text[],outstanding_balance numeric default 0);
    create function member_is_operational(m members) returns boolean language sql as $$select m.status='active'$$;
    create table member_payments(id uuid default gen_random_uuid(),member_id uuid,amount numeric,concept text,meta jsonb default '{}');
    create table audit_logs(actor_id uuid,action text,entity_type text,entity_id uuid,payload jsonb);
    -- Vista previa de instalaciones que ya tienen el auxiliar de auditoría.
    create view member_family_integrity_v1 as select m.id as member_id,m.member_number,m.full_name,m.status,m.tier,
      null::text principal_number,null::text group_name,null::uuid principal_member_id,null::text principal_name,
      null::text principal_status,false principal_missing,true family_tier_without_principal,
      false titular_tier_but_familiar_reference,false familial_tier_but_self_principal from members m;
    grant usage on schema auth,app_private to authenticated;
    grant select, insert, update on members to authenticated;
    grant select on member_payments to authenticated;
    grant insert on audit_logs to authenticated;
  `);
  await query(sql('20261101210000_next_club_member_number.sql'));
  await query(migration);
}, 60000);
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); });

it('la ficha guarda los datos del formulario y retoma el lote después del pago, incluso con dos confirmaciones', async () => {
  const people = [person('Ana prueba','90.011.111'), person('Eva prueba','90011112')];
  const host = await stage('810001',people,true);
  expect(host.meta.solicitudAltaFamiliar).toBeUndefined();
  await expect(post(host.member_number)).rejects.toThrow(/cobro del alta/);
  await query("insert into member_payments(member_id,amount,concept) values($1,12000,'Abono tenis')",[host.id]);
  await expect(post(host.member_number)).rejects.toThrow(/cobro del alta/);
  await query("insert into member_payments(member_id,amount,concept) values($1,70000,'Cuota social')",[host.id]);
  const [first, retry] = await Promise.all([post(host.member_number),post(host.member_number)]);
  expect(first.rows.map(m=>m.id)).toEqual(people.map(p=>p.id));
  expect(retry.rows.map(m=>m.member_number)).toEqual(first.rows.map(m=>m.member_number));
  for (const [i, m] of first.rows.entries()) {
    expect(m.document_number).toBe(people[i].documentNumber.replaceAll('.',''));
    expect(m.birth_date.toLocaleDateString('en-CA')).toBe('2012-03-14');
    expect(m.meta.familyPrincipalNumber).toBe(host.member_number);
    expect(Number(m.outstanding_balance)).toBe(0);
  }
  expect((await query('select count(*) from member_payments where member_id=$1 and amount=70000',[host.id])).rows[0].count).toBe('1');
  expect((await query('select count(*) from audit_logs where entity_id=any($1::uuid[])',[people.map(p=>p.id)])).rows[0].count).toBe('2');
});

it('si el último DNI entró en otra ficha durante el cobro, revierte todo el lote y conserva el borrador', async () => {
  const people = [person('Uno','90122001'), person('Dos','90122002')];
  const host = await stage('820001',people);
  const other = (await query("insert into members(member_number,full_name,document_number) values('821234','Otra ficha','90122002') returning id")).rows[0];
  await expect(post(host.member_number)).rejects.toThrow(/ya tiene ficha/);
  expect((await query('select count(*) from members where id=any($1::uuid[])',[people.map(p=>p.id)])).rows[0].count).toBe('0');
  const draft=(await query('select integrantes,completada_en from alta_familia_pendiente where titular_id=$1',[host.id])).rows[0];
  expect(draft.integrantes).toEqual(people);
  expect(draft.completada_en).toBeNull();
  await query('delete from members where id=$1',[other.id]);
  expect((await post(host.member_number)).rows).toHaveLength(2);
});

it('asigna credenciales distintas a dos operadores y rechaza una credencial ocupada sin cambiar a su titular', async () => {
  const host = await stage('830123',[],false,'socio_familiar_amet');
  const [a,b] = await Promise.all([post(host.member_number,person('Uno directo','90234001')),post(host.member_number,person('Dos directo','90234002'))]);
  expect(a.rows[0].member_number).not.toBe(b.rows[0].member_number);
  expect(a.rows[0].tier).toBe('grupo_familiar_amet');
  await expect(post(host.member_number,{...person('Colisión','90234003'),memberId:a.rows[0].member_number})).rejects.toThrow(/credencial/);
  expect((await query('select full_name from members where id=$1',[a.rows[0].id])).rows[0].full_name).toBe('Uno directo');
});

it('rechaza el DNI duplicado antes de crear el titular y conserva los permisos del padrón', async () => {
  await expect(stage('840001',[person('A','90444001'),person('B','90.444.001')])).rejects.toThrow(/repetido/);
  expect((await query("select count(*) from members where member_number='840001'")).rows[0].count).toBe('0');
  const c=await db.pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("set local test.sin_permiso='si'");
    expect((await c.query('select * from alta_familia_pendiente')).rows).toHaveLength(0);
    await expect(c.query("select * from sumar_integrantes_familia('830123')")).rejects.toHaveProperty('code','42501');
  } finally { await c.query('rollback'); c.release(); }
});


it('el personal con permiso completa el alta AMET sin cobro y Auditoría distingue al titular de un integrante suelto', async () => {
  const c=await db.pool.connect();
  try {
    await c.query('begin');
    await c.query('set local role authenticated');
    await c.query("insert into members(member_number,tier,meta) values('870001','socio_familiar_amet',$1)", [
      {solicitudAltaFamiliar:{integrantes:[person('Prueba AMET','90777001')],requiereCobro:false}},
    ]);
    const rows=(await c.query("select * from sumar_integrantes_familia('870001')")).rows;
    expect(rows[0].tier).toBe('grupo_familiar_amet');
    await c.query("insert into members(member_number,tier) values('870099','grupo_familiar_amet')");
    await c.query('reset role');
    const result=await c.query("select member_number,family_tier_without_principal from member_family_integrity_v1 where member_number in ('870001','870099') order by member_number");
    expect(result.rows.map(m=>m.family_tier_without_principal)).toEqual([false,true]);
  } finally { await c.query('rollback'); c.release(); }
});
