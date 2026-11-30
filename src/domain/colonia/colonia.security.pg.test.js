/**
 * Seguridad e integridad de Colonia. Postgres descartable. No toca producción.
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
const securitySql = readFileSync(join(root, 'supabase/migrations/20261130220000_colonia_security_integrity.sql'), 'utf8');

let cluster;
let databaseDir;
let pool;
let seasonId;
const titularId = randomUUID();
const childId = randomUUID();
const outsiderId = randomUUID();
const titularUid = randomUUID();
const outsiderUid = randomUUID();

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
  document_number text,
  outstanding_balance numeric(14,2) default 0,
  profile_id uuid,
  meta jsonb not null default '{}'::jsonb
);
create table if not exists public.member_dues_entries (
  id uuid primary key default gen_random_uuid(),
  member_id uuid,
  amount numeric(14,2)
);
create table if not exists public.role_capabilities (
  capability text not null,
  role_key text not null,
  primary key (capability, role_key)
);
create or replace function public.has_admin_access()
returns boolean language sql stable as $$
  select coalesce(current_setting('jc.is_admin', true), 'off') = 'on'
$$;
create or replace function public.has_capability(p_capability text)
returns boolean language sql stable as $$
  select exists (
    select 1 from public.role_capabilities rc
    where rc.capability = p_capability
      and rc.role_key = coalesce(current_setting('jc.role_key', true), '')
  )
$$;
`;

async function query(sql, params = []) {
  return pool.query(sql, params);
}

async function asRole(roleKey, isAdmin, uid, fn) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid || randomUUID()]);
    await client.query(`select set_config('jc.is_admin', $1, true)`, [isAdmin ? 'on' : 'off']);
    await client.query(`select set_config('jc.role_key', $1, true)`, [roleKey || '']);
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

async function seedEnrollment({ plan = 'cuota', family = 'fam:100', suffix = 'a' } = {}) {
  const guardianId = randomUUID();
  const studentId = randomUUID();
  const enrollmentId = randomUUID();
  await query(
    `insert into public.colonia_guardians (id, full_name) values ($1, $2)`,
    [guardianId, `Tutor ${suffix}`],
  );
  await query(
    `insert into public.colonia_students (id, full_name, birth_date, member_kind, identity_key, document_number)
     values ($1, $2, '2016-04-01', 'socio', $3, $4)`,
    [studentId, `Alumno ${suffix}`, `dni:seed-${suffix}`, `5000${suffix}`],
  );
  await query(
    `insert into public.colonia_enrollments (id, season_id, student_id, guardian_id, plan_key, status, family_key)
     values ($1, $2, $3, $4, $5, 'pendiente', $6)`,
    [enrollmentId, seasonId, studentId, guardianId, plan, family],
  );
  return { guardianId, studentId, enrollmentId };
}

describe('seguridad e integridad de Colonia', () => {
  beforeAll(async () => {
    ({ cluster, databaseDir, pool } = await startEmbeddedPostgres({ label: 'colonia-security' }));
    await query(schemaSql);
    await query(moduleSql);
    await query(tariffSql);
    await query(securitySql);
    await query(`
      insert into public.role_capabilities (capability, role_key) values
        ('colonia.operate', 'admin'),
        ('colonia.collect', 'cashier'),
        ('colonia.attend', 'teacher')
      on conflict do nothing
    `);
    seasonId = (await query(`select id from public.colonia_seasons where code = '2026-2027'`)).rows[0].id;
    await query(
      `update public.colonia_seasons
       set enrollment_opens_on = current_date - 1,
           enrollment_closes_on = current_date + 1,
           promotion_periodicity = 'season'
       where id = $1`,
      [seasonId],
    );
    await query(
      `insert into public.members (id, member_number, full_name, document_number, outstanding_balance, profile_id, meta)
       values
         ($1, '100', 'Titular Gómez', '20111000', 140000, $2, '{"familyPrincipalNumber":"100"}'),
         ($3, '101', 'Ana Gómez', '30111222', 0, null, '{"familyPrincipalNumber":"100"}'),
         ($4, '200', 'Otro Club', '20222000', 70000, $5, '{"familyPrincipalNumber":"200"}')`,
      [titularId, titularUid, childId, outsiderId, outsiderUid],
    );
    await query(`insert into public.member_dues_entries (member_id, amount) values ($1, 140000)`, [titularId]);
  }, 180000);

  afterAll(async () => {
    await pool?.end();
    await stopEmbeddedPostgres({ cluster, databaseDir });
  });

  it('no cree en la categoría ni en la identidad que manda el cliente', async () => {
    const result = await asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Ana Gómez","document_number":"30.111.222","birth_date":"2016-04-01","member_kind":"no_socio","member_id":"${outsiderId}","member_number":"200","identity_key":"dni:000"}'::jsonb,
         '{"full_name":"Titular Gómez","relationship":"madre"}'::jsonb,
         'cuota', $2, 'clave-ana'
       ) as payload`,
      [seasonId, titularId],
    ));
    const student = result.rows[0].payload.student;
    expect(student.member_kind).toBe('socio');
    expect(student.member_id).toBe(childId);
    expect(student.member_number).toBe('101');
    expect(student.identity_key).toBe('dni:30111222');
    expect(Number((await query(`select outstanding_balance from public.members where id = $1`, [titularId])).rows[0].outstanding_balance)).toBe(140000);
  });

  it('impide que otro responsable vincule al mismo alumno o reuse la clave', async () => {
    await expect(asRole('member', false, outsiderUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Ana Gómez","document_number":"30111222","birth_date":"2016-04-01","member_kind":"socio"}'::jsonb,
         '{"full_name":"Otro Club"}'::jsonb,
         'cuota', $2, 'clave-ajena'
       )`,
      [seasonId, outsiderId],
    ))).rejects.toThrow(/alumno ajeno/);

    await expect(asRole('member', false, outsiderUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Otra","document_number":"30999000","birth_date":"2015-01-01"}'::jsonb,
         '{"full_name":"Otro Club"}'::jsonb,
         'cuota', $2, 'clave-ana'
       )`,
      [seasonId, outsiderId],
    ))).rejects.toThrow(/idempotencia/);

    const authz = await query(
      `select revoked_at from public.colonia_guardian_authorizations where member_id = $1`,
      [outsiderId],
    );
    expect(authz.rows).toHaveLength(0);
  });

  it('no reactiva una autorización revocada', async () => {
    const studentId = randomUUID();
    await query(
      `insert into public.colonia_students (id, full_name, document_number, birth_date, member_kind, member_id, identity_key)
       values ($1, 'Alumno revocado', '30888000', '2014-02-02', 'socio', $2, 'dni:30888000')`,
      [studentId, titularId],
    );
    await query(
      `insert into public.colonia_guardian_authorizations (member_id, student_id, can_enroll, revoked_at)
       values ($1, $2, true, now())`,
      [outsiderId, studentId],
    );
    await expect(asRole('member', false, outsiderUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Alumno revocado","document_number":"30888000","birth_date":"2014-02-02"}'::jsonb,
         '{"full_name":"Otro Club"}'::jsonb,
         'cuota', $2, 'clave-revocada'
       )`,
      [seasonId, outsiderId],
    ))).rejects.toThrow(/alumno ajeno/);
    const revoked = await query(
      `select revoked_at is not null as revoked
       from public.colonia_guardian_authorizations
       where member_id = $1 and student_id = $2`,
      [outsiderId, studentId],
    );
    expect(revoked.rows[0].revoked).toBe(true);
  });

  it('un alta familiar que falla no deja inscripciones parciales', async () => {
    await expect(asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'promo_2',
         '{"full_name":"Tutor mixto","document_number":"27111000"}'::jsonb,
         '[
            {"full_name":"Uno","document_number":"40111001","birth_date":"2016-01-01"},
            {"full_name":"Ajeno","document_number":"20222000","birth_date":"2015-01-01"}
          ]'::jsonb,
         null
       )`,
      [seasonId],
    ))).rejects.toThrow(/grupo mixto/);
    const left = await query(
      `select count(*)::int as total from public.colonia_students where full_name in ('Uno', 'Ajeno')`,
    );
    expect(left.rows[0].total).toBe(0);
  });

  it('solo un integrante recibe el cuarto hermano', async () => {
    await expect(asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'hermano_4',
         '{"full_name":"Tutor cuarto"}'::jsonb,
         '[
            {"full_name":"H1","document_number":"41111001","birth_date":"2016-01-01","member_number":"100"},
            {"full_name":"H2","document_number":"41111002","birth_date":"2017-01-01","member_number":"101"}
          ]'::jsonb,
         null
       )`,
      [seasonId],
    ))).rejects.toThrow(/Solo un integrante/);

    for (const suffix of ['1', '2', '3']) {
      await seedEnrollment({ plan: 'promo_3', family: 'fam:400', suffix: `c${suffix}` });
    }
    await query(
      `insert into public.members (id, member_number, full_name, document_number, profile_id, meta)
       values ($1, '401', 'Cuarto Gómez', '30444001', null, '{"familyPrincipalNumber":"400"}')`,
      [randomUUID()],
    );
    await asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'hermano_4',
         '{"full_name":"Tutor cuarto"}'::jsonb,
         '[{"full_name":"Cuarto","document_number":"41111004","birth_date":"2018-01-01","member_number":"401"}]'::jsonb,
         null
       )`,
      [seasonId],
    ));
    await expect(asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'hermano_4',
         '{"full_name":"Tutor cuarto"}'::jsonb,
         '[{"full_name":"Quinto intento","document_number":"41111005","birth_date":"2019-01-01","member_number":"401"}]'::jsonb,
         null
       )`,
      [seasonId],
    ))).rejects.toThrow(/ya está asignado/);
    const fourth = await query(
      `select count(*)::int as total
       from public.colonia_enrollments
       where season_id = $1 and family_key = 'fam:400' and plan_key = 'hermano_4' and status <> 'cancelada'`,
      [seasonId],
    );
    expect(fourth.rows[0].total).toBe(1);
  });

  it('respeta tarifas vencidas, futuras y el concepto del plan', async () => {
    await query(
      `insert into public.colonia_tariffs (season_id, version, member_kind, plan_key, concept, amount, effective_from, effective_to)
       values
         ($1, 8, 'any', 'inscripcion', 'colonia_inscripcion', 1, current_date - 30, current_date - 1),
         ($1, 9, 'any', 'inscripcion', 'colonia_inscripcion', 999999, current_date + 10, null)`,
      [seasonId],
    );
    const { enrollmentId } = await seedEnrollment({ plan: 'cuota', family: 'fam:caja', suffix: 'tarifa' });
    await expect(asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 999999, 'futura')`,
      [enrollmentId],
    ))).rejects.toThrow(/tarifario/);
    await expect(asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_temporada', 'temporada', 150000, 'otro plan')`,
      [enrollmentId],
    ))).rejects.toThrow(/no corresponde/);
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'vigente')`,
      [enrollmentId],
    ));
    const archived = await query(
      `select amount::int as amount from public.colonia_charges where enrollment_id = $1`,
      [enrollmentId],
    );
    expect(archived.rows[0].amount).toBe(50000);
  });

  it('bloquea el pago sin cargo, el sobrepago y no toca la cuota social', async () => {
    const { enrollmentId } = await seedEnrollment({ plan: 'cuota', family: 'fam:pago', suffix: 'pago' });
    await expect(asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_record_payment($1, 'transferencia', 50000, 'pending', 'TRX-0', 'pay-empty', 'Caja')`,
      [enrollmentId],
    ))).rejects.toThrow(/No hay cargos/);
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'Inscripción')`,
      [enrollmentId],
    ));
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_record_payment($1, 'transferencia', 50000, 'pending', 'TRX-1', 'pay-1', 'Caja')`,
      [enrollmentId],
    ));
    await expect(asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_record_payment($1, 'transferencia', 50000, 'pending', 'TRX-2', 'pay-2', 'Caja')`,
      [enrollmentId],
    ))).rejects.toThrow(/supera los cargos/);
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `update public.colonia_payments set status = 'confirmed' where idempotency_key = 'pay-1'`,
    ));
    const payment = await query(
      `select amount::int as amount, status from public.colonia_payments where idempotency_key = 'pay-1'`,
    );
    expect(payment.rows[0]).toMatchObject({ amount: 50000, status: 'confirmed' });
    const balance = await query(`select outstanding_balance::int as balance from public.members where id = $1`, [titularId]);
    expect(balance.rows[0].balance).toBe(140000);
  });

  it('serializa dos cargos y dos pagos concurrentes', async () => {
    const { enrollmentId } = await seedEnrollment({ plan: 'cuota', family: 'fam:race', suffix: 'race' });
    const charges = await Promise.allSettled([
      asRole('cashier', false, randomUUID(), (client) => client.query(
        `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'A')`,
        [enrollmentId],
      )),
      asRole('cashier', false, randomUUID(), (client) => client.query(
        `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'B')`,
        [enrollmentId],
      )),
    ]);
    expect(charges.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const posted = await query(
      `select count(*)::int as total from public.colonia_charges where enrollment_id = $1 and status = 'posted'`,
      [enrollmentId],
    );
    expect(posted.rows[0].total).toBe(1);
    const payments = await Promise.allSettled([
      asRole('cashier', false, randomUUID(), (client) => client.query(
        `select public.colonia_record_payment($1, 'efectivo', 50000, 'confirmed', null, 'race-a', 'Caja')`,
        [enrollmentId],
      )),
      asRole('cashier', false, randomUUID(), (client) => client.query(
        `select public.colonia_record_payment($1, 'efectivo', 50000, 'confirmed', null, 'race-b', 'Caja')`,
        [enrollmentId],
      )),
    ]);
    expect(payments.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
    const paid = await query(
      `select count(*)::int as total from public.colonia_payments where enrollment_id = $1`,
      [enrollmentId],
    );
    expect(paid.rows[0].total).toBe(1);
  });

  it('aplica los permisos reales de cada rol', async () => {
    const { enrollmentId } = await seedEnrollment({ plan: 'cuota', family: 'fam:rol', suffix: 'rol' });
    await expect(asRole('teacher', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'Profe')`,
      [enrollmentId],
    ))).rejects.toThrow(/Sin permiso/);
    await expect(asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_enroll_family($1, 'cuota', '{"full_name":"X"}'::jsonb, '[{"full_name":"Y","birth_date":"2016-01-01"}]'::jsonb, $2)`,
      [seasonId, titularId],
    ))).rejects.toThrow(/Sin permiso/);
    await expect(asRole('', false, '', (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'Anon')`,
      [enrollmentId],
    ))).rejects.toThrow(/logueado|Sin permiso/);
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_inscripcion', 'inscripcion', 50000, 'Caja')`,
      [enrollmentId],
    ));
  });

  it('la migración no reescribe cargos ni pagos históricos', () => {
    expect(securitySql).not.toMatch(/update public\.colonia_charges/i);
    expect(securitySql).not.toMatch(/update public\.colonia_payments/i);
    expect(securitySql).not.toMatch(/update public\.members/i);
    expect(securitySql).not.toMatch(/update public\.journal_entries/i);
  });
});
