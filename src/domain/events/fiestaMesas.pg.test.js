/**
 * Fiestas con mesas: reparto de mesas, recompras del mismo socio, venta por
 * cantidad y edición de mesas con ventas. Corre sobre Postgres embebido.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (name) => readFileSync(join(root, 'supabase/migrations', name), 'utf8');
const migrations = [
  '20261210163038_fiestas_venta_por_zonas.sql',
  '20261210170118_fiestas_entradas_y_comprobante.sql',
  '20261210181853_fiestas_medios_de_cobro.sql',
  '20261210233000_fiestas_mesas_y_recompras.sql',
].map(read);

const STAFF = '00000000-0000-4000-8000-0000000000aa';
const EVENT = '00000000-0000-4000-8000-00000000e001';
const ANA = '00000000-0000-4000-8000-000000000001';
const BRUNO = '00000000-0000-4000-8000-000000000002';
const CARLA = '00000000-0000-4000-8000-000000000003';

const schemaSql = `
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table public.profiles (id uuid primary key);
create type public.event_status as enum ('draft','published','cancelled','finished');
create type public.entry_status as enum ('draft','posted','void');
create table public.members (id uuid primary key, member_number text, full_name text, status text default 'active',
  profile_id uuid, outstanding_balance numeric default 0);
create or replace function public.member_is_operational(p_member public.members, p_today date)
returns boolean language sql stable as $$ select p_member.status = 'active' and p_member.outstanding_balance <= 0 $$;
create or replace function public.club_today() returns date language sql stable as $$ select date '2026-12-20' $$;
create or replace function public.has_staff_access() returns boolean language sql stable as $$
  select auth.uid() = '${STAFF}'::uuid $$;
create or replace function public.is_cashier_desk() returns boolean language sql stable as $$ select false $$;
create table public.chart_of_accounts (id uuid primary key default gen_random_uuid(), code text unique, name text,
  is_active boolean default true, is_postable boolean default true);
insert into public.chart_of_accounts (code, name) values
  ('1.1.01','Caja General'),('1.1.03','Banco Macro'),('1.1.08','Mercado Pago'),('1.1.09','Tarjetas a cobrar'),
  ('4.1.03','Eventos y Fiestas'),('4.1.05','Financiación POS');
create or replace function public.authorize_pos_card_financing(p_payload jsonb) returns jsonb language sql stable as $$
  select jsonb_build_object('mode','client_pays','financingAmount',0,'planLabel','1 pago') $$;
create table public.fiscal_periods (id uuid primary key default gen_random_uuid(), starts_on date, ends_on date, is_closed boolean default false);
insert into public.fiscal_periods (starts_on, ends_on) values ('2026-01-01','2026-12-31');
create table public.journal_entries (id uuid primary key default gen_random_uuid(), fiscal_period_id uuid, entry_date date, concept text,
  status public.entry_status default 'draft', source_module text, source_id uuid, created_by uuid, posted_by uuid,
  posted_at timestamptz, voided_at timestamptz);
create table public.journal_lines (id uuid primary key default gen_random_uuid(), journal_entry_id uuid references public.journal_entries,
  account_id uuid, line_order int, debit numeric default 0, credit numeric default 0, memo text);
create table public.cash_registers (id uuid primary key default gen_random_uuid(), account_id uuid, is_active boolean default true);
create table public.cash_sessions (id uuid primary key default gen_random_uuid(), cash_register_id uuid, status text, opened_at timestamptz default now());
create table public.cash_movements (id uuid primary key default gen_random_uuid(), cash_session_id uuid, movement_type text,
  amount numeric check (amount > 0), concept text, related_account_id uuid, member_id uuid, created_by uuid, journal_entry_id uuid,
  created_at timestamptz default now());
create table public.audit_logs (id bigserial primary key, actor_id uuid, action text, entity_type text, entity_id uuid, payload jsonb);
create table public.club_events (id uuid primary key default gen_random_uuid(), title text not null, capacity integer,
  ticket_price numeric default 0, income_account_id uuid, status public.event_status not null default 'draft',
  updated_at timestamptz default now(), starts_at timestamptz not null default '2026-12-20 21:00-03', ends_at timestamptz);
create table public.event_registrations (id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.club_events (id) on delete cascade, member_id uuid references public.members (id),
  guest_name text, guests_count integer not null default 1 check (guests_count > 0), amount_paid numeric(14, 2) not null default 0,
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'refunded', 'waived')),
  journal_entry_id uuid references public.journal_entries (id), registered_at timestamptz not null default now(), notes text);
alter table public.event_registrations enable row level security;
create policy "event_reg_insert_member" on public.event_registrations for insert with check (true);
insert into public.profiles values ('${STAFF}');
insert into public.members (id, member_number, full_name) values
  ('${ANA}','10001','Ana Titular'),('${BRUNO}','10002','Bruno Socio'),('${CARLA}','10003','Carla Socia');
insert into public.club_events (id, title, status) values ('${EVENT}','Cena de Navidad','published');
`;

let ctx;
const q = (text, params) => ctx.pool.query(text, params);

async function as(text, params = []) {
  const client = await ctx.pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [STAFF]);
    const res = await client.query(text, params);
    await client.query('commit');
    return res;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const saveZones = (zones) => as('select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify(zones)]);

async function zoneId(code) {
  const { rows } = await q('select id from public.club_event_zones where event_id=$1 and code=$2', [EVENT, code]);
  return rows[0].id;
}

function sell({ zone, member = ANA, quantity, table = null, price = 1000, request = randomUUID() }) {
  const total = quantity * price;
  const tenders = total > 0 ? [{ method: 'transferencia', amount: total, bankId: 'macro' }] : [];
  return as('select public.vender_entradas_fiesta($1,$2,$3,$4,$5,$6,$7::jsonb,$8) r',
    [request, EVENT, zone, member, quantity, table, JSON.stringify(tenders), total]).then((res) => res.rows[0].r);
}

describe('fiestas: mesas y recompras', () => {
  beforeAll(async () => {
    ctx = await startEmbeddedPostgres({
      label: 'jc-fiestas-mesas',
      poolMax: 4,
      clusterOptions: { autoRehydrateSymlinks: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] },
    });
    await q(schemaSql);
    for (const sql of migrations) await q(sql);
  }, 180_000);

  afterAll(async () => {
    await stopEmbeddedPostgres({ pool: ctx?.pool, cluster: ctx?.cluster, databaseDir: ctx?.databaseDir });
  }, 60_000);

  it('una zona con mesas tiene de cupo mesas × lugares', async () => {
    const { rows } = await saveZones([
      { code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 3, seatsPerTable: 4, price: 1000 },
      { code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 50, price: 1000 },
    ]);
    expect(rows.map((r) => [r.code, r.capacity, r.tables_count, r.seats_per_table])).toEqual([[1, 12, 3, 4], [2, 50, 0, null]]);
    await expect(saveZones([{ code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 3, price: 1000 }]))
      .rejects.toThrow(/cuántas personas entran en cada mesa/);
  });

  it('vende por cantidad, asigna mesa y deja que el mismo socio vuelva a comprar', async () => {
    const z1 = await zoneId(1);
    const first = await sell({ zone: z1, quantity: 3 });
    expect(first.table_seats).toEqual([{ table: 1, seats: 3 }]);
    expect(first.attendees).toEqual([]);
    expect(first.guests_count).toBe(3);
    expect(first.notes).toMatch(/Mesa 1 · 3 entradas · Ana Titular/);

    // Otro socio: la mesa 1 ya no le alcanza para 2, va a la 2.
    const bruno = await sell({ zone: z1, member: BRUNO, quantity: 2 });
    expect(bruno.table_seats).toEqual([{ table: 2, seats: 2 }]);

    // Ana vuelve a comprar: a su mesa si entra la compra entera…
    const joins = await sell({ zone: z1, quantity: 1 });
    expect(joins.table_seats).toEqual([{ table: 1, seats: 1 }]);
    // …y si no entra, la compra va junta a otra mesa.
    const again = await sell({ zone: z1, quantity: 3 });
    expect(again.table_seats).toEqual([{ table: 3, seats: 3 }]);
    const { rows } = await q(`select count(*)::int n, sum(guests_count)::int s from public.event_registrations where member_id=$1`, [ANA]);
    expect(rows[0]).toEqual({ n: 3, s: 7 });
  });

  it('respeta la mesa elegida en la caja y avisa si está completa', async () => {
    const z1 = await zoneId(1);
    const chosen = await sell({ zone: z1, member: CARLA, quantity: 2, table: 2 });
    expect(chosen.table_seats).toEqual([{ table: 2, seats: 2 }]);
    await expect(sell({ zone: z1, member: CARLA, quantity: 1, table: 1 })).rejects.toThrow(/mesa 1 de la Zona 1 está completa/);
    await expect(sell({ zone: z1, member: CARLA, quantity: 1, table: 9 })).rejects.toThrow(/no tiene mesa 9/);
    await expect(sell({ zone: z1, member: CARLA, quantity: 3 })).rejects.toThrow(/queda 1 entrada/);
    const z2 = await zoneId(2);
    await expect(sell({ zone: z2, quantity: 1, table: 1 })).rejects.toThrow(/no está dividida en mesas/);
    const plain = await sell({ zone: z2, quantity: 5 });
    expect(plain.table_seats).toEqual([]);
  });

  it('un grupo más grande que una mesa se reparte', async () => {
    await saveZones([
      { code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 3, seatsPerTable: 4, price: 1000 },
      { code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 50, price: 1000 },
      { code: 3, name: 'Zona 3', color: '#f2c200', tablesCount: 3, seatsPerTable: 10, price: 0 },
    ]);
    const z3 = await zoneId(3);
    const big = await sell({ zone: z3, member: BRUNO, quantity: 13, price: 0 });
    expect(big.table_seats).toEqual([{ table: 1, seats: 10 }, { table: 2, seats: 3 }]);
    expect(big.payment_method).toBe('sin_cargo');
  });

  it('no deja sacar mesas con entradas ni achicarlas por debajo de lo vendido', async () => {
    const base = [
      { code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 50, price: 1000 },
      { code: 3, name: 'Zona 3', color: '#f2c200', tablesCount: 3, seatsPerTable: 10, price: 0 },
    ];
    await expect(saveZones([{ code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 2, seatsPerTable: 6, price: 1000 }, ...base]))
      .rejects.toThrow(/mesa 3 de la zona 1 tiene 3 entradas vendidas: no se puede sacar/);
    await expect(saveZones([{ code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 4, seatsPerTable: 3, price: 1000 }, ...base]))
      .rejects.toThrow(/mesa 1 de la zona 1 tiene 4 entradas vendidas: no puede tener menos lugares/);
    await expect(saveZones([{ code: 1, name: 'Zona 1', color: '#ec6a12', capacity: 40, price: 1000 }, ...base]))
      .rejects.toThrow(/no se pueden quitar las mesas/);
    // Agrandar sí se puede.
    const { rows } = await saveZones([{ code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 5, seatsPerTable: 6, price: 1000 }, ...base]);
    expect(rows.find((r) => r.code === 1).capacity).toBe(30);
  });

  it('al dividir en mesas una zona con ventas, cada venta recibe su mesa', async () => {
    const base = [
      { code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 5, seatsPerTable: 6, price: 1000 },
      { code: 3, name: 'Zona 3', color: '#f2c200', tablesCount: 3, seatsPerTable: 10, price: 0 },
    ];
    await saveZones([...base, { code: 2, name: 'Zona 2', color: '#2f9a3c', tablesCount: 10, seatsPerTable: 5, price: 1000 }]);
    const z2 = await zoneId(2);
    const { rows } = await q(`select table_seats from public.event_registrations where zone_id=$1 and status='active'`, [z2]);
    expect(rows.map((r) => r.table_seats)).toEqual([[{ table: 1, seats: 5 }]]);
  });

  it('anular libera la mesa y la portería ve la mesa', async () => {
    const z3 = await zoneId(3);
    const { rows: [big] } = await q(`select * from public.event_registrations where zone_id=$1`, [z3]);
    const check = await as('select public.validar_entrada_fiesta($1) r', [`JCF1.${big.id}.${big.ticket_code}`]).then((r) => r.rows[0].r);
    expect(check).toMatchObject({ valid: true, seats: 13, tables: [{ table: 1, seats: 10 }, { table: 2, seats: 3 }] });
    await as('select public.anular_lugares_fiesta($1,$2)', [big.id, 'Cambio de planes']);
    const again = await sell({ zone: z3, member: CARLA, quantity: 10, price: 0 });
    expect(again.table_seats).toEqual([{ table: 1, seats: 10 }]);
  });

  it('repetir la misma operación no vende dos veces', async () => {
    const z1 = await zoneId(1);
    const request = randomUUID();
    const a = await sell({ zone: z1, member: CARLA, quantity: 1, request });
    const b = await sell({ zone: z1, member: CARLA, quantity: 1, request });
    expect(b.id).toBe(a.id);
    expect(b.alreadyApplied).toBe(true);
    await expect(sell({ zone: z1, member: CARLA, quantity: 2, request })).rejects.toThrow(/otros datos/);
  });

  it('dos cajas por la última mesa libre: sólo una la consigue', async () => {
    await saveZones([
      { code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: 5, seatsPerTable: 6, price: 1000 },
      { code: 2, name: 'Zona 2', color: '#2f9a3c', tablesCount: 10, seatsPerTable: 5, price: 1000 },
      { code: 3, name: 'Zona 3', color: '#f2c200', tablesCount: 3, seatsPerTable: 10, price: 0 },
      { code: 4, name: 'Zona 4', color: '#d81b7d', tablesCount: 1, seatsPerTable: 4, price: 0 },
    ]);
    const z4 = await zoneId(4);
    const results = await Promise.allSettled([
      sell({ zone: z4, member: ANA, quantity: 3, price: 0 }),
      sell({ zone: z4, member: BRUNO, quantity: 3, price: 0 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected').reason.message).toMatch(/queda 1 entrada/);
  });

  it('la venta vieja por lista de personas ya no está habilitada para la app', async () => {
    const { rows } = await q(`select has_function_privilege('authenticated',
      'public.vender_lugares_fiesta(uuid, uuid, uuid, uuid, jsonb, jsonb, numeric)', 'execute') ok`);
    expect(rows[0].ok).toBe(false);
  });
});
