import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import ModalDialog from '../ModalDialog';

function RecoveryDecision({ row, onClose, onSaved, onRefresh, formatCurrency }) {
  const [evidence, setEvidence] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const finish = row.operation === 'finish';
  const reason = finish ? 'Retorno al circuito normal autorizado individualmente' : 'Recuperación por migración autorizada individualmente';
  const ready = !stale && evidence.trim().length >= 8;
  async function submit(e) {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setSubmitted(true); setError('');
    try {
      const result = await repos.recoverFamilyPrincipalMigration(row.id, {
        action: finish ? 'finish' : 'recover_and_resume', reason, evidence: evidence.trim(),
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
      <h3 id="migration-recovery-title">{finish ? 'Volver al circuito normal' : 'Recuperar titular'}</h3>
      <strong>{row.full_name} · Nº {row.member_number}</strong>
      <p>{row.active_dependents} integrantes activos · Saldo actual: {formatCurrency(Number(row.outstanding_balance))}</p>
      <p>{finish ? 'La cuota social vuelve a liquidarse desde el próximo mes. Si hay deuda social o un saldo sin conciliar, se requiere regularización o acuerdo vigente. El tenis comprobado no bloquea el cierre.' : 'El titular vuelve a estar activo, conserva su saldo y retoma la liquidación social desde el próximo mes. No se generan cuotas retroactivas.'}</p>
      <p><strong>Se conservan el saldo, los pagos y el grupo familiar.</strong> Los servicios siguen su circuito habitual.</p>
      <label>Motivo y respaldo administrativo<textarea className="form-input" value={evidence} onChange={e=>setEvidence(e.target.value)} placeholder={finish ? 'Ej.: revisión de cuenta y acuerdo vigente Nº…' : 'Ej.: error de migración verificado en padrón o expediente…'} required minLength={8} maxLength={1000} disabled={busy || submitted}/></label>
      <p>Al confirmar, autorizás esta decisión para este titular. Queda registrada en auditoría.</p>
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
      <h3 className="serif-font" id="family-migration-heading">Titulares · recuperación y retorno</h3>
      <p className="household-integrity-lead">Revisá cada titular y conservá su deuda y su grupo. Las bajas documentadas siguen por reincorporación habitual.</p>
    </div><button type="button" className="btn btn-secondary btn-sm" onClick={()=>setEpoch(n=>n+1)}>Actualizar</button></header>
    <label>Buscar titular <input className="form-input" type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    {notice && <p role="status">{notice}</p>}
    {error ? <p role="alert">{error}</p> : rows === null ? <p role="status">Consultando…</p> : <>
      <p>{visible.length} de {rows.length} candidatos.</p>
      {visible.length === 0 && <p>{search.trim() ? 'No hay coincidencias.' : 'No hay titulares pendientes de revisión.'}</p>}
      <ul className="household-integrity-list">{visible.map(row=><li className="household-integrity-item" key={row.id}>
        <div><strong>{row.full_name} · Nº {row.member_number}</strong>
          <p>{row.active_dependents} integrantes activos · Saldo {formatCurrency(Number(row.outstanding_balance))}</p>
          <p>{row.operation === 'finish' ? 'Activo · cuota social protegida' : 'Inactivo · verificar migración y recuperar'}</p>
        </div><button type="button" className="btn btn-secondary btn-sm" onClick={()=>setTarget(row)}>{row.operation === 'finish' ? 'Volver al circuito normal' : 'Recuperar titular'}</button>
      </li>)}</ul>
    </>}
    {target && <RecoveryDecision row={target} formatCurrency={formatCurrency} onClose={()=>setTarget(null)} onRefresh={()=>{setTarget(null); setEpoch(n=>n+1);}} onSaved={result=>{
      setTarget(null); setNotice('Operación registrada. Saldo conservado: '+formatCurrency(Number(result.balance_after))+(result.resume_from ? ' · Liquidación desde '+result.resume_from : ''));
      setEpoch(n=>n+1); onChanged?.();
    }}/>}
  </section>;
}
