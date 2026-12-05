import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('jsr:')) return {url:'data:text/javascript,export {}',shortCircuit:true};
    if (specifier.startsWith('npm:')) return {url:'data:text/javascript,export const createClient=()=>globalThis.fixtureDb',shortCircuit:true};
    return next(specifier,context);
  },
});

const family=randomUUID(), enrollment=randomUUID(), amount=440000;
const quote={amount,items:[{student:'Alumna Uno',capital:390000},{student:'Alumno Dos',capital:50000}]};
const intents=new Map(), orders=new Map();
let existing=null;
let ticket=randomUUID(), stale=false, failOnce=true, handler, lastKey, staff=true;
globalThis.Deno={env:{get:key => key==='SITE_URL'?'https://example.invalid':'fixture'},serve:fn => { handler=fn; }};
globalThis.fixtureDb={
  auth:{getUser:async() => ({data:{user:{id:randomUUID()}}})},
  async rpc(name,params) {
    switch (name) {
      case 'has_staff_access': case 'has_capability': return {data:staff};
      case 'colonia_family_checkout':
        assert.equal(params.p_order,family);
        assert.equal(params.p_enrollment,enrollment);
        return {data:existing ? {existing, applied:false} : {ticket,stale,quote}};
      case 'colonia_store_family_qr': {
        const row=intents.get(params.p_intent);
        row.preference_id=params.p_provider_order;
        row.meta.qr_data=params.p_qr;
        return {};
      }
      case 'colonia_rotate_family_qr':
        assert.equal(ticket,params.p_ticket);
        intents.get(ticket).status='cancelled';
        ticket=randomUUID();
        return {data:ticket};
      case 'colonia_release_family_draft':
        return {error:[...intents.values()].some(row => row.status!=='cancelled') ? {message:'Orden activa'} : null};
      default: throw new Error(name);
    }
  },
  from(table) {
    let inserted, id;
    const read=async() => {
      if (table==='profiles') return {data:{}};
      if (table==='app_settings') return {data:{value:{enabled:true}}};
      assert.equal(table,'mp_intents');
      if (inserted) {
        if (intents.has(inserted.id)) return {error:{code:'23505'}};
        intents.set(inserted.id,inserted);
        return {data:inserted};
      }
      return {data:intents.get(id) || null};
    };
    return {select(){return this;},eq(key,value){if(key==='id') id=value;return this;},
      insert(row){inserted=row;return this;},single:read,maybeSingle:read};
  },
};

globalThis.fetch=async(url,options) => {
  const path=new URL(url).pathname;
  if(path==='/pos') return Response.json({results:[{id:'fixture-pos'}]});
  if(path==='/v1/orders' && options.method==='POST') {
    const body=JSON.parse(options.body), key=options.headers['X-Idempotency-Key'];
    assert.equal(key,body.external_reference);
    assert.equal(body.total_amount,'440000.00');
    assert.equal(body.items.length,1);
    if (!orders.has(key)) orders.set(key,{id:'order-'+key,external_reference:key,status:'created',type_response:{qr_data:'qr-'+key}});
    if(failOnce){ failOnce=false; lastKey=key; return Response.json({message:'Respuesta perdida'},{status:503}); }
    return Response.json(orders.get(key));
  }
  const order=[...orders.values()].find(row => path==='/v1/orders/'+row.id);
  assert.ok(order,path);
  return Response.json(order);
};
await import('../../../supabase/functions/mp-create/index.ts');
async function checkout(extra={}) {
  const response=await handler(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({
    kind:'colonia',channel:'onsite',enrollmentId:enrollment,coloniaFamilyId:family,coloniaScope:'todo',amount,...extra,
  })}));
  return {status:response.status,data:await response.json()};
}
assert.equal((await checkout({channel:'online'})).status,403);
staff=false;
assert.equal((await checkout()).status,403);
staff=true;
assert.equal(intents.size,0);
assert.ok((await checkout()).status>=500);
const recovered=await checkout();
assert.equal(recovered.data.qrData,'qr-'+lastKey,JSON.stringify(recovered));
assert.equal((await checkout()).data.qrData,recovered.data.qrData);
assert.equal(intents.size,1);
assert.equal(orders.size,1);
assert.equal((await checkout({releaseFamilyDraft:true})).status,409);
orders.get(ticket).status='processed';
assert.equal((await checkout()).data.awaitingConfirmation,true);
orders.get(ticket).status='expired';
const renewed=await checkout();
assert.equal(renewed.data.qrData,'qr-'+ticket);
assert.notEqual(renewed.data.id,lastKey);
assert.equal(orders.size,2);
stale=true;
assert.equal((await checkout()).status,409);
orders.get(ticket).status='canceled';
assert.deepEqual((await checkout({releaseFamilyDraft:true})).data,{released:true});
assert.equal(orders.size,2);

// El conflicto puede pertenecer a un pago anterior por otro importe.
existing=randomUUID();
intents.set(existing,{id:existing,kind:'colonia',status:'approved',amount:50000.75,applied_at:null,
  provider_payment_id:'MP-ANTERIOR',meta:{reconciliationState:'pending'}});
const received=await checkout();
assert.equal(received.status,200);
assert.equal(received.data.amount,50000.75);
assert.equal(received.data.providerPaymentId,'MP-ANTERIOR');
assert.equal(received.data.reconciliationPending,true);
assert.equal(received.data.relatedPayment,true);
assert.ok(!received.data.qrData && !received.data.initPoint);
assert.equal(orders.size,2);

const sameFamily = intents.get(existing);
sameFamily.meta = {coloniaFamilyId:family};
sameFamily.applied_at = '2026-12-05';
const posted = await checkout();
assert.equal(posted.data.appliedAt,sameFamily.applied_at);
assert.ok(!posted.data.relatedPayment);
assert.equal(orders.size,2);
