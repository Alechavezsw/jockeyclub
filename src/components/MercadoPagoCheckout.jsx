import { useEffect, useRef, useState } from 'react';
import { CreditCard, Loader2, QrCode, RefreshCw } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { isSupabaseConfigured } from '../lib/supabase';
import { createMercadoPagoCheckout, getMercadoPagoIntent } from '../data/repos';
import { assertDuesCollectionAuthorized } from '../domain/members/memberPayments';
import { isMpPaidStatus, mpChannelFor } from '../domain/payments/mercadoPago';

function formatCurrency(amount) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 0,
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
  onApproved,
  disabled = false,
  member = null,
  beforeStart = null,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checkout, setCheckout] = useState(null);
  const bookingRequest = useRef(null);
  const approvedRef = useRef(onApproved);
  useEffect(() => {
    approvedRef.current = onApproved;
  }, [onApproved]);

  useEffect(() => {
    if (!checkout?.id || !isSupabaseConfigured) return undefined;
    let cancelled = false;
    let done = false;
    const tick = async () => {
      if (done) return;
      try {
        const next = await getMercadoPagoIntent(checkout.id);
        if (cancelled || !next) return;
        if (next.reconciliationPending) {
          done = true;
          setCheckout((prev) => ({ ...prev, ...next }));
        } else if (isMpPaidStatus(next.status) && next.appliedAt) {
          done = true;
          setCheckout((prev) => ({ ...prev, ...next }));
          approvedRef.current?.(next);
        }
      } catch {
        /* el webhook puede tardar */
      }
    };
    const timer = window.setInterval(() => { void tick(); }, 2800);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [checkout?.id]);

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
      });
      if (created.released) {
        setCheckout(null);
        onFamilyReleased?.();
      } else {
        setCheckout(created);
      }
    } catch (err) {
      if (renewableQr) setCheckout(prev => prev && {...prev,qrData:null});
      setError(err.message || 'No se pudo abrir Mercado Pago.');
    } finally {
      setBusy(false);
    }
  };

  const paid = isMpPaidStatus(checkout?.status) && checkout?.appliedAt;
  const reviewing = checkout?.reconciliationPending;
  const onsite = mode === 'qr' && !subscribe;
  const payload = checkout?.qrData || checkout?.initPoint || '';
  const action = subscribe
    ? (label || 'Suscribirme al débito')
    : onsite
      ? (label || `Cobrar ${formatCurrency(amount)} con QR`)
      : (label || `Pagar ${formatCurrency(amount)} con Mercado Pago`);

  return (
    <div className="mp-box">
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

      {payload && !paid && !reviewing ? (
        <div className="mp-box-wait">
          <div className="mp-box-qr">
            <QRCodeSVG value={payload} size={168} level="M" includeMargin />
          </div>
          <div>
            <strong><QrCode size={14} /> {onsite ? 'QR de mostrador' : 'Mercado Pago'}</strong>
            <p>
              {subscribe
                ? 'Escaneá el código o abrí Mercado Pago. El débito queda cuando confirma, el día 10.'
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

      {checkout?.awaitingConfirmation && !paid && !reviewing && <p className="mp-box-hint" role="status">
        Mercado Pago está procesando la orden. Esperá la confirmación del pago.
      </p>}
      {reviewing ? (
        <p className="mp-box-hint" role="status">
          Mercado Pago recibió {formatCurrency(checkout.amount)}. Administración está conciliando la operación
          {' '}{checkout.providerPaymentId}. Ya pagaste.
        </p>
      ) : null}
      {renewableQr && checkout && !paid && !reviewing ? (
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => start(kind)}>
          {coloniaFamilyId ? 'Consultar o renovar QR familiar' : 'Consultar o renovar QR del titular'}
        </button>
      ) : null}
      {coloniaFamilyId && onFamilyReleased && !paid && !reviewing &&
        <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || busy} onClick={() => start(kind,true)}>
          Liberar selección sin cobro
        </button>}
      {paid ? <p className="mp-box-ok">Pago acreditado.</p> : null}
      {error ? <p className="mp-box-err" role="alert">{error}</p> : null}
      {checkout && !paid && !reviewing ? (
        <p className="mp-box-hint">
          <RefreshCw size={12} /> Esperando la confirmación de Mercado Pago…
        </p>
      ) : null}
    </div>
  );
}
