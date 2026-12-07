import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import ModalDialog from '../ModalDialog';

function RecoveryDecision({ row, onClose, onSaved, onRefresh, formatCurrency }) {
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const finish = row.operation === 'finish';
  const ready = !stale && confirmed && reason.trim().length >= 8 && evidence.trim().length >= 8;
  async function submit(e) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setError('');
    try {
      const result = await repos.recoverFamilyPrincipalMigration(row.id, {
        action: row.operation, reason: reason.trim(), evidence: evidence.trim(),
        expectedBalance: row.outstanding_balance, expectedUpdatedAt: row.updated_at, requestId,
      });
      onSaved(result);
    } catch (err) {
      const message = err.message || 'No se pudo completar la operación.';
      setError(message);
      if (/ficha o el saldo cambi[oó]|ficha cambi[oó]|volv[eé] a revisar/i.test(message)) setStale(true);
      setBusy(false);
    }
  }
  return <ModalDialog labelledBy="migration-recovery-title" onClose={() => { if (!busy) onClose(); }}>
    <form className="family-audit-form" onSubmit={submit}>
      <h3 id="migration-recovery-title">{finish ? 'Volver al circuito normal' : 'Recuperar titular por migración'}</h3>
      <strong>{row.full_name} · Nº {row.member_number}</strong>
      <p>{row.active_dependents} integrantes activos · Saldo actual: {formatCurrency(Number(row.outstanding_balance))}</p>
      <p>{finish ? 'Se retoma la liquidación social desde el próximo mes. Si existe deuda social o un saldo sin conciliar, se exige regularización o acuerdo vigente. El tenis comprobado no bloquea el cierre.' : 'Se recupera únicamente la condición operativa, sin nuevas cuotas sociales.'} No se alteran saldos, pagos ni vínculos. Los servicios mantienen sus propias reglas.</p>
      <label>Motivo de la decisión<textarea className="form-input" value={reason} onChange={e=>setReason(e.target.value)} required minLength={8} maxLength={1000} disabled={busy}/></label>
      <label>Referencia de evidencia<textarea className="form-input" value={evidence} onChange={e=>setEvidence(e.target.value)} required minLength={8} maxLength={1000} disabled={busy}/></label>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo la revisión individual y la autorización administrativa.</label>
      {error && <p role="alert">{error}</p>}
      {stale && <button type="button" className="btn btn-secondary btn-sm" onClick={onRefresh}>Volver a consultar ficha</button>}
      <div className="household-integrity-summary">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancelar</button>
        <button type="submit" className="btn btn-primary" disabled={!ready || busy}>{busy ? 'Registrando…' : finish ? 'Confirmar retorno' : 'Confirmar recuperación'}</button>
      </div>
    </form>
  </ModalDialog>;
}

export default function FamilyMigrationRecoveryPanel({ formatCurrency, onChanged }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [epoch, setEpoch] = useState(0);
  const [search, setSearch] = useState('');
  const [target, setTarget] = useState(null);
  useEffect(() => {
    let live = true;
    setRows(null); setError('');
    repos.listFamilyMigrationRecoveryCandidates().then(data=>{if(live)setRows(data);})
      .catch(err=>{if(live)setError(err.message || 'No se pudo consultar la cola.');});
    return ()=>{live=false;};
  }, [epoch]);
  const visible = (rows || []).filter(row => (row.member_number + ' ' + row.full_name).toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="household-integrity-panel" aria-labelledby="family-migration-heading">
    <header className="household-integrity-head"><div>
      <h3 className="serif-font" id="family-migration-heading">Recuperación de titulares por migración</h3>
      <p className="household-integrity-lead">Candidatos para revisión individual, no errores confirmados. Las bajas documentadas se tramitan por la vía habitual. No hay acciones masivas.</p>
    </div><button type="button" className="btn btn-secondary btn-sm" onClick={()=>setEpoch(n=>n+1)}>Actualizar</button></header>
    <label>Buscar titular <input className="form-input" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    {notice && <p role="status">{notice}</p>}
    {error ? <p role="alert">{error}</p> : rows === null ? <p role="status">Consultando…</p> : <>
      <p>{visible.length} de {rows.length} candidatos.</p>
      <ul className="household-integrity-list">{visible.map(row=><li className="household-integrity-item" key={row.id}>
        <div><strong>{row.full_name} · Nº {row.member_number}</strong>
          <p>{row.active_dependents} integrantes activos · Saldo {formatCurrency(Number(row.outstanding_balance))}</p>
          <p>{row.operation === 'finish' ? 'Recuperación abierta, cuota social protegida' : 'Titular inactivo sin baja documentada'}</p>
        </div><button type="button" className="btn btn-secondary btn-sm" onClick={()=>setTarget(row)}>{row.operation === 'finish' ? 'Volver al circuito normal' : 'Revisar recuperación'}</button>
      </li>)}</ul>
    </>}
    {target && <RecoveryDecision row={target} formatCurrency={formatCurrency} onClose={()=>setTarget(null)} onRefresh={()=>{setTarget(null); setEpoch(n=>n+1);}} onSaved={result=>{
      setTarget(null); setNotice('Operación registrada. Saldo conservado: '+formatCurrency(Number(result.balance_after))+(result.resume_from ? ' · Liquidación desde '+result.resume_from : ''));
      setEpoch(n=>n+1); onChanged?.();
    }}/>}
  </section>;
}
