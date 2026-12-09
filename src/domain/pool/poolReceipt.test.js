import { describe, expect, it } from 'vitest';
import { poolHistoricalReceipt, poolReceiptTotals, poolSaleReceiptPayment } from './poolReceipt';
import { receiptCardPlanRows, receiptPaymentSplits } from '../members/exportPaymentReceiptPdf';

const payer = {id:'titular',memberId:'980001',name:'Titular ficticio'};
const pass = (number, method='tarjeta') => ({id:'pase-'+number,memberId:number,date:'2026-12-09',payment:{amount:90000,method}});
const receipt = tenders => ({payer,passes:[pass('980001'),pass('980002')],tenders,
  journal:{id:'asiento',date:'2026-12-09',concept:'Derecho a pileta temporada · Titular ficticio, Familiar ficticio'},movement:null});

describe('comprobante canónico de pileta', () => {
  it.each(['club_keeps','issuer_keeps'])('restaura los dos beneficiarios y el cupón completo de %s', mode => {
    const saved = receipt([{method:'tarjeta',amount:180000,cardFinancing:{mode,planLabel:'12 cuotas',installments:12,
      baseAmount:180000,financingAmount:18000,voucherTotal:198000,receiptVoucher:198000.01}}]);
    const before = JSON.stringify(saved);
    const restored = poolSaleReceiptPayment(saved,{memberId:'980002',name:'Familiar'});
    expect(restored.member).toBe(payer);
    expect(restored.payment.amount).toBe(180000);
    expect(restored.payment.concept).toContain('Familiar ficticio');
    expect(restored.payment.cardFinancing).toEqual(saved.tenders[0].cardFinancing);
    expect(poolReceiptTotals(restored.payment)).toMatchObject({serviceAmount:180000,financingAmount:18000,paidTotal:198000.01,roundingAdjustment:0.01});
    expect(receiptCardPlanRows(restored.payment).find(row=>row[0]==='TOTAL CUPÓN')[1]).toMatch(/198\.000,01/);
    expect(JSON.stringify(saved)).toBe(before);
  });
  it('mantiene efectivo + cupón A + cupón B, sin sumar la financiación al importe del servicio', () => {
    const saved = receipt([{method:'efectivo',amount:80000},
      {method:'tarjeta',amount:60000,paymentPlanLabel:'Plan A',cardFinancing:{mode:'club_keeps',financingAmount:6000,voucherTotal:66000}},
      {method:'tarjeta',amount:40000,paymentPlanLabel:'Plan B',cardFinancing:{mode:'issuer_keeps',financingAmount:4000,voucherTotal:44000,receiptVoucher:44000.01}}]);
    const {payment} = poolSaleReceiptPayment(saved);
    expect(payment.amount).toBe(180000);
    expect(payment.paymentSplits).toEqual(saved.tenders);
    expect(receiptPaymentSplits(payment).map(row=>[row.amount,row.voucherAmount])).toEqual([[80000,0],[60000,66000],[40000,44000.01]]);
    expect(poolReceiptTotals(payment)).toMatchObject({serviceAmount:180000,financingAmount:10000,paidTotal:190000.01,roundingAdjustment:0.01});
  });
  it('identifica el detalle individual histórico y no supone cupón, financiación ni total del grupo', () => {
    const old = poolHistoricalReceipt({amount:90000,method:'mixto',concept:'Derecho a pileta temporada'});
    expect(old.concept).toMatch(/Detalle individual histórico/);
    expect(old.concept).toMatch(/No es el comprobante completo del grupo/);
    expect(poolReceiptTotals(old)).toMatchObject({serviceAmount:90000,financingAmount:0,paidTotal:90000});
    expect(receiptCardPlanRows(old)).toEqual([]);
  });
  it('rechaza una reconstrucción incompleta en vez de usar una porción como total de la operación', () => {
    const saved = receipt([{method:'efectivo',amount:180000}]);
    expect(() => poolSaleReceiptPayment({...saved,passes:[saved.passes[0]]})).toThrow(/no coincide/);
  });
  it('conserva el cupón explícito histórico, simple o mixto, y no lo recalcula de una tasa', () => {
    expect(poolReceiptTotals({amount:40000,voucherAmount:44000.01})).toMatchObject({paidTotal:44000.01,financingAmount:0,complete:true});
    expect(poolReceiptTotals({amount:40000,paymentSplits:[{amount:20000,method:'efectivo'},
      {amount:20000,method:'tarjeta',receiptParse:{amount:22000.01},cardFinancing:{financingAmount:2000,voucherTotal:22000}}]}))
      .toMatchObject({paidTotal:42000.01,financingAmount:2000,roundingAdjustment:0.01,complete:true});
    expect(poolReceiptTotals({amount:40000,cardFinancing:{financingAmount:4000}}))
      .toMatchObject({paidTotal:40000,financingAmount:4000,complete:false});
  });
});
