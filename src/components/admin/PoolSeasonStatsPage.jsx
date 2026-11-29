import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Waves } from 'lucide-react';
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
  const [query, setQuery] = useState('');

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
  const needle = query.trim().toLowerCase();
  const missing = needle
    ? report.unpaid.filter((person) => (
      `${person.name} ${person.memberId}`.toLowerCase().includes(needle)
    ))
    : report.unpaid;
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
            El canon de pileta no es la cuota social y no lleva recargo.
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
                    <em>{day.amount > 0 ? money(day.amount) : '—'}</em>
                  </li>
                ))}
              </ul>
              {report.days.length ? (
                <ol className="pool-stats-days">
                  {report.days.slice(0, 6).map((day) => (
                    <li key={day.date}>
                      <span>{shortDate(day.date)}</span>
                      <strong>{day.people} {day.people === 1 ? 'persona' : 'personas'}</strong>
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

          <section className="glass-card pool-panel pool-day-book">
            <div className="pool-day-book-bar">
              <h3>No pagaron · {report.unpaid.length}</h3>
              <label className="pool-day-search">
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Buscar nombre o número"
                  aria-label="Buscar entre quienes no pagaron"
                />
              </label>
            </div>
            {missing.length === 0 ? (
              <p className="pool-stats-quiet">
                {report.unpaid.length === 0
                  ? 'No queda canon pendiente en el padrón activo.'
                  : 'Nadie con ese nombre o número.'}
              </p>
            ) : (
              <div className="table-container">
                <table className="admin-table pool-account-table">
                  <thead>
                    <tr>
                      <th>Socio</th>
                      <th>Edad</th>
                      <th>Canon</th>
                    </tr>
                  </thead>
                  <tbody>
                    {missing.slice(0, 40).map((person) => (
                      <tr key={person.memberId}>
                        <td>
                          <strong>{person.name}</strong>
                          <span className="pool-stats-num"> Nº {person.memberId}</span>
                        </td>
                        <td>{person.age == null ? '—' : person.age}</td>
                        <td>{money(person.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {missing.length > 40 ? (
              <p className="pool-stats-quiet">Se muestran 40. Afiná la búsqueda para el resto.</p>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
