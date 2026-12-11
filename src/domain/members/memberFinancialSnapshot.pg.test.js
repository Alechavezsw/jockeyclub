import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const migration = readFileSync(new URL('../../../supabase/migrations/20261211160100_member_financial_snapshot.sql', import.meta.url), 'utf8');
const owner = 'd0000000-0000-4000-8000-000000000001';
const foreign = 'd0000000-0000-4000-8000-000000000002';
const member = 'd0000000-0000-4000-8000-000000000011';
const otherMember = 'd0000000-0000-4000-8000-000000000012';
let harness; let client;

function classifierFromMigration(filename, name) {
  const sql = readFileSync(new URL(`../../../supabase/migrations/${filename}`, import.meta.url), 'utf8');
  const start = sql.indexOf(`create or replace function ${name}(`);
  if (start < 0) throw new Error(`No se encontró ${name}`);
  const declaration = sql.slice(start);
  const body = /\bas\s+(\$[a-zA-Z0-9_]*\$)/i.exec(declaration);
  if (!body) throw new Error(`Falta cuerpo de ${name}`);
  const end = declaration.indexOf(`${body[1]};`, body.index + body[0].length);
  if (end < 0) throw new Error(`Falta cierre de ${name}`);
  return declaration.slice(0, end + body[1].length + 1);
}

const snapshot = async (connection, id = member) => (await connection.query(
  'select public.get_member_financial_snapshot($1) account', [id],
)).rows[0].account;
const projection = async (connection, id = member) => (await connection.query(
  'select public.get_member_dues_ledger_projection($1) lines', [id],
)).rows[0].lines;
async function auth(connection, { id = owner, staff = false, role = 'authenticated' } = {}) {
  await connection.query('reset role');
  await connection.query("select set_config('request.jwt.claim.sub',$1,false),set_config('fixture.staff',$2,false)", [id, String(staff)]);
  if (role === 'authenticated') await connection.query('set role authenticated');
  else if (role === 'anon') await connection.query('set role anon');
}

describe('instantánea financiera: lectura coherente sin abrir el auxiliar contable', () => {
  beforeAll(async () => {
    harness = await startEmbeddedPostgres({ label: 'financial-snapshot', poolMax: 3,
      clusterOptions: { postgresFlags: ['-c', 'unix_socket_directories='] } });
    client = await harness.pool.connect();
    await client.query(`
      create role authenticated; create role anon; create role service_role;
      create schema auth; create schema app_private;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create function public.has_staff_access() returns boolean language sql stable as $$
        select coalesce(current_setting('fixture.staff',true),'false')='true' $$;
      grant usage on schema public,auth to authenticated,anon,service_role;
      create table members(id uuid primary key,member_number text,profile_id uuid,full_name text,
        outstanding_balance numeric,meta jsonb default '{}');
      create table member_adherents(id uuid primary key,member_id uuid,full_name text);
      create table profiles(id uuid primary key,full_name text,email text);
      create table member_payments(id uuid primary key,member_id uuid,amount numeric,paid_at date,recorded_by uuid,meta jsonb default '{}');
      create table dues_imputations(id uuid primary key,payment_id uuid,member_id uuid,due_on date,
        capital numeric,surcharge numeric,capital_open numeric,surcharge_open numeric,voided_at timestamptz);
      create table fee_ledger_lines(id text primary key,member_number text,line_date date,
        amount numeric,collected numeric,pending numeric,type_label text default 'Cuota (SOCIO FAMILIAR)',
        description text default 'Nota privada de Administración',source text default 'origen interno',
        account_id text default 'cuenta-contable-privada',member_name text default 'Identidad privada',dni text default 'identificador privado');
      create table dues_period_adjustments(id uuid primary key,member_id uuid,due_on date,created_at timestamptz,action text,capital numeric);
      create table member_dues_frozen_agreement_balances(id uuid primary key,member_id uuid,status text,
        original_amount numeric,remaining_amount numeric,periods jsonb);
      create table member_payment_plans(member_id uuid primary key,status text,installments jsonb);
      create table member_dues_periods(member_id uuid,due_on date,capital numeric,capital_open numeric);
      create function settled_social_due_dates(mid uuid) returns setof date language sql stable security invoker as $$
        select due_on from member_dues_periods where member_id=mid and capital>0 and capital_open=0 $$;
      create function consultar_plan_reincorporacion(mid uuid) returns jsonb language sql stable security invoker as $$
        select null::jsonb $$;
      grant select on all tables in schema public to authenticated;
      alter table members enable row level security;
      create policy own_member on members for select to authenticated using(profile_id=auth.uid() or has_staff_access());
      alter table member_payments enable row level security;
      create policy own_payments on member_payments for select to authenticated using(has_staff_access() or
        exists(select 1 from members m where m.id=member_id and m.profile_id=auth.uid()));
      alter table dues_imputations enable row level security;
      create policy own_imputations on dues_imputations for select to authenticated using(has_staff_access() or
        exists(select 1 from members m where m.id=member_id and m.profile_id=auth.uid()));
      alter table profiles enable row level security;
      create policy own_profile on profiles for select to authenticated using(id=auth.uid() or has_staff_access());
      alter table fee_ledger_lines enable row level security;
      create policy staff_ledger_only on fee_ledger_lines for select to authenticated using(has_staff_access());
      insert into members values
        ('${member}','91011','${owner}','Socio de prueba',70000,'{"duesOpenPeriods":[{"dueOn":"2026-12-10","capital":70000,"lateBase":0}]}'),
        ('${otherMember}','91012','${foreign}','Otra ficha',40000,'{}');
      insert into profiles values('${owner}','Operador de prueba','prueba@example.invalid');
      insert into member_adherents values('d0000000-0000-4000-8000-000000000021','${member}','Integrante de prueba');
      insert into member_payments values('d0000000-0000-4000-8000-000000000031','${member}',70000,'2026-11-10','${owner}','{}');
      insert into dues_imputations values('d0000000-0000-4000-8000-000000000041','d0000000-0000-4000-8000-000000000031','${member}','2026-11-10',70000,0,0,0,null);
      insert into fee_ledger_lines(id,member_number,line_date,amount,collected,pending) values('open','91011','2026-12-01',70000,0,70000);
      insert into member_dues_periods values('${member}','2026-11-10',70000,0),('${member}','2026-12-10',70000,70000);
    `);
    await client.query(classifierFromMigration('20261205144000_mp_combined_atomic_apply.sql', 'public.mp_is_tennis_fee'));
    await client.query(classifierFromMigration('20261209221500_cobro_credito_canonico_tarifa_conjunta.sql', 'app_private.caja_social_fee'));
    await client.query(classifierFromMigration('20261211160000_atomic_dues_corrections.sql', 'app_private.dues_correction_unallocated'));
    await client.query(`revoke all on function public.mp_is_tennis_fee(text),
      app_private.caja_social_fee(public.fee_ledger_lines),app_private.dues_correction_unallocated(public.fee_ledger_lines)
      from public,anon,authenticated`);
    await client.query(migration);
  }, 30000);

  beforeEach(async () => { await auth(client, { staff: true, role: 'database' }); });
  afterEach(async () => { if (client) await client.query('reset role'); });
  afterAll(async () => { client?.release(); if (harness) await stopEmbeddedPostgres(harness); });

  it('devuelve ficha, libro, pagos e imputaciones de una misma lectura', async () => {
    const account = await snapshot(client);
    expect(account.member).toMatchObject({ id: member, outstanding_balance: 70000 });
    expect(account.member.member_adherents).toHaveLength(1);
    expect(account.feeLedgerScope).toBe('full');
    expect(account.feeLedgerLines).toHaveLength(1);
    expect(account.payments[0]).toMatchObject({ amount: 70000, recorded_by_name: 'Operador de prueba',
      imputations: [{ due_on: '2026-11-10', capital: 70000, capital_open: 0 }] });
    expect(account.settledSocialDueOns).toEqual(['2026-11-10']);
    expect(account.paymentPlan).toBeNull();
    expect(account.frozenAgreement).toBeNull();
    expect(account.revision).toMatch(/^[a-f0-9]{32}$/);
  });

  it('consultar no escribe y la versión no cambia solo por volver a leer', async () => {
    const before = await snapshot(client);
    const again = await snapshot(client);
    expect(again.revision).toBe(before.revision);
    expect((await client.query('select count(*)::int n,sum(amount)::float8 amount from member_payments')).rows[0])
      .toEqual({ n: 1, amount: 70000 });
    expect((await client.query(`select prosecdef,provolatile from pg_proc
      where oid='get_member_financial_snapshot(uuid)'::regprocedure`)).rows[0])
      .toEqual({ prosecdef: false, provolatile: 's' });
  });

  it('un socio ve su cuota y el SELECT directo al libro sigue restringido', async () => {
    await auth(client);
    const account = await snapshot(client);
    expect(account.member.id).toBe(member);
    expect(account.payments).toHaveLength(1);
    expect(account.feeLedgerScope).toBe('dues_projection');
    expect(account.feeLedgerLines).toEqual([{
      id: 'open', member_number: '91011', line_date: '2026-12-01', type_label: 'Cuota social',
      amount: 70000, collected: 0, pending: 70000,
      source: 'member_financial_projection:social', financial_scope: 'social',
    }]);
    expect((await client.query('select * from fee_ledger_lines')).rows).toEqual([]);
    expect(await snapshot(client, otherMember)).toBeNull();
    await expect(projection(client, otherMember)).rejects.toMatchObject({ code: '42501' });
  });

  it('personal autorizado conserva el detalle que permite su RLS', async () => {
    await auth(client, { staff: true });
    const account = await snapshot(client);
    expect(account.feeLedgerScope).toBe('full');
    expect(account.feeLedgerLines[0]).toMatchObject({
      account_id: 'cuenta-contable-privada', description: 'Nota privada de Administración', source: 'origen interno',
    });
  });

  it('la proyección de grupo sólo admite un vínculo familiar del usuario autenticado', async () => {
    const dependent = 'd0000000-0000-4000-8000-000000000013';
    const dependentProfile = 'd0000000-0000-4000-8000-000000000003';
    await client.query(`insert into members values($1,'91013',$2,'Integrante del grupo',0,
      '{"familyPrincipalNumber":"91011"}')`, [dependent, dependentProfile]);
    await auth(client, { id: dependentProfile });
    expect((await projection(client)).map(row => row.id)).toEqual(['open']);
    expect((await client.query('select * from fee_ledger_lines')).rows).toEqual([]);
    await expect(projection(client, otherMember)).rejects.toMatchObject({ code: '42501' });
  });

  it('clasifica antes de ocultar las notas y conserva pagos parciales, tenis, recargos y saldos sin mes', async () => {
    const id = 'd0000000-0000-4000-8000-000000000014';
    await client.query(`insert into members values($1,'91014',$2,'Proyección de prueba',83500,'{}')`, [id, owner]);
    await client.query(`insert into fee_ledger_lines(id,member_number,line_date,amount,collected,pending,type_label,description,source) values
      ('safe-social','91014','2026-12-01',70000,20000,50000,'Socio familiar','Detalle privado','manual privado'),
      ('safe-tennis','91014','2026-12-01',20000,0,20000,'Abono tenis','Detalle privado de servicio','manual privado'),
      ('safe-late','91014','2026-12-01',3500,0,3500,'Recargo cuota social','Detalle privado','manual privado'),
      ('safe-unallocated','91014','1900-01-01',10000,0,10000,'Saldo apertura','Detalle privado de saldo','manual privado'),
      ('excluded-reclass','91014','2026-12-01',70000,0,70000,'Socio familiar','Contraajuste de registro privado','manual'),
      ('excluded-history','91014','2026-12-01',70000,0,70000,'Socio familiar','Saldo anterior no imputado','manual'),
      ('excluded-pool','91014','2026-12-01',10000,0,10000,'Pileta','Detalle privado de servicio','manual'),
      ('excluded-pool-late','91014','2026-12-01',1000,0,1000,'Recargo pileta','Detalle privado de servicio','manual')`);
    await auth(client);
    const account = await snapshot(client, id);
    const lines = account.feeLedgerLines;
    expect(lines.map(line => line.id).sort()).toEqual(['safe-late', 'safe-social', 'safe-tennis', 'safe-unallocated']);
    expect(lines.find(line => line.id === 'safe-social')).toMatchObject({ amount: 70000, collected: 20000, pending: 50000, financial_scope: 'social' });
    expect(lines.find(line => line.id === 'safe-tennis')).toMatchObject({ pending: 20000, financial_scope: 'tennis' });
    expect(lines.find(line => line.id === 'safe-late')).toMatchObject({ pending: 3500, financial_scope: 'surcharge' });
    expect(lines.find(line => line.id === 'safe-unallocated')).toMatchObject({ line_date: null, pending: 10000, financial_scope: 'unallocated' });
    expect(JSON.stringify(lines)).not.toMatch(/privad|account_id|description|member_name|dni/);
    expect((await client.query('select * from fee_ledger_lines')).rows).toEqual([]);
  });

  it('no admite ejecución anónima ni una sesión sin usuario', async () => {
    await auth(client, { id: '', role: 'anon' });
    await expect(snapshot(client)).rejects.toMatchObject({ code: '42501' });
    await expect(projection(client)).rejects.toMatchObject({ code: '42501' });
    await auth(client, { id: '' });
    await expect(projection(client)).rejects.toMatchObject({ code: '42501' });
  });

  it('un cobro concurrente no mezcla el saldo nuevo con el auxiliar anterior', async () => {
    const writer = await harness.pool.connect();
    const reader = await harness.pool.connect();
    const id = 'd0000000-0000-4000-8000-000000000099';
    try {
      await auth(reader);
      await writer.query(`insert into members values($1,'91099',$2,'Prueba concurrente',70000,'{}');`, [id, owner]);
      await writer.query("insert into fee_ledger_lines(id,member_number,line_date,amount,collected,pending) values('concurrent','91099','2026-12-01',70000,0,70000)");
      const before = await snapshot(reader, id);
      await writer.query('begin');
      await writer.query('update members set outstanding_balance=0 where id=$1', [id]);
      const inFlight = await snapshot(reader, id);
      expect(inFlight.feeLedgerScope).toBe('dues_projection');
      expect(inFlight.member.outstanding_balance).toBe(70000);
      expect(inFlight.feeLedgerLines[0].pending).toBe(70000);
      await writer.query("update fee_ledger_lines set pending=0,collected=70000 where id='concurrent'");
      await writer.query('commit');
      const after = await snapshot(reader, id);
      expect(after.member.outstanding_balance).toBe(0);
      expect(after.feeLedgerLines[0]).toMatchObject({ pending: 0, collected: 70000 });
      expect(after.revision).not.toBe(before.revision);
    } finally {
      await writer.query('rollback');
      await reader.query('reset role');
      writer.release(); reader.release();
    }
  });
});
