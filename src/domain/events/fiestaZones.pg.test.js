/**
 * Venta de lugares por zona de una fiesta: cupo, socios repetidos, importe,
 * asiento, caja y anulación. Corre sobre Postgres embebido. No toca producción.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const migrationSql = readFileSync(
  join(root, 'supabase/migrations/20261210163038_fiestas_venta_por_zonas.sql'),
  'utf8',
);
const unnamedGuestsSql = readFileSync(
  join(root, 'supabase/migrations/20261210170118_fiestas_entradas_y_comprobante.sql'),
  'utf8',
);
const tendersSql = readFileSync(
  join(root, 'supabase/migrations/20261210181853_fiestas_medios_de_cobro.sql'),
  'utf8',
);

const STAFF = '00000000-0000-4000-8000-0000000000aa';
const CASHIER = '00000000-0000-4000-8000-0000000000bb';
const EVENT = '00000000-0000-4000-8000-00000000e001';
const DRAFT_EVENT = '00000000-0000-4000-8000-00000000e002';
const TITULAR = '00000000-0000-4000-8000-000000000001';
const SOCIO_2 = '00000000-0000-4000-8000-000000000002';
const SOCIO_3 = '00000000-0000-4000-8000-000000000003';
const MOROSO = '00000000-0000-4000-8000-000000000004';

const schemaSql = `
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.profiles (id uuid primary key);
create type public.event_status as enum ('draft','published','cancelled','finished');
create type public.entry_status as enum ('draft','posted','void');

create table public.members (
  id uuid primary key, member_number text, full_name text, status text default 'active',
  profile_id uuid, outstanding_balance numeric default 0
);
create or replace function public.member_is_operational(p_member public.members, p_today date)
returns boolean language sql stable as $$ select p_member.status = 'active' and p_member.outstanding_balance <= 0 $$;
create or replace function public.club_today() returns date language sql stable as $$ select date '2026-12-20' $$;
create or replace function public.has_staff_access() returns boolean language sql stable as $$
  select auth.uid() in ('${STAFF}'::uuid, '${CASHIER}'::uuid) $$;
create or replace function public.is_cashier_desk() returns boolean language sql stable as $$
  select auth.uid() = '${CASHIER}'::uuid $$;

create table public.chart_of_accounts (id uuid primary key default gen_random_uuid(), code text unique, name text,
  is_active boolean default true, is_postable boolean default true);
insert into public.chart_of_accounts (code, name) values
  ('1.1.01','Caja General'),('1.1.03','Banco Macro'),('1.1.08','Mercado Pago'),('1.1.09','Tarjetas a cobrar'),
  ('4.1.03','Eventos y Fiestas'),('4.1.05','Financiación POS');
-- Planes del POS: 'club' simula un plan donde el club se queda con 10% de financiación.
create or replace function public.authorize_pos_card_financing(p_payload jsonb) returns jsonb language sql stable as $$
  select case when p_payload->>'paymentPlanId' = 'club'
    then jsonb_build_object('mode','club_keeps','financingAmount', round((p_payload->>'financingBase')::numeric * 0.1, 2),'planLabel','3 cuotas club')
    else jsonb_build_object('mode','client_pays','financingAmount',0,'planLabel','1 pago') end $$;
create table public.fiscal_periods (id uuid primary key default gen_random_uuid(), starts_on date, ends_on date, is_closed boolean default false);
insert into public.fiscal_periods (starts_on, ends_on) values ('2026-01-01','2026-12-31');
create table public.journal_entries (
  id uuid primary key default gen_random_uuid(), fiscal_period_id uuid, entry_date date, concept text,
  status public.entry_status default 'draft', source_module text, source_id uuid, created_by uuid, posted_by uuid,
  posted_at timestamptz, voided_at timestamptz
);
create table public.journal_lines (id uuid primary key default gen_random_uuid(), journal_entry_id uuid references public.journal_entries,
  account_id uuid, line_order int, debit numeric default 0, credit numeric default 0, memo text);
create or replace function public.assert_entry_balanced_on_post() returns trigger language plpgsql as $$
declare d numeric; c numeric;
begin
  if new.status = 'posted' and old.status is distinct from 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0) into d, c from public.journal_lines where journal_entry_id = new.id;
    if d = 0 or d <> c then raise exception 'asiento desbalanceado'; end if;
  end if;
  return new;
end $$;
create trigger journal_entries_post_trg before update on public.journal_entries for each row execute function public.assert_entry_balanced_on_post();

create table public.cash_registers (id uuid primary key default gen_random_uuid(), account_id uuid, is_active boolean default true);
create table public.cash_sessions (id uuid primary key default gen_random_uuid(), cash_register_id uuid, status text, opened_at timestamptz default now());
create table public.cash_movements (id uuid primary key default gen_random_uuid(), cash_session_id uuid, movement_type text,
  amount numeric check (amount > 0), concept text, related_account_id uuid, member_id uuid, created_by uuid, journal_entry_id uuid,
  created_at timestamptz default now());
create table public.audit_logs (id bigserial primary key, actor_id uuid, action text, entity_type text, entity_id uuid, payload jsonb);

create table public.club_events (
  id uuid primary key default gen_random_uuid(), title text not null, capacity integer, ticket_price numeric default 0,
  income_account_id uuid, status public.event_status not null default 'draft', updated_at timestamptz default now(),
  starts_at timestamptz not null default '2026-12-20 21:00-03', ends_at timestamptz
);
create table public.event_registrations (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.club_events (id) on delete cascade,
  member_id uuid references public.members (id),
  guest_name text,
  guests_count integer not null default 1 check (guests_count > 0),
  amount_paid numeric(14, 2) not null default 0,
  payment_status text not null default 'pending' check (payment_status in ('pending', 'paid', 'refunded', 'waived')),
  journal_entry_id uuid references public.journal_entries (id),
  registered_at timestamptz not null default now(),
  notes text
);
alter table public.event_registrations enable row level security;
create policy "event_reg_insert_member" on public.event_registrations for insert with check (true);

insert into public.profiles values ('${STAFF}'), ('${CASHIER}');
insert into public.members (id, member_number, full_name, outstanding_balance) values
  ('${TITULAR}','10001','Ana Titular',0),('${SOCIO_2}','10002','Bruno Socio',0),
  ('${SOCIO_3}','10003','Carla Socia',0),('${MOROSO}','10004','Dario Moroso',50000);
insert into public.club_events (id, title, status) values ('${EVENT}','Cena de Navidad','published'),('${DRAFT_EVENT}','Borrador','draft');
`;

let ctx;
const q = (text, params) => ctx.pool.query(text, params);

async function as(actor, text, params = []) {
  const client = await ctx.pool.connect();
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [actor]);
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

const zonesPayload = [
  { code: 1, name: 'Zona 1', color: '#ec6a12', capacity: 4, price: 1000 },
  { code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 10, price: 1000 },
];

async function zoneId(code) {
  const { rows } = await q('select id from public.club_event_zones where event_id=$1 and code=$2', [EVENT, code]);
  return rows[0].id;
}

/** Un solo medio por el total, como el mostrador; o la lista de medios tal cual. */
function tendersFor(method, total) {
  if (!(total > 0)) return [];
  if (method === 'mercadopago') return [{ method: 'transferencia', amount: total, bankId: 'mercadopago' }];
  if (method === 'transferencia' || method === 'debito') return [{ method, amount: total, bankId: 'macro' }];
  return [{ method, amount: total }];
}

function sell({ zone, titular = TITULAR, attendees, method = 'efectivo', tenders, total, request = randomUUID(), actor = STAFF, event = EVENT }) {
  return as(actor, `select public.vender_lugares_fiesta($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7) r`,
    [request, event, zone, titular, JSON.stringify(attendees), JSON.stringify(tenders || tendersFor(method, total)), total])
    .then((res) => res.rows[0].r);
}

describe('fiestas: venta de lugares por zona', () => {
  beforeAll(async () => {
    ctx = await startEmbeddedPostgres({
      label: 'jc-fiestas',
      poolMax: 4,
      clusterOptions: { autoRehydrateSymlinks: true, initdbFlags: ['--encoding=UTF8', '--locale=C'] },
    });
    await q(schemaSql);
    await q(migrationSql);
    await q(unnamedGuestsSql);
    await q(tendersSql);
    await q(`insert into public.cash_registers (account_id) select id from public.chart_of_accounts where code='1.1.01'`);
    await q(`insert into public.cash_sessions (cash_register_id, status) select id, 'open' from public.cash_registers`);
  }, 180_000);

  afterAll(async () => {
    await stopEmbeddedPostgres({ pool: ctx?.pool, cluster: ctx?.cluster, databaseDir: ctx?.databaseDir });
  }, 60_000);

  it('arma las zonas y el cupo del evento es la suma', async () => {
    const { rows } = await as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify(zonesPayload)]);
    expect(rows.map((r) => r.code)).toEqual([1, 2]);
    const ev = await q('select capacity from public.club_events where id=$1', [EVENT]);
    expect(ev.rows[0].capacity).toBe(14);
  });

  it('la caja de mostrador no puede armar zonas', async () => {
    await expect(as(CASHIER, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify(zonesPayload)]))
      .rejects.toThrow(/Sin permiso/);
  });

  it('vende lugares con socios e invitados, asiento balanceado y caja', async () => {
    const z1 = await zoneId(1);
    const reg = await sell({
      zone: z1,
      attendees: [
        { kind: 'socio', memberId: TITULAR },
        { kind: 'socio', memberId: SOCIO_2 },
        { kind: 'invitado', name: '  Juan   Pérez ' },
      ],
      total: 3000,
    });
    expect(reg.guests_count).toBe(3);
    expect(Number(reg.amount_paid)).toBe(3000);
    expect(reg.attendees[1]).toMatchObject({ kind: 'socio', memberNumber: '10002', name: 'Bruno Socio' });
    expect(reg.attendees[2]).toEqual({ kind: 'invitado', name: 'Juan Pérez' });
    const lines = await q(`select a.code, l.debit, l.credit from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id
      where l.journal_entry_id=$1 order by l.line_order`, [reg.journal_entry_id]);
    expect(lines.rows.map((l) => [l.code, Number(l.debit), Number(l.credit)])).toEqual([['1.1.01', 3000, 0], ['4.1.03', 0, 3000]]);
    const cash = await q(`select movement_type, amount::float8 as amount from public.cash_movements where journal_entry_id=$1`, [reg.journal_entry_id]);
    expect(cash.rows).toEqual([{ movement_type: 'income', amount: 3000 }]);
  });

  it('no vende más lugares que el cupo de la zona', async () => {
    const z1 = await zoneId(1);
    await expect(sell({
      zone: z1, titular: SOCIO_3,
      attendees: [{ kind: 'socio', memberId: SOCIO_3 }, { kind: 'invitado', name: 'Otra Persona' }],
      total: 2000,
    })).rejects.toThrow(/queda 1 lugar/);
  });

  it('no deja anotar dos veces al mismo socio en el evento', async () => {
    const z2 = await zoneId(2);
    await expect(sell({ zone: z2, titular: SOCIO_3, attendees: [{ kind: 'socio', memberId: SOCIO_2 }], total: 1000 }))
      .rejects.toThrow(/ya tiene lugar/);
    await expect(sell({
      zone: z2, titular: SOCIO_3,
      attendees: [{ kind: 'socio', memberId: SOCIO_3 }, { kind: 'socio', memberId: SOCIO_3 }],
      total: 2000,
    })).rejects.toThrow(/dos veces/);
  });

  it('rechaza titular con deuda, importe distinto y evento sin publicar', async () => {
    const z2 = await zoneId(2);
    await expect(sell({ zone: z2, titular: MOROSO, attendees: [{ kind: 'socio', memberId: MOROSO }], total: 1000 }))
      .rejects.toThrow(/tiene que estar activo/);
    await expect(sell({ zone: z2, titular: SOCIO_3, attendees: [{ kind: 'socio', memberId: SOCIO_3 }], total: 900 }))
      .rejects.toThrow(/importe cambió/);
    await expect(sell({ zone: z2, event: DRAFT_EVENT, titular: SOCIO_3, attendees: [{ kind: 'socio', memberId: SOCIO_3 }], total: 1000 }))
      .rejects.toThrow(/no está abierto/);
  });

  it('repetir la misma operación no cobra dos veces', async () => {
    const z2 = await zoneId(2);
    const request = randomUUID();
    const first = await sell({ zone: z2, titular: SOCIO_3, attendees: [{ kind: 'socio', memberId: SOCIO_3 }], method: 'mercadopago', total: 1000, request });
    const again = await sell({ zone: z2, titular: SOCIO_3, attendees: [{ kind: 'socio', memberId: SOCIO_3 }], method: 'mercadopago', total: 1000, request });
    expect(again.id).toBe(first.id);
    expect(again.alreadyApplied).toBe(true);
    const { rows } = await q('select count(*)::int n from public.journal_entries where source_id=$1', [request]);
    expect(rows[0].n).toBe(1);
  });

  it('no deja bajar el cupo por debajo de lo vendido ni cambiar el precio de una zona vendida', async () => {
    const tooSmall = zonesPayload.map((z) => (z.code === 1 ? { ...z, capacity: 2 } : z));
    await expect(as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify(tooSmall)]))
      .rejects.toThrow(/3 lugares vendidos/);
    const newPrice = zonesPayload.map((z) => (z.code === 1 ? { ...z, price: 2000 } : z));
    await expect(as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify(newPrice)]))
      .rejects.toThrow(/no se puede cambiar su precio/);
    await expect(as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify([zonesPayload[1]])]))
      .rejects.toThrow(/quitar una zona/);
  });

  it('anula una venta en efectivo: contraasiento, devolución en caja y libera los lugares', async () => {
    const z1 = await zoneId(1);
    const { rows: [reg] } = await q(`select * from public.event_registrations where zone_id=$1 and status='active'`, [z1]);
    await expect(as(CASHIER, 'select public.anular_lugares_fiesta($1,$2) r', [reg.id, 'Se equivocó de zona']))
      .rejects.toThrow(/Sin permiso/);
    const { rows: [{ r: voided }] } = await as(STAFF, 'select public.anular_lugares_fiesta($1,$2) r', [reg.id, 'Se equivocó de zona']);
    expect(voided.status).toBe('revoked');
    expect(voided.payment_status).toBe('refunded');
    const lines = await q(`select a.code, l.debit, l.credit from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id
      where l.journal_entry_id=$1 order by l.line_order`, [voided.reversal_entry_id]);
    expect(lines.rows.map((l) => [l.code, Number(l.debit), Number(l.credit)])).toEqual([['1.1.01', 0, 3000], ['4.1.03', 3000, 0]]);
    const cash = await q(`select movement_type, amount::float8 as amount from public.cash_movements where journal_entry_id=$1`, [voided.reversal_entry_id]);
    expect(cash.rows).toEqual([{ movement_type: 'expense', amount: 3000 }]);
    // Los lugares y los socios quedan libres otra vez.
    const resold = await sell({
      zone: z1,
      attendees: [{ kind: 'socio', memberId: TITULAR }, { kind: 'socio', memberId: SOCIO_2 },
        { kind: 'invitado', name: 'Uno Más' }, { kind: 'invitado', name: 'Otro Más' }],
      method: 'transferencia', total: 4000,
    });
    expect(resold.guests_count).toBe(4);
  });

  it('dos cajas vendiendo el último lugar a la vez: sólo una lo consigue', async () => {
    await as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify([
      ...zonesPayload.map((z) => (z.code === 1 ? { ...z, capacity: 4 } : z)),
      { code: 3, name: 'Zona 3', color: '#f2c200', capacity: 1, price: 0 },
    ])]);
    const z3 = await zoneId(3);
    const results = await Promise.allSettled([
      sell({ zone: z3, titular: SOCIO_3, attendees: [{ kind: 'invitado', name: 'Primer Invitado' }], total: 0 }),
      sell({ zone: z3, titular: SOCIO_3, attendees: [{ kind: 'invitado', name: 'Segundo Invitado' }], total: 0 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected').reason.message).toMatch(/está completa/);
    const free = results.find((r) => r.status === 'fulfilled').value;
    expect(free.payment_method).toBe('sin_cargo');
    expect(free.journal_entry_id).toBeNull();
  });

  it('un socio compra varias entradas sin nombre de los invitados', async () => {
    const { rows: current } = await q('select code, name, color, capacity, price::float8 as price from public.club_event_zones where event_id=$1 order by code', [EVENT]);
    await as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify([
      ...current, { code: 4, name: 'Zona 4', color: '#d81b7d', capacity: 10, price: 500 },
    ])]);
    const z3 = await zoneId(4);
    const reg = await sell({
      zone: z3, method: 'mercadopago', total: 3000,
      attendees: [
        { kind: 'invitado' }, { kind: 'invitado', name: '' }, { kind: 'invitado', name: '   ' },
        { kind: 'invitado', name: 'Eva Amiga' }, { kind: 'invitado' }, { kind: 'invitado' },
      ],
    });
    expect(reg.guests_count).toBe(6);
    expect(Number(reg.amount_paid)).toBe(3000);
    expect(reg.attendees.filter((a) => a.name === null)).toHaveLength(5);
    expect(reg.attendees[3]).toEqual({ kind: 'invitado', name: 'Eva Amiga' });
    await expect(sell({ zone: z3, total: 500, attendees: [{ kind: 'invitado', name: 'Al' }] }))
      .rejects.toThrow(/o dejalo sin nombre/);
    await expect(sell({ zone: z3, total: 2500, attendees: Array.from({ length: 5 }, () => ({ kind: 'invitado' })) }))
      .rejects.toThrow(/quedan 4 lugares/);
  });

  it('cada venta trae un código único y la portería lo valida una sola vez', async () => {
    const z4 = await zoneId(4);
    const a = await sell({ zone: z4, method: 'transferencia', total: 500, attendees: [{ kind: 'invitado' }] });
    const b = await sell({ zone: z4, method: 'transferencia', total: 500, attendees: [{ kind: 'invitado' }] });
    expect(a.ticket_code).toMatch(/^[0-9a-f]{64}$/);
    expect(b.ticket_code).not.toBe(a.ticket_code);
    const check = (payload, actor = STAFF) => as(actor, 'select public.validar_entrada_fiesta($1) r', [payload]).then((r) => r.rows[0].r);

    const ok = await check(`JCF1.${a.id}.${a.ticket_code}`);
    expect(ok).toMatchObject({ valid: true, seats: 1, zoneName: 'Zona 4', titularName: 'Ana Titular', eventTitle: 'Cena de Navidad' });
    expect((await check(`JCF1.${a.id}.${a.ticket_code}`)).reason).toBe('usada');

    const forged = `JCF1.${b.id}.${'0'.repeat(64)}`;
    expect(await check(forged)).toEqual({ valid: false, reason: 'no_reconocida' });
    expect(await check(`JCF1.${randomUUID()}.${b.ticket_code}`)).toEqual({ valid: false, reason: 'no_reconocida' });
    expect(await check('cualquier cosa')).toEqual({ valid: false, reason: 'formato' });

    await as(STAFF, 'select public.anular_lugares_fiesta($1,$2)', [b.id, 'Prueba de anulación']);
    expect((await check(`JCF1.${b.id}.${b.ticket_code}`)).reason).toBe('anulada');

    const c = await sell({ zone: z4, method: 'transferencia', total: 500, attendees: [{ kind: 'invitado' }] });
    await q(`update public.club_events set starts_at = '2026-12-31 21:00-03', ends_at = '2027-01-01 05:00-03' where id = $1`, [EVENT]);
    expect((await check(`JCF1.${c.id}.${c.ticket_code}`)).reason).toBe('otro_dia');
    await q(`update public.club_events set starts_at = '2026-12-20 21:00-03', ends_at = null where id = $1`, [EVENT]);

    await expect(check(`JCF1.${c.id}.${c.ticket_code}`, randomUUID())).rejects.toThrow(/Sin permiso/);
  });

  it('cobra con los medios de mostrador: mixto, POS con plan y banco elegido', async () => {
    const { rows: current } = await q('select code, name, color, capacity, price::float8 as price from public.club_event_zones where event_id=$1 order by code', [EVENT]);
    await as(STAFF, 'select * from public.guardar_zonas_fiesta($1,$2::jsonb)', [EVENT, JSON.stringify([
      ...current, { code: 5, name: 'Zona 5', color: '#b8892b', capacity: 20, price: 1000 },
    ])]);
    const z5 = await zoneId(5);
    const four = Array.from({ length: 4 }, () => ({ kind: 'invitado' }));
    const reg = await sell({
      zone: z5, total: 4000, attendees: four,
      tenders: [
        { method: 'efectivo', amount: 1500 },
        { method: 'tarjeta', amount: 1500, planId: 'club', cardFinancing: { mode: 'club_keeps', financingAmount: 150 } },
        { method: 'transferencia', amount: 1000, bankId: 'macro' },
      ],
    });
    expect(reg.payment_method).toBe('mixto');
    expect(reg.payment_splits.map((t) => [t.method, t.amount])).toEqual([['efectivo', 1500], ['tarjeta', 1500], ['transferencia', 1000]]);
    expect(reg.payment_splits[1].paymentPlanLabel).toBe('3 cuotas club');
    const lines = await q(`select a.code, l.debit::float8 d, l.credit::float8 c from public.journal_lines l
      join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1 order by l.line_order`, [reg.journal_entry_id]);
    expect(lines.rows.map((l) => [l.code, l.d, l.c])).toEqual([
      ['1.1.01', 1500, 0], ['1.1.09', 1650, 0], ['1.1.03', 1000, 0], ['4.1.03', 0, 4000], ['4.1.05', 0, 150],
    ]);
    const cash = await q('select amount::float8 a from public.cash_movements where journal_entry_id=$1', [reg.journal_entry_id]);
    expect(cash.rows).toEqual([{ a: 1500 }]);

    // Al anular se devuelve en caja sólo la parte en efectivo.
    const voided = await as(STAFF, 'select public.anular_lugares_fiesta($1,$2) r', [reg.id, 'Prueba mixto']).then((r) => r.rows[0].r);
    const back = await q('select movement_type, amount::float8 a from public.cash_movements where journal_entry_id=$1', [voided.reversal_entry_id]);
    expect(back.rows).toEqual([{ movement_type: 'expense', a: 1500 }]);

    await expect(sell({ zone: z5, total: 1000, attendees: [{ kind: 'invitado' }], tenders: [{ method: 'mercadopago', amount: 1000 }] }))
      .rejects.toThrow(/medio de pago y la cuenta/);
    await expect(sell({ zone: z5, total: 1000, attendees: [{ kind: 'invitado' }], tenders: [{ method: 'transferencia', amount: 1000, bankId: 'otro' }] }))
      .rejects.toThrow(/medio de pago y la cuenta/);
    await expect(sell({ zone: z5, total: 2000, attendees: [{ kind: 'invitado' }, { kind: 'invitado' }], tenders: [{ method: 'efectivo', amount: 1500 }] }))
      .rejects.toThrow(/no suman el total/);
    await expect(sell({ zone: z5, total: 1000, attendees: [{ kind: 'invitado' }], tenders: [] }))
      .rejects.toThrow(/Indicá los medios de pago/);
  });

  it('un socio no puede insertar directo una venta con zona', async () => {
    const z2 = await zoneId(2);
    const policy = await q(`select pg_get_expr(polwithcheck, polrelid) c from pg_policy where polname='event_reg_insert_member'`);
    expect(policy.rows[0].c).toMatch(/zone_id IS NULL/);
    expect(z2).toBeTruthy();
  });
});
