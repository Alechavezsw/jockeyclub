/**
 * Catálogo de Colonia: la semilla vieja se reconcilia sin tocar cargos históricos.
 * Postgres descartable. No toca producción.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const stripSeeds = (sql) => sql
  .replace(/insert into public\.chart_of_accounts[\s\S]*?on conflict \(code\) do update[\s\S]*?is_active = true;/, '')
  .replace(/insert into public\.role_capabilities[\s\S]*?on conflict do nothing;/g, '');
const moduleSql = stripSeeds(readFileSync(join(root, 'supabase/migrations/20261124140000_colonia_verano_module.sql'), 'utf8'));
const tariffSql = readFileSync(join(root, 'supabase/migrations/20261130190000_colonia_tariff_integrity.sql'), 'utf8');

let cluster;
let databaseDir;
let pool;
let seasonId;
let historicalChargeId;
let historicalPaymentId;
let memberId;

const schemaSql = `
create extension if not exists pgcrypto;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create table if not exists public.members (
  id uuid primary key,
  member_number text,
  full_name text,
  outstanding_balance numeric(14,2) default 0,
  profile_id uuid,
  meta jsonb not null default '{}'::jsonb
);
create table if not exists public.member_dues_entries (
  id uuid primary key default gen_random_uuid(),
  member_id uuid,
  amount numeric(14,2)
);
create or replace function public.has_admin_access()
returns boolean language sql stable as $$
  select coalesce(current_setting('jc.is_admin', true), 'off') = 'on'
$$;
create or replace function public.has_capability(p_capability text)
returns boolean language sql stable as $$
  select false
$$;
`;

async function query(sql, params = []) {
  return pool.query(sql, params);
}

async function asAdmin(fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [randomUUID()]);
    await client.query(`select set_config('jc.is_admin', 'on', true)`);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    try { await client.query('rollback'); } catch { /* ignore */ }
    throw error;
  } finally {
    client.release();
  }
}

async function tariffMap() {
  const rows = await query(
    `select distinct on (member_kind, plan_key)
            member_kind, plan_key, amount::int as amount
     from public.colonia_tariffs
     where season_id = $1
       and effective_from <= current_date
       and (effective_to is null or effective_to >= current_date)
     order by member_kind, plan_key, version desc`,
    [seasonId],
  );
  return Object.fromEntries(rows.rows.map((row) => [`${row.member_kind}:${row.plan_key}`, Number(row.amount)]));
}

async function makeGroup({ guardianId, plan, kinds }) {
  const ids = [];
  for (let index = 0; index < kinds.length; index += 1) {
    const studentId = randomUUID();
    const enrollmentId = randomUUID();
    await query(
      `insert into public.colonia_students (id, full_name, document_number, birth_date, member_kind, identity_key)
       values ($1, $2, $3, '2016-04-01', $4, $5)`,
      [studentId, `Alumno ${index}`, `${40000000 + index}${plan}`, kinds[index], `dni:${plan}:${index}:${studentId.slice(0, 8)}`],
    );
    await query(
      `insert into public.colonia_enrollments (id, season_id, student_id, guardian_id, plan_key, status)
       values ($1, $2, $3, $4, $5, 'pendiente')`,
      [enrollmentId, seasonId, studentId, guardianId, plan],
    );
    ids.push(enrollmentId);
  }
  return ids;
}

describe('integridad tarifaria de Colonia', () => {
  beforeAll(async () => {
    ({ cluster, databaseDir, pool } = await startEmbeddedPostgres({ label: 'colonia-tariff' }));
    await query(schemaSql);
    await query(moduleSql);
    seasonId = (await query(`select id from public.colonia_seasons where code = '2026-2027'`)).rows[0].id;
    const before = await tariffMap();
    expect(before['no_socio:promo_2']).toBe(340000);
    expect(before['no_socio:promo_3']).toBe(500000);

    memberId = randomUUID();
    const guardianId = randomUUID();
    const studentId = randomUUID();
    const enrollmentId = randomUUID();
    historicalChargeId = randomUUID();
    historicalPaymentId = randomUUID();
    await query(
      `insert into public.members (id, member_number, full_name, outstanding_balance)
       values ($1, '88001', 'Socio intacto', 140000)`,
      [memberId],
    );
    await query(`insert into public.member_dues_entries (member_id, amount) values ($1, 140000)`, [memberId]);
    await query(
      `insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor histórico')`,
      [guardianId],
    );
    await query(
      `insert into public.colonia_students (id, full_name, birth_date, member_kind, identity_key)
       values ($1, 'Alumno histórico', '2015-01-01', 'no_socio', 'dni:historico')`,
      [studentId],
    );
    await query(
      `insert into public.colonia_enrollments (id, season_id, student_id, guardian_id, plan_key, status)
       values ($1, $2, $3, $4, 'promo_2', 'pendiente')`,
      [enrollmentId, seasonId, studentId, guardianId],
    );
    await query(
      `insert into public.colonia_charges (id, season_id, enrollment_id, student_id, concept, plan_key, amount, status)
       values ($1, $2, $3, $4, 'colonia_promocion', 'promo_2', 340000, 'posted')`,
      [historicalChargeId, seasonId, enrollmentId, studentId],
    );
    await query(
      `insert into public.colonia_payments (id, season_id, enrollment_id, student_id, method, amount, status, income_class)
       values ($1, $2, $3, $4, 'efectivo', 340000, 'confirmed', 'COLONIA')`,
      [historicalPaymentId, seasonId, enrollmentId, studentId],
    );

    await query(tariffSql);
    await query(tariffSql);
  }, 180000);

  afterAll(async () => {
    await pool?.end();
    await stopEmbeddedPostgres({ cluster, databaseDir });
  });

  it('la migración deja el catálogo vigente y se puede repetir', async () => {
    expect(tariffSql).not.toMatch(/update public\.colonia_charges/i);
    expect(tariffSql).not.toMatch(/update public\.colonia_payments/i);
    expect(tariffSql).not.toMatch(/update public\.members/i);
    expect(tariffSql).not.toMatch(/update public\.journal_entries/i);
    const tariffs = await tariffMap();
    expect(tariffs['any:inscripcion']).toBe(50000);
    expect(tariffs['socio:cuota']).toBe(150000);
    expect(tariffs['no_socio:cuota']).toBe(180000);
    expect(tariffs['socio:temporada']).toBe(390000);
    expect(tariffs['no_socio:temporada']).toBe(490000);
    expect(tariffs['socio:promo_2']).toBe(280000);
    expect(tariffs['no_socio:promo_2']).toBe(340000);
    expect(tariffs['socio:promo_3']).toBe(410000);
    expect(tariffs['no_socio:promo_3']).toBe(500000);
    expect(tariffs['socio:hermano_4']).toBe(0);
    expect(tariffs['no_socio:hermano_4']).toBe(0);
    const season = await query(`select promotion_periodicity from public.colonia_seasons where id = $1`, [seasonId]);
    expect(season.rows[0].promotion_periodicity).toBeNull();
    expect(tariffSql).not.toMatch(/set promotion_periodicity/i);
  });

  it('conserva el cargo y el pago anteriores y no toca la cuota social', async () => {
    const charge = await query(`select amount::int as amount, status from public.colonia_charges where id = $1`, [historicalChargeId]);
    const payment = await query(`select amount::int as amount, status from public.colonia_payments where id = $1`, [historicalPaymentId]);
    const member = await query(
      `select outstanding_balance::int as balance,
              (select coalesce(sum(amount), 0)::int from public.member_dues_entries where member_id = $1) as dues
       from public.members where id = $1`,
      [memberId],
    );
    const archived = await query(
      `select amount::int as amount
       from public.colonia_tariffs
       where season_id = $1 and member_kind = 'no_socio' and plan_key = 'promo_2' and version = 1`,
      [seasonId],
    );
    const versions = await query(
      `select count(*)::int as total
       from public.colonia_tariffs
       where season_id = $1 and member_kind = 'no_socio' and plan_key = 'promo_2'`,
      [seasonId],
    );
    expect(archived.rows[0].amount).toBe(340000);
    expect(versions.rows[0].total).toBe(1);
    expect(charge.rows[0]).toMatchObject({ amount: 340000, status: 'posted' });
    expect(payment.rows[0]).toMatchObject({ amount: 340000, status: 'confirmed' });
    expect(member.rows[0]).toMatchObject({ balance: 140000, dues: 140000 });
  });

  it('cierra el importe incorrecto y publica el del folleto sin tocar el cargo', async () => {
    await query(
      `update public.colonia_tariffs
       set amount = 490000
       where season_id = $1 and member_kind = 'no_socio' and plan_key in ('promo_2', 'promo_3') and effective_to is null`,
      [seasonId],
    );
    await query(tariffSql);
    const current = await tariffMap();
    const archived = await query(
      `select plan_key, amount::int as amount, effective_to
       from public.colonia_tariffs
       where season_id = $1 and member_kind = 'no_socio' and plan_key in ('promo_2', 'promo_3') and version = 1`,
      [seasonId],
    );
    const charge = await query(`select amount::int as amount from public.colonia_charges where id = $1`, [historicalChargeId]);
    expect(current['no_socio:promo_2']).toBe(340000);
    expect(current['no_socio:promo_3']).toBe(500000);
    expect(archived.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ plan_key: 'promo_2', amount: 490000 }),
      expect.objectContaining({ plan_key: 'promo_3', amount: 490000 }),
    ]));
    expect(archived.rows.every((row) => row.effective_to)).toBe(true);
    expect(charge.rows[0].amount).toBe(340000);
  });

  it('rechaza un importe manipulado y acepta la tarifa de no socio por alumno', async () => {
    await query(`update public.colonia_seasons set promotion_periodicity = 'season' where id = $1`, [seasonId]);
    const guardianId = randomUUID();
    await query(`insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor no socio')`, [guardianId]);
    const [first, second] = await makeGroup({
      guardianId,
      plan: 'promo_2',
      kinds: ['no_socio', 'no_socio'],
    });
    await expect(asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_2', 1, 'manipulado')`,
      [first],
    ))).rejects.toThrow(/tarifario/);
    await asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_2', 340000, 'Promo')`,
      [first],
    ));
    await asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_2', 340000, 'Promo')`,
      [second],
    ));
    await expect(asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'efectivo', 999999, 'confirmed', null, 'fake-pay', 'Caja')`,
      [first],
    ))).rejects.toThrow(/cargos de Colonia/);
    await asAdmin((client) => client.query(
      `select public.colonia_record_payment($1, 'efectivo', 340000, 'confirmed', null, 'real-pay', 'Caja')`,
      [first],
    ));
    const member = await query(`select outstanding_balance::int as balance from public.members where id = $1`, [memberId]);
    expect(member.rows[0].balance).toBe(140000);
    const posted = await query(
      `select amount::int as amount from public.colonia_charges where enrollment_id = $1 and concept = 'colonia_promocion'`,
      [first],
    );
    expect(posted.rows[0].amount).toBe(340000);
  });

  it('cobra la promo de socio una sola vez por grupo', async () => {
    const guardianId = randomUUID();
    await query(`insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor socio')`, [guardianId]);
    const [first, second] = await makeGroup({
      guardianId,
      plan: 'promo_3',
      kinds: ['socio', 'socio', 'socio'],
    });
    await asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_3', 410000, 'Grupo')`,
      [first],
    ));
    await expect(asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_3', 410000, 'Otra vez')`,
      [second],
    ))).rejects.toThrow(/una vez por grupo/);
  });

  it('el cuarto hermano solo admite la inscripción', async () => {
    const guardianId = randomUUID();
    await query(`insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor cuarto')`, [guardianId]);
    const ids = await makeGroup({
      guardianId,
      plan: 'hermano_4',
      kinds: ['socio', 'socio', 'socio', 'socio'],
    });
    await expect(asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'hermano_4', 0, 'Plan')`,
      [ids[3]],
    ))).rejects.toThrow(/solo paga la inscripción/);
    await asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'Inscripción')`,
      [ids[3]],
    ));
  });

  it('bloquea un grupo mixto y un quinto hermano', async () => {
    const mixedGuardian = randomUUID();
    await query(`insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor mixto')`, [mixedGuardian]);
    const mixed = await makeGroup({
      guardianId: mixedGuardian,
      plan: 'promo_2',
      kinds: ['socio', 'no_socio'],
    });
    await expect(asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_2', 280000, 'Mixto')`,
      [mixed[0]],
    ))).rejects.toThrow(/grupo mixto/);

    const fifthGuardian = randomUUID();
    await query(`insert into public.colonia_guardians (id, full_name) values ($1, 'Tutor quinto')`, [fifthGuardian]);
    const fifth = await makeGroup({
      guardianId: fifthGuardian,
      plan: 'promo_3',
      kinds: ['socio', 'socio', 'socio', 'socio', 'socio'],
    });
    await expect(asAdmin((client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_promocion', 'promo_3', 410000, 'Quinto')`,
      [fifth[0]],
    ))).rejects.toThrow(/quinto hermano/);
  });
});
