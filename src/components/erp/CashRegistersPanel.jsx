import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Wallet,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  ClipboardCheck,
  Plus,
  RefreshCw,
  Eye,
  Printer,
  Trash2,
  Search,
  ChevronLeft,
  ChevronRight,
  Landmark,
  Banknote,
  FolderOpen,
  CircleDollarSign,
  Smartphone,
} from 'lucide-react';
import { accountLabel } from '../../domain/accounting/chartOfAccounts';
import {
  getOpenSession,
  sessionExpectedBalance,
  counterpartAccountsForMovement,
  closedSessions,
  isLiquidAccount,
  sessionStatusLabel,
} from '../../domain/accounting/cash';
import {
  cashSeed,
  cashMovementsSeed,
  chequesSeed,
  cashMovementMonthSheets,
  cashMovementMonthLabel,
  filterAccessinCashMovements,
  filterAccessinCheques,
  formatAccessinCashDate,
  mergeAccessinCashMovements,
  paginateCashMovementSheet,
} from '../../domain/accounting/cashLedger';
import { buildLiveCashLedger } from '../../domain/accounting/liveCashLedger';
import { buildCashPaymentDetail } from '../../domain/accounting/cashPaymentDetail';
import {
  autoSendCashPaymentReceipts,
  loadCashReceiptsSentMap,
} from '../../domain/accounting/cashPaymentAutoReceipts';
import { exportCashPaymentPdf } from '../../domain/accounting/exportCashPaymentPdf';
import CashPaymentDetailDialog from './CashPaymentDetailDialog';
import { formatCurrency } from '../../domain/accounting/journal';
import { isSupabaseConfigured } from '../../lib/supabase';
import CashCobranzasSection from './CashCobranzasSection';
import CashBankAccountsSection from './CashBankAccountsSection';
import CashEfectivoRegistroSection from './CashEfectivoRegistroSection';
import CashSupplierPaymentsSection from './CashSupplierPaymentsSection';
import CashDayCalendar from './CashDayCalendar';
import { cobranzasSeed } from '../../domain/accounting/cobranzas';
import { supplierPaymentsSeed } from '../../domain/accounting/supplierPaymentsReport';
import { bankAccountsSeed } from '../../domain/accounting/bankAccounts';
import { formatInstantAR } from '../../lib/arDate';
import { useSnapshotSeed } from '../../hooks/useSnapshots';
import SnapshotGate from '../SnapshotGate';

// Cobranzas, pagos, cuentas y movimientos llegan por props desde el store del ERP.
// El corte Accessin (movimientos) + lo nuevo de la app = libro vivo de migración.
const CASH_SNAPSHOTS = ['accessinCashSnapshot', 'accessinCashMovements', 'accessinCheques'];

const PANEL_TABS = [
  { id: 'ledger', label: 'Saldo y movimientos' },
  { id: 'cobranzas', label: 'Cobranzas' },
  { id: 'supplier_payments', label: 'Pago a proveedores' },
  { id: 'moves', label: 'Operación' },
  { id: 'transfers', label: 'Traspasos' },
  { id: 'closures', label: 'Cierres' },
];

const DEFAULT_RELATED = {
  income: 'coa-4.1.01',
  expense: 'coa-5.1.04',
};

function moveTypeLabel(type) {
  if (type === 'income') return 'Ingreso';
  if (type === 'expense') return 'Egreso';
  if (type === 'transfer_in') return 'Traspaso entrada';
  if (type === 'transfer_out') return 'Traspaso salida';
  return type;
}

function moveTypeColor(type) {
  if (type === 'income' || type === 'transfer_in') return 'var(--emerald-accent)';
  if (type === 'expense' || type === 'transfer_out') return '#f59e0b';
  return 'var(--text-secondary)';
}

function CashBalanceIcon({ kind }) {
  if (kind === 'cash') return <Banknote size={22} />;
  if (kind === 'checks') return <FolderOpen size={22} />;
  if (kind === 'bank') return <Landmark size={22} />;
  if (kind === 'mp') return <Smartphone size={22} />;
  return <CircleDollarSign size={22} />;
}

function formatCashAmount(value, { withArs = false } = {}) {
  const base = formatCurrency(value);
  return withArs ? `${base} (ARS)` : base;
}

function CashMemberCell({ row }) {
  const num = String(row?.memberNumber || row?.memberId || '').replace(/\D/g, '');
  const name = String(row?.memberName || '').trim();
  const porteria = row?.group === 'porteria'
    || /porter[ií]a|estacionamiento|rindió/i.test(`${row?.typeLabel || ''} ${row?.description || ''}`);
  if (!num && !name) return '—';
  if (!num) {
    return porteria ? (
      <span className="cash-lila-porter">
        <small>Rindió</small>
        <strong>{name}</strong>
      </span>
    ) : name;
  }
  return (
    <Link
      to={`/panel/members/${encodeURIComponent(num)}`}
      className="cash-lila-member-link"
      title={`Abrir ficha Nº ${num}`}
    >
      <strong>{name || `Nº ${num}`}</strong>
      {name ? <span className="cash-lila-member-nro">Nº {num}</span> : null}
    </Link>
  );
}

export default function CashRegistersPanel(props) {
  return (
    <SnapshotGate names={CASH_SNAPSHOTS}>
      <CashRegistersContent {...props} />
    </SnapshotGate>
  );
}

function CashRegistersContent({
  cashRegisters,
  cashSessions,
  cashMovements,
  accessinCashMovements = [],
  accessinCheques = chequesSeed().ACCESSIN_CHEQUES,
  accessinCobranzas = cobranzasSeed().ACCESSIN_COBRANZAS,
  accessinSupplierPayments = supplierPaymentsSeed().ACCESSIN_SUPPLIER_PAYMENTS,
  accessinBankAccounts = bankAccountsSeed().ACCESSIN_BANK_ACCOUNTS,
  upsertBankAccount,
  deleteBankAccount,
  addBankAccountEntry,
  chartOfAccounts,
  journalEntries = [],
  otherIncomes = [],
  members = [],
  paymentOrders = [],
  expenses = [],
  openRegister,
  addCashMovement,
  transferCash,
  onNavigate,
  onSendMessage,
}) {
  const { ACCESSIN_CASH_SNAPSHOT } = useSnapshotSeed(CASH_SNAPSHOTS, cashSeed);
  const { ACCESSIN_CHEQUES_AS_OF } = useSnapshotSeed(CASH_SNAPSHOTS, chequesSeed);
  const [pickedRegisterId, setSelectedRegisterId] = useState(cashRegisters[0]?.id || '');
  // Las cajas reales pueden llegar después de montar (base o snapshot): si la elegida ya
  // no está en la lista, se toma la primera.
  const selectedRegisterId = cashRegisters.some((r) => r.id === pickedRegisterId)
    ? pickedRegisterId
    : (cashRegisters[0]?.id || '');
  const [panelTab, setPanelTab] = useState('ledger');
  const [moveForm, setMoveForm] = useState({
    movementType: 'income',
    amount: '',
    concept: '',
    relatedAccountId: DEFAULT_RELATED.income,
  });
  const [transferForm, setTransferForm] = useState({
    toAccountId: 'coa-1.1.03',
    amount: '',
    concept: '',
  });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [ledgerFilter, setLedgerFilter] = useState({
    view: 'movements', // movements | cheques | efectivo_registro | bank_accounts
    walletKind: null,
    walletMatch: null,
    onDate: null,
    query: '',
    showAll: false,
  });
  const [sheetMonth, setSheetMonth] = useState('');
  const [sheetPage, setSheetPage] = useState(1);
  const [calendarMonth, setCalendarMonth] = useState('');
  const [paymentDetail, setPaymentDetail] = useState(null);
  const [autoMailStatus, setAutoMailStatus] = useState('');
  const autoMailRunRef = useRef('');

  useEffect(() => {
    if (typeof window === 'undefined' || window.location.hash !== '#movimientos-de-caja') return undefined;
    setLedgerFilter((current) => (
      current.view === 'movements' && current.showAll && !current.walletKind
        ? current
        : { ...current, view: 'movements', walletKind: null, showAll: true }
    ));
    const timer = window.setTimeout(() => {
      document.getElementById('movimientos-de-caja')?.scrollIntoView({ block: 'start' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!selectedRegisterId || typeof openRegister !== 'function') return undefined;
    if (getOpenSession(cashSessions, selectedRegisterId)) return undefined;
    void openRegister(selectedRegisterId, 0).catch(() => {});
    return undefined;
  }, [selectedRegisterId, cashSessions, openRegister]);

  const [recalcTotal, setRecalcTotal] = useState(null);

  const selectedRegister = cashRegisters.find((r) => r.id === selectedRegisterId);
  const openSession = useMemo(
    () => getOpenSession(cashSessions, selectedRegisterId),
    [cashSessions, selectedRegisterId]
  );

  const expected = openSession ? sessionExpectedBalance(openSession, cashMovements) : 0;
  const sessionMoves = cashMovements.filter((m) => openSession && m.cashSessionId === openSession.id);

  // Corte Accessin (migración): el SnapshotGate no bloquea el mount, así que
  // re-leemos el seed cuando termina de cargar y lo sumamos al store.
  const cutSeed = useSnapshotSeed(
    ['accessinCashMovements'],
    () => cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS,
  );
  const cutMovements = useMemo(
    () => mergeAccessinCashMovements(accessinCashMovements, cutSeed),
    [accessinCashMovements, cutSeed],
  );

  const live = useMemo(
    () => buildLiveCashLedger({
      snapshot: ACCESSIN_CASH_SNAPSHOT,
      movements: cutMovements,
      liveMovements: cashMovements,
      sessions: cashSessions,
      registers: cashRegisters,
      cheques: accessinCheques,
      bankAccounts: accessinBankAccounts,
      journalEntries,
      cobranzas: accessinCobranzas,
      otherIncomes,
      members,
      chartOfAccounts,
    }),
    [
      ACCESSIN_CASH_SNAPSHOT,
      cutMovements,
      cashMovements,
      cashSessions,
      cashRegisters,
      accessinCheques,
      accessinBankAccounts,
      journalEntries,
      accessinCobranzas,
      otherIncomes,
      members,
      chartOfAccounts,
    ],
  );

  const enrichedLedger = live.ledger;
  const activeCalendarMonth = /^\d{4}-\d{2}$/.test(calendarMonth)
    ? calendarMonth
    : (String(live.asOf || '').slice(0, 7) || sheetMonth);

  function showMonth(month) {
    const key = String(month || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(key)) return;
    setSheetMonth(key);
    setSheetPage(1);
    setCalendarMonth(key);
    setLedgerFilter((f) => (
      f.onDate && !String(f.onDate).startsWith(key)
        ? { ...f, onDate: null, showAll: false }
        : f
    ));
  }

  function openDayIncome(date, extra = {}) {
    const day = String(date || '').slice(0, 10);
    const month = day.slice(0, 7);
    setSheetMonth(month);
    setSheetPage(1);
    setCalendarMonth(month);
    setLedgerFilter((f) => ({
      ...f,
      view: 'movements',
      walletKind: extra.walletKind ?? null,
      walletMatch: extra.walletMatch ?? null,
      onDate: day,
      showAll: true,
      query: '',
    }));
    setPanelTab('ledger');
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        document.getElementById('movimientos-de-caja')?.scrollIntoView({ block: 'start' });
      }, 40);
    }
  }

  const balanceCards = useMemo(() => {
    if (recalcTotal == null) return live.cards;
    return live.cards.map((c) => (c.id === 'total' ? { ...c, value: recalcTotal } : c));
  }, [live.cards, recalcTotal]);

  const chequeRows = useMemo(
    () => filterAccessinCheques(accessinCheques, {
      status: 'in_portfolio',
      query: ledgerFilter.query,
    }),
    [accessinCheques, ledgerFilter.query]
  );

  const onDateMonth = String(ledgerFilter.onDate || '').slice(0, 7);
  const pinnedMonth = /^\d{4}-\d{2}$/.test(onDateMonth)
    ? onDateMonth
    : (/^\d{4}-\d{2}$/.test(sheetMonth) ? sheetMonth : '');

  const monthSheets = useMemo(() => {
    const scoped = ledgerFilter.walletKind
      ? enrichedLedger.filter((row) => row.walletKind === ledgerFilter.walletKind)
      : enrichedLedger;
    const sheets = cashMovementMonthSheets(scoped);
    if (/^\d{4}-\d{2}$/.test(pinnedMonth) && !sheets.some((sheet) => sheet.key === pinnedMonth)) {
      sheets.push({
        key: pinnedMonth,
        label: cashMovementMonthLabel(pinnedMonth),
        count: 0,
      });
      sheets.sort((a, b) => b.key.localeCompare(a.key));
    }
    return sheets;
  }, [enrichedLedger, ledgerFilter.walletKind, pinnedMonth]);

  const todayMonth = String(live.asOf || '').slice(0, 7);
  const preferredMonth = pinnedMonth || sheetMonth;
  const activeMonth = monthSheets.some((sheet) => sheet.key === preferredMonth)
    ? preferredMonth
    : (monthSheets.find((sheet) => sheet.key === todayMonth)?.key || monthSheets[0]?.key || '');
  const activeSheet = monthSheets.find((sheet) => sheet.key === activeMonth) || null;
  const activeSheetIndex = monthSheets.findIndex((sheet) => sheet.key === activeMonth);
  const newerSheet = activeSheetIndex > 0 ? monthSheets[activeSheetIndex - 1] : null;
  const olderSheet = activeSheetIndex >= 0 ? monthSheets[activeSheetIndex + 1] || null : null;

  const monthLedgerRows = useMemo(() => {
    const onMonthSheet = ledgerFilter.view !== 'cheques' && Boolean(activeMonth);
    return filterAccessinCashMovements(enrichedLedger, {
      walletKind: ledgerFilter.walletKind,
      walletMatch: ledgerFilter.walletMatch,
      query: ledgerFilter.query,
      onDate: ledgerFilter.onDate,
      monthKey: ledgerFilter.onDate ? null : (onMonthSheet ? activeMonth : null),
      limit: (ledgerFilter.onDate || onMonthSheet) ? null : (ledgerFilter.showAll ? null : 25),
    });
  }, [enrichedLedger, ledgerFilter, activeMonth]);

  const pagedSheet = useMemo(
    () => paginateCashMovementSheet(monthLedgerRows, sheetPage),
    [monthLedgerRows, sheetPage],
  );
  const ledgerRows = activeMonth ? pagedSheet.rows : monthLedgerRows;

  useEffect(() => {
    setSheetPage(1);
  }, [activeMonth, ledgerFilter.walletKind, ledgerFilter.query]);

  useEffect(() => {
    if (sheetPage > pagedSheet.pageCount) setSheetPage(pagedSheet.pageCount);
  }, [sheetPage, pagedSheet.pageCount]);

  const monthAutoRows = useMemo(() => {
    if (!activeMonth) return [];
    return filterAccessinCashMovements(enrichedLedger, {
      monthKey: activeMonth,
      limit: null,
    });
  }, [enrichedLedger, activeMonth]);

  // Regla MP: al abrir la hoja, manda solo los comprobantes de socio pendientes (idempotente).
  useEffect(() => {
    if (!activeMonth || !isSupabaseConfigured) return undefined;
    if (ledgerFilter.view === 'cheques') return undefined;
    if (!monthAutoRows.length) return undefined;
    const runKey = `${activeMonth}:${monthAutoRows.length}`;
    if (autoMailRunRef.current === runKey) return undefined;
    autoMailRunRef.current = runKey;
    let cancelled = false;
    setAutoMailStatus('Enviando comprobantes pendientes…');
    const rows = monthAutoRows;
    (async () => {
      try {
        const sentMap = await loadCashReceiptsSentMap();
        if (cancelled) return;
        const result = await autoSendCashPaymentReceipts({
          movements: rows,
          cobranzas: accessinCobranzas,
          members,
          onSendMessage,
          sentMap,
          shouldCancel: () => cancelled,
          onProgress: (progress) => {
            if (cancelled) return;
            setAutoMailStatus(
              `Comprobantes automáticos: ${progress.emailed} mail · ${progress.messaged} MD · ${progress.index}/${progress.total}`,
            );
          },
        });
        if (cancelled) return;
        if (!result.total) {
          setAutoMailStatus('Comprobantes al día (nada pendiente).');
          return;
        }
        setAutoMailStatus(
          `Comprobantes automáticos: ${result.emailed} por mail`
          + (result.messaged ? ` · ${result.messaged} por MD` : '')
          + (result.skipped ? ` · ${result.skipped} sin contacto` : '')
          + (result.failed ? ` · ${result.failed} con error` : '')
          + (result.remaining ? ` · quedan ${result.remaining} (se siguen al reabrir)` : ''),
        );
        if (result.remaining) autoMailRunRef.current = '';
      } catch {
        if (!cancelled) {
          autoMailRunRef.current = '';
          setAutoMailStatus('');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    activeMonth,
    monthAutoRows,
    accessinCobranzas,
    members,
    onSendMessage,
    ledgerFilter.view,
  ]);

  const relatedAccounts = useMemo(
    () =>
      counterpartAccountsForMovement(
        chartOfAccounts,
        moveForm.movementType,
        selectedRegister?.accountId
      ),
    [chartOfAccounts, moveForm.movementType, selectedRegister?.accountId]
  );

  const transferDestinations = useMemo(() => {
    const exclude = selectedRegister?.accountId;
    return (chartOfAccounts || []).filter(
      (a) => a.isPostable && isLiquidAccount(a) && a.id !== exclude
    );
  }, [chartOfAccounts, selectedRegister?.accountId]);

  const historyClosed = useMemo(
    () =>
      closedSessions(cashSessions).filter(
        (s) => !selectedRegisterId || s.cashRegisterId === selectedRegisterId
      ),
    [cashSessions, selectedRegisterId]
  );

  const transferMoves = useMemo(
    () => cashMovements
      .filter((row) => row.movementType === 'transfer_out' || row.movementType === 'transfer_in')
      .toSorted((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 25),
    [cashMovements],
  );

  useEffect(() => {
    if (!relatedAccounts.length) return;
    const stillValid = relatedAccounts.some((a) => a.id === moveForm.relatedAccountId);
    if (!stillValid) {
      const fallback =
        relatedAccounts.find((a) => a.id === DEFAULT_RELATED[moveForm.movementType])
        || relatedAccounts.find((a) => (
          moveForm.movementType === 'income' ? a.accountType === 'income' : a.accountType === 'expense'
        ))
        || relatedAccounts[0];
      setMoveForm((f) => ({ ...f, relatedAccountId: fallback.id }));
    }
  }, [relatedAccounts, moveForm.movementType, moveForm.relatedAccountId]);

  useEffect(() => {
    if (!transferDestinations.length) return;
    const stillValid = transferDestinations.some((a) => a.id === transferForm.toAccountId);
    if (!stillValid) {
      setTransferForm((f) => ({ ...f, toAccountId: transferDestinations[0].id }));
    }
  }, [transferDestinations, transferForm.toAccountId]);

  const run = (fn) => {
    setError('');
    setMessage('');
    try {
      fn();
    } catch (err) {
      setError(err.message || 'Error en caja');
    }
  };

  const fieldGrid = {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
    gap: '0.75rem',
    alignItems: 'end',
  };

  return (
    <div className="fade-in cash-lila-panel" style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div>
          <h4 className="serif-font" style={{ margin: 0, fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Wallet size={18} /> Cajas
            <span className="suppliers-accessin-badge">{live.asOfLabel}</span>
          </h4>
          <p style={{ margin: '0.35rem 0 0', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Corte Accessin al {live.cutoffLabel || '—'} + movimientos nuevos de la app
            {live.extraCount > 0 ? ` (${live.extraCount} nuevos)` : ''}
            {live.importCount > 0 ? ` · ${live.importCount} débitos importados` : ''}
            . Hoy y mes: {live.monthLabel || 'este mes'}. Efectivo, bancos, MP y cheques por bolsillo.
          </p>
        </div>
        <div className="cash-lila-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setRecalcTotal(live.total);
              setMessage(`Balances al ${live.asOfLabel} · Total ${formatCurrency(live.total)}`);
              setPanelTab('ledger');
            }}
          >
            <RefreshCw size={14} /> Recalcular balances
          </button>
          <button
            type="button"
            className="btn btn-tan btn-sm"
            onClick={() => (typeof onNavigate === 'function' ? onNavigate('other_incomes') : null)}
          >
            <Plus size={14} /> Entradas
          </button>
        </div>
      </div>

      <div className="cash-panel-tabs">
        {PANEL_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`cash-panel-tab${panelTab === tab.id ? ' is-active' : ''}`}
            onClick={() => setPanelTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error && <div style={{ color: '#ef4444', fontSize: '0.9rem' }}>{error}</div>}
      {message && <div style={{ color: 'var(--emerald-accent)', fontSize: '0.9rem' }}>{message}</div>}

      {panelTab === 'ledger' && ledgerFilter.view === 'efectivo_registro' ? (
        <CashEfectivoRegistroSection
          movements={enrichedLedger}
          cobranzas={accessinCobranzas}
          members={members}
          onSendMessage={onSendMessage}
          onBack={() => setLedgerFilter((f) => ({
            ...f,
            view: 'movements',
            walletKind: null,
            showAll: false,
            query: '',
          }))}
        />
      ) : null}

      {panelTab === 'ledger' && ledgerFilter.view === 'bank_accounts' ? (
        <CashBankAccountsSection
          accounts={accessinBankAccounts}
          movements={enrichedLedger}
          members={members}
          onUpsert={(input) => {
            if (!upsertBankAccount) throw new Error('No se puede guardar la cuenta.');
            upsertBankAccount(input);
          }}
          onDelete={(id) => {
            if (!deleteBankAccount) throw new Error('No se puede eliminar la cuenta.');
            deleteBankAccount(id);
          }}
          onAddEntry={(accountId, entry) => {
            if (!addBankAccountEntry) throw new Error('No se puede registrar la entrada.');
            addBankAccountEntry(accountId, entry);
          }}
          onBack={() => setLedgerFilter((f) => ({
            ...f,
            view: 'movements',
            walletKind: null,
            showAll: false,
            query: '',
          }))}
        />
      ) : null}

      {panelTab === 'ledger' && ledgerFilter.view !== 'efectivo_registro' && ledgerFilter.view !== 'bank_accounts' && (
        <>
          <div className="cash-lila-balance-block">
            <div className="cash-day-strip">
              <div className="cash-day-strip-copy">
                <p className="cash-day-strip-kicker">Hoy · {live.asOfLabel}</p>
                <p className="cash-day-strip-lead">
                  Lo que entró hoy por cada bolsillo. Abajo, solo el acumulado de {live.monthLabel || 'este mes'}.
                </p>
              </div>
              <div className="cash-day-strip-total">
                <span className="cash-day-strip-total-label">Ingreso total del día</span>
                <strong className="cash-day-strip-total-value serif-font">
                  {formatCashAmount(live.dayInflow?.total || 0)}
                </strong>
                <span className="cash-day-strip-total-meta">
                  {(live.dayInflow?.count || 0) === 1
                    ? '1 movimiento'
                    : `${live.dayInflow?.count || 0} movimientos`}
                </span>
              </div>
            </div>

            <div className="cash-lila-cards cash-lila-cards--lila cash-lila-cards--four">
              {balanceCards.filter((c) => c.id !== 'total').map((card) => {
                const dayAmount = Number(card.dayInflow) || 0;
                const monthAmount = card.stockIsPortfolio
                  ? Number(card.value) || 0
                  : Number(card.monthInflow) || 0;
                const hasDay = dayAmount > 0;
                return (
                  <button
                    key={card.id}
                    type="button"
                    className={[
                      'cash-pocket-card',
                      card.muted ? 'is-muted' : '',
                      card.id === 'mercadopago' ? 'is-mp' : '',
                      hasDay ? 'has-day' : 'no-day',
                    ].filter(Boolean).join(' ')}
                    onClick={() => {
                      if (card.filter?.onDate) {
                        openDayIncome(card.filter.onDate, {
                          walletKind: card.filter.walletKind || null,
                          walletMatch: card.filter.walletMatch || null,
                        });
                        return;
                      }
                      setLedgerFilter((f) => ({
                        ...f,
                        view: card.filter?.view || 'movements',
                        walletKind: card.filter?.walletKind || null,
                        walletMatch: card.filter?.walletMatch || null,
                        onDate: null,
                        showAll: false,
                        query: '',
                      }));
                    }}
                  >
                    <div className="cash-pocket-card-top">
                      <span className="cash-pocket-card-icon" aria-hidden>
                        <CashBalanceIcon kind={card.icon} />
                      </span>
                      <span className="cash-pocket-card-name">{card.label}</span>
                    </div>

                    <div className="cash-pocket-card-day">
                      <span className="cash-pocket-card-day-label">
                        {hasDay ? 'Ingresó hoy' : 'Hoy sin movimientos'}
                      </span>
                      <strong className={`cash-pocket-card-day-value${hasDay ? '' : ' is-zero'}`}>
                        {hasDay ? `+${formatCashAmount(dayAmount)}` : '$ 0'}
                      </strong>
                      {hasDay ? (
                        <span className="cash-pocket-card-day-meta">
                          {card.dayCount === 1 ? '1 ingreso' : `${card.dayCount || 0} ingresos`}
                          {' · tocá para verlos'}
                        </span>
                      ) : (
                        <span className="cash-pocket-card-day-meta">
                          Sin entradas en este bolsillo hoy
                        </span>
                      )}
                    </div>

                    <div className="cash-pocket-card-stock">
                      <span className="cash-pocket-card-stock-label">
                        {card.stockIsPortfolio
                          ? `Cartera al ${live.asOfLabel}`
                          : `En el mes · ${live.monthLabel || ''}`}
                      </span>
                      <span className="cash-pocket-card-stock-value">
                        {formatCashAmount(monthAmount, { withArs: Boolean(card.currencyHint) })}
                      </span>
                      {!card.stockIsPortfolio && card.monthCount > 0 ? (
                        <span className="cash-pocket-card-stock-meta">
                          {card.monthCount === 1 ? '1 ingreso' : `${card.monthCount} ingresos`}
                          {' del mes'}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="cash-lila-balance-lower">
              {balanceCards.filter((c) => c.id === 'total').map((card) => {
                const dayAmount = Number(card.dayInflow) || 0;
                const monthAmount = Number(card.monthInflow) || 0;
                return (
                  <button
                    key={card.id}
                    type="button"
                    className="cash-pocket-card cash-pocket-card--total has-day"
                    onClick={() => openDayIncome(live.asOf)}
                  >
                    <div className="cash-pocket-card-top">
                      <span className="cash-pocket-card-icon" aria-hidden>
                        <CashBalanceIcon kind="total" />
                      </span>
                      <span className="cash-pocket-card-name">Caja completa</span>
                    </div>
                    <div className="cash-pocket-card-day">
                      <span className="cash-pocket-card-day-label">Ingresó hoy en total</span>
                      <strong className="cash-pocket-card-day-value">
                        {dayAmount > 0 ? `+${formatCashAmount(dayAmount)}` : '$ 0'}
                      </strong>
                      <span className="cash-pocket-card-day-meta">
                        {card.dayCount === 1 ? '1 movimiento' : `${card.dayCount || 0} movimientos`}
                        {' · ver el día'}
                      </span>
                    </div>
                    <div className="cash-pocket-card-stock">
                      <span className="cash-pocket-card-stock-label">
                        En el mes · {live.monthLabel || ''}
                      </span>
                      <span className="cash-pocket-card-stock-value">
                        {formatCashAmount(monthAmount)}
                      </span>
                      {card.monthCount > 0 ? (
                        <span className="cash-pocket-card-stock-meta">
                          {card.monthCount === 1 ? '1 ingreso' : `${card.monthCount} ingresos`}
                          {' del mes'}
                        </span>
                      ) : null}
                    </div>
                  </button>
                );
              })}
              <CashDayCalendar
                ledger={enrichedLedger}
                monthKey={activeCalendarMonth}
                selectedDate={ledgerFilter.onDate || ''}
                today={live.asOf}
                onChangeMonth={showMonth}
                onSelectDay={(date) => openDayIncome(date)}
              />
            </div>
          </div>

          <div id="movimientos-de-caja">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.65rem' }}>
              <div style={{ minWidth: 0 }}>
                <h5 className="cash-lila-section-title" style={{ margin: 0 }}>
                  {ledgerFilter.view === 'cheques'
                    ? `Cheques en cartera · ${formatAccessinCashDate(ACCESSIN_CHEQUES_AS_OF)}`
                    : ledgerFilter.onDate
                      ? `Ingresos del ${formatAccessinCashDate(ledgerFilter.onDate)}`
                      : activeSheet
                        ? `Hoja de ${activeSheet.label}`
                        : 'Movimientos de caja'}
                </h5>
                {autoMailStatus ? (
                  <p style={{ margin: '0.25rem 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                    {autoMailStatus}
                  </p>
                ) : null}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                {(ledgerFilter.walletKind || ledgerFilter.walletMatch || ledgerFilter.onDate || ledgerFilter.view === 'cheques') ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setLedgerFilter((f) => ({
                      ...f,
                      view: 'movements',
                      walletKind: null,
                      walletMatch: null,
                      onDate: null,
                      showAll: false,
                    }))}
                  >
                    Volver a movimientos
                  </button>
                ) : null}
                <label className="cash-lila-search">
                  <Search size={14} />
                  <input
                    className="form-input"
                    placeholder={ledgerFilter.view === 'cheques' ? 'Buscar n°, banco, librador…' : 'Buscar socio, tipo, #'}
                    value={ledgerFilter.query}
                    onChange={(e) => setLedgerFilter((f) => ({ ...f, query: e.target.value }))}
                  />
                </label>
              </div>
            </div>

            {ledgerFilter.view === 'cheques' ? (
              <div className="table-responsive">
                <table className="admin-table cash-lila-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>N° cheque</th>
                      <th>Banco</th>
                      <th>Sucursal</th>
                      <th>Librador</th>
                      <th>Quién entrega</th>
                      <th>Entrada</th>
                      <th>Vencimiento</th>
                      <th>Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {chequeRows.length === 0 ? (
                      <tr>
                        <td colSpan={9} style={{ color: 'var(--text-muted)' }}>
                          Sin cheques en cartera al {formatAccessinCashDate(ACCESSIN_CHEQUES_AS_OF)}.
                        </td>
                      </tr>
                    ) : (
                      chequeRows.map((row) => (
                        <tr key={row.id}>
                          <td>{row.accessinId}</td>
                          <td>{row.checkNumber || '—'}</td>
                          <td>{row.bankName || '—'}</td>
                          <td>{row.bankBranch || '—'}</td>
                          <td>{row.drawer || '—'}</td>
                          <td>{row.deliveredBy || '—'}</td>
                          <td>{formatAccessinCashDate(row.enteredAt)}</td>
                          <td>{formatAccessinCashDate(row.dueAt)}</td>
                          <td style={{ fontWeight: 700, color: 'var(--emerald-accent)' }}>
                            {formatCurrency(row.amount)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <>
                {activeSheet ? (
                  <div className="cash-month-sheet">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={pagedSheet.page <= 1 && !olderSheet}
                      aria-label={pagedSheet.page > 1 ? 'Hoja anterior' : 'Mes anterior'}
                      onClick={() => {
                        if (pagedSheet.page > 1) {
                          setSheetPage((page) => page - 1);
                          return;
                        }
                        if (olderSheet) showMonth(olderSheet.key);
                      }}
                    >
                      <ChevronLeft size={14} />
                      {pagedSheet.page > 1
                        ? `Hoja ${pagedSheet.page - 1}`
                        : (olderSheet ? olderSheet.label.replace(/ de \d{4}$/, '') : 'Anterior')}
                    </button>
                    <div className="cash-month-sheet-title">
                      <span className="cash-month-sheet-kicker">
                        {pagedSheet.pageCount > 1
                          ? `Hoja ${pagedSheet.page} de ${pagedSheet.pageCount}`
                          : 'Una hoja'}
                      </span>
                      <strong className="cash-month-sheet-name serif-font">{activeSheet.label}</strong>
                      <span className="cash-month-sheet-meta">
                        {ledgerFilter.onDate
                          ? `${pagedSheet.total.toLocaleString('es-AR')} del día`
                          : `${pagedSheet.total.toLocaleString('es-AR')} movimientos`}
                        {pagedSheet.pageCount > 1
                          ? ` · ${pagedSheet.rows.length} en esta hoja`
                          : ''}
                      </span>
                    </div>
                    <label className="cash-month-sheet-jump">
                      <select
                        className="form-input"
                        aria-label="Elegir mes"
                        value={activeMonth}
                        onChange={(e) => showMonth(e.target.value)}
                      >
                        {monthSheets.map((sheet) => (
                          <option key={sheet.key} value={sheet.key}>{sheet.label}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={pagedSheet.page >= pagedSheet.pageCount && !newerSheet}
                      aria-label={pagedSheet.page < pagedSheet.pageCount ? 'Hoja siguiente' : 'Mes siguiente'}
                      onClick={() => {
                        if (pagedSheet.page < pagedSheet.pageCount) {
                          setSheetPage((page) => page + 1);
                          return;
                        }
                        if (newerSheet) showMonth(newerSheet.key);
                      }}
                    >
                      {pagedSheet.page < pagedSheet.pageCount
                        ? `Hoja ${pagedSheet.page + 1}`
                        : (newerSheet ? newerSheet.label.replace(/ de \d{4}$/, '') : 'Siguiente')}
                      <ChevronRight size={14} />
                    </button>
                  </div>
                ) : null}
                <div className="table-responsive">
                  <table className="admin-table cash-lila-table">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Fecha</th>
                        <th>Tipo</th>
                        <th>Descripción</th>
                        <th>Socio / rindió</th>
                        <th>Grupo familiar</th>
                        <th>Monto</th>
                        <th>Acciones</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ledgerRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} style={{ color: 'var(--text-muted)' }}>
                            {ledgerFilter.query
                              ? 'No hay movimientos con este filtro.'
                              : 'Esta hoja no tiene movimientos.'}
                          </td>
                        </tr>
                      ) : (
                        ledgerRows.map((row) => (
                          <tr key={row.id}>
                            <td>{row.accessinId}</td>
                            <td>{formatAccessinCashDate(row.date)}</td>
                            <td>{row.typeLabel}</td>
                            <td>{row.description || '—'}</td>
                            <td><CashMemberCell row={row} /></td>
                            <td>{row.familyGroup || '—'}</td>
                            <td style={{ fontWeight: 700, color: 'var(--emerald-accent)' }}>
                              {formatCashAmount(row.amount, { withArs: true })}
                            </td>
                            <td>
                              <div className="cash-lila-row-actions">
                                <button
                                  type="button"
                                  className="cash-lila-icon-btn is-print"
                                  title="Recibo"
                                  aria-label="Recibo"
                                  onClick={() => {
                                    const detail = buildCashPaymentDetail(row, accessinCobranzas, members);
                                    exportCashPaymentPdf(detail).catch((err) => {
                                      setError(err?.message || 'No se pudo generar el PDF.');
                                    });
                                  }}
                                >
                                  <Printer size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="cash-lila-icon-btn is-view"
                                  title="Ver"
                                  aria-label="Ver"
                                  onClick={() => setPaymentDetail(buildCashPaymentDetail(row, accessinCobranzas, members))}
                                >
                                  <Eye size={13} />
                                </button>
                                <button type="button" className="cash-lila-icon-btn is-del" title="Eliminar" aria-label="Eliminar" disabled>
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {activeSheet ? null : !ledgerFilter.showAll ? (
                  <button
                    type="button"
                    className="cash-lila-see-all"
                    onClick={() => setLedgerFilter((f) => ({ ...f, showAll: true }))}
                  >
                    Ver todos los movimientos de caja
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: '0.65rem' }}
                    onClick={() => setLedgerFilter((f) => ({ ...f, showAll: false }))}
                  >
                    Ver solo últimos 25
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}

      {panelTab === 'cobranzas' && (
        <CashCobranzasSection
          items={live.cobranzas}
          members={members}
          asOf={live.asOf}
          periodTo={live.asOf}
          extraCount={live.extraCobranzasCount}
          cutoff={live.cutoff}
        />
      )}

      {panelTab === 'supplier_payments' && (
        <CashSupplierPaymentsSection
          items={accessinSupplierPayments}
          paymentOrders={paymentOrders}
          expenses={expenses}
        />
      )}

      {panelTab !== 'ledger' && panelTab !== 'cobranzas' && panelTab !== 'supplier_payments' && (
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          {cashRegisters.map((reg) => {
            const open = getOpenSession(cashSessions, reg.id);
            const bal = open ? sessionExpectedBalance(open, cashMovements) : null;
            return (
              <button
                key={reg.id}
                type="button"
                className="btn btn-sm"
                style={{
                  border: selectedRegisterId === reg.id ? '1px solid var(--text-gold)' : '1px solid var(--border-glass)',
                  background: selectedRegisterId === reg.id ? 'rgba(212,175,55,0.12)' : 'transparent',
                }}
                onClick={() => setSelectedRegisterId(reg.id)}
              >
                {reg.name}
                {open ? ` · ${formatCurrency(bal)}` : ' · abierta'}
              </button>
            );
          })}
        </div>
      )}

      {panelTab !== 'ledger' && panelTab !== 'cobranzas' && panelTab !== 'supplier_payments' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem' }}>
          <div className="glass-card" style={{ padding: '1rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Estado</div>
            <div style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--emerald-accent)' }}>Siempre abierta</div>
          </div>
          <div className="glass-card" style={{ padding: '1rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Apertura</div>
            <div style={{ fontSize: '1.2rem', fontWeight: 700 }}>
              {formatCurrency(openSession?.openingBalance || 0)}
            </div>
          </div>
          <div className="glass-card" style={{ padding: '1rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Saldo esperado</div>
            <div style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--text-gold)' }}>{formatCurrency(expected)}</div>
          </div>
          <div className="glass-card" style={{ padding: '1rem' }}>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Movimientos sesión</div>
            <div style={{ fontSize: '1.2rem', fontWeight: 700 }}>{sessionMoves.length}</div>
          </div>
        </div>
      )}

      {panelTab === 'moves' && (
        <>
          <div>
            <h5 className="cash-lila-section-title">Operación · {live.asOfLabel}</h5>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              La caja permanece abierta. Ingresos y egresos generan asiento al {live.asOfLabel}.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => {
                addCashMovement({
                  cashRegisterId: selectedRegisterId,
                  ...moveForm,
                  amount: moveForm.amount,
                });
                setMoveForm((f) => ({ ...f, amount: '', concept: '' }));
                setMessage('Movimiento registrado y asiento generado.');
              });
            }}
            style={{
              border: '1px solid var(--border-glass)',
              borderRadius: 12,
              padding: '1rem',
              ...fieldGrid,
            }}
          >
            <div>
              <label className="form-label">Tipo</label>
              <select
                className="form-input"
                value={moveForm.movementType}
                onChange={(e) => setMoveForm({ ...moveForm, movementType: e.target.value })}
              >
                <option value="income">Ingreso</option>
                <option value="expense">Egreso</option>
              </select>
            </div>
            <div>
              <label className="form-label">Importe</label>
              <input
                className="form-input"
                type="number"
                min="1"
                required
                value={moveForm.amount}
                onChange={(e) => setMoveForm({ ...moveForm, amount: e.target.value })}
              />
            </div>
            <div>
              <label className="form-label">
                {moveForm.movementType === 'income'
                  ? 'Ingresos y pasivos (cobros / débitos).'
                  : 'Cuenta contrapartida'}
              </label>
              <select
                className="form-input"
                value={moveForm.relatedAccountId}
                onChange={(e) => setMoveForm({ ...moveForm, relatedAccountId: e.target.value })}
              >
                {relatedAccounts.map((a) => (
                  <option key={a.id} value={a.id}>{accountLabel(a)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label">Concepto</label>
              <input
                className="form-input"
                required
                value={moveForm.concept}
                onChange={(e) => setMoveForm({ ...moveForm, concept: e.target.value })}
              />
            </div>
            <div>
              <button type="submit" className="btn btn-tan" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {moveForm.movementType === 'income' ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}
                Registrar
              </button>
            </div>
          </form>

          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Concepto</th>
                  <th>Importe</th>
                  <th>Hora</th>
                </tr>
              </thead>
              <tbody>
                {sessionMoves.length === 0 ? (
                  <tr><td colSpan={4} style={{ color: 'var(--text-muted)' }}>Sin movimientos en esta sesión.</td></tr>
                ) : (
                  sessionMoves.map((m) => (
                    <tr key={m.id}>
                      <td style={{ color: moveTypeColor(m.movementType) }}>{moveTypeLabel(m.movementType)}</td>
                      <td>{m.concept}</td>
                      <td>{formatCurrency(m.amount)}</td>
                      <td>{formatInstantAR(m.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {panelTab === 'transfers' && (
        <>
          <div>
            <h5 className="cash-lila-section-title">Traspasos · {live.asOfLabel}</h5>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              Mueve fondos entre cuentas líquidas. El asiento queda al {live.asOfLabel}.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(() => {
                transferCash({
                  fromRegisterId: selectedRegisterId,
                  toAccountId: transferForm.toAccountId,
                  amount: transferForm.amount,
                  concept: transferForm.concept,
                });
                setTransferForm((f) => ({ ...f, amount: '', concept: '' }));
                setMessage('Traspaso registrado.');
              });
            }}
            style={{ border: '1px solid var(--border-glass)', borderRadius: 12, padding: '1rem', ...fieldGrid }}
          >
              <div>
                <label className="form-label">Destino</label>
                <select
                  className="form-input"
                  value={transferForm.toAccountId}
                  onChange={(e) => setTransferForm({ ...transferForm, toAccountId: e.target.value })}
                >
                  {transferDestinations.map((a) => (
                    <option key={a.id} value={a.id}>{accountLabel(a)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label">Importe</label>
                <input
                  className="form-input"
                  type="number"
                  min="1"
                  required
                  value={transferForm.amount}
                  onChange={(e) => setTransferForm({ ...transferForm, amount: e.target.value })}
                />
              </div>
              <div>
                <label className="form-label">Concepto</label>
                <input
                  className="form-input"
                  value={transferForm.concept}
                  onChange={(e) => setTransferForm({ ...transferForm, concept: e.target.value })}
                />
              </div>
              <div>
                <button type="submit" className="btn btn-tan" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ArrowLeftRight size={14} /> Traspasar
                </button>
              </div>
            </form>
          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Tipo</th>
                  <th>Concepto</th>
                  <th>Importe</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {transferMoves.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ color: 'var(--text-muted)' }}>
                      Todavía no hay traspasos. Cuando pases fondos entre cajas o bancos, aparecen acá.
                    </td>
                  </tr>
                ) : (
                  transferMoves.map((row) => (
                    <tr key={row.id}>
                      <td style={{ color: moveTypeColor(row.movementType) }}>{moveTypeLabel(row.movementType)}</td>
                      <td>{row.concept}</td>
                      <td>{formatCurrency(row.amount)}</td>
                      <td>{formatInstantAR(row.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {panelTab === 'closures' && (
        <>
          <div>
            <h5 className="cash-lila-section-title">Cierres · {live.asOfLabel}</h5>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              La caja del club permanece siempre abierta. Acá solo figuran cierres históricos de {selectedRegister?.name || 'la caja'} (si los hubiera).
            </p>
          </div>
          <div className="table-responsive">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Caja</th>
                  <th>Cierre</th>
                  <th>Esperado</th>
                  <th>Contado</th>
                  <th>Dif.</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {historyClosed.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ color: 'var(--text-muted)' }}>
                      <ClipboardCheck size={14} style={{ marginRight: 6 }} />
                      No hay cierres históricos. La caja operativa no se cierra.
                    </td>
                  </tr>
                ) : (
                  historyClosed.map((s) => {
                    const reg = cashRegisters.find((r) => r.id === s.cashRegisterId);
                    return (
                      <tr key={s.id}>
                        <td>{reg?.name || s.cashRegisterId}</td>
                        <td>{formatInstantAR(s.closedAt)}</td>
                        <td>{formatCurrency(s.expectedBalance)}</td>
                        <td>{formatCurrency(s.countedBalance)}</td>
                        <td style={{ color: Math.abs(s.difference || 0) > 0.01 ? '#f59e0b' : 'var(--emerald-accent)' }}>
                          {formatCurrency(s.difference)}
                        </td>
                        <td>{sessionStatusLabel(s.status)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      <CashPaymentDetailDialog
        detail={paymentDetail}
        onClose={() => setPaymentDetail(null)}
        onSendMessage={onSendMessage}
      />
    </div>
  );
}
