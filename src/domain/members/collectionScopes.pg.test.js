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
  join(root, 'supabase/migrations/20261205132000_cobro_unico_social_y_tenis.sql'),
  'utf8',
);
// Probar el guard que se instala en la última migración: cobro junto permitido.
const guard = migration.match(/new_guard constant text := \$newguard\$([\s\S]*?)\$newguard\$;/)?.[1];
const liquidationSql = readFileSync(
  join(root, 'supabase/migrations/20261205091729_preserve_future_credit_across_monthly_dues_and_fix_open_capital_snapshot_20261205.sql'),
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
    create function public.fixture_validate_scope(p_periodos jsonb,p_importe numeric)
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

async function assertScope(payload, amount = null) {
  const total = amount == null
    ? Number(payload.socialAmount || 0) + Number(payload.tennisAmount || 0)
      - Number(payload.discount || 0) - Number(payload.creditApplied || 0)
    : Number(amount);
  return pool.query(
    'select public.fixture_validate_scope($1::jsonb,$2::numeric)',
    [JSON.stringify(payload), total],
  );
}

describe('servidor: una operación, cuota y tenis con contabilidad separada', () => {
  it.each([
    [{ chargeScope: 'social', socialAmount: 70000, dueOns: ['2026-12-10'] }, 'solo cuota'],
    [{ chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'] }, 'ambos conceptos'],
    [{ chargeScope: 'all', socialAmount: 77000, tennisAmount: 12000, surcharge: 7000, tennisPeriodDueOns: ['2026-12-10'] }, 'mora social y tenis'],
    [{ chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'],
       paymentSplits: [{ method: 'efectivo', amount: 32000 }, { method: 'transferencia', amount: 50000 }] }, 'dos medios'],
    [{ chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'], discount: 5000 }, 'descuento auditado'],
    [{ chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'], creditApplied: 20000 }, 'crédito legítimo'],
  ])('acepta %s (%s)', async (payload) => {
    await expect(assertScope(payload)).resolves.toBeDefined();
  });

  it('no envía pileta, Colonia ni reservas por el RPC de cuota social', async () => {
    for (const chargeScope of ['colonia', 'pileta', 'reservas', 'concesiones']) {
      await expect(assertScope({ chargeScope, socialAmount: 70000 }, 70000))
        .rejects.toThrow(/servicio necesita su imputación/i);
    }
  });

  it('obliga a identificar los meses de tenis en un pago conjunto', async () => {
    await expect(assertScope({
      chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000,
    }, 82000)).rejects.toThrow(/meses de tenis/i);
  });

  it('rechaza importes falsos, no el cobro conjunto', async () => {
    const payload = { chargeScope: 'all', socialAmount: 70000, tennisAmount: 12000, tennisPeriodDueOns: ['2026-12-10'] };
    const before = await pool.query('select count(*)::int as n from fixture_receipts');
    await expect(assertScope(payload, 90000)).rejects.toThrow(/total del cobro/i);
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
