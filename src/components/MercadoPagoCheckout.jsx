import { useEffect, useRef, useState } from 'react';
import { CreditCard, Loader2, QrCode, RefreshCw } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { isSupabaseConfigured } from '../lib/supabase';
import { createMercadoPagoCheckout, getMercadoPagoIntent } from '../data/repos';
import { assertDuesCollectionAuthorized } from '../domain/members/memberPayments';
import { isMpPaidStatus, mpChannelFor } from '../domain/payments/mercadoPago';
import { normalizePayerEmail, payerEmailProblem } from '../../supabase/functions/_shared/mpSubscriptionPayer.js';

function formatCurrency(amount) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(amount) || 0);
}

export default function MercadoPagoCheckout({
  kind = 'dues',
  amount,
  discount = 0,
  discountDetail = '',
  memberNumber,
  concept,
  guestName,
  poolNumbers = null,
  booking = null,
  schedule = null,
  chargeScope = null,
  chargeBreakdown = null,
  creditApplied = 0,
  enrollmentId = null,
  enrollmentIds = null,
  coloniaScope = 'todo',
  coloniaFamilyId = null,
  onFamilyReleased,
  mode = 'redirect',
  label,
  subscribe = false,
  payerEmail: suggestedPayer = '',
  restartAdhesion = false,
  onApproved,
  disabled = false,
  member = null,
  beforeStart = null,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checkout, setCheckout] = useState(null);
  // Mercado Pago solo deja terminar la adhesión a la cuenta de este mail.
  const [payer, setPayer] = useState(() => (payerEmailProblem(suggestedPayer) ? '' : normalizePayerEmail(suggestedPayer)));
  const bookingRequest = useRef(null);
  const receiptRevision = useRef(0);
  const approvedRef = useRef(onApproved);
  useEffect(() => {
    approvedRef.current = onApproved;
  }, [onApproved]);

  const relatedPayment = checkout?.relatedPayment === true;
  const id = checkout?.id;
  const delivered = useRef(null);
  const postedReceipt = checkout?.appliedAt && !checkout.reconciliationPending && isMpPaidStatus(checkout.status)
    ? checkout : null;
  useEffect(() => {
    if (!postedReceipt || relatedPayment || delivered.current === postedReceipt.id) return undefined;
    let active = true;
    void Promise.resolve().then(async () => {
      if (!active || delivered.current === postedReceipt.id) return;
      delivered.current = postedReceipt.id;
      try {
        await approvedRef.current?.(postedReceipt);
      } catch {
        if (active) setError('El pago quedó acreditado. Actualizá la vista para consultar el comprobante.');
      }
    });
    return () => { active = false; };
  }, [postedReceipt, relatedPayment]);
  useEffect(() => {
    if (!id || postedReceipt || !isSupabaseConfigured) return undefined;
    let cancelled = false;
    let timer;
    async function poll() {
      let delay = 2800;
      try {
        const next = await getMercadoPagoIntent(id);
        if (cancelled) return;
        if (next?.id === id && (next.reconciliationPending || isMpPaidStatus(next.status))) {
          receiptRevision.current += 1;
          setError('');
          setCheckout(prev => prev?.id === id && !prev.appliedAt ? { ...prev, ...next } : prev);
          if (next.appliedAt && !next.reconciliationPending) return;
          if (next.reconciliationPending) delay = 15000;
        }
      } catch {
        /* El próximo intento consulta la misma operación. */
      }
      if (!cancelled) timer = window.setTimeout(poll, delay);
    }
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id, postedReceipt]);

  const renewableQr = coloniaFamilyId || ((chargeScope === 'cuenta_colonia' || poolNumbers) && mode === 'qr');
  const start = async (nextKind = kind, releaseFamilyDraft = false) => {
    if (disabled || busy || amount <= 0) return;
    if (member && (nextKind === 'dues' || nextKind === 'subscription')) {
      try {
        assertDuesCollectionAuthorized(member, {
          amount,
          // La categoría del recibo se envía explícitamente. No deducir
          // el alcance de un texto libre cuando se pagan dos conceptos juntos.
          chargeScope: chargeScope === 'social_tenis' ? 'all'
            : chargeScope === 'abono_tenis' ? 'abono_tenis'
              : /tenis/i.test(String(concept || '')) && !/cuota social/i.test(String(concept || ''))
                ? 'abono_tenis'
                : 'social',
        });
      } catch (guardErr) {
        setError(guardErr.message || 'Cobro pendiente de conciliación administrativa.');
        return;
      }
    }
    if (!isSupabaseConfigured) {
      setError('Mercado Pago necesita el libro conectado.');
      return;
    }
    if (nextKind === 'subscription') {
      const problem = payerEmailProblem(payer);
      if (problem) {
        setError(problem);
        return;
      }
    }
    const revision = receiptRevision.current;
    setBusy(true);
    setError('');
    try {
      let number = memberNumber;
      if (typeof beforeStart === 'function') {
        const prepared = await beforeStart();
        if (prepared?.memberId) number = String(prepared.memberId);
      }
      if (booking && !booking.settleBalance && !bookingRequest.current) bookingRequest.current = crypto.randomUUID();
      const created = await createMercadoPagoCheckout({
        kind: nextKind,
        amount,
        discount,
        discountDetail,
        chargeScope,
        chargeBreakdown,
        creditApplied,
        memberNumber: number,
        concept,
        guestName,
        ...(poolNumbers ? {poolNumbers} : {}),
        booking: booking && !booking.settleBalance ? { ...booking, requestId: bookingRequest.current } : booking,
        schedule,
        enrollmentId,
        ...(enrollmentIds ? {enrollmentIds} : {}),
        coloniaScope,
        coloniaFamilyId,
        releaseFamilyDraft,
        channel: mpChannelFor({ kind: nextKind, mode, subscribe }),
        ...(nextKind === 'subscription'
          ? { payerEmail: normalizePayerEmail(payer), ...(restartAdhesion ? { restartAdhesion: true } : {}) }
          : {}),
      });
      if (revision !== receiptRevision.current) return;
      if (created.released) {
        setCheckout(null);
        onFamilyReleased?.();
      } else {
        setCheckout(created);
      }
    } catch (err) {
      if (revision !== receiptRevision.current) return;
      if (renewableQr) setCheckout(prev => prev && {...prev,qrData:null});
      setError(err.message || 'No se pudo abrir Mercado Pago.');
    } finally {
      setBusy(false);
    }
  };

  const reviewing = Boolean(checkout?.reconciliationPending);
  const received = reviewing || isMpPaidStatus(checkout?.status);
  const paid = received && !reviewing && checkout?.appliedAt;
  const receivedAmount = Number(checkout?.amount) > 0 ? formatCurrency(checkout.amount) : null;
  const onsite = mode === 'qr' && !subscribe;
  const payload = checkout?.qrData || checkout?.initPoint || '';
  const action = subscribe
    ? (label || 'Suscribirme al débito')
    : onsite
      ? (label || `Cobrar ${formatCurrency(amount)} con QR`)
      : (label || `Pagar ${formatCurrency(amount)} con Mercado Pago`);

  return (
    <div className="mp-box">
      {subscribe && !checkout ? (
        <label className="mp-box-payer">
          <span>Mail de tu cuenta de Mercado Pago</span>
          <input
            type="email"
            inputMode="email"
            autoComplete="email"
            value={payer}
            disabled={busy}
            onChange={(event) => { setPayer(event.target.value); setError(''); }}
            placeholder="nombre@gmail.com"
          />
          <small>Entrá a Mercado Pago con este mismo mail y con una tarjeta cargada. Con otra cuenta, Mercado Pago no te deja terminar la adhesión.</small>
        </label>
      ) : null}
      {!checkout ? (
        <button
          type="button"
          className="btn btn-primary mp-box-go"
          disabled={disabled || busy || amount <= 0}
          onClick={() => { void start(subscribe ? 'subscription' : kind); }}
        >
          {busy ? <Loader2 size={16} className="mp-spin" /> : <CreditCard size={16} />}
          {busy ? 'Generando código…' : action}
        </button>
      ) : null}

      {payload && !received ? (
        <div className="mp-box-wait">
          <div className="mp-box-qr">
            <QRCodeSVG value={payload} size={168} level="M" includeMargin />
          </div>
          <div>
            <strong><QrCode size={14} /> {onsite ? 'QR de mostrador' : 'Mercado Pago'}</strong>
            <p>
              {subscribe
                ? `Entrá a Mercado Pago con ${checkout.payerEmail || normalizePayerEmail(payer)}: con otro mail no te deja terminar. Escaneá el código o abrí la adhesión. El débito queda activo cuando confirmás.`
                : onsite
                  ? `${formatCurrency(amount)}. El socio escanea con la app de Mercado Pago. El cobro se acredita solo cuando confirma.`
                  : `${formatCurrency(amount)}. Escaneá el código o abrí Mercado Pago. El cobro se acredita cuando confirma.`}
            </p>
            {checkout.initPoint && !onsite ? (
              <a className="btn btn-secondary btn-sm" href={checkout.initPoint} target="_blank" rel="noreferrer">
                {subscribe ? 'Abrir adhesión' : 'Abrir pago'}
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {checkout?.awaitingConfirmation && !received && <p className="mp-box-hint" role="status">
        Mercado Pago está procesando la orden. Esperá la confirmación del pago.
      </p>}
      {received && !paid && (
        <p className="mp-box-hint" role="status">
          Mercado Pago recibió {receivedAmount || 'el pago'}.
          {checkout.providerPaymentId && <> Referencia {checkout.providerPaymentId}.</>}
          {relatedPayment
            ? ' Este importe corresponde a un pago anterior. Consultá el saldo cuando se acredite.'
            : reviewing ? ' Administración está conciliando la operación. Ya pagaste.' : ' Connect está acreditando el pago.'}
        </p>
      )}
      {renewableQr && checkout && !received ? (
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => start(kind)}>
          {coloniaFamilyId ? 'Consultar o renovar QR familiar' : 'Consultar o renovar QR del titular'}
        </button>
      ) : null}
      {coloniaFamilyId && onFamilyReleased && !received &&
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || busy} onClick={() => start(kind,true)}>
          Liberar selección sin cobro
        </button>}
      {paid ? <p className="mp-box-ok">{relatedPayment
        ? 'El pago anterior quedó acreditado. Actualizá la cuenta para consultar el saldo.'
        : 'Pago acreditado.'}</p> : null}
      {error ? <p className="mp-box-err" role="alert">{error}</p> : null}
      {checkout && !received ? (
        <p className="mp-box-hint">
          <RefreshCw size={12} /> Esperando la confirmación de Mercado Pago…
        </p>
      ) : null}
    </div>
  );
}
