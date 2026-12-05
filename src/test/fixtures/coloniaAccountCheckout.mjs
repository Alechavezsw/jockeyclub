import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';

registerHooks({resolve(specifier,context,next) {
  if (specifier.startsWith('jsr:')) return {url:'data:text/javascript,export {}',shortCircuit:true};
  if (specifier.startsWith('npm:')) return {url:'data:text/javascript,export const createClient=()=>globalThis.fixtureDb',shortCircuit:true};
  return next(specifier,context);
}});
const member={id:randomUUID(),member_number:'PRUEBA',status:'active'}, enrollmentId=randomUUID();
const colony={enrollment:enrollmentId,scope:'todo',date:'2026-12-05',amount:50000,items:[{concept:'colonia_inscripcion',capital:50000,interest:0,month:'2026-12'}]};
const items=[{scope:'cuota_social',capital:70000,surcharge:0,dueOn:'2026-12-10'},
  {scope:'abono_tenis',capital:12000,surcharge:0,dueOn:'2026-12-10'}];
const intents=new Map();
let handler,allowed=true,hold=false,external=0,charge;
globalThis.Deno={env:{get:key=>key==='SITE_URL'?'https://example.invalid':'fixture'},serve:fn=>{handler=fn;}};
globalThis.fixtureDb={
  auth:{getUser:async()=>({data:{user:{id:randomUUID()}}})},
  async rpc(name,params) {
    switch(name) {
      case 'has_staff_access': case 'member_id_is_dues_exempt': return {data:false};
      case 'colonia_checkout_details':
        assert.equal(params.p_member_id,member.id);
        return allowed ? {data:{payer:member.id,quote:colony,held:hold?'retention':null}} : {error:{message:'Acceso denegado'}};
      case 'mp_cuenta_colonia_quote': return {data:{colonia:colony,student:'Alumno de prueba',periods:[],tennis:{months:[]}}};
      case 'mp_combined_reconciliation_ready': return {data:true};
      case 'cobro_period_surcharge_open': return {data:0};
      default: throw Error(name);
    }
  },
  from(table) {
    let insert,change,id,filterHeld=false;
    const read=async()=>{
      if(table==='app_settings')return {data:{value:{enabled:true}}};
      if(table==='members')return {data:member};
      if(table==='profiles')return {data:{}};
      if(table==='fee_ledger_lines')return {data:[
        {line_date:'2026-12-01',type_label:'SOCIO FAMILIAR',pending:70000},
        {line_date:'2026-12-01',type_label:'ABONO TENIS',pending:12000}]};
      assert.equal(table,'mp_intents');
      if(filterHeld)return {data:[]};
      if(insert){
        if(intents.has(insert.id))return {error:{code:'23505'}};
        intents.set(insert.id,insert);
        return {data:insert};
      }
      const row=intents.get(id);
      if(change && !row.preference_id)Object.assign(row,change);
      return {data:row};
    };
    return {select(){return this;},eq(k,v){if(k==='id')id=v;if(k==='meta->>reconciliationState')filterHeld=true;return this;},
      is(){return this;},gt(){return this;},limit(){return this;},insert(row){insert=row;return this;},
      update(row){change=row;return this;},maybeSingle:read,single:read,then(resolve,reject){return read().then(resolve,reject);}};
  },
};
globalThis.fetch=async(url,opts)=>{
  assert.ok(url.endsWith('/checkout/preferences'));
  external++;
  charge=JSON.parse(opts.body);
  assert.equal(opts.headers['X-Idempotency-Key'],charge.external_reference);
  return Response.json({id:'preferencia',init_point:'https://example.invalid/preferencia'});
};
await import('../../../supabase/functions/mp-create/index.ts');
async function checkout(extra={}) {
  const response=await handler(new Request('https://example.invalid',{method:'POST',body:JSON.stringify({
    kind:'dues',channel:'online',amount:132000,chargeScope:'cuenta_colonia',enrollmentId,
    chargeBreakdown:{items,coloniaAmount:50000},...extra,
  })}));
  return {status:response.status,body:await response.json()};
}
assert.equal((await checkout({amount:100000})).status,400);
allowed=false;
assert.equal((await checkout()).status,403);
allowed=true;hold=true;
assert.equal((await checkout()).status,409);
hold=false;
assert.equal(external,0);
const first=await checkout();
assert.equal(first.status,200,JSON.stringify(first));
assert.equal(first.body.initPoint,'https://example.invalid/preferencia');
assert.equal((await checkout()).body.id,first.body.id);
assert.equal(intents.size,1);
assert.equal(external,1);
assert.equal(charge.external_reference,first.body.id);
assert.deepEqual(charge.items,[{title:'Colonia de Verano · Cuota social · Abono tenis',quantity:1,unit_price:132000,currency_id:'ARS'}]);
