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
const identitySql = readFileSync(join(root, 'supabase/migrations/20261130233000_colonia_identity_interest.sql'), 'utf8');
const nonmembersGroupSql = readFileSync(join(root, 'supabase/migrations/20261211134500_colonia_no_socios_sin_grupo_padron.sql'), 'utf8');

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
  status text not null default 'active',
  outstanding_balance numeric(14,2) default 0,
  profile_id uuid,
  meta jsonb not null default '{}'::jsonb
);
create or replace function public.member_calendar_date(p_raw text)
returns date
language plpgsql
immutable
as $fn$
declare
  v text := left(btrim(coalesce(p_raw, '')), 10);
  y int;
  m int;
  d int;
  leap boolean;
begin
  if v !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return null;
  end if;
  y := substr(v, 1, 4)::int;
  m := substr(v, 6, 2)::int;
  d := substr(v, 9, 2)::int;
  if m < 1 or m > 12 or d < 1 then
    return null;
  end if;
  if m in (1, 3, 5, 7, 8, 10, 12) then
    if d > 31 then return null; end if;
  elsif m in (4, 6, 9, 11) then
    if d > 30 then return null; end if;
  else
    leap := (y % 4 = 0 and y % 100 <> 0) or (y % 400 = 0);
    if d > 29 or (d = 29 and not leap) then return null; end if;
  end if;
  return make_date(y, m, d);
exception
  when others then
    return null;
end;
$fn$;
create or replace function public.member_is_operational(
  p_member public.members,
  p_today date default null
)
returns boolean
language plpgsql
stable
as $fn$
declare
  v_today date := coalesce(p_today, current_date);
  v_status text := lower(coalesce(p_member.status::text, ''));
  v_baja date := public.member_calendar_date(p_member.meta->>'bajaFecha');
begin
  if p_member.id is null then
    return false;
  end if;
  if v_status in ('suspended', 'pending', 'baja') then
    return false;
  end if;
  if v_status = 'inactive' then
    return v_baja is not null and v_baja > v_today;
  end if;
  if v_status = 'active' then
    return v_baja is null or v_baja > v_today;
  end if;
  return false;
end;
$fn$;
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
    ({ cluster, databaseDir, pool } = await startEmbeddedPostgres({
      label: 'colonia-security',
      clusterOptions: { postgresFlags: ['-c', 'unix_socket_directories='] },
    }));
    await query(schemaSql);
    await query(moduleSql);
    await query(tariffSql);
    await query(securitySql);
    await query(identitySql);
    await query(nonmembersGroupSql);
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
    ))).rejects.toThrow(/revocada/);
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
    for (const sql of [securitySql, identitySql]) {
      expect(sql).not.toMatch(/update public\.colonia_charges/i);
      expect(sql).not.toMatch(/update public\.colonia_payments/i);
      expect(sql).not.toMatch(/update public\.members/i);
      expect(sql).not.toMatch(/update public\.journal_entries/i);
    }
  });

  it('deja fuera de la tarifa socio a quien no está operativo', async () => {
    const inactiveId = randomUUID();
    const bajaId = randomUUID();
    const futureId = randomUUID();
    await query(
      `insert into public.members (id, member_number, full_name, document_number, status, meta)
       values
         ($1, '150', 'Inactivo Gómez', '30111500', 'inactive', '{"familyPrincipalNumber":"100"}'),
         ($2, '151', 'Baja Gómez', '30111501', 'active', jsonb_build_object('familyPrincipalNumber', '100', 'bajaFecha', (current_date - 1)::text)),
         ($3, '152', 'Baja futura Gómez', '30111502', 'inactive', jsonb_build_object('familyPrincipalNumber', '100', 'bajaFecha', (current_date + 30)::text))`,
      [inactiveId, bajaId, futureId],
    );
    const inactive = await asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Inactivo Gómez","document_number":"30111500","birth_date":"2015-03-01","member_kind":"socio"}'::jsonb,
         '{"full_name":"Titular Gómez"}'::jsonb,
         'cuota', $2, 'clave-inactivo'
       ) as payload`,
      [seasonId, titularId],
    ));
    expect(inactive.rows[0].payload.student.member_kind).toBe('no_socio');
    expect(inactive.rows[0].payload.student.member_id).toBeNull();
    const pastBaja = await asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Baja Gómez","document_number":"30.111.501","birth_date":"2015-03-02","member_kind":"socio"}'::jsonb,
         '{"full_name":"Titular Gómez"}'::jsonb,
         'cuota', $2, 'clave-baja'
       ) as payload`,
      [seasonId, titularId],
    ));
    expect(pastBaja.rows[0].payload.student.member_kind).toBe('no_socio');
    const futureBaja = await asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Baja futura Gómez","document_number":"30111502","birth_date":"2015-03-03","member_kind":"no_socio"}'::jsonb,
         '{"full_name":"Titular Gómez"}'::jsonb,
         'cuota', $2, 'clave-futura'
       ) as payload`,
      [seasonId, titularId],
    ));
    expect(futureBaja.rows[0].payload.student.member_kind).toBe('socio');
    expect(futureBaja.rows[0].payload.student.member_id).toBe(futureId);
  });

  it('bloquea un documento o un número repetido y no inscribe', async () => {
    const firstId = randomUUID();
    const secondId = randomUUID();
    await query(
      `insert into public.members (id, member_number, full_name, document_number, status, meta)
       values
         ($1, '160', 'Duplicado activo', '30111600', 'active', '{"familyPrincipalNumber":"100"}'),
         ($2, '161', 'Duplicado inactivo', '30.111.600', 'inactive', '{"familyPrincipalNumber":"100"}')`,
      [firstId, secondId],
    );
    await expect(asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Duplicado","document_number":"30111600","birth_date":"2014-01-01","member_kind":"socio"}'::jsonb,
         '{"full_name":"Titular Gómez"}'::jsonb,
         'cuota', $2, 'clave-duplicado'
       )`,
      [seasonId, titularId],
    ))).rejects.toThrow(/Administración tiene que resolver la identidad/);
    const students = await query(
      `select count(*)::int as total from public.colonia_students where document_number = '30111600'`,
    );
    expect(students.rows[0].total).toBe(0);

    const numberA = randomUUID();
    const numberB = randomUUID();
    await query(
      `insert into public.members (id, member_number, full_name, document_number, status, meta)
       values
         ($1, '0170', 'Número A', '30111701', 'active', '{"familyPrincipalNumber":"170"}'),
         ($2, '170', 'Número B', '30111702', 'inactive', '{"familyPrincipalNumber":"170"}')`,
      [numberA, numberB],
    );
    await expect(asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'cuota',
         '{"full_name":"Tutor número","document_number":"27111700"}'::jsonb,
         '[{"full_name":"Número duplicado","document_number":"40111700","birth_date":"2016-01-01","member_number":"170"}]'::jsonb,
         null
       )`,
      [seasonId],
    ))).rejects.toThrow(/Administración tiene que resolver la identidad/);
    const numbered = await query(
      `select count(*)::int as total from public.colonia_students where full_name = 'Número duplicado'`,
    );
    expect(numbered.rows[0].total).toBe(0);
  });

  it('una autorización revocada gana al grupo familiar', async () => {
    const siblingId = randomUUID();
    const studentId = randomUUID();
    await query(
      `insert into public.members (id, member_number, full_name, document_number, status, meta)
       values ($1, '180', 'Hermano Gómez', '30111800', 'active', '{"familyPrincipalNumber":"100"}')`,
      [siblingId],
    );
    await query(
      `insert into public.colonia_students (id, full_name, document_number, birth_date, member_kind, member_id, identity_key)
       values ($1, 'Hermano Gómez', '30111800', '2013-05-05', 'socio', $2, 'dni:30111800')`,
      [studentId, siblingId],
    );
    await query(
      `insert into public.colonia_guardian_authorizations (member_id, student_id, can_enroll, revoked_at)
       values ($1, $2, true, now())`,
      [titularId, studentId],
    );
    await expect(asRole('member', false, titularUid, (client) => client.query(
      `select public.colonia_submit_portal_enrollment(
         $1,
         '{"full_name":"Hermano Gómez","document_number":"30111800","birth_date":"2013-05-05"}'::jsonb,
         '{"full_name":"Titular Gómez","relationship":"padre"}'::jsonb,
         'cuota', $2, 'clave-revocada-hogar'
       )`,
      [seasonId, titularId],
    ))).rejects.toThrow(/revocada/);
    const enrolled = await query(
      `select count(*)::int as total
       from public.colonia_enrollments
       where portal_meta->>'idempotency_key' = 'clave-revocada-hogar'`,
    );
    expect(enrolled.rows[0].total).toBe(0);
    const stillRevoked = await query(
      `select revoked_at is not null as revoked
       from public.colonia_guardian_authorizations
       where member_id = $1 and student_id = $2`,
      [titularId, studentId],
    );
    expect(stillRevoked.rows[0].revoked).toBe(true);
  });

  it('comparte fam: o tutor: dentro de la familia y no fusiona otra', async () => {
    const legacyGuardian = randomUUID();
    const legacyEnrollment = randomUUID();
    const legacyStudent = randomUUID();
    const foreignGuardian = randomUUID();
    const foreignEnrollment = randomUUID();
    const foreignStudent = randomUUID();
    await query(
      `insert into public.colonia_guardians (id, full_name, document_number) values
         ($1, 'Tutor legado', '27999111'),
         ($2, 'Tutor ajeno', '27999222')`,
      [legacyGuardian, foreignGuardian],
    );
    await query(
      `insert into public.colonia_students (id, full_name, birth_date, member_kind, identity_key, document_number)
       values
         ($1, 'Legado uno', '2014-01-01', 'no_socio', 'dni:legado-1', '40999111'),
         ($2, 'Ajeno uno', '2014-01-02', 'no_socio', 'dni:ajeno-1', '40999222')`,
      [legacyStudent, foreignStudent],
    );
    await query(
      `insert into public.colonia_enrollments (id, season_id, student_id, guardian_id, plan_key, status, family_key)
       values
         ($1, $3, $4, $5, 'cuota', 'pendiente', $6),
         ($2, $3, $7, $8, 'cuota', 'pendiente', $9)`,
      [
        legacyEnrollment, foreignEnrollment, seasonId,
        legacyStudent, legacyGuardian, `guardian:${legacyGuardian}`,
        foreignStudent, foreignGuardian, `guardian:${foreignGuardian}`,
      ],
    );
    const first = await asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'cuota',
         '{"full_name":"Tutor legado","document_number":"27.999.111"}'::jsonb,
         '[
            {"full_name":"Nuevo uno","document_number":"40999112","birth_date":"2016-02-01"},
            {"full_name":"Nuevo dos","document_number":"40999113","birth_date":"2017-02-01"}
          ]'::jsonb,
         null
       ) as payload`,
      [seasonId],
    ));
    const second = await asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'cuota',
         '{"full_name":"Tutor legado","document_number":"27999111"}'::jsonb,
         '[{"full_name":"Nuevo tres","document_number":"40999114","birth_date":"2018-02-01"}]'::jsonb,
         null
       ) as payload`,
      [seasonId],
    ));
    expect(first.rows[0].payload.family_key).toBe('tutor:27999111');
    expect(second.rows[0].payload.family_key).toBe('tutor:27999111');
    const keys = await query(
      `select distinct family_key
       from public.colonia_enrollments as enroll
       join public.colonia_students as student on student.id = enroll.student_id
       where student.full_name in ('Nuevo uno', 'Nuevo dos', 'Nuevo tres')
          or enroll.id = $1`,
      [legacyEnrollment],
    );
    expect(keys.rows.map((row) => row.family_key)).toEqual(['tutor:27999111']);
    const foreign = await query(
      `select family_key from public.colonia_enrollments where id = $1`,
      [foreignEnrollment],
    );
    expect(foreign.rows[0].family_key).toBe(`guardian:${foreignGuardian}`);

    const household = await asRole('admin', false, randomUUID(), (client) => client.query(
      `select public.colonia_enroll_family(
         $1, 'cuota',
         '{"full_name":"Titular Gómez","document_number":"20111000"}'::jsonb,
         '[
            {"full_name":"Ana otra vez","document_number":"30111222","birth_date":"2016-04-01","member_number":"101"},
            {"full_name":"Titular hijo","document_number":"20111000","birth_date":"1980-01-01","member_number":"100"}
          ]'::jsonb,
         null
       ) as payload`,
      [seasonId],
    ));
    expect(household.rows[0].payload.family_key).toBe('fam:100');
    expect(household.rows[0].payload.enrollments.every((row) => row.member_kind === 'socio')).toBe(true);
    const foreignAfter = await query(
      `select family_key from public.colonia_enrollments where id = $1`,
      [foreignEnrollment],
    );
    expect(foreignAfter.rows[0].family_key).toBe(`guardian:${foreignGuardian}`);
  });

  it.each(['inactive', 'baja_efectiva'])('no exige grupo de padrón a no socios con fichas históricas: %s', async (variant) => {
    const firstId = randomUUID();
    const secondId = randomUUID();
    const base = variant === 'inactive' ? '431200' : '431300';
    const guardianDocument = `${base}90`;
    await query(
      `insert into public.members (id,member_number,full_name,document_number,status,outstanding_balance,meta)
       values ($1,$3,'Histórico uno',$4,$5,120000,$6::jsonb),
              ($2,$7,'Histórico dos',$8,'inactive',80000,'{"familyPrincipalNumber":"222"}')`,
      [firstId,secondId,`${base}1`,`${base}01`,variant === 'inactive' ? 'inactive' : 'active',
        JSON.stringify({ familyPrincipalNumber: '111', ...(variant === 'baja_efectiva' ? { bajaFecha: '2020-01-01' } : {}) }),
        `${base}2`,`${base}02`],
    );
    const result = await asRole('admin',false,randomUUID(),client => client.query(
      `select public.colonia_enroll_family($1,'cuota',$2::jsonb,$3::jsonb,null) as payload`,
      [seasonId,JSON.stringify({full_name:'Responsable sólo Colonia',document_number:guardianDocument,phone:'2640000000'}),
        JSON.stringify([1,2].map(n => ({full_name:`No socio ${variant} ${n}`,document_number:`${base}0${n}`,birth_date:'2018-02-01',member_kind:'no_socio'})))],
    ));
    const payload = result.rows[0].payload;
    expect(payload.family_key).toBe(`tutor:${guardianDocument}`);
    expect(payload.affects_social_dues).toBe(false);
    expect(payload.enrollments).toHaveLength(2);
    expect(payload.enrollments.every(e => e.member_kind === 'no_socio')).toBe(true);
    const saved = await query(
      `select s.member_kind,s.member_id,s.member_number,e.family_key,
        public.colonia_tariff_amount(e.season_id,s.member_kind,'cuota')::int as monthly_tariff,
        (select sum(c.amount)::int from public.colonia_charges c where c.enrollment_id=e.id and c.concept='colonia_inscripcion') as inscription_amount
       from public.colonia_enrollments e join public.colonia_students s on s.id=e.student_id
       where e.id=any($1::uuid[])`,[payload.enrollments.map(e => e.id)],
    );
    expect(saved.rows).toHaveLength(2);
    for (const row of saved.rows) expect(row).toEqual({member_kind:'no_socio',member_id:null,member_number:null,family_key:`tutor:${guardianDocument}`,monthly_tariff:180000,inscription_amount:50000});
    const historical = await query(`select id,status,outstanding_balance::int as balance,meta from public.members where id=any($1::uuid[])`,[[firstId,secondId]]);
    expect(historical.rows.find(m => m.id === firstId)).toMatchObject({status:variant === 'inactive' ? 'inactive' : 'active',balance:120000,meta:{familyPrincipalNumber:'111'}});
    expect(historical.rows.find(m => m.id === secondId)).toMatchObject({status:'inactive',balance:80000,meta:{familyPrincipalNumber:'222'}});
  });

  it('conserva la validación de hogares para socios aunque el cliente envíe no_socio', async () => {
    await expect(asRole('admin',false,randomUUID(),client => client.query(
      `select public.colonia_enroll_family($1,'cuota',
        '{"full_name":"Tutor ajeno","document_number":"43140090"}',
        '[{"full_name":"Socio A","document_number":"43140001","birth_date":"2018-01-01","member_number":"100","member_kind":"no_socio"},
          {"full_name":"Socio B","document_number":"43140002","birth_date":"2018-01-01","member_number":"200","member_kind":"no_socio"}]',null)`,[seasonId],
    ))).rejects.toThrow(/grupo mixto|mismo grupo familiar/);
    expect((await query(`select count(*)::int as n from public.colonia_students where document_number in ('43140001','43140002')`)).rows[0].n).toBe(0);
  });

  it('un no socio histórico sigue necesitando identificar al responsable de Colonia', async () => {
    await query(`insert into public.members(id,member_number,full_name,document_number,status,meta)
      values($1,'431500','Histórico sin tutor','43150001','inactive','{"familyPrincipalNumber":"111"}')`,[randomUUID()]);
    await expect(asRole('admin',false,randomUUID(),client => client.query(
      `select public.colonia_enroll_family($1,'cuota','{"full_name":"Tutor sin documento"}',
       '[{"full_name":"Sin tutor","document_number":"43150001","birth_date":"2018-01-01"}]',null)`,[seasonId],
    ))).rejects.toThrow(/documento del responsable/);
    expect((await query(`select count(*)::int as n from public.colonia_students where document_number='43150001'`)).rows[0].n).toBe(0);
  });

  it('exige el 15 % de la cuota publicada y deja pasar el interés exacto', async () => {
    const seeded = await seedEnrollment({ plan: 'cuota', family: 'fam:interes', suffix: 'interes' });
    const { enrollmentId, studentId } = seeded;
    await query(
      `update public.colonia_students set member_kind = 'socio' where id = $1`,
      [studentId],
    );
    await asRole('cashier', false, randomUUID(), (client) => client.query(
      `select public.colonia_post_charge($1, 'colonia_cuota', 'cuota', 150000, 'Cuota socio')`,
      [enrollmentId],
    ));
    await expect(query(
      `insert into public.colonia_payments (season_id, enrollment_id, student_id, method, amount, status, idempotency_key, meta)
       values ($1, $2, $3, 'efectivo', 160000, 'pending', 'interes-malo', '{"interestAmount":10000,"interestRate":0.15}')`,
      [seasonId, enrollmentId, studentId],
    )).rejects.toThrow(/15 %/);
    await expect(query(
      `insert into public.colonia_payments (season_id, enrollment_id, student_id, method, amount, status, idempotency_key, meta)
       values ($1, $2, $3, 'efectivo', 172500, 'pending', 'interes-tasa', '{"interestAmount":22500,"interestRate":0.2}')`,
      [seasonId, enrollmentId, studentId],
    )).rejects.toThrow(/15 %/);
    await query(
      `insert into public.colonia_payments (season_id, enrollment_id, student_id, method, amount, status, idempotency_key, meta)
       values ($1, $2, $3, 'efectivo', 172500, 'pending', 'interes-ok', '{"interestAmount":22500,"interestRate":0.15}')`,
      [seasonId, enrollmentId, studentId],
    );
    await expect(query(
      `update public.colonia_payments
       set meta = '{"interestAmount":1,"interestRate":0.15}'
       where idempotency_key = 'interes-ok'`,
    )).rejects.toThrow(/15 %/);
    const kept = await query(
      `select meta->>'interestAmount' as interest
       from public.colonia_payments where idempotency_key = 'interes-ok'`,
    );
    expect(kept.rows[0].interest).toBe('22500');
    const balance = await query(`select outstanding_balance::int as balance from public.members where id = $1`, [titularId]);
    expect(balance.rows[0].balance).toBe(140000);
  });
});
