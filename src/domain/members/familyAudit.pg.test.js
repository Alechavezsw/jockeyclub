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
  ctx = await startEmbeddedPostgres({ label: 'jockey-family-audit', clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'] } });
  client = await ctx.pool.connect();
  await query(`
    create role anon; create role authenticated; create role service_role;
    create type public.member_status as enum ('active','inactive','suspended','pending');
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select '${operator}'::uuid$$;
    create function public.current_role() returns text language sql stable as $$select current_setting('fixture.role',true)$$;
    create function public.user_has_role(text) returns boolean language sql stable as $$select public.current_role()=$1$$;
    create function public.has_capability(text) returns boolean language sql stable as $$select false$$;
    create function public.has_admin_access() returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin','admin_employee')$$;
    create function public.club_today() returns date language sql stable as $$select current_date$$;
    create function auth.jwt() returns jsonb language sql stable as $$select '{}'::jsonb$$;
    create extension pg_trgm;
    create function public.has_staff_access() returns boolean language sql stable as $$select public.has_admin_access()$$;
    create function public.lookup_client_ip() returns text language sql stable as $$select 'localhost'::text$$;
    create table member_lookup_rate(client_key text primary key, window_start timestamptz, hits integer);
    create table profiles (id uuid primary key,full_name text,email text,document_number text);
    create table members (id uuid primary key default gen_random_uuid(), member_number text unique not null,
      full_name text not null, document_number text, email text, phone text, profile_id uuid, status public.member_status default 'active', next_due_date date, tier text default 'socio_individual',
      meta jsonb default '{}', outstanding_balance numeric default 70000, updated_at timestamptz default now());
    create function public.member_is_dues_exempt(public.members) returns boolean language sql stable as $$select false$$;
    create function public.member_dues_balance(uuid) returns numeric language sql stable as $$select outstanding_balance from public.members where id=$1$$;
    create table audit_logs(actor_id uuid,id uuid primary key default gen_random_uuid(), entity_type text,entity_id uuid,
      action text,created_at timestamptz default now(),payload jsonb default '{}');
    create table lila_grupo_familiar(member_number text primary key, principal_number text, corte date default date '2026-11-03');
  `);
  const visibility = migration('20261123120000_inactive_members_operational_split');
  await query(visibility.slice(visibility.indexOf('create or replace function public.member_calendar_date'),
    visibility.indexOf('create or replace function public.search_members_historical')));
  await query(migration('20261106030000_reactivate_trace'));
  await query(migration('20261206100729_auditoria_familias_inactivos'));
  await query(migration('20261206102515_reactivacion_operativa_desde_padron'));
  await query(migration('20261206104205_acelerar_busqueda_padron_y_auditoria'));
  await query(migration('20261206124208_auditoria_familiar_filtro_normalizado'));
}, 120000);

beforeEach(async () => {
  await query('reset role');
  await setRole('admin');
  await query(`
    truncate app_private.family_audit_events, audit_logs, members, lila_grupo_familiar, profiles, member_lookup_rate,
      inactive_reinstatement_acts, inactive_reinstatement_runs, inactive_reinstatement_periods, inactive_reinstatement_agreements;
    insert into members(member_number, full_name, status, tier, meta) values
      ('101','Integrante de prueba','inactive','grupo_familiar_familiar','{"bajaFecha":"2025-10-02","otra":"conservar"}'),
      ('202','Titular de prueba','active','socio_familiar','{"familyGroupName":"Familia de prueba"}'),
      ('303','Otra familia','active','socio_familiar','{}');
    insert into lila_grupo_familiar(member_number,principal_number) values ('101','202');
  `);
});

afterAll(async () => { client?.release(); if (ctx) await stopEmbeddedPostgres(ctx); });

describe('auditar y remediar familias desde Connect', () => {
  it('acepta los filtros históricos vacíos o con espacios al buscar y al listar', async () => {
    for (const search of ['', '101']) {
      const pendientes = await cases('pendientes', search);
      expect(await cases(null, search)).toEqual(pendientes);
      expect(await cases('  ', search)).toEqual(pendientes);
      expect(await cases(' inactivos ', search)).toEqual(await cases('inactivos', search));
    }
    await expect(cases('desconocido')).rejects.toThrow(/Filtro de revisión inválido/);
  });
  it('la búsqueda acotada conserva el mismo caso y versión que la lista completa', async () => {
    await query(`update members set meta=meta || '{"familyPrincipalNumber":"303"}'::jsonb where member_number='101'`);
    const all = await cases('inactivos');
    for (const search of ['101', '202', '303', 'Integrante de prueba']) {
      expect(await cases('inactivos',search)).toEqual(all);
    }
    expect((await cases('inactivos','sin coincidencia')).total).toBe(0);
  });
  it('busca por palabras en otro orden, DNI con separadores, teléfono y correo y respeta el estado', async () => {
    await query(`update members set full_name='Ana Gómez',document_number='35.123.456',phone='264-444-9999',
      email='prueba@example.invalid' where member_number='202';
      update members set full_name='Ana Gómez',document_number='36.123.456' where member_number='101';
      insert into profiles(id,full_name,document_number) values(gen_random_uuid(),'Perfil de prueba','35123456')`);
    for (const text of ['gomez ana', '35123456', '4449999', 'prueba@example.invalid']) {
      const rows=await query('select member_number,has_portal from search_members_lookup($1,40)',[text]);
      expect(rows).toEqual([{member_number:'202',has_portal:true}]);
    }
    expect(await query("select member_number from search_members_reactivate('gomez ana',40)")).toEqual([{member_number:'101'}]);
    await setRole('member');
    expect(await query("select member_number from search_members_lookup('35123456',40)")).toEqual([]);
    await expect(query("select * from search_members_reactivate('gomez ana',40)")).rejects.toThrow(/permiso/);
  });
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

const request = (row, key = 'prueba-vuelta-101') => ({
  lastLifecycle: {
    action: 'activate', reasonId: 'revision', reason: 'Revisión administrativa', requestId: key,
    expectedStatus: row.status, expectedBaja: row.meta.bajaFecha ?? null,
    expectedPrincipal: row.meta.familyPrincipalNumber ?? null,
  },
  reactivateFecha: '2025-12-01', reactivateMotivo: 'Revisión administrativa',
});
const confirm = (id, data) => query('select public.confirmar_reactivacion_padron($1,$2,$3) estado',
  [id,'Revisión administrativa',data]);

describe('reincorporación individual desde la auditoría', () => {
  it('conserva el grupo corregido, el saldo y la baja histórica; regresa al padrón solo la ficha elegida', async () => {
    const caso = (await cases()).rows[0];
    await decide(caso);
    await query("update members set outstanding_balance=0 where member_number='101'");
    await query(`insert into members(member_number,full_name,status,meta)
      values ('404','Hermana de prueba','inactive','{"familyPrincipalNumber":"202","bajaFecha":"2025-10-02"}')`);
    const original = await ficha('101');
    const titular = await ficha('202');
    const hermana = await ficha('404');
    const payload = { ...request(original), familyPrincipalNumber:'303', otra:'valor desactualizado' };
    await query('set role authenticated');
    expect((await confirm(original.id,payload))[0].estado).toBe('active');
    await confirm(original.id,payload);
    await query('reset role');
    const saved = await ficha('101');
    expect(saved.meta).toMatchObject({ familyPrincipalNumber:'202',otra:'conservar',pendingBaja:false,
      lastLifecycle:{ previousBajaFecha:'2025-10-02',actorId:operator },
      reinstatementHistory:[{bajaFecha:'2025-10-02'}] });
    expect(saved.meta.bajaFecha).toBeUndefined();
    expect(saved.meta.lifecycleHistory).toHaveLength(1);
    expect(saved.outstanding_balance).toBe(original.outstanding_balance);
    expect(await ficha('202')).toEqual(titular);
    expect(await ficha('404')).toEqual(hermana);
    expect((await query('select public.member_is_operational(m) ok from members m where id=$1',[original.id]))[0].ok).toBe(true);
    expect((await cases('revisados','101')).rows[0]).toMatchObject({operational:true, review:'corregir'});
    expect(await query('select id from inactive_reinstatement_acts')).toHaveLength(1);
    expect(await query("select id from audit_logs where action='member.activate'")).toHaveLength(1);
  });
  it('no habilita una ficha sin regularización ni un integrante que debe sin acuerdo', async () => {
    const original = await ficha('101');
    await expect(confirm(original.id,request(original))).rejects.toThrow(/saldo propio/);
    expect(await ficha('101')).toEqual(original);
    await query("update members set tier='socio_familiar',outstanding_balance=0 where id=$1",[original.id]);
    await expect(confirm(original.id,request(original))).rejects.toThrow(/regularización/);
    expect(await query('select * from inactive_reinstatement_acts')).toHaveLength(0);
    expect(await query("select * from audit_logs where action='member.activate'")).toHaveLength(0);
  });
  it('la baja vencida de una ficha activa se puede cerrar con acuerdo, sin cobrar', async () => {
    await query("update members set status='active' where member_number='101'");
    const original = await ficha('101');
    const caso = (await cases('pendientes','101')).rows[0];
    expect(caso).toMatchObject({status:'active',operational:false,baja:'2025-10-02'});
    await query(`insert into inactive_reinstatement_agreements(member_id,reference_code,document_ref,status)
      values ($1,'prueba','documento de prueba','vigente')`,[original.id]);
    await confirm(original.id,request(original));
    expect((await ficha('101')).outstanding_balance).toBe(original.outstanding_balance);
    expect((await query('select public.member_is_operational(m) ok from members m where id=$1',[original.id]))[0].ok).toBe(true);
  });
  it('levantar una baja futura mantiene vencimiento y no registra otra liquidación', async () => {
    await query(`update members set status='active',next_due_date='2099-03-10',meta=jsonb_build_object(
      'bajaFecha','2099-02-01','pendingBaja',true,'bajaMotivo','Licencia') where member_number='101'`);
    const before = await ficha('101');
    await confirm(before.id,request(before));
    const after = await ficha('101');
    expect(after.next_due_date).toEqual(before.next_due_date);
    expect(after.meta).toMatchObject({bajaMotivo:'Licencia',pendingBaja:false,
      reinstatementHistory:[{bajaFecha:'2099-02-01'}]});
    expect(await query('select * from inactive_reinstatement_acts')).toHaveLength(0);
  });
  it('permite localizar al inactivo con grupo correcto y sin observaciones', async () => {
    await query(`insert into members(member_number,full_name,status,meta) values ('555','Sin observaciones','inactive',
      '{"bajaFecha":"2025-10-02"}')`);
    expect((await cases('pendientes','555')).total).toBe(0);
    const result = await cases('inactivos','555');
    expect(result.rows[0]).toMatchObject({member_number:'555',status:'inactive',operational:false,signals:[]});
    expect((await cases('inactivos','202')).rows.every(row => row.operational===false)).toBe(true);
  });
  it('un reintento no modifica una decisión ya registrada con otro detalle', async () => {
    await query("update members set outstanding_balance=0 where member_number='101'");
    const original=await ficha('101');
    const payload={...request(original),reactivateDetail:'Primer expediente'};
    await confirm(original.id,payload);
    const saved=await ficha('101');
    await expect(confirm(original.id,{...payload,reactivateDetail:'Otro expediente'})).rejects.toThrow(/otros datos/);
    expect(await ficha('101')).toEqual(saved);
  });
  it('mantiene los permisos y rechaza un grupo modificado después de ver la ficha',async () => {
    const original=await ficha('101');
    await setRole('admin_employee');
    await expect(confirm(original.id,request(original))).rejects.toThrow(/permiso/);
    await setRole('admin');
    await query("update members set meta=meta || '{\"familyPrincipalNumber\":\"303\"}'::jsonb where id=$1",[original.id]);
    await expect(confirm(original.id,request(original))).rejects.toThrow(/ficha cambió/);
    const saved=await ficha('101');
    expect(saved.status).toBe('inactive');
    expect(saved.meta.familyPrincipalNumber).toBe('303');
  });
  it('revierte el acto y su historial si un trigger deja al socio no operativo', async () => {
    await query("update members set outstanding_balance=0 where member_number='101'");
    const original = await ficha('101');
    await query(`create function fixture_residual() returns trigger language plpgsql as $$
      begin new.meta := new.meta || jsonb_build_object('bajaFecha','2025-10-02'); return new; end $$;
      create trigger fixture_returns_baja before update on members for each row execute function fixture_residual();`);
    try {
      await expect(confirm(original.id,request(original))).rejects.toThrow(/operativa/);
      expect(await ficha('101')).toEqual(original);
      expect(await query('select * from inactive_reinstatement_acts')).toHaveLength(0);
    } finally {
      await query('drop trigger fixture_returns_baja on members; drop function fixture_residual()');
    }
  });
});
