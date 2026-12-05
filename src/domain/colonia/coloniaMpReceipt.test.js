import { expect, it, vi } from 'vitest';
import { deliverMpReceipt } from '../../../supabase/functions/_shared/mpReceiptDelivery.ts';

it.each(['individual','familiar'])('archiva un solo recibo %s de no socio con capital e interés y admite reintentos', async (operation) => {
  const intent = {
    id:'fixture-colonia', kind:'colonia', amount:207000, status:'approved', applied_at:'2026-12-11', member_id:null,
    concept:'Colonia de Verano', meta:{enrollmentId:'inscripcion-ficticia', channel:'onsite', coloniaQuote:{items:[
      {concept:'colonia_cuota', month:'2026-12', capital:180000, interest:27000},
    ]}},
  };
  if (operation==='familiar') {
    intent.meta.coloniaFamilyId='9e60607e-ba05-4920-be0b-b989c29dc444';
    intent.meta.coloniaQuote.items[0].student='Alumno Primero';
    for(let i=0;i<40;i++) intent.meta.coloniaQuote.items.push({
      student:'Alumna Segunda',concept:'colonia_cuota',month:'2027-01',capital:1000,interest:0,
    });
    intent.amount+=40000;
  }
  const messages = [];
  const upload = vi.fn(async () => ({}));
  const admin = {
    storage:{from:() => ({upload})},
    from(table) {
      if (!['mp_intents','messages','colonia_enrollments'].includes(table)) throw new Error(table);
      return {
        eq(){return this;}, select(){return this;},
        maybeSingle:async() => ({data:intent}),
        insert(message){messages.push(message);return this;},
        single:async() => ({data:table === 'colonia_enrollments' ? {guardian:{full_name:'Familia de prueba'}} : {id:'aviso-prueba'}}),
        update({meta}){intent.meta = meta;return this;},
      };
    },
  };
  expect(await deliverMpReceipt(admin,intent.id,{emailId:'no-email'})).toMatchObject({ok:true,opsNoticeId:'aviso-prueba',messageId:'aviso-prueba'});
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({recipient_key:'ops',sender_key:null,meta:{kind:'colonia_payment'}});
  expect(messages[0].body).toContain('QR en el club');
  expect(messages[0].meta.attachment.path).toBe(upload.mock.calls[0][0]);
  expect(upload.mock.calls[0][0]).toMatch(/^colonia-inscripcion-ficticia\//);
  const pdf = new TextDecoder().decode(upload.mock.calls[0][1]);
  expect(pdf).toMatch(/Cuota Colonia.*2026-12:.*180.000/);
  expect(pdf).toMatch(/Inter.s Colonia.*2026-12:.*27.000/);
  expect(pdf).not.toMatch(/Cuota social/);
  if (operation==='familiar') {
    expect(pdf).toContain('COL-'+intent.meta.coloniaFamilyId);
    expect(pdf).toContain('/Count 2');
    expect(pdf).toMatch(/Alumno Primero.*Cuota Colonia/);
    expect(pdf).toMatch(/Alumna Segunda.*Cuota Colonia/);
    expect(pdf).toContain('247.000');
  }
  expect(await deliverMpReceipt(admin,intent.id)).toMatchObject({skip:'already'});
  expect(upload).toHaveBeenCalledTimes(1);
  expect(messages).toHaveLength(1);
});
