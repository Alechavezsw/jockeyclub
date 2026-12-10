/** Sólo datos ficticios: prueba la RPC y la protección del importe real. */
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read=name=>readFileSync(new URL('../../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const ADMIN='00000000-0000-4000-8000-000000000011', PORTER='00000000-0000-4000-8000-000000000012';
let db;
const q=(sql,params=[])=>db.pool.query(sql,params);
async function record(id,lines){
 const client=await db.pool.connect();
 try {
   await client.query('begin');
   await client.query("select set_config('test.uid',$1,true)",[ADMIN]);
   await client.query('set local role authenticated');
   const result=await client.query("select public.record_porter_shift($1,'2026-12-10',$2,'T-PRUEBA','',$3) r",[id,PORTER,JSON.stringify(lines)]);
   await client.query('commit');
   return result.rows[0].r;
 } catch(e){await client.query('rollback');throw e;}finally{client.release();}
}
beforeAll(async()=>{
 db=await startEmbeddedPostgres({label:'porter-shift'});
 await q(`
 create schema auth;
 create role anon nologin; create role authenticated nologin;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function public.has_accounting_access() returns boolean language sql stable as $$select auth.uid() is not null$$;
 create table public.profiles(id uuid primary key,full_name text,first_name text,last_name text,is_active boolean,role text);
 create table public.profile_roles(profile_id uuid,role_key text,revoked_at timestamptz);
 create table public.app_settings(key text primary key,value jsonb);
 create table public.fiscal_periods(id uuid primary key default gen_random_uuid(),starts_on date,ends_on date,is_closed boolean);
 create table public.chart_of_accounts(id uuid primary key default gen_random_uuid(),code text,is_active boolean,is_postable boolean);
 create table public.journal_entries(id uuid primary key default gen_random_uuid(),fiscal_period_id uuid,entry_date date,concept text,reference text,status text,source_module text,source_id uuid,created_by uuid,posted_at timestamptz,posted_by uuid);
 create table public.journal_lines(id uuid primary key default gen_random_uuid(),journal_entry_id uuid,account_id uuid,line_order integer,debit numeric(14,2),credit numeric(14,2));
 create table public.other_incomes(id uuid primary key,income_date date,payer_name text,concept text,income_group text,payment_method text,amount numeric(14,2),notes text,meta jsonb);
 insert into public.profiles(id,full_name,is_active,role) values ('${ADMIN}','Admin de prueba',true,'admin'),('${PORTER}','Portero de prueba',true,'gate_operator');
 insert into public.app_settings values('pool','{"guestWithPoolFee":40000,"guestWithoutPoolFee":20000}');
 insert into public.fiscal_periods(starts_on,ends_on,is_closed) values('2026-01-01','2026-12-31',false);
 insert into public.chart_of_accounts(code,is_active,is_postable) values('1.1.01',true,true),('1.1.08',true,true),('4.1.03',true,true);
 grant usage on schema auth,public to authenticated;
 grant select,insert,update on all tables in schema public to authenticated;
 `);
 await q(read('20261209150000_record_porter_shift'));
 await q(read('20261210193000_porteria_confirmar_cantidades_elevadas'));
 await q(read('20261210193000_porteria_confirmar_cantidades_elevadas'));
});
afterAll(async()=>{if(db)await stopEmbeddedPostgres(db);});
const guest=(quantity,extra={})=>({category:'guestWith',method:'mercadopago',quantity,unitPrice:40000,amount:quantity*40000,...extra});
describe('rendición atómica de portería',()=>{
 it('rechaza 200.000 entradas sin confirmación y no escribe asiento ni ingreso',async()=>{
   const id=randomUUID();
   await expect(record(id,[guest(200000)])).rejects.toThrow(/entradas, no pesos/);
   expect((await q('select id from other_incomes where id=$1',[id])).rowCount).toBe(0);
   expect((await q('select id from journal_entries where source_id=$1',[id])).rowCount).toBe(0);
   const result=await record(id,[guest(5),{category:'parking',method:'efectivo',quantity:1,unitPrice:236000,amount:236000}]);
   expect(Number(result.income.amount)).toBe(436000);
   expect(result.journal.lines.reduce((sum,line)=>sum+Number(line.debit)-Number(line.credit),0)).toBe(0);
   expect(await record(id,[guest(5),{category:'parking',method:'efectivo',quantity:1,unitPrice:236000,amount:236000}])).toEqual(result);
 });
 it('admite una cantidad alta expresamente confirmada, sin cambiar su valor',async()=>{
   const result=await record(randomUUID(),[guest(1000,{largeQuantityConfirmed:true})]);
   expect(Number(result.income.amount)).toBe(40000000);
   expect(result.income.meta.shift.lines[0].quantity).toBe(1000);
 });
});
