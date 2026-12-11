import { memberTennisMpCheckout } from '../../domain/payments/portalCombinedCheckout';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';
import { useOptionalAuth } from '../../context/AuthContext';
import { canBackdateDuesPayment, canManageFrozenDuesAgreement } from '../../domain/auth/roles';
import { X, Banknote, Landmark, QrCode, CreditCard, Upload, Copy, Check, Split, WalletCards, Wallet, ChevronDown } from 'lucide-react';
import ModalDialog from '../ModalDialog';
import MemberDuesCorrectionModal from './MemberDuesCorrectionModal';
import MercadoPagoCheckout from '../MercadoPagoCheckout';
import {
  CLUB_BANK_ACCOUNTS,
  journalAccountForPayment,
} from '../../domain/members/clubBanks';
import {
  advanceSocialPeriodChoices,
  toggleAdvanceMonthSelection,
  collectionPeriodChoices,
  collectionTennisPreview,
  collectionTennisPeriodChoices,
  duesPeriodChargeLines,
  formatShortDate,
  isDuesExemptMember,
  memberHasSeparableAddOn,
  tennisBalanceForReview,
} from '../../domain/members/dues';
import {
  appRequestMatchesExigibleCapital,
  feeLedgerPendingCapital,
} from '../../domain/members/duesCollectObligations';
import { accessinHistoryForMember } from '../../domain/accounting/accessinMemberHistory';
import { duesMonthsPhrase } from '../../domain/members/duesImputations';
import { appNoticeCollectMatch } from '../../domain/members/duesPaymentRequestPeriods';
import { parseAppPaymentAmountLabel } from '../../domain/members/appPaymentRequests';
import {
  assertMixedPosMoraAllocation,
  accountPaymentPlan,
  assertDuesCollectionAuthorized,
  collectionDiscount,
  collectionPreview,
  duesCollectionDate,
  duesCollectionGate,
  duesMethodNeedsReceipt,
  duesMethodSkipsSurcharge,
  duesMethodUsesBank,
  duesReceiptRequiredMessage,
  isCardPosDuesMethod,
  isManualDuesReceipt,
  isOnAccountDuesMethod,
  manualDuesReceiptLabel,
  MIXED_DUES_METHODS,
  resolveCardFinancingForPos,
  suggestMixCapitalSurchargeAllocation,
} from '../../domain/members/memberPayments';
import { todayISODateAR } from '../../lib/arDate';
import { billingAccountMember, memberNumberOf } from '../../domain/members/households';
import { activePaymentPlans, paymentPlanIsInterestFree } from '../../domain/system/paymentPlans';
import { computePosFinancing, posAmountsAfterDiscount, resolvePosVoucherAmount } from '../../domain/members/posFinancing';
import { signedDuesReceiptUrl, uploadDuesReceipt } from '../../data/storage';
import { fileFromStoredReceipt, parseDuesReceipt } from '../../data/parseDuesReceipt';
import { matchReceiptToDuesMonths } from '../../domain/members/receiptDuesMatch';
import { money } from '../../domain/money';
import { isSupabaseConfigured } from '../../lib/supabase';
import * as repos from '../../data/repos';
import { FROZEN_DUES_NOTICE } from '../../domain/members/frozenDuesAgreement';
import { useFamilyReinstatementPlan } from '../../hooks/useFamilyReinstatementPlan';
import { ordinaryDuesMember } from '../../domain/members/familyReinstatementPlan';

const METHODS = [
  { id: 'efectivo', label: 'Efectivo', icon: Banknote, hint: 'Caja general' },
  { id: 'a_cuenta', label: 'A cuenta', icon: Wallet, hint: 'Parcial · queda a favor si sobra' },
  { id: 'transferencia', label: 'Transfer.', icon: Landmark, hint: 'Banco del club + comprobante' },
  { id: 'tarjeta', label: 'Pago POS', icon: CreditCard, hint: 'Terminal + voucher' },
  { id: 'debito', label: 'Débito', icon: WalletCards, hint: 'Sin recargo · con comprobante' },
  { id: 'mixto', label: 'Mixto', icon: Split, hint: 'Efectivo + transferencia + POS' },
  { id: 'mercadopago', label: 'MP', icon: QrCode, hint: 'QR de mostrador' },
];

const MIX_METHOD_OPTIONS = MIXED_DUES_METHODS.map((id) => ({
  id,
  label: id === 'efectivo' ? 'Efectivo' : id === 'transferencia' ? 'Transferencia' : 'Pago POS',
}));

function ledgerRowDetail(row, formatCurrency, skipSurcharge) {
  if (row?.frozenHistorical) {
    const bits = [`Cuota original ${formatCurrency(row.originalCapital || row.capital)}`];
    if (Math.abs(Number(row.originalCapital) - Number(row.capital)) > 0.009) {
      bits.push(`Saldo ${formatCurrency(row.capital)}`);
    }
    bits.push('Sin recargo', 'Sin actualización');
    return bits.join(' · ');
  }
  if (!row?.fromFeeLedger) return '';
  const bits = [`Exigible ${formatCurrency(row.capital)}`];
  if (Number(row.originalCapital) > 0.009 && Math.abs(Number(row.originalCapital) - Number(row.capital)) > 0.009) {
    bits.unshift(`Capital original ${formatCurrency(row.originalCapital)}`);
  }
  if (Number(row.applied) > 0.009) bits.push(`Ya aplicado ${formatCurrency(row.applied)}`);
  if (Number(row.surcharge) > 0.009) {
    bits.push(skipSurcharge ? 'Sin recargo' : `Recargo ${formatCurrency(row.surcharge)}`);
  }
  return bits.join(' · ');
}

function periodChargePhrase(member, row, formatCurrency, { skipSurcharge = false, tennisOnly = false } = {}) {
  const rowTennis = tennisOnly || row?.rowScope === 'tenis';
  const lines = duesPeriodChargeLines(member, row, {
    skipSurcharge: skipSurcharge || rowTennis,
    chargeScope: rowTennis ? 'addon' : (row?.rowScope === 'social' ? 'social' : row?.chargeScope),
  });
  const phrase = lines.map((line) => `${line.label} ${formatCurrency(line.amount)}`).join(' · ');
  if (!rowTennis && skipSurcharge && money(row?.surcharge) > 0.009) {
    return phrase ? `${phrase} · sin recargo` : 'sin recargo';
  }
  return phrase;
}

function emptyMixLine(method = 'efectivo', amount = '') {
  return {
    key: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    amount,
    capitalAmount: '',
    surchargeAmount: '',
    bankId: CLUB_BANK_ACCOUNTS[0]?.id || '',
    planId: '',
    financingPercent: '',
    financingFixed: '',
    confirmedPosTotal: null,
    receiptMode: 'file',
    receiptFile: null,
    receiptName: '',
    receiptPreview: '',
    receiptParse: null,
    reading: false,
  };
}

function mixLineCapital(row) {
  if (row?.capitalAmount !== '' && row?.capitalAmount != null) return money(row.capitalAmount);
  return null;
}

function mixLineSurcharge(row) {
  if (row?.surchargeAmount !== '' && row?.surchargeAmount != null) return money(row.surchargeAmount);
  return null;
}

function posFinancingPreviewResult(options) {
  try {
    return { financing: computePosFinancing(options), error: '' };
  } catch (err) {
    return { financing: null, error: err?.message || 'Revisá los importes de financiación POS.' };
  }
}

function mixedPosPreview(line, plans, cash) {
  const plan = plans.find((row) => row.id === (line.planId || plans[0]?.id)) || null;
  const financingBase = mixLineCapital(line) ?? (Number(line.amount) || 0);
  const surchargeOnCard = mixLineSurcharge(line) ?? 0;
  const result = posFinancingPreviewResult({
    financingBase,
    surchargeAmount: surchargeOnCard,
    plan,
    percent: line.financingPercent === '' ? null : line.financingPercent,
    fixedAmount: line.financingFixed === '' ? null : line.financingFixed,
  });
  return {
    ...result,
    plan,
    financingBase,
    surchargeOnCard,
    // La confirmación corresponde a este tramo y a las condiciones que se ven.
    confirmationKey: result.financing ? JSON.stringify([
      cash, line.method, line.amount, line.capitalAmount, line.surchargeAmount,
      line.planId, line.financingPercent, line.financingFixed, result.financing,
    ]) : null,
  };
}

function blankManualReceipt({ amount, bankOrCard, payerName, method }) {
  return {
    amount: Number(amount) > 0 ? Number(amount) : null,
    date: todayISODateAR(),
    time: null,
    method: method || null,
    bankOrCard: bankOrCard || null,
    reference: '',
    payerName: payerName || null,
    notes: null,
    confidence: null,
    source: 'manual',
  };
}

function CopyBtn({ value }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setOk(true);
          setTimeout(() => setOk(false), 1500);
        } catch {
          /* ignore */
        }
      }}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0.2rem 0.45rem' }}
      title="Copiar"
      aria-label="Copiar al portapapeles"
    >
      {ok ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      {ok ? 'OK' : 'Copiar'}
    </button>
  );
}

function ReceiptParsePanel({
  parse,
  reading,
  amount,
  formatCurrency,
  paymentTolerance = 1000,
  monthNote = '',
  onChange,
}) {
  if (reading) {
    return (
      <p style={{ margin: '0.5rem 0 0', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
        Gemini está leyendo el comprobante…
      </p>
    );
  }
  if (!parse) return null;
  const parsedAmount = parse.amount != null ? Number(parse.amount) : null;
  const mismatch = parsedAmount != null
    && Number.isFinite(parsedAmount)
    && Math.abs(parsedAmount - Number(amount || 0)) > Number(paymentTolerance || 0);
  return (
    <div style={{
      marginTop: 10,
      padding: '0.75rem 0.85rem',
      borderRadius: 10,
      border: mismatch
        ? '1px solid color-mix(in srgb, var(--primary-gold) 55%, var(--border-glass))'
        : '1px solid var(--border-glass)',
      background: 'rgba(255,255,255,0.02)',
      display: 'flex',
      flexDirection: 'column',
      gap: '0.55rem',
    }}>
      <div style={{ fontSize: '0.72rem', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
        Desglose del comprobante
      </div>
      {monthNote ? (
        <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.35 }}>
          {monthNote}
        </p>
      ) : null}
      {mismatch ? (
        <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-gold)', lineHeight: 1.35 }}>
          {parsedAmount > Number(amount || 0) + 0.01 ? (
            <>
              Cupón / voucher {formatCurrency(parsedAmount)}. A la deuda del club se imputa{' '}
              <strong style={{ color: 'var(--emerald-accent)' }}>{formatCurrency(amount)}</strong>
              {' '}(DATA/POS: la diferencia la financia el socio). Queda en el recibo como cupón.
            </>
          ) : (
            <>
              El comprobante muestra {formatCurrency(parsedAmount)}. Se registra el cobro por{' '}
              <strong style={{ color: 'var(--emerald-accent)' }}>{formatCurrency(amount)}</strong>
              {' '}(meses marcados). Podés seguir: no hace falta que coincidan.
            </>
          )}
        </p>
      ) : null}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
        <label className="form-group" style={{ margin: 0 }}>
          <span className="form-label">Importe</span>
          <input
            className="form-input"
            type="number"
            step="0.01"
            value={parse.amount ?? ''}
            onChange={(e) => onChange({
              ...parse,
              amount: e.target.value === '' ? null : Number(e.target.value),
            })}
          />
        </label>
        <label className="form-group" style={{ margin: 0 }}>
          <span className="form-label">Fecha</span>
          <input
            className="form-input"
            type="date"
            value={parse.date || ''}
            onChange={(e) => onChange({ ...parse, date: e.target.value || null })}
          />
        </label>
        <label className="form-group" style={{ margin: 0 }}>
          <span className="form-label">Banco / tarjeta</span>
          <input
            className="form-input"
            value={parse.bankOrCard || ''}
            onChange={(e) => onChange({ ...parse, bankOrCard: e.target.value || null })}
          />
        </label>
        <label className="form-group" style={{ margin: 0 }}>
          <span className="form-label">{parse.source === 'manual' ? 'Referencia *' : 'Referencia'}</span>
          <input
            className="form-input"
            value={parse.reference || ''}
            onChange={(e) => onChange({ ...parse, reference: e.target.value || null })}
            placeholder={parse.source === 'manual' ? 'Nº de operación' : undefined}
          />
        </label>
        {parse.source === 'manual' ? (
          <label className="form-group" style={{ margin: 0 }}>
            <span className="form-label">Titular</span>
            <input
              className="form-input"
              value={parse.payerName || ''}
              onChange={(e) => onChange({ ...parse, payerName: e.target.value || null })}
            />
          </label>
        ) : null}
      </div>
      {parse.source !== 'manual' && parse.payerName ? (
        <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
          Titular en el comprobante: {parse.payerName}
        </p>
      ) : null}
    </div>
  );
}

function ReceiptModeSwitch({ mode, onChange }) {
  const options = [
    { id: 'file', label: 'Adjuntar', hint: 'Imagen o PDF' },
    { id: 'manual', label: 'A mano', hint: 'Sin archivo' },
  ];
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
      {options.map((opt) => {
        const active = mode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            style={{
              padding: '0.5rem 0.4rem',
              borderRadius: 10,
              border: active ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
              background: active ? 'rgba(var(--primary-gold-rgb),0.12)' : 'rgba(255,255,255,0.02)',
              color: active ? 'var(--text-gold)' : 'var(--text-secondary)',
              cursor: 'pointer',
              fontFamily: 'inherit',
            }}
          >
            <div style={{ fontSize: '0.8rem', fontWeight: 700 }}>{opt.label}</div>
            <div style={{ fontSize: '0.68rem', marginTop: 2, opacity: 0.8 }}>{opt.hint}</div>
          </button>
        );
      })}
    </div>
  );
}

/** Modal de cobro de cuota: efectivo, transferencia, tarjeta o Mercado Pago (QR). */
export default function CollectDuesModal({
  member,
  members = [],
  formatCurrency,
  onClose,
  onConfirm,
  paymentPlans = [],
  paymentTolerance = 1000,
  /** Prefill desde una solicitud de pago de la app (transferencia / débito / tarjeta). */
  initialMethod = null,
  initialBankId = null,
  seedReceipt = null,
  sourceNotice = '',
  /** Importe declarado en la solicitud de la app (para alinear social+tenis). */
  seedRequestAmount = null,
  /** Períodos de la solicitud (nunca next_due_date de ficha). */
  seedPeriodDueOns = null,
  onPeriodAdjustments = null,
  /** `abono_tenis`: cobra el abono aparte de la cuota social (sin 10 %). */
  chargeScope = null,
  /** Monto mensual de tenis (fila del padrón); si falta, se usa el de la cuenta. */
  tennisMonthlyAmount = null,
  /** Alta todavía no está en el padrón: no se pisa el borrador con la base. */
  previewAlta = false,
  /** Mercado Pago necesita la ficha creada antes del QR. */
  onPrepareAccount = null,
}) {
  const auth = useOptionalAuth();
  const canDropMonth = ['admin', 'superadmin'].includes(String(auth?.role || '').toLowerCase());
  const canCorrectDebt = isSupabaseConfigured && canManageFrozenDuesAgreement(auth);
  const canBackdate = canBackdateDuesPayment(auth);
  const [paidOn, setPaidOn] = useState(() => todayISODateAR());
  const [paidAtReason, setPaidAtReason] = useState('');
  const [deliverReceipt, setDeliverReceipt] = useState(true);
  const collectionDate = useMemo(() => {
    try {
      return duesCollectionDate(paidOn);
    } catch {
      return new Date();
    }
  }, [paidOn]);
  const forcedTennis = String(chargeScope || '').trim().toLowerCase() === 'abono_tenis';
  const forcedSocial = ['social', 'cuota', 'quota'].includes(String(chargeScope || '').trim().toLowerCase());
  const memberRevision = useMemberDataRevision(member);
  const billingMember = forcedTennis ? member : (billingAccountMember(member, members) || member);
  const accountRevision = useMemberDataRevision(billingMember);
  const [liveMember, setLiveMember] = useState(member);
  const [liveAccount, setLiveAccount] = useState(null);
  const [hydrating, setHydrating] = useState(Boolean(isSupabaseConfigured && member));
  const [agreementError, setAgreementError] = useState('');
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [periodAdjustments, setPeriodAdjustments] = useState(null);
  const [correctionDraft, setCorrectionDraft] = useState(null);
  const [includeSocial, setIncludeSocial] = useState(!forcedTennis);
  const [includeTennis, setIncludeTennis] = useState(forcedTennis);
  const [seededAttachment, setSeededAttachment] = useState(() => (
    seedReceipt?.path || seedReceipt?.dataUrl ? seedReceipt : null
  ));
  const [seedPreviewUrl, setSeedPreviewUrl] = useState(() => seedReceipt?.dataUrl || '');

  useEffect(() => {
    if (!member || !isSupabaseConfigured || previewAlta) {
      setLiveMember(member);
      setLiveAccount(null);
      setHydrating(false);
      return undefined;
    }
    let cancelled = false;
    setHydrating(true);
    (async () => {
      try {
        const dbId = member?.id;
        const number = memberNumberOf(member) || member?.memberId;
        let full = null;
        if (dbId && typeof repos.getMember === 'function') {
          full = await repos.getMember(dbId, { withPayments: true });
        }
        if (!full && number && typeof repos.getMemberByNumber === 'function') {
          full = await repos.getMemberByNumber(number, { withPayments: true });
        }
        const selected = full || member;
        let account = forcedTennis ? selected : (billingAccountMember(selected, members) || selected);
        if (account.id && 'getMemberFinancialSnapshot' in repos && typeof repos.getMemberFinancialSnapshot === 'function') {
          const snapshot = await repos.getMemberFinancialSnapshot(account.id);
          if (!snapshot?.id) throw new Error('No se pudo leer la cuenta actual del socio.');
          if (!cancelled) {
            setAgreementError('');
            setPeriodAdjustments(snapshot.duesPeriodAdjustments || []);
            setLiveMember(account.id === selected.id ? snapshot : selected);
            setLiveAccount(snapshot);
          }
          return;
        }
        if (account.id && account.id !== selected.id && typeof repos.getMember === 'function') {
          account = await repos.getMember(account.id, { withPayments: true });
          if (!account) throw new Error('No se encontró la ficha del titular.');
        }
        const accountId = account.id;
        const accountNumber = memberNumberOf(account) || account.memberId;
        const [ledgerLines, settledSocialDueOns, agreement, duesPaymentPlan, adjustments] = await Promise.all([
          accountNumber && typeof repos.listFeeLedgerLinesByMemberNumber === 'function'
            ? repos.listFeeLedgerLinesByMemberNumber(accountNumber) : Promise.resolve(undefined),
          accountId && typeof repos.listSettledSocialDueOns === 'function'
            ? repos.listSettledSocialDueOns(accountId) : Promise.resolve(undefined),
          accountId && typeof repos.listFrozenDuesAgreement === 'function'
            ? repos.listFrozenDuesAgreement(accountId) : Promise.resolve(undefined),
          accountId && typeof repos.listMemberPaymentPlan === 'function'
            ? repos.listMemberPaymentPlan(accountId) : Promise.resolve(undefined),
          accountId && typeof repos.listDuesPeriodAdjustments === 'function'
            ? repos.listDuesPeriodAdjustments(accountId) : Promise.resolve(undefined),
        ]);
        if (!cancelled) {
          setAgreementError('');
          setPeriodAdjustments(Array.isArray(adjustments) ? adjustments : null);
          setLiveMember(selected);
          setLiveAccount({
            ...account,
            ...(Array.isArray(ledgerLines) ? { feeLedgerLines: ledgerLines } : {}),
            ...(Array.isArray(settledSocialDueOns) ? { settledSocialDueOns } : {}),
            ...(agreement !== undefined ? {
              frozenDuesAgreement: agreement || null,
              meta: { ...(account.meta || {}), frozenDuesAgreement: agreement || null },
            } : {}),
            ...(duesPaymentPlan !== undefined ? { duesPaymentPlan: duesPaymentPlan || null } : {}),
          });
        }
      } catch (error) {
        if (!cancelled) setAgreementError(error?.message || 'No se pudo actualizar la cuenta.');
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();
    return () => { cancelled = true; };
  }, [member?.id, member?.memberId, member?.updatedAt, memberRevision,
    billingMember?.id, billingMember?.updatedAt, accountRevision, previewAlta, refreshAttempt, forcedTennis]);

  const accountRaw = liveAccount || (forcedTennis ? liveMember : billingAccountMember(liveMember, members)) || liveMember;
  const familyPlanState = useFamilyReinstatementPlan(accountRaw, { enabled: !previewAlta });
  const accountDbId = accountRaw?.id || null;
  const accountBase = useMemo(() => {
    if (!accountRaw) return accountRaw;
    const list = periodAdjustments ?? accountRaw.duesPeriodAdjustments;
    return {
      ...accountRaw,
      ...(Array.isArray(list) ? { duesPeriodAdjustments: list } : {}),
      familyReinstatementPlan: familyPlanState.plan,
    };
  }, [accountRaw, periodAdjustments, familyPlanState.plan]);
  const historyMemberKey = `${accountBase?.memberNumber || ''}|${accountBase?.memberId || ''}`;
  const providedHistory = accountBase?.accessinHistory;
  const accessinHistory = useMemo(
    () => accessinHistoryForMember({
      memberNumber: historyMemberKey.split('|')[0],
      memberId: historyMemberKey.split('|')[1],
      accessinHistory: providedHistory,
    }),
    [historyMemberKey, providedHistory],
  );
  const account = useMemo(() => {
    const withHistory = !accessinHistory.length || accountBase?.accessinHistory === accessinHistory
      ? accountBase : { ...accountBase, accessinHistory };
    return ordinaryDuesMember(withHistory);
  }, [accountBase, accessinHistory]);
  // Los meses del recibo salen de estos libros; el registro debe validar con los mismos
  // (quien abre el modal cobra con la ficha del padrón, que no los trae).
  const collectionBooks = {
    ...(Array.isArray(accountBase?.feeLedgerLines)
      ? { feeLedgerLines: accountBase.feeLedgerLines } : {}),
    ...(Array.isArray(accountBase?.settledSocialDueOns)
      ? { settledSocialDueOns: accountBase.settledSocialDueOns } : {}),
    ...(accountBase && Object.hasOwn(accountBase, 'frozenDuesAgreement')
      ? { frozenDuesAgreement: accountBase.frozenDuesAgreement } : {}),
  };
  const hasTennis = memberHasSeparableAddOn(account)
    || feeLedgerPendingCapital(account, { chargeScope: 'abono_tenis' }) > 0.009;
  const separable = !forcedTennis && !forcedSocial && !hydrating && hasTennis;
  const tennisQuote = useMemo(() => memberTennisMpCheckout(account), [account]);
  // Un cargo fechado del auxiliar identifica al dueño y al mes aun si falta
  // la categoría en su ficha. La falta de categoría no oculta esa obligación.
  const tennisReview = hydrating || tennisQuote ? 0 : tennisBalanceForReview(account);
  const tennisOnly = forcedTennis || (separable && includeTennis && !includeSocial)
    || (!forcedSocial && !hydrating && isDuesExemptMember(account) && Boolean(tennisQuote));
  const socialOnly = forcedSocial || (!tennisOnly && tennisReview > 0)
    || (separable && includeSocial && !includeTennis);
  const duesExempt = !tennisOnly && isDuesExemptMember(account);

  const scopeSeedRef = useRef('');
  useEffect(() => {
    if (forcedTennis) {
      setIncludeSocial(false);
      setIncludeTennis(true);
      return;
    }
    if (forcedSocial) {
      setIncludeSocial(true);
      setIncludeTennis(false);
      return;
    }
    if (hydrating || !hasTennis) return;
    const seedKey = `${account?.id || account?.memberId}|${forcedTennis}|${forcedSocial}|${seedRequestAmount || ''}`;
    if (scopeSeedRef.current === seedKey) return;
    scopeSeedRef.current = seedKey;
    const asked = seedRequestAmount != null && seedRequestAmount !== ''
      ? Number(seedRequestAmount) || parseAppPaymentAmountLabel(seedRequestAmount)
      : null;
    const tennisPending = feeLedgerPendingCapital(account, { chargeScope: 'abono_tenis' });
    // Si la app mandó el total capital (cuota+tenis), marcar ambos. Si no, cuota sola.
    if (
      asked != null
      && tennisPending > 0.01
      && appRequestMatchesExigibleCapital(account, asked)
    ) {
      // El comprobante de la app puede incluir cuota y tenis en una sola operación.
      setIncludeSocial(true);
      setIncludeTennis(true);
      return;
    }
    setIncludeSocial(true);
    setIncludeTennis(true);
  }, [
    forcedTennis,
    forcedSocial,
    hasTennis,
    hydrating,
    seedRequestAmount,
    account?.memberId,
    account?.cuotaCategories,
    account?.tier,
    account?.outstandingBalance,
    account?.feeLedgerLines,
    account?.meta?.feeLedgerAdminPartialReconcile,
  ]);

  const periodChoices = useMemo(() => {
    if (hydrating || (!tennisOnly && !familyPlanState.ready)) return [];
    const tag = (rows, scope, suffix) => (rows || []).map((row) => ({
      ...row,
      selectKey: `${scope}:${String(row.dueOn).slice(0, 10)}`,
      displayLabel: suffix ? `${row.label} · ${suffix}` : row.label,
      rowScope: scope,
    }));
    if (tennisOnly) {
      return tag(collectionTennisPeriodChoices(account, collectionDate, {
        monthlyAmount: tennisMonthlyAmount,
      }), 'tenis', separable ? 'Abono tenis' : '');
    }
    if (duesExempt) return [];
    const advance = tag(advanceSocialPeriodChoices(account, collectionDate), 'social', 'Adelanto');
    if (separable) {
      return [
        ...tag(collectionPeriodChoices(account, collectionDate, { chargeScope: 'social', documentedOnly: isSupabaseConfigured }), 'social', 'Cuota social'),
        ...advance,
        ...tag(collectionTennisPeriodChoices(account, collectionDate, {
          monthlyAmount: tennisMonthlyAmount,
        }), 'tenis', 'Abono tenis'),
      ];
    }
    if (socialOnly) {
      return [
        ...tag(
          collectionPeriodChoices(account, collectionDate, { chargeScope: 'social', documentedOnly: isSupabaseConfigured }),
          'social',
          separable ? 'Cuota social' : '',
        ),
        ...advance,
      ];
    }
    return [
      ...tag(collectionPeriodChoices(account, collectionDate, { chargeScope: 'social', documentedOnly: isSupabaseConfigured }), 'social', ''),
      ...advance,
    ];
  }, [
    collectionDate,
    tennisOnly,
    socialOnly,
    separable,
    includeSocial,
    includeTennis,
    tennisMonthlyAmount,
    duesExempt,
    hydrating,
    familyPlanState.ready,
    familyPlanState.plan,
    account?.memberId,
    account?.outstandingBalance,
    account?.unpaidCapital,
    account?.duesMonthCapital,
    account?.nextDueDate,
    account?.lastPaymentDate,
    account?.tier,
    account?.cuotaCategories,
    account?.paymentHistory,
    account?.duesOpenPeriods,
    account?.settledSocialDueOns,
    account?.duesCoveredThrough,
    account?.meta?.duesCoveredThrough,
    account?.prepaidSocialDueOns,
    account?.meta?.prepaidSocialDueOns,
    account?.duesFreeThrough,
    account?.meta?.duesFreeThrough,
    account?.feeLedgerLines,
    account?.accessinHistory,
    account?.meta?.feeLedgerAdminReconcile,
    account?.meta?.feeLedgerAdminPartialReconcile,
    account?.duesPeriodAdjustments,
    account?.duesPaymentPlan,
    account?.frozenDuesAgreement,
  ]);
  const collectionHeldRows = periodChoices.filter(row => row.reinstatementCollectionHold);
  const choiceKey = periodChoices.filter(row => !row.reinstatementCollectionHold).map((row) => row.selectKey || row.dueOn).join('|');
  // Por defecto incluir los conceptos elegibles en un solo recibo.
  const owedSocialChoiceKey = periodChoices
    .filter((row) => !row.reinstatementCollectionHold && row.kind !== 'advance' && row.rowScope !== 'tenis')
    .map((row) => row.selectKey || row.dueOn).join('|');
  const owedTennisChoiceKey = periodChoices
    .filter((row) => row.kind !== 'advance' && row.rowScope === 'tenis')
    .map((row) => row.selectKey || row.dueOn).join('|');
  const owedChoiceKey = [owedSocialChoiceKey, owedTennisChoiceKey].filter(Boolean).join('|');
  const [selectedDueOns, setSelectedDueOns] = useState([]);
  const selectionSeedRef = useRef('');
  const [method, setMethod] = useState(() => {
    const seed = String(initialMethod || '').toLowerCase();
    if (seed === 'transferencia' || seed === 'debito' || seed === 'tarjeta' || seed === 'pos' || seed === 'efectivo') {
      return seed === 'pos' ? 'tarjeta' : seed;
    }
    return 'efectivo';
  });
  const [onAccountInput, setOnAccountInput] = useState('');
  const [mixedAmountInput, setMixedAmountInput] = useState(null);
  useEffect(() => {
    if (method === 'mercadopago') {
      setPaidOn(todayISODateAR());
      setPaidAtReason('');
    }
  }, [method]);
  const seedPeriodKey = (Array.isArray(seedPeriodDueOns) ? seedPeriodDueOns : [])
    .map((value) => String(value || '').slice(0, 10))
    .filter(Boolean)
    .join('|');
  useEffect(() => {
    if (hydrating || (!tennisOnly && !familyPlanState.ready)) return;
    const selectionKey = `${account?.id || account?.memberId}|${seedPeriodKey}`;
    if (selectionSeedRef.current === selectionKey) {
      const eligible = new Set(choiceKey ? choiceKey.split('|') : []);
      setSelectedDueOns(current => current.filter(key => eligible.has(key)));
      return;
    }
    selectionSeedRef.current = selectionKey;
    const seedDue = new Set(seedPeriodKey ? seedPeriodKey.split('|') : []);
    if (seedDue.size) {
      const matched = choiceKey.split('|').filter((key) => {
        const due = String(key).includes(':') ? String(key).slice(String(key).indexOf(':') + 1) : key;
        return seedDue.has(due.slice(0, 10));
      });
      // Cuando la solicitud incluye ambos conceptos, seleccionar ambos
      // con sus etiquetas de categoría para una imputación contable separada.
      setSelectedDueOns(matched);
      return;
    }
    setSelectedDueOns(owedChoiceKey ? owedChoiceKey.split('|') : []);
  }, [choiceKey, owedChoiceKey, seedPeriodKey, account?.id, account?.memberId,
    hydrating, tennisOnly, familyPlanState.ready]);

  useEffect(() => {
    const seed = String(initialMethod || '').toLowerCase();
    if (seed === 'transferencia' || seed === 'debito' || seed === 'tarjeta' || seed === 'pos' || seed === 'efectivo') {
      setMethod(seed === 'pos' ? 'tarjeta' : seed);
    }
  }, [initialMethod, member?.memberId]);

  const noticeMatch = useMemo(
    () => appNoticeCollectMatch({
      amount: seedRequestAmount,
      periodDueOns: seedPeriodKey ? seedPeriodKey.split('|') : [],
      choices: periodChoices.filter(row => !row.reinstatementCollectionHold),
    }),
    [seedRequestAmount, seedPeriodKey, periodChoices],
  );
  const noticeBlocked = Boolean(noticeMatch && !noticeMatch.ok);
  const isOnAccount = isOnAccountDuesMethod(method);
  const skipSurcharge = tennisOnly || duesMethodSkipsSurcharge(method);
  const selectedRows = useMemo(() => {
    const eligible = periodChoices.filter(row => !row.reinstatementCollectionHold);
    if (noticeBlocked) {
      const wanted = new Set(seedPeriodKey ? seedPeriodKey.split('|') : []);
      return eligible.filter((row) => (
        row.kind !== 'advance' && wanted.has(String(row.dueOn || '').slice(0, 10))
      ));
    }
    return eligible.filter((row) => selectedDueOns.includes(row.selectKey || String(row.dueOn).slice(0, 10)));
  }, [periodChoices, selectedDueOns, noticeBlocked, seedPeriodKey]);
  const selectedSocialDueOns = useMemo(
    () => selectedRows
      .filter((row) => row.rowScope !== 'tenis')
      .map((row) => String(row.dueOn).slice(0, 10)),
    [selectedRows],
  );
  const selectedTennisDueOns = useMemo(
    () => selectedRows
      .filter((row) => row.rowScope === 'tenis')
      .map((row) => String(row.dueOn).slice(0, 10)),
    [selectedRows],
  );
  const selectedTennisOnly = selectedTennisDueOns.length > 0 && selectedSocialDueOns.length === 0;
  const unverifiedTennis = selectedTennisOnly && selectedRows.some((row) =>
    !tennisQuote?.items.some((item) => item.dueOn === row.dueOn && item.capital >= row.capital));
  const mpScope = selectedTennisOnly ? 'abono_tenis'
    : selectedTennisDueOns.length && selectedSocialDueOns.length ? 'social_tenis' : 'cuota_social';
  const split = useMemo(() => {
    if (!selectedRows.length && periodChoices.some(row => row.kind !== 'advance')) {
      return { quota: 0, surcharge: 0, gross: 0, creditApplied: 0, cash: 0, leftover: 0,
        periods: [], choices: periodChoices, clear: false };
    }
    if (separable && (selectedSocialDueOns.length || selectedTennisDueOns.length)) {
      const socialPrev = selectedSocialDueOns.length
        ? collectionPreview(account, collectionDate, {
          periodDueOns: selectedSocialDueOns,
          skipSurcharge,
          chargeScope: 'social',
        })
        : { quota: 0, surcharge: 0, gross: 0, creditApplied: 0, cash: 0, leftover: 0, periods: [], clear: true };
      const tennisPrev = selectedTennisDueOns.length
        ? collectionTennisPreview(account, collectionDate, {
          periodDueOns: selectedTennisDueOns,
          monthlyAmount: tennisMonthlyAmount,
        })
        : { quota: 0, surcharge: 0, gross: 0, creditApplied: 0, cash: 0, leftover: 0, periods: [], clear: true };
      const quota = money((socialPrev.quota || 0) + (tennisPrev.quota || 0));
      const surcharge = money(socialPrev.surcharge || 0);
      const creditApplied = money(socialPrev.creditApplied || 0);
      const cashDue = money((socialPrev.cash || 0) + (tennisPrev.cash || 0));
      return {
        quota,
        surcharge,
        gross: money(quota + surcharge),
        creditApplied,
        cash: cashDue,
        leftover: money(socialPrev.leftover || 0),
        periods: [...(socialPrev.periods || []), ...(tennisPrev.periods || [])],
        choices: periodChoices,
        clear: !selectedRows.length,
        skipSurcharge: Boolean(skipSurcharge),
      };
    }
    if (tennisOnly) {
      return collectionTennisPreview(account, collectionDate, {
        periodDueOns: selectedTennisDueOns.length ? selectedTennisDueOns : selectedSocialDueOns,
        monthlyAmount: tennisMonthlyAmount,
      });
    }
    if (duesExempt) {
      return { quota: 0, surcharge: 0, gross: 0, creditApplied: 0, cash: 0, leftover: 0, periods: [], choices: [] };
    }
    return collectionPreview(account, collectionDate, {
      periodDueOns: selectedSocialDueOns,
      skipSurcharge,
      chargeScope: 'social',
    });
  }, [
    collectionDate,
    separable,
    includeSocial,
    includeTennis,
    tennisOnly,
    socialOnly,
    tennisMonthlyAmount,
    duesExempt,
    account,
    selectedSocialDueOns,
    selectedTennisDueOns,
    selectedRows,
    periodChoices,
    skipSurcharge,
  ]);
  const conceptChips = useMemo(() => {
    const totals = new Map();
    for (const row of selectedRows) {
      const rowTennis = tennisOnly || row.rowScope === 'tenis';
      for (const line of duesPeriodChargeLines(account, row, {
        skipSurcharge: skipSurcharge || rowTennis,
        chargeScope: rowTennis ? 'addon' : (row.rowScope === 'social' ? 'social' : row.chargeScope),
      })) {
        const prev = totals.get(line.key);
        totals.set(line.key, {
          key: line.key,
          label: line.label,
          amount: money((prev?.amount || 0) + line.amount),
        });
      }
    }
    return [...totals.values()];
  }, [selectedRows, account, skipSurcharge, tennisOnly]);
  const quotedAmount = (!tennisOnly && (duesExempt || !familyPlanState.ready)) || hydrating ? 0 : split.cash;
  const acceptsMixedAmount = method === 'mixto' && selectedTennisDueOns.length === 0;
  const mixedEnteredAmount = mixedAmountInput == null ? quotedAmount : money(mixedAmountInput);
  const onAccountAmount = money(onAccountInput === '' ? 0 : onAccountInput);
  const amount = isOnAccount ? onAccountAmount : (acceptsMixedAmount ? mixedEnteredAmount : quotedAmount);
  const chargingAdvance = !tennisOnly && selectedRows.some((row) => row.kind === 'advance');
  const gate = useMemo(() => duesCollectionGate(account, {
    cashDesk: true,
    paidOn: collectionDate,
    amount,
    chargeScope: tennisOnly || selectedTennisOnly ? 'abono_tenis' : 'social',
    skipSurcharge: tennisOnly || selectedTennisOnly || duesMethodSkipsSurcharge(method),
    adelanto: chargingAdvance,
  }), [
    account,
    collectionDate,
    amount,
    tennisOnly,
    selectedTennisOnly,
    method,
    chargingAdvance,
  ]);
  const collectionBlocked = Boolean(gate.blocked) || Boolean(agreementError)
    || (!tennisOnly && !selectedTennisOnly && !familyPlanState.ready)
    || (collectionHeldRows.length > 0 && !selectedRows.length);
  const [discountInput, setDiscountInput] = useState('');
  const [discountDetail, setDiscountDetail] = useState('');
  useEffect(() => {
    const cut = Number(account?.meta?.reactivateDiscount || account?.reactivateDiscount);
    const note = String(account?.meta?.reactivateDiscountDetail || account?.reactivateDiscountDetail || '').trim();
    if (!(cut > 0.009)) return;
    setDiscountInput(String(cut));
    if (note) setDiscountDetail(note);
  }, [account?.memberId]);
  const discountValue = money(discountInput === '' ? 0 : discountInput);
  const discountBase = amount;
  const discountOver = discountValue < 0 || discountValue > discountBase + 0.01;
  const cash = discountOver
    ? amount
    : money(Math.max(0, amount - Math.max(0, discountValue)));
  const partialMixPlan = useMemo(() => (
    acceptsMixedAmount && amount > 0.009 && amount + 0.009 < quotedAmount
      ? accountPaymentPlan(account, money(amount + (split.creditApplied || 0)), collectionDate,
        selectedSocialDueOns, { chargeScope: 'social' })
      : null
  ), [acceptsMixedAmount, amount, quotedAmount, account, split.creditApplied, collectionDate, selectedSocialDueOns]);
  const mixQuota = partialMixPlan?.appliedCapital ?? split.quota;
  const mixSurcharge = partialMixPlan?.appliedSurcharge ?? split.surcharge;
  // A cuenta de más: el sobrante queda a favor para la próxima cuota.
  const projectedCredit = tennisOnly ? 0 : isOnAccount && onAccountAmount > quotedAmount + 0.01
    ? money(onAccountAmount - quotedAmount)
    : money(Math.max(0, Number(split.leftover) || 0));
  const isClear = !duesExempt && !hydrating && familyPlanState.ready && Boolean(split.clear);
  const advanceRows = periodChoices.filter((row) => row.kind === 'advance');
  const selectedAdvance = advanceRows.filter((row) => {
    const key = row.selectKey || String(row.dueOn).slice(0, 10);
    return selectedDueOns.includes(key);
  });
  const selectedAdvanceTotal = selectedAdvance.reduce((sum, row) => sum + (Number(row.capital) || 0), 0);
  const nextDueLabel = formatShortDate(account?.nextDueDate) || null;
  const routed = account?.memberId && liveMember?.memberId && account.memberId !== liveMember.memberId;
  const methods = (!tennisOnly && duesExempt)
    ? METHODS.filter((row) => row.id !== 'mercadopago' && row.id !== 'a_cuenta')
    : METHODS.map(row => tennisOnly && row.id === 'a_cuenta'
      ? { ...row, hint: 'Pago parcial del abono, sin recargo' } : row);
  const plans = useMemo(() => activePaymentPlans(paymentPlans), [paymentPlans]);
  const [bankId, setBankId] = useState(() => {
    if (initialBankId && CLUB_BANK_ACCOUNTS.some((b) => b.id === initialBankId)) return initialBankId;
    return CLUB_BANK_ACCOUNTS[0]?.id || '';
  });
  const [planId, setPlanId] = useState('');
  const [financingPercent, setFinancingPercent] = useState('');
  const [financingFixed, setFinancingFixed] = useState('');
  const [confirmPosTotal, setConfirmPosTotal] = useState(false);
  const [receiptMode, setReceiptMode] = useState('file');
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptName, setReceiptName] = useState(() => seedReceipt?.name || '');
  const [receiptPreview, setReceiptPreview] = useState('');
  const [receiptParse, setReceiptParse] = useState(null);
  const [readingReceipt, setReadingReceipt] = useState(false);
  const [mixLines, setMixLines] = useState(() => [
    emptyMixLine('efectivo'),
    emptyMixLine('transferencia'),
  ]);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialBankId && CLUB_BANK_ACCOUNTS.some((b) => b.id === initialBankId)) {
      setBankId(initialBankId);
    }
  }, [initialBankId, member?.memberId]);

  useEffect(() => {
    if (!(seedReceipt?.path || seedReceipt?.dataUrl)) {
      setSeededAttachment(null);
      setSeedPreviewUrl('');
      return undefined;
    }
    setSeededAttachment(seedReceipt);
    setReceiptName(seedReceipt.name || 'Comprobante app');
    setReceiptFile(null);
    setReceiptMode('file');
    setSeedPreviewUrl(seedReceipt.dataUrl || '');
    if (!seedReceipt.dataUrl && seedReceipt.path) {
      let cancelled = false;
      signedDuesReceiptUrl(seedReceipt.path).then((signed) => {
        if (!cancelled && signed) setSeedPreviewUrl(signed);
      }).catch(() => {});
      return () => { cancelled = true; };
    }
    return undefined;
  }, [seedReceipt?.path, seedReceipt?.dataUrl, seedReceipt?.name, member?.memberId]);

  useEffect(() => {
    if (!(seedReceipt?.path || seedReceipt?.dataUrl)) return undefined;
    let cancelled = false;
    setReadingReceipt(true);
    fileFromStoredReceipt(seedReceipt)
      .then((file) => (file
        ? parseDuesReceipt(file, { expectedAmount: seedRequestAmount, methodHint: initialMethod })
        : null))
      .then((parsed) => {
        if (!cancelled && parsed) setReceiptParse(parsed);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setReadingReceipt(false);
      });
    return () => { cancelled = true; };
  }, [seedReceipt?.path, seedReceipt?.dataUrl, seedReceipt?.name, seedRequestAmount, initialMethod, member?.memberId]);

  const receiptMonthMatch = useMemo(
    () => matchReceiptToDuesMonths(receiptParse, periodChoices),
    [receiptParse, periodChoices],
  );
  const receiptMonthKey = !seedPeriodKey && receiptMonthMatch?.ok ? receiptMonthMatch.dueOns.join('|') : '';
  const receiptSelectionRef = useRef(null);
  useEffect(() => {
    if (!receiptMonthKey || hydrating) return;
    const previous = receiptSelectionRef.current;
    if (previous?.receipt === receiptParse && previous?.key === receiptMonthKey) return;
    receiptSelectionRef.current = { receipt: receiptParse, key: receiptMonthKey };
    setSelectedDueOns(receiptMonthKey.split('|'));
  }, [receiptMonthKey, receiptParse, hydrating]);
  const canPickMonths = periodChoices.length > 1 || separable;
  const needsReceipt = duesMethodNeedsReceipt(method);
  const isMixed = method === 'mixto';
  const quotaMonthLabel = useMemo(() => {
    const periods = selectedRows.length
      ? selectedRows
      : (Array.isArray(split.periods) ? split.periods : []);
    if (!periods.length) return tennisOnly ? 'Abono tenis' : 'Cuota';
    const names = periods.map((row) => {
      const fromDisplay = String(row.displayLabel || '').trim();
      if (fromDisplay) return fromDisplay.replace(/\s+de\s+\d{4}/i, '').replace(/\s+\d{4}$/i, '').trim();
      const fromLabel = String(row.label || '')
        .replace(/\s+de\s+\d{4}/i, '')
        .replace(/\s+\d{4}$/i, '')
        .trim();
      if (fromLabel) {
        if (row.rowScope === 'tenis') return `${fromLabel} · Abono tenis`;
        if (row.rowScope === 'social' && separable) return `${fromLabel} · Cuota social`;
        return fromLabel;
      }
      const iso = String(row.dueOn || row.monthKey || '').slice(0, 10);
      const match = iso.match(/^(\d{4})-(\d{2})/);
      if (!match) return '';
      const date = new Date(Number(match[1]), Number(match[2]) - 1, 1);
      return date.toLocaleDateString('es-AR', { month: 'long' });
    }).filter(Boolean);
    if (!names.length) return tennisOnly ? 'Abono tenis' : 'Cuota';
    return names.join(' · ');
  }, [selectedRows, split.periods, separable, tennisOnly]);

  const selectedBank = CLUB_BANK_ACCOUNTS.find((b) => b.id === bankId) || CLUB_BANK_ACCOUNTS[0];
  const selectedPlan = plans.find((row) => row.id === planId) || null;
  const { financing: posFinancingPreview, error: posFinancingError } = useMemo(() => {
    if (!isCardPosDuesMethod(method) || !selectedPlan) return { financing: null, error: '' };
    try {
      const posAmounts = posAmountsAfterDiscount({
        capitalAmount: split.quota || 0,
        surchargeAmount: split.surcharge || 0,
        discount: discountOver ? 0 : discountValue,
        creditApplied: split.creditApplied || 0,
      });
      return posFinancingPreviewResult({
        financingBase: posAmounts.financingBase,
        surchargeAmount: posAmounts.surchargeAmount,
        plan: selectedPlan,
        percent: financingPercent === '' ? null : financingPercent,
        fixedAmount: financingFixed === '' ? null : financingFixed,
      });
    } catch (err) {
      return { financing: null, error: err?.message || 'Revisá los importes de financiación POS.' };
    }
  }, [method, selectedPlan, split.quota, split.surcharge, split.creditApplied, discountValue, discountOver, financingPercent, financingFixed]);
  const mixPosPreviews = useMemo(() => new Map(mixLines
    .filter((line) => isCardPosDuesMethod(line.method))
    .map((line) => [line.key, mixedPosPreview(line, plans, cash)])), [mixLines, plans, cash]);
  const invalidPosPreview = isMixed
    ? mixLines.find((line) => Number(line.amount) > 0 && mixPosPreviews.get(line.key)?.error)
    : null;
  const posPreviewError = invalidPosPreview
    ? `Pago ${mixLines.indexOf(invalidPosPreview) + 1}: ${mixPosPreviews.get(invalidPosPreview.key).error}`
    : posFinancingError;

  useEffect(() => {
    if (!plans.length) return;
    if (!planId || !plans.some((row) => row.id === planId)) {
      setPlanId(plans[0].id);
    }
  }, [plans, planId]);

  useEffect(() => {
    setConfirmPosTotal(false);
    setMixLines((prev) => prev.some((line) => line.confirmedPosTotal != null)
      ? prev.map((line) => ({ ...line, confirmedPosTotal: null }))
      : prev);
  }, [planId, financingPercent, financingFixed, cash, method, posFinancingPreview?.voucherTotal]);
  const mixTotal = useMemo(
    () => mixLines.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
    [mixLines],
  );
  const mixReading = mixLines.some((row) => row.reading);

  useEffect(() => {
    if (!isCardPosDuesMethod(method)) return;
    if (!plans.length) {
      setPlanId('');
      return;
    }
    if (!plans.some((row) => row.id === planId)) {
      setPlanId(plans[0].id);
    }
  }, [method, plans, planId]);

  useEffect(() => {
    if (!isMixed || !(cash > 0)) return;
    setMixLines((prev) => {
      if (prev.length < 2) return prev;
      const first = Number(prev[0].amount);
      if (Number.isFinite(first) && first > 0) return prev;
      const half = money(cash / 2);
      return prev.map((row, index) => {
        if (index === 0) return { ...row, amount: String(half) };
        if (index === 1) return { ...row, amount: String(money(cash - half)) };
        return row;
      });
    });
  }, [isMixed, cash]);

  const mixAllocKey = useMemo(
    () => mixLines.map((row) => `${row.key}:${row.method}:${row.amount}`).join('|'),
    [mixLines],
  );

  useEffect(() => {
    if (!isMixed) return;
    setMixLines((prev) => {
      const filled = prev.filter((row) => Number(row.amount) > 0);
      if (filled.length < 2) return prev;
      if (!filled.some((row) => isCardPosDuesMethod(row.method))) return prev;
      const posAmounts = posAmountsAfterDiscount({
        capitalAmount: mixQuota || 0,
        surchargeAmount: mixSurcharge || 0,
        discount: discountOver ? 0 : discountValue,
        creditApplied: split.creditApplied || 0,
      });
      const mixCapitalTarget = cash > money(posAmounts.financingBase + posAmounts.surchargeAmount) + 0.009
        ? money(Math.max(0, cash - posAmounts.surchargeAmount))
        : posAmounts.financingBase;
      const needsFill = filled.some((row) => {
        const cap = mixLineCapital(row);
        const sur = mixLineSurcharge(row);
        if (cap == null || sur == null) return true;
        return Math.abs(money(cap + sur) - money(row.amount)) > 0.009;
      }) || Math.abs(money(filled.reduce((sum, row) => sum + (mixLineCapital(row) || 0), 0)) - mixCapitalTarget) > 0.009
        || Math.abs(money(filled.reduce((sum, row) => sum + (mixLineSurcharge(row) || 0), 0)) - posAmounts.surchargeAmount) > 0.009;
      if (!needsFill) return prev;
      const suggested = suggestMixCapitalSurchargeAllocation(filled, {
        capital: mixCapitalTarget,
        surcharge: posAmounts.surchargeAmount,
      });
      const byKey = new Map(suggested.map((row) => [row.key, row]));
      return prev.map((row) => {
        const hit = byKey.get(row.key);
        if (!hit) return row;
        return {
          ...row,
          capitalAmount: String(hit.capitalAmount),
          surchargeAmount: String(hit.surchargeAmount),
          confirmedPosTotal: null,
        };
      });
    });
  }, [isMixed, mixAllocKey, mixQuota, mixSurcharge, cash, split.creditApplied, discountValue, discountOver]);

  const clearReceipt = () => {
    setReceiptMode('file');
    setReceiptFile(null);
    setReceiptName('');
    setReceiptPreview('');
    setReceiptParse(null);
    setReadingReceipt(false);
    setSeededAttachment(null);
    setSeedPreviewUrl('');
  };

  const beginManualReceipt = () => {
    setReceiptMode('manual');
    setReceiptFile(null);
    setReceiptName('');
    setReceiptPreview('');
    setReadingReceipt(false);
    setSeededAttachment(null);
    setSeedPreviewUrl('');
    setReceiptParse((prev) => (
      prev?.source === 'manual'
        ? prev
        : blankManualReceipt({
          amount: cash,
          bankOrCard: duesMethodUsesBank(method) ? selectedBank?.name : (selectedPlan?.label || ''),
          payerName: account?.name,
          method,
        })
    ));
  };

  const beginFileReceipt = () => {
    setReceiptMode('file');
    setReceiptParse((prev) => (prev?.source === 'manual' ? null : prev));
  };

  const patchMixLine = (key, patch) => {
    setMixLines((prev) => prev.map((row) => {
      if (row.key !== key) return row;
      const changed = ['method', 'amount', 'capitalAmount', 'surchargeAmount', 'planId', 'financingPercent', 'financingFixed']
        .some((field) => Object.hasOwn(patch, field) && patch[field] !== row[field]);
      return { ...row, ...patch, ...(changed ? { confirmedPosTotal: null } : {}) };
    }));
  };

  const setMixReceiptMode = (key, mode) => {
    const line = mixLines.find((row) => row.key === key);
    if (mode === 'manual') {
      const bank = CLUB_BANK_ACCOUNTS.find((b) => b.id === line?.bankId);
      const plan = plans.find((p) => p.id === line?.planId);
      patchMixLine(key, {
        receiptMode: 'manual',
        receiptFile: null,
        receiptName: '',
        receiptPreview: '',
        reading: false,
        receiptParse: line?.receiptParse?.source === 'manual'
          ? line.receiptParse
          : blankManualReceipt({
            amount: Number(line?.amount) || 0,
            bankOrCard: duesMethodUsesBank(line?.method) ? bank?.name : (plan?.label || ''),
            payerName: account?.name,
            method: line?.method,
          }),
      });
      return;
    }
    patchMixLine(key, {
      receiptMode: 'file',
      receiptParse: line?.receiptParse?.source === 'manual' ? null : line?.receiptParse,
    });
  };

  const togglePeriod = (key) => {
    setError('');
    setSelectedDueOns((prev) => {
      const advance = toggleAdvanceMonthSelection(periodChoices, key, prev);
      if (advance) return advance;
      const has = prev.includes(key);
      if (has) return prev.filter((value) => value !== key);
      return [...prev, key].sort();
    });
  };

  const handleReceipt = async (e) => {
    const file = e.target.files?.[0];
    if (!file) {
      clearReceipt();
      return;
    }
    setSeededAttachment(null);
    setSeedPreviewUrl('');
    setReceiptFile(file);
    setReceiptName(file.name);
    setReceiptParse(null);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setReceiptPreview(String(reader.result || ''));
      reader.readAsDataURL(file);
    } else {
      setReceiptPreview('');
    }
    setReadingReceipt(true);
    try {
      const parsed = await parseDuesReceipt(file, {
        expectedAmount: cash,
        methodHint: method,
      });
      setReceiptParse(parsed);
    } finally {
      setReadingReceipt(false);
    }
  };

  const handleMixReceipt = async (key, e) => {
    const file = e.target.files?.[0];
    if (!file) {
      patchMixLine(key, {
        receiptFile: null,
        receiptName: '',
        receiptPreview: '',
        receiptParse: null,
        reading: false,
      });
      return;
    }
    const line = mixLines.find((row) => row.key === key);
    const lineAmount = Number(line?.amount) || amount;
    patchMixLine(key, {
      receiptFile: file,
      receiptName: file.name,
      receiptParse: null,
      receiptPreview: '',
      reading: true,
    });
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => patchMixLine(key, { receiptPreview: String(reader.result || '') });
      reader.readAsDataURL(file);
    }
    try {
      const parsed = await parseDuesReceipt(file, {
        expectedAmount: lineAmount,
        methodHint: line?.method || 'mixto',
      });
      patchMixLine(key, { receiptParse: parsed, reading: false });
    } catch {
      patchMixLine(key, { reading: false });
    }
  };

  const handleConfirm = async () => {
    if (hydrating || collectionBlocked) return;
    if (noticeBlocked) {
      setError('Este aviso no coincide con los meses cobrables. No se imputa.');
      return;
    }
    setError('');
    let collectionOptions;
    try {
      const effectiveDate = duesCollectionDate(paidOn);
      const backdated = todayISODateAR(effectiveDate) < todayISODateAR();
      if (backdated && !canBackdate) {
        throw new Error('Solo Superadministración o Contaduría pueden registrar una fecha anterior.');
      }
      if (backdated && paidAtReason.trim().length < 8) {
        throw new Error('Falta el motivo del cobro antedatado (mínimo 8 caracteres).');
      }
      collectionOptions = {
        paidAt: paidOn,
        paidAtReason: backdated ? paidAtReason.trim() : undefined,
        deliverReceipt,
      };
    } catch (err) {
      setError(err.message);
      return;
    }
    if (posPreviewError) {
      setError(posPreviewError);
      return;
    }
    if (!tennisOnly && !selectedTennisOnly && isDuesExemptMember(account)) {
      setError('Esta categoría no abona cuota social.');
      return;
    }
    if (isOnAccount) {
      if (!(onAccountAmount > 0.009)) {
        setError('Ingresá el importe entregado a cuenta.');
        return;
      }
      if (tennisOnly && onAccountAmount > quotedAmount) {
        setError('El importe supera el abono de tenis seleccionado.');
        return;
      }
    }
    if (acceptsMixedAmount && !(amount > 0.009)) {
      setError('Ingresá el importe del cobro mixto.');
      return;
    }
    if (acceptsMixedAmount && amount > quotedAmount + 0.009) {
      setError('El importe del cobro mixto supera la deuda seleccionada.');
      return;
    }
    let concession;
    try {
      concession = collectionDiscount(amount, { discount: discountValue, detail: discountDetail });
    } catch (err) {
      setError(err?.message || 'El descuento no es válido.');
      return;
    }
    // A cuenta: imputa toda la deuda abierta, del mes más viejo al más nuevo.
    const advanceDueOns = selectedRows
      .filter((row) => row.kind === 'advance')
      .map((row) => String(row.dueOn).slice(0, 10));
    const onAccountTennisOnly = tennisOnly || (selectedTennisDueOns.length > 0 && selectedSocialDueOns.length === 0);
    const socialDueOns = isOnAccount && onAccountTennisOnly ? [] : isOnAccount
      ? [...new Set([
        ...periodChoices
          .filter((row) => !row.reinstatementCollectionHold && row.rowScope !== 'tenis' && row.kind !== 'advance')
          .map((row) => String(row.dueOn).slice(0, 10)),
        ...advanceDueOns,
      ])]
      : selectedSocialDueOns;
    const tennisDueOns = isOnAccount
      ? (onAccountTennisOnly
        ? periodChoices.filter((row) => row.rowScope === 'tenis').map((row) => String(row.dueOn).slice(0, 10))
        : [])
      : selectedTennisDueOns;
    const chargeDueOns = [...new Set([
      ...(tennisOnly ? tennisDueOns : socialDueOns),
      ...(tennisDueOns.length && !tennisOnly ? tennisDueOns : []),
    ])];
    const bothScopes = socialDueOns.length > 0 && tennisDueOns.length > 0;
    const tennisPayload = bothScopes ? { tennisPeriodDueOns: tennisDueOns } : {};
    if (!socialDueOns.length && !tennisDueOns.length) {
      setError(tennisOnly ? 'No hay abono de tenis pendiente para cobrar.' : 'No hay saldo pendiente para abonar.');
      return;
    }
    try {
      assertDuesCollectionAuthorized(account, {
        cashDesk: true,
        paidOn: collectionDate,
        amount: concession.cash,
        chargeScope: bothScopes ? 'all' : (onAccountTennisOnly ? 'abono_tenis' : 'social'),
        skipSurcharge: onAccountTennisOnly || duesMethodSkipsSurcharge(method),
        adelanto: !tennisOnly && selectedRows.some((row) => row.kind === 'advance'),
      });
    } catch (guardErr) {
      setError(guardErr?.message || 'Cobro pendiente de conciliación administrativa.');
      return;
    }
    const settling = concession.cash > 0.009;
    if (isMixed && settling) {
      const filled = mixLines.filter((row) => Number(row.amount) > 0);
      if (filled.length < 2) {
        setError('El pago mixto necesita al menos dos medios con importe.');
        return;
      }
      for (const row of filled) {
        const lineManual = row.receiptMode === 'manual';
        if (duesMethodNeedsReceipt(row.method) && lineManual && !isManualDuesReceipt(row.receiptParse)) {
          setError('Completá la referencia del comprobante manual.');
          return;
        }
        if (duesMethodNeedsReceipt(row.method) && !lineManual && !row.receiptFile) {
          setError(duesReceiptRequiredMessage(row.method, { mixed: true }).replace('pago mixto', 'mixto'));
          return;
        }
        if (isCardPosDuesMethod(row.method) && plans.length && !row.planId) {
          setError('Elegí el plan de Pago POS en la línea correspondiente.');
          return;
        }
        if (isCardPosDuesMethod(row.method)) {
          const number = mixLines.indexOf(row) + 1;
          try {
            const plan = plans.find((p) => p.id === row.planId) || null;
            const lineCap = mixLineCapital(row);
            const lineSur = mixLineSurcharge(row);
            const financingBase = lineCap != null ? lineCap : (Number(row.amount) || 0);
            const surchargeOnCard = lineSur != null ? lineSur : 0;
            const fin = resolveCardFinancingForPos({
              socialAmount: financingBase,
              financingBase,
              surchargeAmount: surchargeOnCard,
              plan,
              plans,
              paymentPlanId: row.planId,
              percent: row.financingPercent === '' ? null : row.financingPercent,
              fixedAmount: row.financingFixed === '' ? null : row.financingFixed,
              voucherAmount: row.receiptParse?.amount,
              receiptParse: row.receiptParse,
            });
            const preview = mixPosPreviews.get(row.key);
            if (fin?.financingAmount > 0.009 && (!preview?.confirmationKey || row.confirmedPosTotal !== preview.confirmationKey)) {
              setError(`Pago ${number}: Confirmá el total del cupón POS (incluye financiación) antes de registrar.`);
              return;
            }
          } catch (err) {
            setError(`Pago ${number}: ${err?.message || 'No se pudo validar el cupón POS.'}`);
            return;
          }
        }
      }
      if (money(mixSurcharge || 0) > 0.009 && filled.some((row) => isCardPosDuesMethod(row.method))) {
        try {
          const posAmounts = posAmountsAfterDiscount({
            capitalAmount: mixQuota || 0,
            surchargeAmount: mixSurcharge || 0,
            discount: concession.discount,
            creditApplied: split.creditApplied || 0,
          });
          const mixCapitalTarget = cash > money(posAmounts.financingBase + posAmounts.surchargeAmount) + 0.009
            ? money(Math.max(0, cash - posAmounts.surchargeAmount))
            : posAmounts.financingBase;
          assertMixedPosMoraAllocation(
            filled.map((row) => ({
              method: row.method,
              amount: Number(row.amount) || 0,
              capitalAmount: mixLineCapital(row),
              surchargeAmount: mixLineSurcharge(row),
            })),
            { capital: mixCapitalTarget, surcharge: posAmounts.surchargeAmount },
          );
        } catch (allocErr) {
          setError(allocErr?.message || 'Completá capital y mora de cada tramo del mixto.');
          return;
        }
      }
    } else if (settling) {
      const manual = receiptMode === 'manual';
      if (needsReceipt && manual && !isManualDuesReceipt(receiptParse)) {
        setError('Completá la referencia del comprobante manual.');
        return;
      }
      if (needsReceipt && !manual && !receiptFile && !seededAttachment?.path && !seededAttachment?.dataUrl) {
        setError(duesReceiptRequiredMessage(method));
        return;
      }
      if (isCardPosDuesMethod(method) && plans.length && !selectedPlan) {
        setError('Elegí el plan de Pago POS.');
        return;
      }
      if (isCardPosDuesMethod(method) && posFinancingPreview?.financingAmount > 0.009 && !confirmPosTotal) {
        setError('Confirmá el total del cupón POS (incluye financiación) antes de registrar.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (isMixed && settling) {
        const paymentSplits = [];
        for (const row of mixLines) {
          const lineAmount = Number(row.amount) || 0;
          if (!(lineAmount > 0)) continue;
          let receiptAttachment = null;
          const lineManual = row.receiptMode === 'manual' && isManualDuesReceipt(row.receiptParse);
          if (duesMethodNeedsReceipt(row.method) && row.receiptFile && !lineManual) {
            receiptAttachment = await uploadDuesReceipt(
              row.receiptFile,
              account.memberId || member.memberId,
            );
          }
          const bank = CLUB_BANK_ACCOUNTS.find((b) => b.id === row.bankId) || CLUB_BANK_ACCOUNTS[0];
          const plan = plans.find((p) => p.id === row.planId) || null;
          const lineCap = mixLineCapital(row);
          const lineSur = mixLineSurcharge(row);
          const financingBase = lineCap != null ? lineCap : lineAmount;
          const surchargeOnCard = lineSur != null ? lineSur : 0;
          const cardFinancing = isCardPosDuesMethod(row.method)
            ? resolveCardFinancingForPos({
              socialAmount: financingBase,
              financingBase,
              surchargeAmount: surchargeOnCard,
              plan,
              plans,
              paymentPlanId: plan?.id,
              percent: row.financingPercent === '' ? null : row.financingPercent,
              fixedAmount: row.financingFixed === '' ? null : row.financingFixed,
              voucherAmount: row.receiptParse?.amount,
              receiptParse: row.receiptParse,
            })
            : null;
          paymentSplits.push({
            method: row.method,
            amount: lineAmount,
            capitalAmount: lineCap != null ? lineCap : (money(split.surcharge || 0) > 0.009 ? lineAmount : null),
            surchargeAmount: lineSur != null ? lineSur : (money(split.surcharge || 0) > 0.009 ? 0 : null),
            bankId: duesMethodUsesBank(row.method) ? row.bankId : null,
            bankName: duesMethodUsesBank(row.method) ? bank?.name : null,
            journalAccount: journalAccountForPayment(row.method, row.bankId),
            paymentPlanId: isCardPosDuesMethod(row.method) ? (plan?.id || null) : null,
            paymentPlanLabel: isCardPosDuesMethod(row.method) ? (plan?.label || null) : null,
            paymentPlanSnapshot: cardFinancing?.paymentPlanSnapshot || null,
            voucherAmount: isCardPosDuesMethod(row.method)
              ? resolvePosVoucherAmount(lineAmount, cardFinancing, row.receiptParse?.amount)
              : null,
            cardFinancing,
            financingPercent: isCardPosDuesMethod(row.method)
              ? (row.financingPercent === '' ? null : row.financingPercent)
              : null,
            financingFixed: isCardPosDuesMethod(row.method)
              ? (row.financingFixed === '' ? null : row.financingFixed)
              : null,
            receiptName: receiptAttachment?.name
              || (lineManual ? manualDuesReceiptLabel(row.receiptParse) : null)
              || row.receiptName
              || null,
            receiptAttachment,
            receiptParse: row.receiptParse,
          });
        }
        const scopePayload = bothScopes
          ? { chargeScope: 'all' }
          : tennisOnly || (tennisDueOns.length && !socialDueOns.length)
            ? { chargeScope: 'abono_tenis', monthlyAmount: tennisMonthlyAmount }
            : { chargeScope: 'social' };
        const dueOnsPayload = bothScopes
          ? chargeDueOns
          : (tennisOnly || (tennisDueOns.length && !socialDueOns.length))
            ? tennisDueOns
            : socialDueOns;
        await onConfirm({
          method: 'mixto',
          ...collectionOptions,
          amount: concession.cash,
          discount: concession.discount,
          discountDetail: concession.detail,
          periodDueOns: dueOnsPayload.length ? dueOnsPayload : chargeDueOns,
          duesPeriodAdjustments: Array.isArray(accountBase?.duesPeriodAdjustments)
            ? accountBase.duesPeriodAdjustments
            : null,
          duesPaymentPlan: accountBase?.duesPaymentPlan || null,
          ...collectionBooks,
          familyReinstatementPlan: account?.familyReinstatementPlan || null,
          paymentSplits,
          ...scopePayload,
          ...tennisPayload,
        });
      } else {
        let receiptAttachment = null;
        const manual = receiptMode === 'manual' && isManualDuesReceipt(receiptParse);
        if (needsReceipt && receiptFile && !manual) {
          receiptAttachment = await uploadDuesReceipt(receiptFile, account.memberId || member.memberId);
        } else if (needsReceipt && !manual && seededAttachment?.path) {
          // Comprobante ya subido por el socio desde la app: no se vuelve a subir.
          receiptAttachment = {
            path: seededAttachment.path,
            bucket: seededAttachment.bucket || 'dues-receipts',
            name: seededAttachment.name || receiptName || 'Comprobante app',
            mimeType: seededAttachment.mimeType || '',
            size: Number(seededAttachment.size) || 0,
          };
        }
        const recordMethod = isMixed ? 'efectivo' : method;
        const journalAccount = journalAccountForPayment(recordMethod, bankId);
        const scopePayload = bothScopes
          ? { chargeScope: 'all' }
          : tennisOnly || (tennisDueOns.length && !socialDueOns.length)
            ? { chargeScope: 'abono_tenis', monthlyAmount: tennisMonthlyAmount }
            : { chargeScope: 'social' };
        const dueOnsPayload = bothScopes
          ? chargeDueOns
          : (tennisOnly || (tennisDueOns.length && !socialDueOns.length))
            ? tennisDueOns
            : socialDueOns;
        const posAmounts = isCardPosDuesMethod(recordMethod)
          ? posAmountsAfterDiscount({
            capitalAmount: split.quota || 0,
            surchargeAmount: split.surcharge || 0,
            discount: concession.discount,
            creditApplied: split.creditApplied || 0,
          })
          : null;
        const cardFinancing = isCardPosDuesMethod(recordMethod)
          ? resolveCardFinancingForPos({
            socialAmount: posAmounts.financingBase,
            financingBase: posAmounts.financingBase,
            surchargeAmount: posAmounts.surchargeAmount,
            plan: selectedPlan,
            paymentPlanId: selectedPlan?.id,
            plans,
            percent: financingPercent === '' ? null : financingPercent,
            fixedAmount: financingFixed === '' ? null : financingFixed,
            voucherAmount: receiptParse?.amount,
            receiptParse,
          })
          : null;
        await onConfirm({
          method: recordMethod,
          ...collectionOptions,
          bankId: duesMethodUsesBank(recordMethod) ? bankId : null,
          bankName: duesMethodUsesBank(recordMethod) ? selectedBank?.name : null,
          journalAccount,
          receiptName: receiptAttachment?.name
            || (manual ? manualDuesReceiptLabel(receiptParse) : null)
            || receiptName
            || null,
          receiptAttachment,
          amount: concession.cash,
          discount: concession.discount,
          discountDetail: concession.detail,
          periodDueOns: dueOnsPayload.length ? dueOnsPayload : chargeDueOns,
          duesPeriodAdjustments: Array.isArray(accountBase?.duesPeriodAdjustments)
            ? accountBase.duesPeriodAdjustments
            : null,
          duesPaymentPlan: accountBase?.duesPaymentPlan || null,
          ...collectionBooks,
          familyReinstatementPlan: account?.familyReinstatementPlan || null,
          ...tennisPayload,
          paymentPlanId: isCardPosDuesMethod(recordMethod) ? (selectedPlan?.id || null) : null,
          paymentPlanLabel: isCardPosDuesMethod(recordMethod) ? (selectedPlan?.label || null) : null,
          paymentPlanSnapshot: cardFinancing?.paymentPlanSnapshot || null,
          voucherAmount: isCardPosDuesMethod(recordMethod)
            ? resolvePosVoucherAmount(concession.cash, cardFinancing, receiptParse?.amount)
            : null,
          cardFinancing,
          financingPercent: isCardPosDuesMethod(recordMethod)
            ? (financingPercent === '' ? null : financingPercent)
            : null,
          financingFixed: isCardPosDuesMethod(recordMethod)
            ? (financingFixed === '' ? null : financingFixed)
            : null,
          receiptParse: needsReceipt ? receiptParse : null,
          treasuryMatch: Boolean(needsReceipt && !manual && !receiptFile && seededAttachment?.path),
          ...scopePayload,
        });
      }
    } catch (err) {
      const msg = String(err?.message || '');
      if (/al menos un mes a cobrar/i.test(msg)) {
        setError('');
        return;
      }
      // Ese freno ya no debería aparecer; si una base vieja lo manda, no lo mostramos en rojo.
      if (/supera la deuda|marcarlo como adelanto/i.test(msg)) {
        setError('No se pudo cerrar el cobro. Probá de nuevo en un momento.');
      } else {
        setError(msg || 'No se pudo guardar el comprobante.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const frozenChoices = periodChoices.filter((row) => row.frozenHistorical);
  const frozenAgreement = account?.frozenDuesAgreement || null;
  const showFrozenAgreement = frozenChoices.length > 0;
  const frozenCapital = money(frozenChoices.reduce((sum, row) => sum + (Number(row.capital) || 0), 0));
  const frozenUpdate = money(frozenChoices.reduce((sum, row) => sum + (Number(row.tariffUpdate) || 0), 0));
  const frozenSurcharge = money(frozenChoices.reduce((sum, row) => sum + (Number(row.surcharge) || 0), 0));
  const selectedFrozenCapital = !selectedDueOns.length
    ? frozenCapital
    : money(frozenChoices
      .filter((row) => selectedDueOns.includes(row.selectKey || String(row.dueOn).slice(0, 10)))
      .reduce((sum, row) => sum + (Number(row.capital) || 0), 0));
  const memberIdentity = [
    account?.name || liveMember?.name || member?.name,
    (account?.memberId || account?.memberNumber) ? `Nº ${account?.memberId || account?.memberNumber}` : '',
    account?.documentNumber ? `DNI ${account.documentNumber}` : '',
  ].filter(Boolean).join(' · ');

  if (!member && !liveMember) return null;

  if (correctionDraft) return <MemberDuesCorrectionModal member={accountRaw}
    formatCurrency={formatCurrency} initialChanges={correctionDraft}
    onClose={() => setCorrectionDraft(null)} onApplied={async result => {
      if ('getMemberFinancialSnapshot' in repos && typeof repos.getMemberFinancialSnapshot === 'function') {
        const fresh = await repos.getMemberFinancialSnapshot(accountDbId);
        if (!fresh?.id) throw new Error('No se pudo actualizar la cuenta corregida.');
        setLiveAccount(fresh);
        if (liveMember?.id === fresh.id) setLiveMember(fresh);
        setPeriodAdjustments(fresh.duesPeriodAdjustments || []);
        onPeriodAdjustments?.(fresh.duesPeriodAdjustments || []);
      } else if (result.state?.member) {
        setLiveAccount(result.state.member);
        setPeriodAdjustments(result.state.member.duesPeriodAdjustments || []);
        onPeriodAdjustments?.(result.state.member.duesPeriodAdjustments || []);
      }
      setHydrating(true);
      setRefreshAttempt(value => value + 1);
      setCorrectionDraft(null);
    }} />;

  return (
    <ModalDialog
      onClose={onClose}
      labelledBy="collect-dues-title"
      contentClassName="modal-content glass-panel"
      contentStyle={{
        width: '92%',
        maxWidth: 680,
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border-glass)',
        padding: '1.5rem 1.65rem',
        maxHeight: '90vh',
        overflowY: 'auto',
      }}
    >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1.15rem' }}>
          <div>
            <h4 id="collect-dues-title" className="serif-font" style={{ margin: 0, fontSize: '1.55rem', color: 'var(--text-gold)' }}>
              {previewAlta ? 'Cobrar la cuota del alta' : (tennisOnly || selectedTennisOnly ? 'Cobrar abono tenis' : 'Cobrar cuota')}
            </h4>
            <p style={{ margin: '0.3rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              {account?.name || liveMember?.name || member?.name}
              {hydrating
                ? ' · Actualizando saldo…'
                : (duesExempt
                  ? ' · Exento de cuota'
                  : (isClear
                    ? (tennisReview > 0 ? '' : (tennisOnly ? ' · Abono al día' : ' · Al día'))
                    : ` · ${formatCurrency(isOnAccount && !(onAccountAmount > 0.009) ? quotedAmount : cash)}`))}
            </p>
            {previewAlta ? (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                El socio o el grupo se registra cuando este cobro queda acreditado. Los medios son los del cobro de cuotas.
              </p>
            ) : null}
            {tennisOnly ? (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Independiente de la cuota social · sin recargo del 10 %.
              </p>
            ) : null}
            {separable ? (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                Podés pagar cuota social y tenis juntos: un solo cobro y comprobante con importes separados.
              </p>
            ) : null}
            {routed ? (
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                El pago de {liveMember?.name || member?.name} entra en la cuenta del titular.
              </p>
            ) : null}
            {canCorrectDebt && !previewAlta && !tennisOnly && !duesExempt && accountDbId ? (
              <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: '0.65rem' }}
                disabled={hydrating || submitting || Boolean(agreementError)} onClick={() => setCorrectionDraft({})}>
                Corregir deuda
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClose}
            aria-label="Cerrar"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <X size={14} aria-hidden="true" /> Cerrar
          </button>
        </div>

        {hydrating ? (
          <p style={{ margin: '0 0 1rem', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
            Leyendo saldo y vencimientos en vivo…
          </p>
        ) : null}

        {noticeBlocked ? (
          <div
            role="alert"
            style={{
              marginBottom: '1rem',
              padding: '0.85rem 0.95rem',
              borderRadius: 10,
              border: '1px solid rgba(180, 35, 24, 0.45)',
              background: 'rgba(180, 35, 24, 0.08)',
            }}
          >
            <p style={{ margin: 0, fontWeight: 700, color: '#b42318' }}>
              No se puede imputar
            </p>
            <p style={{ margin: '0.35rem 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              El aviso es {formatCurrency(noticeMatch.asked)}
              {seedPeriodKey ? ` por ${duesMonthsPhrase(seedPeriodKey.split('|'))}` : ''}.
              {noticeMatch.missing?.length
                ? ` No están para cobrar: ${duesMonthsPhrase(noticeMatch.missing)}.`
                : ''}
              {noticeMatch.total > 0.01
                ? ` Lo abierto de ese aviso suma ${formatCurrency(noticeMatch.total)}.`
                : ' Ninguno de esos meses está abierto.'}
              {' '}No coincide, así que no se imputa.
            </p>
          </div>
        ) : null}

        {agreementError ? (
          <p role="alert" style={{ margin: '0 0 1rem', fontSize: '0.85rem', color: 'var(--danger, #b42318)' }}>
            {agreementError} Es necesario actualizar la cuenta antes de cobrar.{' '}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefreshAttempt(n => n + 1)}>Volver a consultar la cuenta</button>
          </p>
        ) : null}

        {!tennisOnly && familyPlanState.loading && <p role="status">Verificando si la cuenta tiene deuda financiada…</p>}
        {!tennisOnly && familyPlanState.error && <div role="alert">
          <p>{familyPlanState.error} Es necesario consultar el plan antes de cobrar cuota social.</p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={familyPlanState.reload}>Volver a consultar el plan</button>
        </div>}
        {!tennisOnly && familyPlanState.plan?.status === 'active' && <p>El plan de reincorporación se cobra desde su calendario. Aquí figuran las cuotas sociales fuera del plan y los servicios seleccionados.</p>}
        {collectionHeldRows.length > 0 && <div role="alert">
          <p>{collectionHeldRows[0].reviewReason}</p>
          <ul>{collectionHeldRows.map(row => <li key={row.selectKey || row.dueOn}>{row.label}: {formatCurrency(row.capital)} pendientes de conciliación.</li>)}</ul>
        </div>}

        {showFrozenAgreement ? (
          <div
            style={{
              marginBottom: '1rem',
              padding: '0.85rem 0.95rem',
              borderRadius: 10,
              border: '1px solid rgba(var(--primary-gold-rgb), 0.45)',
              background: 'rgba(var(--primary-gold-rgb), 0.08)',
            }}
          >
            <p style={{ margin: 0, fontWeight: 700, color: 'var(--text-gold)' }}>
              Acuerdo de pago vigente
            </p>
            <p style={{ margin: '0.35rem 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {memberIdentity}
              {frozenAgreement?.authorizedByLabel
                ? ` · Autorizó ${frozenAgreement.authorizedByLabel}`
                : ''}
              {frozenAgreement?.authorizedAt
                ? ` · ${String(frozenAgreement.authorizedAt).slice(0, 10)}`
                : ''}
            </p>
            <p style={{ margin: '0.45rem 0 0', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              {FROZEN_DUES_NOTICE}
            </p>
            <p style={{ margin: '0.55rem 0 0', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
              {frozenChoices.length} períodos
              {' · '}Capital {formatCurrency(frozenCapital)}
              {' · '}Recargos {formatCurrency(frozenSurcharge)}
              {' · '}Actualización {formatCurrency(frozenUpdate)}
              {' · '}Total a cobrar {formatCurrency(selectedFrozenCapital)}
            </p>
          </div>
        ) : null}

        {tennisReview > 0 && (
          <p role="status">
            <strong>Tenis pendiente de revisión · {formatCurrency(tennisReview)}</strong>
            {' · Administración debe verificar a quién corresponde el abono.'}
          </p>
        )}
        {isClear && !tennisReview ? (
          <div
            style={{
              marginBottom: '1rem',
              padding: '0.85rem 0.95rem',
              borderRadius: 10,
              border: '1px solid rgba(16, 185, 129, 0.35)',
              background: 'rgba(16, 185, 129, 0.08)',
            }}
          >
            <p style={{ margin: 0, fontWeight: 700, color: 'var(--emerald-accent)' }}>
              {tennisOnly ? 'Abono al día' : 'Al día'}
            </p>
            <p style={{ margin: '0.35rem 0 0', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              {tennisOnly
                ? 'No hay abono de tenis pendiente en los meses abiertos.'
                : (nextDueLabel
                  ? `No debe cuota ahora. Próximo vencimiento ${nextDueLabel}.`
                  : 'No debe cuota ahora. Si querés, abrí Adelantar cuota: entran pagos y la liquidación de ese mes no los vuelve a cobrar.')}
            </p>
          </div>
        ) : null}

        {!tennisOnly && !duesExempt && advanceRows.length ? (
          <details className="due-advance">
            <summary className="due-advance-summary">
              <i className="due-fold-arrow" aria-hidden="true">
                <ChevronDown size={16} strokeWidth={2.5} />
              </i>
              <span>
                <strong>Adelantar cuota</strong>
                <small>
                  {selectedAdvance.length
                    ? `${duesMonthsPhrase(selectedAdvance.map((row) => row.dueOn))} · ${formatCurrency(selectedAdvanceTotal)}`
                    : 'Elegí uno o varios meses que todavía no empezaron'}
                </small>
              </span>
            </summary>
            <div className="due-advance-body">
            <p style={{ margin: '0 0 0.55rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              El mes en curso no se adelanta: se cobra con los meses del recibo. Acá van los siguientes, a capital entero y sin el 10 %. En orden: no se puede saltear un mes. En la liquidación de ese mes queda paga.
            </p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.4rem' }}>
              {advanceRows.map((row, index) => {
                const key = row.selectKey || String(row.dueOn).slice(0, 10);
                const checked = selectedDueOns.includes(key);
                const previous = index > 0 ? advanceRows[index - 1] : null;
                const previousKey = previous
                  ? (previous.selectKey || String(previous.dueOn).slice(0, 10))
                  : '';
                const locked = Boolean(previousKey) && !selectedDueOns.includes(previousKey);
                return (
                  <li key={key}>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.65rem',
                        padding: '0.55rem 0.7rem',
                        borderRadius: 8,
                        border: checked ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
                        background: checked ? 'rgba(var(--primary-gold-rgb),0.1)' : 'transparent',
                        cursor: locked ? 'not-allowed' : 'pointer',
                        opacity: locked ? 0.55 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={locked}
                        onChange={() => togglePeriod(key)}
                      />
                      <span style={{ flex: 1 }}>
                        <strong style={{ display: 'block', color: 'var(--text-primary)' }}>
                          {row.displayLabel || row.label}
                        </strong>
                        <small style={{ color: 'var(--text-muted)' }}>
                          {locked ? 'Primero el mes anterior' : 'Sin recargo'}
                        </small>
                      </span>
                      <b className="tabular-nums" style={{ color: 'var(--text-gold)' }}>
                        {formatCurrency(row.capital)}
                      </b>
                    </label>
                  </li>
                );
              })}
            </ul>
            </div>
          </details>
        ) : null}

        {!isClear && canPickMonths && !isOnAccount ? (
          <div style={{ marginBottom: '1rem' }}>
            <p style={{ margin: '0 0 0.55rem', fontSize: '0.78rem', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              Meses del recibo
            </p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.4rem' }}>
              {periodChoices.filter((row) => row.kind !== 'advance').map((row) => {
                const key = row.selectKey || String(row.dueOn).slice(0, 10);
                const checked = selectedDueOns.includes(key);
                const rowSkipSurcharge = skipSurcharge || row.rowScope === 'tenis';
                return (
                  <li key={key}>
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.65rem',
                        padding: '0.55rem 0.7rem',
                        borderRadius: 8,
                        border: checked ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
                        background: checked ? 'rgba(var(--primary-gold-rgb),0.1)' : 'transparent',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={Boolean(row.reinstatementCollectionHold)}
                        onChange={() => togglePeriod(key)}
                      />
                      <span style={{ flex: 1 }}>
                        <strong style={{ display: 'block', color: 'var(--text-primary)' }}>
                          {row.displayLabel || row.label}
                        </strong>
                        <small style={{ color: 'var(--text-muted)' }}>
                          {row.reviewReason || ledgerRowDetail(row, formatCurrency, skipSurcharge || row.rowScope === 'tenis')
                            || periodChargePhrase(account, row, formatCurrency, { skipSurcharge, tennisOnly })}
                          {row.adjustment
                            ? ` · Ajuste adm. (${row.adjustment.by || 'administrador'})`
                            : ''}
                        </small>
                      </span>
                      <b className="tabular-nums" style={{ color: 'var(--text-gold)' }}>
                        {formatCurrency(rowSkipSurcharge ? row.capital : row.payable)}
                      </b>
                      {canDropMonth && row.rowScope !== 'tenis' ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            setCorrectionDraft({ periods: [{ dueOn: String(row.dueOn).slice(0, 10), action: 'remove' }] });
                          }}
                        >
                          Borrar
                        </button>
                      ) : null}
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {!isClear && isOnAccount && periodChoices.length ? (
          <div style={{ marginBottom: '1rem' }}>
            <p style={{ margin: '0 0 0.55rem', fontSize: '0.78rem', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              Deuda abierta (se imputa en orden)
            </p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '0.35rem' }}>
              {periodChoices.filter((row) => row.kind !== 'advance').map((row) => (
                <li
                  key={row.dueOn}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '0.65rem',
                    padding: '0.45rem 0.65rem',
                    borderRadius: 8,
                    border: '1px solid var(--border-glass)',
                    fontSize: '0.86rem',
                  }}
                >
                  <span>
                    <strong style={{ display: 'block', fontWeight: 650 }}>{row.label}</strong>
                    <small style={{ color: 'var(--text-muted)' }}>
                      {periodChargePhrase(account, row, formatCurrency, { skipSurcharge, tennisOnly })}
                    </small>
                  </span>
                  <b className="tabular-nums" style={{ color: 'var(--text-gold)' }}>
                    {formatCurrency(row.payable)}
                  </b>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!isClear && split.gross > 0 ? (
          <div style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.max(1, conceptChips.length) + ((split.creditApplied > 0 || projectedCredit > 0) ? 1 : 0) + ((conceptChips.length > 1 || split.surcharge > 0 || split.creditApplied > 0 || projectedCredit > 0 || canPickMonths || discountValue > 0.009) ? 1 : 0)}, minmax(0, 1fr))`,
            gap: '0.45rem',
            marginBottom: '1rem',
          }}>
            {(conceptChips.length ? conceptChips : [{ key: 'quota', label: quotaMonthLabel, amount: split.quota }]).map((chip) => (
              <div key={chip.key} style={{ padding: '0.55rem 0.65rem', borderRadius: 8, border: '1px solid var(--border-glass)' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{chip.label}</div>
                <div className="tabular-nums" style={{ fontWeight: 700 }}>{formatCurrency(chip.amount)}</div>
              </div>
            ))}
            {split.creditApplied > 0.009 || projectedCredit > 0.009 ? (
              <div style={{ padding: '0.55rem 0.65rem', borderRadius: 8, border: '1px solid var(--border-glass)' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Saldo a favor</div>
                <div className="tabular-nums" style={{ fontWeight: 700, color: 'var(--emerald-accent)' }}>
                  {formatCurrency(projectedCredit > 0.009 ? projectedCredit : split.creditApplied)}
                </div>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: 2 }}>
                  {projectedCredit > 0.009
                    ? 'Queda para la próxima cuota'
                    : 'Se descuenta de este cobro'}
                </div>
              </div>
            ) : null}
            {split.surcharge > 0 || split.creditApplied > 0 || projectedCredit > 0 || canPickMonths || discountValue > 0.009 ? (
              <div style={{ padding: '0.55rem 0.65rem', borderRadius: 8, border: '1px solid var(--border-glass)' }}>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Total</div>
                <div className="tabular-nums" style={{ fontWeight: 700, color: 'var(--text-gold)' }}>{formatCurrency(cash)}</div>
              </div>
            ) : null}
          </div>
        ) : null}

        {!isClear && (discountBase > 0 || quotedAmount > 0) ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 160px) minmax(0, 1fr)', gap: '0.55rem', marginBottom: '1rem' }}>
            <label className="form-group" style={{ margin: 0 }}>
              <span className="form-label">Descuento</span>
              <input
                className="form-input"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={discountInput}
                onChange={(e) => {
                  setDiscountInput(e.target.value);
                  setError('');
                }}
                placeholder="0"
              />
            </label>
            <label className="form-group" style={{ margin: 0 }}>
              <span className="form-label">Detalle del descuento</span>
              <input
                className="form-input"
                value={discountDetail}
                onChange={(e) => {
                  setDiscountDetail(e.target.value);
                  setError('');
                }}
                placeholder="Por qué se descuenta"
              />
            </label>
          </div>
        ) : null}

        {!isClear ? (
        <>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.45rem' }}>
          <p style={{ margin: 0, fontSize: '0.72rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)', fontWeight: 600 }}>
            Método
          </p>
          <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-muted)', lineHeight: 1.2 }}>
            {methods.find((row) => row.id === method)?.hint || ''}
          </p>
        </div>
        <div className="collect-methods-grid" role="radiogroup" aria-label="Método de pago">
          {methods.map((m) => {
            const Icon = m.icon;
            const active = method === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={active}
                title={m.hint}
                className={`collect-method-tile${active ? ' is-on' : ''}`}
                onClick={() => {
                  setMethod(m.id);
                  setError('');
                  if (!duesMethodNeedsReceipt(m.id)) clearReceipt();
                  if (m.id === 'a_cuenta' && onAccountInput === '' && quotedAmount > 0) {
                    setOnAccountInput('');
                  }
                  if (m.id === 'mixto') {
                    setMixedAmountInput(null);
                    const half = quotedAmount > 0 ? money(quotedAmount / 2) : '';
                    const rest = quotedAmount > 0 ? money(quotedAmount - Number(half || 0)) : '';
                    setMixLines([
                      emptyMixLine('efectivo', half === '' ? '' : String(half)),
                      emptyMixLine('transferencia', rest === '' ? '' : String(rest)),
                    ]);
                  }
                }}
              >
                <Icon size={15} aria-hidden="true" strokeWidth={2.1} />
                <span className="collect-method-tile__label">{m.label}</span>
              </button>
            );
          })}
        </div>

        {method === 'efectivo' && (
          <div style={{ padding: '0.9rem', borderRadius: 10, border: '1px solid var(--border-glass)', marginBottom: '1rem' }}>
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              Confirme el cobro en efectivo. Se registrará en <strong style={{ color: 'var(--text-gold)' }}>Caja General</strong>.
            </p>
          </div>
        )}

        {isOnAccount && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', padding: '0.9rem', borderRadius: 10, border: '1px solid var(--border-glass)', marginBottom: '1rem' }}>
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              {tennisOnly
                ? 'El importe se aplica a los abonos seleccionados del más antiguo al más nuevo, sin recargo. El resto queda pendiente y el pago no puede superar esos abonos. '
                : 'El socio entrega un importe a cuenta. Se imputa del mes más viejo al más nuevo, con el 10 % si corresponde. Lo que no cubre un mes queda pendiente; si sobra, queda a favor. '}
              Entra en <strong style={{ color: 'var(--text-gold)' }}>Caja General</strong>.
              El comprobante indica cuánto entregó y la deuda restante.
            </p>
            <label className="form-group" style={{ marginBottom: 0 }}>
              <span className="form-label">Importe entregado *</span>
              <input
                className="form-input"
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={onAccountInput}
                onChange={(e) => {
                  setOnAccountInput(e.target.value);
                  setError('');
                }}
                placeholder={quotedAmount > 0 ? `Deuda ${formatCurrency(quotedAmount)}` : '0'}
              />
            </label>
            {onAccountAmount > 0.009 && quotedAmount > 0.009 ? (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                {onAccountAmount + 0.01 < quotedAmount
                  ? `Quedarán ${formatCurrency(money(quotedAmount - onAccountAmount))} pendientes.`
                  : onAccountAmount > quotedAmount + 0.01
                    ? (tennisOnly ? 'El importe supera los abonos seleccionados.' : `Cubre la deuda y deja ${formatCurrency(money(onAccountAmount - quotedAmount))} a favor.`)
                    : 'Cubre la deuda seleccionada.'}
              </p>
            ) : null}
          </div>
        )}

        {(method === 'transferencia' || method === 'debito') && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
            {method === 'debito' ? (
              <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                Registrá un débito ya ejecutado. Solo capital: no se cobra el 10&nbsp;% de mora.
                Podés adjuntar el comprobante o cargarlo a mano. Acredita en el banco o alias elegido.
              </p>
            ) : null}
            {CLUB_BANK_ACCOUNTS.length > 1 ? (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Alias</label>
                <select
                  className="form-input"
                  value={bankId}
                  onChange={(e) => setBankId(e.target.value)}
                >
                  {CLUB_BANK_ACCOUNTS.map((b) => (
                    <option key={b.id} value={b.id}>{b.alias || b.name}</option>
                  ))}
                </select>
              </div>
            ) : null}

            {selectedBank?.alias ? (
              <div style={{ padding: '0.85rem', borderRadius: 10, border: '1px solid var(--border-glass)', background: 'rgba(255,255,255,0.02)' }}>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span>Alias: <code style={{ color: 'var(--text-primary)' }}>{selectedBank.alias}</code></span>
                  <CopyBtn value={selectedBank.alias} />
                </div>
              </div>
            ) : null}
          </div>
        )}

        {isCardPosDuesMethod(method) && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              Se registra en <strong style={{ color: 'var(--text-gold)' }}>Tarjetas a cobrar</strong>.
              La financiación es del cupón POS y no se mezcla con la mora del 10&nbsp;%.
            </p>
            <div
              style={{
                padding: '0.85rem',
                borderRadius: 10,
                border: '1px solid var(--border-glass)',
                background: 'rgba(255,255,255,0.02)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.65rem',
              }}
            >
              <strong style={{ color: 'var(--text-gold)', fontSize: '0.85rem' }}>Financiación con tarjeta</strong>
              {plans.length ? (
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Plan POS *</label>
                  <select
                    className="form-input"
                    value={planId}
                    onChange={(e) => {
                      setPlanId(e.target.value);
                      setFinancingPercent('');
                      setFinancingFixed('');
                    }}
                  >
                    {plans.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.label}
                        {plan.installments > 1 && !/cuotas/i.test(plan.label) ? ` · ${plan.installments} cuotas` : ''}
                        {paymentPlanIsInterestFree(plan) && !/sin inter[eé]s/i.test(plan.label) ? ' · sin interés' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  No hay planes activos. El superadmin los carga en Configuración.
                </p>
              )}
              {selectedPlan ? (
                <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                  Modalidad del plan:{' '}
                  <strong style={{ color: 'var(--text-primary)' }}>
                    {selectedPlan.financingMode === 'club_keeps' ? 'A · club percibe financiación' : 'B · emisor retiene'}
                  </strong>
                  {' '}(no la cambia el operador de caja).
                </p>
              ) : null}
              {paymentPlanIsInterestFree(selectedPlan) ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  Sin interés. El cupón es el importe de este cobro.
                </p>
              ) : null}
              {selectedPlan?.allowOperatorOverride && (selectedPlan.installments || 1) > 1 && !paymentPlanIsInterestFree(selectedPlan) ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
                  <label className="form-group" style={{ margin: 0 }}>
                    <span className="form-label">% financiación</span>
                    <input
                      className="form-input"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={financingPercent}
                      placeholder={selectedPlan.financingPercent != null ? String(selectedPlan.financingPercent) : '0'}
                      onChange={(e) => {
                        setFinancingPercent(e.target.value);
                        if (e.target.value !== '') setFinancingFixed('');
                      }}
                    />
                  </label>
                  <label className="form-group" style={{ margin: 0 }}>
                    <span className="form-label">Importe fijo</span>
                    <input
                      className="form-input"
                      type="number"
                      min="0"
                      step="0.01"
                      value={financingFixed}
                      placeholder={selectedPlan.financingFixed != null ? String(selectedPlan.financingFixed) : '0'}
                      onChange={(e) => {
                        setFinancingFixed(e.target.value);
                        if (e.target.value !== '') setFinancingPercent('');
                      }}
                    />
                  </label>
                </div>
              ) : null}
              {posFinancingError && <p role="alert" style={{ margin: 0, color: '#ef4444', fontSize: '0.82rem' }}>
                {posFinancingError}
              </p>}
              {posFinancingPreview ? (
                <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'grid', gap: 4 }}>
                  <div>Importe a deuda del club: <strong style={{ color: 'var(--text-primary)' }}>{formatCurrency(cash)}</strong></div>
                  <div>Capital para financiación: <strong style={{ color: 'var(--text-primary)' }}>{formatCurrency(posFinancingPreview.base)}</strong></div>
                  {posFinancingPreview.surchargeAmount > 0 ? (
                    <div>Recargo incluido, sin financiación: <strong style={{ color: 'var(--text-primary)' }}>{formatCurrency(posFinancingPreview.surchargeAmount)}</strong></div>
                  ) : null}
                  <div>Financiación tarjeta: <strong style={{ color: 'var(--text-primary)' }}>{formatCurrency(posFinancingPreview.financingAmount)}</strong></div>
                  <div>Total cupón calculado: <strong style={{ color: 'var(--emerald-accent)' }}>{formatCurrency(posFinancingPreview.voucherTotal)}</strong></div>
                  {posFinancingPreview.installments > 1 ? (
                    <div>
                      Cuota tarjeta est. ({posFinancingPreview.installments}):{' '}
                      <strong style={{ color: 'var(--text-primary)' }}>
                        {formatCurrency(posFinancingPreview.installmentAmount)}
                      </strong>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {posFinancingPreview?.financingAmount > 0.009 ? (
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                  <input
                    type="checkbox"
                    checked={confirmPosTotal}
                    onChange={(e) => setConfirmPosTotal(e.target.checked)}
                    style={{ marginTop: 2 }}
                  />
                  <span>
                    Confirmo el total del cupón {formatCurrency(posFinancingPreview.voucherTotal)}
                    {' '}(deuda neta + financiación de tarjeta).
                  </span>
                </label>
              ) : null}
            </div>
          </div>
        )}

        {isMixed ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
            {acceptsMixedAmount && (
              <>
                <label className="form-group" style={{ marginBottom: 0 }}>
                  <span className="form-label">Importe del cobro mixto *</span>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    max={quotedAmount}
                    step="0.01"
                    inputMode="decimal"
                    value={mixedAmountInput ?? String(quotedAmount)}
                    onChange={(event) => {
                      setMixedAmountInput(event.target.value);
                      setError('');
                    }}
                  />
                </label>
                <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  Importe a acreditar: <strong>{formatCurrency(cash)}</strong>.
                  {amount > 0 && amount + 0.009 < quotedAmount
                    ? ` Quedarán ${formatCurrency(money(quotedAmount - amount))} pendientes.`
                    : ' Cubre la deuda seleccionada.'}
                </p>
              </>
            )}
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              Combiná medios. La suma debe ser {formatCurrency(cash)}.
              QR Mercado Pago one-shot no entra en el mixto. En Pago POS el cupón DATA puede ser mayor al imputado.
            </p>
            {mixLines.map((line, index) => {
              const lineNeedsReceipt = duesMethodNeedsReceipt(line.method);
              return (
                <div
                  key={line.key}
                  role="group"
                  aria-label={`Pago ${index + 1}`}
                  style={{
                    padding: '0.85rem',
                    borderRadius: 10,
                    border: '1px solid var(--border-glass)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.55rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                    <strong style={{ color: 'var(--text-gold)', fontSize: '0.82rem' }}>Medio {index + 1}</strong>
                    {mixLines.length > 2 ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setMixLines((prev) => prev.filter((row) => row.key !== line.key))}
                      >
                        Quitar
                      </button>
                    ) : null}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
                    <label className="form-group" style={{ margin: 0 }}>
                      <span className="form-label">Medio</span>
                      <select
                        className="form-input"
                        value={line.method}
                        onChange={(e) => patchMixLine(line.key, {
                          method: e.target.value,
                          receiptFile: null,
                          receiptName: '',
                          receiptPreview: '',
                          receiptParse: null,
                          planId: isCardPosDuesMethod(e.target.value) && plans[0] ? plans[0].id : '',
                        })}
                      >
                        {MIX_METHOD_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                      </select>
                    </label>
                    <label className="form-group" style={{ margin: 0 }}>
                      <span className="form-label">Importe</span>
                      <input
                        className="form-input"
                        type="number"
                        min="0"
                        step="0.01"
                        value={line.amount}
                        onChange={(e) => patchMixLine(line.key, {
                          amount: e.target.value,
                          capitalAmount: '',
                          surchargeAmount: '',
                        })}
                      />
                    </label>
                  </div>
                  {money(split.surcharge || 0) > 0.009 ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                      <label className="form-group" style={{ margin: 0 }}>
                        <span className="form-label">Capital del tramo</span>
                        <input
                          className="form-input"
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.capitalAmount}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const num = Number(raw);
                            const lineAmt = money(line.amount);
                            const patch = { capitalAmount: raw };
                            if (raw !== '' && Number.isFinite(num) && num >= 0 && lineAmt > 0 && num <= lineAmt + 0.009) {
                              patch.surchargeAmount = String(money(Math.max(0, lineAmt - num)));
                            }
                            patchMixLine(line.key, patch);
                          }}
                        />
                      </label>
                      <label className="form-group" style={{ margin: 0 }}>
                        <span className="form-label">Mora del tramo</span>
                        <input
                          className="form-input"
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.surchargeAmount}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const num = Number(raw);
                            const lineAmt = money(line.amount);
                            const patch = { surchargeAmount: raw };
                            if (raw !== '' && Number.isFinite(num) && num >= 0 && lineAmt > 0 && num <= lineAmt + 0.009) {
                              patch.capitalAmount = String(money(Math.max(0, lineAmt - num)));
                            }
                            patchMixLine(line.key, patch);
                          }}
                        />
                      </label>
                    </div>
                  ) : null}
                  {duesMethodUsesBank(line.method) ? (
                    <label className="form-group" style={{ margin: 0 }}>
                      <span className="form-label">Alias</span>
                      <select
                        className="form-input"
                        value={line.bankId}
                        onChange={(e) => patchMixLine(line.key, { bankId: e.target.value })}
                      >
                        {CLUB_BANK_ACCOUNTS.map((b) => (
                          <option key={b.id} value={b.id}>{b.alias || b.name}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {isCardPosDuesMethod(line.method) && plans.length ? (
                    <>
                      <label className="form-group" style={{ margin: 0 }}>
                        <span className="form-label">Plan POS</span>
                        <select
                          className="form-input"
                          value={line.planId || plans[0]?.id || ''}
                          onChange={(e) => patchMixLine(line.key, {
                            planId: e.target.value,
                            financingPercent: '',
                            financingFixed: '',
                          })}
                        >
                          {plans.map((plan) => (
                            <option key={plan.id} value={plan.id}>{plan.label}</option>
                          ))}
                        </select>
                      </label>
                      {(() => {
                        const { plan: mixPlan, financing: mixFin, financingBase, surchargeOnCard,
                          error: mixError, confirmationKey } = mixPosPreviews.get(line.key);
                        return (
                          <>
                            {mixPlan?.allowOperatorOverride && (mixPlan.installments || 1) > 1 && !paymentPlanIsInterestFree(mixPlan) ? (
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                                <label className="form-group" style={{ margin: 0 }}>
                                  <span className="form-label">% financ.</span>
                                  <input
                                    className="form-input"
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="0.01"
                                    value={line.financingPercent || ''}
                                    onChange={(e) => patchMixLine(line.key, {
                                      financingPercent: e.target.value,
                                      financingFixed: e.target.value !== '' ? '' : line.financingFixed,
                                    })}
                                  />
                                </label>
                                <label className="form-group" style={{ margin: 0 }}>
                                  <span className="form-label">Fijo</span>
                                  <input
                                    className="form-input"
                                    type="number"
                                    min="0"
                                    step="0.01"
                                    value={line.financingFixed || ''}
                                    onChange={(e) => patchMixLine(line.key, {
                                      financingFixed: e.target.value,
                                      financingPercent: e.target.value !== '' ? '' : line.financingPercent,
                                    })}
                                  />
                                </label>
                              </div>
                            ) : null}
                            {mixError && <p role="alert" style={{ margin: 0, color: '#ef4444', fontSize: '0.82rem' }}>
                              Pago {index + 1}: {mixError}
                            </p>}
                            {mixFin ? (
                              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                Cupón {formatCurrency(mixFin.voucherTotal)}
                                {surchargeOnCard > 0.009
                                  ? ` · capital ${formatCurrency(financingBase)} + mora ${formatCurrency(surchargeOnCard)}`
                                  : ` · capital ${formatCurrency(financingBase)}`}
                                {mixFin.financingAmount > 0.009
                                  ? ` · financ. ${formatCurrency(mixFin.financingAmount)}`
                                  : ''}
                                {mixFin.installments > 1
                                  ? ` · ${mixFin.installments}× ~${formatCurrency(mixFin.installmentAmount)}`
                                  : ''}
                              </p>
                            ) : null}
                            {mixFin?.financingAmount > 0.009 ? (
                              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '0.78rem' }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(confirmationKey && line.confirmedPosTotal === confirmationKey)}
                                  onChange={(e) => patchMixLine(line.key, {
                                    confirmedPosTotal: e.target.checked ? confirmationKey : null,
                                  })}
                                  style={{ marginTop: 2 }}
                                />
                                <span>Confirmo total cupón POS del tramo {index + 1}: {formatCurrency(mixFin.voucherTotal)}</span>
                              </label>
                            ) : null}
                          </>
                        );
                      })()}
                    </>
                  ) : null}
                  {lineNeedsReceipt ? (
                    <div>
                      <ReceiptModeSwitch
                        mode={line.receiptMode === 'manual' ? 'manual' : 'file'}
                        onChange={(next) => setMixReceiptMode(line.key, next)}
                      />
                      {line.receiptMode === 'manual' ? (
                        <p style={{ margin: '0 0 0.35rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                          Cargá los datos del comprobante. La referencia es obligatoria.
                        </p>
                      ) : (
                        <>
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '0.7rem 0.85rem',
                              borderRadius: 10,
                              border: '1px dashed var(--border-glass)',
                              cursor: 'pointer',
                              color: 'var(--text-secondary)',
                              fontSize: '0.82rem',
                            }}
                          >
                            <Upload size={14} color="var(--text-gold)" />
                            {line.receiptName || 'Adjuntar imagen o PDF'}
                            <input
                              type="file"
                              accept="image/*,.pdf,application/pdf"
                              onChange={(e) => handleMixReceipt(line.key, e)}
                              style={{ display: 'none' }}
                            />
                          </label>
                          {line.receiptPreview ? (
                            <img
                              src={line.receiptPreview}
                              alt=""
                              style={{ marginTop: 8, maxWidth: '100%', maxHeight: 120, borderRadius: 8, border: '1px solid var(--border-glass)' }}
                            />
                          ) : null}
                        </>
                      )}
                      <ReceiptParsePanel
                        parse={line.receiptParse}
                        reading={line.reading}
                        amount={Number(line.amount) || 0}
                        formatCurrency={formatCurrency}
                        paymentTolerance={paymentTolerance}
                        onChange={(next) => patchMixLine(line.key, { receiptParse: next })}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setMixLines((prev) => [...prev, emptyMixLine('efectivo')])}
              >
                Agregar medio
              </button>
              <span style={{
                fontSize: '0.85rem',
                color: Math.abs(mixTotal - cash) > 0.009 ? '#ef4444' : 'var(--emerald-accent)',
              }}>
                Suma {formatCurrency(mixTotal)}
                {Math.abs(mixTotal - cash) > 0.009 ? ` · falta ${formatCurrency(cash - mixTotal)}` : ' · ok'}
              </span>
            </div>
          </div>
        ) : null}

        {needsReceipt && !isMixed ? (
          <div className="form-group" style={{ marginBottom: '1rem' }}>
            <label className="form-label">Comprobante *</label>
            {seededAttachment && !receiptFile ? (
              <div
                style={{
                  marginBottom: '0.65rem',
                  padding: '0.75rem 0.85rem',
                  borderRadius: 10,
                  border: '1px solid color-mix(in srgb, var(--emerald-accent) 35%, var(--border-glass))',
                  background: 'color-mix(in srgb, var(--emerald-accent) 10%, transparent)',
                }}
              >
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                  {sourceNotice || 'Comprobante enviado por el socio desde la app.'}
                </p>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                  {seededAttachment.name || receiptName || 'Comprobante'} · listo para imputar
                </p>
                {seedPreviewUrl ? (
                  <a
                    href={seedPreviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{ display: 'inline-block', marginTop: 8, fontSize: '0.8rem', color: 'var(--emerald-accent)' }}
                  >
                    Ver comprobante
                  </a>
                ) : null}
              </div>
            ) : null}
            <ReceiptModeSwitch
              mode={receiptMode}
              onChange={(next) => {
                setError('');
                if (next === 'manual') beginManualReceipt();
                else beginFileReceipt();
              }}
            />
            {receiptMode === 'manual' ? (
              <p style={{ margin: '0 0 0.35rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                Cargá los datos del comprobante. La referencia es obligatoria.
              </p>
            ) : (
              <>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '0.85rem 1rem',
                    borderRadius: 10,
                    border: '1px dashed var(--border-glass)',
                    cursor: 'pointer',
                    color: 'var(--text-secondary)',
                    fontSize: '0.88rem',
                  }}
                >
                  <Upload size={16} color="var(--text-gold)" />
                  {seededAttachment && !receiptFile
                    ? 'Reemplazar comprobante (opcional)'
                    : (receiptName || 'Adjuntar imagen o PDF del comprobante')}
                  <input
                    type="file"
                    accept="image/*,.pdf,application/pdf"
                    onChange={handleReceipt}
                    style={{ display: 'none' }}
                  />
                </label>
                {(receiptPreview || (seededAttachment && seedPreviewUrl && !/\.pdf$/i.test(seededAttachment.name || ''))) && (
                  <img
                    src={receiptPreview || seedPreviewUrl}
                    alt="Vista previa del comprobante"
                    style={{ marginTop: 8, maxWidth: '100%', maxHeight: 160, borderRadius: 8, border: '1px solid var(--border-glass)' }}
                  />
                )}
              </>
            )}
            <ReceiptParsePanel
              parse={receiptParse}
              reading={readingReceipt}
              amount={cash}
              formatCurrency={formatCurrency}
              paymentTolerance={paymentTolerance}
              monthNote={receiptMonthMatch?.ok
                ? `Corresponde a ${duesMonthsPhrase(receiptMonthMatch.dates)}.`
                : (receiptMonthMatch?.reason || '')}
              onChange={setReceiptParse}
            />
          </div>
        ) : null}

        {method === 'mercadopago' && (
          <div style={{ marginBottom: '1rem' }}>
            {selectedTennisOnly && discountValue > 0 ? (
              <p role="alert">El QR del abono de tenis usa el saldo deportivo liquidado. Quitá el descuento social para generarlo.</p>
            ) : null}
            {discountValue > 0.009 && discountDetail.trim().length < 3 ? (
              <p style={{ margin: '0 0 0.6rem', fontSize: '0.84rem', color: 'var(--text-gold)' }}>
                El descuento necesita un detalle para generar el QR.
              </p>
            ) : null}
            {unverifiedTennis && <p role="alert">Revisá los meses seleccionados. El QR requiere un abono pendiente en el libro de tenis.</p>}
            <MercadoPagoCheckout
              kind="dues"
              mode="qr"
              amount={cash}
              discount={discountOver ? 0 : discountValue}
              discountDetail={discountDetail}
              memberNumber={account.memberId}
              beforeStart={onPrepareAccount}
              concept={`${selectedTennisOnly ? 'Abono tenis' : mpScope === 'social_tenis' ? 'Cuota social y abono tenis' : 'Cuota social'} · ${duesMonthsPhrase([...new Set([...selectedSocialDueOns, ...selectedTennisDueOns])]) || account.name || 'socio'}`}
              chargeScope={mpScope}
              chargeBreakdown={selectedTennisDueOns.length ? {
                items: selectedRows.filter((row) => row.kind !== 'advance').map((row) => ({
                  scope: row.rowScope === 'tenis' ? 'abono_tenis' : 'cuota_social',
                  dueOn: String(row.dueOn).slice(0, 10),
                  capital: Number(row.capital) || 0,
                  surcharge: row.rowScope === 'tenis' ? 0 : Number(row.surcharge) || 0,
                })),
              } : null}
              creditApplied={Number(split.creditApplied) || 0}
              member={account}
              disabled={collectionBlocked || unverifiedTennis || (duesExempt && !selectedTennisOnly) || (selectedTennisOnly && discountValue > 0) || cash <= 0 || (!selectedDueOns.length && !periodChoices.length) || discountOver || (discountValue > 0.009 && discountDetail.trim().length < 3)}
              onApproved={() => {
                onConfirm({
                  method: 'mercadopago',
                  alreadyApplied: true,
                  amount: cash,
                  discount: discountOver ? 0 : discountValue,
                  discountDetail,
                  periodDueOns: (tennisOnly || selectedTennisOnly ? selectedTennisDueOns : selectedSocialDueOns).length
                    ? (tennisOnly || selectedTennisOnly ? selectedTennisDueOns : selectedSocialDueOns)
                    : periodChoices.filter((row) => !row.reinstatementCollectionHold && row.kind !== 'advance' && (tennisOnly || selectedTennisOnly ? row.rowScope === 'tenis' : row.rowScope !== 'tenis')).map((row) => String(row.dueOn).slice(0, 10)),
                  chargeScope: selectedTennisOnly ? 'abono_tenis' : mpScope === 'social_tenis' ? 'all' : 'social',
                  ...(selectedTennisDueOns.length
                    ? { tennisPeriodDueOns: selectedTennisDueOns } : {}),
                  duesPaymentPlan: accountBase?.duesPaymentPlan || null,
                  ...collectionBooks,
                  familyReinstatementPlan: account?.familyReinstatementPlan || null,
                });
              }}
            />
          </div>
        )}

        {method !== 'mercadopago' && (
          <div style={{ display: 'grid', gap: '0.65rem', marginBottom: '1rem' }}>
            <label style={{ display: 'grid', gap: '0.3rem' }}>
              Fecha efectiva del pago
              <input
                type="date"
                value={paidOn}
                max={todayISODateAR()}
                disabled={!canBackdate || submitting}
                onChange={(event) => setPaidOn(event.target.value)}
              />
            </label>
            {paidOn && paidOn < todayISODateAR() && (
              <label style={{ display: 'grid', gap: '0.3rem' }}>
                Motivo de la fecha anterior
                <input
                  type="text"
                  value={paidAtReason}
                  minLength={8}
                  required
                  disabled={submitting}
                  onChange={(event) => setPaidAtReason(event.target.value)}
                />
              </label>
            )}
            <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <input
                type="checkbox"
                checked={deliverReceipt}
                disabled={submitting}
                onChange={(event) => setDeliverReceipt(event.target.checked)}
              />
              Enviar comprobante al socio
            </label>
          </div>
        )}
        {error && (
          <p role="alert" style={{ color: '#ef4444', margin: '0 0 0.75rem', fontSize: '0.88rem' }}>{error}</p>
        )}
        </>
        ) : null}

        <div style={{ display: 'flex', gap: '0.65rem', justifyContent: 'flex-end', flexWrap: 'wrap', borderTop: '1px solid var(--border-glass)', paddingTop: '1rem' }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            {isClear ? 'Cerrar' : 'Cancelar'}
          </button>
          {!isClear && method !== 'mercadopago' ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleConfirm}
              disabled={
                hydrating
                || submitting
                || collectionBlocked
                || Boolean(posPreviewError)
                || (tennisReview > 0 && !selectedRows.length)
                || noticeBlocked
                || readingReceipt
                || mixReading
                || (!periodChoices.length)
                || (!isOnAccount && !selectedRows.length)
                || (isOnAccount ? !(onAccountAmount > 0.009) : (!selectedDueOns.length && !periodChoices.length))
                || (isOnAccount && discountOver)
                || (isOnAccount && tennisOnly && onAccountAmount > quotedAmount)
                || (acceptsMixedAmount && (!(amount > 0.009) || amount > quotedAmount + 0.009 || discountOver))
                || (isCardPosDuesMethod(method) && posFinancingPreview?.financingAmount > 0.009 && !confirmPosTotal)
              }
              style={{ minWidth: 160 }}
            >
              {submitting
                ? 'Guardando…'
                : (method === 'efectivo'
                  ? 'Acreditar efectivo'
                  : method === 'a_cuenta'
                    ? 'Registrar a cuenta'
                    : method === 'mixto'
                      ? 'Registrar pago mixto'
                      : method === 'debito'
                        ? 'Registrar débito'
                        : 'Registrar con comprobante')}
            </button>
          ) : null}
        </div>
    </ModalDialog>
  );
}
