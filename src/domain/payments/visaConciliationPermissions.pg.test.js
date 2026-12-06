import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const migration = readFileSync(new URL('../../../supabase/migrations/20261206145543_permisos_conciliacion_visa.sql', import.meta.url), 'utf8');
const targets = ['_visa_122026', '_visa_sql', 'dues_balance_anomalies'];
let db;

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'connect-permisos-conciliacion' });
  await db.pool.query(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema app_private;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated, service_role;
    create table public.profiles(id uuid primary key, role text, is_active boolean);
    create table public.profile_roles(profile_id uuid, role_key text, kind text, revoked_at timestamptz);
    create table public.members(id uuid, member_number text, full_name text, tier text, status text,
      outstanding_balance numeric, meta jsonb, next_due_date date, visible boolean);
    insert into public.members values
      (gen_random_uuid(),'test-a','Ficha A','social','active',0,'{"unpaidCapital":100}',null,true),
      (gen_random_uuid(),'test-b','Ficha B','social','active',0,'{"unpaidCapital":100}',null,false);
    alter table public.members enable row level security;
    create policy filas_visibles on public.members for select to authenticated using (visible);
    grant select on public.members,public.profiles,public.profile_roles to authenticated,service_role;
    create table public._visa_122026(id int);
    create table public._visa_sql(id int);
    insert into public._visa_122026 values (1);
    insert into public._visa_sql values (1);
    grant all on public._visa_122026,public._visa_sql to public,anon,authenticated,service_role;
    create function public._visa_122026_run() returns integer language sql as $$ select 1 $$;
    create function public._visa_122026_apply_dec(uuid,numeric) returns integer language sql as $$ select 1 $$;
    create function public._visa_122026_post(uuid) returns integer language sql as $$ select 1 $$;
  `);
  await db.pool.query(migration);
}, 90000);

afterAll(async () => { if (db) await stopEmbeddedPostgres(db); }, 90000);

async function visibleCounts(primaryRole, secondary, active = true) {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    const { rows: [profile] } = await client.query(
      'insert into public.profiles values(gen_random_uuid(),$1,$2) returning id', [primaryRole,active],
    );
    if (secondary) {
      await client.query('insert into public.profile_roles values ($1,$2,$3,$4)',
        [profile.id, secondary.role, secondary.kind || 'system', secondary.revoked ? '2026-12-01' : null]);
    }
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [profile.id]);
    await client.query('set local role authenticated');
    const { rows: [counts] } = await client.query(`select
      (select count(*)::int from public._visa_122026) as lote,
      (select count(*)::int from public._visa_sql) as auxiliar,
      (select count(*)::int from public.dues_balance_anomalies) as incidencias`);
    return counts;
  } finally {
    await client.query('rollback');
    client.release();
  }
}

const visible = { lote: 1, auxiliar: 1, incidencias: 1 };
const hidden = { lote: 0, auxiliar: 0, incidencias: 0 };

describe('Lectura de conciliación Visa e incidencias', () => {
  it.each(['superadmin','admin','accountant','admin_employee'])('admite el rol activo %s y respeta las filas de socios', async role => {
    expect(await visibleCounts(role)).toEqual(visible);
    expect(await visibleCounts('member',{role})).toEqual(visible);
  });

  it.each(['member','cashier','gate_operator','pool_operator','staff','hr'])('excluye %s', async role => {
    expect(await visibleCounts(role)).toEqual(hidden);
  });

  it('excluye ficha desactivada, título y asignación revocada, incluso con rol primario anterior', async () => {
    expect(await visibleCounts('superadmin',null,false)).toEqual(hidden);
    expect(await visibleCounts('member',{role:'admin',kind:'title'})).toEqual(hidden);
    expect(await visibleCounts('accountant',{role:'accountant',revoked:true})).toEqual(hidden);
    expect(await visibleCounts('member',{role:'admin_employee',revoked:true})).toEqual(hidden);
  });

  it('consulta autenticada, sin privilegios directos de escritura ni lectura anónima', async () => {
    for (const name of targets) {
      const { rows: [acl] } = await db.pool.query(`select
        has_table_privilege('anon',$1,'select,insert,update,delete,truncate') as publico,
        has_table_privilege('authenticated',$1,'select') as consulta,
        has_table_privilege('authenticated',$1,'insert,update,delete,truncate') as escritura`, [name]);
      expect(acl).toEqual({ publico:false, consulta:true, escritura:false });
    }
  });

  it('conserva las rutinas del lote para el servidor', async () => {
    const { rows } = await db.pool.query(`select has_function_privilege('anon',oid,'execute') as publico,
      has_function_privilege('authenticated',oid,'execute') as usuario,
      has_function_privilege('service_role',oid,'execute') as servidor
      from pg_proc where proname in ('_visa_122026_run','_visa_122026_apply_dec','_visa_122026_post')`);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toEqual({ publico:false, usuario:false, servidor:true });
  });
});
