import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, CheckCircle2, Clock, Plus, RefreshCw, Ban, Search,
  FileText, Download, Receipt, KeyRound, Link2, Upload, ChevronRight,
} from 'lucide-react';
import {
  CONCESSION_TYPES,
  CONCESSION_SPACES,
  CHECKLIST_ITEMS,
  DOC_TYPES,
  REQUIRED_DOC_TYPES,
  summarizeConcessions,
  findSpaceOverlap,
  getCanonDebt,
  exportConcessionsCsv,
  downloadTextFile,
  checklistProgress,
  missingRequiredDocuments,
  sanitizeConcessionsList,
  renewConcession,
} from '../../domain/concessions/concessions';
import { downloadCanonReceiptPdf } from '../../domain/concessions/exportCanonReceiptPdf';
import { isSupabaseConfigured } from '../../lib/supabase';
import { uploadConcessionDocument, validateConcessionDocFile } from '../../data/storage';
import ConcessionWizard from './ConcessionWizard';
import { todayAR } from '../../lib/arDate';


function formatCurrency(amount) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 0,
  }).format(Number(amount) || 0);
}

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(`${iso}T12:00:00`).toLocaleDateString('es-AR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

const PAY_METHOD = {
  transfer: 'Transferencia',
  transferencia: 'Transferencia',
  cash: 'Efectivo',
  efectivo: 'Efectivo',
  cheque: 'Cheque',
  mercadopago: 'Mercado Pago',
};

const CANON_METHODS = [
  ['transfer', 'Transferencia'],
  ['cash', 'Efectivo'],
  ['mercadopago', 'Mercado Pago'],
  ['cheque', 'Cheque'],
];

/** «2026-11» → «Noviembre 2026»; textos libres («Septiembre y octubre 2026») quedan igual. */
function periodLabel(period) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(period || ''));
  if (!m) return period || 'Sin período';
  const label = new Date(Number(m[1]), Number(m[2]) - 1, 1)
    .toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })
    .replace(' de ', ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function formatThousands(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits ? Number(digits).toLocaleString('es-AR') : '';
}

/** Mensajes técnicos de la base → algo que se entienda en el mostrador. */
function friendlyPayError(err) {
  const msg = String(err?.message || '');
  if (/invalid input syntax|violates|duplicate key|PGRST|uuid/i.test(msg)) {
    return 'No se pudo registrar el cobro por un error del sistema. No se guardó nada: probá de nuevo y, si se repite, avisá a soporte.';
  }
  if (/fetch|network|Failed to/i.test(msg)) {
    return 'Sin conexión con el servidor. No se guardó nada: revisá internet y probá de nuevo.';
  }
  return msg || 'No se pudo registrar el cobro.';
}

function spaceLabel(spaceId) {
  return CONCESSION_SPACES.find((s) => s.id === spaceId)?.name || 'Sin espacio';
}

const STATUS_CLASS = {
  active: 'is-ok',
  expiring: 'is-warn',
  expired: 'is-bad',
  suspended: 'is-off',
  draft: 'is-off',
};

export default function ConcessionsTab({
  concessions = [],
  canonPayments = [],
  upsertConcession: saveConcession,
  renewConcessionContract,
  setConcessionStatus,
  toggleConcessionChecklist,
  addDocToConcession,
  removeDocFromConcession,
  recordCanonPayment,
  renewedBy = 'admin',
  recordedBy = null,
  recordedByName = 'admin',
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [section, setSection] = useState('contratos');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [detailTab, setDetailTab] = useState('resumen');
  const [payForm, setPayForm] = useState({ period: '', amount: '', method: 'transfer', note: '' });
  const [uploadingDocType, setUploadingDocType] = useState(null);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const [lastSaved, setLastSaved] = useState(null);

  const { rows, totals } = useMemo(
    () => summarizeConcessions(sanitizeConcessionsList(concessions)),
    [concessions],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (filter !== 'all' && r.expiry.status !== filter) return false;
      if (!q) return true;
      const hay = `${r.name} ${r.concessionaire} ${r.concessionaireNumber || ''} ${r.location} ${r.cuit} ${r.portalCode}`.toLowerCase();
      return hay.includes(q);
    });
  }, [rows, filter, query]);

  const selected = rows.find((r) => r.id === selectedId) || visible[0] || null;

  const debtById = useMemo(
    () => new Map(rows.map((r) => [r.id, getCanonDebt(r, canonPayments)])),
    [rows, canonPayments],
  );
  const debtRows = useMemo(
    () => rows
      .map((row) => ({ row, debt: debtById.get(row.id) }))
      .toSorted((a, b) => (b.debt.totalDebt - a.debt.totalDebt) || a.row.name.localeCompare(b.row.name, 'es')),
    [rows, debtById],
  );
  const debtTotals = useMemo(() => {
    let total = 0;
    let withDebt = 0;
    for (const d of debtById.values()) {
      total += d.totalDebt || 0;
      if (d.totalDebt > 0) withDebt += 1;
    }
    return { total, withDebt };
  }, [debtById]);

  const debt = useMemo(
    () => (selected ? getCanonDebt(selected, canonPayments) : null),
    [selected, canonPayments]
  );

  const selectedPayments = useMemo(
    () => (selected ? canonPayments.filter((p) => p.concessionId === selected.id) : []),
    [selected, canonPayments]
  );

  const recentPayments = useMemo(
    () => [...selectedPayments]
      .sort((a, b) => String(b.recordedAt || b.date || '').localeCompare(String(a.recordedAt || a.date || '')))
      .slice(0, 3),
    [selectedPayments],
  );
  const lastPayment = recentPayments[0] || null;
  const payAmount = Number(payForm.amount) || Number(selected?.monthlyFee) || 0;
  const periodAlreadyPaid = Boolean(payForm.period)
    && selectedPayments.some((p) => p.period === payForm.period);

  const progress = selected ? checklistProgress(selected) : null;
  const missingDocs = selected ? missingRequiredDocuments(selected) : [];

  useEffect(() => {
    const id = searchParams.get('id') || searchParams.get('concession');
    if (!id) return undefined;
    if (!concessions.some((row) => String(row.id) === String(id))) return undefined;
    setSelectedId(id);
    setSearchParams((prev) => {
      if (!prev.get('id') && !prev.get('concession')) return prev;
      const next = new URLSearchParams(prev);
      next.delete('id');
      next.delete('concession');
      return next;
    }, { replace: true });
    return undefined;
  }, [concessions, searchParams, setSearchParams]);

  useEffect(() => {
    if (detailTab === 'portal' || detailTab === 'historial') setDetailTab('trazabilidad');
  }, [detailTab]);

  useEffect(() => {
    if (!selected?.id || detailTab !== 'canon') return;
    const unpaid = debt?.unpaidMonths || [];
    const current = new Date().toISOString().slice(0, 7);
    setPayForm((prev) => {
      // Otra concesión: el importe y el período de la anterior no se arrastran.
      const base = prev.concessionId === selected.id
        ? prev
        : { period: '', amount: '', method: prev.method || 'transfer', note: '' };
      return {
        ...base,
        concessionId: selected.id,
        period: base.period || unpaid[0] || current,
        amount: base.amount || (selected.monthlyFee ? String(selected.monthlyFee) : ''),
      };
    });
    setPayError('');
  }, [selected?.id, selected?.monthlyFee, detailTab, debt?.unpaidMonths]);

  const registerPayment = async (e) => {
    e.preventDefault();
    if (!selected || !recordCanonPayment || paying) return;
    setError('');
    setPayError('');
    setPaying(true);
    try {
      const payment = await recordCanonPayment({
        concessionId: selected.id,
        period: payForm.period || new Date().toISOString().slice(0, 7),
        amount: Number(payForm.amount) || selected.monthlyFee,
        method: payForm.method,
        note: payForm.note,
        recordedBy,
        recordedByName: recordedByName || renewedBy,
      });
      setPayForm({ concessionId: null, period: '', amount: '', method: payForm.method, note: '' });
      setLastSaved({ ...payment, concessionId: payment?.concessionId || selected.id });
      void downloadCanonReceiptPdf({ concession: selected, payment });
    } catch (err) {
      setPayError(friendlyPayError(err));
    } finally {
      setPaying(false);
    }
  };

  const uploadDetailDoc = async (type, file) => {
    if (!selected || !addDocToConcession) return;
    setError('');
    setUploadingDocType(type);
    try {
      validateConcessionDocFile(file);
      if (!isSupabaseConfigured) {
        throw new Error('Para subir archivos necesitás Supabase configurado.');
      }
      const uploaded = await uploadConcessionDocument(file, {
        concessionId: selected.id,
        type,
      });
      await addDocToConcession(selected.id, {
        type,
        name: uploaded.name,
        url: uploaded.url,
        path: uploaded.path,
        mimeType: uploaded.mimeType,
        size: uploaded.size,
      });
      if (CHECKLIST_ITEMS.some((i) => i.id === type) && toggleConcessionChecklist) {
        toggleConcessionChecklist(selected.id, type, true);
      }
    } catch (err) {
      setError(err?.message || 'No se pudo adjuntar el documento.');
    } finally {
      setUploadingDocType(null);
    }
  };

  const exportCsv = () => {
    downloadTextFile(
      `concesiones-${todayAR()}.csv`,
      exportConcessionsCsv(concessions),
      'text/csv;charset=utf-8'
    );
  };

  return (
    <div className="fade-in conc-tab">
      <header className="conc-topbar">
        <div className="conc-switch" role="tablist" aria-label="Vista de concesiones">
          {[
            ['contratos', 'Contratos'],
            ['canon', 'Canon y deuda'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={section === id}
              className={section === id ? 'is-active' : ''}
              onClick={() => setSection(id)}
            >
              {label}
              {id === 'canon' && debtTotals.withDebt > 0 ? <span className="conc-switch-count">{debtTotals.withDebt}</span> : null}
            </button>
          ))}
        </div>
        <div className="conc-topbar-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={exportCsv}>
            <Download size={14} /> Exportar CSV
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              setShowForm(true);
              setSection('contratos');
              setError('');
            }}
          >
            <Plus size={14} /> Nueva concesión
          </button>
        </div>
      </header>

      {error && !showForm && (
        <p className="conc-banner is-bad" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
          <button type="button" className="conc-banner-close" aria-label="Cerrar aviso" onClick={() => setError('')}>×</button>
        </p>
      )}

      <section className="conc-stats" aria-label="Resumen de concesiones">
        {[
          ['active', 'Vigentes', totals.active, 'is-ok'],
          ['expiring', 'Por vencer', totals.expiring, totals.expiring ? 'is-warn' : ''],
          ['expired', 'Vencidas', totals.expired, totals.expired ? 'is-bad' : ''],
        ].map(([id, label, value, tone]) => (
          <button
            key={id}
            type="button"
            className={`conc-stat ${tone}${section === 'contratos' && filter === id ? ' is-current' : ''}`}
            onClick={() => { setSection('contratos'); setFilter(filter === id ? 'all' : id); }}
            title={filter === id ? 'Mostrar todas' : `Ver sólo ${label.toLowerCase()}`}
          >
            <span>{label}</span>
            <strong>{value}</strong>
          </button>
        ))}
        <div className="conc-stat">
          <span>Canon mensual</span>
          <strong>{formatCurrency(totals.monthlyCanon)}</strong>
        </div>
        <button
          type="button"
          className={`conc-stat${debtTotals.total > 0 ? ' is-bad' : ''}${section === 'canon' ? ' is-current' : ''}`}
          onClick={() => setSection('canon')}
        >
          <span>Deuda de canon</span>
          <strong>{formatCurrency(debtTotals.total)}</strong>
        </button>
      </section>

      {(totals.expiring > 0 || totals.expired > 0) && section === 'contratos' && filter === 'all' && (
        <p className="conc-banner is-warn">
          <Clock size={15} />
          <span>
            {[
              totals.expired ? `${totals.expired} ${totals.expired === 1 ? 'contrato vencido' : 'contratos vencidos'}` : null,
              totals.expiring ? `${totals.expiring} por vencer` : null,
            ].filter(Boolean).join(' y ')}. Revisá las renovaciones.
          </span>
          <button
            type="button"
            className="conc-link-btn"
            onClick={() => setFilter(totals.expired ? 'expired' : 'expiring')}
          >
            Ver cuáles
          </button>
        </p>
      )}

      {showForm && (
        <ConcessionWizard
          concessions={concessions}
          saveConcession={saveConcession}
          addDocToConcession={addDocToConcession}
          toggleConcessionChecklist={toggleConcessionChecklist}
          findSpaceOverlap={findSpaceOverlap}
          onCancel={() => setShowForm(false)}
          onDone={(saved) => {
            setShowForm(false);
            setSelectedId(saved?.id || null);
            setSection('contratos');
            setDetailTab(missingRequiredDocuments(saved || {}).length ? 'docs' : 'resumen');
          }}
        />
      )}

      {section === 'canon' && (
        <section className="glass-card conc-board">
          <header className="conc-board-head">
            <div>
              <h3>Canon por concesión</h3>
              <p>Ordenadas por deuda. Tocá una para cobrar.</p>
            </div>
          </header>
          {debtRows.length === 0 ? (
            <p className="conc-empty-state">Todavía no hay concesiones cargadas.</p>
          ) : (
            <ul className="conc-board-list">
              {debtRows.map(({ row: c, debt: d }) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => { setSelectedId(c.id); setSection('contratos'); setFilter('all'); setDetailTab('canon'); }}
                  >
                    <div className="conc-board-name">
                      <strong>{c.name}</strong>
                      <span>
                        {d.noFeeConfigured
                          ? 'Sin canon mensual cargado'
                          : d.unpaidMonths.length
                            ? `${d.unpaidMonths.length} ${d.unpaidMonths.length === 1 ? 'mes impago' : 'meses impagos'} · desde ${periodLabel(d.unpaidMonths[0]).toLowerCase()}`
                            : 'Al día'}
                      </span>
                    </div>
                    <span className="conc-board-fee">{c.monthlyFee > 0 ? `${formatCurrency(c.monthlyFee)} / mes` : '—'}</span>
                    <b className={d.totalDebt > 0 ? 'is-bad' : (d.noFeeConfigured ? 'is-muted' : 'is-ok')}>
                      {d.totalDebt > 0 ? formatCurrency(d.totalDebt) : (d.noFeeConfigured ? '—' : 'Al día')}
                    </b>
                    <span className="conc-board-cta">Cobrar <ChevronRight size={15} aria-hidden /></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {section === 'contratos' && (
        <>
          <div className="conc-toolbar">
            <div className="conc-chips" role="group" aria-label="Filtrar por estado">
              {[
                ['all', 'Todas', rows.length],
                ['active', 'Vigentes', totals.active],
                ['expiring', 'Por vencer', totals.expiring],
                ['expired', 'Vencidas', totals.expired],
                ['suspended', 'Suspendidas', totals.suspended],
              ].map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={filter === id}
                  className={filter === id ? 'is-active' : ''}
                  onClick={() => setFilter(id)}
                >
                  {label}
                  <span>{count || 0}</span>
                </button>
              ))}
            </div>
            <label className="conc-search">
              <Search size={15} aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por nombre, CUIT o código…"
                aria-label="Buscar concesión"
              />
            </label>
          </div>

          <div className="conc-layout">
            <nav className="conc-list" aria-label="Concesiones">
              {visible.length === 0 && (
                <p className="conc-empty-state">
                  {query ? `Ninguna concesión coincide con «${query}».` : 'No hay concesiones en este estado.'}
                </p>
              )}
              {visible.map((c) => {
                const d = debtById.get(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-current={selected?.id === c.id ? 'true' : undefined}
                    className={`conc-item${selected?.id === c.id ? ' is-selected' : ''}`}
                    onClick={() => setSelectedId(c.id)}
                  >
                    <span className="conc-item-top">
                      <strong>{c.name}</strong>
                      <span className={`conc-pill ${STATUS_CLASS[c.expiry.status] || ''}`}>{c.expiry.label}</span>
                    </span>
                    <span className="conc-item-meta">
                      {c.concessionaire && c.concessionaire !== c.name ? `${c.concessionaire} · ` : ''}
                      Vence {formatDate(c.endDate)}
                    </span>
                    <span className="conc-item-foot">
                      <span>{c.monthlyFee > 0 ? `${formatCurrency(c.monthlyFee)} / mes` : 'Sin canon cargado'}</span>
                      {d?.totalDebt > 0 ? <b>Debe {formatCurrency(d.totalDebt)}</b> : null}
                    </span>
                  </button>
                );
              })}
            </nav>

            {selected && (
              <section className="conc-detail glass-card">
                <header className="conc-detail-top">
                  <div>
                    <h3>{selected.name}</h3>
                    <p>{CONCESSION_TYPES[selected.type] || selected.type} · {spaceLabel(selected.spaceId)}</p>
                  </div>
                  <span className={`conc-pill ${STATUS_CLASS[selected.expiry.status] || ''}`}>
                    {selected.expiry.status === 'expired' && <AlertTriangle size={12} />}
                    {selected.expiry.status === 'expiring' && <Clock size={12} />}
                    {selected.expiry.status === 'active' && <CheckCircle2 size={12} />}
                    {selected.expiry.label}
                  </span>
                </header>

                <div className="conc-tabs" role="tablist" aria-label="Detalle de la concesión">
                  {[
                    ['resumen', 'Resumen', null],
                    ['canon', 'Canon', debt?.totalDebt > 0 ? { tone: 'bad', text: debt.unpaidMonths.length } : null],
                    ['docs', 'Documentos', missingDocs.length ? { tone: 'warn', text: missingDocs.length } : null],
                    ['checklist', 'Checklist', progress ? { tone: progress.done === progress.total ? 'ok' : '', text: `${progress.done}/${progress.total}` } : null],
                    ['trazabilidad', 'Historial', null],
                  ].map(([id, label, badge]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={detailTab === id}
                      className={detailTab === id ? 'is-active' : ''}
                      onClick={() => setDetailTab(id)}
                    >
                      {label}
                      {badge ? <span className={`conc-tab-badge is-${badge.tone || 'neutral'}`}>{badge.text}</span> : null}
                    </button>
                  ))}
                </div>

                {detailTab === 'resumen' && (
                  <div className="conc-panel conc-summary">
                    {(selected.expiry.status === 'expiring' || selected.expiry.status === 'expired') && (
                      <p className={`conc-banner ${selected.expiry.status === 'expired' ? 'is-bad' : 'is-warn'}`}>
                        <AlertTriangle size={15} />
                        <span>
                          {selected.expiry.status === 'expired'
                            ? `El contrato venció el ${formatDate(selected.endDate)}.`
                            : `El contrato vence el ${formatDate(selected.endDate)} (${selected.expiry.daysLeft === 1 ? 'mañana' : `en ${selected.expiry.daysLeft} días`}).`}
                        </span>
                      </p>
                    )}

                    <div className="conc-summary-grid">
                      <section className="conc-dl">
                        <h4>Contrato</h4>
                        <dl>
                          <div><dt>Vigencia</dt><dd>{formatDate(selected.startDate)} – {formatDate(selected.endDate)}</dd></div>
                          <div><dt>Canon mensual</dt><dd>{selected.monthlyFee > 0 ? formatCurrency(selected.monthlyFee) : <span className="is-muted">Sin cargar</span>}</dd></div>
                          <div><dt>Depósito</dt><dd>{selected.deposit > 0 ? formatCurrency(selected.deposit) : <span className="is-muted">—</span>}</dd></div>
                          <div><dt>Espacio</dt><dd>{spaceLabel(selected.spaceId)}</dd></div>
                          <div>
                            <dt>Documentos</dt>
                            <dd className={missingDocs.length ? 'is-warn' : 'is-ok'}>
                              {missingDocs.length ? `Faltan ${missingDocs.length}` : 'Completos'}
                            </dd>
                          </div>
                        </dl>
                      </section>
                      <section className="conc-dl">
                        <h4>Concesionario</h4>
                        <dl>
                          <div><dt>Nombre</dt><dd>{selected.concessionaire || '—'}</dd></div>
                          <div><dt>Nº concesionario</dt><dd>{selected.concessionaireNumber || <span className="is-muted">—</span>}</dd></div>
                          <div><dt>CUIT</dt><dd>{selected.cuit || <span className="is-muted">—</span>}</dd></div>
                          <div><dt>Contacto</dt><dd>{selected.contactName || <span className="is-muted">—</span>}</dd></div>
                          <div>
                            <dt>Teléfono</dt>
                            <dd>{selected.contactPhone ? <a href={`tel:${selected.contactPhone}`}>{selected.contactPhone}</a> : <span className="is-muted">—</span>}</dd>
                          </div>
                          <div>
                            <dt>Email</dt>
                            <dd>{selected.contactEmail ? <a href={`mailto:${selected.contactEmail}`}>{selected.contactEmail}</a> : <span className="is-muted">—</span>}</dd>
                          </div>
                        </dl>
                      </section>
                    </div>

                    {selected.notes && <p className="conc-note-box">{selected.notes}</p>}

                    <div className="conc-portal-row">
                      <KeyRound size={16} aria-hidden />
                      <div>
                        <span>Portal del concesionario</span>
                        <strong>{selected.portalCode || 'Sin código'}</strong>
                      </div>
                      {selected.portalCode ? (
                        <a
                          className="btn btn-secondary btn-sm"
                          href={`/concesionario/${selected.portalCode}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Link2 size={14} /> Abrir portal
                        </a>
                      ) : null}
                    </div>

                    <div className="conc-summary-actions">
                      <button type="button" className="btn btn-primary btn-sm" onClick={() => setDetailTab('canon')}>
                        <Receipt size={14} /> Cobrar canon
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          if (window.confirm(`¿Renovar el contrato de ${selected.name} por 12 meses más (hasta ${formatDate(renewConcession(selected).endDate)})?`)) {
                            renewConcessionContract?.(selected.id, { months: 12, renewedBy });
                          }
                        }}
                      >
                        <RefreshCw size={14} /> Renovar 12 meses
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${selected.statusManual === 'suspended' ? 'btn-secondary' : 'conc-btn-quiet'}`}
                        onClick={() => {
                          const suspend = selected.statusManual !== 'suspended';
                          if (!suspend || window.confirm(`¿Suspender la concesión de ${selected.name}?`)) {
                            setConcessionStatus?.(selected.id, suspend ? 'suspended' : 'active');
                          }
                        }}
                      >
                        <Ban size={14} />
                        {selected.statusManual === 'suspended' ? 'Reactivar' : 'Suspender'}
                      </button>
                    </div>
                  </div>
                )}

                {detailTab === 'canon' && (
                  <div className="conc-panel conc-canon-panel">
                    <div className="conc-canon-summary">
                      <div className={`conc-canon-stat${debt?.totalDebt > 0 ? ' is-bad' : ''}`}>
                        <span>Deuda de canon</span>
                        <strong>{formatCurrency(debt?.totalDebt || 0)}</strong>
                        <em>
                          {debt?.noFeeConfigured
                            ? 'No se calcula: falta el canon mensual'
                            : debt?.unpaidMonths?.length
                              ? `${debt.unpaidMonths.length} ${debt.unpaidMonths.length === 1 ? 'mes pendiente' : 'meses pendientes'}`
                              : 'Al día'}
                        </em>
                      </div>
                      <div className="conc-canon-stat">
                        <span>Canon mensual</span>
                        {selected.monthlyFee > 0
                          ? <strong>{formatCurrency(selected.monthlyFee)}</strong>
                          : <strong className="is-empty">Sin cargar</strong>}
                        <em>
                          {selected.monthlyFee > 0 ? 'Según contrato' : (
                            <button type="button" className="conc-link-btn" onClick={() => setDetailTab('resumen')}>
                              Cargarlo en el contrato
                            </button>
                          )}
                        </em>
                      </div>
                      <div className="conc-canon-stat">
                        <span>Último cobro</span>
                        {lastPayment ? (
                          <>
                            <strong>{formatCurrency(lastPayment.amount)}</strong>
                            <em>{periodLabel(lastPayment.period)} · {formatDate(lastPayment.date)}</em>
                          </>
                        ) : (
                          <>
                            <strong className="is-empty">—</strong>
                            <em>Todavía no hay cobros</em>
                          </>
                        )}
                      </div>
                    </div>

                    <form className="conc-canon-card" onSubmit={registerPayment} aria-busy={paying}>
                      <header className="conc-canon-card-head">
                        <h4>Registrar cobro</h4>
                        <span>Entra a caja y descarga el boleto</span>
                      </header>

                      {!debt?.noFeeConfigured && debt?.unpaidMonths?.length > 0 ? (
                        <div className="conc-canon-field">
                          <span className="conc-canon-label">Meses impagos</span>
                          <div className="conc-period-chips" role="group" aria-label="Meses impagos">
                            {debt.unpaidMonths.map((period) => (
                              <button
                                key={period}
                                type="button"
                                className={`conc-period-chip${payForm.period === period ? ' is-active' : ''}`}
                                aria-pressed={payForm.period === period}
                                onClick={() => setPayForm({
                                  ...payForm,
                                  period,
                                  amount: payForm.amount || String(selected.monthlyFee || ''),
                                })}
                              >
                                {periodLabel(period)}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="conc-canon-grid">
                        <label className="conc-canon-field">
                          <span className="conc-canon-label">Período</span>
                          <input
                            type="month"
                            className="form-input"
                            value={payForm.period}
                            onChange={(e) => setPayForm({ ...payForm, period: e.target.value })}
                            required
                          />
                        </label>
                        <label className="conc-canon-field">
                          <span className="conc-canon-label">Importe</span>
                          <div className="conc-money-input">
                            <span aria-hidden="true">$</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              className="form-input"
                              placeholder={selected.monthlyFee ? formatThousands(selected.monthlyFee) : '0'}
                              value={formatThousands(payForm.amount)}
                              onChange={(e) => setPayForm({ ...payForm, amount: e.target.value.replace(/\D/g, '') })}
                              required
                            />
                          </div>
                        </label>
                      </div>

                      <div className="conc-canon-field">
                        <span className="conc-canon-label" id="conc-pay-method">Medio de pago</span>
                        <div className="conc-segmented" role="radiogroup" aria-labelledby="conc-pay-method">
                          {CANON_METHODS.map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={payForm.method === value}
                              className={payForm.method === value ? 'is-active' : ''}
                              onClick={() => setPayForm({ ...payForm, method: value })}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="conc-canon-field">
                        <span className="conc-canon-label">Nota <small>(opcional)</small></span>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="Ej.: transferencia del 10/12, comprobante 4521"
                          value={payForm.note}
                          onChange={(e) => setPayForm({ ...payForm, note: e.target.value })}
                          maxLength={200}
                        />
                      </label>

                      {periodAlreadyPaid ? (
                        <p className="conc-canon-note is-warn" role="status">
                          <AlertTriangle size={14} />
                          {periodLabel(payForm.period)} ya tiene un cobro registrado. Si es otro pago, seguí; si no, revisá el historial.
                        </p>
                      ) : null}

                      {payError ? (
                        <p className="conc-canon-note is-bad" role="alert">
                          <AlertTriangle size={14} />
                          {payError}
                        </p>
                      ) : null}

                      <footer className="conc-canon-card-foot">
                        <div className="conc-canon-total">
                          <span>Total a cobrar</span>
                          <strong>{formatCurrency(payAmount)}</strong>
                          <em>{payForm.period ? periodLabel(payForm.period) : 'Elegí el período'} · {PAY_METHOD[payForm.method]}</em>
                        </div>
                        <button
                          type="submit"
                          className="btn btn-primary conc-canon-submit"
                          disabled={paying || !(payAmount > 0) || !payForm.period}
                        >
                          {paying
                            ? <><RefreshCw size={15} className="spin" /> Registrando…</>
                            : <><Receipt size={15} /> Cobrar y descargar boleto</>}
                        </button>
                      </footer>
                    </form>

                    {lastSaved && lastSaved.concessionId === selected.id ? (
                      <div className="conc-canon-success" role="status">
                        <CheckCircle2 size={18} />
                        <div>
                          <strong>Cobro registrado · {formatCurrency(lastSaved.amount)}</strong>
                          <span>{periodLabel(lastSaved.period)}{lastSaved.receipt ? ` · Boleto ${lastSaved.receipt}` : ''}</span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => { void downloadCanonReceiptPdf({ concession: selected, payment: lastSaved }); }}
                        >
                          <Download size={14} /> Boleto
                        </button>
                      </div>
                    ) : null}

                    {recentPayments.length > 0 ? (
                      <section className="conc-canon-recent">
                        <header>
                          <h4>Últimos cobros</h4>
                          <button type="button" className="conc-link-btn" onClick={() => setDetailTab('trazabilidad')}>
                            Historial completo ({selectedPayments.length})
                          </button>
                        </header>
                        <ul>
                          {recentPayments.map((p) => (
                            <li key={p.id}>
                              <div>
                                <strong>{periodLabel(p.period)}</strong>
                                <span>{formatDate(p.date)} · {PAY_METHOD[p.method] || p.method || '—'}</span>
                              </div>
                              <b>{formatCurrency(p.amount)}</b>
                              <button
                                type="button"
                                className="conc-icon-btn"
                                title="Descargar boleto"
                                aria-label={`Descargar boleto de ${periodLabel(p.period)}`}
                                onClick={() => { void downloadCanonReceiptPdf({ concession: selected, payment: p }); }}
                              >
                                <Download size={15} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    ) : null}
                  </div>
                )}

                {detailTab === 'docs' && (
                  <div className="conc-panel conc-docs">
                    {missingDocs.length > 0 ? (
                      <p className="conc-banner is-warn">
                        <FileText size={15} />
                        <span>Faltan: {missingDocs.map((d) => DOC_TYPES[d] || d).join(', ')}. PDF o foto, hasta 10 MB.</span>
                      </p>
                    ) : (
                      <p className="conc-banner is-ok">
                        <CheckCircle2 size={15} />
                        <span>Documentación obligatoria completa.</span>
                      </p>
                    )}
                    <div className="conc-doc-steps">
                      {REQUIRED_DOC_TYPES.map((type, idx) => {
                        const files = (selected.documents || []).filter((d) => d.type === type);
                        const done = files.length > 0;
                        return (
                          <article key={type} className={`conc-doc-card${done ? ' is-done' : ''}`}>
                            <header>
                              <span className="conc-doc-card-step">Paso {idx + 1}</span>
                              <h4>{DOC_TYPES[type]}</h4>
                              <span className={`conc-pill ${done ? 'is-ok' : 'is-warn'}`}>
                                {done ? 'Cargado' : 'Pendiente'}
                              </span>
                            </header>
                            <label className="conc-doc-upload">
                              <Upload size={14} />
                              {uploadingDocType === type ? 'Subiendo…' : done ? 'Agregar otro archivo' : 'Elegir archivo y subir'}
                              <input
                                type="file"
                                accept="application/pdf,image/*"
                                disabled={Boolean(uploadingDocType)}
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = '';
                                  if (file) void uploadDetailDoc(type, file);
                                }}
                              />
                            </label>
                            {files.length > 0 ? (
                              <ul className="conc-doc-file-list">
                                {files.map((d) => (
                                  <li key={d.id}>
                                    <FileText size={14} />
                                    <div className="conc-doc-file-meta">
                                      <strong>{d.name || DOC_TYPES[type]}</strong>
                                      <em>{formatDate((d.uploadedAt || '').slice(0, 10))}</em>
                                    </div>
                                    {d.url ? (
                                      <a className="btn btn-secondary btn-sm" href={d.url} target="_blank" rel="noreferrer">
                                        Ver
                                      </a>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      onClick={() => removeDocFromConcession?.(selected.id, d.id)}
                                    >
                                      Quitar
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="conc-empty">Todavía no hay archivo para este paso.</p>
                            )}
                          </article>
                        );
                      })}
                    </div>

                    <details className="conc-doc-extra">
                      <summary>Otros documentos (anexo / otro)</summary>
                      <div className="conc-doc-steps" style={{ marginTop: '0.75rem' }}>
                        {['anexo', 'otro'].map((type) => {
                          const files = (selected.documents || []).filter((d) => d.type === type);
                          return (
                            <article key={type} className="conc-doc-card">
                              <header>
                                <h4>{DOC_TYPES[type]}</h4>
                              </header>
                              <label className="conc-doc-upload">
                                <Upload size={14} />
                                {uploadingDocType === type ? 'Subiendo…' : 'Subir'}
                                <input
                                  type="file"
                                  accept="application/pdf,image/*"
                                  disabled={Boolean(uploadingDocType)}
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) void uploadDetailDoc(type, file);
                                  }}
                                />
                              </label>
                              {files.length > 0 && (
                                <ul className="conc-doc-file-list">
                                  {files.map((d) => (
                                    <li key={d.id}>
                                      <FileText size={14} />
                                      <strong>{d.name}</strong>
                                      {d.url ? <a href={d.url} target="_blank" rel="noreferrer">Ver</a> : null}
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        onClick={() => removeDocFromConcession?.(selected.id, d.id)}
                                      >
                                        Quitar
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    </details>
                  </div>
                )}

                {detailTab === 'checklist' && (
                  <div className="conc-panel conc-checklist">
                    <div className="conc-progress" aria-label={`Checklist ${progress?.done || 0} de ${progress?.total || 0}`}>
                      <div className="conc-progress-head">
                        <strong>{progress?.done || 0} de {progress?.total || 0} tareas</strong>
                        <span>{progress?.pct || 0}%</span>
                      </div>
                      <div className="conc-progress-bar"><i style={{ width: `${progress?.pct || 0}%` }} /></div>
                    </div>
                    {[
                      ['Alta del concesionario', CHECKLIST_ITEMS.filter((i) => i.phase !== 'exit')],
                      ['Al terminar el contrato', CHECKLIST_ITEMS.filter((i) => i.phase === 'exit')],
                    ].map(([title, items]) => (
                      <section key={title} className="conc-check-group">
                        <h4>{title}</h4>
                        <ul>
                          {items.map((item) => {
                            const checked = Boolean(selected.checklist?.[item.id]);
                            return (
                              <li key={item.id}>
                                <label className={checked ? 'is-done' : ''}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) => toggleConcessionChecklist?.(selected.id, item.id, e.target.checked)}
                                  />
                                  <span>{item.label.replace(/\s*\(baja\)$/, '')}</span>
                                </label>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    ))}
                  </div>
                )}

                {detailTab === 'trazabilidad' && (
                  <div className="conc-panel conc-history">
                    <section>
                      <h4>Cobros de canon <span>{selectedPayments.length}</span></h4>
                      {selectedPayments.length === 0 ? (
                        <p className="conc-empty-state">Todavía no hay cobros de canon.</p>
                      ) : (
                        <ul className="conc-timeline">
                          {[...selectedPayments]
                            .toSorted((a, b) => String(b.recordedAt || b.date || '').localeCompare(String(a.recordedAt || a.date || '')))
                            .map((p) => (
                              <li key={p.id}>
                                <div className="conc-timeline-main">
                                  <strong>{periodLabel(p.period)}</strong>
                                  <span>
                                    {formatDate(p.date)} · {PAY_METHOD[p.method] || p.method || 'Medio sin informar'}
                                    {p.recordedByName ? ` · cargó ${p.recordedByName}` : ''}
                                  </span>
                                  {(p.receipt || p.cashMovementId || p.journalEntryId) ? (
                                    <em>
                                      {[
                                        p.receipt ? `Boleto ${p.receipt}` : null,
                                        p.cashMovementId ? 'En caja' : null,
                                        p.journalEntryId ? 'Con asiento' : null,
                                      ].filter(Boolean).join(' · ')}
                                    </em>
                                  ) : null}
                                </div>
                                <b>{formatCurrency(p.amount)}</b>
                                <button
                                  type="button"
                                  className="conc-icon-btn"
                                  title="Descargar boleto"
                                  aria-label={`Descargar boleto de ${periodLabel(p.period)}`}
                                  onClick={() => { void downloadCanonReceiptPdf({ concession: selected, payment: p }); }}
                                >
                                  <Download size={15} />
                                </button>
                              </li>
                            ))}
                        </ul>
                      )}
                    </section>

                    <section>
                      <h4>Renovaciones <span>{(selected.renewalHistory || []).length}</span></h4>
                      {(selected.renewalHistory || []).length === 0 ? (
                        <p className="conc-empty-state">Sin renovaciones registradas.</p>
                      ) : (
                        <ul className="conc-timeline">
                          {[...(selected.renewalHistory || [])].reverse().map((h) => (
                            <li key={h.id}>
                              <div className="conc-timeline-main">
                                <strong>Hasta {formatDate(h.newEndDate)}</strong>
                                <span>
                                  {formatDate((h.at || '').slice(0, 10))}
                                  {h.renewedBy ? ` · ${h.renewedBy}` : ''}
                                  {' · antes vencía '}{formatDate(h.previousEndDate)}
                                </span>
                              </div>
                              <b>
                                {h.previousFee !== h.newFee
                                  ? `${formatCurrency(h.previousFee)} → ${formatCurrency(h.newFee)}`
                                  : formatCurrency(h.newFee)}
                              </b>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>
                  </div>
                )}
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
