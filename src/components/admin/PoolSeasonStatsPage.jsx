import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Waves } from 'lucide-react';
import { buildPoolSeasonReport } from '../../domain/pool/poolSeasonReport';
import { todayISODateAR } from '../../lib/arDate';

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

function shortDate(iso) {
  const [year, month, day] = String(iso || '').slice(0, 10).split('-');
  if (!year || !month || !day) return iso || '';
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

function bandTotal(band) {
  return band.paid + band.unpaid + band.free;
}

/**
 * Estadística de la temporada de pileta. No cobra.
 */
export default function PoolSeasonStatsPage({
  members = [],
  poolAccesses = [],
  poolSettings = {},
  formatCurrency,
}) {
  const navigate = useNavigate();
  const today = todayISODateAR();
  const money = typeof formatCurrency === 'function' ? formatCurrency : (value) => String(value ?? 0);
  const report = useMemo(
    () => buildPoolSeasonReport({
      members,
      accesses: poolAccesses,
      today,
      settings: poolSettings,
    }),
    [members, poolAccesses, today, poolSettings],
  );

  const peakPeople = Math.max(1, ...report.weekdays.map((day) => day.people));
  const peakAge = Math.max(1, ...report.ages.map(bandTotal));
  const empty = report.paid.length + report.unpaid.length + report.freeCount === 0 && report.collected === 0;

  return (
    <div className="fade-in pool-day-page pool-stats-page">
      <header className="pool-day-head">
        <div>
          <p className="pool-kicker"><Waves size={14} aria-hidden="true" /> Pileta</p>
          <h2 className="serif-font">Estadística</h2>
          <p className="pool-day-date">
            Temporada {shortDate(report.open)} – {shortDate(report.close)}
            {report.live ? '' : ' · temporada anterior'}
          </p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => navigate('/pileta')}>
          Cobrar en pileta
        </button>
      </header>

      {empty ? (
        <section className="glass-card pool-panel pool-day-empty">
          <h3>Todavía no hay movimiento de temporada.</h3>
          <p>Cuando se cobre un canon o entre alguien, esta página arma edades, días y lo que falta cobrar.</p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('/pileta')}>
            Ir a pileta
          </button>
        </section>
      ) : (
        <>
          <section className="pool-stats-lead" aria-label="Resumen de la temporada">
            <p>
              <strong>{report.paid.length}</strong>
              <span>pagaron</span>
            </p>
            <p>
              <strong>{money(report.collected)}</strong>
              <span>entró</span>
            </p>
            <p>
              <strong>{report.unpaid.length}</strong>
              <span>no pagaron · {money(report.due)}</span>
            </p>
            <p>
              <strong>{report.freeCount}</strong>
              <span>sin cargo</span>
            </p>
          </section>
          <p className="pool-stats-note">
            El derecho a pileta no es la cuota social y no lleva recargo.
            {' '}
            {report.memberVisits} ingresos de socios y {report.guestVisits} de invitados en la temporada.
          </p>

          <div className="pool-stats-split">
            <section className="glass-card pool-panel" aria-label="Días de la semana">
              <h3>Días</h3>
              <ul className="pool-stats-lanes">
                {report.weekdays.map((day) => (
                  <li key={day.label}>
                    <div className="pool-stats-lane" aria-hidden="true">
                      <i style={{ height: `${Math.round((day.people / peakPeople) * 100)}%` }} />
                    </div>
                    <strong>{day.people}</strong>
                    <span>{day.label.slice(0, 3)}</span>
                  </li>
                ))}
              </ul>
              {report.days.length ? (
                <ol className="pool-stats-days">
                  {report.days.slice(0, 6).map((day) => (
                    <li key={day.date}>
                      <span>{shortDate(day.date)}</span>
                      <strong>{day.people} {day.people === 1 ? 'asistente' : 'asistentes'}</strong>
                      <em>{day.amount > 0 ? money(day.amount) : '—'}</em>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="pool-stats-quiet">Ningún día con ingreso en esta temporada.</p>
              )}
            </section>

            <section className="glass-card pool-panel" aria-label="Edades">
              <h3>Edades</h3>
              <ul className="pool-stats-ages">
                {report.ages.map((band) => {
                  const total = bandTotal(band);
                  return (
                    <li key={band.id}>
                      <span>{band.label}</span>
                      <div className="pool-stats-agebar" aria-hidden="true">
                        <i className="is-paid" style={{ width: `${(band.paid / peakAge) * 100}%` }} />
                        <i className="is-due" style={{ width: `${(band.unpaid / peakAge) * 100}%` }} />
                        <i className="is-free" style={{ width: `${(band.free / peakAge) * 100}%` }} />
                      </div>
                      <strong>{total}</strong>
                    </li>
                  );
                })}
              </ul>
              <p className="pool-stats-legend">
                <i className="is-paid" /> Pagaron
                <i className="is-due" /> No pagaron
                <i className="is-free" /> Sin cargo
                {report.withoutAge ? ` · ${report.withoutAge} sin fecha de nacimiento` : ''}
              </p>
            </section>
          </div>

          <section className="glass-card pool-panel" aria-label="Flujos por medio">
            <h3>Flujos</h3>
            {report.flows.length ? (
              <ul className="pool-stats-flows">
                {report.flows.map((row) => (
                  <li key={row.method}>
                    <span>{row.method}</span>
                    <strong>{money(row.amount)}</strong>
                    <em>{row.count} {row.count === 1 ? 'cobro' : 'cobros'}</em>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pool-stats-quiet">Todavía no entró dinero de canon en esta temporada.</p>
            )}
          </section>

          <section className="pool-unpaid-mark" aria-label="Socios sin canon">
            <p className="pool-unpaid-mark-num">{report.unpaid.length}</p>
          </section>
        </>
      )}
    </div>
  );
}
