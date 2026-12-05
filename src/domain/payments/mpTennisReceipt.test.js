import { expect, it, vi } from 'vitest';
import { deliverMpReceipt } from '../../../supabase/functions/_shared/mpReceiptDelivery.ts';
import { normalizeMpCombinedCharge } from '../../../supabase/functions/_shared/mpCombinedCharge.js';

it.each([false,true])('entrega un solo comprobante de tenis a un socio exento, con Colonia %s', async (colonia) => {
  const chargeScope = colonia ? 'cuenta_colonia' : 'abono_tenis';
  const amount = colonia ? 62000 : 12000;
  const chargeBreakdown = normalizeMpCombinedCharge({ coloniaAmount:colonia ? 50000 : undefined, items: [
    { scope: 'abono_tenis', dueOn: '2026-11-10', capital: 5000 },
    { scope: 'abono_tenis', dueOn: '2026-12-10', capital: 7000 },
  ] }, { chargeScope, amount });
  const intent = {
    id:'fixture-mp', member_id:'fixture-id', member_number:'TEST', kind:'dues',
    status:'approved', amount, concept:'Abono tenis · 2026-12', applied_at:'2026-12-05',
    meta:{chargeScope, chargeBreakdown, socialAmount:0,combinedQuoteValidated:true,...(colonia ? {
      enrollmentId:'alumno',accountColoniaProof:{student:'Prueba Dos',colonia:{enrollment:'alumno',amount:50000,
        items:[{concept:'colonia_inscripcion',month:'2026-12',capital:50000,interest:0}]}}
    } : {})},
  };
  const payment = {amount, paid_at:'2026-12-05', receipt_number:'MP-TEST', period_label:'11/2026, 12/2026',
    concept:intent.concept, meta:{mp_intent_id:intent.id}};
  const messages = [];
  const upload = vi.fn(async () => ({}));
  const admin = {
    rpc: vi.fn(async () => ({data:true})),
    storage:{from:()=>({upload})},
    from(table) {
      return {
        select(){return this;}, eq(){return this;}, order(){return this;},
        limit(){return this;},
        maybeSingle:async () => ({data:table==='mp_intents' ? intent : table==='member_payments' ? payment : {member_number:'TEST'}}),
        insert(message){messages.push(message);return this;},
        single:async () => ({data:{id:'msg-'+messages.length}}),
        update({meta}){intent.meta=meta;return this;},
      };
    },
  };
  const result = await deliverMpReceipt(admin,intent.id,{emailId:'no-email'});
  expect(result).toMatchObject({ok:true,receiptNumber:'MP-TEST'});
  expect(admin.rpc).not.toHaveBeenCalled();
  expect(upload).toHaveBeenCalledTimes(1);
  const pdf = new TextDecoder().decode(upload.mock.calls[0][1]);
  const xref = Number(pdf.match(/startxref\s+(\d+)/)[1]);
  expect(new TextDecoder().decode(upload.mock.calls[0][1].slice(xref, xref + 4))).toBe('xref');
  expect(pdf).toMatch(/Abono tenis:.*12.000/);
  expect(pdf).toMatch(/11\/2026.*5.000/);
  expect(pdf).toMatch(/12\/2026.*7.000/);
  expect(pdf).not.toMatch(/Cuota social/i);
  expect(messages).toHaveLength(2);
  expect(messages[0].body).toMatch(/Abono tenis:.*12.000/);
  if (colonia) {
    expect(pdf).toMatch(/Prueba Dos.*Inscripcion.*50.000/);
    expect(messages[0].body).toMatch(/Prueba Dos.*Inscripción.*50.000/);
    expect(messages[1].subject).toMatch(/Colonia acreditadas/);
  } else expect(messages[1].subject).toMatch(/tenis acreditado/);
  expect(await deliverMpReceipt(admin,intent.id)).toMatchObject({skip:'already'});
  expect(upload).toHaveBeenCalledTimes(1);
  expect(messages).toHaveLength(2);
});
