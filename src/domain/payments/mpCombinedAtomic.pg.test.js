/**
 * Ejecuta el SQL real de la migración en PostgreSQL descartable.
 * Simula la confirmación completa de MP, sin llamar a un proveedor ni
 * escribir una sola fila en la base del Jockey.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root=join(dirname(fileURLToPath(import.meta.url)), '../../..');
const fixture=readFileSync(join(root,'src/domain/payments/fixtures/mpCombinedAtomicSchema.sql'),'utf8');
const liveTriggers=readFileSync(join(root,'src/domain/payments/fixtures/mpProductionTriggers.sql'),'utf8');
const posting=readFileSync(join(root,'supabase/migrations/20261205143000_mp_combined_posting_quote.sql'),'utf8');
const account=readFileSync(join(root,'supabase/migrations/20261205130000_abonos_tenis_cuenta_separada.sql'),'utf8');
const migration=readFileSync(join(root,'supabase/migrations/20261205144000_mp_combined_atomic_apply.sql'),'utf8');
const helper=migration.slice(0,migration.indexOf('do $patch$'));
const applyFn=migration.match(/execute \$apply\$([\s\S]*?)\$apply\$/)?.[1];
const paymentTriggerFn=migration.match(/execute \$trigger\$([\s\S]*?)\$trigger\$/)?.[1];
let pool,cluster,databaseDir;
const query=(sql,params)=>pool.query(sql,params);
const quote=(social=70000,tennis=12000,surcharge=0,credit=0)=>({
  socialAmount:social+surcharge,
  socialCapital:social,
  socialSurcharge:surcharge,
  tennisAmount:tennis,
  creditApplied:credit,
  items:[
    {scope:'cuota_social',dueOn:'2026-12-10',capital:social,surcharge},
    {scope:'abono_tenis',dueOn:'2026-12-10',capital:tennis,surcharge:0},
  ],
});

beforeAll(async()=>{
  expect(applyFn).toContain('MP_COMBINED_ATOMIC_V1');
  expect(paymentTriggerFn).toContain('jockey.internal_mp_combined');
  const x=await startEmbeddedPostgres({label:'jockey-mp-atomic'});
  ({pool,cluster,databaseDir}=x);
  await query(fixture);
  await query(account);
  await query(posting);
  await query(liveTriggers);
  await query(`create trigger trg_member_dues_balance before update on public.members
    for each row execute function public.keep_member_dues_balance()`);
  await query(helper);
  expect((await query('select public.mp_combined_reconciliation_ready() as ready')).rows[0].ready).toBe(false);
  await query(applyFn);
  await query(paymentTriggerFn);
  await query('create trigger post_payment after insert on public.member_payments for each row execute function public.member_payment_posts_dues()');
},180000);
afterAll(async()=>{await stopEmbeddedPostgres({pool,cluster,databaseDir});},180000);

async function fixtureMember({
  number='10001',social=70000,quoteSocial=social,tennis=12000,
  amount=quoteSocial+tennis,discount=0,credit=0,balance=82000,
  intent='22222222-2222-4222-8222-222222222222',
}={}){
  const member='11111111-1111-4111-8111-'+number.replace(/\D/g,'').padStart(12,'0').slice(-12);
  await query("insert into public.members(id,member_number,status,outstanding_balance,next_due_date) values($1,$2,'active',$3,'2026-12-10')",
    [member,number,balance]);
  await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')",
    [member,balance,'opening:'+number]);
  await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-12-10',82000,82000,70000)",
    [member]);
  await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,'2026-12-01','Cuota (SOCIO FAMILIAR)',$3),($4,$2,'2026-12-01','Cuota (ABONO TENIS)',$5)",
    ['social:'+number,number,social,'tenis:'+number,tennis]);
  const operator = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const q=quote(quoteSocial,tennis,0,credit);
  const meta={chargeScope:'social_tenis',combinedQuoteValidated:true,
    chargeBreakdown:q,socialAmount:q.socialAmount,tennisAmount:q.tennisAmount,
    discountAuthorization:discount?{approvedBy:operator,memberId:member,amount:discount}:undefined,
    discount,discountDetail:discount?'Bonificación documentada':undefined};
  await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,concept,currency,meta,created_by) values($1,$2,$3,'dues','pending',$4,'Cuota social y abono tenis','ARS',$5::jsonb,$6)",
    [intent,member,number,amount,JSON.stringify(meta),operator]);
  return {member,intent};
}

async function approve(intent,amount,provider){
  const r=await query("select public.apply_mp_approved_payment($1::uuid,$2::text,'approved',$3::numeric) as result",
    [intent,provider,amount]);
  return r.rows[0].result;
}

async function snapshot(member,intent){
  const r=await query([
    'select jsonb_build_object(',
    "'payments',(select count(*) from public.member_payments where member_id=$1),",
    "'balance',(select outstanding_balance from public.members where id=$1),",
    "'open',(select capital_open from public.member_dues_periods where member_id=$1 and due_on='2026-12-10'),",
    "'lines',(select jsonb_object_agg(case when type_label ilike '%TENIS%' then 'tenis' else 'social' end,pending)",
    ' from public.fee_ledger_lines where member_number=(select member_number from public.members where id=$1)),',
    "'imputations',(select coalesce(jsonb_agg(jsonb_build_object('capital',capital,'surcharge',surcharge)),'[]'::jsonb)",
    ' from public.dues_imputations where member_id=$1),',
    "'ledger',(select coalesce(sum(amount),0) from public.member_dues_entries where member_id=$1),",
    "'journal',(select coalesce(jsonb_agg(jsonb_build_object('code',a.code,'debit',l.debit,'credit',l.credit)",
    " order by l.line_order),'[]'::jsonb) from public.journal_entries e",
    ' join public.journal_lines l on l.journal_entry_id=e.id',
    ' join public.chart_of_accounts a on a.id=l.account_id where e.source_id=$2),',
    "'applied',(select applied_at is not null from public.mp_intents where id=$2),",
    "'audits',(select count(*) from public.audit_logs where entity_id=$2)",
    ') as report',
  ].join(' '),[member,intent]);
  return r.rows[0].report;
}

describe('Acreditación completa MP cuota + tenis, atómica',()=>{
  it('el gate sólo se abre con liquidador, trigger y cuenta deportiva listos', async()=>{
    const ready=await query('select public.mp_combined_reconciliation_ready() as ready');
    expect(ready.rows[0].ready).toBe(true);
    const grants=await query(`
      select has_function_privilege('anon','public.mp_combined_reconciliation_ready()','execute') as anon,
        has_function_privilege('authenticated','public.mp_combined_reconciliation_ready()','execute') as authenticated,
        has_function_privilege('service_role','public.mp_combined_reconciliation_ready()','execute') as service
    `);
    expect(grants.rows[0]).toEqual({anon:false,authenticated:false,service:true});
  });

  it('cobro 82k: un pago y un asiento, ambos saldos cancelados',async()=>{
    const x=await fixtureMember({});
    expect(await approve(x.intent,82000,'ficticio-approved-1')).toMatchObject({ok:true,applied:true});
    const s=await snapshot(x.member,x.intent);
    expect(s).toMatchObject({payments:1,balance:0,open:0,lines:{social:0,tenis:0},applied:true,audits:1});
    expect(s.journal).toEqual([
      {code:'1.1.08',debit:82000,credit:0},
      {code:'4.1.01',debit:0,credit:70000},
      {code:'4.1.07',debit:0,credit:12000},
    ]);
    expect(s.imputations).toEqual([{capital:82000,surcharge:0}]);
    expect(await approve(x.intent,82000,'ficticio-approved-1')).toMatchObject({ok:true,already:true});
    expect((await snapshot(x.member,x.intent)).payments).toBe(1);
  });

  it('pago parcial: tenis completo y el resto de cuota social queda abierto',async()=>{
    const x=await fixtureMember({number:'10002',quoteSocial:30000,
      amount:42000,intent:'33333333-3333-4333-8333-333333333333'});
    expect((await approve(x.intent,42000,'ficticio-approved-2')).applied).toBe(true);
    const s=await snapshot(x.member,x.intent);
    expect(s).toMatchObject({payments:1,balance:40000,open:40000,
      lines:{social:40000,tenis:0}});
    expect(s.journal.reduce((a,v)=>a+v.debit-v.credit,0)).toBe(0);
  });

  it('importe de proveedor incorrecto revierte todo, no deja pago ni asiento',async()=>{
    const x=await fixtureMember({number:'10003',intent:'44444444-4444-4444-8444-444444444444'});
    await expect(approve(x.intent,81000,'ficticio-approved-3')).rejects.toThrow(/importe acreditado/i);
    expect(await snapshot(x.member,x.intent)).toMatchObject({
      payments:0,balance:82000,open:82000,
      lines:{social:70000,tenis:12000},applied:false,
    });
  });

  it('si otra operación canceló un concepto, no duplica el cobro',async()=>{
    const x=await fixtureMember({number:'10004',intent:'55555555-5555-4555-8555-555555555555'});
    await query("update public.fee_ledger_lines set pending=0,collected=70000 where id='social:10004'");
    const provider = 'ficticio-approved-4';
    const results = await Promise.all([approve(x.intent,82000,provider), approve(x.intent,82000,provider)]);
    for (const result of results) expect(result).toMatchObject({reconciliationPending:true,applied:false});
    const held = await query('select * from public.mp_intents where id=$1',[x.intent]);
    expect(held.rows[0]).toMatchObject({status:'approved',provider_payment_id:provider,applied_at:null,
      meta:{reconciliationState:'pending',reconciliationReason:expect.stringMatching(/deuda.*cambió/i)}});
    // Tenis se procesa primero. El subbloque también debe deshacer esa aplicación.
    expect(await snapshot(x.member,x.intent)).toMatchObject({payments:0,applied:false,
      journal:[],imputations:[],balance:82000,lines:{social:0,tenis:12000},audits:1});
    await query("select public.apply_mp_approved_payment($1,$2,'pending',0)",[x.intent,provider]);
    const delayed = await query('select status,provider_payment_id from public.mp_intents where id=$1',[x.intent]);
    expect(delayed.rows[0]).toEqual({status:'approved',provider_payment_id:provider});
    await expect(approve(x.intent,82000,'another-payment')).rejects.toThrow(/otro pago aprobado/);
    const second=await fixtureMember({number:'10011',intent:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'});
    expect(await approve(second.intent,82000,provider)).toMatchObject({reason:'provider_payment_taken'});
  });

  it('el mismo identificador de MP no puede acreditar dos socios',async()=>{
    const first=await fixtureMember({number:'10007',
      intent:'88888888-8888-4888-8888-888888888888'});
    const second=await fixtureMember({number:'10008',
      intent:'99999999-9999-4999-8999-999999999999'});
    expect((await approve(first.intent,82000,'same-provider-1')).applied).toBe(true);
    expect(await approve(second.intent,82000,'same-provider-1')).toMatchObject({
      ok:true,already:true,reason:'provider_payment_taken',
    });
    expect(await snapshot(second.member,second.intent)).toMatchObject({
      payments:0,balance:82000,open:82000,applied:false,
    });
    expect((await snapshot(first.member,first.intent)).payments).toBe(1);
  });

  it('el RPC privado de aplicación no puede ejecutarse como socio/anon',async()=>{
    const p=await query(`
      select
        has_function_privilege('anon','app_private.apply_mp_combined_charge(uuid,text,numeric)','execute') as anon,
        has_function_privilege('authenticated','app_private.apply_mp_combined_charge(uuid,text,numeric)','execute') as authenticated,
        has_function_privilege('service_role','app_private.apply_mp_combined_charge(uuid,text,numeric)','execute') as service
    `);
    expect(p.rows[0]).toEqual({anon:false,authenticated:false,service:true});
  });

  it('descuento de cuota documentado, un único débito de MP',async()=>{
    const x=await fixtureMember({number:'10005',amount:77000,discount:5000,
      intent:'66666666-6666-4666-8666-666666666666'});
    await approve(x.intent,77000,'ficticio-approved-5');
    const s=await snapshot(x.member,x.intent);
    expect(s.balance).toBe(0);
    expect(s.journal.filter(v=>v.debit>0)).toEqual([
      {code:'1.1.08',debit:77000,credit:0},
      {code:'5.1.07',debit:5000,credit:0},
    ]);
  });

  it('un descuento sin autorización registrada deja el dinero recibido en conciliación',async()=>{
    const x=await fixtureMember({number:'10010',amount:77000,discount:5000,
      intent:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'});
    await query("update public.mp_intents set meta=meta-'discountAuthorization' where id=$1",[x.intent]);
    expect(await approve(x.intent,77000,'ficticio-sin-autorizacion')).toMatchObject({reconciliationPending:true,applied:false});
    expect(await snapshot(x.member,x.intent)).toMatchObject({payments:0,balance:82000,journal:[],audits:1});
  });

  it('saldo a favor real: no es una segunda entrada bancaria',async()=>{
    const x=await fixtureMember({number:'10006',amount:62000,credit:20000,balance:62000,
      intent:'77777777-7777-4777-8777-777777777777'});
    await approve(x.intent,62000,'ficticio-approved-6');
    const s=await snapshot(x.member,x.intent);
    expect(s.balance).toBe(0);
    expect(s.journal.filter(v=>v.debit>0)).toEqual([
      {code:'1.1.08',debit:62000,credit:0},
      {code:'2.1.08',debit:20000,credit:0},
    ]);
  });
});
