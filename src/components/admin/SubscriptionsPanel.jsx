import { useEffect, useMemo, useState } from 'react';
import { CreditCard, RefreshCw, Search, CheckCircle2, Clock3, Wallet } from 'lucide-react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { buildSubscriptionRows, subscriptionCheckoutUrl, summarizeSubscriptionRows } from '../../domain/payments/subscriptions';
import ModalDialog from '../ModalDialog';
import '../../styles/subscriptions.css';

function formatCurrency(amount) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency', currency: 'ARS', minimumFractionDigits: 0,
  }).format(Number(amount) || 0);
}

function formatWhen(value) {
  const match = String(value || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '—';
}

function periodLabel(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return 'Mes actual';
  return new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${value}-01T12:00:00Z`));
}

function padNro(value) {
  const raw = String(value || '').replace(/\D/g, '');
  return raw ? raw.padStart(5, '0') : '—';
}

function fold(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

function statusTone(row) {
  if (row?.active) return 'is-ok';
  if (row?.pending || row?.incomplete) return 'is-wait';
  return 'is-off';
}

function readSubscriptions() {
  if (!isSupabaseConfigured) return Promise.reject(new Error('Hace falta conexión para consultar las suscripciones.'));
  return repos.listDuesSubscriptions();
}

function PaymentResult({ row }) {
  const payment = row.lastRemoteCharge || row.lastCharge;
  if (!payment) return <span className="ops-muted">{row.inspection ? 'Sin pagos informados' : 'Sin pagos registrados'}</span>;
  const paymentDetail = payment.statusDetail === 'cc_rejected_high_risk'
    ? 'Mercado Pago rechazó el pago por su evaluación de seguridad.'
    : payment.statusDetail;
  return (
    <div className="subs-desk-cell-stack">
      <strong>{payment.statusLabel}</strong>
      {Number(payment.amount) > 0 ? <span className="tabular-nums">{formatCurrency(payment.amount)}</span> : null}
      <span className="ops-muted">{formatWhen(payment.at)}</span>
      {paymentDetail ? <span className="subs-desk-detail">{paymentDetail}</span> : null}
      {row.creditedCount > 0 ? <span className="ops-muted">{row.creditedCount} pago{row.creditedCount === 1 ? '' : 's'} registrado{row.creditedCount === 1 ? '' : 's'}</span> : null}
    </div>
  );
}

export default function SubscriptionsPanel() {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pack, setPack] = useState({ adhesions: [], charges: [], members: [] });
  const [inspection, setInspection] = useState({ results: [], inspectedAt: null, period: '' });
  const [reconciliationErrors, setReconciliationErrors] = useState({});
  const [prepareRow, setPrepareRow] = useState(null);
  const [prepareEmail, setPrepareEmail] = useState('');
  const [prepareError, setPrepareError] = useState('');
  const [prepared, setPrepared] = useState(null);
  const [copiedLink, setCopiedLink] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');

  const load = async () => {
    if (!isSupabaseConfigured) {
      setError('Hace falta conexión para consultar las suscripciones.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      setPack(await readSubscriptions());
    } catch (err) {
      setError(err?.message || 'No se pudieron cargar las suscripciones.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let mounted = true;
    void readSubscriptions()
      .then((result) => { if (mounted) setPack(result); })
      .catch((err) => { if (mounted) setError(err?.message || 'No se pudieron cargar las suscripciones.'); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, []);

  const saveInspection = (result, partial = false) => {
    const fresh = (result.results || []).map((row) => ({
      ...row, inspectedAt: result.inspectedAt, period: result.period,
    }));
    setInspection((previous) => {
      const byId = new Map((partial ? previous.results : []).map((row) => [row.intentId, row]));
      for (const row of fresh) byId.set(row.intentId, row);
      return { results: [...byId.values()], inspectedAt: result.inspectedAt, period: result.period };
    });
  };

  const consult = async (intentIds) => {
    if (busy || loading) return;
    setBusy('inspect');
    setError('');
    setNotice('');
    try {
      const result = await repos.inspectDuesSubscriptions({ intentIds });
      saveInspection(result, Boolean(intentIds?.length));
      setNotice('Consulta terminada. El estado de Mercado Pago aparece junto a cada adhesión.');
    } catch (err) {
      setError(err?.message || 'No se pudo consultar Mercado Pago. Los datos anteriores conservan su fecha de consulta.');
    } finally {
      setBusy('');
    }
  };

  const reconcile = async (intentIds) => {
    if (busy || loading || !intentIds?.length) return;
    setBusy('reconcile');
    setError('');
    setNotice('');
    try {
      const result = await repos.reconcileDuesSubscriptions({ intentIds });
      const errorsById = Object.fromEntries((result.results || []).map((row) => [row.intentId, [
        row.error,
        ...(row.charges || []).map((charge) => charge.error),
      ].filter(Boolean)]));
      setReconciliationErrors((previous) => ({ ...previous, ...errorsById }));
      const failures = (result.results || []).filter((row) => (
        row.error || (row.charges || []).some((charge) => charge.error || charge.ok === false)
      )).length;
      // Volver a leer la ficha es parte de la conciliación, no una suposición del resultado.
      setPack(await repos.listDuesSubscriptions());
      const fresh = await repos.inspectDuesSubscriptions({ intentIds });
      saveInspection(fresh, true);
      if (failures) setError(`${failures} adhesión${failures === 1 ? '' : 'es'} requiere${failures === 1 ? '' : 'n'} revisión. Consultá el resultado por socio.`);
      setNotice('Conciliación terminada. El estado actual y los casos que requieren revisión aparecen por socio.');
    } catch (err) {
      setError(err?.message || 'No se pudo completar la conciliación. Volvé a consultar el estado antes de reintentar.');
    } finally {
      setBusy('');
    }
  };

  const openPrepare = (row) => {
    setPrepareRow(row);
    setPrepareEmail(row.email || '');
    setPrepareError('');
    setPrepared(null);
    setCopiedLink('');
  };

  const copyLink = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(url);
      setNotice('Enlace de adhesión copiado. El socio debe completarla en Mercado Pago.');
    } catch {
      setError('No se pudo copiar el enlace. Podés seleccionarlo en la ficha de la adhesión.');
    }
  };

  const prepareLink = async (event) => {
    event.preventDefault();
    if (!prepareRow || busy || !prepareEmail.trim()) return;
    setBusy('prepare');
    setPrepareError('');
    setNotice('');
    try {
      const result = await repos.prepareDuesSubscription({ intentId: prepareRow.id, payerEmail: prepareEmail.trim() });
      const initPoint = subscriptionCheckoutUrl(result.initPoint);
      if (!initPoint) throw new Error('Mercado Pago no devolvió un enlace de adhesión válido. Volvé a consultar el estado.');
      setPrepared({ ...result, initPoint });
      setPack(await readSubscriptions());
      if (result.id) {
        const fresh = await repos.inspectDuesSubscriptions({ intentIds: [result.id] });
        saveInspection(fresh, true);
      }
    } catch (err) {
      setPrepareError(err?.message || 'No se pudo preparar el enlace.');
    } finally {
      setBusy('');
    }
  };

  const rows = useMemo(() => buildSubscriptionRows(pack.adhesions, pack.charges, pack.members, {
    hideDuplicates: false,
    inspections: inspection.results,
    inspectedAt: inspection.inspectedAt,
    period: inspection.period,
  }), [pack, inspection]);
  const filtered = useMemo(() => {
    const needle = fold(query);
    return rows.filter((row) => {
      if (filter === 'active' && !row.active) return false;
      if (filter === 'pending' && !row.pending && !row.incomplete) return false;
      if (filter === 'review' && !row.incomplete && !row.inspectionErrors.length && !['rejected', 'paused', 'cancelled', 'canceled'].includes(row.status)) return false;
      if (!needle) return true;
      return fold([row.name, row.memberNumber, row.email, row.phone, row.tier, row.preapprovalId].join(' ')).includes(needle);
    });
  }, [rows, query, filter]);
  const summary = useMemo(() => summarizeSubscriptionRows(rows), [rows]);
  const reconcilableIds = rows.filter((row) => row.needsReconciliation).map((row) => row.id);
  const reconciliationLabel = reconcilableIds.length && !rows.some((row) => row.unrecordedPaymentCount > 0)
    ? 'Sincronizar adhesiones' : 'Conciliar pagos';
  const disabled = loading || Boolean(busy);

  return (
    <div className="fade-in subs-desk">
      <header className="subs-desk-head">
        <div>
          <p className="subs-desk-kicker">Mercado Pago · cuota social</p>
          <h1 className="subs-desk-title">Suscripciones</h1>
          <p className="subs-desk-meta">
            Cuota social sin recargo: vencimiento el día 10, AMET el 18.
            Consultá la adhesión y la próxima fecha de débito directamente en Mercado Pago.
          </p>
        </div>
        <div className="subs-desk-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void load(); }} disabled={disabled}>
            <RefreshCw size={14} aria-hidden /> Recargar Connect
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => { void consult(); }} disabled={disabled}>
            {busy === 'inspect' ? 'Consultando…' : 'Consultar Mercado Pago'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void reconcile(reconcilableIds); }} disabled={disabled || reconcilableIds.length === 0}>
            {busy === 'reconcile' ? 'Conciliando…' : `${reconciliationLabel}${reconcilableIds.length ? ` (${reconcilableIds.length})` : ''}`}
          </button>
        </div>
      </header>

      <p className="ops-muted subs-desk-operation-help">
        Consultar trae el estado actual. Conciliar actualiza adhesiones y registra los pagos ya aprobados que faltan en Connect.
      </p>
      <section className="subs-desk-kpis" aria-label="Resumen de suscripciones">
        <article><span><CheckCircle2 size={14} aria-hidden /> Autorizadas</span><strong>{summary.active}</strong><em>{formatCurrency(summary.monthlyActive)} / mes</em></article>
        <article><span><Clock3 size={14} aria-hidden /> Pendientes</span><strong>{summary.pending}</strong><em>{summary.incomplete ? `${summary.incomplete} sin adhesión completa` : 'Consultar su estado en MP'}</em></article>
        <article><span><Wallet size={14} aria-hidden /> Con pagos registrados</span><strong>{summary.withCharges}</strong><em>aprobados y aplicados en Connect</em></article>
        <article><span><CreditCard size={14} aria-hidden /> En lista</span><strong>{filtered.length}</strong><em>{summary.total} adhesiones · se conserva el historial</em></article>
      </section>

      <div className="subs-desk-toolbar">
        <label className="subs-desk-search">
          <Search size={15} aria-hidden />
          <input className="form-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por nombre, Nº, mail o referencia" aria-label="Buscar suscripción" autoComplete="off" />
        </label>
        <div className="subs-desk-tabs" role="tablist" aria-label="Filtrar por estado">
          {[{ id: 'all', label: 'Todas' }, { id: 'pending', label: 'Pendientes' }, { id: 'active', label: 'Autorizadas' }, { id: 'review', label: 'Revisar' }].map((tab) => (
            <button key={tab.id} type="button" role="tab" aria-selected={filter === tab.id} className={filter === tab.id ? 'is-on' : undefined} onClick={() => setFilter(tab.id)}>{tab.label}</button>
          ))}
        </div>
      </div>
      {notice ? <p className="subs-desk-notice" role="status">{notice}</p> : null}
      {error ? <p className="mp-box-err" role="alert">{error}</p> : null}
      {loading ? <p className="ops-muted">Cargando suscripciones…</p> : filtered.length === 0 ? (
        <article className="glass-card subs-desk-empty"><p style={{ margin: 0 }}>{rows.length ? 'Ninguna suscripción coincide con la búsqueda o el filtro.' : 'Todavía no hay solicitudes de adhesión al débito.'}</p></article>
      ) : (
        <div className="glass-card subs-desk-table-wrap">
          <table className="admin-table subs-desk-table">
            <thead><tr><th>Socio</th><th>Adhesión</th><th>Próximo débito</th><th>Cuota del mes</th><th>Último pago</th><th>Acciones</th></tr></thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.id} className={statusTone(row)}>
                  <td data-label="Socio">
                    <div className="subs-desk-person"><strong>{row.name || 'Socio'}</strong><span className="subs-desk-nro">Nº {padNro(row.memberNumber)}</span>{row.tier ? <span className="subs-desk-chip">{row.tier}</span> : null}</div>
                    <div className="subs-desk-contacts">{[row.email, row.phone].filter(Boolean).join(' · ') || 'Sin contacto en ficha'}</div>
                    {row.hasDuplicates ? <span className="subs-desk-chip is-warn">{row.duplicateTotal} adhesiones en el historial</span> : null}
                  </td>
                  <td data-label="Adhesión">
                    <div className="subs-desk-cell-stack">
                      <span className={`subs-desk-status ${statusTone(row)}`}>{row.statusLabel}</span>
                      <span className="ops-muted">{row.remoteStatus ? 'Estado confirmado por MP' : 'Estado guardado en Connect'}</span>
                      <strong className="tabular-nums">{formatCurrency(row.amount)} / mes</strong>
                      <span className="ops-muted">Capital · vencimiento {row.billingDay}</span>
                      {row.incomplete ? <span>Falta crear el enlace de adhesión.</span> : null}
                      {row.monthCovered === true && !row.active ? <span>Cuota del mes cubierta. Revisar la fecha de inicio antes de activar la adhesión.</span> : null}
                      {row.inspectionErrors.map((message, index) => <span className="subs-desk-error" key={`${index}-${message}`}>{message}</span>)}
                      {(reconciliationErrors[row.id] || []).map((message, index) => <span className="subs-desk-error" key={`reconcile-${index}`}>Conciliación: {message}</span>)}
                    </div>
                  </td>
                  <td data-label="Próximo débito">
                    <div className="subs-desk-cell-stack">
                      <strong>{row.nextPaymentDate ? formatWhen(row.nextPaymentDate) : row.nextPaymentLabel}</strong>
                      {row.inspectedAt ? <span className="ops-muted">Consultado {formatWhen(row.inspectedAt)}</span> : null}
                    </div>
                  </td>
                  <td data-label="Cuota del mes">
                    <div className="subs-desk-cell-stack">
                      <span className="subs-desk-period">{periodLabel(row.period)}</span>
                      <strong>{row.monthCovered === true ? 'Cubierta en Connect' : row.monthCovered === false ? 'Pendiente en Connect' : 'Por consultar'}</strong>
                    </div>
                  </td>
                  <td data-label="Último pago"><PaymentResult row={row} /></td>
                  <td data-label="Acciones">
                    <div className="subs-desk-row-actions">
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void consult([row.id]); }} disabled={disabled} aria-label={`Consultar Mercado Pago de ${row.name || row.memberNumber}`}>Consultar MP</button>
                      {row.needsReconciliation ? <button type="button" className="btn btn-primary btn-sm" onClick={() => { void reconcile([row.id]); }} disabled={disabled} aria-label={`Conciliar suscripción de ${row.name || row.memberNumber}`}>{row.unrecordedPaymentCount ? 'Conciliar pagos' : 'Sincronizar adhesión'}</button> : null}
                      {row.canPrepareLink ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => openPrepare(row)} disabled={disabled}>Preparar enlace</button> : null}
                      {row.pending && row.remoteStatus && !row.inspectionErrors.length && row.checkoutUrl && row.monthCovered === false ? <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void copyLink(row.checkoutUrl); }}>{copiedLink === row.checkoutUrl ? 'Copiado' : 'Copiar enlace'}</button>
                        <input className="form-input subs-desk-link-input" value={row.checkoutUrl} readOnly aria-label={`Enlace de adhesión de ${row.name || row.memberNumber}`} />
                      </> : null}
                      <code className="subs-desk-code">{row.preapprovalShort || 'Sin enlace creado'}</code>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {prepareRow ? <ModalDialog onClose={() => { if (!busy) setPrepareRow(null); }} labelledBy="subscription-prepare-title" contentStyle={{ width: '94%', maxWidth: 520, padding: '1.25rem', background: 'var(--bg-secondary)' }}>
        <h2 id="subscription-prepare-title">{prepared ? 'Enlace preparado' : 'Preparar enlace de adhesión'}</h2>
        <p>{prepareRow.name} · Nº {padNro(prepareRow.memberNumber)}</p>
        {prepared ? <div className="subs-desk-prepare-result">
          <p><strong>Adhesión pendiente de autorización.</strong> El socio debe completar el proceso con su cuenta y medio de pago en Mercado Pago.</p>
          <p>Correo del pagador: {prepared.payerEmail || prepareEmail}</p>
          <p>Cuota mensual: {formatCurrency(prepared.amount)}</p>
          <label className="form-group"><span>Enlace de adhesión</span><input className="form-input" readOnly value={prepared.initPoint} /></label>
          <div className="subs-desk-actions">
            <button type="button" className="btn btn-secondary" onClick={() => { void copyLink(prepared.initPoint); }}>{copiedLink === prepared.initPoint ? 'Copiado' : 'Copiar enlace'}</button>
            <button type="button" className="btn btn-primary" onClick={() => setPrepareRow(null)}>Cerrar</button>
          </div>
        </div> : <form onSubmit={prepareLink}>
          <p>Confirmá el correo de la cuenta de Mercado Pago con la que el socio va a completar la adhesión.</p>
          <label className="form-group"><span>Correo de Mercado Pago</span><input className="form-input" type="email" required value={prepareEmail} onChange={(event) => setPrepareEmail(event.target.value)} disabled={Boolean(busy)} autoComplete="off" /></label>
          <p className="ops-muted">La solicitud queda pendiente hasta que el socio autorice el medio de pago. La deuda conserva su estado hasta la acreditación.</p>
          <div className="subs-desk-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setPrepareRow(null)} disabled={Boolean(busy)}>Cancelar</button>
            <button type="submit" className="btn btn-primary" disabled={Boolean(busy) || !prepareEmail.trim()}>{busy === 'prepare' ? 'Preparando…' : 'Preparar enlace'}</button>
          </div>
        </form>}
        {prepareError ? <p className="mp-box-err" role="alert">{prepareError}</p> : null}
      </ModalDialog> : null}
    </div>
  );
}
