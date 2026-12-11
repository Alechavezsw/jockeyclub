import { useEffect, useMemo, useState } from 'react';
import {
  Banknote,
  ChevronLeft,
  ChevronRight,
  Download,
  RefreshCw,
  Search,
  UserPlus,
} from 'lucide-react';
import {
  collectionTennisPeriodChoices,
  duesTennisAbonoAmount,
  memberHasTennisAbono,
  paymentIsTennisAbonoOnly,
  paymentIsVoided,
  toWhatsAppPhone,
} from '../../domain/members/dues';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { getTierDisplayName, getTierMonthlyDues, splitTierDisplayName, tierChipVars } from '../../domain/members/tiers';
import {
  billingAccountMember,
  isFamilyDependent,
  isLiveMember,
  isTitularMember,
  memberMatchesDirectoryQuery,
  memberNumberOf,
} from '../../domain/members/households';
import { persistDuesCollection, recordTennisAbonoCollection } from '../../domain/members/memberPayments';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';
import CollectDuesModal from './CollectDuesModal';
import CollectReceiptActionsBanner from '../erp/CollectReceiptActionsBanner';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';
import { createCoalescedRefresh } from '../../lib/coalescedRefresh';
import TennisEnrollmentDialog from './TennisEnrollmentDialog';

function tennisLines(member) {
  return (member?.feeLedgerLines || []).filter(line => /abono\s+tenis/i.test(String(line.type_label || line.typeLabel || line.type || '')));
}

function paymentIncludesTennis(payment) {
  if (paymentIsTennisAbonoOnly(payment)) return true;
  if (Number(payment?.tennisAmount ?? payment?.meta?.tennisAmount) > 0.009) return true;
  const items = payment?.chargeBreakdown?.items || payment?.meta?.chargeBreakdown?.items || [];
  return items.some(item => item.scope === 'abono_tenis' && Number(item.capital) > 0.009);
}

function latestTennisPayment(account) {
  const history = Array.isArray(account?.paymentHistory) ? account.paymentHistory : [];
  let best = null;
  for (const payment of history) {
    if (paymentIsVoided(payment) || !paymentIncludesTennis(payment)) continue;
    if (!best) {
      best = payment;
      continue;
    }
    const a = `${String(payment.date || '').slice(0, 10)}|${payment.id || ''}`;
    const b = `${String(best.date || '').slice(0, 10)}|${best.id || ''}`;
    if (a > b) best = payment;
  }
  return best;
}

const PAGE_SIZE = 25;

function WhatsAppIcon({ size = 14 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
      />
    </svg>
  );
}

function TennisBallIcon({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="tenisBallBody" cx="34%" cy="30%" r="68%">
          <stop offset="0%" stopColor="#fff8b0" />
          <stop offset="42%" stopColor="#e8d84a" />
          <stop offset="100%" stopColor="#b7a318" />
        </radialGradient>
        <radialGradient id="tenisBallShade" cx="70%" cy="78%" r="55%">
          <stop offset="0%" stopColor="rgba(70, 55, 0, 0)" />
          <stop offset="100%" stopColor="rgba(55, 42, 0, 0.28)" />
        </radialGradient>
        <linearGradient id="tenisBallSeam" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f7f4e8" />
          <stop offset="100%" stopColor="#d9d2b8" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="18.5" fill="url(#tenisBallBody)" />
      <circle cx="24" cy="24" r="18.5" fill="url(#tenisBallShade)" />
      <path
        d="M11.2 11.4c5.4 3.2 8.9 8.6 8.9 14.6s-3.5 11.4-8.9 14.6"
        fill="none"
        stroke="url(#tenisBallSeam)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <path
        d="M36.8 11.4c-5.4 3.2-8.9 8.6-8.9 14.6s3.5 11.4 8.9 14.6"
        fill="none"
        stroke="url(#tenisBallSeam)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <ellipse cx="17.5" cy="15.5" rx="5.2" ry="3.4" fill="rgba(255,255,255,0.38)" transform="rotate(-28 17.5 15.5)" />
    </svg>
  );
}

function TierChip({ tier, catalog }) {
  const name = getTierDisplayName(tier, catalog);
  const { main, sub } = splitTierDisplayName(name);
  return (
    <span className="tier-chip is-compact" style={tierChipVars(tier, catalog)} title={name}>
      <span className="tier-chip-main">{main}</span>
      {sub ? <span className="tier-chip-sub">{sub}</span> : null}
    </span>
  );
}

function standingLabel(standing) {
  if (standing === 'mora') return 'Mora';
  if (standing === 'deuda') return 'Deuda';
  return 'Al día';
}

/**
 * Escritorio Tenis: padrón de abono tenis.
 * El cobro sigue la cuenta donde está liquidado el abono, sin mora social.
 */
export default function TenisMembersPanel({
  members = [],
  membersLoading = false,
  setMembers,
  addJournalEntry,
  onAccountEntry,
  onSendMessage,
  formatCurrency,
  onOpenProfile,
  canEnroll = false,
  onCreateMember,
  tierCatalog = [],
  paymentPlans = [],
  paymentTolerance = 1000,
}) {
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [page, setPage] = useState(0);
  const [collectTarget, setCollectTarget] = useState(null);
  const [flash, setFlash] = useState('');
  const [receiptBanner, setReceiptBanner] = useState(null);
  const [pdfBusyId, setPdfBusyId] = useState('');
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [ledgerByNumber, setLedgerByNumber] = useState({});
  const [tennisOwnersByNumber, setTennisOwnersByNumber] = useState({});
  const [ledgerReady, setLedgerReady] = useState(!isSupabaseConfigured);
  const [ledgerError, setLedgerError] = useState('');
  const [refreshVersion, setRefreshVersion] = useState(0);
  const memberDataRevision = useMemberDataRevision();

  useEffect(() => {
    const refresh = createCoalescedRefresh(() => setRefreshVersion(value => value + 1), { waitMs: 200 });
    const visible = () => { if (document.visibilityState !== 'hidden') refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      refresh.stop();
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setLedgerReady(true);
      return undefined;
    }
    if (typeof repos.listTennisMemberAccounts !== 'function') {
      setLedgerReady(false);
      setLedgerError('No se pudo leer el detalle de tenis. Actualizá la aplicación.');
      return undefined;
    }
    let cancelled = false;
    setLedgerReady(false);
    setLedgerError('');
    repos.listTennisMemberAccounts()
      .then((accounts) => {
        if (cancelled) return;
        // [] también es una respuesta: no recuperar un saldo viejo de la ficha.
        const map = {};
        const owners = {};
        for (const account of accounts) {
          const number = String(account.memberNumber);
          map[number] = account.feeLedgerLines;
          owners[number] = account.tennisBillingOwner;
        }
        setLedgerByNumber(map);
        setTennisOwnersByNumber(owners);
        setLedgerReady(true);
      })
      .catch((error) => {
        if (!cancelled) setLedgerError(error?.message || 'No se pudo leer el saldo de tenis.');
      });
    return () => { cancelled = true; };
  }, [memberDataRevision, refreshVersion]);

  const tennisRows = useMemo(() => {
    const today = new Date();
    const list = members || [];
    return list
      .filter((m) => {
        if (!isLiveMember(m)) return false;
        const reported = Object.hasOwn(ledgerByNumber, String(memberNumberOf(m)));
        if (isSupabaseConfigured && ledgerReady) return reported;
        return reported || memberHasTennisAbono(m) || tennisLines(m).length > 0;
      })
      .map((m) => {
        const ownLines = isSupabaseConfigured
          ? ledgerByNumber[String(memberNumberOf(m))] || [] : tennisLines(m);
        const principal = billingAccountMember(m, list) || m;
        const principalLines = isSupabaseConfigured
          ? ledgerByNumber[String(memberNumberOf(principal))] || [] : tennisLines(principal);
        const number = String(memberNumberOf(m));
        const billingOwner = Object.hasOwn(tennisOwnersByNumber, number)
          ? tennisOwnersByNumber[number] : (m.tennisBillingOwner ?? m.meta?.tennisBillingOwner);
        const personal = billingOwner === 'member' || ownLines.length > 0;
        // Los abonos nuevos son personales. Los cargos antiguos del titular
        // conservan su cuenta real hasta que se migren expresamente.
        const owner = personal || !principalLines.length ? m : principal;
        const ledgerLines = owner === m ? ownLines : principalLines;
        const account = { ...owner, feeLedgerLines: ledgerLines };
        const tennisAmount = Number(duesTennisAbonoAmount(m, today))
          || (ledgerLines.length ? Number(getTierMonthlyDues('abono_tenis', tierCatalog)) || 0 : 0);
        const dependent = isFamilyDependent(m) || !isTitularMember(m);
        const tennisOpen = ledgerReady
          ? collectionTennisPeriodChoices(account, today, { monthlyAmount: tennisAmount })
          : [];
        const lastTennisPayment = latestTennisPayment(account);
        return {
          ...m,
          tennisAmount,
          account,
          accountId: account.memberId || account.id,
          accountName: account.name || '',
          accountNumber: memberNumberOf(account) || '',
          lastTennisPayment,
          role: dependent ? 'familiar' : 'titular',
          tennisPending: tennisOpen.length > 0,
          tennisOpenAmount: tennisOpen.reduce((sum, row) => sum + (Number(row.capital) || 0), 0),
        };
      })
      .toSorted((a, b) => (Number(b.tennisPending) - Number(a.tennisPending))
        || ((Number(b.tennisOpenAmount) || 0) - (Number(a.tennisOpenAmount) || 0))
        || String(a.name || '').localeCompare(String(b.name || ''), 'es'));
  }, [members, ledgerByNumber, ledgerReady, tennisOwnersByNumber, tierCatalog]);

  const titulares = useMemo(
    () => tennisRows.filter((m) => m.role === 'titular'),
    [tennisRows],
  );
  const familiares = useMemo(
    () => tennisRows.filter((m) => m.role === 'familiar'),
    [tennisRows],
  );
  const withDebt = useMemo(
    () => tennisRows.filter((m) => (Number(m.tennisOpenAmount) || 0) > 0),
    [tennisRows],
  );
  const monthTotal = useMemo(
    () => tennisRows.reduce((sum, m) => sum + (Number(m.tennisAmount) || 0), 0),
    [tennisRows],
  );
  const debtTotal = useMemo(() => {
    const seen = new Set();
    let sum = 0;
    for (const row of withDebt) {
      const key = String(row.accountId || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      sum += Number(row.tennisOpenAmount) || 0;
    }
    return sum;
  }, [withDebt]);
  const accountsWithDebt = useMemo(() => {
    const seen = new Set();
    let n = 0;
    for (const row of withDebt) {
      const key = String(row.accountId || '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      n += 1;
    }
    return n;
  }, [withDebt]);

  const filtered = useMemo(() => {
    let list = tennisRows;
    if (kindFilter === 'titular') list = titulares;
    else if (kindFilter === 'familiar') list = familiares;
    else if (kindFilter === 'debt') list = withDebt;
    const q = query.trim();
    if (q) {
      list = list.filter((m) => (
        memberMatchesDirectoryQuery(m, q)
        || memberMatchesDirectoryQuery(m.account, q)
      ));
    }
    return list;
  }, [tennisRows, titulares, familiares, withDebt, kindFilter, query]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageRows = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const canCollect = typeof setMembers === 'function';

  const handleEnrolled = (result) => {
    const saved = result.member;
    setMembers?.((current) => {
      const existing = (current || []).find(row => row.id === saved.id || memberNumberOf(row) === memberNumberOf(saved));
      return existing
        ? current.map(row => row === existing ? { ...row, ...saved } : row)
        : [saved, ...(current || [])];
    }, { alreadyPersisted: true });
    setEnrollmentOpen(false);
    setKindFilter('all');
    setQuery(String(memberNumberOf(saved)));
    setPage(0);
    setFlash(result.createdCharge
      ? `${saved.name} agregado a tenis · ${formatCurrency(result.amount)} pendientes del mes actual.`
      : `${saved.name} ya tiene su abono de tenis registrado.`);
    setRefreshVersion(value => value + 1);
  };

  const setFilter = (next) => {
    setKindFilter((cur) => (cur === next && next !== 'all' ? 'all' : next));
    setPage(0);
  };

  const handleDownloadTennisReceipt = async (account, payment) => {
    if (!account || !payment) return;
    const key = String(payment.id || payment.receiptNumber || account.memberId || '');
    setPdfBusyId(key);
    try {
      await downloadPaymentReceiptPdf({ member: account, payment });
    } catch (err) {
      window.alert(err?.message || 'No se pudo generar el PDF del abono tenis.');
    } finally {
      setPdfBusyId('');
    }
  };

  const handleConfirmCollect = async (payload) => {
    if (!collectTarget?.account) return;
    const account = collectTarget.account;
    if (payload?.alreadyApplied) {
      if (isSupabaseConfigured && account.id && typeof repos.getMember === 'function') {
        try {
          const fresh = await repos.getMember(account.id, { withPayments: true });
          if (fresh) setMembers?.(current => current.map(row => row.id === fresh.id ? fresh : row), { alreadyPersisted: true });
        } catch { /* El libro se relee abajo; un error de lectura no anula el pago acreditado. */ }
      }
      setRefreshVersion(value => value + 1);
      setCollectTarget(null);
      setFlash(`Pago de Mercado Pago acreditado · ${account.name}`);
      window.setTimeout(() => setFlash(''), 5000);
      return;
    }
    const result = recordTennisAbonoCollection(account, {
      ...payload,
      members,
      paymentPlans,
      monthlyAmount: collectTarget.tennisAmount,
    });
    const saved = await persistDuesCollection(result, {
      setMembers,
      addJournalEntry,
      onAccountEntry,
    });
    const paidMember = saved?.member || result.member;
    const payment = saved?.payment || result.payment;
    void deliverPaymentReceipt({
      member: paidMember,
      payment,
      onSendMessage,
      kind: 'cuota',
      deliverReceipt: payload.deliverReceipt,
    });
    setCollectTarget(null);
    setRefreshVersion(value => value + 1);
    setReceiptBanner({ member: paidMember, payment });
    setFlash(`Abono tenis · ${formatCurrency(payment.amount)} · ${paidMember.name}`);
    window.setTimeout(() => setFlash(''), 5000);
  };

  return (
    <div className="fade-in glass-card tenis-desk">
      <header className="tenis-desk__hero">
        <div className="tenis-desk__hero-copy">
          <span className="tenis-desk__icon" aria-hidden="true">
            <TennisBallIcon size={30} />
          </span>
          <div>
            <h2 className="tenis-desk__title">Tenis</h2>
          </div>
        </div>
        <div className="tenis-desk__kpis" aria-label="Resumen tenis">
          <div className="tenis-desk__kpi">
            <span>Abonos</span>
            <strong className="tabular-nums">{tennisRows.length.toLocaleString('es-AR')}</strong>
          </div>
          <div className="tenis-desk__kpi">
            <span>Mes</span>
            <strong className="tabular-nums">{formatCurrency(monthTotal)}</strong>
          </div>
          <div className="tenis-desk__kpi is-debt">
            <span>Abono pendiente</span>
            <strong className="tabular-nums">{ledgerReady ? accountsWithDebt.toLocaleString('es-AR') : '—'}</strong>
          </div>
        </div>
      </header>

      <div className="tenis-desk__management">
        {canEnroll ? <button type="button" className="btn btn-primary" onClick={() => setEnrollmentOpen(true)}><UserPlus size={16} /> Agregar a tenis</button> : null}
        {canEnroll && onCreateMember ? <button type="button" className="btn btn-secondary" onClick={onCreateMember}>Nuevo socio</button> : null}
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefreshVersion(value => value + 1)}><RefreshCw size={14} /> Actualizar</button>
      </div>

      {ledgerError ? <div className="tenis-desk__ledger-error" role="alert"><p>{ledgerError} Los saldos están sin verificar.</p><button type="button" className="btn btn-secondary btn-sm" onClick={() => setRefreshVersion(value => value + 1)}>Reintentar</button></div> : null}

      {flash ? <p className="dues-flash" role="status">{flash}</p> : null}
      {receiptBanner?.payment ? (
        <CollectReceiptActionsBanner
          member={receiptBanner.member}
          payment={receiptBanner.payment}
          message={`Abono tenis cobrado · ${formatCurrency(receiptBanner.payment.amount)} · ${receiptBanner.member?.name || 'Socio'}`}
          onSendMessage={onSendMessage}
          formatCurrency={formatCurrency}
          onClose={() => setReceiptBanner(null)}
        />
      ) : null}

      <div className="members-panel-rail tenis-desk__filters" role="group" aria-label="Filtros tenis">
        <button type="button" className={`members-panel-tab${kindFilter === 'all' ? ' is-on' : ''}`} style={{ '--panel-accent': 'var(--emerald-accent)' }} onClick={() => setFilter('all')}>
          <span>Todos</span><b>{tennisRows.length}</b>
        </button>
        <button type="button" className={`members-panel-tab${kindFilter === 'titular' ? ' is-on' : ''}`} style={{ '--panel-accent': 'var(--emerald-accent)' }} onClick={() => setFilter('titular')}>
          <span>Titulares</span><b>{titulares.length}</b>
        </button>
        <button type="button" className={`members-panel-tab${kindFilter === 'familiar' ? ' is-on' : ''}`} style={{ '--panel-accent': 'var(--emerald-accent)' }} onClick={() => setFilter('familiar')}>
          <span>Grupo familiar</span><b>{familiares.length}</b>
        </button>
        <button type="button" className={`members-panel-tab${kindFilter === 'debt' ? ' is-on' : ''}`} style={{ '--panel-accent': '#b4534a' }} onClick={() => setFilter('debt')}>
          <span>Abono pendiente</span><b>{ledgerReady ? accountsWithDebt : '—'}</b>
          <span className="tenis-desk__debt-note">{ledgerReady ? formatCurrency(debtTotal) : '…'}</span>
        </button>
      </div>

      <div className="tenis-desk__toolbar">
        <label className="tenis-desk__search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            className="form-input"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
            placeholder="Nombre, Nº o DNI…"
            aria-label="Buscar abono tenis"
          />
        </label>
        <p className="tenis-desk__count">
          {membersLoading ? 'Cargando…' : `${filtered.length.toLocaleString('es-AR')} en la lista`}
        </p>
      </div>

      <div className="table-responsive tenis-desk__wrap">
        <table className="admin-table tenis-desk__table">
          <thead>
            <tr>
              <th>Socio</th>
              <th>Cuenta</th>
              <th>Categoría</th>
              <th className="tenis-desk__num">Abono</th>
              <th className="tenis-desk__num">Saldo tenis</th>
              <th>Acciones</th>
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="tenis-desk__empty">
                  {membersLoading ? 'Cargando…' : 'No hay abonos de tenis con este filtro.'}
                </td>
              </tr>
            ) : pageRows.map((m) => {
              const wa = toWhatsAppPhone(m.phone || m.account?.phone);
              const nro = memberNumberOf(m) || '—';
              const sameAccount = String(m.accountId || '') === String(m.memberId || m.id || '');
              const receipt = m.lastTennisPayment;
              const receiptKey = String(receipt?.id || receipt?.receiptNumber || m.accountId || '');
              const hasActions = Boolean(wa || (canCollect && m.tennisPending) || receipt);
              return (
                <tr key={m.memberId || m.id}>
                  <td>
                    <div className="tenis-desk__who">
                      <button
                        type="button"
                        className="tenis-desk__name"
                        onClick={() => onOpenProfile?.(m.memberId)}
                      >
                        {m.name}
                      </button>
                      <span className="tenis-desk__nro">
                        Nº {nro}
                        {m.role === 'familiar' ? ' · Familiar' : ''}
                      </span>
                    </div>
                  </td>
                  <td>
                    {sameAccount ? (
                      <span className="tenis-desk__account is-self">Cuenta propia</span>
                    ) : (
                      <button
                        type="button"
                        className="tenis-desk__account"
                        onClick={() => onOpenProfile?.(m.accountId)}
                        title={`Cuenta Nº ${m.accountNumber || '—'}`}
                      >
                        {m.accountName || 'Titular'}
                        {m.accountNumber ? (
                          <span className="tenis-desk__nro">Nº {m.accountNumber}</span>
                        ) : null}
                      </button>
                    )}
                  </td>
                  <td><TierChip tier={m.tier} catalog={tierCatalog} /></td>
                  <td className="tenis-desk__num">
                    <div className="tenis-desk__cuota">
                      <strong className="tabular-nums">{formatCurrency(m.tennisAmount)}</strong>
                      <span className="tenis-desk__tag">Sin mora 10 %</span>
                    </div>
                  </td>
                  <td className="tenis-desk__num">
                    <div className="tenis-desk__saldo">
                      <strong className={!ledgerReady ? '' : (m.tennisOpenAmount > 0 ? 'is-debt' : 'is-ok')}>
                        {ledgerReady ? formatCurrency(m.tennisOpenAmount) : '…'}
                      </strong>
                      <span className={`tenis-desk__status is-${!ledgerReady ? 'wait' : (m.tennisOpenAmount > 0 ? 'deuda' : 'al_dia')}`}>
                        {ledgerReady ? standingLabel(m.tennisOpenAmount > 0 ? 'deuda' : 'al_dia') : (ledgerError ? 'Sin verificar' : 'Leyendo')}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div className="tenis-desk__actions">
                      {wa ? (
                        <a
                          href={`https://wa.me/${wa}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm tenis-desk__wa"
                          title={`WhatsApp ${m.phone || m.account?.phone}`}
                          aria-label={`WhatsApp ${m.name}`}
                        >
                          <WhatsAppIcon size={15} />
                        </a>
                      ) : null}
                      {receipt ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm tenis-desk__pdf"
                          disabled={pdfBusyId === receiptKey}
                          title="Descargar recibo de abono tenis"
                          aria-label={`Descargar recibo de ${m.name}`}
                          onClick={() => handleDownloadTennisReceipt(m.account, receipt)}
                        >
                          <Download size={14} />
                          {pdfBusyId === receiptKey ? 'PDF…' : 'Recibo'}
                        </button>
                      ) : null}
                      {canCollect && m.tennisPending ? (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm tenis-desk__collect"
                          onClick={() => setCollectTarget({
                            account: m.account,
                            tennisAmount: m.tennisAmount,
                            personName: m.name,
                          })}
                        >
                          <Banknote size={12} /> Cobrar
                        </button>
                      ) : null}
                      {!hasActions ? (
                        <span className="tenis-desk__idle">—</span>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {filtered.length > PAGE_SIZE ? (
        <div className="dues-section-pager">
          <span className="dues-section-pager-meta">
            {safePage * PAGE_SIZE + 1}–{Math.min(filtered.length, (safePage + 1) * PAGE_SIZE)} de {filtered.length}
          </span>
          <div className="dues-section-pager-btns">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage <= 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft size={14} /> Anterior
            </button>
            <span className="dues-section-pager-page">{safePage + 1} / {totalPages}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
            >
              Siguiente <ChevronRight size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {collectTarget?.account ? (
        <CollectDuesModal
          member={collectTarget.account}
          members={members}
          formatCurrency={formatCurrency}
          onClose={() => setCollectTarget(null)}
          onConfirm={handleConfirmCollect}
          paymentPlans={paymentPlans}
          paymentTolerance={paymentTolerance}
          chargeScope="abono_tenis"
          tennisMonthlyAmount={collectTarget.tennisAmount}
        />
      ) : null}
      {enrollmentOpen && canEnroll ? <TennisEnrollmentDialog members={members} tierCatalog={tierCatalog} formatCurrency={formatCurrency} onClose={() => setEnrollmentOpen(false)} onEnrolled={handleEnrolled} onCreateMember={onCreateMember} /> : null}
    </div>
  );
}
