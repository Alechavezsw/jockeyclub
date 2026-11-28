import { ArrowLeft, Smartphone } from 'lucide-react';
import {
  appPaymentRequestAmountLabel,
  appPaymentRequestMemberId,
  appPaymentRequestMethodLabel,
  groupOpenAppPaymentRequests,
  isAppPaymentAuto,
} from '../../domain/members/appPaymentRequests';
import { formatShortDate } from '../../domain/members/dues';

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
              return (
                <li key={msg.id}>
                  <div>
                    <strong>{msg.sender || member?.name || `Socio Nº ${memberId || '—'}`}</strong>
                    <span>
                      {memberId ? `Nº ${memberId}` : 'Sin Nº'}
                      {' · '}
                      {appPaymentRequestMethodLabel(msg)}
                      {amount ? ` · ${amount}` : ''}
                      {when ? ` · ${when}` : ''}
                    </span>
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
