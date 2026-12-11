import { macroSandboxEnabled, macroSandboxPath } from '../app/macroSandbox';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CreditCard,
  Receipt,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Wallet,
  Download,
  Banknote,
  Upload,
} from 'lucide-react';
import { downloadPaymentReceiptPdf } from '../domain/members/exportPaymentReceiptPdf';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { CLUB_BANK_ACCOUNTS } from '../domain/members/clubBanks';
import { advanceSocialPeriodChoices, collectionPeriodChoices, duesAmountForMember, duesDueDayForMember, isDuesExemptMember, memberHasSeparableAddOn, quotaHeadline } from '../domain/members/dues';
import { duesChargeConcept, duesMonthLabel, duesMonthsPhrase } from '../domain/members/duesImputations';
import { duesMonthBreakdown } from '../domain/accounting/appMonthlyDebts';
import { accountPaymentPlan, collectionPreview, duesPaymentSchedule } from '../domain/members/memberPayments';
import { feeLedgerPendingCapital } from '../domain/members/duesCollectObligations';
import { money } from '../domain/money';
import { memberCombinedMpCheckout, memberTennisMpCheckout } from '../domain/payments/portalCombinedCheckout';
import { todayISODateAR } from '../lib/arDate';
import { duesPaymentNotice } from '../domain/members/duesPaymentNotice';
import { uploadDuesReceipt } from '../data/storage';
import MpReconciliationList from '../components/MpReconciliationList';
import PoolSeasonCheckout from '../components/PoolSeasonCheckout';
import MercadoPagoCheckout from '../components/MercadoPagoCheckout';
import { formatPaymentWhen } from '../domain/members/paymentHistory';
import { isMpAdhered, isMpPaidStatus, mpPayNowAmount, mpSubscribeAmount } from '../domain/payments/mercadoPago';
import {
  memberOwesDuesBeforeSubscription,
  subscriptionBlocksNewAdhesion,
  subscriptionIsActive,
  subscriptionStatusLabel,
} from '../domain/payments/subscriptions';
import { getOpenDuesSubscription } from '../data/repos';
import { isSupabaseConfigured } from '../lib/supabase';
import { publishMemberDataChange } from '../data/memberDataEvents';
import { ordinaryDuesMember } from '../domain/members/familyReinstatementPlan';
import FamilyReinstatementPlanSection from '../components/admin/FamilyReinstatementPlanSection';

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

export default function PaymentHistoryView({ member, user, setCurrentView, sendMessage, membersCanViewCurrentAccounts = true }) {
  const [method, setMethod] = useState('transferencia');
  const [paying, setPaying] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreview, setReceiptPreview] = useState('');
  const [notifiedKey, setNotifiedKey] = useState('');
  const [openSubscription, setOpenSubscription] = useState(null);
  const [restartingAdhesion, setRestartingAdhesion] = useState(false);
  const bank = CLUB_BANK_ACCOUNTS[0];
  const {
    summary,
    history,
    loading: loadingHistory,
    pending: standingPending,
    error: standingError,
    lateLabel,
    behind,
    member: duesMember,
    familyPlanState,
  } = useMemberDuesStanding(member);
  const profile = ordinaryDuesMember(duesMember || member);
  const monthsLate = summary.monthsBehind || 0;
  const quota = quotaHeadline(profile);
  const duesExempt = isDuesExemptMember(profile) || !quota.billing;
  // El portal de cuota social no cobra ni calcula una tarifa que incluya tenis.
  const monthly = duesExempt ? 0 : duesAmountForMember(profile, new Date(), { chargeScope: 'social' });
  const separateTennis = memberHasSeparableAddOn(profile)
    || feeLedgerPendingCapital(profile, { chargeScope: 'abono_tenis' }) > 0.01;
  // Sin libro por concepto no hay monto social confiable para un cobro automático.
  const socialQuoteUnverified = separateTennis
    && !(Array.isArray(profile?.feeLedgerLines) && profile.feeLedgerLines.length > 0);
  const dueDay = summary.dueDay || duesDueDayForMember(profile);
  const dueDayLabel = `la cuota vence el ${dueDay} de cada mes`;
  const standingForCharge = duesExempt ? profile : {
    ...profile,
    nextDueDate: summary.chargeDue || summary.nextDue || profile?.nextDueDate,
    lastPaymentDate: summary.lastDuesDate || profile?.lastPaymentDate,
    outstandingBalance: separateTennis ? profile?.outstandingBalance : (summary.outstanding ?? profile?.outstandingBalance),
  };
  const socialPreview = collectionPreview(standingForCharge, new Date(), { chargeScope: 'social' });
  const socialLedgerPending = feeLedgerPendingCapital(profile, { chargeScope: 'social' });
  // En cuentas con tenis, la ficha puede contener saldo de ambos conceptos.
  // No ofrecer al socio más capital que el pendiente social respaldado por el libro.
  const socialCashVerified = separateTennis
    ? money(Math.min(
      Math.max(0, Number(socialPreview.cash) || 0),
      Math.max(0, socialLedgerPending + (Number(socialPreview.surcharge) || 0)),
    ))
    : money(Number(socialPreview.cash) || 0);
  const allSocialRows = collectionPeriodChoices(standingForCharge, new Date(), { chargeScope: 'social' });
  const collectionHeldRows = allSocialRows.filter(row => row.reinstatementCollectionHold);
  const socialRows = allSocialRows.filter(row => !row.reinstatementCollectionHold);
  // Una sola operación real, dos haberes en el libro. No se infieren
  // importes a partir de la ficha si falta el desglose por concepto.
  const combinedCheckout = !duesExempt && !standingPending
    ? memberCombinedMpCheckout(standingForCharge, new Date())
    : null;
  const tennisCheckout = standingPending ? null : memberTennisMpCheckout(profile);
  const confirmDuesPayment = (text) => {
    setMessage(text);
    // La acreditación ya confirmó el asiento. Releer la cuenta incluso si el
    // aviso realtime del auxiliar no llegó al navegador del socio.
    publishMemberDataChange('member_payments', {
      new: { member_id: profile?.id, member_number: profile?.memberId },
    });
  };
  const alDia = !standingPending && !socialQuoteUnverified && !collectionHeldRows.length && (
    separateTennis
      ? (socialCashVerified <= 0.01 || !socialRows.some((row) => row.kind === 'overdue'))
      : !behind
  );
  const surcharge = duesExempt || alDia ? 0
    : separateTennis ? (Number(socialPreview.surcharge) || 0) : (Number(summary.surcharge) || 0);
  const quotaDue = duesExempt ? 0
    : separateTennis ? (Number(socialPreview.quota) || 0)
      : (Number(summary.quota) || Number(summary.outstanding) || 0);
  const payable = duesExempt || socialQuoteUnverified
    ? 0
    : separateTennis || collectionHeldRows.length > 0
      ? socialCashVerified
      : (summary.nextAmount != null
        ? Math.max(0, Number(summary.nextAmount) || 0)
        : mpPayNowAmount(summary.outstanding, monthly));
  const [accountInput, setAccountInput] = useState('');
  const accountCharge = useMemo(() => {
    const text = accountInput.trim().replace(',', '.');
    if (!text) return { amount: money(payable), error: '' };
    const value = Number(text);
    if (!Number.isFinite(value) || value <= 0) {
      return { amount: 0, error: 'El pago a cuenta tiene que ser mayor a cero.' };
    }
    const cash = money(value);
    if (cash > payable + 0.01) {
      return { amount: cash, error: 'El pago a cuenta no puede superar la deuda.' };
    }
    return { amount: cash, error: '' };
  }, [accountInput, payable]);
  const payAmount = accountCharge.amount;
  const advanceChoices = duesExempt || socialQuoteUnverified ? [] : advanceSocialPeriodChoices(standingForCharge);
  const [advanceDueOns, setAdvanceDueOns] = useState([]);
  const selectedAdvance = advanceChoices.filter((row) => advanceDueOns.includes(String(row.dueOn).slice(0, 10)));
  const advanceCapital = money(selectedAdvance.reduce((sum, row) => sum + (Number(row.capital) || 0), 0));
  const checkoutAmount = money(payAmount + advanceCapital);
  const accountPlan = !duesExempt && payAmount > 0
    ? accountPaymentPlan(standingForCharge, payAmount, new Date(), null, { chargeScope: 'social' })
    : null;
  const checkoutMonths = [
    ...(accountPlan?.partial
      ? (accountPlan.touched || []).map((row) => row.dueOn)
      : socialRows.map((row) => row.dueOn)),
    ...selectedAdvance.map((row) => row.dueOn),
  ];
  const checkoutSchedule = [
    ...(payable > 0 ? duesPaymentSchedule(standingForCharge, new Date(), null, { chargeScope: 'social' }) : []),
    ...selectedAdvance.map((row) => ({
      dueOn: String(row.dueOn).slice(0, 10),
      capital: money(row.capital),
      lateBase: 0,
    })),
  ];
  const subscribeAmount = duesExempt ? 0 : mpSubscribeAmount(monthly);
  const todayIso = todayISODateAR();
  const chargeDue = summary.chargeDue
    || (summary.debtMonths || [])[0]?.dueOn
    || null;
  const nextAccountDue = summary.nextAccountDue || profile?.nextDueDate || summary.nextDue;
  const dueIsPast = Boolean(chargeDue && String(chargeDue).slice(0, 10) < todayIso);
  const dueVerb = dueIsPast ? 'Venció' : 'Vence';
  const debtAmount = payable;
  const accountBalance = Number((duesMember || member)?.outstandingBalance) || 0;
  const showAccountBalance = !standingPending && Math.abs(accountBalance - debtAmount) > 0.01;
  const debtMonthsLabel = duesMonthsPhrase(
    (summary.debtMonths || []).map((row) => row.dueOn),
  );
  const debtBreakdown = separateTennis
    ? (socialPreview.periods || []).map((row) => `${duesMonthLabel(row.dueOn)}: ${formatCurrency(row.payable ?? row.capital)}`).join(' · ')
    : duesMonthBreakdown(summary.debtMonths, formatCurrency).join(' · ');
  const debtHint = !duesExempt && !alDia && !standingPending
    ? [
      debtBreakdown || debtMonthsLabel || null,
      debtBreakdown
        ? null
        : (chargeDue
          ? `${dueVerb} el ${formatDate(chargeDue)} · ${formatCurrency(debtAmount)}`
          : debtAmount > 0 ? `${formatCurrency(debtAmount)}` : null),
      debtBreakdown || !(surcharge > 0)
        ? null
        : `(capital ${formatCurrency(quotaDue)} + recargo ${formatCurrency(surcharge)})`,
      !separateTennis && Number(summary.unallocated) > 0
        ? `sin imputar ${formatCurrency(summary.unallocated)}`
        : null,
      nextAccountDue && (!chargeDue || String(nextAccountDue).slice(0, 10) !== String(chargeDue).slice(0, 10))
        ? `Próximo de cuenta ${formatDate(nextAccountDue)}`
        : null,
    ].filter(Boolean).join(' · ')
    : null;

  const noticeKey = `${method}:${profile?.memberId || ''}:${checkoutAmount}:${selectedAdvance.map((row) => row.dueOn).join(',')}:${receiptFile?.name || ''}`;

  useEffect(() => {
    const flag = new URLSearchParams(window.location.search).get('mp');
    if (flag === 'ok' || flag === 'sub') {
      setMessage('Mercado Pago ya tiene el movimiento. En un momento se acredita en tu cuenta.');
    } else if (flag === 'fail') {
      setError('El pago no se completó. Podés intentar de nuevo.');
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || duesExempt) {
      setOpenSubscription(null);
      return undefined;
    }
    const mid = profile?.id || '';
    const nro = profile?.memberId || '';
    if (!mid && !nro) {
      setOpenSubscription(null);
      return undefined;
    }
    let cancelled = false;
    void getOpenDuesSubscription(mid, nro)
      .then((row) => {
        if (!cancelled) setOpenSubscription(row || null);
      })
      .catch(() => {
        if (!cancelled) setOpenSubscription(null);
      });
    return () => { cancelled = true; };
  }, [profile?.id, profile?.memberId, duesExempt]);

  const handleReceipt = (event) => {
    const file = event.target.files?.[0];
    setReceiptFile(file || null);
    setReceiptPreview('');
    setNotifiedKey('');
    setMessage('');
    setError('');
    if (file && file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setReceiptPreview(String(reader.result || ''));
      reader.readAsDataURL(file);
    }
  };

  const handleNotify = async () => {
    if (standingPending || socialQuoteUnverified) {
      setError('Falta conciliar el desglose de cuota social y tenis en esta cuenta. Administración debe verificarlo antes de cobrar.');
      return;
    }
    if (accountCharge.error) {
      setError(accountCharge.error);
      return;
    }
    const charge = Number(checkoutAmount) || 0;
    if (charge <= 0) {
      setError('Elegí la cuota abierta o los meses a adelantar.');
      return;
    }
    if (!sendMessage) {
      setError('El aviso a administración no está disponible.');
      return;
    }
    if (method === 'transferencia' && !receiptFile) {
      setError('Adjuntá el comprobante de la transferencia.');
      return;
    }
    if (notifiedKey === noticeKey) return;
    setPaying(true);
    setError('');
    setMessage('');
    try {
      const attachment = method === 'transferencia'
        ? await uploadDuesReceipt(receiptFile, user?.id)
        : null;
      const periodDueOns = [
        ...(separateTennis || collectionHeldRows.length ? socialRows : (summary.debtMonths || [])).map((row) => String(row?.dueOn || '').slice(0, 10)),
        ...selectedAdvance.map((row) => String(row.dueOn).slice(0, 10)),
      ].filter(Boolean);
      const choiceDueOns = [
        ...socialRows.map((row) => String(row?.dueOn || '').slice(0, 10)),
        ...selectedAdvance.map((row) => String(row.dueOn).slice(0, 10)),
      ].filter(Boolean);
      const notice = duesPaymentNotice({
        memberName: profile?.name,
        memberId: profile?.memberId,
        amountLabel: formatCurrency(charge),
        amount: charge,
        periodDueOns: periodDueOns.length ? periodDueOns : choiceDueOns,
        debtMonths: separateTennis ? socialPreview.periods || [] : summary.debtMonths || [],
        chargeDue: summary.chargeDue || null,
        // Próximo de cuenta: informativo. Nunca como vencimiento del período pagado.
        nextAccountDueDate: summary.nextAccountDue || profile?.nextDueDate || null,
        concepts: [
          duesMonthsPhrase(periodDueOns.length ? periodDueOns : choiceDueOns),
        ].filter(Boolean),
        method,
        bankName: bank?.name,
        attachment,
      });
      await sendMessage(notice);
      setNotifiedKey(noticeKey);
      setMessage(method === 'transferencia'
        ? 'El comprobante llegó a administración.'
        : 'Avisamos a administración.');
    } catch (err) {
      setError(err.message || 'No se pudo avisar a administración.');
    } finally {
      setPaying(false);
    }
  };

  const actionLabel = method === 'transferencia' ? 'Enviar comprobante' : 'Avisar a administración';
  const subscribed = isMpAdhered(profile)
    || subscriptionIsActive(openSubscription?.status)
    || isMpPaidStatus(openSubscription?.status);
  const subscriptionPending = !subscribed
    && subscriptionBlocksNewAdhesion(openSubscription?.status);
  const subscriptionInitPoint = String(
    openSubscription?.init_point || openSubscription?.sandbox_init_point || '',
  );
  // La adhesión mensual es solo cuota social: tenis pendiente no bloquea
  // a un socio con cuota social al día.
  const owesBeforeSubscribe = !duesExempt && memberOwesDuesBeforeSubscription({
    outstanding: separateTennis
      ? socialCashVerified
      : (summary.outstanding != null ? summary.outstanding : profile?.outstandingBalance),
    monthsBehind: separateTennis ? (socialRows.some((row) => row.kind === 'overdue') ? 1 : 0) : monthsLate,
    payable,
  });
  // mp-create desplegado todavía exige members.outstanding_balance = 0.
  // Una ficha cuyo único pendiente es tenis no puede adherirse hasta
  // que el servidor valide el saldo social por concepto.
  const subscriptionBackendBlockedByCombinedBalance = separateTennis
    && socialCashVerified <= 0.01
    && Number(profile?.outstandingBalance) > 0.01;
  const canStartSubscription = !subscribed && !subscriptionPending
    && !owesBeforeSubscribe && !socialQuoteUnverified
    && !subscriptionBackendBlockedByCombinedBalance;

  if (!membersCanViewCurrentAccounts) {
    return (
      <div className="fade-in pay-hist">
        <header className="pay-hist-head">
          <button
            type="button"
            className="btn btn-secondary btn-sm pay-hist-back"
            onClick={() => setCurrentView?.('dashboard')}
          >
            <ArrowLeft size={14} /> Volver al inicio
          </button>
          <div>
            <h1 className="page-title" style={{ marginBottom: '0.35rem' }}>
              <CreditCard size={22} style={{ verticalAlign: -3, marginRight: 8 }} />
              Cuenta corriente
            </h1>
            <p className="page-subtitle" style={{ margin: 0 }}>
              No está visible en el portal. Consultá el saldo en administración.
            </p>
          </div>
        </header>
      </div>
    );
  }

  return (
    <div className="fade-in pay-hist">
      <header className="pay-hist-head">
        <button
          type="button"
          className="btn btn-secondary btn-sm pay-hist-back"
          onClick={() => setCurrentView?.('dashboard')}
        >
          <ArrowLeft size={14} /> Volver al inicio
        </button>
        <div>
          <h1 className="page-title" style={{ marginBottom: '0.35rem' }}>
            <CreditCard size={22} style={{ verticalAlign: -3, marginRight: 8 }} />
            Estado Contable
          </h1>
          <p className="page-subtitle" style={{ margin: 0 }}>
            Cuota social · {profile?.name}
          </p>
          <p className="page-subtitle" style={{ margin: '0.35rem 0 0' }}>
            {macroSandboxEnabled && <a className="btn btn-secondary btn-sm" href={macroSandboxPath}>Probar Macro</a>}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCurrentView?.('colonia')}>
              Colonia de Verano (cuenta aparte)
            </button>
          </p>
        </div>
      </header>

      {standingError && <div role="alert" className="pay-hist-alert is-error">
        <p>No se pudo actualizar el estado de cuenta. Reintentá para ver el saldo vigente.</p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => publishMemberDataChange('refresh')}>
          Reintentar
        </button>
      </div>}

      {profile?.memberId && <MpReconciliationList key={profile.memberId} memberNumber={profile.memberId} formatCurrency={formatCurrency} />}

      <FamilyReinstatementPlanSection key={member?.id} member={duesMember || member}
        planState={familyPlanState} selfService formatCurrency={formatCurrency} />

      {collectionHeldRows.length > 0 && <div role="alert" className="pay-hist-alert is-late">
        <p>{collectionHeldRows[0].reviewReason}</p>
        <ul>{collectionHeldRows.map(row => <li key={row.dueOn}>{row.label}: {formatCurrency(row.capital)} pendientes de conciliación.</li>)}</ul>
      </div>}

      {socialQuoteUnverified ? (
        <p role="alert" className="pay-hist-alert is-late">
          La cuenta combina cuota social y tenis, pero falta el desglose del libro. El pago desde la app se bloquea hasta que Administración verifique el importe social, sin tocar la deuda registrada.
        </p>
      ) : null}

      <section className="pay-hist-summary" aria-label="Cuentas separadas">
        {showAccountBalance && <article className="pay-hist-kpi">
          <span>Saldo de cuenta</span>
          <strong>{formatCurrency(accountBalance)}</strong>
          <small>{Number(summary.unallocated) > 0
            ? `Saldo sin mes asignado: ${formatCurrency(summary.unallocated)}`
            : 'Saldo total registrado en tu ficha'}</small>
        </article>}
        <article className="pay-hist-kpi">
          <span>{showAccountBalance ? 'Cuotas para pagar' : 'CUOTA SOCIAL'}</span>
          <strong>{standingError ? 'No disponible' : standingPending ? '…' : duesExempt ? 'Exento' : alDia ? 'Al día' : debtAmount > 0 ? formatCurrency(debtAmount) : 'Sin cuota abierta'}</strong>
          <small>Membresía del club</small>
        </article>
        {separateTennis && <article className="pay-hist-kpi" aria-label="Estado del abono de tenis">
          <span>TENIS</span>
          <strong>{standingError ? 'No disponible' : standingPending ? '…'
            : tennisCheckout ? formatCurrency(tennisCheckout.amount) : 'Al día'}</strong>
          <small>Abono mensual · sin recargo</small>
        </article>}
        <article className="pay-hist-kpi">
          <span>COLONIA</span>
          <strong>Cuenta independiente</strong>
          <small>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCurrentView?.('colonia')}>
              Ver / inscribir
            </button>
          </small>
        </article>
      </section>

      <section className="pay-hist-summary">
        <article className={`pay-hist-kpi${standingPending ? '' : (duesExempt || alDia) ? ' is-ok' : ' is-debt'}`}>
          <span>{showAccountBalance ? 'Cuotas pendientes' : 'Situación actual'}</span>
          <strong>
            {standingError ? 'No disponible' : standingPending ? '…' : duesExempt ? quota.title : alDia ? 'Al día' : debtAmount > 0 ? formatCurrency(debtAmount) : 'Sin cuota abierta'}
          </strong>
          <small>
            {standingPending
              ? 'Confirmando vencimientos'
              : duesExempt
                ? (quota.hint || 'No abona cuota social')
                : alDia
                  ? (Number(summary.nextAmount) > 0 && summary.chargeDue
                    ? `Cuota abierta ${formatDate(summary.chargeDue)} · ${formatCurrency(summary.nextAmount)}`
                    : `Próximo vencimiento de cuenta ${formatDate(summary.nextAccountDue || summary.nextDue)} · sin cuota abierta`)
                  : `${lateLabel ? `${lateLabel}. ` : ''}${debtHint || ''}`}
          </small>
        </article>
        <article className="pay-hist-kpi">
          <span>Total abonado</span>
          <strong>{formatCurrency(summary.totalPaid)}</strong>
          <small>{summary.paymentsCount} pagos registrados</small>
        </article>
        <article className={`pay-hist-kpi${monthsLate > 0 ? ' is-debt' : ''}`}>
          <span>Último pago</span>
          <strong>{summary.lastPayment ? formatDate(summary.lastPayment.date) : '—'}</strong>
          <small>
            {summary.lastPayment
              ? `${formatCurrency(summary.lastPayment.amount)} · ${summary.lastPayment.methodLabel || summary.lastPayment.method}`
              : 'Sin movimientos'}
          </small>
          {!duesExempt && lateLabel ? (
            <small className="pay-hist-kpi-late">
              {lateLabel} · {dueDayLabel}
            </small>
          ) : null}
        </article>
      </section>

      {isSupabaseConfigured && profile?.id && !standingPending && <PoolSeasonCheckout
        key={profile.id} member={profile} onApproved={() => setMessage('Pago de pileta acreditado.')} />}

      {tennisCheckout && (
        <article className="pay-hist-mp-card" aria-label="Abono de tenis pendiente">
          <h3>Pagar solo el abono de tenis</h3>
          <p>{duesMonthsPhrase(tennisCheckout.items.map((row) => row.dueOn))} · {formatCurrency(tennisCheckout.amount)}</p>
          <p>Podés pagar con tarjeta desde Mercado Pago. El abono de tenis no lleva recargo.</p>
          <MercadoPagoCheckout kind="dues" amount={tennisCheckout.amount} member={profile} memberNumber={profile.memberId}
            concept="Abono tenis" chargeScope="abono_tenis" chargeBreakdown={{ items: tennisCheckout.items }}
            label="Pagar tenis con tarjeta o Mercado Pago"
            onApproved={() => confirmDuesPayment('Pago del abono de tenis acreditado. Estamos actualizando tu cuenta.')} />
        </article>
      )}

      <section className={`glass-card pay-hist-paybox${standingPending ? '' : (duesExempt || alDia) ? ' is-ok' : ' is-debt'}`}>
        <h2>
          <Banknote size={16} />
          {standingPending
            ? 'Estado de la cuota'
            : duesExempt
              ? quota.title
              : alDia
                ? (payable > 0 ? 'Pagar cuota del mes' : 'Al día')
                : payable > 0 ? 'Pagar cuota pendiente' : 'Saldo de cuenta'}
        </h2>
        <p>
          {standingPending
            ? 'Confirmando el estado de tu cuota…'
            : duesExempt
              ? (quota.hint || 'Esta categoría no liquida cuota social.')
              : alDia
                ? (payable > 0
                  ? `Podés abonar ${formatCurrency(payable)} de la cuota ya abierta.`
                  : `No hay cuota abierta para pagar. Próximo vencimiento de cuenta ${formatDate(summary.nextAccountDue || summary.nextDue)}. Podés adelantar uno o varios meses.`)
                : payable > 0
                  ? `${lateLabel ? `${lateLabel}. ` : ''}${debtBreakdown || `Saldo a abonar: ${formatCurrency(payable)}${surcharge > 0 ? ` (cuota ${formatCurrency(quotaDue)} + recargo ${formatCurrency(surcharge)})` : ''}`}. ${dueDayLabel.charAt(0).toUpperCase()}${dueDayLabel.slice(1)}.`
                  : 'No hay cuotas abiertas habilitadas para pagar. Consultá el saldo de cuenta en administración.'}
        </p>
        {!duesExempt ? (
          <>
        {payable > 0 ? (
          <label className="form-group" style={{ display: 'block', margin: '0 0 0.85rem' }}>
            <span className="form-label">Pago a cuenta</span>
            <input
              className="form-input"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={accountInput}
              placeholder={String(Math.round(payable))}
              onChange={(event) => {
                setAccountInput(event.target.value);
                setError('');
                setMessage('');
                setNotifiedKey('');
              }}
            />
            <small style={{ display: 'block', marginTop: '0.35rem' }}>
              {accountPlan?.partial && accountPlan.touched[0]
                ? `Entra en ${duesMonthLabel(accountPlan.touched[0].dueOn)}${accountPlan.touched[0].capitalOpen > 0.009 ? `. Quedan ${formatCurrency(accountPlan.touched[0].capitalOpen)} de esa cuota.` : ' y sigue con la siguiente.'}`
                : 'Si el importe es menor, entra en la cuota más vieja y sigue con la siguiente.'}
            </small>
            {accountCharge.error ? (
              <small style={{ display: 'block', marginTop: '0.3rem' }}>{accountCharge.error}</small>
            ) : null}
          </label>
        ) : null}
        {advanceChoices.length ? (
          <div style={{ margin: '0 0 0.9rem' }}>
            <p style={{ margin: '0 0 0.35rem', fontWeight: 700 }}>Adelantar meses</p>
            <p style={{ margin: '0 0 0.55rem', fontSize: '0.85rem' }}>
              Capital entero, sin recargo. Cuando se liquide ese mes, ya queda pago.
            </p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.35rem' }}>
              {advanceChoices.map((row) => {
                const due = String(row.dueOn).slice(0, 10);
                const checked = advanceDueOns.includes(due);
                return (
                  <li key={due}>
                    <label style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', alignItems: 'center' }}>
                      <span>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setAdvanceDueOns((curr) => (
                              curr.includes(due) ? curr.filter((item) => item !== due) : [...curr, due]
                            ));
                            setError('');
                            setMessage('');
                            setNotifiedKey('');
                          }}
                        />{' '}
                        {row.label}
                      </span>
                      <b>{formatCurrency(row.capital)}</b>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
        <div className="pay-hist-mp-grid">
          {combinedCheckout ? (
            <article className="pay-hist-mp-card" aria-label="Pago conjunto de cuota y tenis">
              <h3>Pagar cuota social y tenis juntos</h3>
              <p>
                Un solo pago de <strong>{formatCurrency(combinedCheckout.amount)}</strong>.
                Cuota social: {formatCurrency(combinedCheckout.social)} ·
                Tenis: {formatCurrency(combinedCheckout.tennis)}
                {combinedCheckout.creditApplied > 0
                  ? ` · Crédito social aplicado: ${formatCurrency(combinedCheckout.creditApplied)}`
                  : ''}.
                Un comprobante con los dos conceptos.
              </p>
              <MercadoPagoCheckout
                kind="dues"
                amount={combinedCheckout.amount}
                memberNumber={profile?.memberId}
                concept={`Cuota social y abono tenis · ${duesMonthsPhrase(combinedCheckout.periods)}`}
                chargeScope="social_tenis"
                chargeBreakdown={combinedCheckout.quote}
                creditApplied={combinedCheckout.creditApplied}
                disabled={standingPending || socialQuoteUnverified}
                onApproved={() => confirmDuesPayment('Pago conjunto acreditado. Cuota social y tenis se imputaron por separado.')}
              />
            </article>
          ) : null}
          {checkoutAmount > 0 ? (
          <article className="pay-hist-mp-card">
            <h3>{combinedCheckout ? 'Pagar solo cuota social' : 'Pagar ahora'}</h3>
            <p>
              {accountPlan?.partial && !(advanceCapital > 0)
                ? `Pagás ${formatCurrency(payAmount)} a cuenta.`
                : `Pagás ${formatCurrency(checkoutAmount)}${advanceCapital > 0 ? `, con ${formatCurrency(advanceCapital)} adelantados` : ''}.`}
            </p>
            <MercadoPagoCheckout
              kind="dues"
              amount={checkoutAmount}
              schedule={checkoutSchedule}
              memberNumber={profile?.memberId}
              concept={duesChargeConcept(duesMonthsPhrase(checkoutMonths), {
                prefix: accountPlan?.partial ? 'Cuota social · Pago a cuenta' : 'Cuota social',
                empty: `Cuota social · ${profile?.name || 'socio'}`,
              })}
              disabled={standingPending || socialQuoteUnverified || checkoutAmount <= 0 || Boolean(accountCharge.error)}
              onApproved={() => confirmDuesPayment('Pago acreditado. Estamos actualizando tu cuenta.')}
            />
          </article>
          ) : null}
          <article className="pay-hist-mp-card">
            <h3>Débito cada mes</h3>
            <p>
              {subscribed
                ? `Ya estás adherido. Mercado Pago cobra la cuota el día ${dueDay}.`
                : subscriptionBackendBlockedByCombinedBalance
                  ? 'Tu cuota social está al día, pero la adhesión todavía verifica el saldo global (incluido tenis). No se puede iniciar hasta separar esa validación en el servidor.'
                  : owesBeforeSubscribe
                    ? `Para adherirte al débito tenés que estar al día. Primero regularizá la deuda${debtAmount > 0 ? ` (${formatCurrency(debtAmount)})` : ''}.`
                  : subscriptionPending
                    ? `Adhesión en curso (${subscriptionStatusLabel(openSubscription?.status)}). Solo se puede adherir una vez.`
                    : `${formatCurrency(subscribeAmount)} el día ${dueDay}. Solo si estás al día. Una adhesión por socio.`}
            </p>
            {subscribed ? (
              <p className="pay-hist-note">Adhesión activa. No hace falta volver a suscribirte.</p>
            ) : subscriptionBackendBlockedByCombinedBalance ? (
              <p className="pay-hist-note">Administración debe verificar la adhesión de cuota social separada del abono de tenis. No hace falta volver a pagar la cuota social.</p>
            ) : owesBeforeSubscribe ? (
              <p className="pay-hist-note">Pagá la deuda arriba (Mercado Pago o transferencia) y después podés adherirte.</p>
            ) : subscriptionPending ? (
              <div className="pay-hist-note" style={{ display: 'grid', gap: '0.55rem' }}>
                {subscriptionInitPoint ? (
                  <>
                    <span>
                      Ya hay una adhesión abierta. Completala en Mercado Pago
                      {openSubscription?.payer_email ? <> entrando con <strong>{openSubscription.payer_email}</strong></> : null}.
                      Con otro mail, Mercado Pago no te deja terminar.
                    </span>
                    <a className="btn btn-secondary btn-sm" href={subscriptionInitPoint} target="_blank" rel="noreferrer">
                      Continuar adhesión
                    </a>
                  </>
                ) : (
                  <span>La adhesión anterior no se pudo crear en Mercado Pago. Empezala de nuevo.</span>
                )}
                {restartingAdhesion || !subscriptionInitPoint ? (
                  <MercadoPagoCheckout
                    kind="subscription"
                    subscribe
                    restartAdhesion
                    payerEmail={openSubscription?.payer_email || profile?.contactEmail || profile?.email || ''}
                    label="Empezar la adhesión de nuevo"
                    amount={subscribeAmount}
                    memberNumber={profile?.memberId}
                    concept={`Suscripción cuota social · ${profile?.name || 'socio'}`}
                    disabled={standingPending || socialQuoteUnverified || subscribeAmount <= 0 || owesBeforeSubscribe}
                    onApproved={() => setMessage(`Adhesión lista. Mercado Pago debitará la cuota cada mes, el día ${dueDay}.`)}
                  />
                ) : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRestartingAdhesion(true)}>
                    Usar otro mail o empezar de nuevo
                  </button>
                )}
              </div>
            ) : (
              <MercadoPagoCheckout
                kind="subscription"
                subscribe
                payerEmail={profile?.contactEmail || profile?.email || ''}
                amount={subscribeAmount}
                memberNumber={profile?.memberId}
                concept={`Suscripción cuota social · ${profile?.name || 'socio'}`}
                disabled={standingPending || socialQuoteUnverified || subscribeAmount <= 0 || !canStartSubscription}
                onApproved={() => setMessage(`Adhesión lista. Mercado Pago debitará la cuota cada mes, el día ${dueDay}.`)}
              />
            )}
          </article>
        </div>
        {bank && payable > 0 ? (
          <div className="pay-hist-transfer">
            <h3>Transferencia al club</h3>
            <div className="pay-alias">
              <span className="pay-alias-label">Alias</span>
              <strong className="pay-alias-value">{bank.alias}</strong>
            </div>
            <label className="pay-hist-file">
              <Upload size={16} />
              {receiptFile?.name || 'Adjuntar comprobante (JPG, PNG o PDF)'}
              <input type="file" accept="image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf" onChange={handleReceipt} />
            </label>
            {receiptPreview ? <img src={receiptPreview} alt="Vista previa del comprobante" /> : null}
            <div className="pay-hist-payrow">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={standingPending || socialQuoteUnverified || paying || checkoutAmount <= 0 || Boolean(accountCharge.error) || notifiedKey === noticeKey}
                onClick={() => {
                  setMethod('transferencia');
                  void handleNotify();
                }}
              >
                {paying ? 'Enviando…' : notifiedKey === noticeKey ? 'Avisado' : actionLabel}
              </button>
            </div>
          </div>
        ) : null}
        <div className="pay-hist-feedback" aria-live="polite">
          {message ? <div className="pay-hist-ok">{message}</div> : null}
          {error ? <div className="pay-hist-alert is-error">{error}</div> : null}
          {!message && !error && !standingPending && !alDia ? (
            <div className="pay-hist-alert is-late">
              <AlertCircle size={16} />
              Tenés {lateLabel} de {formatCurrency(payable)}.
            </div>
          ) : null}
        </div>
          </>
        ) : null}
      </section>

      <section className="glass-card pay-hist-list-card">
        <div className="pay-hist-list-head">
          <h2>
            <Receipt size={16} /> Historial de pagos
          </h2>
          <span>{history.length} movimientos</span>
        </div>

        {loadingHistory && history.length === 0 ? (
          <div className="pay-hist-empty">
            <Wallet size={28} />
            <p>Cargando pagos…</p>
          </div>
        ) : history.length === 0 ? (
          <div className="pay-hist-empty">
            <Wallet size={28} />
            <p>Todavía no hay pagos registrados en tu cuenta.</p>
          </div>
        ) : (
          <ul className="pay-hist-list">
            {history.map((pay) => (
              <li key={pay.id} className="pay-hist-row">
                <div className="pay-hist-ico">
                  <CheckCircle2 size={16} />
                </div>
                <div className="pay-hist-main">
                  <strong>{pay.concept}</strong>
                  <span>
                    <Calendar size={12} /> {formatPaymentWhen(pay)}
                    {pay.receipt ? ` · Comp. ${pay.receipt}` : ''}
                  </span>
                </div>
                <div className="pay-hist-side">
                  <strong>{pay.amount > 0 ? formatCurrency(pay.amount) : '—'}</strong>
                  <span>{pay.methodLabel || pay.method}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                    onClick={() => { void downloadPaymentReceiptPdf({ member, payment: pay }); }}
                  >
                    <Download size={12} /> PDF
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
