import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Users, Calendar, DollarSign, Activity, ShieldAlert,
  BookOpen, Book, ClipboardList, MessageSquare, Phone, Wallet, PieChart,
  FileSpreadsheet, Radio, Database, BellRing, PartyPopper, Trophy, Store, DoorOpen, QrCode, Newspaper, CreditCard,
  LayoutDashboard, ChevronRight, Briefcase, Headset, Settings, SlidersHorizontal, Building2, Waves, GraduationCap, Sparkles, TicketCheck, Banknote, Smartphone, BadgePercent, BarChart3, CircleDot, NotebookTabs, Menu, X, Sun, Search, UserMinus, Link2,
} from 'lucide-react';
import { DEFAULT_POOL_SETTINGS } from '../domain/pool/poolAccess';
import { DEFAULT_CHART_OF_ACCOUNTS, resolveAccountId } from '../domain/accounting/chartOfAccounts';
import { getAccountBalance as domainAccountBalance } from '../domain/accounting/journal';
import {
  allowedAdminTabsForRoles,
  canAccessConcessions,
  canAccessQrGate,
  canLiquidateDues,
  canPersistFeePeriodClosures,
  canManageMembers,
  canWriteMemberLedger,
  isAccountingBookSubtab,
  isAccountingCajaSubtab,
  isAccountingReportSubtab,
  isAccountingTreasurySubtab,
  isSuperAdmin,
  ROLE_LABELS,
  ROLE_PANEL_META,
} from '../domain/auth/roles';
import { keepPageAtTop, preventButtonScroll } from '../lib/scrollPage';
import { WarmPane } from './warmPane.jsx';
import { HelpSlot } from '../components/ui/ActionHelp';
import { countOverdueMembers, getUpcomingDuesMembers } from '../domain/members/dues';
import { groupOpenAppPaymentRequests } from '../domain/members/appPaymentRequests';
import { isLiveMember, isTitularMember, mergeMemberRecord } from '../domain/members/households';
import { useAuth } from '../context/AuthContext';
import { repos } from '../data/bootstrap';
import { buildClubReview } from '../domain/review/buildClubReview';
import { membershipMovesSeed } from '../domain/members/membershipMoves';
import { feeAccountDetailsForPeriod, feeAccountDetailsSeed } from '../domain/accounting/feeAccountDetails';
import { monthlyBalanceCards, monthlyBalanceSeed } from '../domain/accounting/monthlyBalance';
import { monthlyBalanceSummarySeed } from '../domain/accounting/monthlyBalanceSummary';
import { detailedCcSeed } from '../domain/accounting/detailedCurrentAccounts';
import { cashSeed } from '../domain/accounting/cashLedger';
import { cobranzasSeed } from '../domain/accounting/cobranzas';
import { composeClubFinance, financeFromMonthlySummary, financeFromSummary, lilaContabilidadFromSnapshots } from '../domain/accounting/opsFinanceSnapshot';
import { useSnapshotSeed } from '../hooks/useSnapshots';
import { todayISODateAR } from '../lib/arDate';
import JevFloatChat from '../components/admin/JevFloatChat';
import { safeDeskAction } from '../domain/assistant/deskActions';

const AccountingTab = lazy(() => import('../components/AccountingTab'));
const StaffTab = lazy(() => import('../components/StaffTab'));
const AlertsPanel = lazy(() => import('../components/erp/AlertsPanel'));
const ClubEventsPanel = lazy(() => import('../components/erp/ClubEventsPanel'));
const AdminDashboardTab = lazy(() => import('../components/admin/AdminDashboardTab'));
const MembersTab = lazy(() => import('../components/admin/MembersTab'));
const IncomePulse = lazy(() => import('../components/admin/IncomePulse'));
const MemberLookupPanel = lazy(() => import('../components/admin/MemberLookupPanel'));
const MembersWithAppPanel = lazy(() => import('../components/admin/MembersWithAppPanel'));
const AmetMembersPanel = lazy(() => import('../components/admin/AmetMembersPanel'));
const TenisMembersPanel = lazy(() => import('../components/admin/TenisMembersPanel'));
const MembersStatsPanel = lazy(() => import('../components/admin/MembersStatsPanel'));
const BajasLicenciasPage = lazy(() => import('../components/admin/BajasLicenciasPage'));
const HouseholdReviewPage = lazy(() => import('../components/admin/HouseholdReviewPage'));
const MemberProfilePanel = lazy(() => import('../components/admin/MemberProfilePanel'));
const StaffProfilePanel = lazy(() => import('../components/admin/StaffProfilePanel'));
const BookingsTab = lazy(() => import('../components/admin/BookingsTab'));
const ClaimsTab = lazy(() => import('../components/admin/ClaimsTab'));
const MessagingTab = lazy(() => import('../components/admin/MessagingTab'));
const ReportsTab = lazy(() => import('../components/admin/ReportsTab'));
const SurveysTab = lazy(() => import('../components/admin/SurveysTab'));
const MigrationTab = lazy(() => import('../components/admin/MigrationTab'));
const SystemSettingsTab = lazy(() => import('../components/admin/SystemSettingsTab'));
const CuotasPanel = lazy(() => import('../components/erp/CuotasPanel'));
const DisciplinesTab = lazy(() => import('../components/admin/DisciplinesTab'));
const AccessLogsTab = lazy(() => import('../components/admin/AccessLogsTab'));
const PorteriaIncomePanel = lazy(() => import('../components/erp/PorteriaIncomePanel'));
const PorteriaBooksPanel = lazy(() => import('../components/erp/PorteriaBooksPanel'));
const ClubFacilitiesPanel = lazy(() => import('../components/admin/ClubFacilitiesPanel'));
const NewsCmsTab = lazy(() => import('../components/admin/NewsCmsTab'));
const SystemAdminTab = lazy(() => import('../components/admin/SystemAdminTab'));
const PortalUserProfilePanel = lazy(() => import('../components/admin/PortalUserProfilePanel'));
const TeachersTab = lazy(() => import('../components/admin/TeachersTab'));
const PoolTab = lazy(() => import('../components/admin/PoolTab'));
const PoolDayIncomePage = lazy(() => import('../components/admin/PoolDayIncomePage'));
const PoolSeasonStatsPage = lazy(() => import('../components/admin/PoolSeasonStatsPage'));
const ColoniaTab = lazy(() => import('../components/admin/ColoniaTab'));
const SubscriptionsPanel = lazy(() => import('../components/admin/SubscriptionsPanel'));
const JevReviewTab = lazy(() => import('../components/admin/JevReviewTab'));
const ConcessionsTab = lazy(() => import('../components/admin/ConcessionsTab'));

const TAB_FALLBACK = (
  <article className="glass-card fade-in" style={{ padding: '1.25rem' }}>
    <p className="ops-muted" style={{ margin: 0 }}>Cargando módulo…</p>
  </article>
);

/** La pantalla se carga al elegirla, en un hueco del navegador. No al pasar el mouse. */
const TAB_PREFETCH = {
  accounting: () => import('../components/AccountingTab'),
  books: () => import('../components/AccountingTab'),
  informes: () => import('../components/AccountingTab'),
  operation: () => import('../components/AccountingTab'),
  caja: () => import('../components/AccountingTab'),
  members: () => import('../components/admin/MembersTab'),
  members_search: () => import('../components/admin/MemberLookupPanel'),
  members_app: () => import('../components/admin/MembersWithAppPanel'),
  members_amet: () => import('../components/admin/AmetMembersPanel'),
  members_tenis: () => import('../components/admin/TenisMembersPanel'),
  members_stats: () => import('../components/admin/MembersStatsPanel'),
  members_bajas: () => import('../components/admin/BajasLicenciasPage'),
  members_vinculos: () => import('../components/admin/HouseholdReviewPage'),
  settings: () => import('../components/admin/SystemSettingsTab'),
  settings_bookings: () => import('../components/admin/ClubFacilitiesPanel'),
  settings_colonia: () => import('../components/admin/ColoniaTab'),
  dues: () => import('../components/erp/CuotasPanel'),
  dashboard: () => import('../components/admin/AdminDashboardTab'),
  reports: () => import('../components/admin/ReportsTab'),
  pool: () => import('../components/admin/PoolTab'),
  pool_day: () => import('../components/admin/PoolDayIncomePage'),
  pool_stats: () => import('../components/admin/PoolSeasonStatsPage'),
  colonia: () => import('../components/admin/ColoniaTab'),
  jev: () => import('../components/admin/JevReviewTab'),
  concessions: () => import('../components/admin/ConcessionsTab'),
};

const LILA_METRIC_SNAPSHOTS_LIGHT = [
  'accessinMonthlyBalance',
  'accessinMonthlyBalanceSummary',
  'accessinCashSnapshot',
];

const LILA_METRIC_SNAPSHOTS = [
  ...LILA_METRIC_SNAPSHOTS_LIGHT,
  'accessinDetailedCurrentAccounts',
  'accessinCobranzas',
];

function readLilaMetrics() {
  const monthly = monthlyBalanceSeed();
  const summary = monthlyBalanceSummarySeed();
  const summarySnapshot = summary.ACCESSIN_MONTHLY_BALANCE_SUMMARY_SNAPSHOT;
  const sections = summary.ACCESSIN_MONTHLY_BALANCE_SUMMARY_SECTIONS;
  const today = todayISODateAR();
  const currentMonth = financeFromMonthlySummary({
    snapshot: summarySnapshot,
    sections,
    today,
  });
  const latestCut = financeFromSummary({
    snapshot: summarySnapshot,
    sections,
  });
  const detailed = lilaContabilidadFromSnapshots({
    monthlySnapshot: monthly.ACCESSIN_MONTHLY_BALANCE_SNAPSHOT,
    detailedSnapshot: detailedCcSeed().ACCESSIN_DETAILED_CC_SNAPSHOT,
    cashSnapshot: cashSeed().ACCESSIN_CASH_SNAPSHOT,
    cobranzas: cobranzasSeed().ACCESSIN_COBRANZAS,
  });
  const summaryMoney = currentMonth || latestCut;
  return {
    money: summaryMoney || detailed,
    cards: monthlyBalanceCards(
      summaryMoney ? summarySnapshot : monthly.ACCESSIN_MONTHLY_BALANCE_SNAPSHOT,
    ),
  };
}

function findMemberForProfile(members = [], routeId) {
  if (!routeId) return null;
  const raw = decodeURIComponent(String(routeId));
  const digits = raw.replace(/\D/g, '');
  return (members || []).find((m) => {
    const id = String(m.memberId || '');
    const idDigits = id.replace(/\D/g, '');
    return id === raw
      || idDigits === digits
      || String(m.id || '') === raw
      || String(m.memberNumber || '') === raw;
  }) || null;
}

const GROUP_ICONS = {
  ops: Activity,
  club: Trophy,
  mgmt: Briefcase,
  care: Headset,
  admin: Building2,
  sys: Database,
};

/**
 * Panel operativo del club. Orquesta la cabecera, las métricas por rol y las
 * pestañas (cada una es un componente propio en src/components/admin/).
 */
export default function AdminView({
  members,
  membersCount = 0,
  membersLoading = false,
  membersProgress = { loaded: 0, total: 0 },
  reservations,
  setMembers,
  setReservations,
  persistReservation,
  updateReservationStatus,
  addReservation,
  journalEntries = [],
  setJournalEntries,
  addJournalEntry,
  staffMembers = [],
  setStaffMembers,
  staffHrRecords = [],
  setStaffHrRecords,
  claims = [],
  setClaims,
  messages = [],
  setMessages,
  refreshMessages,
  sendMessage,
  entryLogs = [],
  setEntryLogs,
  surveys = [],
  setSurveys,
  registeredUsersCount = 0,
  setRegisteredUsersCount,
  membershipApplications = [],
  setMembershipApplications,
  portalAccessRequests = [],
  setPortalAccessRequests,
  erp = {},
  latestNews = [],
  setNewsList,
  disciplineCatalog = [],
  setDisciplineCatalog,
  tierCatalog = [],
  setTierCatalog,
  userRole = 'admin',
  isZondaActive = false,
  setIsZondaActive,
  updateMember = null,
  poolAccesses = [],
  setPoolAccesses,
  recordPoolCanon,
  recordPoolSeasonSale,
  recordPoolGuestSale,
  poolSettings = DEFAULT_POOL_SETTINGS,
  setPoolSettings,
  clubSettings,
  setClubSettings,
  duesSettings,
  setDuesSettings,
  systemRules,
  setSystemRules,
  paymentPlans = [],
  setPaymentPlans,
  facilityCatalog = null,
  setFacilityCatalog = null,
}) {
  const { user } = useAuth();
  const chartOfAccounts = erp.chartOfAccounts || DEFAULT_CHART_OF_ACCOUNTS;
  const [ledgerCount, setLedgerCount] = useState(0);
  const roleSource = user?.roles?.length ? user.roles : userRole;
  const liquidateDues = canLiquidateDues(roleSource);
  const persistFeeClosures = canPersistFeePeriodClosures(roleSource);
  const manageMembers = canManageMembers(roleSource);
  const writeMemberLedger = canWriteMemberLedger(roleSource);
  // Cobrar / pileta escriben saldo sin poder editar padrón (canEditMember).
  const memberWrite = (manageMembers || writeMemberLedger) ? updateMember : null;
  const memberSet = (manageMembers || writeMemberLedger) ? setMembers : null;
  const permittedTabs = allowedAdminTabsForRoles(roleSource);

  // La pestaña activa vive en la URL (/panel/:tab); perfiles en /panel/members|:staff/:id
  // Subtabs: /panel/accounting|books|informes|caja|operation?sub=…
  const { tab: routeTab, memberId: routeEntityId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const routeTabAllowed = Boolean(
    routeTab
    && (
      permittedTabs.includes(routeTab)
      || (routeTab === 'members_search' && permittedTabs.includes('members'))
      || (routeTab === 'members_app' && permittedTabs.includes('members'))
      || (routeTab === 'members_amet' && permittedTabs.includes('members'))
      || (routeTab === 'members_tenis' && permittedTabs.includes('members'))
      || (routeTab === 'members_stats' && permittedTabs.includes('members'))
      || (routeTab === 'members_bajas' && permittedTabs.includes('members'))
      || (routeTab === 'members_vinculos' && permittedTabs.includes('members'))
      || (routeTab === 'pool_gate' && permittedTabs.includes('pool'))
      || (routeTab === 'pool_day' && permittedTabs.includes('pool'))
      || (routeTab === 'pool_stats' && permittedTabs.includes('pool'))
      || (routeTab === 'gate_porter_books' && permittedTabs.includes('gate_income'))
      || (routeTab === 'settings_bookings' && permittedTabs.includes('settings'))
      || (routeTab === 'settings_colonia' && permittedTabs.includes('settings'))
    ),
  );
  const activeTab = routeTabAllowed ? routeTab : permittedTabs[0] || 'dashboard';
  const [highlightTab, setHighlightTab] = useState(activeTab);
  const screenTab = useDeferredValue(highlightTab);
  const accountingSubTabFocus = (
    activeTab === 'accounting'
    || activeTab === 'books'
    || activeTab === 'informes'
    || activeTab === 'caja'
    || activeTab === 'operation'
  )
    ? (searchParams.get('sub') || (activeTab === 'caja' ? 'cash' : null))
    : null;

  // Recaudación y padrón del inicio solo los arma el superadmin.
  // Administración no descarga esos cortes. JEV sí los pide al abrirse.
  const showOpsBooks = isSuperAdmin(roleSource);
  const needClubReviewSeeds = activeTab === 'jev' || (showOpsBooks && activeTab === 'dashboard');
  const [idleHeavy, setIdleHeavy] = useState(false);
  useEffect(() => {
    if (!showOpsBooks || activeTab !== 'dashboard') return undefined;
    const arm = () => setIdleHeavy(true);
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(arm, { timeout: 1500 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(arm, 700);
    return () => window.clearTimeout(id);
  }, [activeTab, showOpsBooks]);
  const heavySeeds = activeTab === 'jev' || idleHeavy;
  const lilaMetrics = useSnapshotSeed(
    needClubReviewSeeds ? (heavySeeds ? LILA_METRIC_SNAPSHOTS : LILA_METRIC_SNAPSHOTS_LIGHT) : [],
    readLilaMetrics,
  );
  const movesSeed = useSnapshotSeed(needClubReviewSeeds ? ['societasMembershipMoves'] : [], membershipMovesSeed);
  const feeDetailsSeed = useSnapshotSeed(
    heavySeeds && needClubReviewSeeds ? ['accessinFeeAccountDetails'] : [],
    feeAccountDetailsSeed,
  );

  const membersSettled = !membersLoading && (members?.length || 0) > 0;
  // Contador de cabecera: exacto en DB (status=active), no el tamaño del lote en memoria.
  const [exactActiveMembers, setExactActiveMembers] = useState(() => Number(membersCount) || 0);
  useEffect(() => {
    setExactActiveMembers((prev) => Math.max(Number(prev) || 0, Number(membersCount) || 0));
  }, [membersCount]);
  useEffect(() => {
    if (activeTab !== 'members') return undefined;
    let cancelled = false;
    repos.countMembers('active')
      .then((count) => {
        if (cancelled || !count) return;
        setExactActiveMembers((prev) => Math.max(Number(prev) || 0, Number(count) || 0));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeTab]);
  // Día 1: generar liquidación del mes. Después: promover Pendiente→Procesada a las 00 h.
  // Solo superadmin/contador (dues.liquidate). Sin catch-up fuera del día 1.
  useEffect(() => {
    if (!persistFeeClosures || !membersSettled || !erp.feePeriodsReady) return undefined;
    if (!erp.ensureAutoFeeLiquidation || !erp.ensurePromotePendingFeePeriods) return undefined;
    let cancelled = false;
    const run = async () => {
      try {
        await erp.ensureAutoFeeLiquidation({
          members,
          tierCatalog,
          discounts: erp.discounts || [],
          actor: 'Automático · día 1',
        });
      } catch {
        /* RLS / red: no bloquear el panel */
      }
      if (cancelled) return;
      try {
        await erp.ensurePromotePendingFeePeriods({
          members,
          setMembers: memberSet,
        });
      } catch {
        /* best-effort */
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [
    persistFeeClosures,
    membersSettled,
    erp.feePeriodsReady,
    erp.feePeriods,
    erp.discounts,
    erp.ensureAutoFeeLiquidation,
    erp.ensurePromotePendingFeePeriods,
    memberSet,
    tierCatalog,
    members,
  ]);
  useEffect(() => {
    let cancelled = false;
    repos.countGroupAccountLedgers()
      .then((count) => {
        if (!cancelled) setLedgerCount(count);
      })
      .catch(() => {
        if (!cancelled) setLedgerCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const deferredMembers = useDeferredValue(members);
  const [clubReview, setClubReview] = useState(null);
  const [clubFinance, setClubFinance] = useState(null);
  useEffect(() => {
    if (!needClubReviewSeeds) return undefined;
    let cancel = false;
    const run = () => {
      if (cancel) return;
      const now = new Date();
      const periodKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const chargedAccounts = feeAccountDetailsForPeriod(periodKey, feeDetailsSeed?.ACCESSIN_FEE_ACCOUNT_DETAILS || []);
      const chargedIds = new Set();
      for (const account of chargedAccounts) {
        for (const line of account.lines || []) {
          const number = String(line.memberNumber || '').replace(/\D/g, '');
          if (number) chargedIds.add(number);
        }
      }
      const feeChargedNumbers = [...chargedIds];
      const review = buildClubReview({
    members: deferredMembers,
    journalEntries,
    chartOfAccounts,
    unidentifiedCollections: erp.unidentifiedCollections || [],
    cheques: erp.accessinCheques || [],
    concessions: erp.concessions || [],
    suppliers: erp.suppliers || [],
    retenciones: erp.retenciones || [],
    discounts: erp.discounts || [],
    reservations,
    poolAccesses,
    entryLogs,
    cashSessions: erp.cashSessions || [],
    interestGenerators: erp.interestGenerators || [],
    interestRuns: erp.interestRuns || [],
    bajas: movesSeed?.SOCIETAS_MEMBERSHIP_BAJAS || [],
    altas: movesSeed?.SOCIETAS_MEMBERSHIP_ALTAS || [],
    membershipMovesAsOf: movesSeed?.SOCIETAS_MEMBERSHIP_MOVES_AS_OF
      || movesSeed?.SOCIETAS_MEMBERSHIP_MOVES_SNAPSHOT?.asOf
      || '',
    expenses: erp.expenses || [],
    paymentOrders: erp.paymentOrders || [],
    galiciaDebits: erp.galiciaDebits || [],
    feePeriods: erp.feePeriods || [],
    membershipApplications,
    claims,
    messages,
    feeChargedNumbers,
    accountLedgers: { loaded: ledgerCount },
    loading: membersLoading && !(members || []).length,
      });
      const finance = composeClubFinance({
        lila: lilaMetrics.money,
        lilaCards: lilaMetrics.cards || {},
        members: deferredMembers,
        journalEntries,
        chartOfAccounts,
        feePeriods: erp.feePeriods || [],
        today: todayISODateAR(),
      });
      if (!cancel) {
        setClubReview(review);
        setClubFinance(finance);
      }
    };
    let idleId = 0;
    let timerId = 0;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 320 });
    } else {
      timerId = window.setTimeout(run, 1);
    }
    return () => {
      cancel = true;
      if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (timerId) window.clearTimeout(timerId);
    };
  }, [
    needClubReviewSeeds,
    deferredMembers,
    journalEntries,
    chartOfAccounts,
    erp.unidentifiedCollections,
    erp.accessinCheques,
    erp.concessions,
    erp.suppliers,
    erp.retenciones,
    erp.discounts,
    reservations,
    poolAccesses,
    entryLogs,
    erp.cashSessions,
    erp.interestGenerators,
    erp.interestRuns,
    movesSeed,
    erp.expenses,
    erp.paymentOrders,
    erp.galiciaDebits,
    erp.feePeriods,
    membershipApplications,
    claims,
    messages,
    feeDetailsSeed,
    ledgerCount,
    membersLoading,
    lilaMetrics.money,
    lilaMetrics.cards,
  ]);
  const panelMeta = ROLE_PANEL_META[userRole] || ROLE_PANEL_META.admin;
  const [openGroups, setOpenGroups] = useState(() => new Set());
  const [railMenuOpen, setRailMenuOpen] = useState(false);

  useEffect(() => {
    if (userRole === 'gate_operator') {
      navigate('/acceso', { replace: true });
      return;
    }
    if (routeTab) return;
    if (userRole === 'pool_operator') {
      navigate('/entrada-pileta', { replace: true });
    }
  }, [userRole, routeTab, navigate]);

  // Libros, Informes y Operación desprendidos de Contabilidad: redirige enlaces viejos.
  useEffect(() => {
    const sub = searchParams.get('sub');
    if (!sub) return;
    if (activeTab === 'accounting' && isAccountingBookSubtab(sub) && permittedTabs.includes('books')) {
      navigate(`/panel/books?sub=${encodeURIComponent(sub)}`, { replace: true });
      return;
    }
    if (activeTab === 'accounting' && isAccountingReportSubtab(sub) && permittedTabs.includes('informes')) {
      navigate(`/panel/informes?sub=${encodeURIComponent(sub)}`, { replace: true });
      return;
    }
    if (activeTab === 'accounting' && isAccountingCajaSubtab(sub) && permittedTabs.includes('caja')) {
      navigate(`/panel/caja?sub=${encodeURIComponent(sub)}`, { replace: true });
      return;
    }
    if (activeTab === 'accounting' && isAccountingTreasurySubtab(sub) && permittedTabs.includes('operation')) {
      navigate(`/panel/operation?sub=${encodeURIComponent(sub)}`, { replace: true });
      return;
    }
    if (activeTab === 'books' && !isAccountingBookSubtab(sub)) {
      if (isAccountingReportSubtab(sub) && permittedTabs.includes('informes')) {
        navigate(`/panel/informes?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingCajaSubtab(sub) && permittedTabs.includes('caja')) {
        navigate(`/panel/caja?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingTreasurySubtab(sub) && permittedTabs.includes('operation')) {
        navigate(`/panel/operation?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (permittedTabs.includes('accounting')) {
        navigate(`/panel/accounting?sub=${encodeURIComponent(sub)}`, { replace: true });
      }
      return;
    }
    if (activeTab === 'informes' && !isAccountingReportSubtab(sub)) {
      if (isAccountingBookSubtab(sub) && permittedTabs.includes('books')) {
        navigate(`/panel/books?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingCajaSubtab(sub) && permittedTabs.includes('caja')) {
        navigate(`/panel/caja?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingTreasurySubtab(sub) && permittedTabs.includes('operation')) {
        navigate(`/panel/operation?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (permittedTabs.includes('accounting')) {
        navigate(`/panel/accounting?sub=${encodeURIComponent(sub)}`, { replace: true });
      }
      return;
    }
    // Enlaces viejos /panel/operation?sub=cash → /panel/caja
    if (activeTab === 'operation' && isAccountingCajaSubtab(sub) && permittedTabs.includes('caja')) {
      navigate(`/panel/caja?sub=${encodeURIComponent(sub)}`, { replace: true });
      return;
    }
    if (activeTab === 'operation' && !isAccountingTreasurySubtab(sub)) {
      if (isAccountingBookSubtab(sub) && permittedTabs.includes('books')) {
        navigate(`/panel/books?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingReportSubtab(sub) && permittedTabs.includes('informes')) {
        navigate(`/panel/informes?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (permittedTabs.includes('accounting')) {
        navigate(`/panel/accounting?sub=${encodeURIComponent(sub)}`, { replace: true });
      }
    }
    if (activeTab === 'caja' && !isAccountingCajaSubtab(sub)) {
      if (isAccountingTreasurySubtab(sub) && permittedTabs.includes('operation')) {
        navigate(`/panel/operation?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingBookSubtab(sub) && permittedTabs.includes('books')) {
        navigate(`/panel/books?sub=${encodeURIComponent(sub)}`, { replace: true });
      } else if (isAccountingReportSubtab(sub) && permittedTabs.includes('informes')) {
        navigate(`/panel/informes?sub=${encodeURIComponent(sub)}`, { replace: true });
      }
    }
  }, [activeTab, searchParams, navigate, permittedTabs]);

  const prefetchedTabs = useRef(new Set());
  const prefetchTab = (tabKey) => {
    const load = TAB_PREFETCH[tabKey];
    if (!load || prefetchedTabs.current.has(tabKey)) return;
    prefetchedTabs.current.add(tabKey);
    void load().catch(() => prefetchedTabs.current.delete(tabKey));
  };

  useEffect(() => {
    // En celular se prioriza la pantalla elegida y la descarga del padrón.
    const connection = navigator.connection;
    if (window.matchMedia?.('(max-width: 767px)')?.matches || connection?.saveData
      || ['slow-2g', '2g'].includes(connection?.effectiveType)) return undefined;
    const keys = ['members_search', 'dues', 'caja', 'dashboard', 'messaging', 'access'];
    let index = 0;
    let idleId = 0;
    let timerId = 0;
    const step = () => {
      if (index >= keys.length) return;
      prefetchTab(keys[index]);
      index += 1;
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(step, { timeout: 1800 });
      } else {
        timerId = window.setTimeout(step, 400);
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(step, { timeout: 2200 });
    } else {
      timerId = window.setTimeout(step, 800);
    }
    return () => {
      if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (timerId) window.clearTimeout(timerId);
    };
  }, []);

  const [, startNav] = useTransition();
  const skipHighlightSync = useRef(false);
  const goToTab = (tabKey, focus = null) => {
    prefetchTab(tabKey);
    if (tabKey !== 'qr_gate' && tabKey !== 'pool' && tabKey !== 'pool_gate') {
      skipHighlightSync.current = true;
      setHighlightTab(tabKey);
    }
    startNav(() => goToTabNow(tabKey, focus));
  };
  const goToTabNow = (tabKey, focus = null) => {
    if (tabKey === 'qr_gate') {
      navigate('/acceso');
      return;
    }
    if (tabKey === 'pool') {
      navigate('/pileta');
      return;
    }
    if (tabKey === 'pool_gate') {
      navigate('/entrada-pileta');
      return;
    }
    if (tabKey === 'dues' && focus === 'collect') {
      navigate('/panel/dues?cobrar=1');
      return;
    }
    if (tabKey === 'dues' && focus === 'receipts') {
      navigate('/panel/dues?vista=comprobantes');
      return;
    }
    if (tabKey === 'accounting') {
      if (focus && isAccountingBookSubtab(focus)) {
        navigate(`/panel/books?sub=${encodeURIComponent(focus)}`);
        return;
      }
      if (focus && isAccountingReportSubtab(focus)) {
        navigate(`/panel/informes?sub=${encodeURIComponent(focus)}`);
        return;
      }
      if (focus && isAccountingCajaSubtab(focus) && permittedTabs.includes('caja')) {
        navigate(`/panel/caja?sub=${encodeURIComponent(focus)}`);
        return;
      }
      if (focus && isAccountingTreasurySubtab(focus)) {
        navigate(`/panel/operation?sub=${encodeURIComponent(focus)}`);
        return;
      }
      if (focus) {
        navigate(`/panel/accounting?sub=${encodeURIComponent(focus)}`);
      } else {
        navigate('/panel/accounting');
      }
      return;
    }
    if (tabKey === 'books') {
      const nextFocus = focus && isAccountingBookSubtab(focus) ? focus : null;
      if (nextFocus) {
        navigate(`/panel/books?sub=${encodeURIComponent(nextFocus)}`);
      } else {
        navigate('/panel/books');
      }
      return;
    }
    if (tabKey === 'informes') {
      const nextFocus = focus && isAccountingReportSubtab(focus) ? focus : null;
      if (nextFocus) {
        navigate(`/panel/informes?sub=${encodeURIComponent(nextFocus)}`);
      } else {
        navigate('/panel/informes');
      }
      return;
    }
    if (tabKey === 'caja') {
      const nextFocus = focus && isAccountingCajaSubtab(focus) ? focus : 'cash';
      navigate(`/panel/caja?sub=${encodeURIComponent(nextFocus)}`);
      return;
    }
    if (tabKey === 'operation') {
      const nextFocus = focus && isAccountingTreasurySubtab(focus) && !isAccountingCajaSubtab(focus)
        ? focus
        : (userRole === 'admin' || userRole === 'admin_employee' ? 'debit_moves' : null);
      if (nextFocus) {
        navigate(`/panel/operation?sub=${encodeURIComponent(nextFocus)}`);
      } else {
        navigate('/panel/operation');
      }
      return;
    }
    navigate(`/panel/${tabKey}`);
  };
  const setActiveTab = (tabKey) => {
    setRailMenuOpen(false);
    goToTab(tabKey);
  };

  useEffect(() => {
    keepPageAtTop();
  }, [screenTab]);

  useEffect(() => {
    if (!railMenuOpen) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setRailMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [railMenuOpen]);
  const showConcessionsTab = canAccessConcessions(userRole) || (user?.roles || []).some((r) => canAccessConcessions(r.roleKey || r));
  const showQrGateTab = canAccessQrGate(userRole) || (user?.roles || []).some((r) => canAccessQrGate(r.roleKey || r));

  const incomingDues = useMemo(
    () => groupOpenAppPaymentRequests(messages).dues.length,
    [messages],
  );

  const navGroups = useMemo(() => {
    return [
      {
        id: 'ops',
        label: 'Operación',
        tabs: [
          {
            key: 'members',
            icon: Users,
            label: 'Socios',
            children: [
              { key: 'members_search', icon: Search, label: 'Buscar' },
              { key: 'members_bajas', icon: UserMinus, label: 'Bajas y licencias' },
              { key: 'members_vinculos', icon: Link2, label: 'Revisión de vínculos' },
              { key: 'members_app', icon: Smartphone, label: 'Socios con app' },
              { key: 'members_amet', icon: BadgePercent, label: 'AMET' },
              { key: 'members_tenis', icon: CircleDot, label: 'Tenis' },
              { key: 'members_stats', icon: BarChart3, label: 'Estadísticas' },
            ],
          },
          {
            key: 'dues',
            icon: ShieldAlert,
            label: liquidateDues ? 'Cuotas' : 'Saldos',
            badge: incomingDues || null,
            badgeAlert: true,
          },
          { key: 'subscriptions', icon: CreditCard, label: 'Suscripciones' },
          {
            key: 'bookings',
            icon: Calendar,
            label: 'Reservas',
            badge: (reservations || []).filter((r) => r?.status === 'pending' && !r?.occupancyOnly).length || null,
          },
          { key: 'access', icon: DoorOpen, label: 'Ingresos' },
          {
            key: 'gate_income',
            icon: Banknote,
            label: 'Ingresos portería',
            children: [
              { key: 'gate_porter_books', icon: NotebookTabs, label: 'Cuenta' },
            ],
          },
          { key: 'qr_gate', icon: QrCode, label: 'Acceso QR' },
          {
            key: 'pool',
            icon: Waves,
            label: 'Pileta',
            children: [
              { key: 'pool_gate', icon: TicketCheck, label: 'Entrada pileta' },
              { key: 'pool_day', icon: ClipboardList, label: 'Ingresos de hoy' },
              { key: 'pool_stats', icon: BarChart3, label: 'Estadística' },
            ],
          },
          { key: 'colonia', icon: Sun, label: 'Colonia' },
          { key: 'concessions', icon: Store, label: 'Concesiones' },
        ],
      },
      {
        id: 'club',
        label: 'Club',
        tabs: [
          { key: 'disciplines', icon: Trophy, label: 'Disciplinas' },
          { key: 'events', icon: PartyPopper, label: 'Fiestas' },
        ],
      },
      {
        id: 'mgmt',
        label: 'Gestión',
        tabs: [
          { key: 'accounting', icon: BookOpen, label: 'Contabilidad' },
          { key: 'books', icon: Book, label: 'Libros' },
          { key: 'informes', icon: PieChart, label: 'Informes' },
          { key: 'caja', icon: Wallet, label: 'Caja' },
          {
            key: 'operation',
            icon: (userRole === 'admin' || userRole === 'admin_employee')
              ? CreditCard
              : DollarSign,
            label: (userRole === 'admin' || userRole === 'admin_employee')
              ? 'Débitos'
              : 'Operación',
          },
          { key: 'reports', icon: FileSpreadsheet, label: 'Reportes' },
        ],
      },
      {
        id: 'care',
        label: 'Comunicación',
        tabs: [
          { key: 'news', icon: Newspaper, label: 'Novedades' },
          { key: 'surveys', icon: Radio, label: 'Encuestas' },
          { key: 'alerts', icon: BellRing, label: 'Alertas' },
          { key: 'claims', icon: MessageSquare, label: 'Reclamos' },
          {
            key: 'messaging',
            icon: Phone,
            label: 'Mensajería',
            badge: (messages || []).filter((m) => m?.recipientId === 'ops' && !m?.isRead).length || null,
          },
        ],
      },
      {
        id: 'admin',
        label: 'Administración',
        tabs: [
          { key: 'staff', icon: ClipboardList, label: 'Personal' },
          { key: 'teachers', icon: GraduationCap, label: 'Profesores' },
          { key: 'system', icon: Settings, label: 'Usuarios y altas' },
        ],
      },
      {
        id: 'sys',
        label: 'Sistema',
        tabs: [
          {
            key: 'settings',
            icon: SlidersHorizontal,
            label: 'Configuración',
            children: [
              { key: 'settings_colonia', icon: Sun, label: 'Colonia' },
              { key: 'settings_bookings', icon: Calendar, label: 'Reservas' },
            ],
          },
          { key: 'migration', icon: Database, label: 'Migración' },
        ],
      },
    ]
      .map((group) => ({
        ...group,
        tabs: group.tabs
          .filter((tab) => {
            if (tab.key === 'concessions') return showConcessionsTab;
            if (tab.key === 'qr_gate') return showQrGateTab;
            if (tab.key === 'pool') return permittedTabs.includes('pool');
            return permittedTabs.includes(tab.key);
          })
          .map((tab) => {
            if (!tab.children?.length) return tab;
            const children = tab.children.filter((child) => {
              if (child.key === 'pool_gate' || child.key === 'pool_day' || child.key === 'pool_stats') return permittedTabs.includes('pool');
              if (child.key === 'gate_porter_books') return permittedTabs.includes('gate_income');
              if (child.key === 'members_search' || child.key === 'members_app' || child.key === 'members_amet' || child.key === 'members_tenis' || child.key === 'members_stats' || child.key === 'members_bajas' || child.key === 'members_vinculos') {
                return permittedTabs.includes('members');
              }
              if (child.key === 'settings_bookings' || child.key === 'settings_colonia') {
                return permittedTabs.includes('settings');
              }
              return permittedTabs.includes(child.key);
            });
            return children.length ? { ...tab, children } : { ...tab, children: undefined };
          }),
      }))
      .filter((group) => group.tabs.length > 0);
  }, [permittedTabs, showConcessionsTab, showQrGateTab, userRole, liquidateDues, reservations, messages, incomingDues]);

  const tabOrChildMatches = (tab, key) => (
    tab.key === key || (tab.children || []).some((child) => child.key === key)
  );

  useEffect(() => {
    if (skipHighlightSync.current) {
      skipHighlightSync.current = false;
      return;
    }
    setHighlightTab(activeTab);
  }, [activeTab]);

  useEffect(() => {
    const parent = navGroups.find((g) => g.tabs.some((t) => tabOrChildMatches(t, highlightTab)));
    if (!parent) return;
    setOpenGroups((prev) => {
      if (prev.has(parent.id)) return prev;
      const next = new Set(prev);
      next.add(parent.id);
      return next;
    });
  }, [highlightTab, navGroups]);

  const toggleGroup = (groupId) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  const [fetchedProfile, setFetchedProfile] = useState(null);
  const [profileLookupDone, setProfileLookupDone] = useState(false);

  useEffect(() => {
    if (activeTab !== 'members' || !routeEntityId) {
      setFetchedProfile(null);
      setProfileLookupDone(true);
      return undefined;
    }
    const local = findMemberForProfile(members, routeEntityId);
    // No conservar la ficha del socio anterior: si no, merge pisa el nuevo Nº con el viejo.
    setFetchedProfile(local?.recordScope === 'full' ? local : null);
    // Si el padrón ya lo tiene, la ficha pinta ya. El saldo y los pagos llegan después.
    setProfileLookupDone(Boolean(local));
    let cancelled = false;
    const applyFresh = (row) => {
      if (cancelled || !row) return;
      const full = { ...row, recordScope: 'full' };
      setFetchedProfile(full);
      setMembers?.((prev) => {
        const list = prev || [];
        const idx = list.findIndex((m) => findMemberForProfile([m], row.memberId));
        if (idx < 0) return [full, ...list];
        const next = list.slice();
        // Saldo / vencimiento siempre del remoto: no conservar cifras viejas del padrón en RAM.
        next[idx] = {
          ...mergeMemberRecord(list[idx], full),
          outstandingBalance: full.outstandingBalance,
          nextDueDate: full.nextDueDate,
          overdueSince: full.overdueSince ?? null,
          lastPaymentDate: full.lastPaymentDate ?? list[idx]?.lastPaymentDate,
          unpaidCapital: full.unpaidCapital ?? full.meta?.unpaidCapital,
          duesOpenPeriods: Array.isArray(full.duesOpenPeriods)
            ? full.duesOpenPeriods
            : (Array.isArray(full.meta?.duesOpenPeriods) ? full.meta.duesOpenPeriods : (list[idx]?.duesOpenPeriods || [])),
          meta: {
            ...(list[idx]?.meta || {}),
            ...(full.meta || {}),
            unpaidCapital: full.unpaidCapital ?? full.meta?.unpaidCapital
              ?? list[idx]?.meta?.unpaidCapital,
            duesOpenPeriods: Array.isArray(full.duesOpenPeriods)
              ? full.duesOpenPeriods
              : (Array.isArray(full.meta?.duesOpenPeriods)
                ? full.meta.duesOpenPeriods
                : (list[idx]?.meta?.duesOpenPeriods || list[idx]?.duesOpenPeriods || [])),
          },
          recordScope: 'full',
        };
        return next;
      });
    };
    const mergeHousehold = (household) => {
      if (cancelled || !household?.length) return;
      setMembers?.((prev) => {
        const list = prev || [];
        const byId = new Map(list.map((m) => [String(m.memberId || ''), m]));
        let changed = false;
        for (const row of household) {
          const id = String(row.memberId || '');
          if (!id) continue;
          const existing = byId.get(id);
          if (!existing) {
            byId.set(id, { ...row, recordScope: 'list' });
            changed = true;
            continue;
          }
          const next = mergeMemberRecord(existing, row);
          if (next !== existing) {
            byId.set(id, next);
            changed = true;
          }
        }
        if (!changed) return list;
        return Array.from(byId.values());
      });
    };
    const load = () => {
      repos.getMemberByNumber(routeEntityId)
        .then((row) => {
          applyFresh(row);
          if (!cancelled) setProfileLookupDone(true);
          if (cancelled || !row) return null;
          const principal = row.familyPrincipalNumber || row.memberId || routeEntityId;
          const household = typeof repos.listHouseholdByPrincipal === 'function'
            ? repos.listHouseholdByPrincipal(principal).then(mergeHousehold).catch(() => null)
            : Promise.resolve(null);
          const payments = repos.getMemberByNumber(routeEntityId, { withPayments: true })
            .then((full) => { if (!cancelled) applyFresh(full); })
            .catch(() => null);
          return Promise.all([household, payments]);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setProfileLookupDone(true);
        });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeTab, routeEntityId]);

  const listedProfile = activeTab === 'members' && routeEntityId
    ? findMemberForProfile(members, routeEntityId)
    : null;
  const fetchedForRoute = activeTab === 'members' && routeEntityId
    ? findMemberForProfile(fetchedProfile ? [fetchedProfile] : [], routeEntityId)
    : null;
  const profileMember = activeTab === 'members' && routeEntityId
    ? mergeMemberRecord(listedProfile, fetchedForRoute) || listedProfile || fetchedForRoute
    : null;
  const profileStaff = activeTab === 'staff' && routeEntityId
    ? staffMembers.find((e) => e.id === routeEntityId) || null
    : null;

  // --- CÁLCULOS CONTABLES DINÁMICOS PARA MÉTRICAS ERP ---
  const getAccountBalance = (accountName) => {
    const accountId = resolveAccountId(chartOfAccounts, accountName);
    if (!accountId) return 0;
    return domainAccountBalance(accountId, journalEntries || [], chartOfAccounts);
  };

  const needHeadlineMoney = activeTab === 'reports' || (showOpsBooks && activeTab === 'dashboard');
  const headlineMoney = useMemo(() => {
    const empty = {
      journalCash: 0,
      totalPasivos: 0,
      totalPatrimonioNetoBase: 0,
      totalIngresos: 0,
      totalGastos: 0,
    };
    if (!needHeadlineMoney) return empty;
    const sumNames = (names) => names.reduce((total, name) => {
      const accountId = resolveAccountId(chartOfAccounts, name);
      if (!accountId) return total;
      return total + domainAccountBalance(accountId, journalEntries || [], chartOfAccounts);
    }, 0);
    return {
      journalCash: sumNames(['Caja General', 'Caja Cantina', 'Banco Macro', 'Mercado Pago', 'AMET']),
      totalPasivos: sumNames(['Proveedores Hípicos', 'Sueldos a Pagar', 'Impuestos Pendientes']),
      totalPatrimonioNetoBase: sumNames(['Capital Social', 'Resultados Acumulados']),
      totalIngresos: sumNames(['Cuotas Sociales', 'Reservas e Instalaciones', 'Concesión Gastronómica', 'Eventos y Fiestas']),
      totalGastos: sumNames(['Sueldos y Jornales', 'Mantenimiento de Canchas', 'Alimento Equino', 'Servicios e Insumos']),
    };
  }, [needHeadlineMoney, journalEntries, chartOfAccounts]);
  const {
    journalCash,
    totalPasivos,
    totalPatrimonioNetoBase,
    totalIngresos,
    totalGastos,
  } = headlineMoney;
  const journalUtilidad = totalIngresos - totalGastos;
  const lilaCards = needClubReviewSeeds ? (lilaMetrics.cards || {}) : {};
  const lilaMoney = clubFinance || (needClubReviewSeeds ? lilaMetrics.money : null);
  const hasLilaMonth = Boolean(lilaCards.totalIncome || lilaCards.totalExpenses || lilaMoney?.income);
  const totalActivos = lilaMoney?.cash || lilaCards.closingCash || journalCash;
  const resultadoAcumulado = lilaMoney?.result != null
    ? lilaMoney.result
    : (hasLilaMonth
      ? (Number(lilaCards.totalIncome) || 0) - (Number(lilaCards.totalExpenses) || 0)
      : journalUtilidad);
  const totalPatrimonioNetoTotal = totalPatrimonioNetoBase + resultadoAcumulado;

  const liveTitulares = useMemo(
    () => (deferredMembers || []).filter((member) => isLiveMember(member) && isTitularMember(member)),
    [deferredMembers],
  );
  const totalMembers = liveTitulares.length;
  const activeBookingsCount = reservations.filter(res => res.status === 'confirmed').length;
  const pendingBookingsCount = reservations.filter(res => res.status === 'pending').length;

  const duesStatsReady = activeTab === 'dashboard' && (deferredMembers?.length || 0) > 0;
  const [duesPulse, setDuesPulse] = useState({ overdue: 0, upcoming: 0 });
  useEffect(() => {
    if (!duesStatsReady) return undefined;
    let cancel = false;
    const run = () => {
      if (cancel) return;
      setDuesPulse({
        overdue: countOverdueMembers(deferredMembers),
        upcoming: getUpcomingDuesMembers(deferredMembers).length,
      });
    };
    let idleId = 0;
    let timerId = 0;
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 280 });
    } else {
      timerId = window.setTimeout(run, 1);
    }
    return () => {
      cancel = true;
      if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (timerId) window.clearTimeout(timerId);
    };
  }, [duesStatsReady, deferredMembers]);
  const overdueMembersCount = duesStatsReady ? duesPulse.overdue : 0;
  const upcomingDuesCount = duesStatsReady ? duesPulse.upcoming : 0;
  const totalOutstanding = useMemo(
    () => liveTitulares.reduce(
      (sum, member) => sum + Math.max(0, Number(member.outstandingBalance) || 0),
      0,
    ),
    [liveTitulares],
  );

  const pendingClaimsCount = claims.filter(c => c.status !== 'resolved').length;

  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0 }).format(amount);
  };

  return (
    <div className={`admin-shell${railMenuOpen ? ' is-rail-open' : ''}`}>
      <style>{`
        /* Animaciones del Scanner QR */
        .scanner-visualizer {
          position: relative;
          width: 100%;
          height: 250px;
          border-radius: 12px;
          background: #020804;
          border: 2px solid var(--primary-gold);
          box-shadow: 0 0 15px rgba(var(--primary-gold-rgb), 0.2);
          overflow: hidden;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .scanner-beam {
          position: absolute;
          width: 100%;
          height: 3px;
          background: linear-gradient(to right, transparent, var(--primary-gold), transparent);
          box-shadow: 0 0 8px var(--primary-gold);
          animation: scanVertical 2s linear infinite;
        }
        @keyframes scanVertical {
          0% { top: 0%; }
          50% { top: 100%; }
          100% { top: 0%; }
        }
        .led-indicator {
          width: 16px;
          height: 16px;
          border-radius: 50%;
          display: inline-block;
          box-shadow: 0 0 8px currentColor;
        }
        .led-green {
          background-color: var(--emerald-accent);
          color: var(--emerald-accent);
          animation: pulseLed 1s infinite alternate;
        }
        .led-red {
          background-color: #ef4444;
          color: #ef4444;
          animation: pulseLed 0.5s infinite alternate;
        }
        .led-grey {
          background-color: #6b7280;
          color: #6b7280;
        }
        @keyframes pulseLed {
          from { opacity: 0.5; box-shadow: 0 0 2px currentColor; }
          to { opacity: 1; box-shadow: 0 0 12px currentColor; }
        }

        /* Consola de terminal para migración */
        .terminal-box {
          background: #000;
          border: 1px solid #1f2937;
          border-radius: 8px;
          padding: 1rem;
          font-family: 'Courier New', Courier, monospace;
          color: var(--emerald-accent);
          min-height: 200px;
          max-height: 320px;
          overflow-y: auto;
          box-shadow: inset 0 0 10px rgba(0,0,0,0.8);
          font-size: 0.85rem;
          line-height: 1.4;
        }

        /* Progress bar reports */
        .progress-bar-container {
          background: rgba(255,255,255,0.05);
          border-radius: 6px;
          height: 12px;
          overflow: hidden;
          width: 100%;
        }
        .progress-bar-fill {
          height: 100%;
          border-radius: 6px;
          transition: width 0.6s cubic-bezier(0.4, 0, 0.2, 1);
        }

        /* Sub-tabla Adherentes */
        .adherents-subtable-box {
          background: color-mix(in srgb, var(--emerald-accent) 8%, var(--bg-tertiary));
          border: 1px solid color-mix(in srgb, var(--emerald-accent) 18%, var(--border-glass));
          border-radius: 12px;
          padding: 0.85rem 0.9rem;
          margin-top: 0.35rem;
          animation: slideDownFast 0.25s ease-out;
        }
        @keyframes slideDownFast {
          from { opacity: 0; transform: translateY(-3px); }
          to { opacity: 1; transform: translateY(0); }
        }

        .donut-chart {
          width: 140px;
          height: 140px;
          border-radius: 50%;
          position: relative;
          background: conic-gradient(
            var(--emerald-accent) 0% 60%,
            #eab308 60% 80%,
            #ef4444 80% 100%
          );
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .donut-hole {
          width: 90px;
          height: 90px;
          border-radius: 50%;
          background: var(--surface-bg);
          z-index: 2;
        }
      `}</style>

      <aside
        className={`admin-rail${railMenuOpen ? ' is-menu-open' : ''}`}
        aria-label="Secciones del panel"
      >
        <div className="admin-rail-brand">
          <span className="admin-rail-brand-mark" aria-hidden="true" />
          <span className="admin-rail-brand-text">Panel</span>
          <button
            type="button"
            className="admin-rail-menu-toggle"
            onClick={() => setRailMenuOpen((open) => !open)}
            aria-expanded={railMenuOpen}
            aria-controls="admin-rail-nav"
          >
            {railMenuOpen ? <X size={18} strokeWidth={2.2} /> : <Menu size={18} strokeWidth={2.2} />}
            <span>{railMenuOpen ? 'Cerrar' : 'Menú'}</span>
          </button>
        </div>
        <nav id="admin-rail-nav" className="admin-rail-nav">
          <div className="admin-rail-pin">
            {permittedTabs.includes('dashboard') && (
              <HelpSlot className="admin-rail-line" helpId="rail.dashboard" helpLabel="Inicio">
                <button
                  type="button"
                  className={`admin-rail-item is-pin${highlightTab === 'dashboard' ? ' is-active' : ''}`}
                  onMouseDown={preventButtonScroll}
                  onClick={() => setActiveTab('dashboard')}
                  aria-current={highlightTab === 'dashboard' ? 'page' : undefined}
                  title="Inicio"
                >
                  <span className="admin-rail-icon" aria-hidden="true">
                    <LayoutDashboard size={18} strokeWidth={highlightTab === 'dashboard' ? 2.4 : 2} />
                  </span>
                  <span className="admin-rail-label">Inicio</span>
                </button>
              </HelpSlot>
            )}
            {permittedTabs.includes('jev') && (
              <HelpSlot className="admin-rail-line" helpId="rail.jev" helpLabel="IA Jockey">
                <button
                  type="button"
                  className={`admin-rail-item is-pin is-ai${highlightTab === 'jev' ? ' is-active' : ''}`}
                  onMouseDown={preventButtonScroll}
                  onClick={() => setActiveTab('jev')}
                  aria-current={highlightTab === 'jev' ? 'page' : undefined}
                  title="IA Jockey"
                  aria-label="IA Jockey"
                >
                  <span className="admin-rail-icon" aria-hidden="true">
                    <Sparkles size={18} strokeWidth={highlightTab === 'jev' ? 2.4 : 2} />
                  </span>
                  <span className="admin-rail-label">IA Jockey</span>
                </button>
              </HelpSlot>
            )}
          </div>

          <div className="admin-rail-divider" aria-hidden="true" />

          {navGroups.map((group) => {
            const GroupIcon = GROUP_ICONS[group.id] || LayoutDashboard;
            const isOpen = openGroups.has(group.id);
            const hasActive = group.tabs.some((t) => tabOrChildMatches(t, highlightTab));
            const railCount = group.tabs.reduce(
              (n, tab) => n + 1 + (tab.children?.length || 0),
              0,
            );
            return (
              <div
                key={group.id}
                className={`admin-rail-group${isOpen ? ' is-open' : ''}${hasActive ? ' has-active' : ''}`}
                data-group={group.id}
              >
                <button
                  type="button"
                  className="admin-rail-group-btn"
                  onClick={() => toggleGroup(group.id)}
                  aria-expanded={isOpen}
                  title={group.label}
                >
                  <span className="admin-rail-icon" aria-hidden="true">
                    <GroupIcon size={17} strokeWidth={hasActive ? 2.4 : 2} />
                  </span>
                  <span className="admin-rail-label">
                    <span className="admin-rail-group-name">{group.label}</span>
                    <span className="admin-rail-group-count">{railCount}</span>
                  </span>
                  <ChevronRight size={14} className="admin-rail-chevron" aria-hidden="true" />
                </button>
                <div className="admin-rail-submenu" hidden={!isOpen}>
                  {group.tabs.map((tab) => {
                    const Icon = tab.icon;
                    const isActive = highlightTab === tab.key;
                    const childActive = (tab.children || []).some((child) => child.key === highlightTab);
                    return (
                      <div key={tab.key} className={`admin-rail-branch${childActive ? ' has-active-child' : ''}`}>
                        <HelpSlot className="admin-rail-line" helpId={`rail.${tab.key}`} helpLabel={tab.label}>
                          <button
                            type="button"
                            onMouseDown={preventButtonScroll}
                            onClick={() => setActiveTab(tab.key)}
                            className={`admin-rail-item is-sub${tab.key === 'colonia' ? ' is-colonia' : ''}${isActive ? ' is-active' : ''}${childActive ? ' is-parent-active' : ''}`}
                            aria-current={isActive ? 'page' : undefined}
                            title={tab.badgeAlert && tab.badge
                              ? `${tab.label} · ${tab.badge} pagos entrantes`
                              : tab.label}
                          >
                            <span className="admin-rail-icon" aria-hidden="true">
                              <Icon size={15} strokeWidth={isActive || childActive ? 2.4 : 2} />
                              {tab.badge ? (
                                <span className={`admin-rail-badge${tab.badgeAlert ? ' is-alert' : ''}`} aria-hidden="true">
                                  {tab.badgeAlert ? (tab.badge > 99 ? '99+' : tab.badge) : (tab.badge > 9 ? '9+' : tab.badge)}
                                </span>
                              ) : null}
                            </span>
                            <span className="admin-rail-label">{tab.label}</span>
                          </button>
                        </HelpSlot>
                        {(tab.children || []).map((child) => {
                          const ChildIcon = child.icon;
                          const isChildActive = highlightTab === child.key;
                          return (
                            <HelpSlot key={child.key} className="admin-rail-line" helpId={`rail.${child.key}`} helpLabel={child.label}>
                              <button
                                type="button"
                                onMouseDown={preventButtonScroll}
                                onClick={() => setActiveTab(child.key)}
                                className={`admin-rail-item is-sub is-nested${isChildActive ? ' is-active' : ''}`}
                                aria-current={isChildActive ? 'page' : undefined}
                                title={child.label}
                              >
                                <span className="admin-rail-icon" aria-hidden="true">
                                  <ChildIcon size={14} strokeWidth={isChildActive ? 2.4 : 2} />
                                </span>
                                <span className="admin-rail-label">{child.label}</span>
                              </button>
                            </HelpSlot>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>
      </aside>

      <div className="admin-main">
      <div className="page-stage">
      {/* Cabecera solo fuera del Inicio (el dashboard ya trae su propia intro) */}
      {screenTab !== 'dashboard' && screenTab !== 'events' && screenTab !== 'accounting' && screenTab !== 'books' && screenTab !== 'informes' && screenTab !== 'caja' && screenTab !== 'operation' && screenTab !== 'jev' && screenTab !== 'messaging' && screenTab !== 'members_search' && screenTab !== 'members_app' && screenTab !== 'members_amet' && screenTab !== 'members_tenis' && screenTab !== 'members_stats' && screenTab !== 'members_bajas' && screenTab !== 'members_vinculos' && screenTab !== 'colonia' && screenTab !== 'settings_bookings' && screenTab !== 'settings_colonia' && screenTab !== 'gate_porter_books' && (
        <div className="page-header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
          <div>
            <h1 className="page-title">{panelMeta.title}</h1>
            <p className="page-subtitle">{panelMeta.subtitle}</p>
          </div>
          {screenTab === 'members' ? (
            <div className="page-header-aside">
              <div className="page-header-member-tools">
                <div
                  className="page-header-member-count"
                  title="Conteo exacto en Supabase: todas las categorías con estado activo. Sin bajas ni inactivos."
                >
                  <span className="page-header-member-count-label">Socios activos</span>
                  <b className="page-header-member-count-value tabular-nums">
                    {Number(exactActiveMembers || membersCount || 0).toLocaleString('es-AR')}
                  </b>
                  <span className="page-header-member-count-hint">todas las categorías · sin bajas</span>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* --- CONTENIDO DE CADA TAB --- */}
      <Suspense fallback={TAB_FALLBACK}>

      <WarmPane on={screenTab === 'dashboard'}>
        <AdminDashboardTab
          active={screenTab === 'dashboard'}
          userRole={userRole}
          userName={user?.fullName || ROLE_LABELS[userRole] || ''}
          permittedTabs={permittedTabs}
          goToTab={goToTab}
          members={members}
          membersLoading={membersLoading}
          reservations={reservations}
          claims={claims}
          messages={messages}
          entryLogs={entryLogs}
          surveys={surveys}
          staffMembers={staffMembers}
          staffHrRecords={staffHrRecords}
          clubEvents={erp.clubEvents || []}
          alerts={erp.alerts || []}
          alertAcks={erp.alertAcks || []}
          onAckAlert={(alert) => erp.ackAlert(alert, user?.id || 'local-user')}
          latestNews={latestNews}
          isZondaActive={isZondaActive}
          tierCatalog={tierCatalog}
          totalMembers={totalMembers}
          totalActivos={totalActivos}
          totalIngresos={totalIngresos}
          overdueMembersCount={overdueMembersCount}
          upcomingDuesCount={upcomingDuesCount}
          totalOutstanding={totalOutstanding}
          pendingClaimsCount={pendingClaimsCount}
          activeBookingsCount={activeBookingsCount}
          pendingBookingsCount={pendingBookingsCount}
          formatCurrency={formatCurrency}
          getAccountBalance={getAccountBalance}
          journalEntries={journalEntries}
          chartOfAccounts={chartOfAccounts}
          feePeriods={erp.feePeriods || []}
          poolAccesses={poolAccesses}
          accessinCashMovements={erp.accessinCashMovements || []}
          registeredUsersCount={registeredUsersCount}
          membershipApplications={membershipApplications}
          portalAccessRequests={portalAccessRequests}
          jevReview={clubReview}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'jev'}>
        <JevReviewTab
          review={clubReview}
          permittedTabs={permittedTabs}
          showConcessions={showConcessionsTab}
          goToTab={goToTab}
          members={members}
          feePeriods={erp.feePeriods || []}
          journalEntries={journalEntries}
          chartOfAccounts={chartOfAccounts}
          tierCatalog={tierCatalog}
          reservations={reservations}
          entryLogs={entryLogs}
          poolAccesses={poolAccesses}
          poolSettings={poolSettings}
          claims={claims}
          messages={messages}
          surveys={surveys}
          staffMembers={staffMembers}
          events={erp.clubEvents || []}
          alerts={erp.alerts || []}
          applications={membershipApplications}
          portalRequests={portalAccessRequests}
          concessions={erp.concessions || []}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'subscriptions'}>
        <SubscriptionsPanel />
      </WarmPane>

      <WarmPane on={screenTab === 'dues'}>
        <CuotasPanel
          initialView={!liquidateDues || searchParams.get('vista') === 'saldos' ? 'balances' : 'hub'}
          balancesOnly={!liquidateDues}
          members={members}
          setMembers={memberSet}
          feePeriods={erp.feePeriods}
          onUpsertFeePeriods={erp.setFeePeriodsList}
          onPersistFeePeriod={erp.persistFeePeriod}
          onReopenFeePeriod={erp.reopenProcessedFeePeriod}
          onApplyBalanceDeltas={erp.applyMemberBalanceDeltas}
          collectionImports={erp.memberCollectionImports}
          onImportCollections={erp.importMemberCollections}
          onDeleteCollectionImport={erp.deleteMemberCollectionImport}
          feeChartAccounts={erp.feeChartAccounts}
          onUpsertFeeChartAccount={erp.upsertFeeChartAccountRecord}
          onDeleteFeeChartAccount={erp.deleteFeeChartAccountRecord}
          onPostFeeLedger={erp.postFeeLedgerCharges}
          memberAccountEntries={erp.memberAccountEntries}
          onUpsertMemberAccountEntry={erp.upsertMemberAccountEntryRecord}
          onDeleteMemberAccountEntry={erp.deleteMemberAccountEntryRecord}
          reservations={reservations}
          onImputeReservation={persistReservation || ((next) => {
            if (!setReservations || !(next?.id || next?.accessinId)) return;
            setReservations((prev) => (prev || []).map((row) => {
              const same = (next.id && row.id === next.id)
                || (next.accessinId && row.accessinId === next.accessinId);
              return same ? { ...row, ...next } : row;
            }));
          })}
          addJournalEntry={addJournalEntry}
          journalEntries={journalEntries}
          setJournalEntries={setJournalEntries}
          chartOfAccounts={chartOfAccounts}
          formatCurrency={formatCurrency}
          tierCatalog={tierCatalog}
          discounts={erp.discounts || []}
          onSendMessage={sendMessage}
          duesSettings={duesSettings}
          setDuesSettings={setDuesSettings}
          paymentPlans={paymentPlans}
          membersLoading={membersLoading}
          membersProgress={membersProgress}
          messages={messages}
          setMessages={setMessages}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members'}>
        {routeEntityId && !profileMember && (membersLoading || !profileLookupDone) ? (
          <article className="glass-card fade-in">
            <p className="ops-muted" style={{ margin: 0 }}>Cargando ficha del socio…</p>
          </article>
        ) : routeEntityId ? (
          <MemberProfilePanel
            member={profileMember}
            members={members}
            onBack={() => navigate('/panel/members')}
            onOpenMember={(id) => navigate(`/panel/members/${id}`)}
            formatCurrency={formatCurrency}
            journalEntries={journalEntries}
            entryLogs={entryLogs}
            reservations={reservations}
            claims={claims}
            messages={messages}
            tierCatalog={tierCatalog}
            disciplineCatalog={disciplineCatalog}
            updateMember={memberWrite}
            setMembers={memberSet}
            canEditMember={manageMembers}
            addJournalEntry={addJournalEntry}
            onAccountEntry={erp.upsertMemberAccountEntryRecord}
            onSendMessage={sendMessage}
            accessinCobranzas={erp.accessinCobranzas}
            poolSettings={poolSettings}
            paymentPlans={paymentPlans}
            paymentTolerance={duesSettings?.paymentTolerance}
          />
        ) : (
          <MembersTab
            members={members}
            membersCount={membersCount}
            membersLoading={membersLoading}
            membersProgress={membersProgress}
            setMembers={memberSet}
            canEditMember={manageMembers}
            addJournalEntry={addJournalEntry}
            onAccountEntry={erp.upsertMemberAccountEntryRecord}
            formatCurrency={formatCurrency}
            onOpenProfile={(id) => navigate(`/panel/members/${id}`)}
            disciplineOptions={(disciplineCatalog || []).filter((d) => d.isActive !== false).map((d) => d.name)}
            tierCatalog={tierCatalog}
            setTierCatalog={manageMembers ? setTierCatalog : null}
            updateMember={memberWrite}
            membershipApplications={membershipApplications}
            setMembershipApplications={manageMembers ? setMembershipApplications : null}
            portalAccessRequests={portalAccessRequests}
            setPortalAccessRequests={manageMembers ? setPortalAccessRequests : null}
            onSendMessage={sendMessage}
            paymentPlans={paymentPlans}
            paymentTolerance={duesSettings?.paymentTolerance}
          />
        )}
      </WarmPane>

      <WarmPane on={screenTab === 'members_search'}>
        <MemberLookupPanel
          members={members}
          onOpenProfile={(id) => navigate(`/panel/members/${id}`)}
          onOpenPadron={() => setActiveTab('members')}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members_app'}>
        <MembersWithAppPanel
          members={members}
          membersLoading={membersLoading}
          setMembers={memberSet}
          updateMember={memberWrite}
          addJournalEntry={addJournalEntry}
          onAccountEntry={erp.upsertMemberAccountEntryRecord}
          formatCurrency={formatCurrency}
          onOpenProfile={(id) => navigate(`/panel/members/${id}`)}
          onSendMessage={sendMessage}
          tierCatalog={tierCatalog}
          paymentPlans={paymentPlans}
          paymentTolerance={duesSettings?.paymentTolerance}
          journalEntries={journalEntries}
          reservations={reservations}
          entryLogs={entryLogs}
          claims={claims}
          messages={messages}
          setMessages={setMessages}
          portalAccessRequests={portalAccessRequests}
          setPortalAccessRequests={setPortalAccessRequests}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members_amet'}>
        <AmetMembersPanel
          members={members}
          membersLoading={membersLoading}
          setMembers={memberSet}
          addJournalEntry={addJournalEntry}
          onAccountEntry={erp.upsertMemberAccountEntryRecord}
          formatCurrency={formatCurrency}
          onOpenProfile={(id) => navigate(`/panel/members/${id}`)}
          onSendMessage={sendMessage}
          tierCatalog={tierCatalog}
          paymentPlans={paymentPlans}
          paymentTolerance={duesSettings?.paymentTolerance}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'colonia'}>
        <ColoniaTab roles={user?.roles || []} role={userRole} members={members} onSendMessage={sendMessage} paymentPlans={paymentPlans} />
      </WarmPane>

      <WarmPane on={screenTab === 'members_tenis'}>
        <TenisMembersPanel
          members={members}
          membersLoading={membersLoading}
          setMembers={memberSet}
          canEnroll={manageMembers}
          onCreateMember={manageMembers ? () => navigate('/panel/members?alta=1') : undefined}
          addJournalEntry={addJournalEntry}
          onAccountEntry={erp.upsertMemberAccountEntryRecord}
          formatCurrency={formatCurrency}
          onOpenProfile={(id) => navigate(`/panel/members/${id}`)}
          onSendMessage={sendMessage}
          tierCatalog={tierCatalog}
          paymentPlans={paymentPlans}
          paymentTolerance={duesSettings?.paymentTolerance}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members_stats'}>
        <MembersStatsPanel
          members={members}
          membersLoading={membersLoading}
          entryLogs={entryLogs}
          formatCurrency={formatCurrency}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members_bajas'}>
        <BajasLicenciasPage
          canEdit={manageMembers}
          setMembers={manageMembers ? setMembers : null}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'members_vinculos'}>
        <HouseholdReviewPage
          formatCurrency={formatCurrency}
          members={members}
          setMembers={manageMembers ? setMembers : null}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'bookings'}>
        <BookingsTab
          reservations={reservations}
          setReservations={setReservations}
          updateReservationStatus={updateReservationStatus}
          addReservation={addReservation}
          members={members}
          facilityCatalog={facilityCatalog}
          onSendMessage={sendMessage}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'disciplines'}>
        <DisciplinesTab
          members={members}
          setMembers={manageMembers ? setMembers : null}
          reservations={reservations}
          staffMembers={staffMembers}
          catalog={disciplineCatalog}
          setCatalog={manageMembers ? setDisciplineCatalog : null}
          onOpenMember={(id) => navigate(`/panel/members/${id}`)}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'pool_day'}>
        <PoolDayIncomePage
          poolAccesses={poolAccesses}
          setPoolAccesses={setPoolAccesses}
          formatCurrency={formatCurrency}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'pool_stats'}>
        <PoolSeasonStatsPage
          members={members}
          poolAccesses={poolAccesses}
          poolSettings={poolSettings}
          formatCurrency={formatCurrency}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'pool'}>
        <PoolTab
          members={members}
          setMembers={memberSet}
          updateMember={memberWrite}
          formatCurrency={formatCurrency}
          recordPoolCanon={recordPoolCanon}
          recordPoolSeasonSale={recordPoolSeasonSale}
          recordPoolGuestSale={recordPoolGuestSale}
          onUpsertMemberAccountEntry={erp.upsertMemberAccountEntryRecord}
          cashSessions={erp.cashSessions || []}
          cashRegisters={erp.cashRegisters || []}
          onOpenDayCash={erp.openPoolDayCash}
          poolAccesses={poolAccesses}
          setPoolAccesses={setPoolAccesses}
          setEntryLogs={setEntryLogs}
          poolSettings={poolSettings}
          setPoolSettings={setPoolSettings}
          onSendMessage={sendMessage}
          paymentPlans={paymentPlans}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'access'}>
        <AccessLogsTab
          onOpenMember={permittedTabs.includes('members') ? number => navigate(`/panel/members/${encodeURIComponent(number)}`) : undefined}
          members={members}
          entryLogs={entryLogs}
          poolAccesses={poolAccesses}
          onOpenGate={() => navigate('/acceso')}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'gate_income'}>
        <PorteriaIncomePanel
          items={erp.otherIncomes}
          onCreate={erp.createOtherIncomeRecord}
          rendererId={user?.id || ''}
          rendererName={user?.fullName || ''}
          rendererIsPorter={user?.role === 'gate_operator' || (user?.roles || []).some((role) => role?.roleKey === 'gate_operator')}
          receiverId={user?.id || ''}
          receiverName={user?.fullName || ''}
          poolSettings={poolSettings}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'gate_porter_books'}>
        <PorteriaBooksPanel
          items={erp.otherIncomes}
          rendererId={user?.id || ''}
          rendererName={user?.fullName || ''}
          rendererIsPorter={user?.role === 'gate_operator' || (user?.roles || []).some((role) => role?.roleKey === 'gate_operator')}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'concessions' && showConcessionsTab}>
        <Suspense fallback={TAB_FALLBACK}>
          <ConcessionsTab
            concessions={erp.concessions || []}
            canonPayments={erp.canonPayments || []}
            upsertConcession={erp.upsertConcession}
            renewConcessionContract={erp.renewConcessionContract}
            setConcessionStatus={erp.setConcessionStatus}
            toggleConcessionChecklist={erp.toggleConcessionChecklist}
            addDocToConcession={erp.addDocToConcession}
            removeDocFromConcession={erp.removeDocFromConcession}
            recordCanonPayment={erp.recordCanonPayment}
            renewedBy={user?.fullName || user?.email || 'admin'}
            recordedBy={user?.id || null}
            recordedByName={user?.fullName || user?.email || 'admin'}
          />
        </Suspense>
      </WarmPane>

      <WarmPane on={(screenTab === 'accounting' || screenTab === 'books' || screenTab === 'informes' || screenTab === 'caja' || screenTab === 'operation')}>
        <AccountingTab
          section={
            screenTab === 'books'
              ? 'books'
              : screenTab === 'informes'
                ? 'informes'
                : screenTab === 'caja'
                  ? 'caja'
                  : screenTab === 'operation'
                    ? 'operation'
                    : 'general'
          }
          initialSubTab={accountingSubTabFocus}
          onSendMessage={sendMessage}
          journalEntries={journalEntries}
          addJournalEntry={addJournalEntry}
          chartOfAccounts={chartOfAccounts}
          setChartOfAccounts={erp.setChartOfAccounts}
          upsertChartAccount={erp.upsertChartAccount}
          cashRegisters={erp.cashRegisters}
          cashSessions={erp.cashSessions}
          cashMovements={erp.cashMovements}
          accessinCashMovements={erp.accessinCashMovements}
          accessinCheques={erp.accessinCheques}
          accessinCobranzas={erp.accessinCobranzas}
          accessinSupplierPayments={erp.accessinSupplierPayments}
          accessinBankAccounts={erp.accessinBankAccounts}
          upsertBankAccount={erp.upsertAccessinBankAccount}
          deleteBankAccount={erp.deleteAccessinBankAccount}
          addBankAccountEntry={erp.addAccessinBankAccountEntry}
          openRegister={erp.openRegister}
          closeRegister={erp.closeRegister}
          addCashMovement={erp.addCashMovement}
          transferCash={erp.transferCash}
          expenses={erp.expenses}
          submitExpense={erp.submitExpense}
          setExpenseApproved={erp.setExpenseApproved}
          setExpenseRejected={erp.setExpenseRejected}
          setExpensePaid={erp.setExpensePaid}
          suppliers={erp.suppliers}
          upsertSupplier={erp.upsertSupplier}
          toggleSupplierStatus={erp.toggleSupplierStatus}
          paymentImports={erp.supplierPaymentImports}
          onImportSupplierPayments={erp.importSupplierPayments}
          onCreateSupplierEntry={erp.createSupplierEntry}
          supplierEntries={erp.supplierEntries || []}
          otherIncomes={erp.otherIncomes}
          onCreateOtherIncome={erp.createOtherIncomeRecord}
          interestGenerators={erp.interestGenerators}
          interestRuns={erp.interestRuns}
          onUpsertInterestGenerator={erp.upsertInterestGeneratorRecord}
          onDeleteInterestGenerator={erp.deleteInterestGeneratorRecord}
          onRecordInterestRun={erp.recordInterestRun}
          onCancelInterestRun={erp.cancelInterestRunRecord}
          setMembers={memberSet}
          expenseImports={erp.expenseImports}
          onImportExpenses={erp.importExpenses}
          retenciones={erp.retenciones}
          upsertRetencion={erp.upsertRetencion}
          comprobantes={erp.comprobantes}
          liquidaciones={erp.liquidaciones}
          perfilFiscal={erp.perfilFiscal}
          onSaveComprobante={erp.saveComprobante}
          onVoidComprobante={erp.voidComprobanteRecord}
          onSavePerfilFiscal={erp.saveFiscalProfile}
          onSaveLiquidacion={erp.saveLiquidacion}
          onPostLiquidacion={erp.postLiquidacion}
          onPayLiquidacion={erp.payLiquidacion}
          members={members}
          unidentifiedCollections={erp.unidentifiedCollections}
          upsertUnidentifiedCollection={erp.upsertUnidentifiedCollection}
          galiciaDebits={erp.galiciaDebits}
          upsertGaliciaDebit={erp.upsertGaliciaDebit}
          fixedExpenses={erp.fixedExpenses}
          addFixedExpense={erp.addFixedExpense}
          toggleFixedExpense={erp.toggleFixedExpense}
          fixedDiscounts={erp.fixedDiscounts}
          addFixedDiscount={erp.addFixedDiscount}
          toggleFixedDiscount={erp.toggleFixedDiscount}
          discounts={erp.discounts}
          onUpsertDiscount={erp.upsertDiscountRecord}
          onDeleteDiscount={erp.deleteDiscountRecord}
          feeExpenses={erp.feeExpenses}
          onUpsertFeeExpense={erp.upsertFeeExpenseRecord}
          onDeleteFeeExpense={erp.deleteFeeExpenseRecord}
          paymentOrders={erp.paymentOrders}
          onDeletePaymentOrder={erp.archivePaymentOrderRecord}
          accountingReports={erp.accountingReports}
          onRecordAccountingReport={erp.recordAccountingReport}
          feePeriods={erp.feePeriods}
          reservations={reservations}
          paymentPlans={paymentPlans}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'staff'}>
        {routeEntityId ? (
          <StaffProfilePanel
            employee={profileStaff}
            onBack={() => navigate('/panel/staff')}
            hrRecords={staffHrRecords}
          />
        ) : (
          <StaffTab
            staffMembers={staffMembers}
            setStaffMembers={setStaffMembers}
            onOpenProfile={(id) => navigate(`/panel/staff/${id}`)}
            hrRecords={staffHrRecords}
            setHrRecords={setStaffHrRecords}
          />
        )}
      </WarmPane>

      <WarmPane on={screenTab === 'teachers'}>
        <TeachersTab
          userRole={userRole}
          disciplineCatalog={disciplineCatalog}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'events'}>
        <ClubEventsPanel
          clubEvents={erp.clubEvents || []}
          eventRegistrations={erp.eventRegistrations || []}
          members={members}
          addClubEvent={erp.addClubEvent}
          registerMemberToEvent={erp.registerMemberToEvent}
          revokeEventRegistration={erp.revokeEventRegistration}
          sellZoneSeats={erp.sellZoneSeats}
          voidZoneSale={erp.voidZoneSale}
          saveEventZones={erp.saveEventZones}
          paymentPlans={paymentPlans}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'alerts'}>
        <div className="glass-card fade-in" style={{ padding: '1.25rem' }}>
          <AlertsPanel
            alerts={erp.alerts || []}
            publishAlert={erp.publishAlert}
            deactivateAlert={erp.deactivateAlert}
            onSendMessage={sendMessage}
            senderName={user?.fullName || user?.name || 'Administración Jockey Club'}
          />
        </div>
      </WarmPane>

      <WarmPane on={screenTab === 'claims'}>
        <ClaimsTab
          claims={claims}
          setClaims={setClaims}
          staffMembers={staffMembers}
          setStaffMembers={setStaffMembers}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'messaging'}>
        <MessagingTab
          members={members}
          messages={messages}
          setMessages={setMessages}
          formatCurrency={formatCurrency}
          onRefresh={refreshMessages}
          onSendMessage={sendMessage}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'news'}>
        <NewsCmsTab
          newsList={latestNews}
          setNewsList={setNewsList}
          authorName={user?.fullName || ROLE_LABELS[userRole] || ''}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'reports'}>
        <ReportsTab
          members={members}
          reservations={reservations}
          journalEntries={journalEntries}
          chartOfAccounts={chartOfAccounts}
          staffMembers={staffMembers}
          claims={claims}
          messages={messages}
          entryLogs={entryLogs}
          surveys={surveys}
          setMembers={manageMembers || liquidateDues ? setMembers : null}
          setReservations={setReservations}
          setJournalEntries={setJournalEntries}
          setStaffMembers={setStaffMembers}
          setClaims={setClaims}
          setMessages={setMessages}
          setEntryLogs={setEntryLogs}
          setSurveys={setSurveys}
          formatCurrency={formatCurrency}
          getAccountBalance={getAccountBalance}
          totalActivos={totalActivos}
          totalPasivos={totalPasivos}
          totalPatrimonioNetoTotal={totalPatrimonioNetoTotal}
          totalIngresos={totalIngresos}
          totalGastos={totalGastos}
          utilidadNeta={resultadoAcumulado}
          expenses={erp.expenses || []}
          concessions={erp.concessions || []}
          clubEvents={erp.clubEvents || []}
          alerts={erp.alerts || []}
          cashRegisters={erp.cashRegisters || []}
          cashSessions={erp.cashSessions || []}
          canonPayments={erp.canonPayments || []}
          suppliers={erp.suppliers || []}
          supplierEntries={erp.supplierEntries || []}
          paymentOrders={erp.paymentOrders || []}
          retenciones={erp.retenciones || []}
          newsList={latestNews || []}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'surveys'}>
        <SurveysTab surveys={surveys} setSurveys={setSurveys} />
      </WarmPane>

      <WarmPane on={screenTab === 'system'}>
        {routeEntityId ? (
          <PortalUserProfilePanel
            profileId={routeEntityId}
            onBack={() => navigate('/panel/system')}
            onEdit={(p) => navigate('/panel/system', { state: { editProfileId: p.id } })}
          />
        ) : (
          <SystemAdminTab
            userRole={userRole}
            registeredUsersCount={registeredUsersCount}
            setRegisteredUsersCount={setRegisteredUsersCount}
          />
        )}
      </WarmPane>

      <WarmPane on={screenTab === 'settings'}>
        <SystemSettingsTab
          clubSettings={clubSettings}
          setClubSettings={setClubSettings}
          duesSettings={duesSettings}
          setDuesSettings={setDuesSettings}
          systemRules={systemRules}
          setSystemRules={setSystemRules}
          paymentPlans={paymentPlans}
          setPaymentPlans={setPaymentPlans}
          poolSettings={poolSettings}
          setPoolSettings={setPoolSettings}
          isZondaActive={isZondaActive}
          setIsZondaActive={setIsZondaActive}
          goToTab={goToTab}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'settings_colonia'}>
        <ColoniaTab
          roles={user?.roles || []}
          role={userRole}
          members={members}
          onlySection="configuracion"
          paymentPlans={paymentPlans}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'settings_bookings'}>
        <ClubFacilitiesPanel
          reservations={reservations}
          isZondaActive={isZondaActive}
          facilityCatalog={facilityCatalog}
          setFacilityCatalog={setFacilityCatalog}
        />
      </WarmPane>

      <WarmPane on={screenTab === 'migration'}>
        <MigrationTab setMembers={manageMembers ? setMembers : null} setReservations={setReservations} />
      </WarmPane>
      </Suspense>
      </div>
      </div>
      <nav className="admin-dock" aria-label="Accesos del panel">
        {[
          { key: 'dashboard', label: 'Inicio', icon: LayoutDashboard },
          { key: 'members', label: 'Socios', icon: Users },
          { key: 'dues', label: liquidateDues ? 'Cuotas' : 'Saldos', icon: ShieldAlert, badge: incomingDues },
          { key: 'caja', label: 'Caja', icon: Wallet },
          { key: 'access', label: 'Ingresos', icon: DoorOpen },
          { key: 'messaging', label: 'Mensajes', icon: Phone },
        ].filter((item) => permittedTabs.includes(item.key)).slice(0, 4).flatMap((item) => {
          const Icon = item.icon;
          const on = highlightTab === item.key || highlightTab.startsWith(`${item.key}_`);
          const button = (
            <button
              key={item.key}
              type="button"
              className={`admin-dock-btn${on ? ' is-on' : ''}`}
              aria-current={on ? 'page' : undefined}
              onClick={() => setActiveTab(item.key === 'members' ? 'members_search' : item.key)}
            >
              <span className="admin-dock-icon" aria-hidden="true">
                <Icon size={18} strokeWidth={on ? 2.4 : 2} />
                {item.badge > 0 ? (
                  <span className="admin-dock-badge">{item.badge > 99 ? '99+' : item.badge}</span>
                ) : null}
              </span>
              <span>{item.label}</span>
            </button>
          );
          if (item.key !== 'members' || !showOpsBooks) return [button];
          return [
            button,
            <Suspense key="pulso" fallback={null}>
              <IncomePulse
                dock
                journalEntries={journalEntries}
                chartOfAccounts={chartOfAccounts}
                cashMovements={erp.cashMovements || []}
                formatCurrency={formatCurrency}
              />
            </Suspense>,
          ];
        })}
        <button
          type="button"
          className={`admin-dock-btn${railMenuOpen ? ' is-on' : ''}`}
          aria-expanded={railMenuOpen}
          aria-controls="admin-rail-nav"
          onClick={() => setRailMenuOpen((open) => !open)}
        >
          <span className="admin-dock-icon" aria-hidden="true">
            {railMenuOpen ? <X size={18} strokeWidth={2.2} /> : <Menu size={18} strokeWidth={2.2} />}
          </span>
          <span>{railMenuOpen ? 'Cerrar' : 'Menú'}</span>
        </button>
      </nav>
      {railMenuOpen ? (
        <button
          type="button"
          className="admin-rail-backdrop"
          aria-label="Cerrar menú"
          onClick={() => setRailMenuOpen(false)}
        />
      ) : null}
      <JevFloatChat
        operatorName={user?.fullName || ''}
        operatorRole={userRole}
        members={members}
        poolSettings={poolSettings}
        goToTab={goToTab}
        onAct={(accion) => {
          const safe = safeDeskAction(accion);
          if (safe) navigate(safe.path);
        }}
      />
    </div>
  );
}

