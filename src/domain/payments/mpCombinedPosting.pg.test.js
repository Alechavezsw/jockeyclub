/**
 * Simula únicamente el asiento multiconcepto de MP en PostgreSQL descartable.
 * No aplica pagos, no genera QR y no conecta con datos del Jockey.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const migration = readFileSync(
  join(root, 'supabase/migrations/20261205143000_mp_combined_posting_quote.sql'),
  'utf8',
);
const items = [
  { scope: 'cuota_social', dueOn: '2026-12-10', capital: 70000, surcharge: 0 },
  { scope: 'abono_tenis', dueOn: '2026-12-10', capital: 12000, surcharge: 0 },
];
const quote = (rows=items, socialAmount=70000, tennisAmount=12000) =>
  ({ items: rows, socialAmount, tennisAmount });
let cluster, databaseDir, pool;

beforeAll(async () => {
  const ctx=await startEmbeddedPostgres({label:'jockey-test-mp-combined-posting'});
  ({cluster,databaseDir,pool}=ctx);
  await pool.query(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
    create schema app_private;
    grant usage on schema app_private to service_role;
    create table public.chart_of_accounts (
      code text, name text, is_active boolean not null default true,
      is_postable boolean not null default true
    );
  `);
  await pool.query(migration);
},180000);
afterAll(async()=>{await stopEmbeddedPostgres({pool,cluster,databaseDir});});

async function posting(items,paid,discount=0,credit=0) {
  const res=await pool.query(
    'select app_private.mp_combined_posting_quote($1::jsonb,$2::numeric,$3::numeric,$4::numeric) as lines',
    [JSON.stringify(items),paid,discount,credit],
  );
  return res.rows[0].lines;
}

describe('Mercado Pago: asiento separado sin cobro duplicado', () => {
  it('82k: un único debe en MP y dos haberes distintos', async () => {
    const rows=await posting(quote(),82000);
    expect(rows).toEqual([
      {code:'1.1.08',type:'debit',amount:82000},
      {code:'4.1.01',type:'credit',amount:70000},
      {code:'4.1.07',type:'credit',amount:12000},
    ]);
  });

  it('mora social 7k no afecta tenis y mantiene asiento balanceado', async () => {
    const rows=await posting(quote([{...items[0],surcharge:7000},items[1]],77000,12000),89000);
    expect(rows.filter(x=>x.type==='credit')).toEqual([
      {code:'4.1.01',type:'credit',amount:77000},
      {code:'4.1.07',type:'credit',amount:12000},
    ]);
    expect(rows.reduce((s,r)=>s+(r.type==='debit'?r.amount:-r.amount),0)).toBe(0);
  });

  it('descuento social 5k: un debe MP, un debe descuento, dos haberes', async () => {
    const rows=await posting(quote(),77000,5000);
    expect(rows.filter(r=>r.type==='debit')).toEqual([
      {code:'1.1.08',type:'debit',amount:77000},
      {code:'5.1.07',type:'debit',amount:5000},
    ]);
    expect(rows.reduce((s,r)=>s+(r.type==='debit'?r.amount:-r.amount),0)).toBe(0);
  });

  it('crédito real 20k: se usa pasivo, no se inventa depósito', async () => {
    const rows=await posting(quote(),62000,0,20000);
    expect(rows.find(r=>r.code==='1.1.08').amount).toBe(62000);
    expect(rows.find(r=>r.code==='2.1.08').amount).toBe(20000);
    expect(rows.reduce((s,r)=>s+(r.type==='debit'?r.amount:-r.amount),0)).toBe(0);
  });

  it('nunca acepta un total diferente o un concepto repetido', async () => {
    await expect(posting(quote(),82001)).rejects.toThrow(/total de MP no coincide/i);
    await expect(posting(quote([...items,items[0]],140000,12000),152000)).rejects.toThrow(/duplicado/i);
    await expect(posting(quote([{...items[0],surcharge:0},{...items[1],surcharge:1000}],70000,13000),83000))
      .rejects.toThrow(/mora inválida/i);
  });

  it('no habilita un QR sin instalar la función y el trigger de acreditación conjunta', async () => {
    await pool.query(
      "insert into public.chart_of_accounts(code,name) values('4.1.07','Abonos de Tenis')",
    );
    const r = await pool.query('select public.mp_combined_checkout_ready() as ready');
    expect(r.rows[0].ready).toBe(false);
  });

  it('solo el rol del servidor puede ejecutar la función', async () => {
    const result=await pool.query(`
      select
      has_function_privilege('anon','app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)','execute') as anon,
      has_function_privilege('authenticated','app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)','execute') as authenticated,
      has_function_privilege('service_role','app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)','execute') as service
    `);
    expect(result.rows[0]).toEqual({anon:false,authenticated:false,service:true});
  });
});
