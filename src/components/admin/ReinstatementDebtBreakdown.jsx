import './ReinstatementDebtBreakdown.css';

const currency = new Intl.NumberFormat('es-AR', {
  style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const amount = value => currency.format(Number(value) || 0);

/** Consulta de cuenta: los antecedentes explican el saldo, nunca crean cargos. */
export default function ReinstatementDebtBreakdown({ breakdown, historyLoading, historyError, onRetry, retryDisabled = false }) {
  if (!breakdown) return null;
  const { balance, current, history, isDependent, principalNumber } = breakdown;
  const hasCurrentRows = current.rows.length > 0;
  return <div className="reinstatement-debt">
    <h5>Desglose de la deuda</h5>
    {isDependent && <p className="reinstatement-debt-note">
      La cuota familiar corresponde al titular Nº {principalNumber}. Este detalle pertenece a la ficha consultada.
    </p>}

    {hasCurrentRows && <>
      <div className="reinstatement-debt-scroll" tabIndex={0} role="region" aria-label="Detalle de movimientos de Connect">
        <table className="reinstatement-debt-table">
          <caption>Movimientos pendientes en Connect</caption>
          <thead><tr><th scope="col">Período / concepto</th><th scope="col">Importe</th><th scope="col">Cobrado</th><th scope="col">Pendiente</th></tr></thead>
          <tbody>{current.rows.map(row => <tr key={row.key}>
            <td><strong>{row.periodLabel}</strong><span>{row.concept}</span>{row.detail && <small>{row.detail}</small>}</td>
            <td className="is-num">{amount(row.amount)}</td>
            <td className="is-num">{amount(row.collected)}</td>
            <td className="is-num">{amount(row.pending)}</td>
          </tr>)}</tbody>
          <tfoot><tr><th scope="row" colSpan={3}>Total de movimientos pendientes</th><td className="is-num">{amount(current.total)}</td></tr></tfoot>
        </table>
      </div>
      {Math.abs(current.difference) > 0.009 && <p className="reinstatement-debt-note">
        Diferencia entre el saldo actual y estos movimientos: <strong>{amount(current.difference)}</strong>.
        {' '}El saldo actual conserva los pagos y ajustes registrados; la diferencia requiere conciliación.
      </p>}
    </>}

    {historyLoading && <p role="status">Buscando el detalle histórico por período…</p>}
    {historyError && <p className="reinstatement-debt-review" role="alert">
      {historyError}{' '}<button type="button" className="btn btn-secondary btn-sm" onClick={onRetry} disabled={retryDisabled}>Reintentar desglose</button>
    </p>}

    {history && <section aria-label="Antecedente de la deuda">
      <p className="reinstatement-debt-note">Detalle registrado en el historial de baja. Los importes históricos se muestran como referencia para conciliar la cuenta.</p>
      <div className="reinstatement-debt-scroll" tabIndex={0} role="region" aria-label="Detalle histórico de la deuda">
        <table className="reinstatement-debt-table">
          <caption>Desglose por período y concepto del historial</caption>
          <thead><tr><th scope="col">Período / concepto</th><th scope="col">Importe histórico</th><th scope="col">Estado del registro</th></tr></thead>
          <tbody>{history.rows.map(row => <tr key={row.key}>
            <td><strong>{row.periodLabel}</strong><span>{row.concept}</span></td>
            <td className="is-num">{amount(row.amount)}</td>
            <td><span>{row.status}</span>{row.detail && <small>{row.detail}</small>}</td>
          </tr>)}</tbody>
          <tfoot><tr><th scope="row">Total histórico registrado</th><td className="is-num">{amount(history.total)}</td><td>Referencia de la cuenta</td></tr></tfoot>
        </table>
      </div>
      {Math.abs(history.total - history.documentedTotal) > 0.009 && <p className="reinstatement-debt-note">
        Suma del detalle disponible: <strong>{amount(history.documentedTotal)}</strong>.
        {' '}Diferencia con el total histórico: <strong>{amount(history.total - history.documentedTotal)}</strong>.
      </p>}
      {(history.flags.length > 0 || history.blockReason) && <div className="reinstatement-debt-review">
        <strong>Observaciones del historial</strong>
        {history.flags.length > 0 && <p>{history.flags.join(' ')}</p>}
        {history.blockReason && <p>{history.blockReason}</p>}
      </div>}
      {balance <= 0.009 ? <p className="reinstatement-debt-note">
        La ficha no tiene deuda actual. El historial se conserva para consulta y no vuelve a generar cuotas.
      </p> : Math.abs(history.difference) <= 0.009 ? <p className="reinstatement-debt-note">
        El total histórico coincide con el saldo actual. Los períodos señalados para revisión requieren conciliación antes de tratarlos como cuotas cobrables.
      </p> : <p className="reinstatement-debt-note">
        Saldo actual: <strong>{amount(balance)}</strong>. Diferencia respecto del antecedente: <strong>{amount(history.difference)}</strong>.
        {' '}El historial no incorpora los pagos y ajustes posteriores; no se suma al saldo actual.
      </p>}
    </section>}

    {!hasCurrentRows && !history && !historyLoading && !historyError && <p className="reinstatement-debt-note">
      {balance > 0.009
        ? `Saldo pendiente de identificar por período: ${amount(balance)}. No hay meses documentados para esta ficha en las fuentes consultadas.`
        : 'Sin cuotas pendientes en esta ficha.'}
    </p>}
  </div>;
}
