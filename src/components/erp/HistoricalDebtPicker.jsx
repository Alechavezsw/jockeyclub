import { useEffect, useState } from 'react';
import { listHistoricalDuesMembers } from '../../data/repos';

export default function HistoricalDebtPicker({ onPick }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    listHistoricalDuesMembers().then(list => {
      if (active) setRows(list);
    }).catch(err => {
      if (active) setError(err?.message || 'No se pudo cargar la lista.');
    });
    return () => { active = false; };
  }, [open]);
  return (
    <div className="consult-debt-hint">
      <button type="button" className="btn btn-secondary" aria-expanded={open} onClick={() => {
        setError('');
        setRows(null);
        setOpen(!open);
      }}>
        {open ? 'Cerrar lista' : 'Ver socios con saldo histórico'}
      </button>
      {open && (error ? <p role="alert">{error}</p> : rows === null
        ? <p role="status">Consultando el libro…</p>
        : rows.length === 0 ? <p>No hay saldos históricos sin período en el libro.</p> : (
          <label className="form-label">
            Elegir socio con saldo histórico
            <select className="form-input" value="" onChange={event => {
              const member = rows.find(row => row.memberId === event.target.value);
              if (member) onPick(member);
            }}>
              <option value="">Seleccioná una de las {rows.length} fichas</option>
              {rows.map(row => <option key={row.memberId} value={row.memberId}>{row.name} · Nº {row.memberId}</option>)}
            </select>
          </label>
        ))}
    </div>
  );
}
