import { useEffect, useState } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';

const PAGE_SIZE = 20;

export default function MpVoidReviews({ revision = 0, formatCurrency }) {
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    let active = true;
    async function load() {
      try {
        const { data, error } = await supabase.from('mp_dues_void_reviews')
          .select('payment_id, member_number, amount, provider_payment_id, reason')
          .is('resolved_at', null).order('requested_at').order('payment_id')
          .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
        if (error) throw error;
        if (active) {
          setRows(data || []);
          setFailed(false);
          if (page && !data?.length) setPage(page - 1);
        }
      } catch {
        if (active) setFailed(true);
      }
    }
    void load();
    window.addEventListener('focus', load);
    return () => { active = false; window.removeEventListener('focus', load); };
  }, [page, revision]);
  if (!failed && !rows.length) return null;
  return <section className="pay-hist-mp-card" aria-label="Anulaciones de Mercado Pago en conciliación">
    <h3>Anulaciones de Mercado Pago en conciliación</h3>
    {failed && <p role="alert">No se pudieron consultar las solicitudes de anulación.</p>}
    {rows.length > 0 && <>
      <p>Los recibos siguen pagados. Verificá cada devolución con el número de operación antes de ajustar la cuenta.</p>
      <ul>{rows.slice(0, PAGE_SIZE).map(row => <li key={row.payment_id}>
        Socio Nº {row.member_number} · {formatCurrency(row.amount)} · Operación {row.provider_payment_id || 'sin referencia'} · {row.reason}
      </li>)}</ul>
    </>}
    {page > 0 && <button type="button" onClick={() => setPage(page - 1)}>Anterior</button>}
    {rows.length > PAGE_SIZE && <button type="button" onClick={() => setPage(page + 1)}>Siguiente</button>}
  </section>;
}
