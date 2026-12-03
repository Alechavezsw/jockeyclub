/**
 * Período de Mercado Pago contra el imputador y los triggers de producción.
 * paid_at queda en el día del dinero. No se reescriben cobros históricos.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const imputerSql = readFileSync(join(root, 'supabase/migrations/20261123230000_subscription_pending_and_debit_capital.sql'), 'utf8');
const idempotencySql = readFileSync(join(root, 'supabase/migrations/20261103220000_member_payment_idempotency.sql'), 'utf8');
const tenisScopeSql = readFileSync(join(root, 'supabase/migrations/20261117100000_member_payments_stamp_tenis_scope.sql'), 'utf8');
const migrationSql = readFileSync(join(root, 'supabase/migrations/20261130160000_mp_payment_period_integrity.sql'), 'utf8');

let cluster;
let databaseDir;
let pool;

function query(text, params) {
  return pool.query(text, params);
}

function num(value) {
  return Number(value || 0);
}

async function asRole(role, fn) {
  const client = await pool.connect();
  try {
    await client.query(`set role ${role}`);
    return await fn(client);
  } finally {
    await client.query('reset role');
    client.release();
  }
}

async function withSession(dbRole, actorId, fn) {
  const client = await pool.connect();
  try {
    await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [actorId || '']);
    await client.query(`set role ${dbRole}`);
    return await fn(client);
  } finally {
    await client.query('reset role');
    await client.query(`select set_config('request.jwt.claim.sub', '', false)`);
    client.release();
  }
}

async function createActor(profileRole, roleKey = profileRole) {
  const actorId = randomUUID();
  await query('insert into public.profiles (id, role) values ($1, $2)', [actorId, profileRole]);
  if (roleKey) {
    await query(
      'insert into public.profile_roles (profile_id, role_key) values ($1, $2)',
      [actorId, roleKey],
    );
  }
  return actorId;
}

async function seedMember(balance, periods) {
  const memberId = randomUUID();
  await query(
    `insert into public.members (id, member_number, full_name, outstanding_balance)
     values ($1, $2, 'Socio de prueba', $3)`,
    [memberId, memberId.slice(0, 8), balance],
  );
  if (balance > 0) {
    await query(
      `insert into public.member_dues_entries (member_id, amount, kind, source)
       values ($1, $2, 'charge', $3)`,
      [memberId, balance, `opening:${memberId}`],
    );
  }
  for (const period of periods) {
    await query(
      `insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
       values ($1, $2, $3, $3, $4)`,
      [memberId, period.dueOn, period.capital, period.lateBase ?? period.capital],
    );
  }
  return memberId;
}

async function makeIntent({ memberId, amount, kind = 'dues', concept = 'Cuota social', meta = {}, currency = 'ARS' }) {
  const intentId = randomUUID();
  await query(
    `insert into public.mp_intents (
       id, kind, status, member_id, member_number, amount, currency, external_reference, concept, meta
     ) values ($1, $2, 'pending', $3, '1001', $4, $5, $6, $7, $8::jsonb)`,
    [intentId, kind, memberId, amount, currency, `mp-${intentId.slice(0, 8)}`, concept, JSON.stringify(meta)],
  );
  return intentId;
}

async function apply(intentId, providerId, status, amount) {
  const result = await query(
    'select public.apply_mp_approved_payment($1, $2, $3, $4)::jsonb as result',
    [intentId, providerId, status, amount],
  );
  return result.rows[0].result;
}

async function paymentOf(intentId) {
  const result = await query(
    `select id, amount::text as amount, paid_at::text as paid_at, period_label, journal_entry_id, meta
     from public.member_payments where meta->>'mp_intent_id' = $1`,
    [intentId],
  );
  return result.rows[0] || null;
}

async function financialSnapshot(memberId) {
  const [member, entries, periods, imputations, payments, journals] = await Promise.all([
    query('select outstanding_balance::text as balance from public.members where id = $1', [memberId]),
    query(
      `select source, kind, amount::text as amount, coalesce(charge_scope, '') as charge_scope
       from public.member_dues_entries where member_id = $1 order by source`,
      [memberId],
    ),
    query(
      `select due_on::text as due_on, capital::text as capital, capital_open::text as capital_open, late_base::text as late_base
       from public.member_dues_periods where member_id = $1 order by due_on`,
      [memberId],
    ),
    query(
      `select due_on::text as due_on, capital::text as capital, surcharge::text as surcharge,
              capital_open::text as capital_open, surcharge_open::text as surcharge_open, kind
       from public.dues_imputations where member_id = $1 and voided_at is null order by due_on, capital`,
      [memberId],
    ),
    query(
      `select amount::text as amount, paid_at::text as paid_at, period_label, journal_entry_id::text as journal_entry_id
       from public.member_payments where member_id = $1 order by receipt_number`,
      [memberId],
    ),
    query(
      `select jl.line_order, jl.debit::text as debit, jl.credit::text as credit, je.status
       from public.journal_lines jl
       join public.journal_entries je on je.id = jl.journal_entry_id
       where je.source_id in (select id from public.mp_intents where member_id = $1)
       order by je.source_id, jl.line_order`,
      [memberId],
    ),
  ]);
  return {
    balance: member.rows[0]?.balance ?? null,
    entries: entries.rows,
    periods: periods.rows,
    imputations: imputations.rows,
    payments: payments.rows,
    journals: journals.rows,
  };
}

describe('períodos de Mercado Pago con el imputador real', () => {
  beforeAll(async () => {
    const ctx = await startEmbeddedPostgres({ label: 'jockey-mp-periods', poolMax: 6 });
    cluster = ctx.cluster;
    databaseDir = ctx.databaseDir;
    pool = ctx.pool;

    await query(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      grant service_role to postgres;
      create schema if not exists auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create table public.profiles (id uuid primary key, role text);
      create table public.profile_roles (
        id uuid primary key default gen_random_uuid(),
        profile_id uuid not null references public.profiles (id),
        role_key text not null,
        revoked_at timestamptz
      );
      create function public.user_has_role(p_role text) returns boolean
      language sql stable security definer set search_path = public as $$
        select exists (
          select 1 from public.profile_roles pr
          where pr.profile_id = auth.uid()
            and pr.revoked_at is null
            and lower(pr.role_key) = lower(p_role)
        )
        or exists (
          select 1 from public.profiles p
          where p.id = auth.uid() and p.role::text = lower(p_role)
        );
      $$;
      create table public.audit_logs (
        id uuid primary key default gen_random_uuid(),
        actor_id uuid references public.profiles (id),
        action text not null,
        entity_type text not null,
        entity_id uuid,
        payload jsonb not null default '{}'::jsonb,
        created_at timestamptz not null default now()
      );
      create table public.members (
        id uuid primary key,
        member_number text not null,
        full_name text not null default 'Socio',
        email text,
        tier text not null default 'socio_individual',
        status text not null default 'active',
        outstanding_balance numeric(14,2) not null default 0,
        next_due_date date,
        overdue_since date,
        payment_method text,
        meta jsonb not null default '{}'::jsonb,
        updated_at timestamptz not null default now()
      );
      create table public.mp_intents (
        id uuid primary key,
        kind text not null,
        status text not null default 'pending',
        member_id uuid,
        member_number text,
        amount numeric(14,2) not null,
        currency text not null default 'ARS',
        preference_id text,
        preapproval_id text,
        provider_payment_id text,
        external_reference text not null,
        concept text,
        meta jsonb not null default '{}'::jsonb,
        applied_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.chart_of_accounts (
        id uuid primary key default gen_random_uuid(),
        code text,
        name text,
        is_active boolean not null default true
      );
      create table public.fiscal_periods (
        id uuid primary key default gen_random_uuid(),
        starts_on date not null,
        ends_on date not null
      );
      create table public.journal_entries (
        id uuid primary key default gen_random_uuid(),
        entry_number bigint generated always as identity,
        fiscal_period_id uuid not null,
        entry_date date not null,
        concept text not null,
        status text not null default 'draft',
        source_module text,
        source_id uuid,
        posted_at timestamptz,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table public.journal_lines (
        id uuid primary key default gen_random_uuid(),
        journal_entry_id uuid not null,
        account_id uuid not null,
        line_order smallint not null default 1,
        debit numeric(14,2) not null default 0,
        credit numeric(14,2) not null default 0,
        memo text
      );
      create table public.member_payments (
        id uuid primary key default gen_random_uuid(),
        member_id uuid not null,
        amount numeric(14,2) not null,
        paid_at date not null default current_date,
        method text,
        concept text,
        period_label text,
        receipt_number text,
        journal_entry_id uuid,
        idempotency_key text,
        meta jsonb not null default '{}'::jsonb
      );
      create table public.member_dues_entries (
        id uuid primary key default gen_random_uuid(),
        member_id uuid not null,
        amount numeric(14,2) not null,
        kind text not null,
        source text not null default '',
        charge_scope text,
        created_at timestamptz not null default now()
      );
      create unique index member_dues_entries_source_idx
        on public.member_dues_entries (source) where source <> '';
      create table public.member_dues_periods (
        member_id uuid not null,
        due_on date not null,
        capital numeric(14,2) not null,
        capital_open numeric(14,2) not null,
        late_base numeric(14,2) not null default 0,
        primary key (member_id, due_on)
      );
      create table public.dues_imputations (
        id uuid primary key default gen_random_uuid(),
        payment_id uuid not null,
        member_id uuid not null,
        due_on date not null,
        capital numeric(14,2) not null default 0,
        surcharge numeric(14,2) not null default 0,
        capital_open numeric(14,2) not null default 0,
        surcharge_open numeric(14,2) not null default 0,
        late_base_taken numeric(14,2) not null default 0,
        voided_at timestamptz,
        created_at timestamptz not null default now(),
        kind text not null default 'payment'
      );
      create table public.pool_accesses (
        id uuid primary key default gen_random_uuid(),
        access_date date not null default current_date,
        kind text not null,
        member_id uuid,
        member_number text,
        member_name text,
        guest_name text,
        host_member_number text,
        payment_amount numeric(14,2) not null default 0,
        payment_method text,
        payment_concept text,
        status text not null default 'active',
        source text,
        journal_entry_id uuid,
        meta jsonb not null default '{}'::jsonb
      );
      create table public.reservations (
        id uuid primary key default gen_random_uuid(),
        facility_id text not null,
        member_id uuid,
        member_number text,
        member_name text not null,
        reservation_date date not null,
        time_slot text not null,
        status text not null default 'confirmed',
        guests integer not null default 0,
        notes text,
        meta jsonb not null default '{}'::jsonb,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now(),
        unique (facility_id, reservation_date, time_slot)
      );
      create table public.cash_movements (id uuid primary key default gen_random_uuid(), amount numeric(14,2));
      create table public.fee_ledger_lines (
        id text primary key,
        member_number text,
        line_date date,
        type_label text,
        description text,
        amount numeric(14,2) not null default 0,
        collected numeric(14,2) not null default 0,
        pending numeric(14,2) not null default 0,
        source text not null
      );
      create function public.club_today() returns date language sql stable as $$ select current_date $$;
      create function public.member_dues_balance(p_member_id uuid) returns numeric
      language sql stable security definer set search_path = public as $$
        select round(coalesce(sum(amount), 0), 2) from public.member_dues_entries where member_id = p_member_id
      $$;
      create function public.member_is_dues_exempt(m public.members) returns boolean
      language sql stable as $$
        select coalesce(m.tier, '') ~* '(vitalicio|fundador|^comision$)'
      $$;
      create function public.member_id_is_dues_exempt(mid uuid) returns boolean
      language sql stable security definer set search_path = public as $$
        select coalesce(public.member_is_dues_exempt(m), false) from public.members m where m.id = mid
      $$;
      create function public.mp_next_dues_date(p_from date) returns date
      language sql stable as $$
        select (date_trunc('month', coalesce(p_from, current_date) + interval '1 month') + interval '9 days')::date
      $$;
      create function public.colonia_apply_mp_intent(p_intent uuid) returns jsonb
      language sql as $$ select jsonb_build_object('ok', true, 'applied', true, 'kind', 'colonia') $$;
    `);
    await query(idempotencySql.replace(/\r\n/g, '\n'));
    await query(tenisScopeSql.replace(/\r\n/g, '\n'));
    await query(`
      create or replace function public.reject_waived_surcharge()
      returns trigger language plpgsql security definer set search_path = public as $$
      begin
        if coalesce(new.meta->>'waiveSurcharge', '') in ('true', 't', '1')
           or coalesce(nullif(new.meta->>'waivedSurcharge', '')::numeric, 0) > 0 then
          raise exception 'El recargo no se perdona al cobrar.';
        end if;
        return new;
      end;
      $$;
      drop trigger if exists trg_reject_waived_surcharge on public.member_payments;
      create trigger trg_reject_waived_surcharge
        before insert or update on public.member_payments
        for each row execute function public.reject_waived_surcharge();
      create unique index mp_intents_external_reference_key
        on public.mp_intents (external_reference);
      create unique index mp_intents_provider_payment_id_uidx
        on public.mp_intents (provider_payment_id)
        where provider_payment_id is not null and btrim(provider_payment_id) <> '';
      create unique index mp_intents_provider_payment_uidx
        on public.mp_intents (provider_payment_id)
        where provider_payment_id is not null;
      create unique index journal_entries_source_uidx
        on public.journal_entries (source_module, source_id)
        where source_id is not null;
      create unique index journal_entries_mp_intent_source_uidx
        on public.journal_entries (source_module, source_id)
        where source_id is not null
          and source_module = any (array['cuotas', 'pileta', 'reservas']);
    `);
    await query(imputerSql.replace(/\r\n/g, '\n'));
    await query(migrationSql);
    await query(`
      insert into public.chart_of_accounts (code, name) values
        ('1.1.08', 'Mercado Pago'),
        ('4.1.01', 'Cuotas Sociales'),
        ('4.1.02', 'Reservas e Instalaciones'),
        ('5.1.07', 'Descuentos sobre cuotas');
      insert into public.fiscal_periods (starts_on, ends_on) values ('2020-01-01', '2035-12-31');
    `);
  }, 120000);

  afterAll(async () => {
    await pool?.end();
    await stopEmbeddedPostgres({ cluster, databaseDir });
  });

  it('la migración trae la función versionada y no corrige historia', () => {
    expect(migrationSql).not.toContain('pg_get_functiondef');
    expect(migrationSql).not.toMatch(/perform public\.registrar_correccion/);
    expect(migrationSql.match(/update public\.member_payments/gi)).toHaveLength(2);
    expect(migrationSql).toContain('Moneda de Mercado Pago inválida');
    expect(migrationSql).toContain('Importe acreditado no coincide');
    expect(migrationSql).toContain('provider_payment_taken');
    expect(migrationSql).toContain('grant execute on function public.registrar_correccion_etiqueta_periodo(uuid, text) to authenticated');
    expect(migrationSql).not.toContain('registrar_correccion_etiqueta_periodo(uuid, text) from authenticated');
    expect(migrationSql).toContain('El débito no corresponde al socio de la suscripción.');
    expect(migrationSql).not.toContain("to_char(current_date, 'MM/YYYY')");
  });

  it('no deja el mes de pago como período en la función instalada', async () => {
    const def = await query(`select pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure) as def`);
    expect(def.rows[0].def).not.toContain("to_char(current_date, 'MM/YYYY')");
    expect(def.rows[0].def).toContain('sync_member_payment_period_label(v_payment)');
    expect(def.rows[0].def).toContain('SECURITY DEFINER');
    const guard = await query(`
      select p.prosecdef, r.rolname as owner, p.proconfig
      from pg_proc p
      join pg_roles r on r.oid = p.proowner
      where p.proname = 'apply_mp_approved_payment'
    `);
    expect(guard.rows[0].prosecdef).toBe(true);
    expect(guard.rows[0].owner).toBe('postgres');
    expect(String(guard.rows[0].proconfig)).toContain('search_path=public');
  });

  it('imputa capital y recargo reales, y la etiqueta no es el mes del pago', async () => {
    const memberId = await seedMember(70000, [{ dueOn: '2026-10-10', capital: 70000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 7000 : 0;
    const intentId = await makeIntent({ memberId, amount: 70000 + surcharge });
    const before = await financialSnapshot(memberId);
    const applied = await apply(intentId, `pay-${intentId.slice(0, 6)}`, 'approved', 70000 + surcharge);
    const after = await financialSnapshot(memberId);
    const payment = await paymentOf(intentId);
    expect(applied.applied).toBe(true);
    expect(before.payments).toHaveLength(0);
    expect(num(after.balance)).toBe(0);
    expect(num(after.payments[0].amount)).toBe(70000 + surcharge);
    expect(after.payments[0].paid_at).toBe(today);
    expect(after.payments[0].period_label).toBe('Octubre de 2026');
    expect(after.payments[0].journal_entry_id).toBe(payment.journal_entry_id);
    expect(num(after.imputations[0].capital)).toBe(70000);
    expect(num(after.imputations[0].surcharge)).toBe(surcharge);
    expect(num(after.imputations[0].capital_open)).toBe(0);
    expect(num(after.periods[0].capital_open)).toBe(0);
    expect(after.entries.map((row) => num(row.amount)).sort((a, b) => a - b)).toEqual([-70000, 70000]);
    expect(after.journals.reduce((sum, row) => sum + num(row.debit), 0)).toBe(70000 + surcharge);
    expect(await query('select count(*)::int as n from public.cash_movements')).toMatchObject({ rows: [{ n: 0 }] });
  });

  it('marca el pago parcial con el capital que dejó abierto', async () => {
    const memberId = await seedMember(70000, [{ dueOn: '2026-10-10', capital: 70000 }]);
    const intentId = await makeIntent({ memberId, amount: 40000 });
    await apply(intentId, `partial-${intentId.slice(0, 6)}`, 'approved', 40000);
    const after = await financialSnapshot(memberId);
    expect(after.payments[0].period_label).toBe('Octubre de 2026 (parcial)');
    expect(num(after.imputations[0].capital)).toBe(40000);
    expect(num(after.imputations[0].capital_open)).toBe(30000);
    expect(num(after.balance)).toBe(30000);
    expect(num(after.payments[0].amount)).toBe(40000);
  });

  it('marca el adelanto cuando el mes es posterior al pago y no tiene recargo', async () => {
    const due = (await query(
      `select (date_trunc('month', current_date) + interval '1 month' + interval '9 days')::date::text as due`,
    )).rows[0].due;
    const memberId = await seedMember(40000, [{ dueOn: due, capital: 40000, lateBase: 0 }]);
    const intentId = await makeIntent({ memberId, amount: 40000 });
    await apply(intentId, `adv-${intentId.slice(0, 6)}`, 'approved', 40000);
    const payment = await paymentOf(intentId);
    const facts = await query('select public.payment_period_facts($1) as facts', [payment.id]);
    expect(payment.period_label).toMatch(/\(adelanto\)$/);
    expect(payment.paid_at < due).toBe(true);
    expect(facts.rows[0].facts.periods[0].status).toBe('adelanto');
    expect(num(facts.rows[0].facts.periods[0].surcharge)).toBe(0);
  });

  it('agrupa dos imputaciones del mismo mes en un solo período', async () => {
    const memberId = await seedMember(40000, [
      { dueOn: '2026-09-10', capital: 20000 },
      { dueOn: '2026-09-18', capital: 20000 },
    ]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-09-18' ? 4000 : 0;
    const intentId = await makeIntent({ memberId, amount: 40000 + surcharge });
    await apply(intentId, `rep-${intentId.slice(0, 6)}`, 'approved', 40000 + surcharge);
    const payment = await paymentOf(intentId);
    const facts = await query('select public.payment_period_facts($1) as facts', [payment.id]);
    expect(facts.rows[0].facts.periods).toHaveLength(1);
    expect(facts.rows[0].facts.periods[0].imputations).toBe(2);
    expect(payment.period_label).toBe('Septiembre de 2026');
  });

  it('no inventa un mes cuando el cobro no tiene imputaciones', async () => {
    const memberId = await seedMember(0, []);
    const intentId = await makeIntent({ memberId, amount: 1500 });
    await apply(intentId, `empty-${intentId.slice(0, 6)}`, 'approved', 1500);
    const payment = await paymentOf(intentId);
    const today = (await query('select current_date::text as d')).rows[0].d;
    expect(payment.period_label).toBeNull();
    expect(payment.paid_at).toBe(today);
    expect(num(payment.amount)).toBe(1500);
    expect(payment.meta.coveredPeriods).toBeUndefined();
  });

  it('separa tenis, colonia, pileta y reserva de la cuota social', async () => {
    const memberId = await seedMember(0, []);
    const tennis = await query(
      `insert into public.member_payments (member_id, amount, concept, meta)
       values ($1, 12000, 'Abono tenis', '{"chargeScope":"abono_tenis"}'::jsonb)
       returning id`,
      [memberId],
    );
    await query('select public.sync_member_payment_period_label($1)', [tennis.rows[0].id]);
    const tennisLabel = await query('select period_label from public.member_payments where id = $1', [tennis.rows[0].id]);
    expect(tennisLabel.rows[0].period_label).toBe('Abono tenis');

    await expect(apply(
      await makeIntent({ memberId, amount: 12000, concept: 'Abono tenis' }),
      'tenis-social',
      'approved',
      12000,
    )).rejects.toThrow(/tenis no se imputa como cuota social/);

    const colonia = await makeIntent({ memberId, amount: 50000, kind: 'colonia', concept: 'Colonia' });
    const coloniaResult = await apply(colonia, 'colonia-1', 'approved', 50000);
    expect(coloniaResult.kind).toBe('colonia');
    expect(await query(`select count(*)::int as n from public.member_payments where meta->>'mp_intent_id' = $1`, [colonia])).toMatchObject({ rows: [{ n: 0 }] });

    const poolIntent = await makeIntent({ memberId, amount: 8000, kind: 'pool', concept: 'Canon pileta' });
    await apply(poolIntent, 'pileta-1', 'approved', 8000);
    const poolJournal = await query(
      `select source_module from public.journal_entries where source_id = $1`,
      [poolIntent],
    );
    expect(poolJournal.rows[0].source_module).toBe('pileta');
    expect(await query('select count(*)::int as n from public.pool_accesses')).toMatchObject({ rows: [{ n: 1 }] });
  });

  it('un update de etiqueta no vuelve a imputar y respeta los triggers de producción', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 4000 : 0;
    const intentId = await makeIntent({ memberId, amount: 40000 + surcharge });
    await apply(intentId, `upd-${intentId.slice(0, 6)}`, 'approved', 40000 + surcharge);
    const before = await financialSnapshot(memberId);
    const payment = await paymentOf(intentId);
    await query('update public.member_payments set period_label = period_label where id = $1', [payment.id]);
    expect(await financialSnapshot(memberId)).toEqual(before);

    const posts = await query(
      `select pg_get_triggerdef(oid) as def
       from pg_trigger
       where tgrelid = 'public.member_payments'::regclass
         and tgname = 'trg_member_payment_posts_dues'
         and not tgisinternal`,
    );
    expect(posts.rows[0].def).toMatch(/AFTER INSERT/i);
    expect(posts.rows[0].def).not.toMatch(/UPDATE/i);

    const tennisMember = await seedMember(0, []);
    const tennis = await query(
      `insert into public.member_payments (member_id, amount, concept, idempotency_key, meta)
       values ($1, 12000, 'Abono tenis', 'tenis-key', '{}'::jsonb)
       returning id, idempotency_key, meta`,
      [tennisMember],
    );
    expect(tennis.rows[0].meta.chargeScope).toBe('abono_tenis');
    expect(tennis.rows[0].meta.idempotencyKey).toBe('tenis-key');
    await query('select public.sync_member_payment_period_label($1)', [tennis.rows[0].id]);
    const stamped = await query(
      'select amount::text as amount, period_label, idempotency_key, meta from public.member_payments where id = $1',
      [tennis.rows[0].id],
    );
    expect(stamped.rows[0].period_label).toBe('Abono tenis');
    expect(stamped.rows[0].idempotency_key).toBe('tenis-key');
    expect(stamped.rows[0].meta.idempotencyKey).toBe('tenis-key');
    expect(stamped.rows[0].meta.chargeScope).toBe('abono_tenis');
    expect(stamped.rows[0].amount).toBe('12000.00');

    await query(
      `update public.member_payments set meta = meta || '{"chargeScope":"tenis"}'::jsonb where id = $1`,
      [tennis.rows[0].id],
    );
    expect((await query('select meta from public.member_payments where id = $1', [tennis.rows[0].id])).rows[0].meta.chargeScope).toBe('abono_tenis');

    await expect(query(
      `update public.member_payments set meta = meta || '{"waiveSurcharge":"true"}'::jsonb where id = $1`,
      [payment.id],
    )).rejects.toThrow(/no se perdona/);
    expect(await financialSnapshot(memberId)).toEqual(before);
  });

  it('conserva mora pendiente cuando el capital ya se canceló', async () => {
    const memberId = await seedMember(0, []);
    const payment = await query(
      `insert into public.member_payments (member_id, amount, paid_at, concept)
       values ($1, 70000, '2026-11-16', 'Cuota social') returning id`,
      [memberId],
    );
    await query(
      `insert into public.dues_imputations (
         payment_id, member_id, due_on, capital, surcharge, capital_open, surcharge_open, kind
       ) values ($1, $2, '2026-10-10', 70000, 0, 0, 7000, 'payment')`,
      [payment.rows[0].id, memberId],
    );
    const facts = await query('select public.payment_period_facts($1) as facts', [payment.rows[0].id]);
    expect(facts.rows[0].facts.label).toBe('Octubre de 2026 (mora pendiente)');
    expect(facts.rows[0].facts.periods[0].status).toBe('mora_pendiente');
  });

  it('conserva primera cuota, saldo histórico y una etiqueta vieja', async () => {
    const memberId = await seedMember(0, []);
    const payment = await query(
      `insert into public.member_payments (member_id, amount, period_label, concept)
       values ($1, 1000, '09/2026', 'Cuota social') returning id`,
      [memberId],
    );
    const kept = await query('select public.sync_member_payment_period_label($1) as row', [payment.rows[0].id]);
    expect(kept.rows[0].row.skipped).toBe('etiqueta_presente');
    expect((await query('select period_label from public.member_payments where id = $1', [payment.rows[0].id])).rows[0].period_label).toBe('09/2026');

    const opening = await query(
      `insert into public.member_payments (member_id, amount, concept) values ($1, 500, 'Cuota social') returning id`,
      [memberId],
    );
    await query(
      `insert into public.dues_imputations (payment_id, member_id, due_on, capital, capital_open)
       values ($1, $2, '1899-12-10', 500, 0), ($1, $2, '1900-01-10', 100, 0)`,
      [opening.rows[0].id, memberId],
    );
    const label = await query('select public.payment_period_label($1) as label', [opening.rows[0].id]);
    expect(label.rows[0].label).toBe('Primera cuota social y Saldo anterior');
  });

  it('un reintento no mueve importe, fecha ni asiento', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 4000 : 0;
    const intentId = await makeIntent({ memberId, amount: 40000 + surcharge });
    await apply(intentId, 'retry-1', 'approved', 40000 + surcharge);
    const before = await financialSnapshot(memberId);
    const again = await apply(intentId, 'retry-1', 'approved', 40000 + surcharge);
    const after = await financialSnapshot(memberId);
    expect(again.already).toBe(true);
    expect(after).toEqual(before);
  });

  it('el mismo cobro de Mercado Pago en otra intención no genera otro pago', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 4000 : 0;
    const first = await makeIntent({ memberId, amount: 40000 + surcharge });
    await apply(first, 'provider-77', 'approved', 40000 + surcharge);
    const before = await financialSnapshot(memberId);
    const second = await makeIntent({ memberId, amount: 40000 + surcharge });
    const taken = await apply(second, 'provider-77', 'approved', 40000 + surcharge);
    const after = await financialSnapshot(memberId);
    const payments = await query(
      `select count(*)::int as n from public.member_payments where member_id = $1`,
      [memberId],
    );
    const journals = await query(
      `select count(distinct je.id)::int as n, coalesce(sum(jl.debit), 0)::text as debit
       from public.journal_entries je
       left join public.journal_lines jl on jl.journal_entry_id = je.id
       where je.source_id in ($1, $2)`,
      [first, second],
    );
    expect(payments.rows[0].n).toBe(1);
    expect(journals.rows[0].n).toBe(1);
    expect(num(journals.rows[0].debit)).toBe(40000 + surcharge);
    expect(after).toEqual(before);
  });

  it('dos intenciones concurrentes con el mismo cobro no duplican ingreso ni asiento', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 4000 : 0;
    const amount = 40000 + surcharge;
    const first = await makeIntent({ memberId, amount });
    const second = await makeIntent({ memberId, amount });
    const providerId = `race-${first.slice(0, 8)}`;
    const clients = await Promise.all([pool.connect(), pool.connect()]);
    try {
      const settled = await Promise.allSettled(clients.map((client, index) => client.query(
        'select public.apply_mp_approved_payment($1, $2, $3, $4)::jsonb as result',
        [index === 0 ? first : second, providerId, 'approved', amount],
      )));
      const applied = settled.filter((item) => item.status === 'fulfilled' && item.value.rows[0].result.applied).length;
      const blocked = settled.filter((item) => (
        item.status === 'rejected'
        || (item.status === 'fulfilled' && item.value.rows[0].result.reason === 'provider_payment_taken')
      )).length;
      expect(applied).toBe(1);
      expect(blocked).toBe(1);
    } finally {
      clients.forEach((client) => client.release());
    }
    const stored = await query(
      `select
         (select count(*)::int from public.member_payments where member_id = $1) as payments,
         (select count(*)::int from public.journal_entries where source_id in ($2, $3)) as journals,
         (select count(*)::int from public.mp_intents where provider_payment_id = $4) as providers,
         (select coalesce(sum(debit), 0) from public.journal_lines jl
            join public.journal_entries je on je.id = jl.journal_entry_id
           where je.source_id in ($2, $3))::text as debit`,
      [memberId, first, second, providerId],
    );
    expect(stored.rows[0].payments).toBe(1);
    expect(stored.rows[0].journals).toBe(1);
    expect(stored.rows[0].providers).toBe(1);
    expect(num(stored.rows[0].debit)).toBe(amount);
  });

  it('dos webhooks simultáneos dejan un solo cobro', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const today = (await query('select current_date::text as d')).rows[0].d;
    const surcharge = today > '2026-10-10' ? 4000 : 0;
    const intentId = await makeIntent({ memberId, amount: 40000 + surcharge });
    const clients = await Promise.all([pool.connect(), pool.connect()]);
    try {
      const results = await Promise.all(clients.map((client) => client.query(
        'select public.apply_mp_approved_payment($1, $2, $3, $4)::jsonb as result',
        [intentId, 'concurrent-1', 'approved', 40000 + surcharge],
      )));
      const flags = results.map((row) => row.rows[0].result);
      expect(flags.filter((row) => row.applied).length).toBe(1);
      expect(flags.filter((row) => row.already).length).toBe(1);
    } finally {
      clients.forEach((client) => client.release());
    }
    const after = await financialSnapshot(memberId);
    expect(after.payments).toHaveLength(1);
    expect(num(after.payments[0].amount)).toBe(40000 + surcharge);
  });

  it('rechaza moneda, importe, estado e identidad sin escribir un cobro', async () => {
    const memberId = await seedMember(40000, [{ dueOn: '2026-10-10', capital: 40000 }]);
    const before = await financialSnapshot(memberId);
    const cancelled = await makeIntent({ memberId, amount: 40000 });
    const skipped = await apply(cancelled, 'cancel-1', 'cancelled', 40000);
    expect(skipped.applied).toBe(false);
    await expect(apply(await makeIntent({ memberId, amount: 40000, currency: 'USD' }), 'usd-1', 'approved', 40000))
      .rejects.toThrow(/Moneda/);
    await expect(apply(await makeIntent({ memberId, amount: 40000 }), 'cents-1', 'approved', 40000.5))
      .rejects.toThrow(/centavos/);
    const foreign = randomUUID();
    await query(
      `insert into public.mp_intents (id, kind, status, member_id, amount, currency, external_reference, preapproval_id)
       values ($1, 'subscription', 'authorized', $2, 1, 'ARS', 'sub', 'pre-1')`,
      [foreign, randomUUID()],
    );
    const debit = await makeIntent({
      memberId,
      amount: 40000,
      meta: { from_subscription: foreign },
    });
    await query(`update public.mp_intents set preapproval_id = 'pre-1' where id = $1`, [debit]);
    await expect(apply(debit, 'identity-1', 'approved', 40000)).rejects.toThrow(/no corresponde/);
    expect(await financialSnapshot(memberId)).toEqual(before);
  });

  it('anon no ejecuta la corrección y authenticated no usa las funciones internas', async () => {
    const memberId = await seedMember(0, []);
    const payment = await query(
      `insert into public.member_payments (member_id, amount, period_label) values ($1, 10, '11/2026') returning id`,
      [memberId],
    );
    const paymentId = payment.rows[0].id;
    const privileges = await query(`
      select
        has_function_privilege('authenticated', 'public.registrar_correccion_etiqueta_periodo(uuid,text)', 'execute') as admin_rpc,
        has_function_privilege('anon', 'public.registrar_correccion_etiqueta_periodo(uuid,text)', 'execute') as anon_rpc,
        has_function_privilege('public', 'public.registrar_correccion_etiqueta_periodo(uuid,text)', 'execute') as public_rpc,
        has_function_privilege('authenticated', 'public.apply_mp_approved_payment(uuid,text,text,numeric)', 'execute') as admin_apply,
        has_function_privilege('authenticated', 'public.payment_period_label(uuid)', 'execute') as admin_label,
        has_function_privilege('service_role', 'public.apply_mp_approved_payment(uuid,text,text,numeric)', 'execute') as service_apply
    `);
    expect(privileges.rows[0]).toMatchObject({
      admin_rpc: true,
      anon_rpc: false,
      public_rpc: false,
      admin_apply: false,
      admin_label: false,
      service_apply: true,
    });
    await expect(asRole('anon', (client) => client.query(
      'select public.registrar_correccion_etiqueta_periodo($1, $2)',
      [paymentId, 'Un anónimo no corrige esta etiqueta.'],
    ))).rejects.toThrow(/permission denied/i);
    await expect(asRole('authenticated', (client) => client.query('select public.payment_period_label($1)', [paymentId])))
      .rejects.toThrow(/permission denied/i);
    await expect(asRole('authenticated', (client) => client.query(
      'select public.apply_mp_approved_payment($1, $2, $3, $4)',
      [randomUUID(), 'x', 'approved', 1],
    ))).rejects.toThrow(/permission denied/i);
    await expect(asRole('authenticated', (client) => client.query('select public.audit_fee_ledger_against_ficha($1)', ['10592'])))
      .rejects.toThrow(/permission denied/i);
    const allowed = await asRole('service_role', (client) => client.query(
      'select public.payment_period_label($1) as label',
      [paymentId],
    ));
    expect(allowed.rows[0].label).toBeNull();
    expect((await query('select period_label from public.member_payments where id = $1', [paymentId])).rows[0].period_label).toBe('11/2026');
  });

  it('solo superadmin y contador corrigen la etiqueta con una sesión autenticada', async () => {
    async function paymentReady() {
      const memberId = await seedMember(0, []);
      const journal = (await query(
        `insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module)
         select id, current_date, 'Cobro', 'posted', 'cuotas' from public.fiscal_periods limit 1
         returning id`,
      )).rows[0].id;
      const payment = await query(
        `insert into public.member_payments (member_id, amount, paid_at, period_label, journal_entry_id)
         values ($1, 77000, '2026-11-16', '11/2026', $2) returning id`,
        [memberId, journal],
      );
      await query(
        `insert into public.dues_imputations (payment_id, member_id, due_on, capital, surcharge, capital_open, surcharge_open)
         values ($1, $2, '2026-10-10', 70000, 7000, 0, 0)`,
        [payment.rows[0].id, memberId],
      );
      return { paymentId: payment.rows[0].id, journal };
    }

    const denied = [
      ['operator', 'operator'],
      ['member', 'member'],
    ];
    for (const [profileRole, roleKey] of denied) {
      const ready = await paymentReady();
      const actorId = await createActor(profileRole, roleKey);
      await expect(withSession('authenticated', actorId, (client) => client.query(
        'select public.registrar_correccion_etiqueta_periodo($1, $2)',
        [ready.paymentId, 'Intento de un rol que no administra etiquetas.'],
      ))).rejects.toThrow(/superadmin o contador/);
      expect((await query('select period_label from public.member_payments where id = $1', [ready.paymentId])).rows[0].period_label).toBe('11/2026');
    }

    const allowed = [
      ['superadmin', 'superadmin'],
      ['member', 'accountant'],
    ];
    for (const [profileRole, roleKey] of allowed) {
      const ready = await paymentReady();
      const actorId = await createActor(profileRole, roleKey);
      const corrected = await withSession('authenticated', actorId, (client) => client.query(
        'select public.registrar_correccion_etiqueta_periodo($1, $2) as row',
        [ready.paymentId, 'Corrección de etiqueta con sesión real.'],
      ));
      expect(corrected.rows[0].row.old_period_label).toBe('11/2026');
      expect(corrected.rows[0].row.new_period_label).toBe('Octubre de 2026');
      const stored = await query(
        'select amount::text as amount, paid_at::text as paid_at, journal_entry_id from public.member_payments where id = $1',
        [ready.paymentId],
      );
      expect(stored.rows[0]).toMatchObject({
        amount: '77000.00',
        paid_at: '2026-11-16',
        journal_entry_id: ready.journal,
      });
    }

    const anonPayment = await paymentReady();
    await expect(withSession('anon', null, (client) => client.query(
      'select public.registrar_correccion_etiqueta_periodo($1, $2)',
      [anonPayment.paymentId, 'Un anónimo no corrige esta etiqueta.'],
    ))).rejects.toThrow(/permission denied/i);
  });

  it('la corrección histórica exige actor, motivo y deja auditoría sin mover el dinero', async () => {
    const memberId = await seedMember(0, []);
    const journal = (await query(
      `insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module)
       select id, current_date, 'Cobro', 'posted', 'cuotas' from public.fiscal_periods limit 1
       returning id`,
    )).rows[0].id;
    const payment = await query(
      `insert into public.member_payments (member_id, amount, paid_at, period_label, journal_entry_id)
       values ($1, 77000, '2026-11-16', '11/2026', $2) returning id`,
      [memberId, journal],
    );
    await query(
      `insert into public.dues_imputations (payment_id, member_id, due_on, capital, surcharge, capital_open, surcharge_open)
       values ($1, $2, '2026-10-10', 70000, 7000, 0, 0)`,
      [payment.rows[0].id, memberId],
    );
    const memberActor = randomUUID();
    const adminActor = randomUUID();
    await query(`insert into public.profiles (id, role) values ($1, 'member'), ($2, 'superadmin')`, [memberActor, adminActor]);
    const client = await pool.connect();
    try {
      await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [memberActor]);
      await client.query('set role authenticated');
      await expect(client.query(
        'select public.registrar_correccion_etiqueta_periodo($1, $2)',
        [payment.rows[0].id, 'Corrección autorizada del período imputado.'],
      )).rejects.toThrow(/superadmin o contador/);
      await client.query('reset role');
      await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [adminActor]);
      await client.query('set role authenticated');
      const corrected = await client.query(
        'select public.registrar_correccion_etiqueta_periodo($1, $2) as row',
        [payment.rows[0].id, 'Corrección autorizada del período imputado.'],
      );
      expect(corrected.rows[0].row.old_period_label).toBe('11/2026');
      expect(corrected.rows[0].row.new_period_label).toBe('Octubre de 2026');
    } finally {
      await client.query('reset role');
      await client.query(`select set_config('request.jwt.claim.sub', '', false)`);
      client.release();
    }
    const stored = await query(
      'select amount::text as amount, paid_at::text as paid_at, journal_entry_id, period_label from public.member_payments where id = $1',
      [payment.rows[0].id],
    );
    expect(stored.rows[0]).toMatchObject({
      amount: '77000.00',
      paid_at: '2026-11-16',
      journal_entry_id: journal,
      period_label: 'Octubre de 2026',
    });
    const audit = await query(
      `select actor_id, payload from public.audit_logs where entity_id = $1`,
      [payment.rows[0].id],
    );
    expect(audit.rows[0].actor_id).toBe(adminActor);
    expect(audit.rows[0].payload.old_period_label).toBe('11/2026');
    expect(audit.rows[0].payload.new_period_label).toBe('Octubre de 2026');
    expect(num(audit.rows[0].payload.amount)).toBe(77000);
    expect(audit.rows[0].payload.journal_entry_id).toBe(journal);
    expect(audit.rows[0].payload.reason).toMatch(/autorizada/);
  });

  it('no corrige un cobro anulado', async () => {
    const memberId = await seedMember(0, []);
    const payment = await query(
      `insert into public.member_payments (member_id, amount, period_label, meta)
       values ($1, 77000, '11/2026', '{"status":"void"}'::jsonb) returning id`,
      [memberId],
    );
    const sync = await query('select public.sync_member_payment_period_label($1) as row', [payment.rows[0].id]);
    expect(sync.rows[0].row.skipped).toBe('void');
    const actor = randomUUID();
    await query(`insert into public.profiles (id, role) values ($1, 'accountant')`, [actor]);
    const client = await pool.connect();
    try {
      await client.query(`select set_config('request.jwt.claim.sub', $1, false)`, [actor]);
      await client.query('set role authenticated');
      await expect(client.query(
        'select public.registrar_correccion_etiqueta_periodo($1, $2)',
        [payment.rows[0].id, 'No se toca un cobro anulado.'],
      )).rejects.toThrow(/anulado/);
    } finally {
      await client.query('reset role');
      await client.query(`select set_config('request.jwt.claim.sub', '', false)`);
      client.release();
    }
    expect((await query('select period_label from public.member_payments where id = $1', [payment.rows[0].id])).rows[0].period_label).toBe('11/2026');
  });

  it('el auditor separa los libros y no trata el saldo a favor como error', async () => {
    const social = await seedMember(0, []);
    await query(`update public.members set member_number = '10592' where id = $1`, [social]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, type_label, description, amount, pending, source)
       values ('soc-1', '10592', '2026-11-01', 'Cuota social', 'Noviembre del 2026', 70000, 70000, 'liquidation')`,
    );
    const credit = await seedMember(-1500, []);
    await query(`update public.members set member_number = '90001', outstanding_balance = -1500 where id = $1`, [credit]);
    const tennis = await seedMember(0, []);
    await query(`update public.members set member_number = '90002' where id = $1`, [tennis]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values ('ten-1', '90002', '2026-11-01', 'Abono tenis', 12000, 12000, 'abono_tenis')`,
    );
    const colonia = await seedMember(0, []);
    await query(`update public.members set member_number = '90003' where id = $1`, [colonia]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values ('col-1', '90003', '2026-12-01', 'Colonia de verano', 340000, 340000, 'colonia')`,
    );
    const amet = await seedMember(0, []);
    await query(`update public.members set member_number = '90004' where id = $1`, [amet]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values ('amet-1', '90004', '2026-11-01', 'Convenio AMET', 15000, 15000, 'convenio_amet')`,
    );
    const regular = await seedMember(0, []);
    await query(`update public.members set member_number = '90005' where id = $1`, [regular]);
    await query(
      `insert into public.member_dues_entries (member_id, amount, kind, source)
       values ($1, -1000, 'regularizacion_administrativa', 'regularizacion:test')`,
      [regular],
    );
    const ahead = await seedMember(0, []);
    await query(`update public.members set member_number = '90006' where id = $1`, [ahead]);
    const advancePayment = await query(
      `insert into public.member_payments (member_id, amount, paid_at) values ($1, 40000, current_date) returning id`,
      [ahead],
    );
    await query(
      `insert into public.dues_imputations (payment_id, member_id, due_on, capital, surcharge, capital_open, kind)
       values ($1, $2, (date_trunc('month', current_date) + interval '1 month' + interval '9 days')::date, 40000, 0, 0, 'adelanto')`,
      [advancePayment.rows[0].id, ahead],
    );

    const before = await query(`select outstanding_balance::text as balance from public.members where member_number = '10592'`);
    const socialFindings = await query(`select * from public.audit_fee_ledger_against_ficha('10592')`);
    const after = await query(`select outstanding_balance::text as balance from public.members where member_number = '10592'`);
    expect(socialFindings.rows.map((row) => row.category)).toEqual(['diferencia_financiera']);
    expect(socialFindings.rows[0].is_error).toBe(true);
    expect(num(socialFindings.rows[0].amount)).toBe(70000);
    expect(after.rows[0].balance).toBe(before.rows[0].balance);

    const creditFindings = await query(`select * from public.audit_fee_ledger_against_ficha('90001')`);
    expect(creditFindings.rows[0].category).toBe('saldo_a_favor');
    expect(creditFindings.rows[0].is_error).toBe(false);
    expect((await query(`select category, is_error from public.audit_fee_ledger_against_ficha('90002')`)).rows[0]).toMatchObject({ category: 'tenis', is_error: false });
    expect((await query(`select category, is_error from public.audit_fee_ledger_against_ficha('90003')`)).rows[0]).toMatchObject({ category: 'colonia', is_error: false });
    expect((await query(`select category, is_error from public.audit_fee_ledger_against_ficha('90004')`)).rows[0]).toMatchObject({ category: 'convenio_amet', is_error: false });
    expect((await query(`select category, is_error from public.audit_fee_ledger_against_ficha('90005')`)).rows[0]).toMatchObject({ category: 'regularizacion_administrativa', is_error: false });
    expect((await query(`select category, is_error from public.audit_fee_ledger_against_ficha('90006')`)).rows[0]).toMatchObject({ category: 'adelanto', is_error: false });

    const mismatched = await seedMember(70000, []);
    await query(`update public.members set member_number = '90007' where id = $1`, [mismatched]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values
         ('soc-90007', '90007', '2026-11-01', 'Cuota social', 40000, 40000, 'liquidation'),
         ('ten-90007', '90007', '2026-11-01', 'Abono tenis', 12000, 12000, 'abono_tenis')`,
    );
    const mismatchFindings = await query(
      `select category, amount::text as amount, is_error, detail
       from public.audit_fee_ledger_against_ficha('90007') order by category`,
    );
    expect(mismatchFindings.rows).toEqual([
      expect.objectContaining({
        category: 'diferencia_financiera',
        amount: '40000.00',
        is_error: true,
        detail: expect.stringContaining('ficha 70000.00'),
      }),
      expect.objectContaining({ category: 'tenis', amount: '12000.00', is_error: false }),
    ]);
    expect(mismatchFindings.rows[0].detail).toContain('libro 40000.00');

    const aligned = await seedMember(70000, []);
    await query(`update public.members set member_number = '90008' where id = $1`, [aligned]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values
         ('soc-90008', '90008', '2026-11-01', 'Cuota social', 70000, 70000, 'liquidation'),
         ('ten-90008', '90008', '2026-11-01', 'Abono tenis', 12000, 12000, 'abono_tenis')`,
    );
    const alignedFindings = await query(
      `select category, is_error from public.audit_fee_ledger_against_ficha('90008') order by category`,
    );
    expect(alignedFindings.rows).toEqual([
      { category: 'deuda_social', is_error: false },
      { category: 'tenis', is_error: false },
    ]);

    const onlyTennis = await seedMember(70000, []);
    await query(`update public.members set member_number = '90009' where id = $1`, [onlyTennis]);
    await query(
      `insert into public.fee_ledger_lines (id, member_number, line_date, description, amount, pending, source)
       values ('ten-90009', '90009', '2026-11-01', 'Abono tenis', 12000, 12000, 'abono_tenis')`,
    );
    const separated = await query(
      `select category, amount::text as amount, is_error
       from public.audit_fee_ledger_against_ficha('90009') order by category`,
    );
    expect(separated.rows).toEqual([
      { category: 'diferencia_financiera', amount: '70000.00', is_error: true },
      { category: 'tenis', amount: '12000.00', is_error: false },
    ]);
    expect((await query(`select outstanding_balance::text as balance from public.members where member_number = '90007'`)).rows[0].balance).toBe('70000.00');
  });
});
