import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { randomUUID } from 'node:crypto';

registerHooks({resolve(specifier,context,next) {
  if (specifier.startsWith('jsr:')) return {url:'data:text/javascript,export {}',shortCircuit:true};
  if (specifier.startsWith('npm:')) return {url:'data:text/javascript,export const createClient=()=>globalThis.fixtureDb',shortCircuit:true};
  return next(specifier,context);
}});
const member={id:randomUUID(),member_number:'987001',status:'active'}, enrollmentId=randomUUID();
const colony={enrollment:enrollmentId,scope:'todo',date:'2026-12-05',amount:50000,items:[{concept:'colonia_inscripcion',capital:50000,interest:0,month:'2026-12'}]};
const items=[{scope:'cuota_social',capital:70000,surcharge:0,dueOn:'2026-12-10'},
  {scope:'abono_tenis',capital:12000,surcharge:0,dueOn:'2026-12-10'}];
const sibling=randomUUID(), ids=[enrollmentId,sibling].sort();
const intents=new Map(), orders=new Map(), tickets=new Map();
const reservationId=randomUUID();
const bookingQuote={reservationId,settleBalance:true,facilityId:'salon',date:'2026-12-20',time:'18:00',estimatedPrice:60000,chargedPrice:30000,amount:30000};
let slotOccupied=false, receiveDuringPreference=false;
let settleOrder = null, passPaidInCash = false;
let staff=false, mayCollect=true, delegated=true, loseResponse=false;
let handler,allowed=true,hold=false,external=0,charge,blockedSocial=false;
globalThis.Deno={env:{get:key=>key==='SITE_URL'?'https://example.invalid':'fixture'},serve:fn=>{handler=fn;}};
globalThis.fixtureDb={
  auth:{getUser:async()=>({data:{user:{id:randomUUID()}}})},
  async rpc(name,params) {
    switch(name) {
      case 'has_staff_access': return {data:staff};
      case 'has_capability': return {data:mayCollect};
      case 'member_id_is_dues_exempt': return {data:false};
      case 'mp_reservation_deposit_quote':
        assert.equal(params.p_member,member.id);
        return slotOccupied ? {error:{message:'El turno se superpone'}} :
          {data:{facilityId:'salon',facilityName:'Salón',date:'2026-12-20',time:'18:00',endTime:'22:00',status:'pending',estimatedPrice:60000,depositAmount:30000}};
      case 'mp_reservation_balance_quote':
        assert.equal(params.p_member,member.id);
        return params.p_reservation===reservationId ? {data:bookingQuote} : {error:{message:'Reserva ajena'}};
      case 'mp_pool_checkout_quote':
      case 'mp_pool_account_quote': {
        if (passPaidInCash) return {error:{code:"JC001",message:"El pase ya está cobrado"}};
        assert.deepEqual(params.p_numbers,[...params.p_numbers].sort());
        if (params.p_numbers.some(n => !['987001','987002'].includes(n))) return {error:{code:'JC001',message:'Beneficiario fuera del hogar'}};
        const pool={payer:member.id,people:params.p_numbers.map(number=>({number,amount:90000})),amount:90000*params.p_numbers.length};
        return {data:name==='mp_pool_account_quote' ? {pool,periods:[],tennis:{months:[]}} : pool};
      }
      case 'mp_colonia_account_students':
        return {data:{students:(delegated?ids:[ids[0]]).map(id=>({id}))}};
      case 'mp_cuenta_colonia_group_quote': {
        const selected=params.p_enrollments;
        assert.deepEqual(selected,[...selected].sort());
        return {data:{colonia:{...colony,enrollment:selected[0],amount:50000*selected.length},
          pupils:selected.map(id=>({colonia:{...colony,enrollment:id}})),periods:[],tennis:{months:[]}}};
      }
      case 'mp_colonia_desk_ticket':
        if(params.p_previous) assert.equal(orders.get(params.p_previous).id,params.p_provider_order);
        if(!tickets.has(params.p_key) || tickets.get(params.p_key)===params.p_previous) tickets.set(params.p_key,randomUUID());
        return {data:tickets.get(params.p_key)};
      case 'colonia_store_family_qr': {
        const row=intents.get(params.p_intent);
        row.preference_id=params.p_provider_order;
        row.meta.qr_data=params.p_qr;
        return {};
      }
      case 'colonia_checkout_details':
        assert.equal(params.p_member_id,member.id);
        return allowed ? {data:{payer:member.id,quote:colony,held:hold?'retention':null}} : {error:{message:'Acceso denegado'}};
      case 'mp_cuenta_colonia_quote': return {data:{colonia:colony,student:'Alumno de prueba',periods:[],tennis:{months:[]}}};
      case 'mp_combined_reconciliation_ready': return {data:true};
      case 'assert_social_recovery_checkout':
        assert.equal(params.p_member_id,member.id);
        assert.ok(Array.isArray(params.p_items) && params.p_items.every(item=>item.scope==='cuota_social'));
        return blockedSocial ? {error:{code:'P0001',message:'Período social en recuperación'}} : {data:null};
      case 'cobro_period_surcharge_open': return {data:0};
      default: throw Error(name);
    }
  },
  from(table) {
    let insert,change,id,filterHeld=false;
    const read=async()=>{
      if(table==='app_settings')return {data:{value:{enabled:true}}};
      if(table==='reservations')return {data:slotOccupied?[{id:reservationId}]:[]};
      if(table==='members')return {data:member};
      if(table==='profiles')return {data:{}};
      if(table==='fee_ledger_lines')return {data:[
        {line_date:'2026-12-01',type_label:'SOCIO FAMILIAR',pending:70000},
        {line_date:'2026-12-01',type_label:'ABONO TENIS',pending:12000}]};
      assert.equal(table,'mp_intents');
      if(filterHeld)return {data:[]};
      if(insert){
        insert.id ??= randomUUID();
        if(intents.has(insert.id))return {error:{code:'23505'}};
        intents.set(insert.id,insert);
        return {data:insert};
      }
      const row=intents.get(id);
      if(change && !row.preference_id)Object.assign(row,change);
      return {data:row};
    };
    return {select(){return this;},eq(k,v){if(k==='id')id=v;if(k==='meta->>reconciliationState')filterHeld=true;return this;},
      neq(){return this;},is(){return this;},gt(){return this;},limit(){return this;},insert(row){insert=row;return this;},
      update(row){change=row;return this;},maybeSingle:read,single:read,then(resolve,reject){return read().then(resolve,reject);}};
  },
};
globalThis.fetch=async(url,opts)=>{
  const path=new URL(url).pathname;
  if(path==='/pos') return Response.json({results:[{id:'fixture-pos'}]});
  if(path==='/v1/orders') {
    const row=JSON.parse(opts.body), key=opts.headers['X-Idempotency-Key'];
    assert.equal(key,row.external_reference);
    assert.equal(row.total_amount,Number(intents.get(key).amount).toFixed(2));
    if(!orders.has(key)) orders.set(key,{id:'order-'+key,external_reference:key,status:'created',type_response:{qr_data:'qr-'+key}});
    if (settleOrder) settleOrder(intents.get(key));
    if(loseResponse){loseResponse=false;return Response.json({message:'Respuesta perdida'},{status:503});}
    return Response.json(orders.get(key));
  }
  if(path.startsWith('/v1/orders/')) {
    const order = [...orders.values()].find(row => path === '/v1/orders/'+row.id);
    if (settleOrder) settleOrder(intents.get(order.external_reference));
    return Response.json(order);
  }
  assert.ok(url.endsWith('/checkout/preferences'));
  external++;
  charge=JSON.parse(opts.body);
  if (receiveDuringPreference) {
    const row=intents.get(charge.external_reference);
    Object.assign(row,{status:'approved',provider_payment_id:'MP-RESERVA',applied_at:'2026-12-05T12:00:00Z'});
    row.meta.reservation_id=reservationId;
  }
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
blockedSocial=true;
const rejectedRecovery=await checkout();
assert.equal(rejectedRecovery.status,409,JSON.stringify(rejectedRecovery));
assert.equal(external,0);
assert.equal(intents.size,0);
blockedSocial=false;
const first=await checkout();
assert.equal(first.status,200,JSON.stringify(first));
assert.equal(first.body.initPoint,'https://example.invalid/preferencia');
assert.equal((await checkout()).body.id,first.body.id);
assert.equal(intents.size,1);
assert.equal(external,1);
assert.equal(charge.external_reference,first.body.id);
assert.deepEqual(charge.items,[{title:'Colonia de Verano · Cuota social · Abono tenis',quantity:1,unit_price:132000,currency_id:'ARS'}]);

const family={amount:182000,enrollmentIds:ids,enrollmentId:ids[1],chargeBreakdown:{items,coloniaAmount:100000}};
const desk={...family,channel:'onsite',memberNumber:member.member_number};
assert.equal((await checkout({...family,enrollmentIds:[sibling,sibling]})).status,400);
assert.equal((await checkout(desk)).status,403);
staff=true;mayCollect=false;
assert.equal((await checkout(desk)).status,403);
mayCollect=true;delegated=false;
assert.equal((await checkout(desk)).status,403);
delegated=true;
assert.equal((await checkout({...desk,amount:132000,chargeBreakdown:{items,coloniaAmount:50000}})).status,409);
const portalGroup=await checkout(family);
assert.equal(portalGroup.status,200,JSON.stringify(portalGroup));
assert.equal(orders.size,0);
loseResponse=true;
assert.ok((await checkout(desk)).status>=500);
const recovered=await checkout({...desk,enrollmentId:ids[0],enrollmentIds:[...ids].reverse()});
assert.equal(recovered.status,200,JSON.stringify(recovered));
assert.equal(recovered.body.qrData,'qr-'+recovered.body.id);
assert.notEqual(recovered.body.id,portalGroup.body.id);
assert.equal(orders.size,1);
const active=await checkout(desk);
assert.equal(active.body.qrData,recovered.body.qrData);
const order=orders.get(active.body.id);
order.status='processed';
assert.equal((await checkout(desk)).body.awaitingConfirmation,true);
order.status='expired';
const renewed=await checkout(desk);
assert.equal(renewed.body.qrData,'qr-'+renewed.body.id);
assert.notEqual(renewed.body.id,active.body.id);
assert.equal(orders.size,2);


const poolSelection={enrollmentId:null,chargeScope:'cuenta_pileta',channel:'onsite',memberNumber:member.member_number,
  poolNumbers:['987002','987001'],amount:262000,chargeBreakdown:{items,poolAmount:180000}};
mayCollect=false;
assert.equal((await checkout(poolSelection)).status,403);
mayCollect=true;
const before=orders.size;
assert.equal((await checkout({...poolSelection,poolNumbers:['987001','999999']})).status,409);
assert.equal((await checkout({...poolSelection,amount:172000,chargeBreakdown:{items,poolAmount:90000}})).status,409);
assert.equal(orders.size,before);
const poolQr=await checkout(poolSelection);
assert.equal(poolQr.status,200,JSON.stringify(poolQr));
assert.equal((await checkout({...poolSelection,poolNumbers:[...poolSelection.poolNumbers].reverse()})).body.id,poolQr.body.id);
assert.equal(orders.size,before+1);
assert.deepEqual(intents.get(poolQr.body.id).meta.poolNumbers,['987001','987002']);
const poolOnly={...poolSelection,kind:'pool',chargeScope:null,chargeBreakdown:null,amount:180000};
settleOrder = () => { passPaidInCash = true; };
const taken = await checkout(poolSelection);
assert.equal(taken.status,409);
assert.equal(taken.body.qrData,undefined);
passPaidInCash = false;
settleOrder = row => Object.assign(row, {status:'approved',applied_at:'2026-12-05T12:00:00Z',provider_payment_id:'MP-PASE'});
const posted = await checkout(poolOnly);
assert.equal(posted.status,200);
assert.equal(posted.body.qrData,null);
assert.equal(posted.body.providerPaymentId,'MP-PASE');
assert.ok(posted.body.appliedAt);
settleOrder = row => { row.status='approved'; row.meta.reconciliationState='pending'; };
const heldQr = await checkout(poolSelection);
assert.equal(heldQr.body.qrData,null);
assert.equal(heldQr.body.reconciliationPending,true);
settleOrder = null;
staff=false;
const online=await checkout({...poolSelection,channel:'online'});
assert.equal(online.status,200,JSON.stringify(online));
assert.equal(charge.items[0].unit_price,262000);
assert.notEqual(online.body.id,poolQr.body.id);


staff=false;
const saldo={kind:'booking',chargeScope:null,enrollmentId:null,chargeBreakdown:null,amount:30000,
  booking:{reservationId,settleBalance:true,estimatedPrice:1,facilityId:'ignorado'}};
const initialCount=external;
assert.equal((await checkout({...saldo,amount:29999})).status,409);
assert.equal((await checkout({...saldo,booking:{reservationId:randomUUID(),settleBalance:true}})).status,409);
assert.equal((await checkout({...saldo,booking:{reservationId,settleBalance:false}})).status,400);
assert.equal((await checkout({...saldo,booking:null,concept:'Resto reserva'})).status,400);
slotOccupied=true;
assert.equal((await checkout({...saldo,booking:{facilityId:'salon',date:'2026-12-20',time:'18:00',depositAmount:30000,estimatedPrice:60000}})).status,409);
assert.equal(external,initialCount);
const balance=await checkout(saldo);
assert.equal(balance.status,200,JSON.stringify(balance));
assert.deepEqual(intents.get(balance.body.id).meta.booking,bookingQuote);
assert.equal((await checkout(saldo)).body.id,balance.body.id);
assert.equal(external,initialCount+1);

slotOccupied=false;
const turno={requestId:randomUUID(),facilityId:'salon',date:'2026-12-20',time:'18:00',estimatedPrice:60000,depositAmount:30000};
const pre=external;
assert.equal((await checkout({...saldo,booking:{...turno,estimatedPrice:55000}})).status,409);
assert.equal(external,pre);
const sena=await checkout({...saldo,booking:turno});
assert.equal(sena.status,200,JSON.stringify(sena));
assert.equal(intents.get(sena.body.id).meta.booking.status,'pending');
assert.equal((await checkout({...saldo,booking:turno})).body.id,sena.body.id);
staff=true;
const mostrador={...saldo,memberNumber:member.member_number,channel:'onsite',amount:60000,booking:{...turno,payFull:true}};
mayCollect=false;
assert.equal((await checkout(mostrador)).status,403);
mayCollect=true;
const completa=await checkout(mostrador);
assert.equal(completa.status,200,JSON.stringify(completa));
assert.equal(intents.get(completa.body.id).meta.booking.payFull,true);

staff=false;
receiveDuringPreference=true;
const acreditada=await checkout({...saldo,booking:{...turno,requestId:randomUUID()}});
assert.equal(acreditada.status,200);
assert.equal(acreditada.body.reservationId,reservationId);
assert.equal(acreditada.body.providerPaymentId,'MP-RESERVA');
assert.equal(acreditada.body.initPoint,null);

hold=true;
const callsBefore=external;
const consulta={kind:'colonia',chargeScope:null,chargeBreakdown:null,amount:50000,enrollmentId};
assert.equal((await checkout(consulta)).status,503);
intents.set('retention',{id:'retention',kind:'dues',amount:132000,status:'approved',applied_at:null,
  provider_payment_id:'MP-COLONIA',meta:{reconciliationState:'pending'}});
const retenido=await checkout(consulta);
assert.equal(retenido.status,200);
assert.equal(retenido.body.amount,132000);
assert.equal(retenido.body.providerPaymentId,'MP-COLONIA');
assert.equal(retenido.body.relatedPayment,true);
assert.equal(external,callsBefore);
