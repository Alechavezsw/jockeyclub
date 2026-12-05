import { useEffect, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

const PAGE_SIZE = 20;

export default function MpReconciliationList({ memberNumber, staff = false, formatCurrency }) {
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!isSupabaseConfigured || (!staff && !memberNumber)) return undefined;
    let active = true;
    let reading = false;
    async function refresh() {
      if (reading) return;
      reading = true;
      try {
        let query = supabase.from('mp_intents')
          .select('id, kind, member_number, provider_payment_id, amount, scope:meta->>chargeScope, reason:meta->>reconciliationReason')
          .in('kind', ['dues','colonia','pool','booking','reservation']).eq('status', 'approved').is('applied_at', null)
          .eq('meta->>reconciliationState', 'pending');
        if (!staff) query = query.eq('member_number', memberNumber);
        const { data, error: loadError } = await query.order('created_at').order('id')
          .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        if (loadError) throw loadError;
        if (active) {
          setRows(data || []);
          setError(false);
          if (page && !data?.length) setPage(page - 1);
        }
      } catch {
        if (active) setError(true);
      } finally {
        reading = false;
      }
    }
    void refresh();
    const onVisible = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(onVisible, 30000);
    window.addEventListener('focus', onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', onVisible);
    };
  }, [memberNumber, staff, page]);

  if (!rows.length && !error) return null;
  return (
    <section className="pay-hist-mp-card" aria-label="Pagos de Mercado Pago en conciliación">
      <h3>Pagos de Mercado Pago en conciliación</h3>
      {error && <p role="alert">No se pudo actualizar la lista de pagos en conciliación.</p>}
      {rows.length > 0 && <>
        <p>{staff ? 'El dinero fue recibido. Verificá la imputación en Connect.' : 'Mercado Pago ya recibió tu pago. Administración está revisando la imputación.'}</p>
        <ul>{rows.slice(0, PAGE_SIZE).map((row) => (
          <li key={row.id}>
            {['booking','reservation'].includes(row.kind) && <>Reserva · </>}
            {row.kind === 'pool' && <>Pileta · </>}
            {row.kind === 'colonia' && <>Colonia · </>}
            {row.scope === 'cuenta_pileta' && <>Cuenta y pileta · </>}
            {row.scope === 'cuenta_colonia' && <>Cuenta y Colonia · </>}
            {staff && row.member_number && <>Socio Nº {row.member_number} · </>}
            {formatCurrency(row.amount)} · Operación {row.provider_payment_id}
            {staff && <> · {row.reason}</>}
          </li>
        ))}</ul>
      </>}
      {page > 0 && <button type="button" onClick={() => setPage(page - 1)}>Anterior</button>}
      {rows.length > PAGE_SIZE && <button type="button" onClick={() => setPage(page + 1)}>Siguiente</button>}
    </section>
  );
}
