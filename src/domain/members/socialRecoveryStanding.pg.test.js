/** PostgreSQL descartable: aplica el parche a las definiciones reales del circuito vigente.
 * Las tablas y servicios dependientes son fixtures sintéticos, no una copia de producción.
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
const read = name => readFileSync(new URL(name,import.meta.url),'utf8');
let db;
const query=(q,p)=>db.pool.query(q,p);
const id=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const pay=id(999);
async function member(n,balance,meta={}) {
  await query("insert into public.members(id,member_number,status,tier,outstanding_balance,meta) values($1,$2,'active','socio_familiar',$3,$4)",[id(n),String(n),balance,meta]);
  return id(n);
}
async function standing(m) {return (await query('select public.member_social_standing($1) as s',[m])).rows[0].s;}
async function checkout(m,items,subscription=false,role='service_role'){
  const c=await db.pool.connect();
  try{await c.query('begin');await c.query("select set_config('test.role',$1,true)",[role]);
    await c.query('select public.assert_social_recovery_checkout($1,$2::jsonb,$3)',[m,JSON.stringify(items),subscription]);
    await c.query('commit');
  }catch(e){await c.query('rollback');throw e;}finally{c.release();}
}
async function advance(m,due) {
  return Number((await query("select public.cobro_apply_social_advance($1,$2,70000,$3::jsonb,'2026-12-07') as cash",[m,pay,JSON.stringify([{dueOn:due,capital:70000}])])).rows[0].cash);
}
beforeAll(async()=>{
  db=await startEmbeddedPostgres({label:'social-recovery-standing'});
  await query(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
    create schema auth; create schema app_private;
    create function auth.role() returns text language sql stable as $$select current_setting('test.role',true)$$;
    create function auth.uid() returns uuid language sql stable as $$select '11111111-1111-4111-8111-000000000999'::uuid$$;
    create function public.club_today() returns date language sql stable as $$select date '2026-12-07'$$;
    create table public.members(id uuid primary key,member_number text unique,status text,tier text,outstanding_balance numeric not null,next_due_date date,meta jsonb not null default '{}',updated_at timestamptz,overdue_since date,full_name text,payment_method text);
    create table public.member_dues_periods(member_id uuid,due_on date,capital numeric,capital_open numeric,late_base numeric,primary key(member_id,due_on));
    create table public.member_dues_frozen_agreements(id uuid,status text);
    create table public.member_dues_frozen_periods(agreement_id uuid,member_id uuid,due_on date,capital_authorized numeric);
    create table public.fee_ledger_lines(member_number text,line_date date,amount numeric,pending numeric,type_label text,description text);
    create table public.member_payments(id uuid primary key,member_id uuid,meta jsonb,paid_at date,amount numeric);
    create table public.dues_imputations(payment_id uuid,member_id uuid,due_on date,capital numeric,surcharge numeric,capital_open numeric,surcharge_open numeric,late_base_taken numeric,kind text,voided_at timestamptz);
    create table public.member_dues_entries(member_id uuid,amount numeric,kind text,source text);
    create table public.mp_intents(id uuid primary key, member_id uuid,member_number text,kind text,status text,amount numeric,currency text,meta jsonb default '{}',provider_payment_id text,applied_at timestamptz,updated_at timestamptz,preapproval_id text,concept text);
    create table public.audit_logs(action text,entity_type text,entity_id uuid,payload jsonb);

    create function public.member_is_dues_exempt(m public.members) returns boolean language sql stable as $$select false$$;
    create function public.member_id_is_dues_exempt(m uuid) returns boolean language sql stable as $$select false$$;
    create function public.member_is_amet_dues(m public.members) returns boolean language sql stable as $$select false$$;
    create function public.member_social_month_fully_covered(m uuid,ym text) returns boolean language sql stable as $$select false$$;
    create function public.cobro_admin_clear_rows(m jsonb) returns table(clear_key text,due_on date,through_due date,period_due_ons date[],amount numeric) language sql stable as $$select null::text,null::date,null::date,null::date[],null::numeric where false$$;
    create function public.cobro_clear_covers_due(d date,a date,b date,c date[]) returns boolean language sql stable as $$select false$$;
    create function public.cobro_due_has_payment_evidence(m uuid,d date) returns boolean language sql stable as $$select false$$;
    create function public.cobro_next_due_after_advance(m uuid,d date) returns date language sql stable as $$select d$$;
    create function public.cobro_due_already_paid(m uuid,d date) returns boolean language sql stable as $$select false$$;
    create function public.cobro_reject_settled_tennis(uuid,date,numeric,numeric) returns void language plpgsql as $$begin return;end$$;
    create function public.cobro_due_uncovered_capital(m uuid,d date,b jsonb) returns jsonb language sql stable as $$select jsonb_build_object('uncovered',coalesce((select capital_open from public.member_dues_periods where member_id=m and due_on=d),0),'budget',b)$$;
    create function public.cobro_reject_frozen_manipulation(uuid,text[],jsonb,numeric) returns void language plpgsql as $$begin return;end$$;
  `);
  await query(read('./fixtures/socialRecoveryProductionFunctions.sql'));
  const migration=read('../../../supabase/migrations/20261207124500_social_recovery_standing_and_advances.sql');
  await query(migration);
  await query(migration); // idempotente
},180000);
afterAll(async()=>{if(db)await stopEmbeddedPostgres(db);},180000);
describe('recuperación social: vencimientos y adelantos del servidor',()=>{
  it('saldo cero en recuperación no crea vencimiento ni mora; el saldo histórico sin período se conserva',async()=>{
    const a=await member(11,0,{socialBillingExcluded:true});
    expect(await standing(a)).toEqual({nextDue:null,overdueSince:null,monthsBehind:0,hold:false});
    const b=await member(12,70000,{socialBillingExcluded:true});
    expect(await standing(b)).toEqual({nextDue:null,overdueSince:null,monthsBehind:0,hold:false});
    expect(Number((await query('select outstanding_balance from public.members where id=$1',[b])).rows[0].outstanding_balance)).toBe(70000);
  });
  it('conserva obligación histórica comprobada, sin crear diciembre',async()=>{
    const m=await member(13,70000,{socialBillingExcluded:true});
    await query("insert into public.member_dues_periods values($1,'2026-11-10',70000,70000,70000)",[m]);
    expect(await standing(m)).toEqual({nextDue:'2026-11-10',overdueSince:'2026-11-10',monthsBehind:1,hold:false});
    await checkout(m,[{scope:'cuota_social',dueOn:'2026-11-10'}]);
    await expect(checkout(m,[{scope:'cuota_social',dueOn:'2026-12-10'}])).rejects.toThrow(/no está habilitado/);
    await query("select public.cobro_assert_due_ons_collectable($1,$2::jsonb,$3::jsonb,70000)",[m,JSON.stringify(['2026-11-10']),JSON.stringify({schedule:[{dueOn:'2026-11-10',capital:70000}]})]);
    await expect(query("select public.cobro_assert_due_ons_collectable($1,$2::jsonb,$3::jsonb,70000)",[m,JSON.stringify(['2027-01-10']),JSON.stringify({adelanto:true,schedule:[{dueOn:'2027-01-10',capital:70000}]})])).rejects.toThrow(/no está habilitado/);
  });
  it('retoma el vencimiento normal desde el mes autorizado, no antes',async()=>{
    const m=await member(14,-70000,{socialBillingExcluded:false,socialBillingResumeFrom:'2027-01'});
    expect(await standing(m)).toEqual({nextDue:'2027-01-10',overdueSince:null,monthsBehind:0,hold:false});
    await expect(checkout(m,[{scope:'cuota_social',dueOn:'2026-12-10'}])).rejects.toThrow(/no está habilitado/);
    await checkout(m,[{scope:'cuota_social',dueOn:'2027-01-10'}]);
    expect(await advance(m,'2027-01-10')).toBe(0);
    expect((await query('select capital_open::float from public.member_dues_periods where member_id=$1',[m])).rows[0]).toEqual({capital_open:0});
  });
  it('adelanto bloqueado no consume dinero ni crea período o imputación',async()=>{
    const m=await member(15,0,{socialBillingExcluded:true});
    expect(await advance(m,'2027-01-10')).toBe(70000);
    expect((await query('select count(*)::int n from public.member_dues_periods where member_id=$1',[m])).rows[0].n).toBe(0);
    expect((await query('select count(*)::int n from public.dues_imputations where member_id=$1',[m])).rows[0].n).toBe(0);
    await expect(checkout(m,[],true)).rejects.toThrow(/recuperación/);
    await expect(checkout(m,[{scope:'cuota_social',dueOn:'2027-01-10'}])).rejects.toThrow(/no está habilitado/);
    await checkout(m,[{scope:'abono_tenis',dueOn:'2027-01-10'}]);
    await expect(checkout(m,[],false,'authenticated')).rejects.toThrow(/permission denied|insufficient privilege/i);
  });
  it('los socios comunes conservan su circuito normal',async()=>{
    const m=await member(16,0);
    expect(await standing(m)).toEqual({nextDue:'2026-12-10',overdueSince:null,monthsBehind:0,hold:false});
    await checkout(m,[{scope:'cuota_social',dueOn:'2027-01-10'}]);
    expect(await advance(m,'2027-01-10')).toBe(0);
  });
  it('un pago MP ya aprobado para un período excluido conserva acreditación y queda en conciliación una sola vez',async()=>{
    const m=await member(18,0,{socialBillingExcluded:true}), intent=id(118);
    await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,meta,concept) values($1,$2,'18','dues','pending',70000,'ARS',$3,'Cuota social')",[intent,m,{chargeScope:'cuota_social',schedule:[{dueOn:'2027-01-10',capital:70000}]}]);
    const call=async()=>(await query("select public.apply_mp_approved_payment($1,'MP-TEST-RECOVERY','approved',70000) as result",[intent])).rows[0].result;
    expect(await call()).toMatchObject({ok:true,applied:false,reconciliationPending:true});
    expect(await call()).toMatchObject({ok:true,applied:false,reconciliationPending:true});
    const row=(await query('select status,provider_payment_id,applied_at,meta from public.mp_intents where id=$1',[intent])).rows[0];
    expect(row).toMatchObject({status:'approved',provider_payment_id:'MP-TEST-RECOVERY',applied_at:null,meta:{reconciliationState:'pending',socialRecoveryConflict:true}});
    expect((await query("select count(*)::int n from public.audit_logs where entity_id=$1",[intent])).rows[0].n).toBe(1);
    expect((await query("select count(*)::int n from public.member_payments where member_id=$1",[m])).rows[0].n).toBe(0);
    expect((await query("select count(*)::int n from public.member_dues_periods where member_id=$1",[m])).rows[0].n).toBe(0);
  });
  it('imputador no inventa una cuota histórica de un calendario obsoleto',async()=>{
    const m=await member(17,70000,{socialBillingExcluded:true});
    const result=await query("select public.impute_dues_account_payment($1,$2,70000,$3::jsonb,'2026-12-07',true) as applied",[m,pay,JSON.stringify([{dueOn:'2026-12-10',capital:70000}])]);
    expect(Number(result.rows[0].applied)).toBe(0);
    expect((await query('select count(*)::int n from public.member_dues_periods where member_id=$1',[m])).rows[0].n).toBe(0);
  });
});
