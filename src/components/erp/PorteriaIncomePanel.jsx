import './PorteriaIncomePanel.css';
import { useEffect, useMemo, useState } from 'react';
import {
  Banknote, ChevronLeft, ChevronRight, Download, Loader2,
} from 'lucide-react';
import { formatCurrency } from '../../domain/accounting/journal';
import {
  createOtherIncome,
  isPorteriaIncomeItem,
  OTHER_INCOME_PAYMENT_METHODS,
  PORTERIA_TABLE_PAGE_SIZE,
} from '../../domain/accounting/otherIncomes';
import { poolGuestQuote } from '../../domain/pool/poolAccess';
import { SHIFT_CATEGORIES, SHIFT_METHODS, shiftBreakdown, parseShiftValue, formatShiftValue, LARGE_GUEST_QUANTITY } from '../../domain/accounting/porterShift';
import { downloadPorteriaIncomeReceiptPdf } from '../../domain/accounting/exportPorteriaIncomeReceiptPdf';
import { repos } from '../../data/bootstrap';
import { formatInstantAR, todayAR } from '../../lib/arDate';

function entryLabel(item) {
  const name = String(item?.renderedBy || item?.payerName || '').trim();
  const kind = /estacionamiento/i.test(String(item?.concept || ''))
    ? 'Rendición estacionamiento'
    : 'Rendición portería';
  return name ? `${kind} — rindió ${name}` : kind;
}

export default function PorteriaIncomePanel({
  items = [],
  onCreate,
  rendererId = '',
  rendererName = '',
  rendererIsPorter = false,
  receiverId = '',
  receiverName = '',
  poolSettings,
}) {
  const [date, setDate] = useState(todayAR);
  const [values, setValues] = useState({});
  const [reviewedQuantity, setReviewedQuantity] = useState('');
  const [detail, setDetail] = useState('');
  const [bookNumber, setBookNumber] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [showOther, setShowOther] = useState(false);
  const [porters, setPorters] = useState([]);
  const [porterId, setPorterId] = useState('');
  const [tablePage, setTablePage] = useState(0);
  const [loadingPorters, setLoadingPorters] = useState(true);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [exportingId, setExportingId] = useState('');

  const rows = useMemo(
    () => (items || []).filter(isPorteriaIncomeItem),
    [items],
  );
  const visibleRows = useMemo(() => {
    const scoped = (rendererIsPorter && rendererId)
      ? rows.filter((item) => {
        const id = String(item.renderedById || '').trim();
        if (id) return id === rendererId;
        return String(item.renderedBy || item.payerName || '').trim().toLowerCase()
          === String(rendererName || '').trim().toLowerCase();
      })
      : rows;
    return scoped.toSorted((a, b) => {
      const byDate = String(b.date || '').localeCompare(String(a.date || ''));
      if (byDate) return byDate;
      return String(b.createdAt || b.id || '').localeCompare(String(a.createdAt || a.id || ''));
    });
  }, [rows, rendererIsPorter, rendererId, rendererName]);

  const totalPages = Math.max(1, Math.ceil(visibleRows.length / PORTERIA_TABLE_PAGE_SIZE));
  const safePage = Math.min(tablePage, totalPages - 1);
  const pageRows = visibleRows.slice(
    safePage * PORTERIA_TABLE_PAGE_SIZE,
    (safePage + 1) * PORTERIA_TABLE_PAGE_SIZE,
  );
  const pageFrom = visibleRows.length === 0 ? 0 : safePage * PORTERIA_TABLE_PAGE_SIZE + 1;
  const pageTo = Math.min(visibleRows.length, (safePage + 1) * PORTERIA_TABLE_PAGE_SIZE);

  useEffect(() => {
    setTablePage(0);
  }, [visibleRows.length]);

  useEffect(() => {
    let cancelled = false;
    setLoadingPorters(true);
    repos.listGateOperators()
      .then((list) => {
        if (cancelled) return;
        const next = Array.isArray(list) ? list : [];
        const selfName = String(rendererName || '').trim();
        const withSelf = rendererIsPorter && rendererId && selfName && !next.some((row) => row.id === rendererId)
          ? [...next, { id: rendererId, fullName: selfName }]
          : next;
        withSelf.sort((a, b) => a.fullName.localeCompare(b.fullName, 'es'));
        setPorters(withSelf);
        setPorterId((current) => {
          if (current && withSelf.some((row) => row.id === current)) return current;
          if (rendererId && withSelf.some((row) => row.id === rendererId)) return rendererId;
          return withSelf.length === 1 ? withSelf[0].id : '';
        });
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'No se pudieron cargar los porteros.');
      })
      .finally(() => {
        if (!cancelled) setLoadingPorters(false);
      });
    return () => { cancelled = true; };
  }, [rendererId, rendererName, rendererIsPorter]);

  let shift, amountError = '';
  try { shift = shiftBreakdown(values, poolSettings); }
  catch (err) { shift = null; amountError = err.message; }

  const largeLines = (shift?.lines || []).filter(line => (line.category === 'guestWith' || line.category === 'guestWithout') && line.quantity >= LARGE_GUEST_QUANTITY);
  const quantityReviewKey = JSON.stringify(shift?.lines || []);
  const needsQuantityReview = largeLines.length > 0 && reviewedQuantity !== quantityReviewKey;

  function changeValue(category, method, input) {
    setValues(prev => ({ ...prev, [category]: { ...prev[category], [method]: input } }));
    setReviewedQuantity('');
    setError('');
    setOk('');
  }

  function normalizeValue(category, method, input, quantity) {
    if (!input.trim()) return;
    try {
      const formatted = formatShiftValue(parseShiftValue(input, { quantity }));
      if (formatted !== input) changeValue(category, method, formatted);
    }
    catch { /* Dejar el texto y mostrar la validación, nunca convertirlo a cero. */ }
  }
  const selectedPorter = porters.find((row) => row.id === porterId) || null;
  const whoReceives = String(receiverName || rendererName || '').trim();

  const exportReceipt = async (item) => {
    if (!item?.id) return;
    setError('');
    setExportingId(item.id);
    try {
      await downloadPorteriaIncomeReceiptPdf(item);
      setOk(`Recibo listo para enviar · ${formatCurrency(item.amount)}`);
    } catch (err) {
      setError(err?.message || 'No se pudo exportar el recibo.');
    } finally {
      setExportingId('');
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setOk('');
    const name = String(selectedPorter?.fullName || '').trim();
    if (!selectedPorter || !name) {
      setError('Elegí el portero que rinde.');
      return;
    }
    if (amountError) {
      setError(amountError);
      return;
    }
    if (!shift?.amount) {
      setError('Cargá las entradas vendidas o el importe rendido.');
      return;
    }
    if (needsQuantityReview) {
      setError('Revisá la cantidad de entradas antes de registrar.');
      return;
    }
    if (shift.lines.some(line => line.category === 'other') && !detail.trim()) {
      setError('Describí el otro ingreso.');
      return;
    }
    const method = shift.totals.efectivo && shift.totals.mercadopago ? 'mixto'
      : shift.totals.efectivo ? 'efectivo' : 'mercadopago';
    setBusy(true);
    try {
      const income = createOtherIncome({
        date,
        payerType: 'manual',
        payerName: name,
        renderedBy: name,
        renderedById: selectedPorter.id,
        receivedBy: whoReceives,
        receivedById: String(receiverId || rendererId || '').trim(),
        concept: 'Rendición de turno de portería',
        group: 'porteria',
        paymentMethod: method,
        amount: shift.amount,
        notes: detail.trim(),
        bookNumber,
      });
      if (typeof onCreate !== 'function') throw new Error('Guardado no disponible.');
      const verifiedShift = largeLines.length ? {...shift,lines:shift.lines.map(line =>
        largeLines.includes(line) ? {...line,largeQuantityConfirmed:true} : line)} : shift;
      const submitted = { ...income, id: requestId, shift:verifiedShift };
      const saved = await onCreate(submitted);
      const receipt = saved && typeof saved === 'object' ? { ...submitted, ...saved } : submitted;
      setOk('Rendición registrada · ' + name + ' · ' + formatCurrency(income.amount));
      setValues({});
      setReviewedQuantity('');
      setDetail('');
      setBookNumber('');
      setShowOther(false);
      setRequestId(crypto.randomUUID());
      try {
        await downloadPorteriaIncomeReceiptPdf(receipt);
      } catch {
        /* el cobro ya quedó; el PDF se puede bajar del listado */
      }
    } catch (err) {
      setError(err.message || 'No se pudo registrar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fade-in gate-income">
      <form className="glass-card gate-income-form" onSubmit={submit}>
        <fieldset disabled={busy} className="shift-fields">
        <div className="gate-income-head">
          <h4 className="serif-font gate-income-title">
            <Banknote size={18} aria-hidden="true" /> Rendición de turno
          </h4>
        </div>
        <div className="shift-identification">
        <label className="gate-income-field shift-porter">
          <span>Portero que rinde</span>
          <select
            className="form-input"
            required
            value={porterId}
            disabled={loadingPorters || porters.length === 0}
            onChange={(event) => setPorterId(event.target.value)}
          >
            <option value="">{loadingPorters ? 'Cargando porteros…' : 'Elegí el portero'}</option>
            {porters.map((porter) => (
              <option key={porter.id} value={porter.id}>{porter.fullName}</option>
            ))}
          </select>
        </label>

        <label className="gate-income-field">
          <span>Fecha del turno</span>
          <input type="date" className="form-input" required value={date} onChange={e => setDate(e.target.value)} />
        </label>
        <label className="gate-income-field"><span>N.º de talonario</span>
          <input className="form-input" required value={bookNumber} onChange={e => setBookNumber(e.target.value)} /></label>
        </div>
        {whoReceives && <p className="shift-receiver">Recibe en Administración · {whoReceives}</p>}
        <p id="porter-amount-format" className="shift-format-hint">
          Importes: 150000 o 150.000,50. Punto para miles, coma para centavos.
        </p>
        <div className="shift-sales">
        {Object.entries(SHIFT_CATEGORIES).filter(([key]) => key !== 'other' || showOther).map(([key, label]) => {
          const guest = key === 'guestWithout' || key === 'guestWith';
          return <fieldset key={key} className="shift-category">
            <legend>{label}</legend>
            <p>{guest ? 'Cada entrada · ' + formatCurrency(poolGuestQuote(poolSettings, { withPool: key === 'guestWith' }).amount) : 'Total cobrado por medio de pago'}</p>
            <div className="shift-methods">{Object.entries(SHIFT_METHODS).map(([method, title]) => (
              <label key={method} className="gate-income-field"><span>{title}</span>
                <span className="shift-unit-input">
                <input className="form-input" type="text"
                  inputMode={guest ? 'numeric' : 'decimal'} autoComplete="off"
                  aria-label={label + ' · ' + title}
                  aria-describedby={guest ? undefined : 'porter-amount-format'}
                  aria-invalid={(() => { try { parseShiftValue(values[key]?.[method],{quantity:guest}); return false; } catch { return true; } })()}
                  placeholder="0" value={values[key]?.[method] ?? ''}
                  onChange={e => changeValue(key,method,e.target.value)}
                  onBlur={e => normalizeValue(key,method,e.target.value,guest)} />
                <span aria-hidden="true">{guest ? 'entradas' : 'pesos'}</span>
                </span>
                {guest && <small className="shift-field-subtotal">
                  {shift?.lines.find(line=>line.category===key && line.method===method)
                    ? formatCurrency(shift.lines.find(line=>line.category===key && line.method===method).amount)
                    : 'Cantidad de entradas, no pesos'}
                </small>}
              </label>
            ))}</div>
          </fieldset>;
        })}
        </div>
        {!showOther && <button type="button" className="btn btn-secondary" onClick={() => setShowOther(true)}>Agregar otro ingreso</button>}
        {showOther && <label className="gate-income-field"><span>Descripción del otro ingreso</span>
          <input className="form-input" value={detail} onChange={e => setDetail(e.target.value)} /></label>}
        <div className="shift-summary" aria-live="polite">
          {Object.entries(SHIFT_METHODS).map(([key, label]) => <div key={key}>{key === 'efectivo' ? 'Efectivo a recibir' : label}<strong>{shift ? formatCurrency(shift.totals[key]) : '—'}</strong></div>)}
          <div>Total del turno<strong>{shift ? formatCurrency(shift.amount) : '—'}</strong></div>
        </div>
        {largeLines.length > 0 && <section className="shift-quantity-review" aria-label="Revisar cantidad de entradas">
          <strong>Revisá las cantidades elevadas</strong>
          {largeLines.map(line=>{
            const estimated = line.unitPrice>0 ? line.quantity/line.unitPrice : 0;
            const canConvert = Number.isSafeInteger(estimated) && estimated>0 && estimated<LARGE_GUEST_QUANTITY;
            return <div key={line.category+line.method}>
              <p>{line.description}: ingresaste <b>{formatShiftValue(line.quantity)} entradas</b>, equivalentes a <b>{formatCurrency(line.amount)}</b>, no pesos.</p>
              {canConvert && <button type="button" className="btn btn-secondary btn-sm"
                onClick={()=>changeValue(line.category,line.method,formatShiftValue(estimated))}>
                Usar {formatShiftValue(estimated)} entradas ({formatCurrency(line.quantity)})
              </button>}
            </div>;
          })}
          <label><input type="checkbox" checked={!needsQuantityReview}
            onChange={e=>setReviewedQuantity(e.target.checked?quantityReviewKey:'')}/>
            Confirmo que las cantidades indicadas son entradas efectivamente vendidas, no importes.
          </label>
        </section>}
        {amountError || error ? <p className="gate-income-error" role="alert">{amountError || error}</p> : null}
        {ok ? <p className="gate-income-ok" role="status">{ok}</p> : null}

        <button type="submit" className="btn btn-primary" disabled={busy || Boolean(amountError) || needsQuantityReview}>
          {busy ? 'Registrando…' : 'Registrar rendición'}
        </button>
        </fieldset>
      </form>

      <h4 className="shift-history-title">Rendiciones registradas</h4>
      <div className="table-responsive">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Talonario</th>
              <th>Pago</th>
              <th>Descripción</th>
              <th>Entrada</th>
              <th>Importe</th>
              <th>Recibo</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={7}>Todavía no hay rendiciones de portería.</td>
              </tr>
            ) : pageRows.map((item) => (
              <tr key={item.id}>
                <td>{formatInstantAR(item.date)}</td>
                <td className="tabular-nums">{item.bookNumber || '—'}</td>
                <td>{item.paymentMethodLabel || OTHER_INCOME_PAYMENT_METHODS[item.paymentMethod] || 'Efectivo'}</td>
                <td>{item.notes || '—'}</td>
                <td>{entryLabel(item)}</td>
                <td className="tabular-nums">{formatCurrency(item.amount)}</td>
                <td>
                  <button
                    type="button"
                    className="btn btn-secondary gate-income-receipt-btn"
                    disabled={exportingId === item.id}
                    title="Descargar recibo para el portero"
                    onClick={() => { void exportReceipt(item); }}
                  >
                    {exportingId === item.id
                      ? <Loader2 size={14} className="spin" aria-hidden="true" />
                      : <Download size={14} aria-hidden="true" />}
                    Recibo
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {visibleRows.length > 0 ? (
        <div className="gate-income-pager" aria-live="polite">
          <span className="gate-income-pager-meta">
            {pageFrom}–{pageTo} de {visibleRows.length}
          </span>
          <div className="gate-income-pager-controls">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage <= 0}
              aria-label="Hoja anterior"
              onClick={() => setTablePage((page) => Math.max(0, page - 1))}
            >
              <ChevronLeft size={16} aria-hidden="true" /> Anterior
            </button>
            <span className="gate-income-pager-page">
              {safePage + 1} / {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage >= totalPages - 1}
              aria-label="Hoja siguiente"
              onClick={() => setTablePage((page) => Math.min(totalPages - 1, page + 1))}
            >
              Siguiente <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
