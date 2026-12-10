import { useRef, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { money } from '../../domain/money';
import { familyPlanPaymentError } from '../../domain/members/familyReinstatementPlan';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { useFamilyReinstatementPlan } from '../../hooks/useFamilyReinstatementPlan';
import './FamilyReinstatementPlanSection.css';

const currency = value => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(value) || 0);
const dateLabel = value => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`).toLocaleDateString('es-AR') : '—';

/** The formal agreement is collected on the server, independently of legacy manual tariffs. */
export default function FamilyReinstatementPlanSection({
  member, planState, selfService = false, canCollect = false, onPaid,
  formatCurrency = currency, empty = null,
}) {
  const ownState = useFamilyReinstatementPlan(member, { enabled: !planState });
  const state = planState || ownState;
  const plan = state.plan;
  const [selected, setSelected] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('efectivo');
  const [verified, setVerified] = useState(false);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const request = useRef(null);
  const lock = useRef(false);
  const selectedRow = plan?.installments.find(row => row.id === selected);
  const isOwner = plan?.memberId === member?.id;
  const allowCollect = !selfService && canCollect && isOwner && plan?.status === 'active' && state.ready;
  const paymentError = familyPlanPaymentError({ installment: selectedRow, amount, method, verified, reference });
  const choose = row => {
    setSelected(row.id);
    setAmount(String(row.pending));
    setVerified(false);
    setReference('');
    setError('');
    request.current = null;
  };
  const collect = async event => {
    event.preventDefault();
    if (lock.current || !allowCollect || paymentError) return;
    const payment = { method, amount: money(amount), verified: method === 'mercadopago' ? false : verified, reference: reference.trim() };
    const fingerprint = JSON.stringify([plan.id, selectedRow.id, selectedRow.pending, payment]);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    lock.current = true;
    setBusy(true);
    setError('');
    let result;
    try {
      result = await repos.collectFamilyReinstatementInstallment({
        memberId: plan.memberId, planId: plan.id, installmentId: selectedRow.id,
        requestId: request.current.id, expectedPending: selectedRow.pending, payment,
      });
    } catch (err) {
      setError(err?.message || 'No se pudo confirmar el cobro. Reintentá la misma operación para verificar su resultado.');
    } finally {
      setBusy(false);
      lock.current = false;
    }
    if (!result) return;
    // From this point the payment is confirmed. A failed refresh/download must
    // not present it as a failed collection or offer a second payment.
    setReceipt({ ...result.payment, memberId: plan.memberId, alreadyApplied: result.alreadyApplied });
    setSelected('');
    request.current = null;
    state.reload();
    try {
      await onPaid?.(result);
    } catch {
      setError('El cobro quedó registrado. Falta actualizar la ficha; volvé a consultar el plan.');
    }
  };
  const download = async () => {
    if (!receipt?.id || receiptBusy) return;
    setReceiptBusy(true);
    setError('');
    try {
      const [payments, payer] = await Promise.all([
        repos.listMemberPayments(receipt.memberId),
        repos.getMember(receipt.memberId),
      ]);
      const payment = (payments || []).find(row => row.id === receipt.id);
      if (!payment || !payer) throw new Error('No se pudo recuperar el comprobante guardado.');
      await downloadPaymentReceiptPdf({ member: payer, payment });
    } catch (err) {
      setError(`El cobro está registrado. ${err?.message || 'No se pudo descargar el recibo.'}`);
    } finally {
      setReceiptBusy(false);
    }
  };

  const receiptNotice = receipt && <div role="status" className="family-plan-receipt"><strong>{receipt.alreadyApplied ? 'Este cobro ya estaba registrado' : 'Cobro registrado'} · {formatCurrency(receipt.amount)}</strong><p>Recibo {receipt.receiptNumber || receipt.id}</p><button type="button" className="btn btn-secondary btn-sm" onClick={download} disabled={receiptBusy}>{receiptBusy ? 'Preparando recibo…' : 'Descargar recibo'}</button></div>;
  if (state.loading) return <>{receiptNotice}<p role="status">Consultando el plan de reincorporación…</p></>;
  if (state.error) return <>{receiptNotice}<div role="alert" className="family-plan-error">
    <p>{state.error} Volvé a consultar antes de cobrar.</p>
    <button type="button" className="btn btn-secondary btn-sm" onClick={state.reload}>Volver a consultar el plan</button>
  </div></>;
  if (!plan) return <>{receiptNotice}{empty}</>;

  return <section className="family-plan" aria-label="Plan de reincorporación">
    <header className="family-plan-head">
      <div><h3>Plan de reincorporación</h3><p>{!isOwner ? 'Convenio de la cuenta del titular. ' : ''}
        {plan.status === 'paid' ? 'Plan saldado.' : plan.status === 'revoked' ? 'Plan revocado.' : 'Deuda acordada con sus propios vencimientos.'}</p></div>
      <button type="button" className="btn btn-secondary btn-sm" onClick={state.reload} disabled={busy}>Actualizar plan</button>
    </header>
    <dl className="family-plan-summary">
      <div><dt>Saldo del plan</dt><dd>{formatCurrency(plan.outstandingAmount)}</dd></div>
      <div><dt>Cuotas vencidas</dt><dd>{formatCurrency(plan.overdueAmount)}</dd></div>
      <div><dt>Próximo vencimiento</dt><dd>{dateLabel(plan.nextDueOn)}</dd></div>
    </dl>
    <p className="family-plan-note">Las cuotas sociales nuevas se liquidan por separado. Este calendario conserva la deuda acordada y sus pagos.</p>
    <div className="family-plan-table" tabIndex={0} role="region" aria-label="Calendario del plan">
      <table className="mp-moves"><thead><tr><th>Cuota</th><th>Vencimiento</th><th>Importe</th><th>Pagado</th><th>Pendiente</th>{allowCollect && <th>Acción</th>}</tr></thead>
        <tbody>{plan.installments.map(row => <tr key={row.id}>
          <th scope="row">{row.number}</th><td>{dateLabel(row.dueOn)}</td><td>{formatCurrency(row.amount)}</td>
          <td>{formatCurrency(row.paid)}</td><td>{formatCurrency(row.pending)}</td>
          {allowCollect && <td>{row.pending > 0.009 ? <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => choose(row)}>Cobrar cuota {row.number}</button> : 'Saldada'}</td>}
        </tr>)}</tbody>
      </table>
    </div>
    {allowCollect && selectedRow && <form className="family-plan-payment" onSubmit={collect} aria-label="Cobrar cuota del plan">
      <h4>Cuota {selectedRow.number} · {dateLabel(selectedRow.dueOn)}</h4>
      <div className="family-plan-fields">
        <label>Importe recibido ($)<input className="form-input" type="number" min="0.01" step="0.01" max={selectedRow.pending} value={amount} onChange={event => setAmount(event.target.value)} disabled={busy} required /></label>
        <label>Medio de pago<select className="form-input" value={method} onChange={event => { setMethod(event.target.value); setVerified(false); }} disabled={busy}>
          <option value="efectivo">Efectivo</option><option value="transferencia">Transferencia</option><option value="pos">Tarjeta / POS</option><option value="mercadopago">Mercado Pago acreditado</option>
        </select></label>
      </div>
      {['transferencia', 'pos'].includes(method) && <label>Referencia de la operación<input className="form-input" value={reference} onChange={event => setReference(event.target.value)} disabled={busy} minLength={3} required /></label>}
      {method === 'mercadopago' ? <><label>Número de operación de Mercado Pago<input className="form-input" inputMode="numeric" value={reference} onChange={event => setReference(event.target.value)} disabled={busy} required /></label><p>La operación debe figurar aprobada en Connect; se verifica al confirmar.</p></>
        : <label className="family-plan-confirm"><input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} disabled={busy} />{method === 'transferencia' ? 'La transferencia está acreditada y verificada' : method === 'pos' ? 'La venta fue aprobada en el POS' : 'Confirmo que recibí el efectivo'}</label>}
      {paymentError && <p className="family-plan-note">{paymentError}</p>}
      <div className="family-plan-actions"><button type="button" className="btn btn-secondary" onClick={() => setSelected('')} disabled={busy}>Cancelar</button><button type="submit" className="btn btn-primary" disabled={busy || Boolean(paymentError)}>{busy ? 'Registrando…' : 'Registrar cuota cobrada'}</button></div>
    </form>}
    {receiptNotice}
    {error && <p role="alert" className="family-plan-error">{error}</p>}
  </section>;
}
