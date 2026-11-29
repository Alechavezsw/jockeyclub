import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Trash2, Waves } from 'lucide-react';
import {
  poolAccessReportRows,
  poolDayStats,
  revokePoolAccess,
} from '../../domain/pool/poolAccess';
import { formatLongDateAR, todayISODateAR } from '../../lib/arDate';

/**
 * Libro del día de pileta. El cobro sigue en Pileta; acá se lee quién entró.
 */
export default function PoolDayIncomePage({
  poolAccesses = [],
  setPoolAccesses,
  formatCurrency,
}) {
  const navigate = useNavigate();
  const today = todayISODateAR();
  const [query, setQuery] = useState('');
  const money = typeof formatCurrency === 'function' ? formatCurrency : (value) => String(value ?? 0);

  const stats = useMemo(() => poolDayStats(poolAccesses, today), [poolAccesses, today]);
  const rows = useMemo(
    () => poolAccessReportRows(poolAccesses, { scope: 'day', today }),
    [poolAccesses, today],
  );
  const methods = useMemo(() => {
    const map = new Map();
    for (const row of rows) {
      if (row.status !== 'Activo') continue;
      const key = row.method || '—';
      const current = map.get(key) || { method: key, count: 0, amount: 0 };
      current.count += 1;
      current.amount += row.amount;
      map.set(key, current);
    }
    return [...map.values()];
  }, [rows]);
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? rows.filter((row) => (
      `${row.who} ${row.host} ${row.memberId} ${row.kind} ${row.method} ${row.status}`
        .toLowerCase()
        .includes(needle)
    ))
    : rows;

  const revoke = (id) => {
    if (typeof setPoolAccesses !== 'function') return;
    setPoolAccesses(revokePoolAccess(poolAccesses, id));
  };

  return (
    <div className="fade-in pool-day-page">
      <header className="pool-day-head">
        <div>
          <p className="pool-kicker"><Waves size={14} aria-hidden="true" /> Pileta</p>
          <h2 className="serif-font">Ingresos de hoy</h2>
          <p className="pool-day-date">{formatLongDateAR()}</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => navigate('/pileta')}
        >
          Cobrar en pileta
        </button>
      </header>

      <div className="pool-kpi-grid" aria-label="Totales de hoy">
        <article><span>Socios</span><strong>{stats.members}</strong></article>
        <article><span>Invitados</span><strong>{stats.guests}</strong></article>
        <article><span>Ingresos</span><strong>{stats.total}</strong></article>
        <article><span>Canon cobrado</span><strong>{money(stats.collected)}</strong></article>
      </div>

      {methods.length ? (
        <ul className="pool-day-methods" aria-label="Medios de pago">
          {methods.map((row) => (
            <li key={row.method}>
              <span>{row.method}</span>
              <strong>{row.count}</strong>
              <em>{row.amount > 0 ? money(row.amount) : '—'}</em>
            </li>
          ))}
        </ul>
      ) : null}

      <section className="glass-card pool-panel pool-day-book">
        <div className="pool-day-book-bar">
          <h3>Movimientos</h3>
          <label className="pool-day-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar nombre, número o medio"
              aria-label="Buscar en los ingresos de hoy"
            />
          </label>
        </div>
        <p className="pool-stats-note">
          Canon de pileta del día. No es la cuota social y no genera recargo.
        </p>

        {rows.length === 0 ? (
          <div className="pool-day-empty">
            <h3>Todavía no hay ingresos registrados.</h3>
            <p>Cuando alguien entre o pague el canon, el movimiento queda en esta página.</p>
            <button type="button" className="btn btn-primary" onClick={() => navigate('/pileta')}>
              Ir a pileta
            </button>
          </div>
        ) : (
          <div className="table-container">
            <table className="admin-table pool-account-table">
              <thead>
                <tr>
                  <th>Quién</th>
                  <th>Tipo</th>
                  <th>Anfitrión</th>
                  <th>Importe</th>
                  <th>Medio</th>
                  <th>Estado</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.who}</strong>
                      {row.memberId && row.kind === 'Socio' ? (
                        <span className="muted"> Nº {row.memberId}</span>
                      ) : null}
                    </td>
                    <td>{row.kind}</td>
                    <td>{row.host}</td>
                    <td>{row.amount > 0 ? money(row.amount) : '—'}</td>
                    <td>{row.method}</td>
                    <td>{row.status}</td>
                    <td>
                      {row.status === 'Activo' && typeof setPoolAccesses === 'function' ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          title="Revocar"
                          onClick={() => revoke(row.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!shown.length ? (
                  <tr>
                    <td colSpan={7} className="muted">Nadie coincide con esa búsqueda.</td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
