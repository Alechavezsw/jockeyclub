import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BookOpen, Plus, DollarSign, PieChart, ShieldAlert, CheckCircle2, Trash2, Printer, Search,
  TrendingUp, Book, ListTree, Wallet, Receipt, Truck, HelpCircle, Building2, Repeat, Percent,
  Scale, FileSpreadsheet, Banknote, FileText, Ticket, CalendarDays, ChevronDown, BadgeCheck, Users, CreditCard,
} from 'lucide-react';
import {
  DEFAULT_CHART_OF_ACCOUNTS,
  getPostableAccounts,
  getAccountById,
  resolveAccountId,
} from '../domain/accounting/chartOfAccounts';
import {
  formatCurrency,
  getAccountBalance as domainAccountBalance,
  buildPostedEntry,
  isBalanced as linesAreBalanced,
  filterJournalEntries,
  journalOrdinalMap,
  journalDateKey,
  summarizeJournalBook,
  sumDebits,
  sumCredits,
  normalizeLines,
  buildMayorLedger,
} from '../domain/accounting/journal';
import {
  ACCOUNTING_BOOK_SUBTAB_SET,
  ACCOUNTING_CAJA_SUBTAB_SET,
  ACCOUNTING_REPORT_SUBTAB_SET,
  ACCOUNTING_TREASURY_SUBTAB_SET,
  allowedAccountingSubtabsForRoles,
} from '../domain/auth/roles';
import { useAuth } from '../context/AuthContext';
import { formatISODateLongAR, todayISODateAR } from '../lib/arDate';
import { money } from '../domain/money';
import { keepPageAtTop, preventButtonScroll } from '../lib/scrollPage';
import {
  buildOfficialJournalEntries,
  groupJournalByMonth,
  journalDayFamily,
  journalDayNumber,
  journalEntryKind,
  journalKindFamily,
  JOURNAL_KIND_LABELS,
  journalMixChips,
  journalMonthLabel,
} from '../domain/accounting/officialJournal';
import {
  collectionPreview,
  persistDuesCollection,
  recordDuesCollection,
} from '../domain/members/memberPayments';
import { deliverPaymentReceipt } from '../domain/payments/deliverPaymentReceipt';
import { billingAccountMember } from '../domain/members/households';

const ChartOfAccountsPanel = lazy(() => import('./erp/ChartOfAccountsPanel'));
const CashRegistersPanel = lazy(() => import('./erp/CashRegistersPanel'));
const ExpensesPanel = lazy(() => import('./erp/ExpensesPanel'));
const SuppliersPanel = lazy(() => import('./erp/SuppliersPanel'));
const RetencionesPanel = lazy(() => import('./erp/RetencionesPanel'));
const OtherIncomePanel = lazy(() => import('./erp/OtherIncomePanel'));
const InterestGeneratorPanel = lazy(() => import('./erp/InterestGeneratorPanel'));
const UnidentifiedCollectionsPanel = lazy(() =>
  import('./erp/TreasuryPanels').then((m) => ({ default: m.UnidentifiedCollectionsPanel })),
);
const GaliciaDebitsPanel = lazy(() =>
  import('./erp/TreasuryPanels').then((m) => ({ default: m.GaliciaDebitsPanel })),
);
const FixedExpensesPanel = lazy(() =>
  import('./erp/TreasuryPanels').then((m) => ({ default: m.FixedExpensesPanel })),
);
const BalancesPanel = lazy(() =>
  import('./erp/TreasuryPanels').then((m) => ({ default: m.BalancesPanel })),
);
const PaymentOrdersPanel = lazy(() => import('./erp/PaymentOrdersPanel'));
const AccountingReportsPanel = lazy(() => import('./erp/AccountingReportsPanel'));
const LibreDeudaPanel = lazy(() => import('./erp/LibreDeudaPanel'));
const FamilyGroupBalancesPanel = lazy(() => import('./erp/FamilyGroupBalancesPanel'));
const MemberDiscountsPanel = lazy(() => import('./erp/MemberDiscountsPanel'));
const BonificacionesPanel = lazy(() => import('./erp/BonificacionesPanel'));
const SiapPanel = lazy(() => import('./erp/SiapPanel'));
const ImpuestosPanel = lazy(() => import('./erp/ImpuestosPanel'));
const MemberCreditPurchasesPanel = lazy(() => import('./erp/MemberCreditPurchasesPanel'));
const PrismaDebitsPanel = lazy(() => import('./erp/PrismaDebitsPanel'));
const DebitMovesPanel = lazy(() => import('./erp/DebitMovesPanel'));
const MonthlyBalancePanel = lazy(() => import('./erp/MonthlyBalancePanel'));
const MonthlyBalanceSummaryPanel = lazy(() => import('./erp/MonthlyBalanceSummaryPanel'));
const LiquidationCcPanel = lazy(() => import('./erp/LiquidationCcPanel'));
const ResultsChartsPanel = lazy(() => import('./erp/ResultsChartsPanel'));
const ColoniaTab = lazy(() => import('./admin/ColoniaTab'));

const PANEL_FALLBACK = (
  <div className="glass-card fade-in" style={{ padding: '1.25rem' }}>
    <p className="ops-muted" style={{ margin: 0 }}>Cargando panel…</p>
  </div>
);

const TREASURY_TABS = ACCOUNTING_TREASURY_SUBTAB_SET;

const BALANCE_TABS = new Set(['balance', 'balance_monthly', 'balance_summary', 'balance_liquidation', 'balance_patrimonial']);

const BALANCE_HUB_TABS = [
  { key: 'balance', icon: CalendarDays, label: 'Mensual' },
  { key: 'balance_summary', icon: ListTree, label: 'Resumido' },
  { key: 'balance_liquidation', icon: FileSpreadsheet, label: 'Cta. cte.' },
  { key: 'balance_patrimonial', icon: Scale, label: 'Patrimonial' },
];

const ACCOUNTING_HUBS = {
  treasury: { tabs: TREASURY_TABS, fallback: 'cash' },
  balance: { tabs: BALANCE_TABS, fallback: 'balance' },
};

function buildAccountingNavGroups(accountingTabs, section = 'all') {
  const booksGroup = {
    id: 'books',
    label: 'Libros',
    tabs: [
      { key: 'diary', icon: BookOpen, label: 'Libro Diario', short: 'Diario' },
      { key: 'mayor', icon: Book, label: 'Libro Mayor', short: 'Mayor' },
      { key: 'create', icon: Plus, label: 'Crear Asiento Legal', short: 'Nuevo asiento', accent: 'create' },
    ],
  };
  const informesGroup = {
    id: 'reports',
    label: 'Informes',
    tabs: [
      ...(accountingTabs.some((k) => BALANCE_TABS.has(k))
        ? [{ key: 'balance', icon: PieChart, label: 'Balance', short: 'Balance', hub: 'balance' }]
        : []),
      { key: 'results', icon: DollarSign, label: 'Estado de Resultados', short: 'Resultados' },
      { key: 'charts', icon: TrendingUp, label: 'Reportes y gráficos', short: 'Gráficos', accent: 'charts' },
      { key: 'acct_reports', icon: FileText, label: 'Reportes', short: 'Reportes' },
    ],
  };
  const generalGroups = [
    {
      id: 'padron',
      label: 'Padrón',
      tabs: [
        { key: 'libre_deuda', icon: BadgeCheck, label: 'Libre deuda', short: 'Libre deuda' },
        { key: 'family_balances', icon: Users, label: 'Grupo familiar', short: 'Familia' },
        { key: 'member_discounts', icon: Percent, label: 'Descuentos extras', short: 'Descuentos' },
        { key: 'bonificaciones', icon: Receipt, label: 'Bonificaciones', short: 'Bonif.' },
        { key: 'siap', icon: Building2, label: 'SIAP', short: 'SIAP' },
        { key: 'impuestos', icon: Percent, label: 'Impuestos', short: 'Impuestos' },
      ],
    },
    {
      id: 'catalog',
      label: 'Catálogo',
      tabs: [
        { key: 'plan', icon: ListTree, label: 'Plan de Cuentas', short: 'Plan' },
      ],
    },
  ];
  const operationGroup = {
    id: 'treasury',
    label: 'Operación',
    tabs: accountingTabs.some((k) => TREASURY_TABS.has(k))
      ? [{ key: 'cash', icon: Wallet, label: 'Tesorería', short: 'Tesorería', hub: 'treasury' }]
      : [],
  };
  const groups = section === 'books'
    ? [booksGroup]
    : section === 'informes'
      ? [informesGroup]
      : section === 'caja'
        ? []
        : section === 'operation'
          ? [operationGroup]
          : section === 'general'
            ? generalGroups
            : [booksGroup, informesGroup, ...generalGroups, operationGroup];
  return groups
    .map((group) => ({
      ...group,
      tabs: group.tabs.filter((t) => t.hub || accountingTabs.includes(t.key)),
    }))
    .filter((group) => group.tabs.length > 0);
}

function sectionAllowedTabs(allTabs, section) {
  if (section === 'books') {
    return allTabs.filter((key) => ACCOUNTING_BOOK_SUBTAB_SET.has(key));
  }
  if (section === 'informes') {
    return allTabs.filter((key) => (
      ACCOUNTING_REPORT_SUBTAB_SET.has(key) || BALANCE_TABS.has(key)
    ));
  }
  if (section === 'caja') {
    return allTabs.filter((key) => ACCOUNTING_CAJA_SUBTAB_SET.has(key));
  }
  if (section === 'operation') {
    // Caja / otros ingresos viven en el módulo Caja del rail.
    return allTabs.filter((key) => TREASURY_TABS.has(key) && !ACCOUNTING_CAJA_SUBTAB_SET.has(key));
  }
  if (section === 'general') {
    return allTabs.filter(
      (key) => (
        !ACCOUNTING_BOOK_SUBTAB_SET.has(key)
        && !ACCOUNTING_REPORT_SUBTAB_SET.has(key)
        && !BALANCE_TABS.has(key)
        && !TREASURY_TABS.has(key)
      ),
    );
  }
  return allTabs;
}

function isNavTabActive(tab, subTab) {
  return tab.hub ? ACCOUNTING_HUBS[tab.hub].tabs.has(subTab) : subTab === tab.key;
}

function resolveNavTabKey(tab, subTab) {
  if (!tab.hub) return tab.key;
  return ACCOUNTING_HUBS[tab.hub].tabs.has(subTab)
    ? subTab
    : ACCOUNTING_HUBS[tab.hub].fallback;
}

const CAJA_HUB_TABS = [
  { key: 'cash', icon: Wallet, label: 'Cajas' },
  { key: 'other_incomes', icon: Banknote, label: 'Otros ingresos' },
];

const TREASURY_HUB_TABS = [
  { key: 'colonia', icon: Users, label: 'Colonia' },
  { key: 'debit_moves', icon: CreditCard, label: 'Listados débitos', accent: 'debits' },
  { key: 'expenses', icon: Receipt, label: 'Gastos' },
  { key: 'suppliers', icon: Truck, label: 'Proveedores' },
  { key: 'retenciones', icon: Percent, label: 'Retenciones' },
  { key: 'interest_generators', icon: Percent, label: 'Intereses' },
  { key: 'unidentified', icon: HelpCircle, label: 'Sin identificar' },
  { key: 'galicia', icon: Building2, label: 'Galicia' },
  { key: 'prisma', icon: CreditCard, label: 'Prisma' },
  { key: 'fixed_expenses', icon: Repeat, label: 'Gastos fijos' },
  { key: 'balances', icon: Scale, label: 'Saldos' },
  { key: 'payment_orders', icon: FileSpreadsheet, label: 'Órdenes' },
  { key: 'credit_purchases', icon: Ticket, label: 'Créditos socios' },
];

function lineAccountName(line, chart) {
  if (line.account) return line.account;
  return getAccountById(chart, line.accountId)?.name || line.accountId || '—';
}

function lineSide(line) {
  if (line.type) return line.type;
  return (Number(line.credit) || 0) > 0 ? 'credit' : 'debit';
}

function lineAmount(line) {
  if (line.amount != null && line.amount !== '') return Number(line.amount) || 0;
  return Number(line.debit) || Number(line.credit) || 0;
}

function JournalKindChips({ mix }) {
  const chips = journalMixChips(mix);
  if (!chips.length) return null;
  return (
    <span className="jd-mix">
      {chips.map((chip) => (
        <i key={chip.family} className={`jd-mix-chip is-${chip.family}`}>{chip.label}</i>
      ))}
    </span>
  );
}

function JournalEntryLeaf({ entry, ordinal, chart }) {
  const lines = normalizeLines(entry.lines || [], chart);
  const debit = sumDebits(lines);
  const credit = sumCredits(lines);
  const squared = linesAreBalanced(lines);
  const kind = journalEntryKind(entry);
  const family = journalKindFamily(kind);
  const dateKey = journalDateKey(entry);

  return (
    <article className={['jd-leaf', `is-${family}`, squared ? '' : 'is-unbalanced'].filter(Boolean).join(' ')}>
      <header className="jd-leaf-head">
        <strong className="jd-leaf-no">Asiento {ordinal ?? '—'}</strong>
        <time dateTime={dateKey}>{formatISODateLongAR(dateKey)}</time>
        <span className={`jd-leaf-source is-${family}`}>{JOURNAL_KIND_LABELS[kind] || 'Asiento'}</span>
        {!squared ? <span className="jd-leaf-warn">Desbalanceado</span> : null}
      </header>
      <p className="jd-leaf-glosa">{entry.description || entry.concept || 'Sin glosa'}</p>
      <div className="jd-leaf-grid jd-leaf-grid--head">
        <div>Cuenta</div>
        <div>Debe</div>
        <div>Haber</div>
      </div>
      {(entry.lines || []).map((line, lIndex) => {
        const isCredit = lineSide(line) === 'credit';
        const amt = lineAmount(line);
        return (
          <div
            key={`${entry.id}-${lIndex}`}
            className={['jd-leaf-grid', isCredit ? 'is-credit' : ''].filter(Boolean).join(' ')}
          >
            <div>{isCredit ? `a ${lineAccountName(line, chart)}` : lineAccountName(line, chart)}</div>
            <div>{!isCredit ? formatCurrency(amt) : '—'}</div>
            <div>{isCredit ? formatCurrency(amt) : '—'}</div>
          </div>
        );
      })}
      <div className="jd-leaf-grid jd-leaf-grid--total">
        <div>Totales</div>
        <div>{formatCurrency(debit)}</div>
        <div>{formatCurrency(credit)}</div>
      </div>
    </article>
  );
}

function accountsByTypeFromChart(chart) {
  const postable = getPostableAccounts(chart);
  const names = (type) => postable.filter((a) => a.accountType === type).map((a) => a.name);
  return {
    activos: names('asset'),
    pasivos: names('liability'),
    patrimonioNeto: names('equity'),
    ingresos: names('income'),
    gastos: names('expense'),
  };
}

export default function AccountingTab({
  journalEntries,
  addJournalEntry,
  chartOfAccounts = DEFAULT_CHART_OF_ACCOUNTS,
  setChartOfAccounts,
  upsertChartAccount,
  cashRegisters = [],
  cashSessions = [],
  cashMovements = [],
  accessinCashMovements = [],
  accessinCheques = [],
  accessinCobranzas = [],
  accessinSupplierPayments = [],
  accessinBankAccounts = [],
  upsertBankAccount,
  deleteBankAccount,
  addBankAccountEntry,
  openRegister,
  closeRegister,
  addCashMovement,
  transferCash,
  expenses = [],
  submitExpense,
  setExpenseApproved,
  setExpenseRejected,
  setExpensePaid,
  suppliers = [],
  upsertSupplier,
  toggleSupplierStatus,
  paymentImports = [],
  onImportSupplierPayments,
  expenseImports = [],
  onImportExpenses,
  onCreateSupplierEntry,
  supplierEntries = [],
  otherIncomes = [],
  onCreateOtherIncome,
  interestGenerators = [],
  interestRuns = [],
  onUpsertInterestGenerator,
  onDeleteInterestGenerator,
  onRecordInterestRun,
  onCancelInterestRun,
  setMembers,
  retenciones = [],
  upsertRetencion,
  comprobantes = [],
  liquidaciones = [],
  perfilFiscal,
  onSaveComprobante,
  onVoidComprobante,
  onSavePerfilFiscal,
  onSaveLiquidacion,
  onPostLiquidacion,
  onPayLiquidacion,
  members = [],
  onSendMessage,
  unidentifiedCollections = [],
  upsertUnidentifiedCollection,
  galiciaDebits = [],
  upsertGaliciaDebit,
  fixedExpenses = [],
  addFixedExpense,
  toggleFixedExpense,
  paymentOrders = [],
  onDeletePaymentOrder,
  accountingReports = [],
  onRecordAccountingReport,
  feePeriods = [],
  reservations = [],
  initialSubTab = null,
  /** 'books' | 'informes' | 'caja' | 'operation' | 'general' | 'all' — módulos aparte en el rail. */
  section = 'all',
  paymentPlans = [],
}) {
  const { role, roles } = useAuth();
  const allAccountingTabs = allowedAccountingSubtabsForRoles(roles?.length ? roles : (role || 'admin'));
  const accountingTabs = useMemo(
    () => sectionAllowedTabs(allAccountingTabs, section),
    [allAccountingTabs, section],
  );
  const defaultSubTab = accountingTabs[0]
    || (section === 'books'
      ? 'diary'
      : section === 'informes'
        ? 'balance'
        : section === 'caja'
          ? 'cash'
          : section === 'operation'
            ? 'expenses'
            : 'libre_deuda');
  const [searchParams, setSearchParams] = useSearchParams();
  const subFromUrl = searchParams.get('sub');
  const importFromUrl = searchParams.get('import');
  const [subTab, setSubTabState] = useState(() =>
    (initialSubTab && accountingTabs.includes(initialSubTab)
      ? initialSubTab
      : subFromUrl && accountingTabs.includes(subFromUrl)
        ? subFromUrl
        : defaultSubTab)
  );

  const setSubTab = (key, opts = {}) => {
    setSubTabState(key);
    const next = new URLSearchParams(searchParams);
    if (key && key !== defaultSubTab) {
      next.set('sub', key);
    } else {
      next.delete('sub');
    }
    if (opts.import) next.set('import', String(opts.import));
    else next.delete('import');
    setSearchParams(next, { replace: true });
  };

  useLayoutEffect(() => {
    keepPageAtTop();
  }, [subTab]);

  const postableAccounts = useMemo(() => getPostableAccounts(chartOfAccounts), [chartOfAccounts]);
  const ALL_ACCOUNTS = useMemo(() => postableAccounts.map((a) => a.name), [postableAccounts]);
  const ACCOUNT_PLAN = useMemo(() => accountsByTypeFromChart(chartOfAccounts), [chartOfAccounts]);

  useEffect(() => {
    if (subTab === 'fixed_discounts') {
      setSubTab(accountingTabs.includes('member_discounts') ? 'member_discounts' : defaultSubTab);
      return;
    }
    if (!accountingTabs.includes(subTab)) setSubTabState(defaultSubTab);
  }, [role, roles, subTab, section, accountingTabs, defaultSubTab]);

  useEffect(() => {
    if (subFromUrl && accountingTabs.includes(subFromUrl) && subFromUrl !== subTab) {
      setSubTabState(subFromUrl);
    }
  }, [subFromUrl, role, roles, subTab, accountingTabs]);
  const defaultDebitAccount = postableAccounts.find((a) => a.isCashAccount)?.name
    || postableAccounts[0]?.name
    || 'Caja General';
  const defaultCreditAccount = postableAccounts.find((a) => a.accountType === 'income')?.name
    || postableAccounts[1]?.name
    || 'Cuotas Sociales';

  // Estado para el formulario de nuevo asiento contable
  const [date, setDate] = useState(() => todayISODateAR());
  const [description, setDescription] = useState('');
  const [lines, setLines] = useState(() => [
    { account: 'Caja General', type: 'debit', amount: '' },
    { account: 'Cuotas Sociales', type: 'credit', amount: '' },
  ]);
  const [formSuccess, setFormSuccess] = useState(false);
  const [formError, setFormError] = useState('');
  const [savingEntry, setSavingEntry] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [filterStartDate, setFilterStartDate] = useState('');
  const [filterEndDate, setFilterEndDate] = useState('');
  const [openDiaryMonth, setOpenDiaryMonth] = useState(null);
  const [openDiaryDay, setOpenDiaryDay] = useState(null);
  const [openMayorMonth, setOpenMayorMonth] = useState(null);
  const [openMayorDay, setOpenMayorDay] = useState(null);

  const [selectedMayorAccount, setSelectedMayorAccount] = useState('Caja General');

  useEffect(() => {
    if (ALL_ACCOUNTS.length && !ALL_ACCOUNTS.includes(selectedMayorAccount)) {
      setSelectedMayorAccount(ALL_ACCOUNTS[0]);
    }
  }, [ALL_ACCOUNTS, selectedMayorAccount]);

  const totalDebit = lines
    .filter((l) => l.type === 'debit')
    .reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0);

  const totalCredit = lines
    .filter((l) => l.type === 'credit')
    .reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0);

  const isBalanced = linesAreBalanced(lines);
  const imbalanceDiff = Math.abs(totalDebit - totalCredit);

  const addLine = () => {
    setLines((curr) => [...curr, { account: defaultDebitAccount, type: 'debit', amount: '' }]);
  };

  const removeLine = (index) => {
    if (lines.length <= 2) return;
    setLines((curr) => curr.filter((_, i) => i !== index));
  };

  const updateLine = (index, field, value) => {
    setLines((curr) => curr.map((line, i) => (i === index ? { ...line, [field]: value } : line)));
  };

  const handleSaveEntry = async (e) => {
    e.preventDefault();
    if (!isBalanced) {
      setFormError('El asiento está desbalanceado. La suma de los débitos debe ser igual a los créditos.');
      return;
    }
    if (savingEntry) return;

    setSavingEntry(true);
    setFormError('');
    try {
      const newEntry = buildPostedEntry({
        date,
        description,
        lines,
        sourceModule: 'manual',
        chart: chartOfAccounts,
      });
      await addJournalEntry(newEntry);
      setFormSuccess(true);
      setDescription('');
      setDate(todayISODateAR());
      setLines([
        { account: defaultDebitAccount, type: 'debit', amount: '' },
        { account: defaultCreditAccount, type: 'credit', amount: '' },
      ]);
      setTimeout(() => {
        setFormSuccess(false);
        setSubTab('diary');
      }, 2000);
    } catch (err) {
      setFormError(err.message || 'No se pudo guardar el asiento.');
    } finally {
      setSavingEntry(false);
    }
  };

  const showAcctExport = subTab !== 'create'
    && subTab !== 'plan'
    && subTab !== 'impuestos'
    && !TREASURY_TABS.has(subTab)
    && subTab !== 'balance'
    && subTab !== 'balance_monthly'
    && subTab !== 'balance_summary'
    && subTab !== 'balance_liquidation';
  const needsDiary = subTab === 'diary';
  const needsMayor = subTab === 'mayor';
  const needsBalanceMath = subTab === 'balance'
    || subTab === 'balance_patrimonial'
    || subTab === 'results'
    || subTab === 'charts';
  const needsOfficialJournal = needsDiary
    || needsMayor
    || needsBalanceMath
    || showAcctExport
    || subTab === 'plan'
    || subTab === 'acct_reports'
    || subTab === 'colonia'
    || subTab === 'impuestos'
    || subTab === 'balances'
    || subTab === 'balance_monthly'
    || subTab === 'balance_summary';
  const officialJournal = useMemo(
    () => (needsOfficialJournal
      ? buildOfficialJournalEntries({
        journalEntries,
        feePeriods,
        accessinCashMovements,
        cashMovements,
        reservations,
      })
      : []),
    [needsOfficialJournal, journalEntries, feePeriods, accessinCashMovements, cashMovements, reservations],
  );

  const getAccountBalance = (accountName) => {
    const accountId = resolveAccountId(chartOfAccounts, accountName);
    if (!accountId) return 0;
    return domainAccountBalance(accountId, officialJournal, chartOfAccounts);
  };

  const balanceMath = useMemo(() => {
    const sumNames = (accounts) => (accounts || []).reduce((total, name) => {
      const accountId = resolveAccountId(chartOfAccounts, name);
      if (!accountId) return total;
      return total + domainAccountBalance(accountId, officialJournal, chartOfAccounts);
    }, 0);
    if (!needsBalanceMath) {
      return {
        totalActivos: 0,
        totalPasivos: 0,
        totalPatrimonioNetoBase: 0,
        totalIngresos: 0,
        totalGastos: 0,
        utilidadNeta: 0,
        totalPatrimonioNetoTotal: 0,
        pasivoMasPatrimonio: 0,
        balanceDiff: 0,
        isBalanceSquared: true,
        activoBarPct: 0,
        pasivoBarPct: 0,
      };
    }
    const totalActivos = sumNames(ACCOUNT_PLAN.activos);
    const totalPasivos = sumNames(ACCOUNT_PLAN.pasivos);
    const totalPatrimonioNetoBase = sumNames(ACCOUNT_PLAN.patrimonioNeto);
    const totalIngresos = sumNames(ACCOUNT_PLAN.ingresos);
    const totalGastos = sumNames(ACCOUNT_PLAN.gastos);
    const utilidadNeta = totalIngresos - totalGastos;
    const totalPatrimonioNetoTotal = totalPatrimonioNetoBase + utilidadNeta;
    const pasivoMasPatrimonio = totalPasivos + totalPatrimonioNetoTotal;
    const balanceDiff = Math.abs(totalActivos - pasivoMasPatrimonio);
    const equationDenom = Math.max(totalActivos, pasivoMasPatrimonio, 1);
    return {
      totalActivos,
      totalPasivos,
      totalPatrimonioNetoBase,
      totalIngresos,
      totalGastos,
      utilidadNeta,
      totalPatrimonioNetoTotal,
      pasivoMasPatrimonio,
      balanceDiff,
      isBalanceSquared: balanceDiff < 0.5,
      activoBarPct: Math.min(100, (totalActivos / equationDenom) * 100),
      pasivoBarPct: Math.min(100, (pasivoMasPatrimonio / equationDenom) * 100),
    };
  }, [needsBalanceMath, ACCOUNT_PLAN, officialJournal, chartOfAccounts]);
  const {
    totalActivos,
    totalPasivos,
    totalIngresos,
    totalGastos,
    utilidadNeta,
    totalPatrimonioNetoTotal,
    pasivoMasPatrimonio,
    balanceDiff,
    isBalanceSquared,
    activoBarPct,
    pasivoBarPct,
  } = balanceMath;

  const filteredJournalEntries = useMemo(
    () => (needsDiary
      ? filterJournalEntries(officialJournal, {
        search: searchTerm,
        from: filterStartDate,
        to: filterEndDate,
        chart: chartOfAccounts,
      })
      : []),
    [needsDiary, officialJournal, searchTerm, filterStartDate, filterEndDate, chartOfAccounts]
  );
  const journalOrdinals = useMemo(
    () => (needsDiary ? journalOrdinalMap(officialJournal) : new Map()),
    [needsDiary, officialJournal],
  );
  const diarySummary = useMemo(
    () => (needsDiary
      ? summarizeJournalBook(filteredJournalEntries, chartOfAccounts)
      : { count: 0, debit: 0, credit: 0, unbalanced: 0, squared: false }),
    [needsDiary, filteredJournalEntries, chartOfAccounts]
  );
  const diaryMonths = useMemo(
    () => (needsDiary ? groupJournalByMonth(filteredJournalEntries) : []),
    [needsDiary, filteredJournalEntries],
  );
  const diaryMonthKeys = diaryMonths.map((month) => month.key).join('|');

  useEffect(() => {
    const keys = diaryMonthKeys ? diaryMonthKeys.split('|') : [];
    setOpenDiaryMonth((current) => (
      current && keys.includes(current) ? current : (keys[0] || null)
    ));
  }, [diaryMonthKeys]);

  const openDiaryDays = diaryMonths.find((month) => month.key === openDiaryMonth)?.days || [];
  const diaryDayKeys = `${openDiaryMonth || ''}|${openDiaryDays.map((day) => day.key).join('|')}`;

  useEffect(() => {
    const days = diaryDayKeys.split('|').slice(1).filter(Boolean);
    setOpenDiaryDay((current) => (
      current && days.includes(current) ? current : (days[0] || null)
    ));
  }, [diaryDayKeys]);
  const diaryPeriod = useMemo(() => {
    if (filteredJournalEntries.length === 0) return '';
    const newest = journalDateKey(filteredJournalEntries[0]);
    const oldest = journalDateKey(filteredJournalEntries[filteredJournalEntries.length - 1]);
    if (oldest && newest && oldest !== newest) {
      return `${formatISODateLongAR(oldest)} — ${formatISODateLongAR(newest)}`;
    }
    return formatISODateLongAR(newest || oldest);
  }, [filteredJournalEntries]);

  const mayorAccountId = resolveAccountId(chartOfAccounts, selectedMayorAccount);
  const mayorReport = useMemo(
    () => (needsMayor
      ? buildMayorLedger(mayorAccountId, officialJournal, chartOfAccounts)
      : { lines: [], finalBalance: 0, account: null }),
    [needsMayor, mayorAccountId, officialJournal, chartOfAccounts]
  );
  const mayorGroups = useMemo(() => {
    const groups = [];
    for (const line of mayorReport.lines) {
      const key = line.date || 'sin-fecha';
      const last = groups[groups.length - 1];
      if (!last || last.key !== key) groups.push({ key, lines: [line] });
      else last.lines.push(line);
    }
    return groups;
  }, [mayorReport.lines]);
  const mayorMonths = useMemo(() => {
    const months = [];
    for (const day of mayorGroups) {
      const month = day.key === 'sin-fecha' ? 'sin-fecha' : String(day.key).slice(0, 7);
      const last = months[months.length - 1];
      if (!last || last.key !== month) {
        months.push({
          key: month,
          label: journalMonthLabel(month),
          days: [day],
          count: day.lines.length,
        });
      } else {
        last.days.push(day);
        last.count += day.lines.length;
      }
    }
    return months;
  }, [mayorGroups]);
  const mayorMonthKeys = `${selectedMayorAccount}|${mayorMonths.map((month) => month.key).join('|')}`;

  useEffect(() => {
    const keys = mayorMonthKeys.split('|').slice(1).filter(Boolean);
    setOpenMayorMonth((current) => (
      current && keys.includes(current) ? current : (keys[keys.length - 1] || null)
    ));
  }, [mayorMonthKeys]);

  const openMayorDays = mayorMonths.find((month) => month.key === openMayorMonth)?.days || [];
  const mayorDayKeys = `${openMayorMonth || ''}|${openMayorDays.map((day) => day.key).join('|')}`;

  useEffect(() => {
    const days = mayorDayKeys.split('|').slice(1).filter(Boolean);
    setOpenMayorDay((current) => (
      current && days.includes(current) ? current : (days[days.length - 1] || null)
    ));
  }, [mayorDayKeys]);

  const acctNavGroups = useMemo(
    () => buildAccountingNavGroups(accountingTabs, section),
    [accountingTabs, section],
  );
  const activeNavGroup = acctNavGroups.find((group) =>
    group.tabs.some((tab) => isNavTabActive(tab, subTab)),
  ) || acctNavGroups[0];
  const journalExportPayload = subTab === 'diary' ? filteredJournalEntries : officialJournal;

  const handlePrint = () => {
    void import('../domain/accounting/exportJournalPdf')
      .then(({ exportJournalPdf }) => exportJournalPdf(journalExportPayload, {
        formatCurrency,
        chart: chartOfAccounts,
      }))
      .catch(() => window.print());
  };

  const handleExportExcel = () => {
    void import('../domain/accounting/exportJournalExcel')
      .then(({ exportJournalExcel }) => exportJournalExcel(journalExportPayload, {
        chart: chartOfAccounts,
      }));
  };

  return (
    <div className="acct-books">
      {/* Membrete Oficial del Club para Impresiones */}
      <div className="print-header">
        <h2 style={{ fontFamily: 'Times New Roman, serif', letterSpacing: '0.1em', fontSize: '20pt', margin: '0 0 5px 0' }}>JOCKEY CLUB SAN JUAN</h2>
        <h4 style={{ fontFamily: 'Times New Roman, serif', fontSize: '12pt', fontWeight: 'normal', margin: '0 0 15px 0', textTransform: 'uppercase' }}>
          Sede Rivadavia - Portal ERP Contable Institucional
        </h4>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '9pt', borderTop: '1px solid #000', paddingTop: '5px' }}>
          <span>Fecha de Emisión: {new Date().toLocaleDateString('es-AR')}</span>
          <span>Ejercicio Económico Oficial 2026</span>
        </div>
      </div>

      {accountingTabs.length > 1 && section !== 'operation' && (
        <nav className="acct-subnav" aria-label={
          section === 'books'
            ? 'Libros contables'
            : section === 'informes'
              ? 'Informes contables'
              : 'Secciones de contabilidad'
        }>
          <div className="acct-subnav-index">
            {section === 'books' || section === 'informes' || acctNavGroups.length <= 1 ? null : (
            <div className="acct-subnav-families" role="tablist" aria-label="Familias contables">
              {acctNavGroups.map((group) => {
                const isFamilyActive = group.id === activeNavGroup?.id;
                return (
                  <button
                    key={group.id}
                    type="button"
                    role="tab"
                    aria-selected={isFamilyActive}
                    className={['acct-subnav-family', isFamilyActive ? 'is-active' : ''].filter(Boolean).join(' ')}
                    onMouseDown={preventButtonScroll}
                    onClick={() => {
                      if (isFamilyActive) return;
                      const first = group.tabs[0];
                      if (first) setSubTab(resolveNavTabKey(first, subTab));
                    }}
                  >
                    {group.label}
                  </button>
                );
              })}
            </div>
            )}
            {showAcctExport ? (
              <div className="acct-subnav-export">
                <button
                  type="button"
                  onClick={handlePrint}
                  className="acct-subnav-print"
                  title="Descargar libro diario en PDF"
                >
                  <Printer size={14} aria-hidden="true" />
                  <span>PDF</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportExcel}
                  className="acct-subnav-print"
                  title="Descargar libro diario en Excel"
                >
                  <FileSpreadsheet size={14} aria-hidden="true" />
                  <span>Excel</span>
                </button>
              </div>
            ) : null}
          </div>

          {activeNavGroup && (section === 'books' || section === 'informes' || activeNavGroup.tabs.length > 1) ? (
            <div className="acct-subnav-pages" role="tablist" aria-label={
              section === 'books'
                ? 'Libros'
                : section === 'informes'
                  ? 'Informes'
                  : activeNavGroup.label
            }>
              {activeNavGroup.tabs.map((tab) => {
                const Icon = tab.icon;
                const isActive = isNavTabActive(tab, subTab);
                return (
                  <button
                    key={tab.key + (tab.hub ? '-hub' : '')}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-current={isActive ? 'page' : undefined}
                    title={tab.label}
                    onMouseDown={preventButtonScroll}
                    onClick={() => setSubTab(resolveNavTabKey(tab, subTab))}
                    className={[
                      'acct-subnav-item',
                      isActive ? 'is-active' : '',
                      tab.accent === 'create' ? 'is-create' : '',
                      tab.accent === 'charts' ? 'is-charts' : '',
                      tab.hub ? 'is-hub' : '',
                    ].filter(Boolean).join(' ')}
                  >
                    <Icon size={14} strokeWidth={isActive ? 2.4 : 2} aria-hidden="true" />
                    <span className="acct-subnav-item-full">{tab.label}</span>
                    <span className="acct-subnav-item-short">{tab.short}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </nav>
      )}

      {section === 'caja' && accountingTabs.length <= 1 && (
        <div className="acct-cashier-bar" role="status">
          <Wallet size={16} aria-hidden="true" />
          <div>
            <strong>Caja</strong>
            <span>Efectivo, bancos, cheques y cobranzas del turno</span>
          </div>
        </div>
      )}

      {section === 'caja' && accountingTabs.length > 1 && (
        <nav className="acct-treasury-hub" aria-label="Módulos de caja">
          {CAJA_HUB_TABS.filter((t) => accountingTabs.includes(t.key)).map((tab) => {
            const Icon = tab.icon;
            const isActive = subTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                className={['acct-treasury-hub-item', isActive ? 'is-active' : ''].filter(Boolean).join(' ')}
                aria-current={isActive ? 'page' : undefined}
                onMouseDown={preventButtonScroll}
                onClick={() => setSubTab(tab.key)}
              >
                <Icon size={14} aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      {section === 'operation' && TREASURY_TABS.has(subTab) && accountingTabs.length > 1 && (
        <nav className="acct-treasury-hub" aria-label="Módulos de operación">
          {TREASURY_HUB_TABS.filter((t) => accountingTabs.includes(t.key)).map((tab) => {
            const Icon = tab.icon;
            const isActive = subTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                className={[
                  'acct-treasury-hub-item',
                  isActive ? 'is-active' : '',
                  tab.accent === 'debits' ? 'is-debits' : '',
                ].filter(Boolean).join(' ')}
                aria-current={isActive ? 'page' : undefined}
                onMouseDown={preventButtonScroll}
                onClick={() => setSubTab(tab.key)}
              >
                <Icon size={14} aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      {BALANCE_TABS.has(subTab) && accountingTabs.length > 1 && (
        <nav className="acct-view-strip" role="tablist" aria-label="Vistas de balance">
          {BALANCE_HUB_TABS.filter((t) => accountingTabs.includes(t.key)).map((tab) => {
            const Icon = tab.icon;
            const isActive = tab.key === 'balance'
              ? (subTab === 'balance' || subTab === 'balance_monthly')
              : subTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-current={isActive ? 'page' : undefined}
                className={['acct-view-chip', isActive ? 'is-active' : ''].filter(Boolean).join(' ')}
                onMouseDown={preventButtonScroll}
                onClick={() => setSubTab(tab.key)}
              >
                <Icon size={14} aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </nav>
      )}

      <div className="page-stage">
      {subTab === 'diary' && (
        <div className="fade-in mb-folio">
          <header className="mb-folio-head">
            <div>
              <p className="mb-folio-kicker">Libro diario</p>
              <h3 className="mb-folio-title">Asientos oficiales</h3>
              <p className="mb-folio-meta">
                {diaryPeriod || 'Sin movimientos en el recorte'}
                {' · '}Liquidaciones de cuota, caja y cobros vivos. Partida doble, del más reciente al más antiguo. Los anulados no se muestran.
              </p>
            </div>
          </header>

          <dl className="mb-folio-kpis">
            <div className="mb-folio-kpi is-net">
              <dt>Asientos</dt>
              <dd>{diarySummary.count}</dd>
              <p>Numerados desde el más antiguo</p>
            </div>
            <div className="mb-folio-kpi">
              <dt>Debe</dt>
              <dd>{formatCurrency(diarySummary.debit)}</dd>
              <p>Suma del recorte visible</p>
            </div>
            <div className="mb-folio-kpi">
              <dt>Haber</dt>
              <dd>{formatCurrency(diarySummary.credit)}</dd>
              <p>Tiene que igualar al debe</p>
            </div>
            <div className={['mb-folio-kpi', diarySummary.squared ? 'is-net' : diarySummary.count ? 'is-out' : ''].filter(Boolean).join(' ')}>
              <dt>Cuadre</dt>
              <dd>{diarySummary.count === 0 ? '—' : diarySummary.squared ? 'Cuadrado' : `${diarySummary.unbalanced}`}</dd>
              <p>{diarySummary.squared ? 'Debe = Haber en todos' : diarySummary.count ? 'Asientos desbalanceados' : 'Sin asientos para cuadrar'}</p>
            </div>
          </dl>

          <div className="jd-toolbar">
            <div className="jd-toolbar-search">
              <label className="form-label" htmlFor="acct-diary-search">Buscar</label>
              <div className="acct-search-field">
                <Search size={14} aria-hidden="true" />
                <input
                  id="acct-diary-search"
                  type="search"
                  placeholder="Glosa, cuenta, n.º de asiento o importe…"
                  className="form-input"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="form-label" htmlFor="acct-diary-from">Desde</label>
              <input
                id="acct-diary-from"
                type="date"
                className="form-input"
                value={filterStartDate}
                onChange={(e) => setFilterStartDate(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label" htmlFor="acct-diary-to">Hasta</label>
              <input
                id="acct-diary-to"
                type="date"
                className="form-input"
                value={filterEndDate}
                onChange={(e) => setFilterEndDate(e.target.value)}
              />
            </div>
            <button
              type="button"
              onClick={() => { setSearchTerm(''); setFilterStartDate(''); setFilterEndDate(''); }}
              className="btn btn-secondary btn-sm"
            >
              Limpiar
            </button>
          </div>

          <ul className="jd-legend" aria-label="Tipos de asiento">
            <li className="is-liq">Liquidación de cuota</li>
            <li className="is-lila">Caja y bancos</li>
            <li className="is-live">Cobro, pileta o evento vivo</li>
          </ul>

          {filteredJournalEntries.length === 0 ? (
            <div className="jd-empty">
              <ShieldAlert size={28} aria-hidden="true" />
              <p>No hay asientos con esos filtros. Probá otra fecha o registrá un asiento.</p>
            </div>
          ) : (
            <div className="jd-book">
              {diaryMonths.map((month) => {
                const monthOpen = openDiaryMonth === month.key;
                const selectedDay = month.days.find((day) => day.key === openDiaryDay);
                return (
                  <section
                    key={month.key}
                    className={['jd-month', monthOpen ? 'is-open' : ''].filter(Boolean).join(' ')}
                  >
                    <button
                      type="button"
                      className="jd-month-toggle"
                      aria-expanded={monthOpen}
                      onClick={() => {
                        setOpenDiaryMonth((current) => (current === month.key ? null : month.key));
                        setOpenDiaryDay(month.days[0]?.key || null);
                      }}
                    >
                      <span>
                        {month.label}
                        <em>{month.count === 1 ? '1 asiento' : `${month.count} asientos`}</em>
                        <JournalKindChips mix={month.mix} />
                      </span>
                      <ChevronDown size={16} className="jd-day-chevron" aria-hidden="true" />
                    </button>
                    {monthOpen ? (
                      <div className="jd-month-body">
                        <div className="jd-day-strip" role="tablist" aria-label={`Días de ${month.label}`}>
                          {month.days.map((day) => {
                            const selected = openDiaryDay === day.key;
                            const family = journalDayFamily(day.mix);
                            return (
                              <button
                                key={day.key}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                className={['jd-day-chip', `is-${family}`, selected ? 'is-active' : ''].filter(Boolean).join(' ')}
                                onClick={() => setOpenDiaryDay(day.key)}
                              >
                                {day.key === 'sin-fecha' ? '—' : journalDayNumber(day.key)}
                                <em>{day.count || day.entries.length}</em>
                              </button>
                            );
                          })}
                        </div>
                        {selectedDay ? (
                          <>
                            <p className="jd-day-caption">
                              <time dateTime={selectedDay.key === 'sin-fecha' ? undefined : selectedDay.key}>
                                {selectedDay.key === 'sin-fecha' ? 'Sin fecha' : formatISODateLongAR(selectedDay.key)}
                              </time>
                              <em>{selectedDay.count === 1 ? '1 asiento' : `${selectedDay.count} asientos`}</em>
                              <JournalKindChips mix={selectedDay.mix} />
                            </p>
                            {selectedDay.entries.map((entry) => (
                              <JournalEntryLeaf
                                key={entry.id}
                                entry={entry}
                                ordinal={journalOrdinals.get(entry.id)}
                                chart={chartOfAccounts}
                              />
                            ))}
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'mayor' && (
        <div className="fade-in mb-folio">
          <header className="mb-folio-head">
            <div>
              <p className="mb-folio-kicker">Libro mayor</p>
              <h3 className="mb-folio-title">{selectedMayorAccount || 'Cuenta'}</h3>
              <p className="mb-folio-meta">
                Saldo según la naturaleza de la cuenta, del más antiguo al más reciente. Mismo libro que el diario: liquidaciones, caja y asientos vivos.
              </p>
            </div>
          </header>

          <dl className="mb-folio-kpis is-split">
            <div className="mb-folio-kpi">
              <dt>Movimientos</dt>
              <dd>{mayorReport.lines.length}</dd>
              <p>Líneas imputadas a esta cuenta</p>
            </div>
            <div className={['mb-folio-kpi', mayorReport.finalBalance >= 0 ? 'is-net' : 'is-out'].filter(Boolean).join(' ')}>
              <dt>Saldo</dt>
              <dd>{formatCurrency(mayorReport.finalBalance)}</dd>
              <p>{mayorReport.account?.accountType === 'income' || mayorReport.account?.accountType === 'liability' || mayorReport.account?.accountType === 'equity' ? 'Naturaleza acreedora' : 'Naturaleza deudora'}</p>
            </div>
          </dl>

          <div className="jd-toolbar">
            <div className="jd-toolbar-search">
              <label className="form-label" htmlFor="acct-mayor-account">Cuenta</label>
              <select
                id="acct-mayor-account"
                className="form-input"
                value={selectedMayorAccount}
                onChange={(e) => setSelectedMayorAccount(e.target.value)}
              >
                {ALL_ACCOUNTS.map((acc) => (
                  <option key={acc} value={acc}>{acc}</option>
                ))}
              </select>
            </div>
          </div>

          {mayorMonths.length === 0 ? (
            <div className="jd-empty">
              <p>No hay movimientos en {selectedMayorAccount}.</p>
            </div>
          ) : (
            <div className="jd-book">
              {mayorMonths.map((month) => {
                const monthOpen = openMayorMonth === month.key;
                const closeBalance = month.days[month.days.length - 1]?.lines.at(-1)?.balance ?? 0;
                const selectedDay = month.days.find((day) => day.key === openMayorDay);
                return (
                  <section
                    key={month.key}
                    className={['jd-month', monthOpen ? 'is-open' : ''].filter(Boolean).join(' ')}
                  >
                    <button
                      type="button"
                      className="jd-month-toggle"
                      aria-expanded={monthOpen}
                      onClick={() => {
                        setOpenMayorMonth((current) => (current === month.key ? null : month.key));
                        const days = month.days;
                        setOpenMayorDay(days[days.length - 1]?.key || null);
                      }}
                    >
                      <span>
                        {month.label}
                        <em>
                          {month.count === 1 ? '1 movimiento' : `${month.count} movimientos`}
                          {' · '}
                          {formatCurrency(closeBalance)}
                        </em>
                      </span>
                      <ChevronDown size={16} className="jd-day-chevron" aria-hidden="true" />
                    </button>
                    {monthOpen ? (
                      <div className="jd-month-body">
                        <div className="jd-day-strip" role="tablist" aria-label={`Días de ${month.label}`}>
                          {month.days.map((day) => {
                            const selected = openMayorDay === day.key;
                            return (
                              <button
                                key={day.key}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                className={['jd-day-chip', selected ? 'is-active' : ''].filter(Boolean).join(' ')}
                                onClick={() => setOpenMayorDay(day.key)}
                              >
                                {day.key === 'sin-fecha' ? '—' : journalDayNumber(day.key)}
                                <em>{day.lines.length}</em>
                              </button>
                            );
                          })}
                        </div>
                        {selectedDay ? (
                          <>
                            <p className="jd-day-caption">
                              <time dateTime={selectedDay.key === 'sin-fecha' ? undefined : selectedDay.key}>
                                {selectedDay.key === 'sin-fecha' ? 'Sin fecha' : formatISODateLongAR(selectedDay.key)}
                              </time>
                              <em>{selectedDay.lines.length === 1 ? '1 movimiento' : `${selectedDay.lines.length} movimientos`}</em>
                            </p>
                            <div className="table-responsive">
                              <table className="admin-table mb-folio-table">
                                <thead>
                                  <tr>
                                    <th>Glosa</th>
                                    <th style={{ textAlign: 'right' }}>Debe</th>
                                    <th style={{ textAlign: 'right' }}>Haber</th>
                                    <th style={{ textAlign: 'right' }}>Saldo</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {selectedDay.lines.map((line) => (
                                    <tr key={line.id}>
                                      <td>{line.description}</td>
                                      <td style={{ textAlign: 'right' }}>{line.debit > 0 ? formatCurrency(line.debit) : '—'}</td>
                                      <td style={{ textAlign: 'right' }}>{line.credit > 0 ? formatCurrency(line.credit) : '—'}</td>
                                      <td style={{
                                        textAlign: 'right',
                                        fontWeight: 700,
                                        color: line.balance >= 0 ? 'var(--emerald-accent)' : 'var(--danger-accent)',
                                      }}>
                                        {formatCurrency(line.balance)}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'create' && (
        <div className="fade-in mb-folio">
          <header className="mb-folio-head">
            <div>
              <p className="mb-folio-kicker">Nuevo asiento</p>
              <h3 className="mb-folio-title">Partida doble</h3>
              <p className="mb-folio-meta">
                Fecha en calendario argentino. El asiento no se guarda si el debe no iguala al haber.
              </p>
            </div>
          </header>

          {formSuccess ? (
            <div className="jd-empty">
              <CheckCircle2 size={36} aria-hidden="true" />
              <p>Asiento registrado en el libro diario.</p>
            </div>
          ) : (
            <form onSubmit={handleSaveEntry} className="jd-form">
              <div className="jd-form-meta responsive-form-grid">
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Fecha</label>
                  <input
                    type="date"
                    className="form-input"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    required
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Glosa</label>
                  <input
                    type="text"
                    placeholder="Cobro de cuota, socio…"
                    className="form-input"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    required
                  />
                </div>
              </div>

              {/* Detalle de Partidas Dinámicas */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.5rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr 40px', fontSize: '0.75rem', textTransform: 'uppercase', color: 'var(--text-gold)', fontWeight: '600' }} className="entry-form-row">
                  <div>Cuenta Contable</div>
                  <div>Tipo Movimiento</div>
                  <div>Importe ARS</div>
                  <div></div>
                </div>

                {lines.map((line, index) => (
                  <div key={index} className="entry-form-row fade-in">
                    <div>
                      <select
                        className="form-input"
                        value={line.account}
                        onChange={(e) => updateLine(index, 'account', e.target.value)}
                        style={{ padding: '0.55rem' }}
                      >
                        {ALL_ACCOUNTS.map(acc => (
                          <option key={acc} value={acc} style={{ background: 'var(--bg-secondary)', color: 'var(--text-primary)' }}>
                            {acc}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <select
                        className="form-input"
                        value={line.type}
                        onChange={(e) => updateLine(index, 'type', e.target.value)}
                        style={{ padding: '0.55rem' }}
                      >
                        <option value="debit" style={{ background: 'var(--bg-secondary)' }}>Debe (Débito)</option>
                        <option value="credit" style={{ background: 'var(--bg-secondary)' }}>Haber (Crédito)</option>
                      </select>
                    </div>
                    <div>
                      <input
                        type="number"
                        placeholder="Importe"
                        className="form-input"
                        value={line.amount}
                        onChange={(e) => updateLine(index, 'amount', e.target.value)}
                        style={{ padding: '0.55rem' }}
                        min="0.01"
                        step="0.01"
                        required
                      />
                    </div>
                    <div>
                      <button
                        type="button"
                        onClick={() => removeLine(index)}
                        className="btn btn-danger btn-sm"
                        style={{ padding: '0.55rem', display: 'flex', width: '100%', justifyContent: 'center' }}
                        disabled={lines.length <= 2}
                        title="Eliminar Línea"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                <button
                  type="button"
                  onClick={addLine}
                  className="btn btn-secondary btn-sm"
                  style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}
                >
                  <Plus size={14} /> Añadir Cuenta / Línea
                </button>
              </div>

              {formError ? (
                <p className="mb-folio-status is-error">{formError}</p>
              ) : null}

              <div className={['jd-balance', isBalanced ? 'is-ok' : 'is-off'].join(' ')}>
                <div>
                  <span>Debe {formatCurrency(totalDebit)}</span>
                  <span>Haber {formatCurrency(totalCredit)}</span>
                </div>
                <strong>
                  {totalDebit === 0 && totalCredit === 0
                    ? 'Cargá el debe y el haber'
                    : isBalanced
                      ? 'Cuadrado'
                      : `Faltan ${formatCurrency(imbalanceDiff)}`}
                </strong>
              </div>

              <div className="jd-form-actions">
                <button
                  type="submit"
                  className="btn btn-tan"
                  disabled={!isBalanced || savingEntry}
                >
                  <BookOpen size={16} /> {savingEntry ? 'Guardando…' : 'Guardar asiento'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      <Suspense fallback={PANEL_FALLBACK}>
      {subTab === 'balance' && (
        <MonthlyBalancePanel
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
        />
      )}

      {/* SUB-TAB 4: BALANCE PATRIMONIAL (diario) */}
      {subTab === 'balance_patrimonial' && (
        <div className="glass-card fade-in" style={{ padding: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <div>
              <h4 className="serif-font" style={{ fontSize: '1.35rem' }}>Balance General de Situación Patrimonial</h4>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.1rem' }}>Actualizado dinámicamente según Libro Diario</p>
            </div>
            <div style={{ fontSize: '0.8rem', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border-glass)', padding: '0.35rem 0.75rem', borderRadius: '20px' }}>
              Ecuación: Activo = Pasivo + Patrimonio Neto
            </div>
          </div>

          <div className="table-responsive">
            <table className="balance-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Conceptos y Cuentas Contables</th>
                  <th style={{ textAlign: 'right' }}>Saldos Parciales</th>
                  <th style={{ textAlign: 'right' }}>Total Cuentas</th>
                </tr>
              </thead>
              <tbody>
                {/* 1. ACTIVOS */}
                <tr className="balance-row-category">
                  <td>ACTIVO (Bienes y Derechos)</td>
                  <td></td>
                  <td></td>
                </tr>
                {ACCOUNT_PLAN.activos.map(acc => (
                  <tr key={acc} className="balance-row-account">
                    <td>{acc}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(getAccountBalance(acc))}</td>
                    <td></td>
                  </tr>
                ))}
                <tr className="balance-row-subtotal">
                  <td style={{ paddingLeft: '1rem' }}>Total Activos Corrientes y No Corrientes</td>
                  <td></td>
                  <td style={{ textAlign: 'right', fontWeight: '700' }}>{formatCurrency(totalActivos)}</td>
                </tr>

                {/* 2. PASIVOS */}
                <tr className="balance-row-category">
                  <td>PASIVO (Obligaciones y Deudas)</td>
                  <td></td>
                  <td></td>
                </tr>
                {ACCOUNT_PLAN.pasivos.map(acc => (
                  <tr key={acc} className="balance-row-account">
                    <td>{acc}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(getAccountBalance(acc))}</td>
                    <td></td>
                  </tr>
                ))}
                <tr className="balance-row-subtotal">
                  <td style={{ paddingLeft: '1rem' }}>Total Pasivos de Corto y Largo Plazo</td>
                  <td></td>
                  <td style={{ textAlign: 'right', fontWeight: '700' }}>{formatCurrency(totalPasivos)}</td>
                </tr>

                {/* 3. PATRIMONIO NETO */}
                <tr className="balance-row-category">
                  <td>PATRIMONIO NETO (Recursos Propios)</td>
                  <td></td>
                  <td></td>
                </tr>
                {ACCOUNT_PLAN.patrimonioNeto.map(acc => (
                  <tr key={acc} className="balance-row-account">
                    <td>{acc}</td>
                    <td style={{ textAlign: 'right' }}>{formatCurrency(getAccountBalance(acc))}</td>
                    <td></td>
                  </tr>
                ))}
                {/* Mostrar Utilidad del Período de manera dinámica */}
                <tr className="balance-row-account" style={{ fontStyle: 'italic' }}>
                  <td>Utilidad Neta del Ejercicio Actual</td>
                  <td style={{ textAlign: 'right', color: utilidadNeta >= 0 ? 'var(--emerald-accent)' : 'var(--danger-accent)' }}>
                    {formatCurrency(utilidadNeta)}
                  </td>
                  <td></td>
                </tr>
                <tr className="balance-row-subtotal">
                  <td style={{ paddingLeft: '1rem' }}>Total Patrimonio Neto Consolidado</td>
                  <td></td>
                  <td style={{ textAlign: 'right', fontWeight: '700' }}>{formatCurrency(totalPatrimonioNetoTotal)}</td>
                </tr>

                {/* FILA DE CIERRE GLOBAL */}
                <tr className="balance-row-total">
                  <td>TOTAL DE ACTIVOS</td>
                  <td></td>
                  <td style={{ textAlign: 'right' }}>{formatCurrency(totalActivos)}</td>
                </tr>
                <tr className="balance-row-total">
                  <td>TOTAL DE PASIVO + PATRIMONIO NETO</td>
                  <td></td>
                  <td style={{ textAlign: 'right' }}>{formatCurrency(pasivoMasPatrimonio)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Banner de Verificación de Cuadre Contable */}
          <div style={{
            display: 'flex',
            gap: '0.75rem',
            alignItems: 'center',
            background: isBalanceSquared ? 'rgba(16, 185, 129, 0.05)' : 'rgba(239, 68, 68, 0.08)',
            color: isBalanceSquared ? 'var(--emerald-accent)' : 'var(--danger-accent)',
            padding: '1rem',
            borderRadius: '8px',
            border: `1px solid ${isBalanceSquared ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.35)'}`,
            fontSize: '0.9rem',
            marginTop: '1.5rem',
            fontWeight: '600',
          }}>
            {isBalanceSquared ? <CheckCircle2 size={18} style={{ flexShrink: 0 }} /> : <ShieldAlert size={18} style={{ flexShrink: 0 }} />}
            <div>
              {isBalanceSquared ? (
                <span>El Balance se encuentra cuadrado. Activos = Pasivos + PN ({formatCurrency(totalActivos)}).</span>
              ) : (
                <span>
                  Descuadre de {formatCurrency(balanceDiff)}: Activos {formatCurrency(totalActivos)} ≠ Pasivo+PN {formatCurrency(pasivoMasPatrimonio)}.
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'results' && (
        <div className="fade-in mb-folio">
          <header className="mb-folio-head">
            <div>
              <p className="mb-folio-kicker">Estado de resultados</p>
              <h3 className="mb-folio-title">{utilidadNeta >= 0 ? 'Superávit' : 'Déficit'}</h3>
              <p className="mb-folio-meta">
                Ingresos {formatCurrency(totalIngresos)} · Egresos {formatCurrency(totalGastos)} · margen {totalIngresos > 0 ? `${Math.round((utilidadNeta / totalIngresos) * 100)}%` : '—'}
              </p>
            </div>
          </header>

          <div className="table-responsive">
            <table className="balance-table">
              <thead>
                <tr>
                  <th style={{ textAlign: 'left' }}>Estructura de Resultados</th>
                  <th style={{ textAlign: 'right' }}>Importes Parciales</th>
                  <th style={{ textAlign: 'right' }}>Importe Acumulado</th>
                </tr>
              </thead>
              <tbody>
                {/* INGRESOS */}
                <tr className="balance-row-category">
                  <td>INGRESOS OPERATIVOS (Ganancias)</td>
                  <td></td>
                  <td></td>
                </tr>
                {ACCOUNT_PLAN.ingresos.map(acc => (
                  <tr key={acc} className="balance-row-account">
                    <td>{acc}</td>
                    <td style={{ textAlign: 'right', color: 'var(--emerald-accent)' }}>+{formatCurrency(getAccountBalance(acc))}</td>
                    <td></td>
                  </tr>
                ))}
                <tr className="balance-row-subtotal">
                  <td style={{ paddingLeft: '1rem' }}>Ingresos Brutos Operacionales</td>
                  <td></td>
                  <td style={{ textAlign: 'right', color: 'var(--emerald-accent)', fontWeight: '700' }}>
                    {formatCurrency(totalIngresos)}
                  </td>
                </tr>

                {/* GASTOS */}
                <tr className="balance-row-category">
                  <td>GASTOS OPERATIVOS (Egresos)</td>
                  <td></td>
                  <td></td>
                </tr>
                {ACCOUNT_PLAN.gastos.map(acc => (
                  <tr key={acc} className="balance-row-account">
                    <td>{acc}</td>
                    <td style={{ textAlign: 'right', color: 'var(--danger-accent)' }}>-{formatCurrency(getAccountBalance(acc))}</td>
                    <td></td>
                  </tr>
                ))}
                <tr className="balance-row-subtotal">
                  <td style={{ paddingLeft: '1rem' }}>Egresos Brutos de Operación y Mantenimiento</td>
                  <td></td>
                  <td style={{ textAlign: 'right', color: 'var(--danger-accent)', fontWeight: '700' }}>
                    -{formatCurrency(totalGastos)}
                  </td>
                </tr>

                {/* RESULTADO NETO */}
                <tr className="balance-row-total" style={{ background: utilidadNeta >= 0 ? 'rgba(16, 185, 129, 0.04)' : 'rgba(239, 68, 68, 0.04)' }}>
                  <td style={{ textTransform: 'uppercase' }}>Utilidad Neta (Superávit / Déficit del Ejercicio)</td>
                  <td></td>
                  <td style={{ 
                    textAlign: 'right', 
                    color: utilidadNeta >= 0 ? 'var(--emerald-accent)' : 'var(--danger-accent)',
                    fontWeight: '800',
                    fontSize: '1.1rem'
                  }}>
                    {formatCurrency(utilidadNeta)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'acct_reports' && (
        <AccountingReportsPanel
          members={members}
          reports={accountingReports}
          onRecordReport={onRecordAccountingReport}
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
          feePeriods={feePeriods}
          cashMovements={cashMovements}
          pendingCollections={unidentifiedCollections}
          onOpenLibreDeuda={() => setSubTab('libre_deuda')}
          onOpenFamilyBalances={() => setSubTab('family_balances')}
        />
      )}

      {subTab === 'family_balances' && (
        <FamilyGroupBalancesPanel
          members={members}
          reports={accountingReports}
          onRecordReport={onRecordAccountingReport}
        />
      )}

      {subTab === 'member_discounts' && (
        <MemberDiscountsPanel members={members} />
      )}

      {subTab === 'bonificaciones' && (
        <BonificacionesPanel members={members} />
      )}

      {subTab === 'siap' && (
        <SiapPanel />
      )}

      {subTab === 'libre_deuda' && (
        <LibreDeudaPanel
          members={members}
          reports={accountingReports}
          onRecordReport={onRecordAccountingReport}
        />
      )}

      {subTab === 'charts' && (
        <ResultsChartsPanel
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
          accountPlan={ACCOUNT_PLAN}
          getAccountBalance={getAccountBalance}
          totals={{
            ingresos: totalIngresos,
            gastos: totalGastos,
            resultado: utilidadNeta,
            activos: totalActivos,
            pasivos: totalPasivos,
            patrimonio: totalPatrimonioNetoTotal,
            pasivoPn: pasivoMasPatrimonio,
            squared: isBalanceSquared,
            balanceDiff,
            activoBarPct,
            pasivoBarPct,
          }}
          onOpenAccount={(name) => {
            setSelectedMayorAccount(name);
            setSubTab('mayor');
          }}
        />
      )}

      {subTab === 'plan' && (setChartOfAccounts || upsertChartAccount) && (
        <ChartOfAccountsPanel
          chartOfAccounts={chartOfAccounts}
          setChartOfAccounts={setChartOfAccounts}
          upsertChartAccount={upsertChartAccount}
          journalEntries={officialJournal}
        />
      )}

      {subTab === 'colonia' && (
        <Suspense fallback={PANEL_FALLBACK}>
          <ColoniaTab roles={roles} role={role} members={members} paymentPlans={paymentPlans} />
        </Suspense>
      )}

      {subTab === 'cash' && openRegister && (
        <CashRegistersPanel
          cashRegisters={cashRegisters}
          cashSessions={cashSessions}
          cashMovements={cashMovements}
          accessinCashMovements={accessinCashMovements}
          accessinCheques={accessinCheques}
          accessinCobranzas={accessinCobranzas}
          accessinSupplierPayments={accessinSupplierPayments}
          accessinBankAccounts={accessinBankAccounts}
          upsertBankAccount={upsertBankAccount}
          deleteBankAccount={deleteBankAccount}
          addBankAccountEntry={addBankAccountEntry}
          chartOfAccounts={chartOfAccounts}
          journalEntries={officialJournal}
          otherIncomes={otherIncomes}
          members={members}
          paymentOrders={paymentOrders}
          expenses={expenses}
          openRegister={openRegister}
          closeRegister={closeRegister}
          addCashMovement={addCashMovement}
          transferCash={transferCash}
          onNavigate={setSubTab}
          onSendMessage={onSendMessage}
        />
      )}

      {subTab === 'expenses' && submitExpense && (
        <ExpensesPanel
          expenses={expenses}
          chartOfAccounts={chartOfAccounts}
          suppliers={suppliers}
          submitExpense={submitExpense}
          setExpenseApproved={setExpenseApproved}
          setExpenseRejected={setExpenseRejected}
          setExpensePaid={setExpensePaid}
          expenseImports={expenseImports}
          onImportExpenses={onImportExpenses}
          initialView={importFromUrl === 'gastos' ? 'import' : 'list'}
          perfilFiscal={perfilFiscal}
        />
      )}

      {subTab === 'suppliers' && upsertSupplier && (
        <SuppliersPanel
          suppliers={suppliers}
          upsertSupplier={upsertSupplier}
          toggleSupplierStatus={toggleSupplierStatus}
          expenses={expenses}
          paymentImports={paymentImports}
          onImportSupplierPayments={onImportSupplierPayments}
          onCreateSupplierEntry={onCreateSupplierEntry}
          onNavigate={setSubTab}
          supplierEntries={supplierEntries}
          paymentOrders={paymentOrders}
        />
      )}

      {subTab === 'retenciones' && upsertRetencion && (
        <RetencionesPanel
          retenciones={retenciones}
          upsertRetencion={upsertRetencion}
          suppliers={suppliers}
          paymentOrders={paymentOrders}
        />
      )}

      {subTab === 'impuestos' && (
        <ImpuestosPanel
          comprobantes={comprobantes}
          liquidaciones={liquidaciones}
          perfilFiscal={perfilFiscal}
          retenciones={retenciones}
          expenses={expenses}
          otherIncomes={otherIncomes}
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
          onSavePerfil={onSavePerfilFiscal}
          onSaveComprobante={onSaveComprobante}
          onVoidComprobante={onVoidComprobante}
          onSaveLiquidacion={onSaveLiquidacion}
          onPostLiquidacion={onPostLiquidacion}
          onPayLiquidacion={onPayLiquidacion}
        />
      )}

      {subTab === 'other_incomes' && onCreateOtherIncome && (
        <OtherIncomePanel
          items={otherIncomes}
          onCreate={onCreateOtherIncome}
          members={members}
          onSendMessage={onSendMessage}
        />
      )}

      {subTab === 'interest_generators' && onUpsertInterestGenerator && (
        <InterestGeneratorPanel
          generators={interestGenerators}
          runs={interestRuns}
          members={members}
          onUpsertGenerator={onUpsertInterestGenerator}
          onDeleteGenerator={onDeleteInterestGenerator}
          onRunGenerator={async (result) => {
            await onRecordInterestRun?.(result);
            if (typeof setMembers === 'function' && result?.memberBalancePatches?.length) {
              const deltaById = new Map();
              result.memberBalancePatches.forEach((p) => {
                deltaById.set(
                  String(p.memberId),
                  (deltaById.get(String(p.memberId)) || 0) + (Number(p.delta) || 0)
                );
              });
              setMembers((prev) => (prev || []).map((m) => {
                const delta = deltaById.get(String(m.memberId));
                if (!delta) return m;
                return {
                  ...m,
                  outstandingBalance: money((Number(m.outstandingBalance) || 0) + delta),
                };
              }));
            }
          }}
          onCancelRun={async (runId) => {
            const run = (interestRuns || []).find((r) => r.id === runId);
            await onCancelInterestRun?.(runId);
            if (run?.postsToDues === false) return;
            if (typeof setMembers === 'function' && run?.status === 'completed' && run?.entries?.length) {
              const deltaById = new Map();
              run.entries.forEach((e) => {
                deltaById.set(
                  String(e.memberId),
                  (deltaById.get(String(e.memberId)) || 0) - (Number(e.amount) || 0)
                );
              });
              setMembers((prev) => (prev || []).map((m) => {
                const delta = deltaById.get(String(m.memberId));
                if (!delta) return m;
                return {
                  ...m,
                  outstandingBalance: Math.max(
                    0,
                    money((Number(m.outstandingBalance) || 0) + delta)
                  ),
                };
              }));
            }
          }}
        />
      )}

      {subTab === 'unidentified' && upsertUnidentifiedCollection && (
        <UnidentifiedCollectionsPanel
          items={unidentifiedCollections}
          members={members}
          onAdd={upsertUnidentifiedCollection}
          onMatch={async (matched) => {
            const member = (members || []).find(
              (row) => String(row.memberId) === String(matched.matchedMemberId),
            );
            if (!member || typeof setMembers !== 'function') {
              upsertUnidentifiedCollection(matched);
              return;
            }
            const account = billingAccountMember(member, members);
            if (!account) {
              upsertUnidentifiedCollection(matched);
              return;
            }
            const due = Number(collectionPreview(account).cash) || 0;
            const transferAmt = Number(matched.amount) || 0;
            const payAmt = due > 0 ? Math.min(transferAmt, due) : transferAmt;
            const result = recordDuesCollection(member, {
              method: 'transferencia',
              amount: payAmt > 0 ? payAmt : null,
              bankId: 'macro',
              bankName: 'Banco Macro',
              receiptName: matched.bankRef || matched.originLabel || 'Cobranza identificada',
              treasuryMatch: true,
              members,
              today: matched.date
                ? new Date(`${String(matched.date).slice(0, 10)}T12:00:00`)
                : new Date(),
            });
            const saved = await persistDuesCollection(result, {
              setMembers,
              addJournalEntry,
            });
            void deliverPaymentReceipt({
              member: saved?.member || result.member,
              payment: saved?.payment || result.payment,
              onSendMessage,
              kind: 'cuota',
            });
            if (saved?.also?.payment) {
              void deliverPaymentReceipt({
                member: saved.also.member || saved.member,
                payment: saved.also.payment,
                onSendMessage,
                kind: 'cuota',
              });
            }
            upsertUnidentifiedCollection({
              ...matched,
              duesApplied: true,
              paymentId: saved?.payment?.id || result.payment?.id || null,
              journalEntryId: saved?.journalEntry?.id || null,
            });
          }}
          onReject={upsertUnidentifiedCollection}
        />
      )}

      {subTab === 'galicia' && upsertGaliciaDebit && (
        <GaliciaDebitsPanel
          items={galiciaDebits}
          members={members}
          onAdd={upsertGaliciaDebit}
          onSetStatus={upsertGaliciaDebit}
        />
      )}

      {subTab === 'prisma' && (
        <PrismaDebitsPanel members={members} />
      )}

      {subTab === 'debit_moves' && (
        <DebitMovesPanel members={members} setMembers={setMembers} />
      )}

      {subTab === 'fixed_expenses' && addFixedExpense && (
        <FixedExpensesPanel
          items={fixedExpenses}
          onAdd={addFixedExpense}
          onToggle={toggleFixedExpense}
        />
      )}

      {subTab === 'balances' && (
        <BalancesPanel
          members={members}
          suppliers={suppliers}
          supplierEntries={supplierEntries}
          paymentOrders={paymentOrders}
          cashRegisters={cashRegisters}
          cashSessions={cashSessions}
          cashMovements={cashMovements}
          accessinCashMovements={accessinCashMovements}
          accessinCheques={accessinCheques}
          accessinCobranzas={accessinCobranzas}
          accessinBankAccounts={accessinBankAccounts}
          journalEntries={officialJournal}
          otherIncomes={otherIncomes}
          chartOfAccounts={chartOfAccounts}
          onNavigate={setSubTab}
        />
      )}

      {subTab === 'payment_orders' && (
        <PaymentOrdersPanel
          items={paymentOrders}
          onDelete={onDeletePaymentOrder}
          setMembers={setMembers}
        />
      )}

      {subTab === 'credit_purchases' && (
        <MemberCreditPurchasesPanel members={members} />
      )}

      {subTab === 'balance_monthly' && (
        <MonthlyBalancePanel
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
        />
      )}

      {subTab === 'balance_summary' && (
        <MonthlyBalanceSummaryPanel
          journalEntries={officialJournal}
          chartOfAccounts={chartOfAccounts}
        />
      )}

      {subTab === 'balance_liquidation' && (
        <LiquidationCcPanel members={members} />
      )}
      </Suspense>
      </div>
    </div>
  );
}
