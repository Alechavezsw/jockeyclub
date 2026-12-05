// La orden de MP es ficticia. Las acreditaciones pasan por el mismo PostgreSQL descartable de la prueba de Tesorería.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createHmac } from 'node:crypto';
import pg from 'pg';

const [portText,intentId,mode]=process.argv.slice(2);
assert.match(portText,/^\d+$/);
const db=new pg.Pool({host:'127.0.0.1',port:Number(portText),database:'postgres',user:'postgres',password:'postgres'});
const orderId='ORD'+intentId.replaceAll('-','').toUpperCase(), payId='PAY'+intentId;
const fixtureSecret='prueba-descartable';
let handler;
registerHooks({resolve(specifier,context,next){
  if(specifier.startsWith('jsr:')) return {url:'data:text/javascript,export {}',shortCircuit:true};
  if(specifier.startsWith('npm:@supabase/supabase-js')) return {url:'data:text/javascript,export const createClient=()=>globalThis.fixtureAdmin',shortCircuit:true};
  if(specifier.endsWith('/mpReceiptJob.js')) return {url:'data:text/javascript,export const settleMpReceipt=async()=>({})',shortCircuit:true};
  return next(specifier,context);
}});
globalThis.Deno={env:{get:()=>fixtureSecret},serve:fn=>{handler=fn;}};
globalThis.fixtureAdmin={
  from(table){
    assert.equal(table,'mp_intents');
    let id,provider;
    return {
      select(){return this;},
      eq(key,value){if(key==='id')id=value;if(key==='provider_payment_id')provider=value;return this;},
      neq(){return this;},is(){return this;},order(){return this;},
      async limit(){return {data:(await db.query("select * from public.mp_intents where id=$1 and status='pending' and applied_at is null",[intentId])).rows};},
      async maybeSingle(){
        const result=provider ? await db.query('select id from public.mp_intents where provider_payment_id=$1 and id<>$2',[provider,intentId])
          : await db.query('select * from public.mp_intents where id=$1',[id]);
        return {data:result.rows[0]};
      },
    };
  },
  async rpc(name,args){
    assert.equal(name,'apply_mp_approved_payment');
    const result=await db.query('select public.apply_mp_approved_payment($1,$2,$3,$4) as r',
      [args.p_intent_id,args.p_provider_payment_id,args.p_status,args.p_paid_amount]);
    return {data:result.rows[0].r};
  },
};
const intent = (await db.query('select amount from public.mp_intents where id=$1',[intentId])).rows[0];
const approvedAmount = Number(intent.amount).toFixed(2);
const payment={id:payId,status:'processed',status_detail:'accredited',amount:approvedAmount,paid_amount:approvedAmount};
const order={id:orderId,type:'qr',external_reference:intentId,total_amount:approvedAmount,total_paid_amount:approvedAmount,
  currency:'ARS',status:'processed',status_detail:'accredited',transactions:{payments:[payment]}};
let remote=order;
globalThis.fetch=async url=>{
  assert.equal(String(url),'https://api.mercadopago.com/v1/orders/'+orderId);
  return Response.json(remote);
};
await import('../../../supabase/functions/mp-webhook/index.ts');
async function notification(){
  const ts=String(Math.floor(Date.now()/1000)), requestId='colonia-test';
  const signature=createHmac('sha256',fixtureSecret).update('id:'+orderId.toLowerCase()+';request-id:'+requestId+';ts:'+ts+';').digest('hex');
  const response=await handler(new Request('https://example.invalid/mp-webhook?data.id='+orderId,{method:'POST',
    headers:{'x-request-id':requestId,'x-signature':'ts='+ts+',v1='+signature},
    body:JSON.stringify({type:'order',action:'order.processed',data:{id:orderId}})}));
  assert.equal(response.status,200);
  return response.json();
}
async function repair(qrOrderIds){
  const response=await handler(new Request('https://example.invalid/mp-webhook',{method:'POST',
    headers:{Authorization:'Bearer '+fixtureSecret},body:JSON.stringify({repair:true,qrOrderIds})}));
  assert.equal(response.status,200);
  return (await response.json()).results[0];
}
try {
  await db.query('update public.mp_intents set preference_id=$2 where id=$1',[intentId,orderId]);
  for(const change of [
    {status:'created',status_detail:'created'}, {status:'refunded'}, {currency:'USD'},{currency:undefined},
    {total_paid_amount:'500000.00'}, {status_detail:'in_process'},
    {transactions:{payments:[{...payment,paid_amount:'500000.00'}]}},
    {total_paid_amount:undefined,transactions:{payments:[{...payment,paid_amount:undefined}]}},
    {transactions:{payments:[{...payment,status_detail:'pending'}]}},
    {transactions:{payments:[payment,payment]}},
  ]){
    remote={...order,...change};
    assert.notEqual((await notification()).applied,true);
    assert.equal((await db.query('select applied_at from public.mp_intents where id=$1',[intentId])).rows[0].applied_at,null);
  }
  remote={...order,external_reference:'otro-cobro'};
  assert.ok((await repair()).error);
  remote=order;
  const recovered=mode==='repair' ? await repair() : await notification();
  const repeated=await notification();
  assert.equal(recovered.applied,true,JSON.stringify(recovered));
  assert.equal(repeated.already,true);
  assert.equal((await repair([orderId])).already,true);
  process.stdout.write(JSON.stringify([recovered,repeated]));
} finally { await db.end(); }
