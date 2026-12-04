import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';

const ARS = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Corte LILA del 3 de noviembre. El saldo vivo de la ficha es el que rige. */
export default function DeudaAnterior({ memberNumber, hidden = false }) {
  const [row, setRow] = useState(undefined);

  useEffect(() => {
    const key = String(memberNumber || '').trim();
    if (!key || !isSupabaseConfigured || hidden) {
      setRow(null);
      return undefined;
    }
    let live = true;
    setRow(undefined);
    repos.getLilaDeudaAnterior(key)
      .then((data) => { if (live) setRow(data); })
      .catch(() => { if (live) setRow(null); });
    return () => { live = false; };
  }, [memberNumber, hidden]);

  const amount = hidden
    ? 'En administración'
    : (row === undefined ? '…' : ARS.format(row?.total || 0));
  const hint = row?.total > 0.009
    ? `Corte 3 nov 2026${row.periodos ? ` · ${row.periodos} períodos` : ''}`
    : 'Sin deuda al corte 3 nov 2026';

  return (
    <div>
      <div className="mp-balance-label">Deuda anterior</div>
      <div className="mp-balance-value">{amount}</div>
      <div className="mp-balance-hint">{hidden ? 'Corte 3 nov 2026' : hint}</div>
    </div>
  );
}
