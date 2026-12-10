import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, X, UserPlus, UserRound, Users, Home,
  AlertTriangle, CheckCircle2, Ban, Pencil, MapPin, Ticket, Minus, Plus, FileDown,
} from 'lucide-react';
import { formatCurrency } from '../../domain/accounting/journal';
import { isOperationalMember } from '../../domain/members/operationalVisibility';
import {
  buildZoneBoard,
  evaluateZoneSale,
  findSeatedMember,
  guestLabel,
  isUnnamedGuest,
  MAX_PEOPLE_PER_SALE,
  normalizeGuestName,
  salePaymentLabel,
  sortedZones,
  validateZonesDraft,
  zoneInk,
} from '../../domain/events/fiestaZones';
import FiestaZoneMap from './FiestaZoneMap';
import CollectMethodForm from '../CollectMethodForm';
import { poolSeasonSaleTenders } from '../../domain/pool/poolCheckout';
import { familyPrincipalOf, memberNumberOf } from '../../domain/members/households';
import { listHouseholdByPrincipal } from '../../data/repos';
import { isSupabaseConfigured } from '../../lib/supabase';
import { exportFiestaTicketPdf } from '../../domain/events/exportFiestaTicketPdf';
import './fiestaZones.css';


/** En la nube es el id de la ficha; en modo demo, el número de socio. */
function memberKey(m) {
  return m?.id || m?.memberId;
}

function newRequestId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0').slice(-12)}`;
}

function eventDateLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' });
  const time = d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' });
  return `${day.charAt(0).toUpperCase()}${day.slice(1)} · ${time} h`;
}

function useMemberSearch(members, query, limit = 6) {
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return (members || [])
      .filter((m) => `${m.name || ''} ${m.memberId || ''} ${m.documentNumber || ''}`.toLowerCase().includes(q))
      .slice(0, limit);
  }, [members, query, limit]);
}

function MemberPicker({ members, placeholder, onPick, disabledIds = new Set(), event, registrations, allowSeated = false }) {
  const [query, setQuery] = useState('');
  const hits = useMemberSearch(members, query);
  return (
    <div className="fiesta-picker">
      <div className="members-search-field">
        <Search size={17} className="members-search-icon" aria-hidden="true" />
        <input
          className="members-search-input"
          placeholder={placeholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoComplete="off"
        />
        {query ? (
          <button type="button" className="members-search-clear" onClick={() => setQuery('')} aria-label="Limpiar">
            <X size={14} />
          </button>
        ) : null}
      </div>
      {hits.length > 0 ? (
        <ul className="fiesta-picker-hits">
          {hits.map((m) => {
            const seated = findSeatedMember(event, registrations, memberKey(m));
            const operational = isOperationalMember(m);
            const taken = disabledIds.has(memberKey(m)) || (Boolean(seated) && !allowSeated);
            return (
              <li key={memberKey(m)}>
                <button
                  type="button"
                  disabled={taken}
                  onClick={() => {
                    onPick(m);
                    setQuery('');
                  }}
                >
                  <strong>{m.name}</strong>
                  <span>
                    Nº {m.memberId}
                    {seated ? ` · ya está en ${seated.zone?.name || 'otra zona'}` : ''}
                    {!seated && disabledIds.has(memberKey(m)) ? ' · ya anotado' : ''}
                    {!seated && !operational ? ' · no activo' : ''}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ZoneEditor({ event, board, onSave, onClose }) {
  const [draft, setDraft] = useState(() => sortedZones(event).map((z) => ({ ...z })));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const soldByCode = new Map(board.zones.map((z) => [Number(z.code), z.sold]));
  const set = (i, patch) => setDraft((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <form
      className="fiesta-zone-editor"
      onSubmit={async (e) => {
        e.preventDefault();
        const errors = validateZonesDraft(draft);
        if (errors.length) { setError(errors[0]); return; }
        setBusy(true);
        setError('');
        try {
          await onSave(draft);
          onClose();
        } catch (err) {
          setError(err?.message || 'No se pudieron guardar las zonas.');
        } finally {
          setBusy(false);
        }
      }}
    >
      <table>
        <thead>
          <tr><th>Zona</th><th>Lugares</th><th>Precio por lugar</th><th>Vendidos</th></tr>
        </thead>
        <tbody>
          {draft.map((z, i) => {
            const sold = soldByCode.get(Number(z.code)) || 0;
            return (
              <tr key={z.code}>
                <td>
                  <span className="fiesta-dot" style={{ background: z.color }} aria-hidden="true" />
                  <input className="form-input" value={z.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Nombre de la zona ${z.code}`} />
                </td>
                <td><input className="form-input" type="number" min={Math.max(1, sold)} value={z.capacity} onChange={(e) => set(i, { capacity: e.target.value })} aria-label={`Lugares de ${z.name}`} /></td>
                <td>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={z.price}
                    disabled={sold > 0}
                    title={sold > 0 ? 'Con ventas hechas el precio queda fijo.' : undefined}
                    onChange={(e) => set(i, { price: e.target.value })}
                    aria-label={`Precio por lugar de ${z.name}`}
                  />
                </td>
                <td className="fiesta-num">{sold}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {error ? <p className="conc-error" role="alert">{error}</p> : null}
      <div className="fiesta-row-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Cancelar</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Guardando…' : 'Guardar zonas'}</button>
      </div>
    </form>
  );
}

/** Socios e invitados con nombre, uno por uno; los invitados sin nombre, en un solo chip. */
function PeopleChips({ people, onRemove }) {
  const unnamed = people.filter(isUnnamedGuest).length;
  return (
    <ul className={`fiesta-people${onRemove ? ' fiesta-people--edit' : ''}`}>
      {people.map((p, i) => (isUnnamedGuest(p) ? null : (
        <li key={`${p.memberId || p.name}-${i}`} className={p.kind === 'socio' ? 'is-socio' : 'is-guest'}>
          {p.kind === 'socio' ? <UserRound size={12} aria-hidden="true" /> : <UserPlus size={12} aria-hidden="true" />}
          {guestLabel(p)}
          <small>{p.kind === 'socio' && p.memberNumber ? `Nº ${p.memberNumber}` : 'invitado'}</small>
          {onRemove ? (
            <button type="button" aria-label={`Quitar a ${p.name}`} onClick={() => onRemove(i)}>
              <X size={12} />
            </button>
          ) : null}
        </li>
      )))}
      {unnamed > 0 ? (
        <li className="is-guest is-bulk">
          <Ticket size={12} aria-hidden="true" />
          {unnamed} {unnamed === 1 ? 'entrada' : 'entradas'}
          <small>{unnamed === 1 ? 'invitado sin nombre' : 'invitados sin nombre'}</small>
        </li>
      ) : null}
    </ul>
  );
}

function TicketButton({ sale, event, zone, titularName, primary = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!sale?.ticketCode) return null;
  const download = async () => {
    setBusy(true);
    setError('');
    try {
      await exportFiestaTicketPdf({ sale, event, zone, titularName });
    } catch (err) {
      setError(err?.message || 'No se pudo armar el comprobante.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={`btn ${primary ? 'btn-primary' : 'btn-secondary'} btn-sm`}
        onClick={download}
        disabled={busy}
        title="Descargar el comprobante con QR"
      >
        <FileDown size={13} /> {busy ? 'Armando…' : 'Comprobante'}
      </button>
      {error ? <small className="fiesta-ticket-error" role="alert">{error}</small> : null}
    </>
  );
}

function SaleCard({ sale, event, zone, titularName, onVoid }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const people = sale.attendees || [];
  const time = sale.registeredAt
    ? new Date(sale.registeredAt).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  return (
    <li className="fiesta-sale" style={{ '--zone': zone?.color }}>
      <header>
        <div>
          <strong>{titularName}</strong>
          <span>
            {people.length} {people.length === 1 ? 'lugar' : 'lugares'} · {formatCurrency(sale.amountPaid)} · {salePaymentLabel(sale, formatCurrency)}
            {time ? ` · ${time}` : ''}
          </span>
        </div>
        <div className="fiesta-sale-actions">
          {!asking ? <TicketButton sale={sale} event={event} zone={zone} titularName={titularName} /> : null}
          {onVoid && !asking ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAsking(true)} title="Anular venta">
              <Ban size={13} /> Anular
            </button>
          ) : null}
        </div>
      </header>
      <PeopleChips people={people} />
      {asking ? (
        <div className="fiesta-void">
          <input
            className="form-input"
            placeholder="Motivo de la anulación"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
          />
          <p className="ops-muted">
            Libera los lugares y registra el contraasiento{sale.paymentMethod === 'efectivo' ? ' y la devolución en la caja abierta' : ''}.
          </p>
          {error ? <p className="conc-error" role="alert">{error}</p> : null}
          <div className="fiesta-row-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => { setAsking(false); setError(''); }}>Volver</button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy || reason.trim().length < 5}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await onVoid(sale.id, reason);
                } catch (err) {
                  setError(err?.message || 'No se pudo anular.');
                  setBusy(false);
                }
              }}
            >
              Confirmar anulación
            </button>
          </div>
        </div>
      ) : null}
    </li>
  );
}

export default function FiestaZonesBoard({
  event,
  registrations = [],
  members = [],
  sellZoneSeats,
  voidZoneSale,
  saveEventZones,
  paymentPlans = [],
}) {
  const board = useMemo(() => buildZoneBoard(event, registrations), [event, registrations]);
  const [zoneId, setZoneId] = useState(null);
  const [titular, setTitular] = useState(null);
  const [attendees, setAttendees] = useState([]);
  const [guestName, setGuestName] = useState('');
  const payDraftRef = useRef({ method: 'efectivo', ready: true });
  const [payMethod, setPayMethod] = useState('efectivo');
  const [payReady, setPayReady] = useState(true);
  const [payKey, setPayKey] = useState(0);
  const [family, setFamily] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastSale, setLastSale] = useState(null);
  const [editing, setEditing] = useState(false);
  const [listZone, setListZone] = useState('all');
  const requestRef = useRef(newRequestId());
  const formRef = useRef(null);

  const zone = board.zones.find((z) => z.id === zoneId) || null;
  const membersById = useMemo(() => new Map((members || []).map((m) => [memberKey(m), m])), [members]);
  const check = evaluateZoneSale({
    event,
    zone,
    titular,
    attendees,
    registrations,
    isOperational: (m) => isOperationalMember(m),
  });
  const takenIds = new Set(attendees.filter((p) => p.kind === 'socio').map((p) => p.memberId));
  const isOpen = event.status === 'published';

  // Grupo familiar del que compra: titular e integrantes, como en la pileta.
  const principal = titular ? (familyPrincipalOf(titular) || memberNumberOf(titular) || '') : '';
  useEffect(() => {
    if (!principal) {
      setFamily([]);
      return undefined;
    }
    const sameGroup = (row) => (familyPrincipalOf(row) || memberNumberOf(row)) === principal;
    setFamily((members || []).filter(sameGroup));
    if (!isSupabaseConfigured) return undefined;
    let cancel = false;
    listHouseholdByPrincipal(principal).then((rows) => {
      if (cancel || !Array.isArray(rows) || !rows.length) return;
      const local = new Map((members || []).map((row) => [String(row.memberId), row]));
      setFamily(rows.map((row) => ({ ...row, ...(local.get(String(row.memberId)) || {}) })).filter((row) => row.id));
    }).catch(() => { /* Queda el grupo que ya está en el padrón cargado. */ });
    return () => { cancel = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se recarga al cambiar de grupo, no por cada socio cargado
  }, [principal]);

  const familyOptions = useMemo(() => family
    .filter((m) => memberKey(m) !== memberKey(titular))
    .map((m) => {
      const key = memberKey(m);
      const seated = findSeatedMember(event, registrations, key);
      const added = attendees.some((p) => p.kind === 'socio' && p.memberId === key);
      const operational = isOperationalMember(m);
      return { member: m, key, seated, added, operational, available: !seated && !added && operational };
    }), [family, titular, event, registrations, attendees]);
  const familyFree = familyOptions.filter((row) => row.available);

  const addFamily = (rows) => {
    if (!rows.length) return;
    setAttendees((current) => {
      const named = current.filter((p) => !isUnnamedGuest(p));
      const unnamed = current.filter(isUnnamedGuest);
      const extra = rows.map(({ member: m }) => ({ kind: 'socio', memberId: memberKey(m), memberNumber: m.memberId, name: m.name }));
      return [...named, ...extra, ...unnamed];
    });
    requestRef.current = newRequestId();
  };

  const unnamedCount = attendees.filter(isUnnamedGuest).length;
  const freeHere = board.zones.find((z) => z.id === zoneId)?.free ?? MAX_PEOPLE_PER_SALE;
  const setUnnamed = (n) => {
    const next = Math.max(0, n);
    setAttendees((rows) => {
      const named = rows.filter((p) => !isUnnamedGuest(p));
      return [...named, ...Array.from({ length: next }, () => ({ kind: 'invitado', name: null }))];
    });
    requestRef.current = newRequestId();
  };

  const resetSale = () => {
    setTitular(null);
    setAttendees([]);
    setGuestName('');
    setError('');
    requestRef.current = newRequestId();
  };

  const pickZone = (z) => {
    setZoneId(z.id);
    setListZone(z.id);
    setError('');
    requestRef.current = newRequestId();
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };

  const addSocio = (m) => {
    setAttendees((rows) => [...rows, { kind: 'socio', memberId: memberKey(m), memberNumber: m.memberId, name: m.name }]);
    requestRef.current = newRequestId();
  };

  const addGuest = () => {
    const name = normalizeGuestName(guestName);
    if (name.length < 3) return;
    setAttendees((rows) => [...rows, { kind: 'invitado', name }]);
    setGuestName('');
    requestRef.current = newRequestId();
  };

  const confirm = async () => {
    if (!check.canSell) return;
    setBusy(true);
    setError('');
    try {
      const sale = await sellZoneSeats({
        requestId: requestRef.current,
        eventId: event.id,
        zoneId: zone.id,
        titular,
        attendees,
        tenders: check.total > 0 ? poolSeasonSaleTenders(payDraftRef.current, check.total) : [],
        total: check.total,
      });
      setLastSale({ sale, zone, titularName: titular.name });
      resetSale();
      setPayKey((k) => k + 1);
    } catch (err) {
      setError(err?.message || 'No se pudo registrar la venta.');
    } finally {
      setBusy(false);
    }
  };

  const listed = board.zones.filter((z) => listZone === 'all' || z.id === listZone);
  const { totals } = board;

  return (
    <div className="fiesta-board">
      <section className="fiesta-flyer" aria-label={`Venta por zonas de ${event.title}`}>
        <header className="fiesta-flyer-head">
          <span className="fiesta-medal"><img src="/logo-jockey-club.png" alt="Jockey Club San Juan" /></span>
          <div>
            <p className="fiesta-kicker">Venta por zonas · Sector pileta</p>
            <h2>{event.title}</h2>
            <p className="fiesta-date">{eventDateLabel(event.startsAt)}</p>
          </div>
          {!isOpen ? <span className="fiesta-state">Sin publicar: no se vende</span> : null}
        </header>

        <dl className="fiesta-kpis">
          <div><dt>Vendidos</dt><dd>{totals.sold}<small> / {totals.capacity}</small></dd></div>
          <div><dt>Libres</dt><dd>{totals.free}</dd></div>
          <div><dt>Socios</dt><dd>{totals.socios}</dd></div>
          <div><dt>Invitados</dt><dd>{totals.invitados}</dd></div>
          <div><dt>Recaudado</dt><dd>{formatCurrency(totals.collected)}</dd></div>
        </dl>
        <div className="fiesta-total-track" role="meter" aria-label="Lugares vendidos del evento" aria-valuemin={0} aria-valuemax={totals.capacity} aria-valuenow={totals.sold}>
          {board.zones.map((z) => (
            <span key={z.id} style={{ width: totals.capacity ? `${(z.sold / totals.capacity) * 100}%` : 0, background: z.color }} />
          ))}
        </div>

        <div className="fiesta-flyer-body">
          <div className="fiesta-map-wrap">
            <FiestaZoneMap zones={board.zones} selectedId={zoneId} onSelect={pickZone} />
            <p className="fiesta-map-hint"><MapPin size={13} aria-hidden="true" /> Tocá una zona para vender. El color se llena a medida que se ocupa.</p>
          </div>
          <ul className="fiesta-zone-cards">
            {board.zones.map((z) => (
              <li key={z.id}>
                <button
                  type="button"
                  className={`fiesta-zone-card${zoneId === z.id ? ' is-active' : ''}${z.full ? ' is-full' : ''}`}
                  style={{ '--zone': z.color, '--zone-ink': z.ink }}
                  onClick={() => pickZone(z)}
                >
                  <span className="fiesta-zone-badge">{z.code}</span>
                  <span className="fiesta-zone-copy">
                    <strong>{z.name}</strong>
                    <span>{formatCurrency(z.price)} por lugar · {z.full ? 'Completa' : `${z.free} libres`}</span>
                    <span className="fiesta-zone-bar"><i style={{ width: `${z.pct}%` }} /></span>
                  </span>
                  <span className="fiesta-zone-count">{z.sold}<small>/{z.capacity}</small></span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {lastSale ? (
        <div className="fiesta-last-sale" role="status" style={{ '--zone': lastSale.zone.color }}>
          <CheckCircle2 size={16} aria-hidden="true" />
          <p>
            <strong>Venta registrada</strong>
            {lastSale.zone.name} · {lastSale.sale.guestsCount} {lastSale.sale.guestsCount === 1 ? 'lugar' : 'lugares'} para {lastSale.titularName}
          </p>
          <TicketButton sale={lastSale.sale} event={event} zone={lastSale.zone} titularName={lastSale.titularName} primary />
          <button type="button" className="fiesta-last-sale-close" aria-label="Cerrar aviso" onClick={() => setLastSale(null)}>
            <X size={14} />
          </button>
        </div>
      ) : null}

      <div className="fiesta-columns">
        <section className="glass-card fiesta-sell" ref={formRef} aria-label="Vender lugares">
          <h3><Ticket size={16} aria-hidden="true" /> Vender lugares</h3>

          <ol className="fiesta-steps">
            <li className={zone ? 'is-done' : ''}>
              <span className="fiesta-step-n">1</span>
              <div>
                <strong>Zona</strong>
                {zone ? (
                  <p className="fiesta-chosen" style={{ '--zone': zone.color, '--zone-ink': zoneInk(zone.color) }}>
                    <span>{zone.name}</span> {formatCurrency(zone.price)} por lugar · {zone.free} libres
                  </p>
                ) : (
                  <p className="ops-muted">Tocá una zona en el mapa.</p>
                )}
              </div>
            </li>

            <li className={titular ? 'is-done' : ''}>
              <span className="fiesta-step-n">2</span>
              <div>
                <strong>Socio que compra</strong>
                {titular ? (
                  <p className="fiesta-titular">
                    {titular.name} <small>Nº {titular.memberId}</small>
                    {!isOperationalMember(titular) ? <em> · no está activo</em> : null}
                    <button type="button" className="members-search-clear" onClick={resetSale} aria-label="Cambiar socio"><X size={13} /></button>
                  </p>
                ) : (
                  <MemberPicker
                    members={members}
                    event={event}
                    registrations={registrations}
                    allowSeated
                    placeholder="Nombre, Nº de socio o DNI…"
                    onPick={(m) => {
                      setTitular(m);
                      setError('');
                      requestRef.current = newRequestId();
                      if (!findSeatedMember(event, registrations, memberKey(m))) {
                        setAttendees([{ kind: 'socio', memberId: memberKey(m), memberNumber: m.memberId, name: m.name }]);
                      } else {
                        setAttendees([]);
                      }
                    }}
                  />
                )}
              </div>
            </li>

            <li className={attendees.length ? 'is-done' : ''}>
              <span className="fiesta-step-n">3</span>
              <div>
                <strong>Quiénes van <small>({attendees.length} {attendees.length === 1 ? 'lugar' : 'lugares'})</small></strong>
                {attendees.length ? (
                  <PeopleChips
                    people={attendees}
                    onRemove={(i) => {
                      setAttendees((rows) => rows.filter((_, idx) => idx !== i));
                      requestRef.current = newRequestId();
                    }}
                  />
                ) : null}
                {titular ? (
                  <div className="fiesta-add">
                    {familyOptions.length ? (
                      <div className="fiesta-family" aria-label="Grupo familiar">
                        <div className="fiesta-family-head">
                          <span><Home size={13} aria-hidden="true" /> Grupo familiar</span>
                          {familyFree.length > 1 ? (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => addFamily(familyFree)}>
                              <Users size={13} /> Sumar a todos ({familyFree.length})
                            </button>
                          ) : null}
                        </div>
                        <ul>
                          {familyOptions.map((row) => (
                            <li key={row.key}>
                              <button
                                type="button"
                                className={row.added ? 'is-added' : ''}
                                disabled={!row.available}
                                onClick={() => addFamily([row])}
                                title={row.seated ? `Ya tiene lugar en ${row.seated.zone?.name || 'otra zona'}` : undefined}
                              >
                                {row.added ? <CheckCircle2 size={13} aria-hidden="true" /> : <UserPlus size={13} aria-hidden="true" />}
                                {row.member.name}
                                <small>
                                  {row.added ? 'anotado'
                                    : row.seated ? `ya en ${row.seated.zone?.name || 'otra zona'}`
                                      : !row.operational ? 'no activo'
                                        : `Nº ${row.member.memberId}`}
                                </small>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    <MemberPicker
                      members={members}
                      event={event}
                      registrations={registrations}
                      disabledIds={takenIds}
                      placeholder="Sumar otro socio…"
                      onPick={addSocio}
                    />
                    <div className="fiesta-guest-add">
                      <input
                        className="form-input"
                        placeholder="Invitado: nombre y apellido"
                        value={guestName}
                        maxLength={80}
                        onChange={(e) => setGuestName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); addGuest(); }
                        }}
                      />
                      <button type="button" className="btn btn-secondary btn-sm" onClick={addGuest} disabled={normalizeGuestName(guestName).length < 3}>
                        <UserPlus size={14} /> Invitado
                      </button>
                    </div>
                    <div className="fiesta-bulk">
                      <span>
                        <strong>Entradas sin nombre</strong>
                        <small>Para invitados que todavía no se sabe quiénes son.</small>
                      </span>
                      <div className="fiesta-stepper" role="group" aria-label="Entradas sin nombre">
                        <button
                          type="button"
                          aria-label="Una entrada menos"
                          onClick={() => setUnnamed(unnamedCount - 1)}
                          disabled={unnamedCount === 0}
                        >
                          <Minus size={14} />
                        </button>
                        <output aria-live="polite">{unnamedCount}</output>
                        <button
                          type="button"
                          aria-label="Una entrada más"
                          onClick={() => setUnnamed(unnamedCount + 1)}
                          disabled={attendees.length >= Math.min(MAX_PEOPLE_PER_SALE, freeHere)}
                        >
                          <Plus size={14} />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            </li>

            <li className={check.canSell ? 'is-done' : ''}>
              <span className="fiesta-step-n">4</span>
              <div>
                <strong>Cobro</strong>
                <p className="fiesta-sum">
                  {check.seats} × {formatCurrency(check.price)} = <b>{formatCurrency(check.total)}</b>
                </p>
                {check.total > 0 ? (
                  <CollectMethodForm
                    key={payKey}
                    seasonSale={isSupabaseConfigured}
                    amount={check.total}
                    formatCurrency={formatCurrency}
                    disabled={busy}
                    paymentPlans={paymentPlans}
                    conceptLabel="La entrada"
                    ariaLabel="Medio de cobro de las entradas"
                    onDraft={(draft) => {
                      payDraftRef.current = draft;
                      setPayMethod(draft.method);
                      setPayReady(draft.ready !== false);
                      requestRef.current = newRequestId();
                    }}
                    mercadoPago={payMethod === 'mercadopago' ? (
                      <p className="fiesta-mp-note" role="status">
                        Mercado Pago por QR todavía no está conectado a la venta de fiestas. Cobrá con otro medio, o elegí
                        Transferencia → Mercado Pago si el socio ya pagó a la cuenta del club.
                      </p>
                    ) : null}
                  />
                ) : null}
              </div>
            </li>
          </ol>

          {(zone || titular) && check.blockers.length ? (
            <ul className="pool-blockers">
              {check.blockers.map((b) => <li key={b}><AlertTriangle size={13} /> {b}</li>)}
            </ul>
          ) : null}
          {error ? <p className="conc-error" role="alert">{error}</p> : null}

          <button
            type="button"
            className="btn btn-primary fiesta-confirm"
            disabled={busy || !check.canSell || (check.total > 0 && (!payReady || payMethod === 'mercadopago'))}
            onClick={confirm}
            style={zone ? { '--zone': zone.color } : undefined}
          >
            <Ticket size={16} />
            {busy
              ? 'Registrando…'
              : `Vender ${check.seats || ''} ${check.seats === 1 ? 'lugar' : 'lugares'}${check.total > 0 ? ` · ${formatCurrency(check.total)}` : ''}`}
          </button>
          <p className="ops-muted fiesta-note">
            Se guarda en el sistema con el asiento contable{check.total > 0 && ['efectivo', 'a_cuenta', 'mixto'].includes(payMethod) ? ' y el efectivo en la caja abierta' : ''}. El cupo se controla al confirmar, aunque vendan desde otra computadora.
          </p>
        </section>

        <section className="glass-card fiesta-list" aria-label="Ventas por zona">
          <div className="fiesta-list-head">
            <h3><Users size={16} aria-hidden="true" /> Ventas por zona</h3>
            {typeof saveEventZones === 'function' ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing((v) => !v)}>
                <Pencil size={13} /> {editing ? 'Cerrar' : 'Cupos y precios'}
              </button>
            ) : null}
          </div>
          {editing ? (
            <ZoneEditor event={event} board={board} onSave={(zones) => saveEventZones(event.id, zones)} onClose={() => setEditing(false)} />
          ) : null}
          <div className="fiesta-filter" role="tablist" aria-label="Filtrar por zona">
            <button type="button" role="tab" aria-selected={listZone === 'all'} className={listZone === 'all' ? 'is-active' : ''} onClick={() => setListZone('all')}>
              Todas · {totals.sales}
            </button>
            {board.zones.map((z) => (
              <button
                key={z.id}
                type="button"
                role="tab"
                aria-selected={listZone === z.id}
                className={listZone === z.id ? 'is-active' : ''}
                style={{ '--zone': z.color, '--zone-ink': z.ink }}
                onClick={() => setListZone(z.id)}
              >
                {z.code} · {z.sales.length}
              </button>
            ))}
          </div>
          {listed.every((z) => z.sales.length === 0) ? (
            <p className="ops-muted fiesta-empty">Todavía no hay ventas{listZone !== 'all' ? ' en esta zona' : ''}.</p>
          ) : (
            listed.filter((z) => z.sales.length).map((z) => (
              <div key={z.id} className="fiesta-list-zone" style={{ '--zone': z.color }}>
                <h4>
                  <span className="fiesta-dot" style={{ background: z.color }} aria-hidden="true" />
                  {z.name}
                  <small>{z.sold} de {z.capacity} · {z.socios} socios · {z.invitados} invitados · {formatCurrency(z.collected)}</small>
                </h4>
                <ul>
                  {z.sales.map((sale) => (
                    <SaleCard
                      key={sale.id}
                      sale={sale}
                      event={event}
                      zone={z}
                      titularName={membersById.get(sale.memberId)?.name || sale.memberName || 'Socio'}
                      onVoid={typeof voidZoneSale === 'function' ? voidZoneSale : null}
                    />
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      </div>
    </div>
  );
}
