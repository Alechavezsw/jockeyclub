import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { buildColoniaFamilyReceipt } from './coloniaReceipt';

it('recupera el QR familiar si se pierde la respuesta y permite renovar o liberar una orden vencida', () => {
  const fixture=fileURLToPath(new URL('../../test/fixtures/coloniaFamilyCheckout.mjs',import.meta.url));
  execFileSync(process.execPath,['--experimental-strip-types',fixture],{stdio:'pipe'});
});

it('reimprime el alcance y el importe de cada alumno y separa el total del cupón', () => {
  const receipt=buildColoniaFamilyReceipt({
    receiptNumber:'COL-familia-ficticia',state:'posted',plan:'cuota',memberKind:'socio',
    guardian:'Familia de prueba',date:'2026-12-05',method:'tarjeta',amount:100000,items:[
      {name:'Alumno Uno',plan:'cuota',memberKind:'socio',pos:{financingAmount:1000},quote:{items:[
        {month:'2026-12',concept:'colonia_inscripcion',capital:50000,interest:0}]}},
      {name:'Alumna Dos',plan:'temporada',memberKind:'no_socio',pos:{financingAmount:2000},quote:{items:[
        {month:'2026-12',concept:'colonia_inscripcion',capital:50000,interest:0}]}},
    ],
  });
  expect(receipt).toMatchObject({total:100000,voucherTotal:103000,cardFinancingAmount:3000,
    receiptNumber:'COL-familia-ficticia',socioKind:'Socios y no socios',month:'2026-12'});
  expect(receipt.lines.map(({alumno,detail,amount}) => [alumno,detail,amount])).toEqual([
    ['Alumno Uno','Mes a mes',50000],['Alumna Dos','Temporada',50000]]);
});

it('el portal envía a Mercado Pago una sola preferencia por los tres conceptos verificados', () => {
  const fixture=fileURLToPath(new URL('../../test/fixtures/coloniaAccountCheckout.mjs',import.meta.url));
  execFileSync(process.execPath,['--experimental-strip-types',fixture],{stdio:'pipe'});
});
