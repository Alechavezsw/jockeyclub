import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, X, Users, AlertTriangle, CheckCircle2, Ban, Pencil, MapPin, Ticket, Minus, Plus,
  FileDown, ChevronLeft, ChevronRight, ChevronDown, RotateCcw, LayoutGrid, FileSpreadsheet, FileText, Armchair,
} from 'lucide-react';
import { formatCurrency } from '../../domain/accounting/journal';
import { isOperationalMember } from '../../domain/members/operationalVisibility';
import {
  buildZoneBoard,
  salePaymentLabel,
  sortedZones,
  validateZonesDraft,
  zoneInk,
} from '../../domain/events/fiestaZones';
import {
  MAX_TICKETS_PER_SALE,
  buildBuyers,
  buildFiestaReport,
  evaluateTicketSale,
  filterBuyers,
  paginate,
  tablesLabel,
  zoneHasTables,
  zoneTables,
} from '../../domain/events/fiestaTables';
import FiestaZoneMap from './FiestaZoneMap';
import CollectMethodForm from '../CollectMethodForm';
import { poolSeasonSaleTenders } from '../../domain/pool/poolCheckout';
import { isSupabaseConfigured } from '../../lib/supabase';
import { exportFiestaTicketPdf } from '../../domain/events/exportFiestaTicketPdf';
import './fiestaZones.css';

const PAGE_SIZE = 10;
const TABLES_PAGE_SIZE = 24;
const QUICK_QTY = [1, 2, 4, 6, 8, 10];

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

function shortStamp(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString('es-AR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires',
  });
}

function entradas(n) {
  return `${n} ${Number(n) === 1 ? 'entrada' : 'entradas'}`;
}

function placeText(p) {
  return `${p.zone?.name || 'Zona'}${p.table ? ` · Mesa ${p.table}` : ''}`;
}

function MemberPicker({ members, placeholder, onPick, buyersById }) {
  const [query, setQuery] = useState('');
  const hits = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return (members || [])
      .filter((m) => `${m.name || ''} ${m.memberId || ''} ${m.documentNumber || ''}`.toLowerCase().includes(q))
      .slice(0, 6);
  }, [members, query]);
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
          aria-label="Buscar socio que compra"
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
            const bought = buyersById.get(memberKey(m));
            return (
              <li key={memberKey(m)}>
                <button type="button" onClick={() => { onPick(m); setQuery(''); }}>
                  <strong>{m.name}</strong>
                  <span>
                    Nº {m.memberId}
                    {bought ? ` · ya tiene ${entradas(bought.tickets)}` : ''}
                    {!isOperationalMember(m) ? ' · no activo' : ''}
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
  const [draft, setDraft] = useState(() => sortedZones(event).map((z) => ({
    ...z,
    tablesCount: z.tablesCount || '',
    seatsPerTable: z.seatsPerTable || '',
  })));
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
      <p className="ops-muted fiesta-editor-help">
        Con mesas, el cupo de la zona es mesas × personas por mesa. Dejá «Mesas» vacío para vender sin mesa.
      </p>
      <div className="fiesta-editor-scroll">
        <table>
          <thead>
            <tr><th>Zona</th><th>Mesas</th><th>Por mesa</th><th>Lugares</th><th>Precio</th><th>Vendidas</th></tr>
          </thead>
          <tbody>
            {draft.map((z, i) => {
              const sold = soldByCode.get(Number(z.code)) || 0;
              const tables = Number(z.tablesCount) || 0;
              return (
                <tr key={z.code}>
                  <td>
                    <span className="fiesta-dot" style={{ background: z.color }} aria-hidden="true" />
                    <input className="form-input" value={z.name} maxLength={40} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Nombre de la zona ${z.code}`} />
                  </td>
                  <td>
                    <input className="form-input" type="number" min="0" max="300" placeholder="—" value={z.tablesCount}
                      onChange={(e) => set(i, { tablesCount: e.target.value })} aria-label={`Mesas de ${z.name}`} />
                  </td>
                  <td>
                    <input className="form-input" type="number" min="1" max="50" placeholder="—" value={z.seatsPerTable}
                      disabled={!tables} onChange={(e) => set(i, { seatsPerTable: e.target.value })} aria-label={`Personas por mesa de ${z.name}`} />
                  </td>
                  <td>
                    {tables ? (
                      <output className="fiesta-num" aria-label={`Lugares de ${z.name}`}>{tables * (Number(z.seatsPerTable) || 0) || '—'}</output>
                    ) : (
                      <input className="form-input" type="number" min={Math.max(1, sold)} value={z.capacity}
                        onChange={(e) => set(i, { capacity: e.target.value })} aria-label={`Lugares de ${z.name}`} />
                    )}
                  </td>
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
                      aria-label={`Precio por entrada de ${z.name}`}
                    />
                  </td>
                  <td className="fiesta-num">{sold}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error ? <p className="conc-error" role="alert">{error}</p> : null}
      <div className="fiesta-row-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Cancelar</button>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Guardando…' : 'Guardar'}</button>
      </div>
    </form>
  );
}

function TicketButton({ sale, event, zone, titularName, primary = false, label = 'Boleto' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!sale?.ticketCode) return null;
  const download = async () => {
    setBusy(true);
    setError('');
    try {
      await exportFiestaTicketPdf({ sale, event, zone, titularName });
    } catch (err) {
      setError(err?.message || 'No se pudo armar el boleto.');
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
        title="Descargar el boleto con QR"
      >
        <FileDown size={13} /> {busy ? 'Armando…' : label}
      </button>
      {error ? <small className="fiesta-ticket-error" role="alert">{error}</small> : null}
    </>
  );
}

function VoidButton({ sale, onVoid }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!onVoid) return null;
  if (!asking) {
    return (
      <button type="button" className="btn btn-secondary btn-sm fiesta-void-btn" onClick={() => setAsking(true)} title="Anular esta compra">
        <Ban size={13} /> Anular
      </button>
    );
  }
  return (
    <div className="fiesta-void">
      <input className="form-input" placeholder="Motivo de la anulación" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} autoFocus />
      <p className="ops-muted">
        Libera la mesa y registra el contraasiento{sale.paymentMethod === 'efectivo' ? ' y la devolución en la caja abierta' : ''}.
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
  );
}

function Pager({ info, onPage, label }) {
  if (info.total <= 0) return null;
  return (
    <nav className="fiesta-pager" aria-label={label}>
      <span>{info.from}–{info.to} de {info.total}</span>
      <div>
        <button type="button" onClick={() => onPage(info.page - 1)} disabled={info.page === 0} aria-label="Página anterior">
          <ChevronLeft size={16} />
        </button>
        <output aria-live="polite">{info.page + 1} / {info.pages}</output>
        <button type="button" onClick={() => onPage(info.page + 1)} disabled={info.page >= info.pages - 1} aria-label="Página siguiente">
          <ChevronRight size={16} />
        </button>
      </div>
    </nav>
  );
}

function ExportMenu({ report }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const run = async (kind) => {
    setBusy(kind);
    setError('');
    try {
      const mod = await import('../../domain/events/exportFiestaReport');
      if (kind === 'pdf') await mod.exportFiestaReportPdf(report);
      else await mod.exportFiestaReportXlsx(report);
      setOpen(false);
    } catch (err) {
      setError(err?.message || 'No se pudo armar el reporte.');
    } finally {
      setBusy('');
    }
  };
  return (
    <div className="fiesta-export" ref={ref}>
      <button type="button" className="fiesta-flyer-btn" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu">
        <FileDown size={14} /> Exportar reporte <ChevronDown size={13} />
      </button>
      {open ? (
        <div className="fiesta-export-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => run('pdf')} disabled={Boolean(busy)}>
            <FileText size={15} />
            <span><strong>{busy === 'pdf' ? 'Armando…' : 'PDF para imprimir'}</strong><small>Mesas, zonas y monto final</small></span>
          </button>
          <button type="button" role="menuitem" onClick={() => run('xlsx')} disabled={Boolean(busy)}>
            <FileSpreadsheet size={15} />
            <span><strong>{busy === 'xlsx' ? 'Armando…' : 'Excel'}</strong><small>Resumen, mesas, compradores y ventas</small></span>
          </button>
          {error ? <p className="conc-error" role="alert">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function BuyersPanel({ buyers, event, onVoid, onRebuy }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState(null);
  const filtered = useMemo(() => filterBuyers(buyers, query), [buyers, query]);
  const info = paginate(filtered, page, PAGE_SIZE);
  const tickets = filtered.reduce((s, b) => s + b.tickets, 0);
  return (
    <section className="glass-card fiesta-buyers" aria-label="Compradores">
      <div className="fiesta-buyers-head">
        <div className="members-search-field fiesta-buyers-search">
          <Search size={17} className="members-search-icon" aria-hidden="true" />
          <input
            className="members-search-input"
            placeholder="Buscar socio por nombre o Nº…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
            aria-label="Buscar comprador"
          />
          {query ? (
            <button type="button" className="members-search-clear" onClick={() => { setQuery(''); setPage(0); }} aria-label="Limpiar">
              <X size={14} />
            </button>
          ) : null}
        </div>
        <p className="ops-muted">{filtered.length} {filtered.length === 1 ? 'socio' : 'socios'} · {entradas(tickets)}</p>
      </div>

      {info.total === 0 ? (
        <p className="ops-muted fiesta-empty">{buyers.length ? 'Ningún comprador coincide con la búsqueda.' : 'Todavía no hay ventas.'}</p>
      ) : (
        <div className="fiesta-table-wrap">
          <table className="fiesta-table">
            <thead>
              <tr>
                <th scope="col">Socio</th>
                <th scope="col">Zona y mesa</th>
                <th scope="col" className="is-num">Entradas</th>
                <th scope="col" className="is-num">Pagó</th>
                <th scope="col">Boleto</th>
                <th scope="col"><span className="sr-only">Acciones</span></th>
              </tr>
            </thead>
            <tbody>
              {info.items.map((b) => {
                const expanded = open === b.key;
                const single = b.purchases.length === 1 ? b.purchases[0] : null;
                return [
                  <tr key={b.key} className={expanded ? 'is-open' : ''}>
                    <td data-label="Socio">
                      <strong>{b.name}</strong>
                      <small>{b.number ? `Nº ${b.number}` : ''}{b.purchases.length > 1 ? ` · ${b.purchases.length} compras` : ''}</small>
                    </td>
                    <td data-label="Zona y mesa">
                      <ul className="fiesta-places">
                        {b.places.map((p) => (
                          <li key={`${p.zoneId}-${p.table ?? 'x'}`} style={{ '--zone': p.zone?.color, '--zone-ink': zoneInk(p.zone?.color) }}>
                            <span>{p.zone?.code ?? '·'}</span>
                            {p.table ? `Mesa ${p.table}` : 'Sin mesa'}
                            {b.places.length > 1 ? <small>{p.seats}</small> : null}
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td data-label="Entradas" className="is-num"><b>{b.tickets}</b></td>
                    <td data-label="Pagó" className="is-num">{formatCurrency(b.paid)}</td>
                    <td data-label="Boleto">
                      {single ? (
                        <TicketButton sale={single.sale} event={event} zone={single.zone} titularName={b.name} />
                      ) : (
                        <button type="button" className="btn btn-secondary btn-sm" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : b.key)}>
                          <Ticket size={13} /> {b.purchases.length} boletos <ChevronDown size={13} className={expanded ? 'is-flipped' : ''} />
                        </button>
                      )}
                    </td>
                    <td className="fiesta-table-actions">
                      <button type="button" className="btn btn-secondary btn-sm fiesta-rebuy" onClick={() => onRebuy(b)}>
                        <RotateCcw size={13} /> Volver a comprar
                      </button>
                      <button
                        type="button"
                        className="fiesta-icon-btn"
                        aria-label={expanded ? `Cerrar compras de ${b.name}` : `Ver compras de ${b.name}`}
                        aria-expanded={expanded}
                        onClick={() => setOpen(expanded ? null : b.key)}
                      >
                        <ChevronDown size={16} className={expanded ? 'is-flipped' : ''} />
                      </button>
                    </td>
                  </tr>,
                  expanded ? (
                    <tr key={`${b.key}-detail`} className="fiesta-table-detail">
                      <td colSpan={6}>
                        <ol className="fiesta-purchases">
                          {b.purchases.map(({ sale, zone }) => (
                            <li key={sale.id} style={{ '--zone': zone?.color }}>
                              <div>
                                <strong>{entradas(sale.guestsCount)} · {zone?.name}{tablesLabel(sale.tableSeats) ? ` · ${tablesLabel(sale.tableSeats)}` : ''}</strong>
                                <span>
                                  {formatCurrency(sale.amountPaid)} · {salePaymentLabel(sale, formatCurrency)} · {shortStamp(sale.registeredAt)}
                                  {sale.checkedInAt ? ' · ya ingresó' : ''}
                                </span>
                              </div>
                              <div className="fiesta-sale-actions">
                                <TicketButton sale={sale} event={event} zone={zone} titularName={b.name} />
                                <VoidButton sale={sale} onVoid={onVoid} />
                              </div>
                            </li>
                          ))}
                        </ol>
                      </td>
                    </tr>
                  ) : null,
                ];
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager info={info} onPage={setPage} label="Páginas de compradores" />
    </section>
  );
}

function TablesPanel({ zones, registrations, nameOf }) {
  const withTables = zones.filter(zoneHasTables);
  const [zoneId, setZoneId] = useState(withTables[0]?.id || null);
  const [onlyFree, setOnlyFree] = useState(false);
  const [page, setPage] = useState(0);
  const zone = withTables.find((z) => z.id === zoneId) || withTables[0] || null;
  const tables = zone ? zoneTables(zone, registrations) : [];
  const shown = onlyFree ? tables.filter((t) => !t.full) : tables;
  const info = paginate(shown, page, TABLES_PAGE_SIZE);

  if (!withTables.length) {
    return (
      <section className="glass-card fiesta-tables" aria-label="Mesas">
        <div className="fiesta-tables-empty">
          <LayoutGrid size={22} aria-hidden="true" />
          <p><strong>Ninguna zona está dividida en mesas.</strong> Tocá «Mesas y precios» arriba e indicá cuántas mesas y cuántas personas por mesa tiene cada zona.</p>
        </div>
      </section>
    );
  }
  const used = tables.filter((t) => t.sold > 0).length;
  return (
    <section className="glass-card fiesta-tables" aria-label="Mesas">
      <div className="fiesta-tables-head">
        <div className="fiesta-filter" role="tablist" aria-label="Zona">
          {withTables.map((z) => (
            <button
              key={z.id}
              type="button"
              role="tab"
              aria-selected={zone?.id === z.id}
              className={zone?.id === z.id ? 'is-active' : ''}
              style={{ '--zone': z.color, '--zone-ink': zoneInk(z.color) }}
              onClick={() => { setZoneId(z.id); setPage(0); }}
            >
              {z.name}
            </button>
          ))}
        </div>
        <label className="fiesta-check">
          <input type="checkbox" checked={onlyFree} onChange={(e) => { setOnlyFree(e.target.checked); setPage(0); }} />
          Sólo con lugar
        </label>
      </div>
      {zone ? (
        <p className="ops-muted fiesta-tables-sum">
          {zone.tablesCount} mesas de {zone.seatsPerTable} · {used} con gente · {tables.reduce((s, t) => s + t.free, 0)} lugares libres
        </p>
      ) : null}
      {info.total === 0 ? <p className="ops-muted fiesta-empty">No quedan mesas con lugar en esta zona.</p> : (
        <ul className="fiesta-table-grid" style={{ '--zone': zone.color, '--zone-ink': zoneInk(zone.color) }}>
          {info.items.map((t) => {
            const names = [...new Map(t.holders.map((h) => [h.sale.memberId, nameOf(h.sale)])).values()];
            return (
              <li key={t.number} className={`${t.full ? 'is-full' : ''}${t.sold === 0 ? ' is-empty' : ''}`}>
                <header>
                  <strong>Mesa {t.number}</strong>
                  <span>{t.sold}/{t.seats}</span>
                </header>
                <span className="fiesta-zone-bar"><i style={{ width: `${(t.sold / t.seats) * 100}%` }} /></span>
                <p title={names.join(', ')}>{names.length ? names.join(', ') : 'Libre'}</p>
              </li>
            );
          })}
        </ul>
      )}
      <Pager info={info} onPage={setPage} label="Páginas de mesas" />
    </section>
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
  const membersById = useMemo(() => new Map((members || []).map((m) => [memberKey(m), m])), [members]);
  const lookup = useMemo(() => (id) => membersById.get(id) || null, [membersById]);
  const buyers = useMemo(() => buildBuyers(event, registrations, lookup), [event, registrations, lookup]);
  const buyersById = useMemo(() => new Map(buyers.map((b) => [b.memberId, b])), [buyers]);
  const report = useMemo(() => buildFiestaReport(event, registrations, lookup), [event, registrations, lookup]);

  const [tab, setTab] = useState('vender');
  const [zoneId, setZoneId] = useState(null);
  const [titular, setTitular] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [table, setTable] = useState(null);
  const payDraftRef = useRef({ method: 'efectivo', ready: true });
  const [payMethod, setPayMethod] = useState('efectivo');
  const [payReady, setPayReady] = useState(true);
  const [payKey, setPayKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastSale, setLastSale] = useState(null);
  const [editing, setEditing] = useState(false);
  const requestRef = useRef(newRequestId());
  const formRef = useRef(null);

  const zone = board.zones.find((z) => z.id === zoneId) || null;
  const zoneTablesList = useMemo(() => (zone && zoneHasTables(zone) ? zoneTables(zone, registrations) : []), [zone, registrations]);
  const check = evaluateTicketSale({
    event,
    zone,
    titular,
    quantity,
    table,
    registrations,
    isOperational: (m) => m?.fromBuyerList || isOperationalMember(m),
  });
  const isOpen = event.status === 'published';
  const titularBuyer = titular ? buyersById.get(memberKey(titular)) : null;
  const ownTables = titularBuyer && zone ? titularBuyer.places.filter((p) => p.zoneId === zone.id && p.table).map((p) => p.table) : [];
  const { totals } = report;
  const renew = () => { requestRef.current = newRequestId(); };

  const resetSale = () => {
    setTitular(null);
    setQuantity(1);
    setTable(null);
    setError('');
    renew();
  };

  const pickZone = (z) => {
    setZoneId(z.id);
    setTable(null);
    setError('');
    renew();
  };

  const setQty = (n) => {
    const next = Math.min(MAX_TICKETS_PER_SALE, Math.max(1, Math.trunc(Number(n) || 1)));
    setQuantity(next);
    renew();
  };

  const rebuy = (b) => {
    const member = b.member || { id: b.memberId, memberId: b.number, name: b.name, fromBuyerList: true };
    setTitular(member);
    const last = b.purchases[0];
    if (last?.zone) setZoneId(last.zone.id);
    setTable(null);
    setQuantity(1);
    setError('');
    renew();
    setTab('vender');
    requestAnimationFrame(() => formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }));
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
        quantity: check.seats,
        table,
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

  return (
    <div className="fiesta-board">
      <section className="fiesta-flyer fiesta-flyer--compact" aria-label={`Venta de entradas de ${event.title}`}>
        <header className="fiesta-flyer-head">
          <span className="fiesta-medal"><img src="/logo-jockey-club.png" alt="Jockey Club San Juan" /></span>
          <div className="fiesta-flyer-title">
            <p className="fiesta-kicker">Venta de entradas · Sector pileta</p>
            <h2>{event.title}</h2>
            <p className="fiesta-date">{eventDateLabel(event.startsAt)}</p>
          </div>
          <div className="fiesta-flyer-actions">
            {!isOpen ? <span className="fiesta-state">Sin publicar: no se vende</span> : null}
            <ExportMenu report={report} />
            {typeof saveEventZones === 'function' ? (
              <button type="button" className="fiesta-flyer-btn" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
                <Pencil size={13} /> {editing ? 'Cerrar' : 'Mesas y precios'}
              </button>
            ) : null}
          </div>
        </header>

        <dl className="fiesta-kpis">
          <div><dt>Vendidas</dt><dd>{totals.sold}<small> / {totals.capacity}</small></dd></div>
          <div><dt>Libres</dt><dd>{totals.free}</dd></div>
          <div><dt>Compradores</dt><dd>{totals.buyers}</dd></div>
          <div><dt>Mesas ocupadas</dt><dd>{totals.tables ? <>{totals.tablesUsed}<small> / {totals.tables}</small></> : '—'}</dd></div>
          <div><dt>Recaudado</dt><dd>{formatCurrency(totals.amount)}</dd></div>
        </dl>
        <div className="fiesta-total-track" role="meter" aria-label="Entradas vendidas del evento" aria-valuemin={0} aria-valuemax={totals.capacity} aria-valuenow={totals.sold}>
          {board.zones.map((z) => (
            <span key={z.id} style={{ width: totals.capacity ? `${(z.sold / totals.capacity) * 100}%` : 0, background: z.color }} />
          ))}
        </div>
      </section>

      {editing ? (
        <section className="glass-card fiesta-editor-card" aria-label="Mesas y precios">
          <h3><LayoutGrid size={16} aria-hidden="true" /> Mesas y precios por zona</h3>
          <ZoneEditor event={event} board={board} onSave={(zones) => saveEventZones(event.id, zones)} onClose={() => setEditing(false)} />
        </section>
      ) : null}

      {lastSale ? (
        <div className="fiesta-last-sale" role="status" style={{ '--zone': lastSale.zone.color }}>
          <CheckCircle2 size={16} aria-hidden="true" />
          <p>
            <strong>Venta registrada</strong>
            {entradas(lastSale.sale.guestsCount)} para {lastSale.titularName} · {lastSale.zone.name}
            {tablesLabel(lastSale.sale.tableSeats) ? ` · ${tablesLabel(lastSale.sale.tableSeats)}` : ''}
          </p>
          <TicketButton sale={lastSale.sale} event={event} zone={lastSale.zone} titularName={lastSale.titularName} primary label="Descargar boleto" />
          <button type="button" className="fiesta-last-sale-close" aria-label="Cerrar aviso" onClick={() => setLastSale(null)}>
            <X size={14} />
          </button>
        </div>
      ) : null}

      <div className="fiesta-tabs" role="tablist" aria-label="Secciones de la fiesta">
        {[
          ['vender', 'Vender', <Ticket key="i" size={15} />, null],
          ['compradores', 'Compradores', <Users key="i" size={15} />, buyers.length],
          ['mesas', 'Mesas', <Armchair key="i" size={15} />, totals.tables ? `${totals.tablesUsed}/${totals.tables}` : null],
        ].map(([id, label, icon, badge]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'is-active' : ''} onClick={() => setTab(id)}>
            {icon} {label}{badge != null ? <span className="fiesta-tab-badge">{badge}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'vender' ? (
        <div className="fiesta-sell-layout">
          <section className="fiesta-mapcard" aria-label="Zonas">
            <FiestaZoneMap zones={board.zones} selectedId={zoneId} onSelect={pickZone} />
            <p className="fiesta-map-hint"><MapPin size={13} aria-hidden="true" /> Tocá una zona en el mapa o en la lista.</p>
            <ul className="fiesta-zone-cards">
              {board.zones.map((z) => (
                <li key={z.id}>
                  <button
                    type="button"
                    className={`fiesta-zone-card${zoneId === z.id ? ' is-active' : ''}${z.full ? ' is-full' : ''}`}
                    style={{ '--zone': z.color, '--zone-ink': z.ink }}
                    onClick={() => pickZone(z)}
                    aria-pressed={zoneId === z.id}
                  >
                    <span className="fiesta-zone-badge">{z.code}</span>
                    <span className="fiesta-zone-copy">
                      <strong>{z.name}</strong>
                      <span>
                        {formatCurrency(z.price)} · {zoneHasTables(z) ? `${z.tablesCount} mesas de ${z.seatsPerTable}` : 'sin mesas'} · {z.full ? 'Completa' : `${z.free} libres`}
                      </span>
                      <span className="fiesta-zone-bar"><i style={{ width: `${z.pct}%` }} /></span>
                    </span>
                    <span className="fiesta-zone-count">{z.sold}<small>/{z.capacity}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <section className="glass-card fiesta-sell" ref={formRef} aria-label="Vender entradas">
            <h3><Ticket size={16} aria-hidden="true" /> Vender entradas</h3>

            <ol className="fiesta-steps">
              <li className={titular ? 'is-done' : ''}>
                <span className="fiesta-step-n">1</span>
                <div>
                  <strong>Socio que compra</strong>
                  {titular ? (
                    <div className="fiesta-titular-card">
                      <p className="fiesta-titular">
                        {titular.name} <small>Nº {titular.memberId}</small>
                        {!titular.fromBuyerList && !isOperationalMember(titular) ? <em> · no está activo</em> : null}
                        <button type="button" className="members-search-clear" onClick={resetSale} aria-label="Cambiar socio"><X size={13} /></button>
                      </p>
                      {titularBuyer ? (
                        <p className="fiesta-titular-has">
                          Ya tiene {entradas(titularBuyer.tickets)}: {titularBuyer.places.map((p) => `${placeText(p)} (${p.seats})`).join(', ')}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <MemberPicker
                      members={members}
                      buyersById={buyersById}
                      placeholder="Nombre, Nº de socio o DNI…"
                      onPick={(m) => {
                        setTitular(m);
                        setError('');
                        const prior = buyersById.get(memberKey(m));
                        if (!zoneId && prior?.purchases[0]?.zone) setZoneId(prior.purchases[0].zone.id);
                        renew();
                      }}
                    />
                  )}
                </div>
              </li>

              <li className={zone ? 'is-done' : ''}>
                <span className="fiesta-step-n">2</span>
                <div>
                  <strong>Zona</strong>
                  {zone ? (
                    <p className="fiesta-chosen" style={{ '--zone': zone.color, '--zone-ink': zoneInk(zone.color) }}>
                      <span>{zone.name}</span> {formatCurrency(zone.price)} la entrada · {zone.free} libres
                    </p>
                  ) : (
                    <p className="ops-muted">Elegila en el mapa.</p>
                  )}
                </div>
              </li>

              <li className={quantity > 0 ? 'is-done' : ''}>
                <span className="fiesta-step-n">3</span>
                <div>
                  <strong>Cantidad de entradas</strong>
                  <div className="fiesta-qty">
                    <div className="fiesta-stepper" role="group" aria-label="Cantidad de entradas">
                      <button type="button" aria-label="Una entrada menos" onClick={() => setQty(quantity - 1)} disabled={quantity <= 1}>
                        <Minus size={14} />
                      </button>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="1"
                        max={MAX_TICKETS_PER_SALE}
                        value={quantity}
                        onChange={(e) => setQty(e.target.value)}
                        aria-label="Entradas"
                      />
                      <button type="button" aria-label="Una entrada más" onClick={() => setQty(quantity + 1)} disabled={quantity >= MAX_TICKETS_PER_SALE}>
                        <Plus size={14} />
                      </button>
                    </div>
                    <div className="fiesta-quick" aria-label="Cantidades rápidas">
                      {QUICK_QTY.map((n) => (
                        <button key={n} type="button" className={quantity === n ? 'is-active' : ''} onClick={() => setQty(n)}>{n}</button>
                      ))}
                    </div>
                  </div>
                </div>
              </li>

              {zone && zoneHasTables(zone) ? (
                <li className={check.tables.length ? 'is-done' : ''}>
                  <span className="fiesta-step-n">4</span>
                  <div>
                    <strong>Mesa</strong>
                    <div className="fiesta-table-pick" role="radiogroup" aria-label="Mesa">
                      <button type="button" role="radio" aria-checked={table == null} className={`is-auto${table == null ? ' is-active' : ''}`} onClick={() => { setTable(null); renew(); }}>
                        Automática
                      </button>
                      {zoneTablesList.map((t) => (
                        <button
                          key={t.number}
                          type="button"
                          role="radio"
                          aria-checked={table === t.number}
                          aria-label={`Mesa ${t.number}, ${t.free} libres`}
                          className={`${table === t.number ? 'is-active' : ''}${t.full ? ' is-full' : ''}`}
                          disabled={t.full}
                          onClick={() => { setTable(t.number); renew(); }}
                          style={{ '--zone': zone.color, '--zone-ink': zoneInk(zone.color) }}
                        >
                          <b>{t.number}</b>
                          <small>{t.full ? 'llena' : `${t.free} lib.`}</small>
                        </button>
                      ))}
                    </div>
                    {check.tables.length ? (
                      <p className="fiesta-assign" style={{ '--zone': zone.color }}>
                        <Armchair size={14} aria-hidden="true" /> Se asigna: <b>{tablesLabel(check.tables)}</b>
                        {table == null && ownTables.length ? (
                          <small>{check.tables.some((t) => ownTables.includes(t.table)) ? ' · junto a sus otras entradas' : ' · en su mesa no entran todas'}</small>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                </li>
              ) : null}

              <li className={check.canSell ? 'is-done' : ''}>
                <span className="fiesta-step-n">{zone && zoneHasTables(zone) ? 5 : 4}</span>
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
                        renew();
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
                : `Vender ${entradas(check.seats)}${check.total > 0 ? ` · ${formatCurrency(check.total)}` : ''}`}
            </button>
            <p className="ops-muted fiesta-note">
              Se guarda con el asiento contable{check.total > 0 && ['efectivo', 'a_cuenta', 'mixto'].includes(payMethod) ? ' y el efectivo en la caja abierta' : ''}. El cupo y la mesa se confirman al vender, aunque vendan desde otra computadora.
            </p>
          </section>
        </div>
      ) : null}

      {tab === 'compradores' ? (
        <BuyersPanel
          buyers={buyers}
          event={event}
          onVoid={typeof voidZoneSale === 'function' ? voidZoneSale : null}
          onRebuy={rebuy}
        />
      ) : null}

      {tab === 'mesas' ? (
        <TablesPanel
          zones={board.zones}
          registrations={registrations}
          nameOf={(sale) => lookup(sale.memberId)?.name || sale.memberName || 'Socio'}
        />
      ) : null}
    </div>
  );
}
