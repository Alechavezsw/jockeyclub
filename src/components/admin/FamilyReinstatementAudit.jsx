import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { repos } from '../../data/bootstrap';
import { formatInstantAR } from '../../lib/arDate';
import { canReactivateMember } from '../../domain/members/memberAdminActions';
import ModalDialog from '../ModalDialog';
import './FamilyReinstatementAudit.css';

const signals = {
  lila: 'LILA registra otro titular',
  baja_con_vinculo: 'Tenía un vínculo al darse de baja',
  titular_ausente: 'Titular ausente del padrón',
  cadena: 'El titular figura como integrante',
  titular_inactivo: 'Integrante operativo con titular de baja',
  integrante_sin_titular: 'Categoría de integrante sin titular externo',
  categoria: 'Categoría individual con vínculo familiar',
  baja_vigente: 'Ficha activa con baja efectiva',
  sin_fecha: 'Ficha no operativa sin fecha de baja válida',
};

function LinkEvidence({ row }) {
  return (
    <dl className="family-audit-evidence">
      <dt>Titular en Connect</dt><dd>{row.principal ? `Nº ${row.principal}` : 'Sin titular consignado'} {row.current_name}</dd>
      <dt>Titular en LILA</dt><dd>{row.lila ? `Nº ${row.lila}` : row.corte ? 'Sin titular consignado' : 'Sin ficha en el corte'} {row.corte && `· ${row.corte.split('-').reverse().join('/')}`}</dd>
      {row.prior && <><dt>Titular al dar la baja</dt><dd>Nº {row.prior}</dd></>}
    </dl>
  );
}

function CaseDecision({ row, action, onClose, onSaved, onRefresh }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const correct = action === 'corregir';
  const close = () => { if (!busy) onClose(); };

  async function submit(event) {
    event.preventDefault();
    if (busy || reason.trim().length < 8) return;
    setBusy(true);
    setError('');
    try {
      const result = await repos.resolveFamilyAuditCase(row, action, reason.trim());
      onSaved(result);
    } catch (err) {
      setError(err.message || 'No se pudo guardar la decisión.');
      setBusy(false);
    }
  }

  return (
    <ModalDialog labelledBy="family-audit-decision" onClose={close}>
      <form onSubmit={submit} className="family-audit-form">
        <h3 id="family-audit-decision">{correct ? 'Confirmar cambio de titular' : 'Conservar vínculo actual'}</h3>
        <strong>{row.full_name} · Nº {row.member_number}</strong>
        <LinkEvidence row={row} />
        {correct && <p>Esta ficha quedará vinculada a <strong>{row.target_name} · Nº {row.candidate}</strong> ({row.target_operational ? 'operativo' : 'de baja'}). Connect usará este vínculo para identificar el hogar en el portal, en los cobros y en los accesos.</p>}
        <label>Motivo y referencia del respaldo
          <textarea className="form-input" required minLength={8} maxLength={1000} value={reason} disabled={busy}
            onChange={e => setReason(e.target.value)} />
        </label>
        {error && <div role="alert">{error} <button type="button" className="btn btn-secondary btn-sm" onClick={onRefresh}>Volver a consultar</button></div>}
        <div className="household-integrity-summary">
          <button type="button" className="btn btn-secondary" onClick={close} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={busy || reason.trim().length < 8}>
            {busy ? 'Guardando…' : correct ? 'Confirmar cambio' : 'Registrar revisión'}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}

export default function FamilyReinstatementAudit({ onOpenProfile, onCorrected, onReactivate, onOpenLinks, reactivationEpoch = 0, initialMemberNumber = '' }) {
  const [status, setStatus] = useState(initialMemberNumber ? 'inactivos' : 'pendientes');
  const [search, setSearch] = useState(initialMemberNumber);
  const [input, setInput] = useState(initialMemberNumber);
  const [page, setPage] = useState(1);
  const [epoch, setEpoch] = useState(0);
  const [pack, setPack] = useState(null);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState(null);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let live = true;
    setPack(null);
    setError('');
    repos.listFamilyAuditCases({ status, search, page }).then(result => {
      if (live) setPack(result);
    }).catch(err => {
      if (live) setError(err.message || 'No se pudo consultar la auditoría.');
    });
    return () => { live = false; };
  }, [status, search, page, epoch, reactivationEpoch]);

  const refresh = () => { setDecision(null); setEpoch(n => n + 1); };
  const pages = Math.max(1, Math.ceil((pack?.total || 0) / 20));

  return (
    <section className="household-integrity-panel" aria-labelledby="family-audit-title">
      <header className="household-integrity-head">
        <div>
          <h3 className="serif-font" id="family-audit-title">Auditoría familiar de bajas y reincorporaciones</h3>
          <p className="household-integrity-lead">Compará el titular vigente con el corte de LILA y el vínculo registrado al dar la baja. Cada decisión se guarda para una sola ficha.</p>
        </div>
      </header>
      <form className="family-audit-filters" onSubmit={e => { e.preventDefault(); setPage(1); setSearch(input.trim()); setNotice(''); }}>
        <label>Estado de revisión
          <select className="form-input" value={status} onChange={e => { setStatus(e.target.value); setPage(1); setNotice(''); }}>
            <option value="pendientes">Pendientes</option><option value="inactivos">Todos los inactivos</option><option value="administrativos">Decisiones previas de Administración</option>
            <option value="revisados">Revisados desde la auditoría</option><option value="todos">Todos los casos</option>
          </select>
        </label>
        <label>Nombre, Nº de socio o titular
          <input className="form-input" type="search" value={input} onChange={e => setInput(e.target.value)} />
        </label>
        <button type="submit" className="btn btn-secondary btn-sm">Buscar</button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={refresh}>Actualizar</button>
        {onOpenLinks ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenLinks}>
            Vínculos y fichas
          </button>
        ) : null}
      </form>
      {notice && <p role="status">{notice}</p>}
      {error ? <p role="alert">{error}</p> : !pack ? <p role="status">Consultando el padrón…</p> : <>
        <p aria-live="polite">{pack.total ? `${pack.total.toLocaleString('es-AR')} casos · Página ${pack.page} de ${pages}` : 'No hay casos con este criterio.'}</p>
        <ul className="household-integrity-list">
          {pack.rows.map(row => (
            <li key={row.id} className="household-integrity-item">
              <Users size={16} aria-hidden />
              <div>
                <strong>{row.full_name} · Nº {row.member_number}</strong>
                <p>{row.operational ? 'Ficha operativa' : 'Ficha no operativa'}</p>
                <p>{row.signals.map(code => signals[code]).join(' · ')}</p>
                <LinkEvidence row={row} />
                {row.review ? <p>{row.review === 'corregir' ? `Titular corregido de ${row.reviewed_from || 'sin titular'} a Nº ${row.reviewed_to}` : 'Vínculo conservado'} · {formatInstantAR(row.reviewed_at)} · {row.reviewer_name || row.reviewed_by} · {row.review_reason}</p>
                  : row.decision ? <p>Decisión administrativa registrada{row.decision_at && ` el ${formatInstantAR(row.decision_at)}`} · {row.decision}</p>
                  : !row.signals.length ? <p>Sin observaciones de vínculo.</p>
                  : row.block_reason ? <p>{row.block_reason}</p> : <p>Titular a verificar · {row.target_name} · Nº {row.candidate}</p>}
                {row.review && row.review_current === false && <p>La ficha cambió desde esta revisión.</p>}
              </div>
              <div className="household-integrity-actions">
                {row.signals.length > 0 && !row.review && !row.decision && <>
                  {!row.block_reason && <button type="button" className="btn btn-primary btn-sm" onClick={() => setDecision({ row, action: 'corregir' })}>Revisar corrección</button>}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDecision({ row, action: 'conservar' })}>Conservar vínculo</button>
                </>}
                {onReactivate && row.operational === false && !row.tier?.includes('no_socio') && canReactivateMember({ status: row.status, bajaFecha: row.baja }) &&
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => onReactivate({
                    id: row.id, memberId: row.member_number, name: row.full_name, status: row.status,
                    bajaFecha: row.baja, familyPrincipalNumber: row.principal,
                  })}>Iniciar reincorporación</button>}
                {onOpenProfile && <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenProfile(row.member_number)}>Ver ficha</button>}
              </div>
            </li>
          ))}
        </ul>
        {pages > 1 && <div className="household-integrity-pager">
          <button className="btn btn-secondary btn-sm" disabled={pack.page <= 1} onClick={() => setPage(pack.page - 1)}>Anterior</button>
          <button className="btn btn-secondary btn-sm" disabled={pack.page >= pages} onClick={() => setPage(pack.page + 1)}>Siguiente</button>
        </div>}
      </>}
      {decision && <CaseDecision {...decision} onClose={() => setDecision(null)} onRefresh={refresh} onSaved={result => {
        if (decision.action === 'corregir') onCorrected?.(result);
        setNotice(`Nº ${decision.row.member_number} · ${decision.action === 'corregir' ? 'Cambio de titular registrado.' : 'Revisión registrada. Se conserva el vínculo.'}`);
        refresh();
      }} />}
    </section>
  );
}
