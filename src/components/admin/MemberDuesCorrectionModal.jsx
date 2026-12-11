import { useCallback, useEffect, useRef, useState } from 'react';
import ModalDialog from '../ModalDialog';
import * as repos from '../../data/repos';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';
import { duesMonthLabel } from '../../domain/members/duesImputations';
import { formatISODateLongAR } from '../../lib/arDate';
import DuesPeriodAdjustPanel from './DuesPeriodAdjustPanel';
import { correctionChangesFromDraft, correctionDraftFromState } from './memberDuesCorrectionDraft';
import './MemberDuesCorrectionModal.css';

const formatMoney = number => new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 }).format(Number(number) || 0);
const messageOf = value => typeof value === 'string' ? value : value?.message || value?.detail || 'La cuenta necesita una revisión adicional.';
const maybeMoney = (value, format) => value == null || !Number.isFinite(Number(value)) ? '—' : format(value);

export default function MemberDuesCorrectionModal({
  member, formatCurrency = formatMoney, onClose, onApplied, initialChanges = null, api = repos,
}) {
  const revision = useMemberDataRevision(member);
  const [state, setState] = useState(null);
  const [draft, setDraft] = useState(null);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('loading');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [applied, setApplied] = useState(false);
  const mounted = useRef(false);
  const locked = useRef(false);
  const loadSequence = useRef(0);
  const initialRef = useRef(initialChanges);
  const draftRef = useRef(null);
  const seenRevision = useRef(revision);
  const currentRevision = useRef(revision);
  const requestId = useRef(null);

  const load = useCallback(async (preserve = false) => {
    const sequence = ++loadSequence.current;
    setBusy('loading'); setError(''); setPreview(null);
    try {
      if (typeof api.getMemberDuesCorrectionState !== 'function') throw new Error('La corrección de deuda todavía no está disponible. Volvé a consultar.');
      const result = await api.getMemberDuesCorrectionState(member.id);
      if (!mounted.current || sequence !== loadSequence.current) return;
      if (result?.memberId !== member.id || !result.revision || !Array.isArray(result.periods)) {
        throw new Error('No se pudo verificar la cuenta seleccionada.');
      }
      let next = correctionDraftFromState(result, initialRef.current || {});
      if (preserve && draftRef.current) {
        const previous = draftRef.current;
        const edited = previous.rows.filter(row => row.action !== 'keep');
        next = { ...next, ...previous,
          paymentPlan: correctionDraftFromState(result, { paymentPlan: previous.paymentPlan }).paymentPlan,
          rows: [...next.rows.filter(row => !edited.some(change => change.dueOn === row.dueOn)),
            ...edited.map(row => {
              const period = result.periods.find(item => item.dueOn.slice(0, 7) === row.dueOn.slice(0, 7));
              const covered = (result.coveredDueOns || []).some(dueOn => dueOn.slice(0, 7) === row.dueOn.slice(0, 7)) || Boolean(period?.covered);
              const open = Number(period?.capitalOpen ?? period?.capital) || 0;
              return { ...row, originalCapital: open, covered,
                ...(covered ? { action: 'keep', capital: String(open) } : {}),
              };
            })].sort((a, b) => a.dueOn.localeCompare(b.dueOn)),
        };
      }
      setState(result); setDraft(next); draftRef.current = next;
      seenRevision.current = currentRevision.current; setStale(false);
    } catch (err) {
      if (mounted.current && sequence === loadSequence.current) setError(err?.message || 'No se pudo leer la cuenta.');
    } finally {
      if (mounted.current && sequence === loadSequence.current) setBusy('');
    }
  }, [api, member.id]);

  useEffect(() => {
    mounted.current = true;
    load(false);
    return () => { mounted.current = false; loadSequence.current += 1; };
  }, [load]);

  useEffect(() => {
    currentRevision.current = revision;
    if (seenRevision.current === revision || applied || busy === 'applying') return;
    seenRevision.current = revision;
    if (!state) return;
    setPreview(null); setStale(true);
  }, [revision, applied, busy, state]);

  const update = patch => {
    const next = { ...draft, ...patch };
    setDraft(next); draftRef.current = next; setPreview(null); setError('');
  };

  const prepare = async () => {
    if (locked.current || !state || !draft || stale || applied) return;
    locked.current = true; setError(''); setPreview(null);
    const startedRevision = currentRevision.current;
    try {
      const changes = correctionChangesFromDraft(draft, state);
      setBusy('preview');
      const result = await api.previewMemberDuesCorrection({ memberId: member.id, changes });
      if (!mounted.current) return;
      if (result?.memberId !== member.id || !result.revision || !result.sourceRevision || !result.collectionQuote) {
        throw new Error('No se pudo verificar el resultado de la corrección.');
      }
      if (result.sourceRevision !== state.revision || currentRevision.current !== startedRevision) {
        setStale(true);
        throw new Error('La cuenta cambió durante la revisión. Actualizala para conservar los movimientos nuevos.');
      }
      requestId.current = crypto.randomUUID();
      setPreview({ ...result, requestedChanges: changes });
    } catch (err) {
      if (mounted.current) setError(err?.message || 'No se pudo preparar la corrección.');
    } finally {
      locked.current = false; if (mounted.current) setBusy('');
    }
  };

  const confirm = async () => {
    if (locked.current || !preview?.canApply || stale || applied || !requestId.current) return;
    locked.current = true; setBusy('applying'); setError('');
    try {
      const result = await api.applyMemberDuesCorrection({
        memberId: member.id, changes: preview.requestedChanges,
        expectedRevision: preview.revision, requestId: requestId.current,
      });
      if (!mounted.current) return;
      if (!(result?.applied || result?.idempotent) || !result.correctionId
        || result.state?.memberId !== member.id || !result.collectionQuote) {
        throw new Error('No se pudo verificar la respuesta. Volvé a confirmar con esta misma revisión.');
      }
      setApplied(true);
      try { await onApplied?.(result); }
      catch { if (mounted.current) setError('La corrección quedó guardada. Volvé a consultar la ficha para actualizar la pantalla.'); }
    } catch (err) {
      if (mounted.current) {
        setError(err?.message || 'No se pudo guardar la corrección.');
        if (/revision|revisión|cambi[oó]|desactualiz/i.test(err?.message || '')) {
          setStale(true); setPreview(null);
        }
      }
    } finally {
      locked.current = false; if (mounted.current) setBusy('');
    }
  };

  const disabled = Boolean(busy) || applied || !state?.permissions?.canCorrect;
  const quote = preview?.collectionQuote;
  return <ModalDialog onClose={() => { if (!busy) onClose?.(); }} labelledBy="member-dues-correction-title"
    contentClassName="modal-content glass-panel dues-correction-modal">
    <h2 id="member-dues-correction-title">Corregir deuda</h2>
    <p>{member.name || state?.member?.name || 'Socio'} · N.º {state?.memberNumber || member.memberId}</p>
    <p className="dues-correction-note">Revisá los meses y el importe que podrá cobrar Caja. La corrección se confirma completa y queda registrada con su motivo.</p>
    {busy === 'loading' && <p role="status">Leyendo la cuenta actual…</p>}
    {state && <div className="dues-correction-kpis">
      <div><span>Saldo de cuenta</span><strong>{formatCurrency(state.balance)}</strong></div>
      <div><span>Pendiente en el libro</span><strong>{formatCurrency(state.auxiliaryBalance)}</strong></div>
      <div><span>Pendiente por identificar</span><strong>{formatCurrency(state.unallocatedTotal)}</strong></div>
    </div>}
    {state && !state.permissions?.canCorrect && <p role="alert">Tu perfil no está autorizado para corregir esta cuenta.</p>}
    {draft && state?.permissions?.canCorrect && <>
      <DuesPeriodAdjustPanel rows={draft.rows} onChange={rows => update({ rows })} disabled={disabled}
        formatCurrency={formatCurrency} coveredDueOns={state.coveredDueOns || []} dueDay={state.dueDay} />
      {(state.unallocatedLines || []).length > 0 && <section aria-label="Saldo registrado para distribuir">
        <h3>Usar saldo ya registrado</h3>
        <p className="dues-correction-note">Seleccioná el saldo que corresponde a los meses que estás incorporando. El importe seleccionado se trasladará a esos meses.</p>
        {state.unallocatedLines.map(line => {
          const lineId = line.lineId || line.id;
          const selected = Object.hasOwn(draft.transfers, lineId);
          return <div key={lineId} className="dues-correction-source">
            <label className="dues-correction-check"><input type="checkbox" checked={selected} disabled={disabled}
              onChange={event => {
                const transfers = { ...draft.transfers };
                if (event.target.checked) transfers[lineId] = String(line.pending ?? line.amount);
                else delete transfers[lineId];
                update({ transfers });
              }} />{line.description || 'Saldo pendiente de identificar'} · {formatCurrency(line.pending ?? line.amount)}</label>
            {selected && <input className="form-input" inputMode="decimal" aria-label={`Importe a distribuir de ${line.description || lineId}`}
              value={draft.transfers[lineId]} disabled={disabled}
              onChange={event => update({ transfers: { ...draft.transfers, [lineId]: event.target.value } })} />}
          </div>;
        })}
      </section>}
      <div className="dues-correction-options">
        {state.permissions.canSetBalance && <>
          <label className="dues-correction-check"><input type="checkbox" checked={draft.setBalance} disabled={disabled}
            onChange={event => update({ setBalance: event.target.checked })} />Autorizar un nuevo saldo total de cuenta</label>
          {draft.setBalance && <label><span>Saldo total autorizado</span><input className="form-input" inputMode="decimal"
            value={draft.targetBalance} disabled={disabled} onChange={event => update({ targetBalance: event.target.value })} /></label>}
        </>}
        {state.frozenAgreement && <label className="dues-correction-check"><input type="checkbox"
          checked={draft.replaceFrozen} disabled={disabled} onChange={event => update({ replaceFrozen: event.target.checked })} />
          Reemplazar el acuerdo de importes vigente por esta corrección</label>}
        {draft.paymentPlan.action === 'replace' ? <p>Plan a guardar: {draft.paymentPlan.value?.installments?.length || 0} cuotas. Los pagos ya registrados se conservan.</p>
          : state.paymentPlan?.status === 'active' && <label><span>Plan de pagos vigente</span>
            <select className="form-input" value={draft.paymentPlan.action} disabled={disabled}
              onChange={event => update({ paymentPlan: { action: event.target.value, value: null } })}>
              <option value="keep">Conservar el plan</option><option value="close">Cerrar el plan en esta corrección</option>
            </select></label>}
      </div>
      <label><span>Motivo de la corrección</span><textarea className="form-input" rows={3}
        value={draft.reason} maxLength={1000} disabled={disabled}
        onChange={event => update({ reason: event.target.value })} /></label>
    </>}
    {stale && <p role="alert">La cuenta recibió cambios. Actualizala antes de revisar el borrador.</p>}
    {(stale || (!state && !busy)) && <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => load(true)}>Actualizar cuenta</button>}
    {preview && <section className="dues-correction-preview" aria-label="Resultado de la corrección">
      <h3>Así quedará la cuenta</h3>
      <p className="dues-correction-note">Cotización en efectivo al {formatISODateLongAR(quote?.paidAt)}.</p>
      <div className="dues-correction-kpis">
        <div><span>Saldo anterior</span><strong>{maybeMoney(preview.before?.balance, formatCurrency)}</strong></div>
        <div><span>Saldo después de corregir</span><strong>{maybeMoney(preview.after?.balance, formatCurrency)}</strong></div>
        <div><span>Total disponible para cobrar</span><strong>{maybeMoney(quote?.total, formatCurrency)}</strong></div>
      </div>
      {(quote?.periods || []).length ? <table><caption>Meses que recibirá Caja</caption>
        <thead><tr><th>Mes</th><th>Importe</th><th>Recargo adicional</th><th>Total</th></tr></thead>
        <tbody>{quote.periods.map(row => <tr key={row.dueOn}><td>{duesMonthLabel(row.dueOn)}</td>
          <td>{formatCurrency(row.capital)}</td><td>{formatCurrency(row.surcharge)}</td>
          <td>{formatCurrency(row.total ?? (Number(row.capital) + Number(row.surcharge || 0)))}</td></tr>)}</tbody>
      </table> : <p>No quedarán meses pendientes para cobrar.</p>}
      {preview.after?.paymentPlan && <>
        <h3>{preview.after.paymentPlan.status === 'closed' ? 'Plan cerrado después de corregir' : 'Plan después de corregir'}</h3>
        <table><thead><tr><th>Cuota</th><th>Vínculo</th><th>Importe</th><th>Pagado</th><th>Pendiente</th></tr></thead>
          <tbody>{(preview.after.paymentPlan.installments || []).map(row => <tr key={row.dueOn}>
            <td>{row.label || duesMonthLabel(row.dueOn)}</td><td>{row.linkedToDues === false ? 'Otro concepto' : 'Cuota social'}</td>
            <td>{formatCurrency(row.payable)}</td><td>{formatCurrency(row.paid)}</td>
            <td>{formatCurrency(Math.max(0, Number(row.payable) - Number(row.paid || 0)))}</td>
          </tr>)}</tbody>
        </table>
      </>}
      {preview.effects && <p className="dues-correction-note">Ajuste del saldo: {formatCurrency(preview.effects.balanceDelta)}.
        {' '}Saldo distribuido en meses: {formatCurrency(preview.effects.unallocatedTransferred)}. Esta operación no registra un pago.</p>}
      {(preview.warnings || []).map((warning, index) => <p key={index} className="dues-correction-note">{messageOf(warning)}</p>)}
      {(preview.blockers || []).map((blocker, index) => <p key={index} role="alert" className="dues-correction-error">{messageOf(blocker)}</p>)}
    </section>}
    {error && <p role="alert" className="dues-correction-error">{error}</p>}
    {applied && <p role="status">Corrección guardada y validada para el cobro.</p>}
    <div className="dues-correction-actions">
      <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} onClick={onClose}>{applied ? 'Cerrar' : 'Cancelar'}</button>
      {!applied && state?.permissions?.canCorrect && <button type="button" className="btn btn-secondary"
        disabled={disabled || stale} onClick={prepare}>{busy === 'preview' ? 'Revisando…' : 'Revisar corrección'}</button>}
      {!applied && preview && <button type="button" className="btn btn-primary"
        disabled={disabled || stale || !preview.canApply} onClick={confirm}>{busy === 'applying' ? 'Guardando…' : 'Confirmar corrección'}</button>}
    </div>
  </ModalDialog>;
}
