import { useEffect, useState } from 'react';
import { ArrowLeft, Smartphone } from 'lucide-react';
import {
  appPaymentDeskStatus,
  appPaymentRequestAmountLabel,
  appPaymentRequestMemberId,
  appPaymentRequestMethodLabel,
  appPaymentRequestReceipt,
  isAppPaymentAuto,
  keepLocalPaymentHandled,
  listCuotasInboxPayments,
  listDuesAppPayments,
} from '../../domain/members/appPaymentRequests';
import { formatShortDate } from '../../domain/members/dues';
import { appPaymentRequestPeriodDisplay } from '../../domain/members/duesPaymentRequestPeriods';
import { signedDuesReceiptUrl } from '../../data/storage';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';

function receiptIsPdf(receipt) {
  const mime = String(receipt?.mimeType || '').toLowerCase();
  const name = String(receipt?.name || '').toLowerCase();
  return mime.includes('pdf') || name.endsWith('.pdf');
}

function AppPaymentReceipt({ message }) {
  const receipt = appPaymentRequestReceipt(message);
  const path = receipt?.path || '';
  const dataUrl = receipt?.dataUrl || '';
  const [url, setUrl] = useState(dataUrl);

  useEffect(() => {
    if (!path || dataUrl) {
      setUrl(dataUrl);
      return undefined;
    }
    let cancelled = false;
    signedDuesReceiptUrl(path).then((signed) => {
      if (!cancelled) setUrl(signed || '');
    });
    return () => {
      cancelled = true;
    };
  }, [path, dataUrl]);

  if (!receipt) {
    return <p className="cuotas-app-pay-receipt-missing">Sin comprobante adjunto.</p>;
  }

  const pdf = receiptIsPdf(receipt);
  return (
    <div className="cuotas-app-pay-receipt">
      {url && !pdf ? (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img src={url} alt="Comprobante de la transferencia" />
        </a>
      ) : null}
      {url ? (
        <a href={url} target="_blank" rel="noopener noreferrer">
          Ver comprobante
        </a>
      ) : (
        <span>{receipt.name || 'Comprobante'} · no se pudo abrir</span>
      )}
    </div>
  );
}

function paymentFields(msg, byNumber) {
  const memberId = appPaymentRequestMemberId(msg);
  const member = byNumber.get(memberId) || null;
  const period = appPaymentRequestPeriodDisplay(msg, member).periodLabel;
  return {
    memberId,
    member,
    name: msg.sender || member?.name || `Socio Nº ${memberId || '—'}`,
    method: appPaymentRequestMethodLabel(msg),
    amount: appPaymentRequestAmountLabel(msg),
    period,
    when: formatShortDate(msg.date || String(msg.createdAt || '').slice(0, 10)),
    auto: isAppPaymentAuto(msg),
    status: appPaymentDeskStatus(msg),
  };
}

export default function AppPaymentsDesk({ messages = [], members = [], onBack, onImpute, onCloseRequest }) {
  const [history, setHistory] = useState(false);
  const [historyRows, setHistoryRows] = useState(null);
  const [historyError, setHistoryError] = useState('');
  const rows = listCuotasInboxPayments(messages);
  const byNumber = new Map((members || []).map((row) => [String(row.memberId || ''), row]));

  useEffect(() => {
    if (!history) return undefined;
    let cancelled = false;
    setHistoryError('');
    setHistoryRows(listDuesAppPayments(messages));
    if (!isSupabaseConfigured || typeof repos.listAppDuesPaymentNotices !== 'function') {
      return undefined;
    }
    repos.listAppDuesPaymentNotices()
      .then((loaded) => {
        if (!cancelled && Array.isArray(loaded)) {
          setHistoryRows(keepLocalPaymentHandled(loaded, messages));
        }
      })
      .catch((err) => {
        if (!cancelled) setHistoryError(err?.message || 'No se pudo cargar el historial.');
      });
    return () => {
      cancelled = true;
    };
  }, [history, messages]);

  const tableRows = historyRows || listDuesAppPayments(messages);

  return (
    <div className="fade-in cuotas-panel">
      <div className="cuotas-toolbar">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onBack}>
          <ArrowLeft size={14} /> Volver a cuotas
        </button>
      </div>
      <section className="cuotas-app-pay" aria-labelledby="cuotas-app-pay-title">
        <header className="cuotas-app-pay-head">
          <Smartphone size={18} aria-hidden="true" />
          <div>
            <h3 id="cuotas-app-pay-title">Pagos por la app</h3>
            <p>
              Avisos nuevos de cuota social. Lo que ya se vio, se imputó o se cerró no vuelve a esta lista.
              La reserva no entra acá.
            </p>
          </div>
          <button
            type="button"
            className={`btn btn-sm ${history ? 'btn-secondary' : 'btn-primary'}`}
            aria-pressed={history}
            onClick={() => setHistory((open) => !open)}
          >
            {history ? 'Solo pendientes' : 'Todos los ingresos'}
          </button>
          <span className="cuotas-app-pay-count">{rows.length}</span>
        </header>

        {history ? (
          <>
            {historyError ? <p className="cuotas-app-pay-empty" role="alert">{historyError}</p> : null}
            {tableRows.length === 0 ? (
              <p className="cuotas-app-pay-empty">Todavía no hay pagos de cuota avisados desde la app.</p>
            ) : (
              <div className="table-responsive cuotas-app-pay-table">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Número</th>
                      <th>Socio</th>
                      <th>Medio</th>
                      <th>Importe</th>
                      <th>Período</th>
                      <th>Fecha</th>
                      <th>Estado</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {tableRows.map((msg) => {
                      const fields = paymentFields(msg, byNumber);
                      const pending = fields.status === 'Pendiente';
                      return (
                        <tr key={msg.id}>
                          <td>{fields.memberId || '—'}</td>
                          <td>{fields.name}</td>
                          <td>{fields.method}</td>
                          <td>{fields.amount || '—'}</td>
                          <td>{fields.period || '—'}</td>
                          <td>{fields.when || '—'}</td>
                          <td>{fields.status}</td>
                          <td>
                            {pending || fields.status === 'Visto' ? (
                              <button
                                type="button"
                                className="btn btn-sm btn-emerald"
                                onClick={() => (fields.auto ? onCloseRequest?.(msg) : onImpute?.(msg, fields.member))}
                              >
                                {fields.auto ? 'Cerrar' : 'Imputar'}
                              </button>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : rows.length === 0 ? (
          <p className="cuotas-app-pay-empty">No hay pagos nuevos de la app.</p>
        ) : (
          <ul className="cuotas-app-pay-list">
            {rows.map((msg) => {
              const fields = paymentFields(msg, byNumber);
              return (
                <li key={msg.id}>
                  <div>
                    <strong>{fields.name}</strong>
                    <span>
                      {fields.memberId ? `Nº ${fields.memberId}` : 'Sin Nº'}
                      {' · '}
                      {fields.method}
                      {fields.amount ? ` · ${fields.amount}` : ''}
                      {fields.period ? ` · ${fields.period}` : ''}
                      {fields.when ? ` · ${fields.when}` : ''}
                    </span>
                    <AppPaymentReceipt message={msg} />
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-emerald"
                    onClick={() => (fields.auto ? onCloseRequest?.(msg) : onImpute?.(msg, fields.member))}
                  >
                    {fields.auto ? 'Cerrar' : 'Imputar'}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
