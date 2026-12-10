import { describe, expect, it } from 'vitest';
import { shiftBreakdown, parseShiftValue, formatShiftValue } from './porterShift';

describe('rendición de turno', () => {
  it('suma entradas individuales y estacionamiento por medio de pago', () => {
    const shift = shiftBreakdown({
      guestWithout: { efectivo: 2, mercadopago: 1 },
      guestWith: { efectivo: 1, mercadopago: 3 },
      parking: { efectivo: 5000, mercadopago: 7500 },
    }, { guestWithoutPoolFee: 15000, guestWithPoolFee: 30000 });
    expect(shift.lines).toHaveLength(6);
    expect(shift.totals).toEqual({ efectivo: 65000, mercadopago: 112500 });
    expect(shift.amount).toBe(177500);
  });

  it('rechaza cantidades fraccionarias y montos negativos', () => {
    expect(() => shiftBreakdown({ guestWith: { efectivo: 1.5 } })).toThrow();
    expect(() => shiftBreakdown({ parking: { mercadopago: -500 } })).toThrow();
  });
});

describe('formato argentino de rendiciones', () => {
  it.each([
    ['150000',150000], ['150.000',150000], ['1.234.567',1234567],
    ['150.000,50',150000.5], ['150000,05',150000.05], ['$ 150.000',150000],
    ['0,50',0.5], ['',0], [150.5,150.5],
  ])('interpreta %s como %s', (raw,expected)=>{
    expect(parseShiftValue(raw)).toBe(expected);
  });
  it.each(['150.00','150.0','1.23.456','150.000,','150,000','1e3','-150.000',
    '150.000.50','1,000.50','12abc','1.000.000.000.000'])('rechaza formato ambiguo o inválido: %s',raw=>{
    expect(()=>parseShiftValue(raw)).toThrow(/miles/);
  });
  it('acepta cantidades enteras y nunca interpreta un decimal como cantidad',()=>{
    expect(parseShiftValue('1.000',{quantity:true})).toBe(1000);
    for(const raw of ['1,5','1.5','3,00','$ 2']) expect(()=>parseShiftValue(raw,{quantity:true})).toThrow(/entera/);
  });
  it('recalcula ambos medios, centavos y cantidad sin alterar las tarifas',()=>{
    const shift=shiftBreakdown({
      guestWithout:{efectivo:'2',mercadopago:'1'},
      guestWith:{mercadopago:'3'},
      parking:{efectivo:'150.000,50',mercadopago:'75.000'},
      other:{efectivo:'$ 1.234,05',mercadopago:'2.000,20'},
    },{guestWithoutPoolFee:15000,guestWithPoolFee:30000});
    expect(shift.totals).toEqual({efectivo:181234.55,mercadopago:182000.2});
    expect(shift.amount).toBe(363234.75);
    expect(shift.lines.find(r=>r.category==='parking'&&r.method==='efectivo')).toMatchObject({quantity:1,unitPrice:150000.5,amount:150000.5});
    expect(parseShiftValue(formatShiftValue(150000.5))).toBe(150000.5);
  });
  it('no deja registrar los campos válidos ignorando otro inválido',()=>{
    expect(()=>shiftBreakdown({parking:{efectivo:'150.000',mercadopago:'75.00'}})).toThrow(/Estacionamiento · Mercado Pago/);
  });
  it('rechaza el desborde del total monetario',()=>{
    expect(()=>shiftBreakdown({parking:{efectivo:'999.999.999.999',mercadopago:'1.000'}})).toThrow(/máximo/);
  });
});
