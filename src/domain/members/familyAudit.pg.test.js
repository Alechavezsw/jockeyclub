import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const migration = name => readFileSync(new URL(`../../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8');
const operator = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let ctx;
let client;
async function query(sql, params = []) { return (await client.query(sql, params)).rows; }
async function cases(status = 'pendientes', search = '', page = 1) {
  const [{ result }] = await query('select public.auditar_familias($1,$2,$3) result', [status,search,page]);
  return result;
}
const decide = (row, action = 'corregir', target = row.candidate) => query(
  'select public.resolver_auditoria_familiar($1,$2,$3,$4,$5)',
  [row.id,row.version,action,target,'Constancia de prueba verificada'],
);
async function ficha(number) {
  const [row] = await query('select * from members where member_number=$1',[number]);
  return row;
}
async function setRole(role) {
  await query("select set_config('fixture.role',$1,false)", [role]);
}

beforeAll(async () => {
  ctx = await startEmbeddedPostgres({ label: 'jockey-family-audit' });
  client = await ctx.pool.connect();
  await query(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select '${operator}'::uuid$$;
    create function public.current_role() returns text language sql stable as $$select current_setting('fixture.role',true)$$;
    create function public.user_has_role(text) returns boolean language sql stable as $$select public.current_role()=$1$$;
    create table profiles (id uuid primary key,full_name text);
    create table members (id uuid primary key default gen_random_uuid(), member_number text unique not null,
      full_name text not null, status text default 'active', tier text default 'socio_individual',
      meta jsonb default '{}', outstanding_balance numeric default 70000, updated_at timestamptz default now());
    create table audit_logs(id uuid primary key default gen_random_uuid(), entity_type text,entity_id uuid,
      action text,created_at timestamptz default now(),payload jsonb default '{}');
    create table lila_grupo_familiar(member_number text primary key, principal_number text, corte date default date '2026-11-03');
  `);
  const visibility = migration('20261123120000_inactive_members_operational_split');
  await query(visibility.slice(visibility.indexOf('create or replace function public.member_calendar_date'),
    visibility.indexOf('create or replace function public.member_is_reactivatable')));
  await query(migration('20261206100729_auditoria_familias_inactivos'));
}, 120000);

beforeEach(async () => {
  await query('reset role');
  await setRole('admin');
  await query(`
    truncate app_private.family_audit_events, audit_logs, members, lila_grupo_familiar;
    insert into members(member_number, full_name, status, tier, meta) values
      ('101','Integrante de prueba','inactive','grupo_familiar_familiar','{"bajaFecha":"2025-10-02","otra":"conservar"}'),
      ('202','Titular de prueba','active','socio_familiar','{"familyGroupName":"Familia de prueba"}'),
      ('303','Otra familia','active','socio_familiar','{}');
    insert into lila_grupo_familiar(member_number,principal_number) values ('101','202');
  `);
});

afterAll(async () => { client?.release(); if (ctx) await stopEmbeddedPostgres(ctx); });

describe('auditar y remediar familias desde Connect', () => {
  it('corrige solo el vínculo, conserva la baja y el saldo y firma la decisión una sola vez', async () => {
    const original = await ficha('101');
    const host = await ficha('202');
    await query('set role authenticated');
    const { rows: [row] } = await cases();
    expect(row).toMatchObject({ candidate:'202',block_reason:null,lila:'202',operational:false });
    await decide(row);
    await expect(decide(row)).rejects.toThrow(/cambió|resuelta/);
    expect((await cases('revisados')).rows[0]).toMatchObject({
      review:'corregir', reviewed_to:'202', reviewed_by:operator,review_reason:'Constancia de prueba verificada',
    });
    await query('reset role');
    const saved = await ficha('101');
    expect(saved).toEqual({ ...original, meta:{ ...original.meta, familyPrincipalNumber:'202',familyGroupName:'Familia de prueba' } });
    expect(await ficha('202')).toEqual(host);
    expect(await query("select kind from app_private.family_audit_events where kind='corregir'")).toHaveLength(1);
  });
  it('conservar solo registra la decisión y retira el caso de los pendientes', async () => {
    const original = await ficha('101');
    const { rows:[row] } = await cases();
    await decide(row,'conservar',null);
    expect(await ficha('101')).toEqual(original);
    expect((await cases()).total).toBe(0);
    expect((await cases('revisados')).rows[0].review).toBe('conservar');
    await expect(decide(row)).rejects.toThrow(/resuelta/);
    await query("update lila_grupo_familiar set principal_number='303' where member_number='101'");
    const newer = (await cases('revisados')).rows[0];
    expect(newer).toMatchObject({ review:'conservar',review_current:false,lila:'303' });
    await expect(decide(newer)).rejects.toThrow(/resuelta/);
  });
  it.each(['member','cajero','admin_employee','accountant'])('rechaza consulta y escritura con rol %s',async role => {
    const {rows:[row]} = await cases();
    await setRole(role);
    await query('set role authenticated');
    await expect(cases()).rejects.toThrow(/Administración/);
    await expect(decide(row)).rejects.toThrow(/Administración/);
    await expect(query('select * from app_private.family_audit_events')).rejects.toThrow(/permission denied/);
  });
  it('autoriza al superadmin y rechaza al anónimo', async () => {
    await setRole('superadmin');
    await query('set role authenticated');
    expect((await cases()).total).toBe(1);
    await query('reset role'); await query('set role anon');
    await expect(cases()).rejects.toThrow(/permission denied/);
  });
  it('rechaza el destino sustituido y detecta una decisión administrativa posterior', async () => {
    const {rows:[row]} = await cases();
    await expect(decide(row,'corregir','303')).rejects.toThrow(/evidencia/);
    await query("insert into audit_logs(entity_type,entity_id,action) values ('members',$1,'reorganizar_grupo_familiar')",[row.id]);
    await expect(decide(row)).rejects.toThrow(/cambió/);
    const {rows:[protectedRow]} = await cases('administrativos');
    expect(protectedRow.decision).toBe('reorganizar_grupo_familiar');
    await expect(decide(protectedRow)).rejects.toThrow(/pendiente/);
    expect((await ficha('101')).meta.familyPrincipalNumber).toBeUndefined();
  });
  it('dos operadores que confirman el mismo caso producen una sola decisión', async () => {
    const {rows:[row]} = await cases();
    const second = await ctx.pool.connect();
    try {
      await second.query("select set_config('fixture.role','admin',false)");
      const attempts = await Promise.allSettled([decide(row), second.query(
        'select public.resolver_auditoria_familiar($1,$2,$3,$4,$5)',
        [row.id,row.version,'corregir',row.candidate,'Segunda confirmación'],
      )]);
      expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect((await cases('revisados')).total).toBe(1);
      expect(await query("select id from app_private.family_audit_events where kind='corregir'")).toHaveLength(1);
    } finally {
      second.release();
    }
  });
  it('una baja conserva evidencia consultable y una reactivación sola nunca restablece el grupo', async () => {
    await query(`insert into members(member_number,full_name,meta) values ('404','Familiar de prueba','{"familyPrincipalNumber":"202"}');
      update members set status='inactive',meta='{"lastLifecycle":{"action":"delete"}}' where member_number='404';
      update members set status='active', meta='{}' where member_number='404';`);
    const {rows:[row]} = await cases('pendientes','404');
    expect(row).toMatchObject({prior:'202',lila:null,candidate:'202',principal:null,block_reason:null});
    expect(row.signals).toContain('baja_con_vinculo');
    await query("insert into lila_grupo_familiar(member_number,principal_number) values ('404','303')");
    await expect(decide(row)).rejects.toThrow(/cambió/);
    expect((await cases('pendientes','404')).rows[0].block_reason).toMatch(/distintos/);
  });
  it('bloquea una separación expresa y un titular ausente, encadenado o con integrantes a su cargo', async () => {
    await query("insert into members(member_number,full_name,meta) values ('505','Alta de prueba','{\"familyPrincipalNumber\":\"202\"}')");
    await query("update members set meta='{}' where member_number='505'");
    expect((await cases('administrativos','505')).rows[0].block_reason).toMatch(/administrativa/);
    await query("update lila_grupo_familiar set principal_number='777' where member_number='101'");
    expect((await cases()).rows[0].block_reason).toMatch(/no tiene ficha/);
    await query("insert into members(member_number,full_name,meta) values ('777','Destino de prueba','{\"familyPrincipalNumber\":\"202\"}')");
    expect((await cases()).rows[0].block_reason).toMatch(/otro grupo/);
    await query("insert into members(member_number,full_name,meta) values ('888','Otro integrante','{\"familyPrincipalNumber\":\"101\"}')");
    expect((await cases('pendientes','101')).rows.find(r=>r.member_number==='101').block_reason).toMatch(/grupo completo/);
  });
  it('un efecto colateral de otro trigger revierte tanto la modificación como su historial', async () => {
    const {rows:[row]} = await cases();
    await query(`create function fixture_touch_balance() returns trigger language plpgsql as $$
      begin new.outstanding_balance := 0; return new; end $$;
      create trigger fixture_change before update on members for each row execute function fixture_touch_balance();`);
    try {
      await expect(decide(row)).rejects.toThrow(/afectaría/);
      expect((await ficha('101')).outstanding_balance).toBe('70000');
      expect(await query('select * from app_private.family_audit_events')).toHaveLength(0);
    } finally {
      await query('drop trigger fixture_change on members; drop function fixture_touch_balance()');
    }
  });
  it('pagina todo el padrón y encuentra por titular fuera de la primera hoja', async () => {
    await query(`insert into members(member_number,full_name,status) select i::text,'Integrante ficticio','inactive' from generate_series(1000,1050) i`);
    expect(await cases('pendientes','',999)).toMatchObject({total:52,page:3});
    expect((await cases('pendientes','1050')).rows[0].member_number).toBe('1050');
    expect((await cases('pendientes','202')).rows[0].member_number).toBe('101');
  });
});
