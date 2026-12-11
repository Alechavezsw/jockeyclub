import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness';

const migration = readFileSync(new URL('../../../supabase/migrations/20261211132523_member_account_realtime.sql', import.meta.url), 'utf8');
const tables = ['fee_ledger_lines', 'member_dues_periods', 'member_payment_plans',
  'member_dues_frozen_agreements', 'member_dues_frozen_periods', 'dues_period_adjustments'];
let ctx;

beforeAll(async () => {
  ctx = await startEmbeddedPostgres({
    label: 'member-account-realtime',
    clusterOptions: { postgresFlags: ['-c', 'unix_socket_directories='] },
  });
  await ctx.pool.query('create table public.unrelated (id int primary key); create publication supabase_realtime for table public.unrelated;');
  for (const table of tables) {
    await ctx.pool.query(`create table public.${table} (id int primary key);
      alter table public.${table} enable row level security;
      create policy owner_only on public.${table} for select using (false);`);
  }
}, 120000);
afterAll(async () => { await stopEmbeddedPostgres(ctx); }, 120000);

describe('publicación de cambios de cuenta', () => {
  it('agrega las fuentes sin quitar tablas ni ampliar permisos y admite repetición', async () => {
    await ctx.pool.query(migration);
    await ctx.pool.query(migration);
    const published = await ctx.pool.query("select tablename from pg_publication_tables where pubname='supabase_realtime' order by tablename");
    expect(published.rows.map(row => row.tablename)).toEqual([...tables, 'unrelated'].sort());
    const security = await ctx.pool.query("select relname, relrowsecurity from pg_class where relname=any($1::text[])", [tables]);
    expect(security.rows).toHaveLength(tables.length);
    expect(security.rows.every(row => row.relrowsecurity)).toBe(true);
    const policies = await ctx.pool.query("select tablename, qual from pg_policies where tablename=any($1::text[])", [tables]);
    expect(policies.rows).toHaveLength(tables.length);
    expect(policies.rows.every(row => row.qual === 'false')).toBe(true);
  });
});
