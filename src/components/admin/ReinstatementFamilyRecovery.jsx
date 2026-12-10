import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';

export function FamilyMemberSearch({ label, exclude, onPick, initialNumber = '' }) {
  const [query, setQuery] = useState(initialNumber);
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function search() {
    setBusy(true); setError(''); setHits(null);
    try {
      const rows = await repos.searchMembersHistorical(query.trim(), { limit: 20 });
      setHits(rows.filter(person => !exclude.includes(person.id)));
    } catch (err) { setError(err?.message || 'No se pudo consultar el padrón.'); }
    finally { setBusy(false); }
  }
  const available = hits?.filter(person => !exclude.includes(person.id));
  return <div>
    <label className="form-group">{label}
      <input className="form-input" value={query} disabled={busy} onChange={e => { setQuery(e.target.value); setHits(null); }}
        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); if (!busy && query.trim().length >= 2) search(); } }} /></label>
    <button type="button" className="btn btn-secondary btn-sm" onClick={search} disabled={busy || query.trim().length < 2}>
      {busy ? 'Buscando…' : 'Buscar en el padrón'}</button>
    {available?.length === 0 && <p role="status">Sin coincidencias disponibles. Probá con el número de socio.</p>}
    {available?.map(person => <div key={person.id} className="family-recovery-person">
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => onPick(person)}>{person.name} · Nº {person.memberId}</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </div>;
}

const SUGGESTION_REASON = {
  misma_baja_y_apellido: 'Misma fecha de baja familiar y mismo apellido que el titular',
  hermano_misma_baja_y_apellido: 'Misma fecha de baja y apellido que otro integrante sugerido',
  uno_de_varios_candidatos: 'Misma fecha de baja y apellido, pero hay otro titular posible',
  padron_lila_agosto: 'Figuraba en este grupo en el padrón de LILA de agosto',
};

function SuggestedMembers({ member, household, promote, onAdd, onCheckingChange }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [checkingId, setCheckingId] = useState(null);
  const [rejected, setRejected] = useState(null);
  useEffect(() => {
    let alive = true;
    if (typeof repos.suggestReinstatementMembers !== 'function') return undefined;
    repos.suggestReinstatementMembers(member.id)
      .then(list => { if (alive) setRows(list); })
      .catch(err => { if (alive) setError(err?.message || 'No se pudieron consultar los integrantes sugeridos.'); });
    return () => { alive = false; };
  }, [member.id]);
  async function confirm(row) {
    if (checkingId || household.some(person => person.id === row.id)) return;
    setCheckingId(row.id);
    setRejected(null);
    onCheckingChange(true);
    try {
      const person = await repos.reviewReinstatementMember(member.id, row.id, promote, null);
      const evidence = SUGGESTION_REASON[row.method] || 'Sugerencia de LILA por baja familiar';
      onAdd({ ...person, reason: `${evidence} (confirmado en el trámite)` });
    } catch (err) {
      setRejected({ id: row.id, message: err?.message || 'No se pudo confirmar este integrante.' });
    } finally {
      setCheckingId(null);
      onCheckingChange(false);
    }
  }

  const visible = rows?.filter(row => !household.some(person => person.id === row.id && !person.staged)) || [];
  if (error) return <p className="family-reinstatement-error" role="alert">{error}</p>;
  if (!visible.length) return null;
  return <div className="family-recovery-suggestions" role="group" aria-label="Integrantes sugeridos">
    <p><strong>Integrantes sugeridos</strong> · Confirmá a quienes correspondan a este grupo.</p>
    {visible.map(row => <div key={row.id} className="family-recovery-person">
      <div>
        <strong>{row.name} · Nº {row.memberNumber}</strong>
        <p>{SUGGESTION_REASON[row.method] || 'Sugerido por la baja familiar'}{row.bajaFecha ? ` · baja ${row.bajaFecha.split('-').reverse().join('/')}` : ''}</p>
        {rejected?.id === row.id && <p role="alert" className="family-reinstatement-error">{rejected.message}</p>}
      </div>
      {household.some(person => person.id === row.id && person.staged)
        ? <span role="status" aria-label={`${row.name} confirmado en el trámite`}>Confirmado</span>
        : <button type="button" className="btn btn-emerald btn-sm" aria-label={`Confirmar a ${row.name} · Nº ${row.memberNumber}`}
          disabled={checkingId !== null} onClick={() => confirm(row)}>{checkingId === row.id ? 'Confirmando…' : 'Confirmar'}</button>}
    </div>)}
  </div>;
}

export default function ReinstatementFamilyRecovery({ member, household, promote, onPromote, onAdd, initialNumber, checking, onCheckingChange }) {
  const [mode, setMode] = useState(initialNumber ? 'search' : '');
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [reason, setReason] = useState('');
  const number = member.memberNumber;
  const exclude = household.map(person => person.id);

  async function findHistory() {
    setMode('history'); setBusy(true); setError(''); setRows(null); setSelected(null);
    try {
      const matches = [];
      let page = 1;
      while (true) {
        const result = await repos.listFamilyAuditCases({ status: 'todos', search: number, page });
        if (!Array.isArray(result?.rows)) throw new Error('No se pudo verificar el historial familiar.');
        matches.push(...result.rows.filter(row => !exclude.includes(row.id)
          && [row.candidate, row.lila, row.prior].includes(number)));
        if (!result.rows.length || result.page !== page || page * 20 >= result.total) break;
        page += 1;
      }
      setRows(matches);
    } catch (err) { setError(err?.message || 'No se pudo consultar el historial familiar.'); }
    finally { setBusy(false); }
  }

  async function select(id, version = null) {
    setBusy(true); setError(''); setSelected(null); setReason('');
    try { setSelected(await repos.reviewReinstatementMember(member.id, id, promote, version)); }
    catch (err) { setError(err?.message || 'No se pudo revisar esta ficha.'); }
    finally { setBusy(false); }
  }

  const remaining = rows?.filter(row => !exclude.includes(row.id));
  return <fieldset className="family-reinstatement-household" disabled={busy || checking}>
    <legend>Recuperar grupo familiar</legend>
    {member.tier === 'socio_individual' && !member.categoryCorrection &&
      <label className="family-reinstatement-choice"><input type="checkbox" checked={promote}
        disabled={household.some(person => person.staged)} onChange={e => { onPromote(e.target.checked); setSelected(null); setError(''); }} />
        Pasar a Socio Familiar (Titular) al confirmar</label>}
    <SuggestedMembers key={member.id} member={member} household={household} promote={promote} onCheckingChange={onCheckingChange}
      onAdd={person => { setSelected(null); setError(''); onAdd(person); }} />
    <div className="family-recovery-actions">
      <button type="button" className="btn btn-secondary btn-sm" onClick={findHistory}>Buscar grupo anterior</button>
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setMode('search'); setSelected(null); setError(''); }}>Vincular una ficha existente</button>
    </div>
    {busy && <p role="status">Consultando el grupo…</p>}
    {mode === 'search' && <FamilyMemberSearch label="Buscar integrante por número, nombre o DNI" exclude={exclude}
      initialNumber={initialNumber} onPick={person => select(person.id)} />}
    {mode === 'history' && remaining?.length === 0 && <p role="status">No se encontraron otros integrantes documentados. Podés buscar una ficha existente en este trámite.</p>}
    {mode === 'history' && remaining?.map(row => <div key={row.id} className="family-recovery-person">
      <strong>{row.full_name} · Nº {row.member_number}</strong>
      {row.review || row.decision || !row.signals?.length || row.block_reason || row.candidate !== number ? <p>{row.block_reason || row.review_reason || row.decision || 'Los antecedentes requieren revisión de titularidad.'}</p>
        : <button type="button" className="btn btn-secondary btn-sm" onClick={() => select(row.id, row.version)}>Revisar vínculo</button>}
    </div>)}
    {selected && <div>
      <p>{selected.name} · Nº {selected.memberNumber} · {selected.toLabel}</p>
      <label className="form-group">Motivo para vincular a {selected.name} con {member.name}
        <input className="form-input" value={reason} onChange={e => setReason(e.target.value)} minLength={8} maxLength={1000} /></label>
      <button type="button" className="btn btn-emerald" onClick={() => {
        onAdd({ ...selected, reason: reason.trim() }); setSelected(null); setReason('');
      }} disabled={reason.trim().length < 8}>Sumar al trámite</button>
    </div>}
    {error && <p className="family-reinstatement-error" role="alert">{error}</p>}
  </fieldset>;
}
