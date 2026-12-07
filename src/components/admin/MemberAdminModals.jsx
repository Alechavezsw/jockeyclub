import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Eye, EyeOff, FileDown, KeyRound, Mail, RefreshCw, Search, Sparkles, X } from 'lucide-react';

const LilaArchiveModal = lazy(() => import('./LilaArchiveModal'));
import { openJevFloat } from './jevFloatBus';
import { collectionDiscount } from '../../domain/members/memberPayments';

function WhatsAppIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
      />
    </svg>
  );
}
import ModalDialog from '../ModalDialog';
import { generatePassword, portalLoginFromEmail } from '../../domain/auth/credentials';
import {
  MEMBER_STATUS_REASONS,
  REACTIVATE_OPTIONS,
  canReactivateMember,
  reasonLabel,
} from '../../domain/members/memberAdminActions';
import { isTitularMember, memberMatchesDirectoryQuery } from '../../domain/members/households';
import { PADRON_BAJA_OPTIONS } from '../../domain/members/membershipMoves';
import { money } from '../../domain/money';
import { isHistoricalDuplicateMember } from '../../domain/members/memberDuplicates';
import { appMonthlyDebtForMember } from '../../domain/accounting/appMonthlyDebts';
import { downloadDuesDebtPdf } from '../../domain/accounting/exportDuesDebtPdf';
import { collectionPeriodChoices, reactivateChargeQuote } from '../../domain/members/dues';
import { duesMonthLabel, duesMonthsPhrase } from '../../domain/members/duesImputations';
import { todayISODateAR } from '../../lib/arDate';
import { isSupabaseConfigured } from '../../lib/supabase';
import { repos } from '../../data/bootstrap';
import ReactivacionCuenta from './ReactivacionCuenta';

function reactivateDebtPdfPayload(member) {
  if (!member) return null;
  const fromStanding = appMonthlyDebtForMember(member, { today: new Date() });
  if (fromStanding?.months?.length) return fromStanding;
  const choices = collectionPeriodChoices(member, new Date());
  const months = choices.map((row) => ({
    periodKey: String(row.dueOn).slice(0, 7),
    periodLabel: row.label || duesMonthLabel(row.dueOn),
    dueOn: row.dueOn,
    capital: money(row.capital),
    interest: money(row.surcharge),
  }));
  const capital = months.reduce((sum, row) => sum + money(row.capital), 0);
  const interest = months.reduce((sum, row) => sum + money(row.interest), 0);
  const ficha = money(Math.max(0, Number(member.outstandingBalance) || 0));
  const totalDebt = money(Math.max(ficha, capital + interest));
  if (!(totalDebt > 0.01) && !months.length) return null;
  return {
    memberNumber: member.memberId || member.memberNumber,
    memberName: member.name,
    dni: member.documentNumber || member.dni || '',
    socialFee: member.tier || '',
    standing: totalDebt > 0.01 ? 'Con saldo' : 'Al día',
    capital: capital || ficha,
    interest,
    unallocated: months.length ? Math.max(0, money(ficha - capital)) : ficha,
    totalDebt,
    months,
  };
}

/**
 * Modal de motivo (suspender / activar / baja) — queda auditado.
 */
export function MemberLifecycleModal({
  open,
  member,
  action, // suspend | activate | delete
  busy = false,
  error = '',
  onClose,
  onConfirm,
}) {
  const reasons = MEMBER_STATUS_REASONS[action] || [];
  const [reasonId, setReasonId] = useState(reasons[0]?.id || 'otro');
  const [detail, setDetail] = useState('');

  if (!open || !member) return null;

  const titles = {
    suspend: 'Suspender socio',
    activate: 'Reactivar socio',
    delete: 'Dar de baja / eliminar del padrón activo',
  };
  const confirms = {
    suspend: 'Confirmar suspensión',
    activate: 'Confirmar reactivación',
    delete: 'Confirmar baja',
  };

  return (
    <ModalDialog
      onClose={busy ? undefined : onClose}
      labelledBy="member-lifecycle-title"
      contentStyle={{
        width: 'min(92vw, 440px)',
        padding: '1.25rem',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
        <div>
          <h4 id="member-lifecycle-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
            {titles[action] || 'Acción'}
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {member.name} · Nº {member.memberId}
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>

      <p style={{ margin: '0 0 0.75rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
        El motivo queda registrado en la ficha y en la auditoría del sistema.
      </p>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.75rem' }}>
        <span className="form-label">Motivo *</span>
        <select
          className="form-input"
          value={reasonId}
          onChange={(e) => setReasonId(e.target.value)}
          disabled={busy}
        >
          {reasons.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
      </label>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.85rem' }}>
        <span className="form-label">Detalle / observaciones {action === 'delete' || reasonId === 'otro' ? '*' : ''}</span>
        <textarea
          className="form-input"
          rows={3}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="Ej. resolución, expediente, fecha de notificación…"
          disabled={busy}
          style={{ resize: 'vertical' }}
        />
      </label>

      {error ? <p className="conc-error" role="alert">{error}</p> : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button
          type="button"
          className={action === 'delete' || action === 'suspend' ? 'btn btn-danger' : 'btn btn-primary'}
          disabled={busy}
          onClick={() => {
            const needsDetail = action === 'delete' || reasonId === 'otro';
            if (needsDetail && !String(detail || '').trim()) {
              onConfirm?.({ error: 'Completá el detalle para dejar trazabilidad.' });
              return;
            }
            onConfirm?.({
              reasonId,
              reasonLabel: reasonLabel(action, reasonId),
              detail: String(detail || '').trim(),
            });
          }}
        >
          {busy ? 'Guardando…' : confirms[action]}
        </button>
      </div>
    </ModalDialog>
  );
}

function mergeBajaHits(localHits, remoteHits) {
  const seen = new Set();
  const out = [];
  for (const member of [...localHits, ...remoteHits]) {
    const key = String(member?.id || member?.memberId || '');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(member);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * Baja desde la barra del padrón, con los mismos motivos de Altas y bajas.
 */
export function MemberBajaModal({
  open,
  members = [],
  onClose,
  onConfirm,
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const [reasonId, setReasonId] = useState('');
  const [presentedOn, setPresentedOn] = useState(() => todayISODateAR());
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHits([]);
    setSearching(false);
    setSelected(null);
    setReasonId('');
    setPresentedOn(todayISODateAR());
    setDetail('');
    setError('');
    setBusy(false);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const raw = query.trim();
    const digits = raw.replace(/\D/g, '');
    const enough = raw.length >= 2 || digits.length >= 3;
    if (!enough) {
      setHits([]);
      setSearching(false);
      return undefined;
    }
    const localHits = (members || []).filter((member) => memberMatchesDirectoryQuery(member, raw));
    setHits(mergeBajaHits(localHits, []));
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      repos.searchMembersDirectory(raw, { limit: 8 })
        .then((rows) => {
          if (!cancelled) setHits(mergeBajaHits(localHits, rows || []));
        })
        .catch(() => {
          if (!cancelled) setHits(mergeBajaHits(localHits, []));
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, members]);

  if (!open) return null;

  const reason = PADRON_BAJA_OPTIONS.find((opt) => opt.id === reasonId) || null;
  const alreadyInactive = String(selected?.status || '') === 'inactive';
  const saldo = money(selected?.outstandingBalance || 0);
  const saldoLabel = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(saldo);

  const confirm = async () => {
    if (!selected) {
      setError('Elegí el socio.');
      return;
    }
    if (alreadyInactive) {
      setError('Ese socio ya está de baja.');
      return;
    }
    const note = detail.trim();
    const fecha = String(presentedOn || '').slice(0, 10);
    if (!reason) {
      setError('Elegí el motivo de la baja.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      setError('Elegí la fecha de la baja.');
      return;
    }
    if (reason.id === 'otro' && note.length < 4) {
      setError('En Otro contá el motivo, al menos unas palabras.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onConfirm({
        member: selected,
        reasonId: reason.id,
        reasonLabel: reason.label,
        detail: note,
        presentedOn: fecha,
        amount: saldo,
      });
    } catch (err) {
      setError(err?.message || 'No se pudo registrar la baja.');
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      onClose={busy ? undefined : onClose}
      labelledBy="member-baja-title"
      contentStyle={{
        width: 'min(94vw, 640px)',
        padding: '1.25rem',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
        <div>
          <h4 id="member-baja-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
            Baja de socio
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            El mes en curso se cobra. La baja rige el 1.º del mes siguiente.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.65rem' }}>
        <span className="form-label">Socio *</span>
        <div className="members-search-field">
          <Search size={16} aria-hidden="true" className="members-search-icon" />
          <input
            className="form-input members-search-input"
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(null);
            }}
            placeholder="Nombre, Nº de socio o DNI"
            autoComplete="off"
            disabled={busy}
          />
        </div>
      </label>

      {selected ? (
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.88rem' }}>
          <strong>{selected.name}</strong>
          {' · Nº '}
          {selected.memberId}
          {selected.documentNumber ? ` · DNI ${selected.documentNumber}` : ''}
          {alreadyInactive ? ' · Ya está de baja' : ''}
        </p>
      ) : hits.length > 0 ? (
        <ul className="members-search-requests" aria-label="Socios encontrados" style={{ marginBottom: '0.75rem' }}>
          {hits.map((member) => (
            <li key={member.id || member.memberId}>
              <button
                type="button"
                className="members-search-request"
                onClick={() => setSelected(member)}
                disabled={busy}
              >
                <strong>{member.name || `Socio ${member.memberId}`}</strong>
                <span>
                  Nº {member.memberId}
                  {member.documentNumber ? ` · DNI ${member.documentNumber}` : ''}
                  {member.status === 'inactive' ? ' · Ya está de baja' : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          {searching ? 'Buscando…' : 'Escribí el nombre, el número o el DNI.'}
        </p>
      )}

      <div className="members-stat-cards members-baja-reasons" role="radiogroup" aria-label="Motivo de baja" style={{ marginBottom: '0.45rem' }}>
        {PADRON_BAJA_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="radio"
            aria-checked={reasonId === opt.id}
            className={`members-stat-card${reasonId === opt.id ? ' is-on' : ''}`}
            style={{ '--stat-accent': opt.color }}
            onClick={() => setReasonId(opt.id)}
            disabled={busy}
          >
            <span>{opt.label}</span>
          </button>
        ))}
      </div>
      <p style={{ margin: '0 0 0.85rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
        {reason ? `Motivo elegido: ${reason.label}. Queda en la ficha y en Altas y bajas.` : 'Elegí un motivo. Queda en la ficha y en Altas y bajas.'}
      </p>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem', marginBottom: '0.85rem' }}>
        <label className="form-group" style={{ display: 'block' }}>
          <span className="form-label">Fecha de la baja *</span>
          <input
            className="form-input"
            type="date"
            value={presentedOn}
            onChange={(e) => setPresentedOn(e.target.value)}
            disabled={busy}
            required
          />
        </label>
        <label className="form-group" style={{ display: 'block' }}>
          <span className="form-label">Monto del saldo</span>
          <input
            className="form-input"
            type="text"
            value={selected ? saldoLabel : ''}
            placeholder="Se toma del saldo del socio"
            readOnly
            aria-readonly="true"
            tabIndex={-1}
          />
        </label>
      </div>
      <p style={{ margin: '-0.35rem 0 0.85rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
        La fecha de vigencia queda en el certificado. El monto es el saldo y no se edita. Quedan el usuario, la fecha y la hora del registro.
      </p>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.85rem' }}>
        <span className="form-label">Detalle {reason?.id === 'otro' ? '*' : ''}</span>
        <textarea
          className="form-input"
          rows={2}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={reason?.id === 'otro' ? 'Contá el motivo' : 'Nota, fecha o expediente, si hace falta'}
          disabled={busy}
          style={{ resize: 'vertical' }}
        />
      </label>

      {error ? <p className="conc-error" role="alert">{error}</p> : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-danger" onClick={confirm} disabled={busy || !selected || !reason || alreadyInactive}>
          {busy ? 'Guardando…' : 'Confirmar baja'}
        </button>
      </div>
    </ModalDialog>
  );
}

/**
 * Baja o licencia de todo el hogar: mismo motivo y misma fecha para el titular y los integrantes.
 */
export function HouseholdGroupBajaModal({
  open,
  mode = 'baja',
  members = [],
  busy = false,
  error = '',
  onClose,
  onConfirm,
}) {
  const licencia = mode === 'licencia';
  const [reasonId, setReasonId] = useState(licencia ? 'licencia' : 'grupo');
  const [presentedOn, setPresentedOn] = useState(() => todayISODateAR());
  const [detail, setDetail] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (!open) return;
    setReasonId(licencia ? 'licencia' : 'grupo');
    setPresentedOn(todayISODateAR());
    setDetail('');
    setLocalError('');
  }, [open, licencia]);

  if (!open) return null;

  const reason = PADRON_BAJA_OPTIONS.find((opt) => opt.id === (licencia ? 'licencia' : reasonId)) || null;
  const shownError = localError || error;

  const confirm = () => {
    const note = detail.trim();
    const fecha = String(presentedOn || '').slice(0, 10);
    if (!reason) {
      setLocalError('Elegí el motivo.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      setLocalError('Elegí la fecha.');
      return;
    }
    if (reason.id === 'otro' && note.length < 4) {
      setLocalError('En Otro contá el motivo, al menos unas palabras.');
      return;
    }
    if (members.length < 2) {
      setLocalError('El grupo necesita al titular y al menos un integrante.');
      return;
    }
    setLocalError('');
    onConfirm?.({
      member: members[0],
      reasonId: reason.id,
      reasonLabel: reason.label,
      detail: note,
      presentedOn: fecha,
      mode: licencia ? 'licencia' : 'baja',
    });
  };

  return (
    <ModalDialog
      onClose={busy ? undefined : onClose}
      labelledBy="household-baja-title"
      contentStyle={{
        width: 'min(94vw, 640px)',
        padding: '1.25rem',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
        <div>
          <h4 id="household-baja-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
            {licencia ? 'Licenciar grupo familiar' : 'Baja del grupo familiar'}
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {licencia
              ? 'La licencia alcanza al titular y a cada integrante. El mes en curso se cobra. Rige el 1.º del mes siguiente.'
              : 'La baja alcanza al titular y a cada integrante. El mes en curso se cobra. Rige el 1.º del mes siguiente.'}
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>

      <ul className="members-search-requests" aria-label="Integrantes del grupo" style={{ marginBottom: '0.75rem' }}>
        {members.map((member) => (
          <li key={member.id || member.memberId}>
            <span className="members-search-request" style={{ cursor: 'default' }}>
              <strong>{member.name || `Socio ${member.memberId}`}</strong>
              <span>
                Nº {member.memberId}
                {isTitularMember(member) ? ' · Titular' : ' · Integrante'}
              </span>
            </span>
          </li>
        ))}
      </ul>

      {licencia ? (
        <p style={{ margin: '0 0 0.85rem', fontSize: '0.85rem' }}>
          Motivo: <strong>Licencia</strong>. Queda en cada ficha y en Altas y bajas.
        </p>
      ) : (
        <>
          <div className="members-stat-cards members-baja-reasons" role="radiogroup" aria-label="Motivo de baja" style={{ marginBottom: '0.45rem' }}>
            {PADRON_BAJA_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={reasonId === opt.id}
                className={`members-stat-card${reasonId === opt.id ? ' is-on' : ''}`}
                style={{ '--stat-accent': opt.color }}
                onClick={() => setReasonId(opt.id)}
                disabled={busy}
              >
                <span>{opt.label}</span>
              </button>
            ))}
          </div>
          <p style={{ margin: '0 0 0.85rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            {reason ? `Motivo elegido: ${reason.label}.` : 'Elegí un motivo.'}
            {' '}El mismo queda en cada ficha.
          </p>
        </>
      )}

      <label className="form-group" style={{ display: 'block', marginBottom: '0.85rem' }}>
        <span className="form-label">Fecha *</span>
        <input
          className="form-input"
          type="date"
          value={presentedOn}
          onChange={(e) => setPresentedOn(e.target.value)}
          disabled={busy}
          required
        />
      </label>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.85rem' }}>
        <span className="form-label">Detalle {reason?.id === 'otro' ? '*' : ''}</span>
        <textarea
          className="form-input"
          rows={2}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={licencia ? 'Nota o expediente, si hace falta' : 'Nota, si hace falta'}
          disabled={busy}
          style={{ resize: 'vertical' }}
        />
      </label>

      {shownError ? <p className="conc-error" role="alert">{shownError}</p> : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-danger" onClick={confirm} disabled={busy || members.length < 2}>
          {busy ? 'Guardando…' : (licencia ? 'Confirmar licencia' : 'Confirmar baja del grupo')}
        </button>
      </div>
    </ModalDialog>
  );
}

/**
 * Reactiva un socio de baja o con baja programada. La baja anterior no se borra.
 */
export function MemberReactivateModal({
  open,
  members = [],
  initialMember = null,
  onClose,
  onConfirm,
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState(null);
  const operationKey = useRef(null);
  const [reload, setReload] = useState(0);
  const [readError, setReadError] = useState('');
  const [priced, setPriced] = useState(null);
  const [corteDebt, setCorteDebt] = useState(undefined);
  const [reasonId, setReasonId] = useState('');
  const [presentedOn, setPresentedOn] = useState(() => todayISODateAR());
  const [detail, setDetail] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [discountInput, setDiscountInput] = useState('');
  const [discountDetail, setDiscountDetail] = useState('');
  const [lilaOpen, setLilaOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setHits([]);
    setSearching(false);
    setSelected(initialMember || null);
    setPriced(null);
    setReadError('');
    setDiscountInput('');
    setDiscountDetail('');
    operationKey.current = null;
    setReasonId('');
    setPresentedOn(todayISODateAR());
    setDetail('');
    setError('');
    setBusy(false);
    setPdfBusy(false);
  }, [open, initialMember]);

  useEffect(() => {
    if (!open) return undefined;
    const raw = query.trim();
    const digits = raw.replace(/\D/g, '');
    const enough = raw.length >= 2 || digits.length >= 3;
    if (!enough) {
      setHits([]);
      setSearching(false);
      return undefined;
    }
    const localHits = (members || []).filter((member) => (
      canReactivateMember(member) && memberMatchesDirectoryQuery(member, raw)
    ));
    setHits(mergeBajaHits(localHits, []));
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      repos.searchMembersForReactivate(raw, { limit: 8 })
        .then((rows) => {
          const remote = (rows || []).filter((member) => canReactivateMember(member));
          if (!cancelled) {
            setError('');
            setHits(mergeBajaHits(localHits, remote));
          }
        })
        .catch((error) => {
          if (!cancelled) {
            setHits(mergeBajaHits(localHits, []));
            setError(error?.message || 'No se pudo buscar socios inactivos.');
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, members]);

  useEffect(() => {
    setReadError('');
    if (!open || !selected || !isSupabaseConfigured) {
      setPriced(selected);
      setCorteDebt(null);
      return undefined;
    }
    let cancelled = false;
    setPriced(null);
    setCorteDebt(undefined);
    Promise.all([
      repos.getMember(selected.id),
      repos.listFeeLedgerLinesByMemberNumber(selected.memberId),
      repos.getLilaDeudaAnterior(selected.memberId),
    ]).then(([fresh, lines, corte]) => {
      if (cancelled) return;
      if (!fresh || fresh.id !== selected.id || String(fresh.memberId) !== String(selected.memberId)) {
        throw new Error('No se pudo verificar la identidad de la ficha.');
      }
      setPriced({ ...fresh, feeLedgerLines: lines || [] });
      setCorteDebt(corte || null);
    }).catch(err => {
      if (!cancelled) setReadError(err?.message || 'No se pudo leer la ficha y su deuda.');
    });
    return () => { cancelled = true; };
  }, [open, selected, reload]);

  useEffect(() => {
    operationKey.current = null;
    setDiscountInput('');
    setDiscountDetail('');
  }, [selected?.id]);

  if (!open) return null;

  const reason = REACTIVATE_OPTIONS.find((opt) => opt.id === reasonId) || null;
  const reviewed = priced?.id === selected?.id && priced?.memberId === selected?.memberId ? priced : null;
  const historicalDuplicate = isHistoricalDuplicateMember(reviewed);
  const eligible = canReactivateMember(reviewed) && !historicalDuplicate;
  const saldo = money(reviewed?.outstandingBalance || 0);
  const saldoLabel = new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(saldo);
  const quoteMember = reviewed;
  const ledgerReady = !isSupabaseConfigured || Array.isArray(quoteMember?.feeLedgerLines);
  const corteReady = !isSupabaseConfigured || corteDebt !== undefined;
  const booksReady = Boolean(reviewed && ledgerReady && corteReady && !readError);
  const chargeQuote = selected && booksReady
    ? reactivateChargeQuote(quoteMember, {
      ledgerLines: quoteMember?.feeLedgerLines || [],
      corte: corteDebt || null,
    })
    : { amount: 0, choices: [], source: 'pending' };
  const owedChoices = chargeQuote.choices;
  const owedTotal = chargeQuote.amount;
  const discountValue = Number(discountInput || 0);
  const principal = String(reviewed?.familyPrincipalNumber || reviewed?.meta?.familyPrincipalNumber || reviewed?.memberId || '');
  const discountAllowed = isSupabaseConfigured && booksReady && eligible && saldo > 0.009
    && chargeQuote.source === 'connect' && principal === String(reviewed?.memberId);
  const validDiscount = Number.isFinite(discountValue) && discountValue >= 0 && discountValue <= Math.max(saldo, 0)
    && (discountValue === 0 || (discountAllowed && discountDetail.trim().length >= 8));
  const finalBalance = money(saldo - (validDiscount ? discountValue : 0));
  const owedMonthsLabel = owedChoices.map((row) => {
    const label = row.label || duesMonthLabel(row.dueOn);
    const amount = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 }).format(row.payable || 0);
    return row.surcharge > 0.01
      ? `${label} · ${amount}`
      : `${label} · ${amount}`;
  }).join('\n');
  const duesQuote = owedChoices.map((row) => ({
    dueOn: String(row.dueOn).slice(0, 10),
    label: row.label || duesMonthLabel(row.dueOn),
    capital: money(row.capital),
    surcharge: money(row.surcharge),
    payable: money(row.payable),
  }));
  const bajaPrevia = String(reviewed?.bajaMotivo || reviewed?.meta?.bajaMotivo || '').trim();

  const confirm = async () => {
    if (!selected) {
      setError('Elegí el socio.');
      return;
    }
    if (!eligible) {
      setError('Ese socio no está de baja.');
      return;
    }
    const note = detail.trim();
    const fecha = String(presentedOn || '').slice(0, 10);
    if (!reason) {
      setError('Elegí el motivo de la reactivación.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha > todayISODateAR()) {
      setError('Elegí la fecha de la reactivación.');
      return;
    }
    if (!booksReady) {
      setError('Todavía se está leyendo la deuda de esta ficha.');
      return;
    }
    if (reason.id === 'otro' && note.length < 4) {
      setError('En Otro contá el motivo, al menos unas palabras.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      operationKey.current ??= crypto.randomUUID();
      if (!validDiscount) throw new Error('Verificá el descuento y su respaldo administrativo.');
      const concession = discountValue > 0.009
        ? collectionDiscount(saldo, { discount: money(discountValue), detail: discountDetail })
        : { discount: 0, detail: '' };
      await onConfirm({
        member: reviewed,
        requestId: operationKey.current,
        reasonId: reason.id,
        reasonLabel: reason.label,
        detail: note,
        presentedOn: fecha,
        amount: concession.discount > 0 ? finalBalance : saldo,
        owedMonthsLabel: concession.discount > 0 ? 'Saldo administrativo acordado; consultar el auxiliar actualizado.' : chargeQuote.source === 'connect' ? owedMonthsLabel : '',
        duesQuote: concession.discount > 0 || chargeQuote.source !== 'connect' ? [] : duesQuote,
        expectedAuxiliary: money((reviewed?.feeLedgerLines || []).reduce((sum, row) => sum + (Number(row.pending) || 0), 0)),
        discount: concession.discount,
        discountDetail: concession.detail,
      });
    } catch (err) {
      setError(err?.message || 'No se pudo registrar la reactivación.');
      setBusy(false);
    }
  };

  const downloadDebtPdf = async () => {
    if (!selected) {
      setError('Elegí el socio.');
      return;
    }
    setPdfBusy(true);
    setError('');
    try {
      let priced = selected;
      if (selected?.id && typeof repos.listFrozenDuesAgreement === 'function') {
        const agreement = await repos.listFrozenDuesAgreement(selected.id).catch(() => null);
        if (agreement) priced = { ...selected, frozenDuesAgreement: agreement };
      }
      const debt = reactivateDebtPdfPayload(priced);
      await downloadDuesDebtPdf({ member: priced, debt, asOf: new Date() });
    } catch (err) {
      setError(err?.message || 'No se pudo generar el PDF de meses adeudados.');
    } finally {
      setPdfBusy(false);
    }
  };

  return (
    <>
    <ModalDialog
      onClose={busy ? undefined : onClose}
      labelledBy="member-reactivate-title"
      contentStyle={{
        width: 'min(94vw, 640px)',
        padding: '1.25rem',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
        <div>
          <h4 id="member-reactivate-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
            Reincorporar socio
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            Volver al padrón operativo conservando el historial y las validaciones de cuenta.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>

      {!initialMember && <label className="form-group" style={{ display: 'block', marginBottom: '0.65rem' }}>
        <span className="form-label">Socio *</span>
        <div className="members-search-field">
          <Search size={16} aria-hidden="true" className="members-search-icon" />
          <input
            className="form-input members-search-input"
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(null);
            }}
            placeholder="Nombre, Nº de socio o DNI"
            autoComplete="off"
            disabled={busy}
          />
        </div>
      </label>}

      {selected ? (
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.88rem' }}>
          <strong>{selected.name}</strong>
          {' · Nº '}
          {selected.memberId}
          {selected.documentNumber ? ` · DNI ${selected.documentNumber}` : ''}
          {bajaPrevia ? ` · Baja: ${bajaPrevia}` : ''}
          {historicalDuplicate ? ' · Ficha histórica duplicada: requiere revisión' : reviewed && !eligible ? ' · No está de baja' : ''}
        </p>
      ) : hits.length > 0 ? (
        <ul className="members-search-requests" aria-label="Socios de baja" style={{ marginBottom: '0.75rem' }}>
          {hits.map((member) => (
            <li key={member.id || member.memberId}>
              <button
                type="button"
                className="members-search-request"
                onClick={() => setSelected(member)}
                disabled={busy}
              >
                <strong>{member.name || `Socio ${member.memberId}`}</strong>
                <span>
                  Nº {member.memberId}
                  {member.documentNumber ? ` · DNI ${member.documentNumber}` : ''}
                  {member.bajaMotivo ? ` · ${member.bajaMotivo}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p style={{ margin: '0 0 0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          {searching ? 'Buscando…' : 'Escribí el nombre, el número o el DNI de quien está de baja.'}
        </p>
      )}

      {readError && <p role="alert">{readError} <button type="button" className="btn btn-secondary btn-sm"
        onClick={() => setReload(n => n + 1)}>Volver a consultar</button></p>}
      {selected && <section aria-label="Deuda de la ficha" style={{ marginBottom: '1rem' }}>
        <h4>Estado de cuenta</h4>
        {!booksReady ? <p role="status">Consultando saldo y movimientos…</p> : <>
          <p><strong>{saldo < -0.009 ? 'Saldo a favor: ' : 'Saldo Connect: '}{saldoLabel}</strong></p>
          {chargeQuote.source === 'corte' && <p>Antecedente histórico LILA: {new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(owedTotal)}. No es un nuevo cobro ni un período mensual comprobado.</p>}
          {owedChoices.length ? <table className="mp-moves"><caption>Desglose documentado</caption><thead><tr><th>Concepto / período</th><th>Capital</th><th>Recargo</th><th>Pendiente</th></tr></thead><tbody>
            {owedChoices.map((row, index) => <tr key={row.dueOn + '-' + index}><td>{row.label || duesMonthLabel(row.dueOn)}</td><td>{money(row.capital).toLocaleString('es-AR')}</td><td>{money(row.surcharge).toLocaleString('es-AR')}</td><td>{money(row.payable).toLocaleString('es-AR')}</td></tr>)}
          </tbody></table> : saldo > 0.009 ? <p>Saldo sin desglose mensual conciliado. No se inventan cuotas.</p> : <p>Sin cuotas pendientes verificadas en esta ficha.</p>}
          {(reviewed?.familyPrincipalNumber || reviewed?.meta?.familyPrincipalNumber) && String(reviewed.familyPrincipalNumber || reviewed.meta?.familyPrincipalNumber) !== String(reviewed.memberId) && <p>La cuenta familiar corresponde al titular Nº {reviewed.familyPrincipalNumber || reviewed.meta?.familyPrincipalNumber}. No se duplica en este integrante.</p>}
        </>}
      </section>}
      {discountAllowed && <section aria-label="Descuento de reincorporación" style={{ marginBottom: '1rem' }}>
        <label className="form-group">
          <span className="form-label">Descuento autorizado ($)</span>
          <input className="form-input" type="number" min="0" max={saldo} step="0.01" value={discountInput} onChange={e=>setDiscountInput(e.target.value)} disabled={busy} placeholder="0" />
        </label>
        {discountValue > 0 && <label className="form-group">
          <span className="form-label">Referencia de autorización (acta o expediente) *</span>
          <input className="form-input" value={discountDetail} onChange={e=>setDiscountDetail(e.target.value)} disabled={busy} required maxLength={1000} placeholder="Identificación del respaldo administrativo" />
        </label>}
        <p><strong>Deuda definitiva: {new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS'}).format(finalBalance)}</strong></p>
        {!validDiscount && <p role="alert">El descuento no puede superar la deuda y requiere respaldo.</p>}
        <p>Se aplica a la deuda existente, no a cuotas futuras ni servicios independientes.</p>
      </section>}
      <label className="form-group" style={{ display: 'block', marginBottom: '0.75rem' }}>
        <span className="form-label">Motivo de reincorporación *</span>
        <select className="form-input" value={reasonId} onChange={e=>setReasonId(e.target.value)} disabled={busy}>
          <option value="">Elegí el motivo</option>
          {REACTIVATE_OPTIONS.map(opt=><option key={opt.id} value={opt.id}>{opt.label}</option>)}
        </select>
      </label>
      <details style={{ marginBottom: '0.85rem' }}>
        <summary>Ver antecedentes, movimientos y opciones administrativas</summary>
        <label className="form-group" style={{ display: 'block', marginBottom: '0.65rem', maxWidth: '16rem' }}>
          <span className="form-label">Fecha de reincorporación</span>
          <input className="form-input" type="date" max={todayISODateAR()} value={presentedOn} onChange={e=>setPresentedOn(e.target.value)} disabled={busy} required />
        </label>
        {selected && <ReactivacionCuenta member={reviewed || selected} propia={booksReady ? owedTotal : 0} lista={booksReady} movimientos={booksReady ? quoteMember?.feeLedgerLines || [] : null} />}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginBottom: '0.85rem' }}>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => setLilaOpen(true)}
          disabled={busy || !selected}
        >
          <Search size={14} aria-hidden="true" />
          Buscar en LILA
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            const group = selected?.familyGroupName || selected?.meta?.familyGroupName || '';
            openJevFloat([
              'Buscá bien en el Drive de LILA, corte 3 de noviembre de 2026.',
              `Socio Nº ${selected?.memberId || ''} ${selected?.name || ''}.`,
              group ? `Grupo familiar: ${group}.` : '',
              'Decime la deuda como estaba en el archivo, el grupo familiar y la baja. No inventes importes.',
            ].filter(Boolean).join('\n'));
          }}
          disabled={busy || !selected}
        >
          <Sparkles size={14} aria-hidden="true" />
          Que JEV busque
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={downloadDebtPdf}
          disabled={busy || pdfBusy || !selected}
        >
          <FileDown size={14} aria-hidden="true" />
          {pdfBusy ? 'PDF…' : 'Descargar PDF de meses'}
        </button>
      </div>
      </details>
      <p>La reincorporación no registra un pago. Si hay deuda, se aplica el circuito autorizado de regularización. El servidor verifica el saldo y el grupo antes de habilitar.</p>

      <label className="form-group" style={{ display: 'block', marginBottom: '0.85rem' }}>
        <span className="form-label">Detalle {reason?.id === 'otro' ? '*' : ''}</span>
        <textarea
          className="form-input"
          rows={2}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder={reason?.id === 'otro' ? 'Contá el motivo' : 'Nota o expediente, si hace falta'}
          disabled={busy}
          style={{ resize: 'vertical' }}
        />
      </label>

      {error ? <p className="conc-error" role="alert">{error}</p> : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-emerald" onClick={confirm} disabled={busy || !selected || !reason || !eligible || !booksReady || !validDiscount}>
          {busy ? 'Guardando…' : 'Volver al circuito normal'}
        </button>
      </div>
    </ModalDialog>
    {lilaOpen && selected ? (
      <Suspense fallback={null}>
        <LilaArchiveModal member={selected} onClose={() => setLilaOpen(false)} />
      </Suspense>
    ) : null}
    </>
  );
}

/**
 * Modal para generar / mostrar usuario y contraseña de portal.
 */
export function MemberCredentialsModal({
  open,
  member,
  busy = false,
  error = '',
  result = null,
  sending = '',
  notice = '',
  onClose,
  onGenerate,
  onSendWhatsApp,
  onSendEmail,
}) {
  const seed = useMemo(() => {
    return portalLoginFromEmail(member?.email) || {
      username: '',
      email: '',
      password: generatePassword(),
    };
  }, [member?.memberId, member?.email]);

  const [creds, setCreds] = useState(seed);
  const [showPass, setShowPass] = useState(true);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (open && member && !result) setCreds(seed);
  }, [open, member?.memberId, seed, result]);

  if (!open || !member) return null;

  const shown = result?.creds || creds;
  const canSend = String(shown.email || '').includes('@') && String(shown.password || '').length >= 6;

  const copy = async (value, label) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(''), 1600);
    } catch {
      setCopied('error');
    }
  };

  return (
    <ModalDialog
      onClose={busy ? undefined : onClose}
      labelledBy="member-creds-title"
      contentStyle={{
        width: 'min(92vw, 460px)',
        padding: '1.25rem',
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
        <div>
          <h4 id="member-creds-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
            {result ? 'Acceso generado' : 'Generar acceso'}
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {member.name} · Nº {member.memberId}
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>

      {!result ? (
        <p style={{ margin: '0 0 0.85rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          El socio entra con su email y esta contraseña. Queda vinculado a la ficha.
        </p>
      ) : (
        <p style={{ margin: '0 0 0.85rem', fontSize: '0.82rem', color: 'var(--emerald-accent)' }}>
          Credenciales listas. Copiá y entregá al socio; la contraseña no se vuelve a mostrar completa en el listado.
        </p>
      )}

      <div className="member-creds-grid">
        <label>
          <span>Email</span>
          <div className="member-creds-row">
            <input
              className="form-input"
              type="email"
              value={shown.email}
              readOnly={Boolean(result)}
              autoComplete="off"
              onChange={(e) => {
                if (result) return;
                const email = e.target.value.trim().toLowerCase();
                setCreds((c) => ({ ...c, email, username: email }));
              }}
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(shown.email, 'Email')} title="Copiar">
              <Copy size={14} />
            </button>
          </div>
        </label>
        <label>
          <span>Contraseña</span>
          <div className="member-creds-row">
            <input
              className="form-input"
              type={showPass ? 'text' : 'password'}
              value={shown.password}
              readOnly={Boolean(result)}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => !result && setCreds((c) => ({ ...c, password: e.target.value }))}
            />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowPass((v) => !v)} title={showPass ? 'Ocultar' : 'Mostrar'}>
              {showPass ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copy(shown.password, 'Contraseña')} title="Copiar">
              <Copy size={14} />
            </button>
            {!result ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                title="Regenerar"
                onClick={() => setCreds((c) => ({ ...c, password: generatePassword() }))}
              >
                <RefreshCw size={14} />
              </button>
            ) : null}
          </div>
        </label>
      </div>

      {copied && copied !== 'error' ? (
        <p style={{ margin: '0.5rem 0 0', fontSize: '0.78rem', color: 'var(--emerald-accent)' }}>{copied} copiado</p>
      ) : null}
      {notice ? <p style={{ margin: '0.5rem 0 0', fontSize: '0.78rem', color: 'var(--emerald-accent)' }}>{notice}</p> : null}
      {error ? <p className="conc-error" role="alert" style={{ marginTop: '0.65rem' }}>{error}</p> : null}

      <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, marginTop: '1rem' }}>
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
          {result ? 'Cerrar' : 'Cancelar'}
        </button>
        <button
          type="button"
          className="btn btn-emerald"
          disabled={busy || !canSend || !member.phone}
          title={member.phone ? 'Abrir WhatsApp con las credenciales' : 'La ficha no tiene celular'}
          onClick={() => onSendWhatsApp?.(shown)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <WhatsAppIcon size={16} />
          {sending === 'whatsapp' ? 'Abriendo…' : 'WhatsApp'}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !canSend}
          onClick={() => onSendEmail?.(shown)}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <Mail size={16} /> {sending === 'email' ? 'Enviando…' : 'Enviar por email'}
        </button>
        {!result ? (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || !canSend}
            onClick={() => onGenerate?.(shown)}
          >
            <KeyRound size={14} /> {busy && !sending ? 'Creando…' : 'Crear acceso'}
          </button>
        ) : null}
      </div>
    </ModalDialog>
  );
}
