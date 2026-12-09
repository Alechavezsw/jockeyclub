import { poolMethodLabel } from './poolAccess';
import { resolvePosVoucherAmount } from '../members/posFinancing';

const cents = value => Math.round((Number(value) || 0) * 100);

/** La operación guardada contiene todos los beneficiarios y medios; un pase es sólo una parte. */
export function poolSaleReceiptPayment(sale, fallbackMember = null) {
  if (!sale?.journal?.id || !sale.tenders?.length || !sale.passes?.length) {
    throw new Error('No se encontró el comprobante completo de la operación de pileta.');
  }
  const tenders = sale.tenders.map(row => ({ ...row }));
  const amount = tenders.reduce((sum, row) => sum + cents(row.amount), 0) / 100;
  const passesAmount = sale.passes.reduce((sum, row) => sum + cents(row.payment?.amount), 0) / 100;
  if (amount <= 0 || amount !== passesAmount) throw new Error('El comprobante guardado no coincide con sus pases.');
  const mixed = tenders.length > 1;
  const first = tenders[0];
  const card = !mixed ? first.cardFinancing || null : null;
  return {
    member: sale.payer || fallbackMember,
    payment: {
      id: sale.journal.id,
      receiptNumber: sale.movement?.id || sale.journal.id,
      amount,
      date: sale.journal.date || sale.passes[0].date,
      method: mixed ? 'mixto' : first.method,
      methodLabel: mixed ? `Pago mixto (${tenders.map(row => poolMethodLabel(row.method)).join(' + ')})` : poolMethodLabel(first.method),
      paymentSplits: mixed ? tenders : null,
      concept: sale.journal.concept || sale.journal.description || sale.passes[0].payment?.concept,
      kind: 'pileta',
      cardFinancing: card,
      ...(!mixed && first.voucherAmount != null ? {voucherAmount:first.voucherAmount} : {}),
      ...(!mixed && first.receiptParse ? {receiptParse:first.receiptParse} : {}),
      paymentPlanLabel: card?.planLabel || first.paymentPlanLabel || null,
      paymentPlanSnapshot: card?.paymentPlanSnapshot || null,
      poolReceiptJournalId: sale.journal.id,
    },
  };
}

export function poolHistoricalReceipt(payment) {
  return {
    ...payment,
    concept: `Detalle individual histórico · ${payment.concept || 'Pileta'}. No es el comprobante completo del grupo; sólo incluye los datos conservados.`,
  };
}

/** Importes explícitos del comprobante. La financiación B no cambia el importe del servicio. */
export function poolReceiptTotals(payment) {
  const serviceCents = cents(payment?.amount);
  const splits = Array.isArray(payment?.paymentSplits) && payment.paymentSplits.length
    ? payment.paymentSplits : [{ amount: payment?.amount, cardFinancing: payment?.cardFinancing,
      voucherAmount: payment?.voucherAmount, receiptParse: payment?.receiptParse }];
  let paidCents = 0;
  let financeCents = 0;
  let roundingCents = 0;
  let complete = true;
  const cards = [];
  for (const row of splits) {
    const base = cents(row.amount);
    const fin = row.cardFinancing;
    const finance = cents(fin?.financingAmount);
    const explicit = Number(row.voucherAmount ?? row.receiptParse?.amount);
    const acceptedExplicit = Number.isFinite(explicit) && explicit > 0
      && (!(Number(fin?.voucherTotal) > 0) || Math.abs(cents(explicit)-cents(fin.voucherTotal))<=1);
    const voucherSource = Number(fin?.receiptVoucher)>0 ? {receiptVoucher:fin.receiptVoucher}
      : acceptedExplicit ? {receiptVoucher:explicit}
        : Number(fin?.voucherTotal)>0 ? {voucherTotal:fin.voucherTotal} : null;
    // Sólo se pasa un cupón conservado al resolvedor; una tasa sola no prueba cuánto se pagó.
    const voucher = cents(resolvePosVoucherAmount(base / 100, voucherSource));
    if (finance > 0 && !voucherSource) complete = false;
    paidCents += voucher;
    financeCents += finance;
    const rounding = voucher - base - finance;
    if (Math.abs(rounding) === 1) roundingCents += rounding;
    if (finance > 0) cards.push({ label: fin?.planLabel || row.paymentPlanLabel || 'Tarjeta', financingAmount: finance / 100 });
  }
  return { serviceAmount: serviceCents / 100, financingAmount: financeCents / 100,
    paidTotal: paidCents / 100, roundingAdjustment: roundingCents / 100, complete, cards };
}
