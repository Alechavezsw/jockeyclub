import { useMemo, useRef, useState } from 'react';
import { Search, UserPlus, X } from 'lucide-react';
import ModalDialog from '../ModalDialog';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { todayAR } from '../../lib/arDate';
import { useMemberDirectorySearch } from '../../hooks/useMemberDirectorySearch';
import { memberHasTennisAbono } from '../../domain/members/dues';
import { isLiveMember, memberMatchesDirectoryQuery, memberNumberOf } from '../../domain/members/households';
import './TennisEnrollmentDialog.css';

export default function TennisEnrollmentDialog({
  members = [], tierCatalog = [], formatCurrency, onClose, onEnrolled, onCreateMember,
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestKey = useRef('');
  const submitLock = useRef(false);
  const search = useMemberDirectorySearch(query, 'operational', true, 20);
  const matches = useMemo(() => {
    if (query.trim().length < 2) return [];
    const rows = new Map();
    for (const row of [...members, ...(search.rows || [])]) {
      if (!isLiveMember(row) || !memberMatchesDirectoryQuery(row, query)) continue;
      rows.set(row.id || memberNumberOf(row), row);
    }
    return [...rows.values()].slice(0, 20);
  }, [members, search.rows, query]);
  const tariff = tierCatalog.find(row => String(row.id).toLowerCase() === 'abono_tenis' && row.isActive !== false);
  const amount = Number(tariff?.monthlyDues) || 0;
  const month = todayAR().slice(0, 7);
  const monthLabel = new Date(`${month}-15T12:00:00-03:00`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric', timeZone: 'America/Argentina/Buenos_Aires' });
  const alreadyEnrolled = selected && memberHasTennisAbono(selected);

  const selectMember = (member) => {
    setSelected(member);
    setError('');
    requestKey.current = `tennis-enrollment:${member.id}:${crypto.randomUUID()}`;
  };
  const submit = async (event) => {
    event.preventDefault();
    if (!selected || busy || submitLock.current || alreadyEnrolled || !(amount > 0)) return;
    submitLock.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await repos.enrollTennisMember({ memberDbId: selected.id, idempotencyKey: requestKey.current });
      onEnrolled(result);
    } catch (err) {
      setError(err?.message || 'No se pudo agregar el socio a tenis.');
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  };

  return (
    <ModalDialog onClose={busy ? undefined : onClose} labelledBy="tennis-enrollment-title" contentClassName="modal-content glass-panel tennis-enrollment">
      <form onSubmit={submit}>
        <header className="tennis-enrollment__header">
          <div><h3 id="tennis-enrollment-title">Agregar socio a tenis</h3><p>Buscá al socio y activá su abono desde este mes.</p></div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar alta de tenis"><X size={18} /></button>
        </header>
        <label className="tennis-enrollment__search">
          <span>Nombre, DNI o número de socio</span>
          <div><Search size={17} aria-hidden="true" /><input autoFocus type="search" className="form-input" value={query} onChange={event => { setQuery(event.target.value); setSelected(null); }} disabled={busy} placeholder="Escribí al menos 2 caracteres" /></div>
        </label>
        {search.busy ? <p role="status">Buscando en el padrón…</p> : null}
        {search.error ? <p role="alert" className="tennis-enrollment__error">{search.error}</p> : null}
        <div className="tennis-enrollment__results" role="group" aria-label="Socios encontrados">
          {matches.map(member => (
            <button type="button" key={member.id || memberNumberOf(member)} className={`tennis-enrollment__member${selected?.id === member.id ? ' is-selected' : ''}`} disabled={busy} aria-pressed={selected?.id === member.id} onClick={() => selectMember(member)}>
              <strong>{member.name}</strong><span>N.º {memberNumberOf(member)}{member.documentNumber ? ` · DNI ${member.documentNumber}` : ''}</span>
              {memberHasTennisAbono(member) ? <small>Ya tiene abono de tenis</small> : null}
            </button>
          ))}
          {query.trim().length >= 2 && !search.busy && !search.error && matches.length === 0 ? <p>No encontramos socios activos con esos datos.</p> : null}
        </div>
        {selected ? <section className="tennis-enrollment__summary" aria-label="Resumen del alta de tenis">
          <strong>{selected.name} · N.º {memberNumberOf(selected)}</strong>
          {alreadyEnrolled ? <p>El socio ya está agregado a tenis.</p> : <>
            <dl><div><dt>Primer mes</dt><dd>{monthLabel}</dd></div><div><dt>Abono mensual</dt><dd>{amount > 0 ? formatCurrency(amount) : 'Tarifa no disponible'}</dd></div></dl>
            <p>El abono quedará pendiente de pago en la cuenta de este socio. La cuota social y el grupo familiar conservan sus condiciones.</p>
          </>}
        </section> : null}
        {selected && !alreadyEnrolled && !(amount > 0) ? <p role="alert" className="tennis-enrollment__error">Falta la tarifa activa de abono tenis. Revisá el catálogo antes de dar el alta.</p> : null}
        {!isSupabaseConfigured ? <p role="alert" className="tennis-enrollment__error">Conectá la aplicación para registrar el alta.</p> : null}
        {error ? <p role="alert" className="tennis-enrollment__error">{error}</p> : null}
        <footer className="tennis-enrollment__footer">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancelar</button>
          <button type="submit" className="btn btn-primary" disabled={!selected || alreadyEnrolled || busy || !(amount > 0) || !isSupabaseConfigured}><UserPlus size={16} />{busy ? 'Agregando…' : 'Confirmar alta en tenis'}</button>
        </footer>
        {onCreateMember ? <div className="tennis-enrollment__new"><span>¿Todavía no está en el padrón? Completá su alta y después agregalo a tenis.</span><button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { onClose(); onCreateMember(); }}>Nuevo socio</button></div> : null}
      </form>
    </ModalDialog>
  );
}
