import { useState } from 'react';
import { coloniaGateDocument } from '../data/repos/colonia';
import { coloniaGateStatus } from '../domain/colonia/coloniaGateAttendance';

export default function ColoniaGateDocument({operatorName}) {
  const [document,setDocument]=useState('');
  const [match,setMatch]=useState(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const digits=document.replace(/[.\s]/g,'');

  async function consult(confirm) {
    if (busy || !/^[0-9]{6,9}$/.test(digits)) return;
    setBusy(true);
    setError('');
    try {
      setMatch(await coloniaGateDocument(digits, confirm ? match : null,operatorName));
    } catch (err) {
      setMatch(null);
      setError(err.message || 'No se pudo consultar la asistencia. Volvé a buscar el DNI.');
    } finally {setBusy(false);}
  }
  const status=coloniaGateStatus(match);
  return <details className="access-manual">
    <summary>Asistencia de Colonia por DNI</summary>
    <form onSubmit={e=>{e.preventDefault();void consult(false);}}>
      <label htmlFor="colonia-gate-dni">DNI del alumno no socio</label>
      <div className="access-manual-row">
        <input id="colonia-gate-dni" className="form-input" inputMode="numeric" autoComplete="off" value={document}
          disabled={busy} onChange={e=>{setDocument(e.target.value);setMatch(null);setError('');}}/>
        <button type="submit" className="btn btn-secondary" disabled={busy || !/^[0-9]{6,9}$/.test(digits)}>Buscar inscripción</button>
      </div>
    </form>
    {match && <p role="status">{[match.student,status].filter(Boolean).join(' · ')}</p>}
    {match?.enrollment_id && !status && <button type="button" className="btn btn-primary" disabled={busy} onClick={()=>consult(true)}>Marcar presente en Colonia</button>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
