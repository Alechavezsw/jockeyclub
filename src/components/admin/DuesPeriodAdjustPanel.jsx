import { useState } from 'react';
import { duesMonthLabel } from '../../domain/members/duesImputations';
import { todayISODateAR } from '../../lib/arDate';
import { correctionAmount, correctionMonthRange } from './memberDuesCorrectionDraft';

/** Editor de borrador. Todos los meses se guardan en una única operación del servidor. */
export default function DuesPeriodAdjustPanel({
  rows = [], onChange, coveredDueOns = [], disabled = false, formatCurrency, today = todayISODateAR(), dueDay = 10,
}) {
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [amount, setAmount] = useState('');
  const [mode, setMode] = useState('fixed');
  const [error, setError] = useState('');
  const patch = (dueOn, change) => {
    setError('');
    onChange(rows.map(row => row.dueOn === dueOn ? { ...row, ...change } : row));
  };
  const add = () => {
    try {
      const capital = correctionAmount(amount);
      if (!(capital > 0)) throw new Error('Ingresá el importe de los meses que vas a agregar.');
      const dueOns = correctionMonthRange(from, through || from, today, dueDay);
      if (dueOns.some(dueOn => coveredDueOns.some(covered => covered.slice(0, 7) === dueOn.slice(0, 7)))) {
        throw new Error('El rango incluye un mes saldado. Seleccioná únicamente los meses pendientes.');
      }
      const newDates = dueOns.filter(dueOn => !rows.some(row => row.dueOn.slice(0, 7) === dueOn.slice(0, 7)));
      if (!newDates.length) throw new Error('Esos meses ya están en la lista. Podés corregirlos allí.');
      onChange([...rows, ...newDates.map(dueOn => ({ dueOn, capital: String(capital), amountMode: mode,
        action: 'set', originalCapital: 0, existing: false, covered: false }))]
        .sort((a, b) => a.dueOn.localeCompare(b.dueOn)));
      setError(''); setFrom(''); setThrough('');
    } catch (err) { setError(err.message); }
  };
  return <section aria-label="Meses de la corrección" className="dues-correction-editor">
    <h3>Meses e importes</h3>
    {rows.length ? <ul className="dues-correction-rows">
      {rows.map(row => <li key={row.dueOn} className={row.action === 'remove' ? 'is-removed' : ''}>
        <div><strong>{duesMonthLabel(row.dueOn)}</strong>
          <small>{row.covered ? 'Mes saldado' : row.existing
            ? `Pendiente actual ${formatCurrency(row.originalCapital)}` : 'Mes agregado al borrador'}</small></div>
        <label><span>Importe</span><input className="form-input" inputMode="decimal"
          aria-label={`Importe de ${duesMonthLabel(row.dueOn)}`} value={row.capital}
          disabled={disabled || row.action === 'remove' || row.covered}
          onChange={event => patch(row.dueOn, { capital: event.target.value, action: 'set' })} /></label>
        <label><span>Tratamiento</span><select className="form-input" value={row.amountMode}
          aria-label={`Tratamiento de ${duesMonthLabel(row.dueOn)}`}
          disabled={disabled || row.action === 'remove' || row.covered}
          onChange={event => patch(row.dueOn, { amountMode: event.target.value, action: 'set' })}>
          <option value="fixed">Importe final acordado</option><option value="tariff">Tarifa y mora ordinarias</option>
        </select></label>
        {row.existing ? <label className="dues-correction-check"><input type="checkbox"
          checked={row.action === 'remove'} disabled={disabled || row.covered}
          onChange={event => patch(row.dueOn, { action: event.target.checked ? 'remove' : 'keep',
            capital: String(row.originalCapital) })} />No lo debe</label>
          : <button type="button" className="btn btn-secondary btn-sm" disabled={disabled}
            onClick={() => onChange(rows.filter(item => item.dueOn !== row.dueOn))}>Quitar del borrador</button>}
      </li>)}
    </ul> : <p>No hay meses pendientes registrados. Podés agregar los que estén confirmados.</p>}
    <fieldset disabled={disabled} className="dues-correction-add">
      <legend>Agregar meses confirmados</legend>
      <label><span>Desde</span><input className="form-input" type="month" max={today.slice(0, 7)}
        aria-label="Agregar desde el mes" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label><span>Hasta</span><input className="form-input" type="month" max={today.slice(0, 7)}
        aria-label="Agregar hasta el mes" value={through} onChange={event => setThrough(event.target.value)} /></label>
      <label><span>Importe por mes</span><input className="form-input" inputMode="decimal"
        aria-label="Importe de los meses nuevos" value={amount} onChange={event => setAmount(event.target.value)} /></label>
      <label><span>Tratamiento</span><select className="form-input" value={mode}
        aria-label="Tratamiento de los meses nuevos" onChange={event => setMode(event.target.value)}>
        <option value="fixed">Importe final acordado</option><option value="tariff">Tarifa y mora ordinarias</option>
      </select></label>
      <button type="button" className="btn btn-secondary" onClick={add}>Agregar meses</button>
    </fieldset>
    <p className="dues-correction-note">Los importes finales ya incluyen lo acordado para ese mes. La vista previa confirma qué podrá cobrar Caja.</p>
    {error && <p role="alert" className="dues-correction-error">{error}</p>}
  </section>;
}
