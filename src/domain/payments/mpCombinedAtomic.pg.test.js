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

import { normalizeMpCombinedCharge } from '../../../supabase/functions/_shared/mpCombinedCharge.js';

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
  const desk = readFileSync(join(root,'supabase/migrations/20261206132549_caja_imputacion_por_concepto.sql'),'utf8');
  await query(desk.slice(0,desk.indexOf('do $migration$')));
  await query("create function public.dues_method_skips_surcharge(text) returns boolean language sql as $$select false$$; create function public.cobro_period_surcharge_open(uuid,date,numeric,numeric,date) returns numeric language sql as $$select round(least($3,$4)*0.1,2)$$");
  const migrations = name => readFileSync(join(root,'supabase/migrations',name+'.sql'),'utf8');
  await query("create schema auth; create function auth.uid() returns uuid language sql as $$select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$; create function public.has_capability(text) returns boolean language sql as $$ select current_setting('test.sin_permiso',true) is distinct from 'on' $$; create function public.user_has_role(text) returns boolean language sql as $$ select false $$");
  await query("alter table public.journal_entries add reference text, add created_by uuid, add posted_by uuid; alter table public.audit_logs add actor_id uuid; insert into public.chart_of_accounts(code,name) values ('1.1.01','Caja General')");
  const pos = migrations('20261121180000_pos_financing_server_authority');
  await query(pos.slice(pos.indexOf('create or replace function public.coa_id_by_name'),pos.indexOf('grant execute on function public.post_cuotas_journal_for_payment')));
  const reverse = migrations('20261113170000_revert_dues_payment_full');
  await query(reverse.slice(reverse.indexOf('create or replace function public.revert_dues_payment')));
  await query(desk.slice(desk.indexOf('create function app_private.caja_asiento_conceptos'),desk.indexOf('do $migration$',desk.indexOf('create function app_private.caja_asiento_conceptos'))));
  await query(desk.slice(desk.indexOf('create function app_private.caja_revertir_conceptos')));
  expect((await query('select public.mp_combined_reconciliation_ready() as ready')).rows[0].ready).toBe(false);
  await query(applyFn);
  await query("create function app_private.puede_consultar_conciliacion() returns boolean language sql as $$ select current_setting('test.contaduria',true)='on' $$");
  await query(migrations('20261206162046_conciliacion_anulacion_mercado_pago'));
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

const tennisItem = (capital) => ({scope:'abono_tenis',dueOn:'2026-12-10',capital,surcharge:0});
async function fixtureTennis({number,social=0,amount=12000,period=null,balance=social+12000,prepare}) {
  const intent='cccccccc-cccc-4ccc-8ccc-'+number.padStart(12,'0');
  const {member}=await fixtureMember({number,intent,social,amount,balance});
  if (period === null) await query('delete from public.member_dues_periods where member_id=$1',[member]);
  else await query('update public.member_dues_periods set capital=$2,capital_open=$2,late_base=$3 where member_id=$1',[member,period,social]);
  if (prepare) await prepare(member);
  const chargeScope='abono_tenis';
  const items=[tennisItem(amount)];
  const chargeBreakdown=normalizeMpCombinedCharge({items},{chargeScope,amount});
  const {rows}=await query('select public.mp_tennis_checkout_quote($1,$2::jsonb) as quote',[member,JSON.stringify(items)]);
  const meta={chargeScope,chargeBreakdown,combinedQuoteValidated:true,socialAmount:0,tennisAmount:amount,tennisLedgerQuote:rows[0].quote};
  await query("update public.mp_intents set concept='Abono tenis · 2026-12',meta=$2::jsonb where id=$1",[intent,JSON.stringify(meta)]);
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

  it.each([
    ['20001', 70000, 82000, 12000, 70000],
    ['20002', 70000, 70000, 12000, 70000],
    ['20003', 0, null, 12000, null],
    ['20004', 0, 12000, 5000, 7000],
  ])('acredita únicamente el abono en la ficha %s', async (number, social, period, amount, expectedOpen) => {
    const { member, intent } = await fixtureTennis({ number, social, period, amount });
    const provider = 'tenis-' + number;
    const results = await Promise.all([approve(intent, amount, provider), approve(intent, amount, provider)]);
    expect(results.filter((r) => r.applied === true)).toHaveLength(1);
    expect(await snapshot(member, intent)).toMatchObject({
      applied:true, payments:1, audits:1, imputations:[], balance:social + 12000 - amount,
      open:expectedOpen, lines:{social, tenis:12000-amount},
      journal:[{code:'1.1.08',debit:amount,credit:0},{code:'4.1.07',debit:0,credit:amount}],
    });
    const details=(await query(`select p.meta as payment,p.period_label,to_char(m.next_due_date,'YYYY-MM-DD') as due,
      m.meta as member,(select sum(e.amount) from public.member_dues_entries e where e.member_id=m.id
      and e.charge_scope='abono_tenis')::float as sports
      from public.member_payments p join public.members m on m.id=p.member_id where p.member_id=$1`,[member])).rows[0];
    expect(details).toMatchObject({payment:{chargeScope:'abono_tenis',addonPeriodDueOns:['2026-12-10']},
      period_label:'12/2026', due:'2026-12-10', sports:-amount});
    expect(details.payment).not.toHaveProperty('periodDueOns');
    expect(details.member).not.toHaveProperty('lastPaymentDate');
  });

  it('conserva el crédito social documentado de un socio exento que debe tenis', async () => {
    const {member,intent}=await fixtureTennis({number:'20005',social:0,period:null,prepare:async (member)=>{
      await query("update public.member_dues_entries set charge_scope='abono_tenis' where member_id=$1",[member]);
      await query("insert into public.member_dues_entries(member_id,amount,kind,charge_scope) values($1,-17000,'opening','cuota_social')",[member]);
      await query("update public.members set meta=meta||jsonb_build_object('syntheticDuesExempt',true) where id=$1",[member]);
    }});
    expect(await approve(intent,12000,'tenis-credito')).toMatchObject({applied:true});
    expect(await snapshot(member,intent)).toMatchObject({balance:-17000,payments:1,imputations:[],lines:{tenis:0}});
  });

  it('un saldo de ficha cero y un abono sin respaldo no habilitan un QR', async () => {
    await expect(fixtureTennis({number:'20006',social:0,period:null,balance:0})).rejects.toThrow(/conciliar/);
  });

  it('un aprobado con tenis parcialmente cobrado por Caja queda en conciliación una vez', async () => {
    const {member,intent}=await fixtureTennis({number:'20007',social:0,period:null,amount:5000});
    await query("update public.fee_ledger_lines set pending=11000,collected=1000 where id='tenis:20007'");
    for (const result of await Promise.all([approve(intent,5000,'tenis-modificado'),approve(intent,5000,'tenis-modificado')])) {
      expect(result).toMatchObject({reconciliationPending:true,applied:false});
    }
    expect(await snapshot(member,intent)).toMatchObject({balance:12000,payments:0,audits:1,journal:[],imputations:[]});
  });

  it('permite cotizar al servicio con los permisos reales, sin abrir el esquema privado', async () => {
    const {member}=await fixtureTennis({number:'20008',social:0,period:null});
    const client=await pool.connect();
    try {
      await client.query('begin');
      await client.query('revoke usage on schema app_private from service_role');
      await client.query('grant select on public.chart_of_accounts,public.member_dues_entries,public.member_dues_periods,public.fee_ledger_lines,public.members to service_role');
      await client.query('set local role service_role');
      const rows=await client.query('select public.mp_tennis_checkout_quote($1,$2::jsonb) as quote',[member,JSON.stringify([tennisItem(12000)])]);
      expect(rows.rows[0].quote.months[0]).toMatchObject({pending:12000,includedDueOn:null});
    } finally {
      await client.query('rollback');
      client.release();
    }
    const grant=await query("select has_function_privilege('authenticated','public.mp_tennis_checkout_quote(uuid,jsonb)','execute') as member");
    expect(grant.rows[0].member).toBe(false);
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

it('Caja imputa noviembre social y diciembre tenis aunque el abono solo esté en el auxiliar', async () => {
  const number='92145';
  const { rows:[{ id }] }=await query("insert into public.members(id,member_number,outstanding_balance) values(gen_random_uuid(),$1,164000) returning id",[number]);
  await query("insert into public.member_dues_entries(member_id,amount,kind,source) values($1,164000,'opening','opening:desk')",[id]);
  await query("insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base) values($1,'2026-11-10',82000,82000,70000),($1,'2026-12-10',70000,70000,0)",[id]);
  for (const month of ['11','12']) {
    await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,pending) values($1,$2,$3,'Cuota social',70000),($4,$2,$3,'Abono tenis',12000)",['desk-social'+month,number,'2026-'+month+'-01','desk-tenis'+month]);
  }
  const form={socialAmount:77000,tennisAmount:12000,dueOns:['2026-11-10'],tennisPeriodDueOns:['2026-12-10']};
  const receipt=(await query("insert into public.member_payments(member_id,amount,paid_at,method,concept,meta,idempotency_key) values($1,89000,'2026-12-05','efectivo','Cuota social y tenis',jsonb_build_object('chargeScope','all'),'cobro:desk') returning id",[id])).rows[0];
  const post = data => query('select app_private.caja_aplicar_conceptos(p,$2,164000) r from public.member_payments p where id=$1',[receipt.id,data]);
  await expect(post({...form,tennisPeriodDueOns:['2026-10-10']})).rejects.toThrow(/saldo/);
  const result=(await post(form)).rows[0].r;
  expect(result.outstandingBalance).toBe(82000);
  expect(result.imputations).toMatchObject([{dueOn:'2026-11-10',capital:70000,surcharge:7000}]);
  expect((await query('select id,pending::int n from public.fee_ledger_lines where member_number=$1 order by id',[number])).rows.map(r=>r.n)).toEqual([0,70000,12000,0]);
  expect((await query('select capital_open::int n from public.member_dues_periods where member_id=$1 order by due_on',[id])).rows.map(r=>r.n)).toEqual([12000,70000]);
  await expect(query("select app_private.caja_asiento_conceptos(jsonb_populate_record(p,jsonb_build_object('method','tarjeta')),$2) from public.member_payments p where id=$1",[receipt.id,form]))
    .rejects.toThrow(/operación POS con cupón/);
  const entry = (await query('select app_private.caja_asiento_conceptos(p,$2) j from public.member_payments p where id=$1',[receipt.id,form])).rows[0].j.entry;
  expect(entry.status).toBe('posted');
  const byAccount = async key => (await query('select code,debit::int,credit::int from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id where l.journal_entry_id=$1 order by code',[key])).rows;
  expect(await byAccount(entry.id)).toEqual([{code:'1.1.01',debit:89000,credit:0},{code:'4.1.01',debit:0,credit:77000},{code:'4.1.07',debit:0,credit:12000}]);
  const manual = await query("select public.solicitar_anulacion_cobros(array[$1::uuid],'Anulación sintética') as r",[receipt.id]);
  expect(manual.rows[0].r).toEqual({status:'voided',balances:{[receipt.id]:164000}});
  expect((await query('select outstanding_balance::int n from public.members where id=$1',[id])).rows[0].n).toBe(164000);
  expect((await query('select id,pending::int n from public.fee_ledger_lines where member_number=$1 order by id',[number])).rows.map(r=>r.n)).toEqual([70000,70000,12000,12000]);
  const inverse=(await query("select id from public.journal_entries where source_id=$1 and source_module='anulacion_cuotas'",[receipt.id])).rows[0].id;
  expect(await byAccount(inverse)).toEqual([{code:'1.1.01',credit:89000,debit:0},{code:'4.1.01',credit:0,debit:77000},{code:'4.1.07',credit:0,debit:12000}]);
  await expect(query("select public.revert_dues_payment($1,'Segundo intento')",[receipt.id])).rejects.toThrow(/anulado/);

});

it('dos solicitudes simultáneas conservan el pago MP, dejan una revisión y protegen también al cliente anterior', async () => {
  const {member,intent} = await fixtureMember({number:'93234',intent:'11112222-3333-4444-8555-666677778888'});
  await approve(intent,82000,'mp-sintetico-anulacion');
  const {rows:[{id}]} = await query('select id from public.member_payments where member_id=$1',[member]);
  const before = await snapshot(member,intent);
  const pedir = () => query("select public.solicitar_anulacion_cobros(array[$1::uuid],'Pedido de prueba') as r",[id]);
  const results = await Promise.all([pedir(),pedir()]);
  expect(results.map(x=>x.rows[0].r)).toEqual(Array(2).fill({status:'pending_review',count:1}));
  await expect(query("select public.revert_dues_payment($1,'Anulación antigua')",[id])).rejects.toThrow(/conciliación/i);
  expect(await snapshot(member,intent)).toEqual(before);
  expect((await query("select meta->>'status' as estado from public.member_payments where id=$1",[id])).rows[0].estado).toBe('paid');
  expect((await query('select count(*)::int n from public.mp_dues_void_reviews where payment_id=$1 and intent_id=$2',[id,intent])).rows[0].n).toBe(1);
  expect((await approve(intent,82000,'mp-sintetico-anulacion')).already).toBe(true);
  const mixed = await query("insert into public.member_payments(member_id,amount,paid_at,method,concept,meta,idempotency_key) values($1,12000,'2026-12-05','efectivo','Abono tenis', '{}','cobro:manual-mixto') returning id",[member]);
  const other = mixed.rows[0].id;
  expect((await query("select public.solicitar_anulacion_cobros($1,'Revisión del lote') r",[[other,id]])).rows[0].r.status).toBe('pending_review');
  expect((await query("select meta->>'status' estado from public.member_payments where id=$1",[other])).rows[0].estado).not.toBe('void');
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query("set local test.sin_permiso='on'");
    await expect(client.query("select public.solicitar_anulacion_cobros(array[$1::uuid],'Sin autorización')",[id])).rejects.toMatchObject({code:'42501'});
    await client.query('rollback');
    await client.query('begin');
    await client.query('set local role authenticated');
    expect((await client.query('select payment_id from public.mp_dues_void_reviews')).rows).toEqual([]);
    await client.query("set local test.contaduria='on'");
    expect((await client.query('select reason from public.mp_dues_void_reviews where payment_id=$1',[id])).rows).toEqual([{reason:'Pedido de prueba'}]);
    await expect(client.query('delete from public.mp_dues_void_reviews where payment_id=$1',[id])).rejects.toMatchObject({code:'42501'});
  } finally {
    await client.query('rollback');
    client.release();
  }
});
