import { useEffect, useState } from 'react';
import { ArrowLeft, Smartphone } from 'lucide-react';
import {
  appPaymentRequestAmountLabel,
  appPaymentRequestMemberId,
  appPaymentRequestMethodLabel,
  appPaymentRequestReceipt,
  groupOpenAppPaymentRequests,
  isAppPaymentAuto,
} from '../../domain/members/appPaymentRequests';
import { formatShortDate } from '../../domain/members/dues';
import { appPaymentRequestPeriodDisplay } from '../../domain/members/duesPaymentRequestPeriods';
import { signedDuesReceiptUrl } from '../../data/storage';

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

export default function AppPaymentsDesk({ messages = [], members = [], onBack, onImpute, onCloseRequest }) {
  const rows = groupOpenAppPaymentRequests(messages).dues;
  const byNumber = new Map((members || []).map((row) => [String(row.memberId || ''), row]));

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
            <p>Avisos de cuota social. La reserva no entra acá. Mercado Pago se acredita solo; la transferencia queda abierta hasta Imputar.</p>
          </div>
          <span className="cuotas-app-pay-count">{rows.length}</span>
        </header>
        {rows.length === 0 ? (
          <p className="cuotas-app-pay-empty">No hay pagos de cuota avisados desde la app.</p>
        ) : (
          <ul className="cuotas-app-pay-list">
            {rows.map((msg) => {
              const memberId = appPaymentRequestMemberId(msg);
              const member = byNumber.get(memberId) || null;
              const amount = appPaymentRequestAmountLabel(msg);
              const auto = isAppPaymentAuto(msg);
              const when = formatShortDate(msg.date || String(msg.createdAt || '').slice(0, 10));
              const period = appPaymentRequestPeriodDisplay(msg, member).periodLabel;
              return (
                <li key={msg.id}>
                  <div>
                    <strong>{msg.sender || member?.name || `Socio Nº ${memberId || '—'}`}</strong>
                    <span>
                      {memberId ? `Nº ${memberId}` : 'Sin Nº'}
                      {' · '}
                      {appPaymentRequestMethodLabel(msg)}
                      {amount ? ` · ${amount}` : ''}
                      {period ? ` · ${period}` : ''}
                      {when ? ` · ${when}` : ''}
                    </span>
                    <AppPaymentReceipt message={msg} />
                  </div>
                  <button
                    type="button"
                    className="btn btn-sm btn-emerald"
                    onClick={() => (auto ? onCloseRequest?.(msg) : onImpute?.(msg, member))}
                  >
                    {auto ? 'Cerrar' : 'Imputar'}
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
