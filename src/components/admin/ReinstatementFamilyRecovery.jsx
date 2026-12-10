import { useState } from 'react';
import { repos } from '../../data/bootstrap';

export default function ReinstatementFamilyRecovery({ member, household, onRefresh }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [reason, setReason] = useState('');
  const number = member.memberNumber;
  const profile = `/panel/members/${encodeURIComponent(number)}`;

  async function findHistory() {
    setBusy(true); setError(''); setRows(null); setSelected(null); setReason('');
    try {
      const linked = new Set(household.map(person => person.memberNumber));
      const matches = [];
      let page = 1;
      while (true) {
        const result = await repos.listFamilyAuditCases({ status: 'todos', search: number, page });
        if (!Array.isArray(result?.rows)) throw new Error('No se pudo verificar el historial familiar.');
        matches.push(...result.rows.filter(row => !linked.has(row.member_number)
          && [row.candidate, row.lila, row.prior].includes(number)));
        if (!result.rows.length || result.page !== page || page * 20 >= result.total) break;
        page += 1;
      }
      setRows(matches);
    } catch (err) { setError(err?.message || 'No se pudo consultar el historial familiar.'); }
    finally { setBusy(false); }
  }

  async function restore() {
    if (!selected || reason.trim().length < 8 || busy) return;
    setBusy(true); setError('');
    try {
      await repos.resolveFamilyAuditCase(selected, 'corregir', reason.trim());
      await onRefresh();
    } catch (err) { setError(err?.message || 'No se pudo recuperar el vínculo. Volvé a consultar los antecedentes.'); }
    finally { setBusy(false); }
  }

  return <fieldset className="family-reinstatement-household" disabled={busy}>
    <legend>Recuperar grupo familiar</legend>
    {household.length === 1 && <p>Solo figura el titular. Buscá sus integrantes en LILA y en el historial de bajas.</p>}
    <div className="family-recovery-actions">
      <button type="button" className="btn btn-secondary btn-sm" onClick={findHistory}>Buscar grupo anterior</button>
      <a className="btn btn-secondary btn-sm" href={`${profile}?recuperarGrupo=1`} target="_blank" rel="noopener noreferrer">Vincular una ficha existente</a>
      {member.tier === 'socio_individual' && !member.categoryCorrection &&
        <a className="btn btn-secondary btn-sm" href={`${profile}?editar=1`} target="_blank" rel="noopener noreferrer">Cambiar categoría del titular</a>}
      <button type="button" className="btn btn-secondary btn-sm" onClick={onRefresh}>Actualizar integrantes</button>
    </div>
    {busy && <p role="status">Consultando el grupo…</p>}
    {rows && !rows.length && <p role="status">No se encontraron otros integrantes documentados para este titular. Si tenés su nombre o número, elegí «Vincular una ficha existente».</p>}
    {rows?.map(row => <div key={row.id} className="family-recovery-person">
      <strong>{row.full_name} · Nº {row.member_number}</strong>
      {row.review || row.decision || !row.signals?.length || row.block_reason || row.candidate !== number ? <p>{row.block_reason || row.review_reason || row.decision || 'Los antecedentes requieren revisión de titularidad.'}</p>
        : <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setSelected(row); setReason(''); }}>Revisar vínculo</button>}
    </div>)}
    {selected && <div>
      <label className="form-group">Motivo para vincular a {selected.full_name} con {member.name}
        <input className="form-input" value={reason} onChange={e => setReason(e.target.value)} minLength={8} maxLength={1000} /></label>
      <button type="button" className="btn btn-emerald" onClick={restore} disabled={reason.trim().length < 8}>Confirmar vínculo familiar</button>
    </div>}
    {error && <p className="family-reinstatement-error" role="alert">{error}</p>}
  </fieldset>;
}
