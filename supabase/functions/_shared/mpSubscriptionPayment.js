function id(value) {
  return String(value ?? '').trim();
}

/**
 * authorized_payments devuelve una factura con un payment resumido. La fecha
 * del dinero viene de /v1/payments; debit_date sigue siendo la de la factura.
 * Sólo realiza GET y no completa fechas ni estados que MP no haya informado.
 */
export async function hydrateSubscriptionPayment({
  mpGet, pay, remoteId, preapprovalId, intentId,
}) {
  if (remoteId && id(pay?.id) !== id(remoteId)) {
    throw new Error('La factura de Mercado Pago no corresponde al débito consultado.');
  }
  if (preapprovalId && id(pay?.preapproval_id) !== id(preapprovalId)) {
    throw new Error('El débito no corresponde a esta adhesión.');
  }
  const expectedReference = id(intentId) || id(pay?.external_reference);
  if (intentId && id(pay?.external_reference) && id(pay.external_reference) !== id(intentId)) {
    throw new Error('La referencia del débito corresponde a otra adhesión.');
  }
  const summary = pay?.payment || {};
  if (id(summary.status).toLowerCase() !== 'approved' || !id(summary.id)) return pay;

  const payment = await mpGet(`/v1/payments/${encodeURIComponent(id(summary.id))}`);
  if (id(payment?.id) !== id(summary.id)) {
    throw new Error('Mercado Pago devolvió otro identificador de pago.');
  }
  const paymentPreapproval = id(payment?.preapproval_id);
  if (paymentPreapproval && paymentPreapproval !== id(pay.preapproval_id)) {
    throw new Error('El pago corresponde a otra preaprobación.');
  }
  const paymentReference = id(payment?.external_reference);
  if (expectedReference && paymentReference && paymentReference !== expectedReference) {
    throw new Error('La referencia del pago corresponde a otra adhesión.');
  }
  if (!id(payment?.status)) throw new Error('Mercado Pago no confirmó el estado del pago.');
  return {
    ...pay,
    payment: {
      id: payment.id,
      status: payment.status,
      status_detail: payment.status_detail ?? null,
      transaction_amount: payment.transaction_amount,
      currency_id: payment.currency_id,
      date_approved: payment.date_approved ?? null,
    },
  };
}
