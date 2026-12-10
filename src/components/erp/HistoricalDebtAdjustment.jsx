import { useEffect, useRef, useState } from 'react';
import { prepareHistoricalPurge, confirmHistoricalPurge } from '../../data/repos';

export default function HistoricalDebtAdjustment({ account, visibleAmount, formatCurrency, onApplied, onRefresh }) {
  const [quote, setQuote] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const requestId = useRef(null);
  const amount = Math.min(visibleAmount, Number(quote?.amount) || 0);

  async function prepare() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await prepareHistoricalPurge(account.id);
      if (next?.memberId !== account.id || !next.version || !Number.isFinite(Number(next.amount))) {
        throw new Error('No se pudo verificar la cuenta seleccionada.');
      }
      requestId.current = crypto.randomUUID();
      setReason('');
      setQuote(next);
    } catch (err) {
      setError(err.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (locked.current || !quote || amount <= 0 || reason.trim().length < 8) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await confirmHistoricalPurge({
        memberId: account.id, amount, version: quote.version, reason: reason.trim(), requestId: requestId.current,
      });
      if (result?.memberId !== account.id || !result.entryId || Number(result.amount) !== amount) {
        throw new Error('No se pudo verificar el asiento. Volvé a consultar la ficha.');
      }
      if (mounted.current) onApplied(result);
    } catch (err) {
      setError(err.message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-label="Ajuste del saldo histórico">
      {!quote ? (
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={prepare}>
          {busy ? 'Verificando saldo…' : 'Purgar saldo histórico'}
        </button>
      ) : (
        <div className="supplier-pay-import-block">
          {amount > 0 ? (
            <>
              <strong>Ajuste administrativo de {formatCurrency(amount)}</strong>
              <p>Ficha Nº {account.memberId} · {account.name}. El saldo pasará de {formatCurrency(quote.balance)} a {formatCurrency(Number(quote.balance) - amount)}.</p>
              <label className="form-label">Motivo del ajuste
                <textarea className="form-input" value={reason} disabled={busy} maxLength={500}
                  onChange={event => setReason(event.target.value)} placeholder="Por qué corresponde descontar este saldo" />
              </label>
            </>
          ) : <p>{quote.reason || 'La cuenta requiere conciliación antes del ajuste.'}</p>}
          <div className="consult-debt-actions">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setQuote(null); setError(''); }}>Cancelar</button>
            {amount > 0 && <button type="button" className="btn btn-primary"
              disabled={busy || reason.trim().length < 8} onClick={confirm}>{busy ? 'Guardando…' : 'Confirmar ajuste'}</button>}
          </div>
        </div>
      )}
      {error && <div role="alert"><p>{error}</p>{quote && <button type="button" className="btn btn-secondary" onClick={onRefresh}>Volver a consultar</button>}</div>}
    </section>
  );
}
