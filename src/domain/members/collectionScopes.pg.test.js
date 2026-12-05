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
let pool;
let cluster;
let databaseDir;

beforeAll(async () => {
  expect(guard).toBeTruthy();
  const ctx = await startEmbeddedPostgres({ label: 'jockey-test-social-scope' });
  ({ pool, cluster, databaseDir } = ctx);
  await pool.query(`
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
