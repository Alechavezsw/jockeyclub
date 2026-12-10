import { useState } from 'react';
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

export default function ReinstatementFamilyRecovery({ member, household, promote, onPromote, onAdd, initialNumber }) {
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
  return <fieldset className="family-reinstatement-household" disabled={busy}>
    <legend>Recuperar grupo familiar</legend>
    {member.tier === 'socio_individual' && !member.categoryCorrection &&
      <label className="family-reinstatement-choice"><input type="checkbox" checked={promote}
        disabled={household.some(person => person.staged)} onChange={e => { onPromote(e.target.checked); setSelected(null); setError(''); }} />
        Pasar a Socio Familiar (Titular) al confirmar</label>}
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
