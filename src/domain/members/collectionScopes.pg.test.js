/**
 * Ensayo aislado del bloque de validación que el servidor inyecta en
 * registrar_cobro. No necesita claves de Supabase ni datos del Jockey.
 * Usa una instancia PostgreSQL embebida descartable.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261205092000_separate_social_and_other_charges.sql'),
  'utf8',
);
// Probar exactamente el SQL de la migración, no una copia reescrita para test.
const guard = migration.match(/guard constant text := \$guard\$([\s\S]*?)\$guard\$;/)?.[1];
const liquidationSql = readFileSync(
  join(root, 'supabase/migrations/20261205091000_liquidacion_credito_y_saldo.sql'),
  'utf8',
);
const liquidationGuard = liquidationSql.match(/new_guard constant text := \$guard\$([\s\S]*?)\$guard\$;/)?.[1];
let pool;
let cluster;
let databaseDir;

beforeAll(async () => {
  expect(guard).toBeTruthy();
  expect(liquidationGuard).toBeTruthy();
  const ctx = await startEmbeddedPostgres({ label: 'jockey-test-social-scope' });
  ({ pool, cluster, databaseDir } = ctx);
  await pool.query(`
    create table public.members (
      id uuid primary key,
      member_number text unique not null,
      outstanding_balance numeric not null
    );
    insert into public.members(id,member_number,outstanding_balance)
    values
      ('11111111-1111-4111-8111-111111111111','FICTICIO-40K',-40000),
      ('22222222-2222-4222-8222-222222222222','FICTICIO-70K',-70000),
      ('33333333-3333-4333-8333-333333333333','FICTICIO-DEUDA',140000);

    create table public.fixture_receipts (
      id int generated always as identity primary key,
      charge_scope text not null,
      total numeric not null
    );
    create function public.fixture_validate_scope(p_periodos jsonb)
    returns void language plpgsql
    as $scope$ begin
      ${guard}
    end $scope$;
    create function public.fixture_validate_liquidation(p_deltas jsonb)
    returns void language plpgsql
    as $liquidation$ begin
      ${liquidationGuard}
    end $liquidation$;
  `);
}, 180000);

afterAll(async () => {
  await stopEmbeddedPostgres({ pool, cluster, databaseDir });
});

async function assertScope(payload) {
  return pool.query(
    'select public.fixture_validate_scope($1::jsonb)',
    [JSON.stringify(payload)],
  );
}

describe('regla de servidor: cobro independiente por concepto', () => {
  it.each([
    [{ chargeScope: 'social', socialAmount: 70000, dueOns: ['2026-12-10'] }, 'cuota social'],
    [{ chargeScope: 'cuota_social', discount: 7000, socialAmount: 70000 }, 'descuento social'],
    [{ chargeScope: 'abono_tenis', tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'] }, 'tenis sin social'],
    [{
      chargeScope: 'social', method: 'mixto', socialAmount: 70000,
      paymentSplits: [{ method: 'efectivo', amount: 30000 }, { method: 'transferencia', amount: 40000 }],
    }, 'varios medios, una cuota'],
  ])('acepta %s (%s)', async (payload) => {
    await expect(assertScope(payload)).resolves.toBeDefined();
  });

  it.each([
    [{ chargeScope: 'social', socialAmount: 70000, tennisAmount: 12000 }, /independientes/],
    [{ chargeScope: 'all', tennisPeriodDueOns: ['2026-12-10'], socialAmount: 70000 }, /No mezclar/],
    [{ chargeScope: 'colonia' }, /por separado/],
    [{ chargeScope: 'pileta' }, /por separado/],
    [{ chargeScope: 'reservas' }, /por separado/],
    [{ chargeScope: 'otros' }, /por separado/],
  ])('rechaza %s sin registrar movimientos', async (payload, error) => {
    const before = await pool.query('select count(*)::int as n from fixture_receipts');
    await expect(assertScope(payload)).rejects.toThrow(error);
    const after = await pool.query('select count(*)::int as n from fixture_receipts');
    expect(after.rows[0].n).toBe(before.rows[0].n);
  });
});

async function assertLiquidation(deltas) {
  return pool.query('select public.fixture_validate_liquidation($1::jsonb)', [
    JSON.stringify(deltas),
  ]);
}

describe('crédito social: liquidación sin doble uso', () => {
  const month = (dueOn, capital = 40000) => ({ dueOn, capital });

  it('rechaza descontar un mismo crédito de dos meses en un lote', async () => {
    await expect(assertLiquidation([{
      memberId: 'FICTICIO-40K',
      periods: [month('2027-01-10'), month('2027-02-10')],
    }])).rejects.toThrow(/un mes por vez/i);
  });

  it('acepta un solo mes por socio con saldo a favor', async () => {
    await expect(assertLiquidation([{
      memberId: 'FICTICIO-70K', periods: [month('2027-01-10')],
    }])).resolves.toBeDefined();
  });

  it('permite liquidar varios socios si cada crédito se usa una sola vez', async () => {
    await expect(assertLiquidation([
      { memberId: 'FICTICIO-40K', periods: [month('2027-01-10')] },
      { memberId: 'FICTICIO-70K', periods: [month('2027-01-10')] },
    ])).resolves.toBeDefined();
  });

  it('no impide períodos históricos de socios sin crédito', async () => {
    await expect(assertLiquidation([{
      memberId: 'FICTICIO-DEUDA',
      periods: [month('2026-11-10', 70000), month('2026-12-10', 70000)],
    }])).resolves.toBeDefined();
  });

  it('no cambia los saldos ficticios en los ensayos', async () => {
    const rows = await pool.query(
      'select member_number, outstanding_balance::int as balance from public.members order by member_number',
    );
    expect(rows.rows).toEqual([
      { member_number: 'FICTICIO-40K', balance: -40000 },
      { member_number: 'FICTICIO-70K', balance: -70000 },
      { member_number: 'FICTICIO-DEUDA', balance: 140000 },
    ]);
  });
});
