import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Smartphone,
  Pencil,
  CreditCard,
  KeyRound,
  FileDown,
  MessageSquare,
  Check,
  X,
  Wallet,
  CalendarDays,
  DoorOpen,
  ClipboardList,
  Banknote,
  Inbox,
  Paperclip,
} from 'lucide-react';
import { formatShortDate, isDuesExemptMember, toWhatsAppPhone } from '../../domain/members/dues';
import { imputationPeriodLabel } from '../../domain/members/duesImputations';
import {
  duesMethodLabel,
  isDuesCollectionJournal,
  journalEntryBelongsToMember,
  persistDuesCollection,
  recordDuesCollection,
} from '../../domain/members/memberPayments';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';
import MpReceiptJobsPanel from './MpReceiptJobsPanel';
import {
  collectMemberMeta,
  memberAppAccess,
  memberHasPortalAccess,
} from '../../domain/members/memberAdminActions';
import {
  isFamilyDependent,
  memberMatchesDirectoryQuery,
  rankMemberSearchHit,
} from '../../domain/members/households';
import { getTierDisplayName, splitTierDisplayName, tierChipVars } from '../../domain/members/tiers';
import { portalIdentityConflict } from '../../domain/auth/identityConflict';
import {
  isClubPlaceholderEmail,
  portalAccessEmailCandidates,
  portalLoginFromEmail,
} from '../../domain/auth/credentials';
import {
  accessInviteMailError,
  buildAccessInvite,
  markAccessApproved,
  matchMemberForAccessRequest,
  portalLoginUrl,
  splitAccessRequestInbox,
} from '../../domain/members/selfService';
import MemberRequestsSection from './MemberRequestsSection';
import {
  appMonthlyDebtForMember,
  duesStandingDisplayAmount,
  duesStandingDisplayHint,
  memberDuesStandingSummary,
} from '../../domain/accounting/appMonthlyDebts';
import { downloadDuesDebtPdf } from '../../domain/accounting/exportDuesDebtPdf';
import { createMessage, MAILBOX } from '../../domain/messaging/messages';
import { formatPaymentWhen } from '../../domain/members/paymentHistory';
import {
  appPaymentRequestAmountLabel,
  appPaymentRequestBankId,
  appPaymentRequestCollectMethod,
  appPaymentRequestCollectionLabel,
  appPaymentRequestKindLabel,
  appPaymentRequestMemberId,
  appPaymentRequestMethodLabel,
  appPaymentRequestReceipt,
  dedupeOpenAppPaymentRequests,
  findAppPaymentRequestCollection,
  groupOpenAppPaymentRequests,
  isAppPaymentAuto,
  isAppPaymentBookingRequest,
  isOpenAppPaymentRequest,
  listOpenAppPaymentRequests,
  parseAppPaymentAmountLabel,
  withAppPaymentHandled,
  withAppPaymentRead,
} from '../../domain/members/appPaymentRequests';
import { appPaymentRequestPeriodDisplay } from '../../domain/members/duesPaymentRequestPeriods';
import VirtualCard from '../VirtualCard';
import CollectDuesModal from './CollectDuesModal';
import ModalDialog from '../ModalDialog';
import { MemberCredentialsModal } from './MemberAdminModals';
import { useAuth } from '../../context/AuthContext';
import { isSupabaseConfigured, supabase } from '../../lib/supabase';
import { repos } from '../../data/bootstrap';
import { signedDuesReceiptUrl } from '../../data/storage';

const DETAIL_TABS = [
  { id: 'pagos', label: 'Pagos', icon: Wallet },
  { id: 'reservas', label: 'Reservas', icon: CalendarDays },
  { id: 'ingresos', label: 'Ingresos', icon: DoorOpen },
  { id: 'mensajes', label: 'Mensajes', icon: MessageSquare },
  { id: 'reclamos', label: 'Reclamos', icon: ClipboardList },
  { id: 'cuenta', label: 'Cuenta', icon: Banknote },
];

function memberInitials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function titleCase(value) {
  const raw = String(value || '').trim();
  if (!raw) return '—';
  return raw.charAt(0).toUpperCase() + raw.slice(1).replace(/_/g, ' ');
}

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

function EmptyBlock({ text }) {
  return <p className="members-app-desk__empty">{text}</p>;
}

function RequestAttachment({ attachment }) {
  const [url, setUrl] = useState(attachment?.dataUrl || '');
  useEffect(() => {
    if (!attachment?.path) return undefined;
    let cancelled = false;
    signedDuesReceiptUrl(attachment.path).then((signed) => {
      if (!cancelled && signed) setUrl(signed);
    });
    return () => { cancelled = true; };
  }, [attachment?.path]);
  if (!attachment) return null;
  const name = attachment.name || 'Comprobante';
  return (
    <a
      className="members-app-desk__req-file"
      href={url || undefined}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => { if (!url) e.preventDefault(); }}
    >
      <Paperclip size={13} aria-hidden="true" />
      {url ? name : 'Preparando comprobante…'}
    </a>
  );
}

/**
 * Escritorio de socios con portal: listado + interacción completa
 * (pagos, reservas, ingresos, mensajes, reclamos y acciones).
 */
export default function MembersWithAppPanel({
  members = [],
  membersLoading = false,
  setMembers,
  updateMember,
  addJournalEntry,
  onAccountEntry,
  formatCurrency,
  onOpenProfile,
  onSendMessage,
  tierCatalog = [],
  paymentPlans,
  paymentTolerance,
  journalEntries = [],
  reservations = [],
  entryLogs = [],
  claims = [],
  messages = [],
  setMessages,
  portalAccessRequests = [],
  setPortalAccessRequests,
}) {
  const { user } = useAuth();
  const actorName = user?.name || user?.email || 'Administración';

  const [query, setQuery] = useState('');
  const [listFilter, setListFilter] = useState('all');
  const [selectedId, setSelectedId] = useState('');
  const [detailTab, setDetailTab] = useState('pagos');
  const [activeRequestId, setActiveRequestId] = useState('');
  const [hydrated, setHydrated] = useState(null);
  const [liveBookings, setLiveBookings] = useState([]);
  const [liveEntries, setLiveEntries] = useState([]);
  const [liveMessages, setLiveMessages] = useState([]);
  const [liveClaims, setLiveClaims] = useState([]);
  const [liveReady, setLiveReady] = useState(false);
  const [flash, setFlash] = useState('');
  const [collectMember, setCollectMember] = useState(null);
  const [collectRequest, setCollectRequest] = useState(null);
  const [cardMember, setCardMember] = useState(null);
  const [credsTarget, setCredsTarget] = useState(null);
  const [credsResult, setCredsResult] = useState(null);
  const [credsBusy, setCredsBusy] = useState(false);
  const [credsSending, setCredsSending] = useState('');
  const [credsError, setCredsError] = useState('');
  const [credsNotice, setCredsNotice] = useState('');
  const [msgTarget, setMsgTarget] = useState(null);
  const [msgSubject, setMsgSubject] = useState('');
  const [msgBody, setMsgBody] = useState('');
  const [msgBusy, setMsgBusy] = useState(false);
  const [pdfBusy, setPdfBusy] = useState(false);
  /** messageId → cobro ya imputado (si cuadra con la solicitud). */
  const [incomingCollectedById, setIncomingCollectedById] = useState({});
  /** Inbox ops en vivo (pagos entrantes); null = aún no hidrató → usa props. */
  const [opsInbox, setOpsInbox] = useState(null);
  const incomingDupesHandledRef = useRef(new Set());

  const withApp = useMemo(
    () => (members || []).filter((m) => memberHasPortalAccess(m)),
    [members],
  );

  const inboxMessages = opsInbox ?? messages;

  const incomingPayments = useMemo(
    () => listOpenAppPaymentRequests(inboxMessages),
    [inboxMessages],
  );

  const accessOpenCount = useMemo(
    () => splitAccessRequestInbox(portalAccessRequests).open.length,
    [portalAccessRequests],
  );

  useEffect(() => {
    if (!isSupabaseConfigured || typeof setPortalAccessRequests !== 'function') return undefined;
    let cancelled = false;
    repos.listPortalAccessRequests()
      .then((rows) => {
        if (!cancelled && Array.isArray(rows)) setPortalAccessRequests(rows);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [setPortalAccessRequests]);

  const incomingGrouped = useMemo(
    () => groupOpenAppPaymentRequests(inboxMessages),
    [inboxMessages],
  );

  const incomingSignature = useMemo(
    () => incomingPayments.map((row) => row.id).join('|'),
    [incomingPayments],
  );

  useEffect(() => {
    if (listFilter !== 'incoming' || !incomingPayments.length) {
      setIncomingCollectedById({});
      return undefined;
    }
    let cancelled = false;
    const run = async () => {
      const byNumber = new Map();
      for (const msg of incomingPayments) {
        const number = appPaymentRequestMemberId(msg);
        if (!number) continue;
        if (!byNumber.has(number)) byNumber.set(number, []);
        byNumber.get(number).push(msg);
      }

      const loaded = new Map();
      await Promise.all([...byNumber.keys()].map(async (number) => {
        const fromList = (members || []).find((row) => String(row.memberId) === String(number));
        if (Array.isArray(fromList?.paymentHistory) && fromList.paymentHistory.length) {
          loaded.set(number, fromList);
          return;
        }
        if (!isSupabaseConfigured) {
          if (fromList) loaded.set(number, fromList);
          return;
        }
        try {
          const fresh = await repos.getMemberByNumber(number, { withPayments: true });
          if (fresh) loaded.set(number, fresh);
          else if (fromList) loaded.set(number, fromList);
        } catch {
          if (fromList) loaded.set(number, fromList);
        }
      }));
      if (cancelled) return;

      const next = {};
      for (const msg of incomingPayments) {
        const number = appPaymentRequestMemberId(msg);
        next[msg.id] = findAppPaymentRequestCollection(msg, loaded.get(number) || null) || null;
      }
      setIncomingCollectedById(next);
    };
    void run();
    return () => { cancelled = true; };
  }, [listFilter, incomingSignature, incomingPayments, members]);

  const filteredWithApp = useMemo(() => {
    if (listFilter === 'debt') {
      return withApp.filter((m) => !memberDuesStandingSummary(m).clear);
    }
    if (listFilter === 'clear') {
      return withApp.filter((m) => memberDuesStandingSummary(m).clear);
    }
    if (listFilter === 'incoming') {
      const ids = new Set(incomingPayments.map((row) => appPaymentRequestMemberId(row)).filter(Boolean));
      return withApp.filter((m) => ids.has(String(m.memberId || '')));
    }
    return withApp;
  }, [withApp, listFilter, incomingPayments]);

  const suggestions = useMemo(() => {
    if (selectedId) return [];
    const q = String(query || '').trim();
    if (q.length < 2 && q.replace(/\D/g, '').length < 3) return [];
    return filteredWithApp
      .filter((m) => memberMatchesDirectoryQuery(m, q))
      .map((m) => ({ m, rank: rankMemberSearchHit(m, q) }))
      .sort((a, b) => b.rank - a.rank || String(a.m.name || '').localeCompare(String(b.m.name || ''), 'es'))
      .slice(0, 12)
      .map((h) => h.m);
  }, [filteredWithApp, query, selectedId]);

  const listMember = useMemo(
    () => (members || []).find((m) => m.memberId === selectedId) || null,
    [members, selectedId],
  );

  const selected = useMemo(() => {
    if (!listMember) return null;
    if (hydrated?.memberId === listMember.memberId) {
      return { ...listMember, ...hydrated, paymentHistory: hydrated.paymentHistory || listMember.paymentHistory || [] };
    }
    return listMember;
  }, [listMember, hydrated]);

  // Pagos entrantes: poll corto + realtime (no esperar el poll global de 12s).
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let debounce = 0;

    const isUuid = (id) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(id || ''));

    const applyInbox = (list) => {
      if (cancelled) return;
      const fromDb = Array.isArray(list) ? list : [];
      setOpsInbox(fromDb);
      if (typeof setMessages !== 'function') return;
      setMessages((prev) => {
        const dbIds = new Set(fromDb.map((m) => String(m.id)));
        const dbClientIds = new Set(fromDb.map((m) => m.clientId).filter(Boolean).map(String));
        const pending = (prev || []).filter(
          (m) => !isUuid(m.id) && !dbIds.has(String(m.id)) && !dbClientIds.has(String(m.clientId || '')),
        );
        return pending.length ? [...pending, ...fromDb] : fromDb;
      });
    };

    const refreshInbox = async () => {
      if (!isSupabaseConfigured) {
        applyInbox(messages);
        return;
      }
      try {
        const list = await repos.listMessages({ limit: 120, forStaff: true });
        applyInbox(list);
      } catch {
        /* conservar último corte */
      }
    };

    const schedule = () => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => { void refreshInbox(); }, 180);
    };

    void refreshInbox();
    timer = window.setInterval(() => { void refreshInbox(); }, 4000);

    let channel = null;
    if (isSupabaseConfigured && supabase) {
      channel = supabase
        .channel('members-app-ops-inbox')
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'messages', filter: 'recipient_key=eq.ops',
        }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'member_payments' }, schedule)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'mp_intents' }, schedule)
        .subscribe();
    }

    const onVis = () => {
      if (document.visibilityState === 'visible') void refreshInbox();
    };
    const onFocus = () => { void refreshInbox(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearTimeout(debounce);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onFocus);
      if (channel) supabase?.removeChannel(channel);
    };
    // messages solo alimenta el fallback local sin cloud
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setMessages estable; messages es snapshot inicial
  }, [setMessages]);

  useEffect(() => {
    if (!selectedId) {
      setHydrated(null);
      setLiveBookings([]);
      setLiveEntries([]);
      setLiveMessages([]);
      setLiveClaims([]);
      setLiveReady(false);
      return undefined;
    }

    let cancelled = false;
    let timer = null;

    const applyFallback = () => {
      const local = (members || []).find((m) => m.memberId === selectedId) || null;
      setHydrated(local);
      setLiveBookings((reservations || []).filter((r) => r.memberId === selectedId || r.memberName === local?.name));
      setLiveEntries((entryLogs || []).filter((e) => e.memberId === selectedId));
      setLiveMessages((messages || []).filter((m) => m.recipientId === selectedId || m.senderId === selectedId));
      setLiveClaims((claims || []).filter((c) => c.memberId === selectedId));
      setLiveReady(true);
    };

    const loadLive = async () => {
      try {
        if (!isSupabaseConfigured) {
          if (!cancelled) applyFallback();
          return;
        }
        const [fresh, bookingsRows, messageRows, claimRows, accessRows] = await Promise.all([
          repos.getMemberByNumber(selectedId, { withPayments: true }).catch(() => null),
          repos.listReservations({ memberNumber: selectedId, limit: 120 }).catch(() => []),
          repos.listMessages({ memberNumber: selectedId, limit: 100 }).catch(() => []),
          repos.listClaims({ memberNumber: selectedId, limit: 80 }).catch(() => []),
          repos.listAccessLogs({ memberNumber: selectedId, limit: 120 }).catch(() => []),
        ]);
        if (cancelled) return;
        if (fresh) {
          setHydrated(fresh);
          if (typeof updateMember === 'function') void updateMember(fresh);
          else if (typeof setMembers === 'function') {
            setMembers((prev) => prev.map((x) => (x.memberId === fresh.memberId ? { ...x, ...fresh } : x)));
          }
        } else {
          applyFallback();
        }
        setLiveBookings(Array.isArray(bookingsRows) ? bookingsRows : []);
        setLiveMessages(Array.isArray(messageRows) ? messageRows : []);
        setLiveClaims(Array.isArray(claimRows) ? claimRows : []);
        setLiveEntries(Array.isArray(accessRows) ? accessRows : []);
        setLiveReady(true);
      } catch {
        if (!cancelled) applyFallback();
      }
    };

    void loadLive();
    timer = window.setInterval(() => { void loadLive(); }, 12000);

    let channel = null;
    if (isSupabaseConfigured && supabase) {
      channel = supabase
        .channel(`members-app-${selectedId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'member_payments' }, () => {
          void loadLive();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'reservations' }, () => {
          void loadLive();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'messages' }, () => {
          void loadLive();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'claims' }, () => {
          void loadLive();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'access_logs' }, () => {
          void loadLive();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'members' }, () => {
          void loadLive();
        })
        .subscribe();
    }

    const onVis = () => {
      if (document.visibilityState === 'visible') void loadLive();
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
      if (channel) supabase?.removeChannel(channel);
    };
    // Props de listado solo alimentan el fallback local; el refresh lo dispara selectedId + realtime.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- members/reservations/etc. son snapshot de respaldo
  }, [selectedId, setMembers, updateMember]);

  const stats = useMemo(() => {
    const debt = withApp.filter((m) => {
      const standing = memberDuesStandingSummary(m);
      return !standing.clear;
    }).length;
    return {
      total: withApp.length,
      debt,
      clear: withApp.length - debt,
      incoming: incomingGrouped.all.length,
      incomingDues: incomingGrouped.dues.length,
      incomingBookings: incomingGrouped.bookings.length,
    };
  }, [withApp, incomingGrouped]);

  const markRequestHandled = async (messageId) => {
    if (!messageId) return;
    const handledAt = new Date().toISOString();
    const patchLocal = (prev) => (prev || []).map((row) => (
      String(row.id) === String(messageId)
        ? withAppPaymentHandled(row, handledAt)
        : row
    ));
    if (typeof setMessages === 'function') {
      setMessages(patchLocal);
    }
    setOpsInbox((prev) => (prev == null ? prev : patchLocal(prev)));
    setLiveMessages(patchLocal);
    if (isSupabaseConfigured) {
      try {
        await repos.updateMessage(messageId, {
          isRead: true,
          metaMerge: { paymentHandled: true, paymentHandledAt: handledAt },
        });
      } catch {
        /* best-effort */
      }
    }
  };

  const markRequestRead = async (messageId) => {
    if (!messageId) return;
    const patchLocal = (prev) => (prev || []).map((row) => (
      String(row.id) === String(messageId)
        ? withAppPaymentRead(row)
        : row
    ));
    if (typeof setMessages === 'function') {
      setMessages(patchLocal);
    }
    setOpsInbox((prev) => (prev == null ? prev : patchLocal(prev)));
    setLiveMessages(patchLocal);
    if (isSupabaseConfigured) {
      try {
        await repos.updateMessage(messageId, { isRead: true });
      } catch {
        /* best-effort */
      }
    }
  };

  // Mismo cobro (MP auto + transferencia con el PDF): un solo card y cierra el sobrante.
  useEffect(() => {
    const open = (inboxMessages || []).filter(isOpenAppPaymentRequest);
    const { duplicateIds } = dedupeOpenAppPaymentRequests(open);
    const pending = duplicateIds.filter((id) => !incomingDupesHandledRef.current.has(String(id)));
    if (!pending.length) return undefined;
    pending.forEach((id) => incomingDupesHandledRef.current.add(String(id)));
    let cancelled = false;
    (async () => {
      for (const id of pending) {
        if (cancelled) return;
        await markRequestHandled(id);
      }
    })();
    return () => { cancelled = true; };
  }, [inboxMessages]);

  // Mercado Pago queda visible hasta que Administración lo cierra.
  // Si se marca solo, el aviso desaparece en el mismo instante en que entra.

  const payments = useMemo(() => {
    const rows = [...(selected?.paymentHistory || [])];
    rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    return rows;
  }, [selected]);

  const bookings = useMemo(() => {
    const rows = liveReady
      ? liveBookings
      : (reservations || []).filter((r) => r.memberId === selectedId || r.memberName === selected?.name);
    return [...rows].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [liveReady, liveBookings, reservations, selectedId, selected]);

  const entries = useMemo(() => {
    const rows = liveReady
      ? liveEntries
      : (entryLogs || []).filter((e) => e.memberId === selectedId);
    return [...rows].sort((a, b) => `${b.date || ''}${b.time || ''}`.localeCompare(`${a.date || ''}${a.time || ''}`));
  }, [liveReady, liveEntries, entryLogs, selectedId]);

  const memberMessages = useMemo(() => {
    const rows = liveReady
      ? liveMessages
      : (messages || []).filter((m) => m.recipientId === selectedId || m.senderId === selectedId);
    return [...rows].sort((a, b) => String(b.date || b.createdAt || '').localeCompare(String(a.date || a.createdAt || '')));
  }, [liveReady, liveMessages, messages, selectedId]);

  const memberClaims = useMemo(() => {
    const rows = liveReady
      ? liveClaims
      : (claims || []).filter((c) => c.memberId === selectedId);
    return [...rows].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [liveReady, liveClaims, claims, selectedId]);

  const movements = useMemo(() => {
    if (!selected) return [];
    return (journalEntries || [])
      .filter((entry) => journalEntryBelongsToMember(entry, selected) && !isDuesCollectionJournal(entry))
      .slice()
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  }, [journalEntries, selected]);

  const tabCounts = useMemo(() => ({
    pagos: payments.length,
    reservas: bookings.length,
    ingresos: entries.length,
    mensajes: memberMessages.length,
    reclamos: memberClaims.length,
    cuenta: movements.length,
  }), [payments, bookings, entries, memberMessages, memberClaims, movements]);

  const putMemberInList = (saved) => {
    if (!saved?.memberId) return;
    if (typeof updateMember === 'function') {
      void updateMember(saved);
    } else if (typeof setMembers === 'function') {
      setMembers((prev) => prev.map((x) => (x.memberId === saved.memberId ? saved : x)));
    }
    if (saved.memberId === selectedId) setHydrated(saved);
  };

  const openCollect = (member, request = null) => {
    setCollectRequest(request || null);
    setActiveRequestId(request?.id || '');
    setCollectMember(member);
  };

  const closeCollect = () => {
    setCollectMember(null);
    setCollectRequest(null);
  };

  const handleConfirmCollect = async (payload) => {
    const member = collectMember;
    const request = collectRequest;
    if (!member) return;
    if (payload?.alreadyApplied) {
      if (member.memberId) {
        repos.getMemberByNumber(member.memberId, { withPayments: true })
          .then((fresh) => { if (fresh) putMemberInList(fresh); })
          .catch(() => {});
      }
      if (request?.id) await markRequestHandled(request.id);
      closeCollect();
      return;
    }
    try {
      const result = await persistDuesCollection(recordDuesCollection(member, { ...payload, members, paymentPlans }), {
        setMembers,
        updateMember,
        addJournalEntry,
        onAccountEntry,
      });
      void deliverPaymentReceipt({
        member: result.member,
        payment: result.payment,
        onSendMessage,
        kind: 'cuota',
      });
      if (result.also?.payment) {
        void deliverPaymentReceipt({
          member: result.also.member || result.member,
          payment: result.also.payment,
          onSendMessage,
          kind: 'cuota',
        });
      }
      putMemberInList(result.member);
      if (request?.id) await markRequestHandled(request.id);
      closeCollect();
      setFlash(`Cobro registrado · ${member.name}${request ? ' · solicitud cerrada' : ''}`);
      setDetailTab('pagos');
      setListFilter((prev) => (prev === 'incoming' ? 'incoming' : prev));
      window.setTimeout(() => setFlash(''), 3200);
    } catch (err) {
      window.alert(err?.message || 'No se pudo registrar el cobro.');
      throw err;
    }
  };

  const openCredentials = (member) => {
    setCredsError('');
    setCredsNotice('');
    setCredsSending('');
    setCredsResult(null);
    setCredsTarget(member);
  };

  const provisionPortalAccess = async (member, creds) => {
    const email = String(creds.email || member?.email || '').trim().toLowerCase();
    const username = String(creds.username || portalLoginFromEmail(email)?.username || email);
    const password = String(creds.password || '');
    if (!member) throw new Error('No hay socio seleccionado.');
    if (!email.includes('@') || password.length < 6) {
      throw new Error('El email del socio y una contraseña (mín. 6) son obligatorios.');
    }
    const ready = { username, password, email };
    let profileId = member.profileId || member.profile_id || null;
    if (isSupabaseConfigured) {
      const byEmail = await repos.portalProfileIdForLogin(email, member.id);
      if (byEmail) profileId = byEmail;
    }
    if (isSupabaseConfigured && profileId) {
      await repos.resetPortalUserPassword(profileId, password, email, {
        memberId: member.id,
        actorName,
        username,
      });
      let saved;
      try {
        saved = await repos.linkMemberPortalAccess(member, profileId, ready, actorName);
      } catch {
        saved = {
          ...member,
          profileId,
          meta: {
            ...collectMemberMeta(member),
            portalUsername: username,
            portalProvisionedAt: new Date().toISOString(),
            portalProvisionedBy: actorName || null,
          },
        };
      }
      putMemberInList(saved);
    } else if (isSupabaseConfigured) {
      const { member: saved, creds: out } = await repos.provisionMemberPortalAccess(
        member,
        ready,
        { actorName },
      );
      putMemberInList(saved);
      ready.username = out?.username || username;
      ready.email = out?.email || email;
      ready.password = out?.password || password;
    } else {
      putMemberInList({
        ...member,
        email: member.email || email,
        meta: {
          ...collectMemberMeta(member),
          portalUsername: username,
          portalProvisionedAt: new Date().toISOString(),
          portalProvisionedBy: actorName || null,
        },
      });
    }
    return ready;
  };

  const savePortalAccess = async (creds) => {
    if (!credsTarget) throw new Error('No hay socio seleccionado.');
    const email = String(creds.email || credsTarget.email || '').trim().toLowerCase();
    if (credsResult?.creds?.email === email && credsResult?.creds?.password === creds.password) {
      return credsResult.creds;
    }
    const ready = await provisionPortalAccess(credsTarget, creds);
    setCredsResult({ creds: ready });
    setFlash(`Acceso listo · ${credsTarget.name}`);
    window.setTimeout(() => setFlash(''), 3200);
    return ready;
  };

  const deliverAccessFromRequest = async (kind, item, existingMember = null, onReady) => {
    if (kind !== 'acceso') {
      throw new Error('Asociarse no entrega acceso acá: hay que completar los requisitos de ingreso.');
    }
    let member = existingMember || matchMemberForAccessRequest(members, item);
    if (!member && isSupabaseConfigured) {
      member = await repos.resolveMemberForApplication(item);
    }
    if (!member) throw new Error('No hay ficha para vincular. Revisá DNI o Nº de socio.');
    const dniConflict = portalIdentityConflict({
      memberNumber: member.memberId,
      memberDocument: member.documentNumber,
      accountDocument: item.documentNumber,
    });
    if (dniConflict) throw new Error(dniConflict);
    const requested = String(item.email || '').trim().toLowerCase();
    const stored = String(member.email || '').trim().toLowerCase();
    if (requested && requested !== stored && !isClubPlaceholderEmail(requested) && isSupabaseConfigured && member.id) {
      const email = await repos.setMemberPortalEmail(member.id, requested);
      member = { ...member, email };
      putMemberInList(member);
    }
    const login = portalAccessEmailCandidates(item.email, member.email)
      .map((email) => portalLoginFromEmail(email))
      .find(Boolean);
    if (!login) throw new Error('Falta el email del socio para crear el acceso.');
    const creds = await provisionPortalAccess(member, login);
    const approved = markAccessApproved(item, member);
    if (typeof setPortalAccessRequests === 'function') {
      const saved = isSupabaseConfigured
        ? await repos.upsertPortalAccessRequest(approved)
        : approved;
      setPortalAccessRequests((prev) => (prev || []).map((row) => (row.id === saved.id ? saved : row)));
    }
    const invite = buildAccessInvite({
      name: member.name || item.fullName,
      phone: item.phone || member.phone,
      contactEmail: item.email || member.email,
      creds,
      portalUrl: portalLoginUrl(),
    });
    if (typeof onReady === 'function') onReady(invite);
    const to = invite.contactEmail;
    if (to && isSupabaseConfigured) {
      try {
        await repos.sendAccessInviteEmail({
          to,
          name: member.name || item.fullName,
          username: creds.username,
          loginEmail: creds.email,
          password: creds.password,
          portalUrl: invite.portalUrl,
          logoUrl: `${portalLoginUrl()}logo-jockey-club.png`,
        });
        invite.emailSent = true;
        invite.emailTo = to;
      } catch (err) {
        invite.emailSent = false;
        const mailError = accessInviteMailError(err?.message);
        if (mailError) invite.emailError = mailError;
      }
    } else if (!to) {
      invite.emailSent = false;
      invite.emailError = 'Falta el email de contacto para enviar el acceso.';
    }
    setFlash(`Acceso listo · ${member.name || item.fullName}`);
    window.setTimeout(() => setFlash(''), 3200);
    return invite;
  };

  const handleCredentialsGenerate = async (creds) => {
    setCredsBusy(true);
    setCredsSending('');
    setCredsError('');
    setCredsNotice('');
    try {
      await savePortalAccess(creds);
    } catch (err) {
      setCredsError(err?.message || 'No se pudo crear el acceso.');
    } finally {
      setCredsBusy(false);
    }
  };

  const handleSendCredentialsEmail = async (creds) => {
    setCredsBusy(true);
    setCredsSending('email');
    setCredsError('');
    setCredsNotice('');
    try {
      const ready = await savePortalAccess(creds);
      if (!isSupabaseConfigured) {
        throw new Error('El mail sale por Resend cuando el portal está conectado.');
      }
      await repos.sendAccessInviteEmail({
        to: ready.email,
        name: credsTarget?.name,
        username: ready.username,
        loginEmail: ready.email,
        password: ready.password,
        portalUrl: portalLoginUrl(),
        logoUrl: `${portalLoginUrl()}logo-jockey-club.png`,
      });
      setCredsNotice(`Mail enviado a ${ready.email}.`);
    } catch (err) {
      const mailError = accessInviteMailError(err?.message);
      if (mailError) setCredsError(mailError);
      else setCredsNotice('Acceso listo. El mail no salió: pasale la contraseña por WhatsApp.');
    } finally {
      setCredsBusy(false);
      setCredsSending('');
    }
  };

  const handleSendCredentialsWhatsApp = async (creds) => {
    const popup = window.open('', '_blank');
    setCredsBusy(true);
    setCredsSending('whatsapp');
    setCredsError('');
    setCredsNotice('');
    try {
      const ready = await savePortalAccess(creds);
      const invite = buildAccessInvite({
        name: credsTarget?.name,
        phone: credsTarget?.phone,
        contactEmail: ready.email,
        creds: ready,
        portalUrl: portalLoginUrl(),
      });
      if (!invite.whatsappUrl) {
        popup?.close();
        throw new Error('La ficha no tiene un celular válido para WhatsApp.');
      }
      if (popup) popup.location.href = invite.whatsappUrl;
      else window.open(invite.whatsappUrl, '_blank', 'noopener,noreferrer');
      setCredsNotice('WhatsApp abierto con las credenciales.');
    } catch (err) {
      popup?.close();
      setCredsError(err?.message || 'No se pudo abrir WhatsApp.');
    } finally {
      setCredsBusy(false);
      setCredsSending('');
    }
  };

  const handleDebtPdf = async (member) => {
    setPdfBusy(true);
    try {
      let priced = member;
      if (member?.id && typeof repos.listFrozenDuesAgreement === 'function') {
        const agreement = await repos.listFrozenDuesAgreement(member.id).catch(() => null);
        if (agreement) priced = { ...member, frozenDuesAgreement: agreement };
      }
      const debt = appMonthlyDebtForMember(priced, {
        today: new Date(),
        entries: journalEntries,
      });
      await downloadDuesDebtPdf({ member, debt });
    } catch (err) {
      window.alert(err?.message || 'No se pudo generar el PDF.');
    } finally {
      setPdfBusy(false);
    }
  };

  const openMessage = (member) => {
    setMsgTarget(member);
    setMsgSubject(`Comunicado · ${member.name}`);
    setMsgBody('');
  };

  const sendQuickMessage = async () => {
    if (!msgTarget || typeof onSendMessage !== 'function') return;
    const subject = String(msgSubject || '').trim();
    const body = String(msgBody || '').trim();
    if (!subject || !body) {
      window.alert('Asunto y mensaje son obligatorios.');
      return;
    }
    setMsgBusy(true);
    try {
      const msg = createMessage({
        sender: actorName,
        senderId: MAILBOX.OPERATIONS,
        recipientId: msgTarget.memberId,
        subject,
        content: body,
        meta: { kind: 'club_notice' },
      });
      await onSendMessage(msg);
      setMsgTarget(null);
      setFlash(`Mensaje enviado · ${msgTarget.name}`);
      setDetailTab('mensajes');
      window.setTimeout(() => setFlash(''), 3200);
    } catch (err) {
      window.alert(err?.message || 'No se pudo enviar el mensaje.');
    } finally {
      setMsgBusy(false);
    }
  };

  const selectedStanding = selected ? memberDuesStandingSummary(selected) : null;
  const balance = selectedStanding && !selectedStanding.clear
    ? selectedStanding.totalDebt
    : 0;
  const canCollect = Boolean(
    selected
    && !isFamilyDependent(selected)
    && !isDuesExemptMember(selected)
    && balance > 0,
  );
  const wa = selected ? toWhatsAppPhone(selected.phone) : '';
  const access = selected ? memberAppAccess(selected) : null;

  const pickMember = (m, { tab = 'pagos', requestId = '' } = {}) => {
    setSelectedId(m.memberId);
    setDetailTab(tab);
    setActiveRequestId(requestId || '');
    setQuery(String(m.name || '').trim());
  };

  const clearPick = () => {
    setSelectedId('');
    setHydrated(null);
    setActiveRequestId('');
    setQuery('');
  };

  const openIncomingRequest = async (msg) => {
    const memberId = appPaymentRequestMemberId(msg);
    const member = (members || []).find((row) => String(row.memberId) === memberId)
      || withApp.find((row) => String(row.memberId) === memberId);
    if (!member) {
      setFlash(memberId
        ? `Operación de Nº ${memberId}: buscá al socio para continuar.`
        : 'Operación recibida. Buscá al socio para continuar.');
      setListFilter('incoming');
      return;
    }
    pickMember(member, { tab: 'mensajes', requestId: msg.id });

    // Mercado Pago: la operación llega, pero el cobro ya corre solo.
    if (isAppPaymentAuto(msg)) {
      await markRequestHandled(msg.id);
      setFlash('Mercado Pago: operación registrada. El cobro se acredita solo; no hace falta imputar.');
      setDetailTab('pagos');
      window.setTimeout(() => setFlash(''), 4200);
      return;
    }

    if (msg.meta?.kind === 'booking_payment') {
      setFlash('Es un pago de reserva. Revisá la pestaña Reservas / Mensajes; la cuota se cobra aparte.');
      window.setTimeout(() => setFlash(''), 4200);
      return;
    }
    if (isFamilyDependent(member)) {
      const holderId = member.familyPrincipalNumber || member.meta?.familyPrincipalNumber;
      const holder = (members || []).find((row) => String(row.memberId) === String(holderId || '')) || member;
      setFlash('La cuota va a la cuenta del titular.');
      pickMember(holder, { tab: 'mensajes', requestId: msg.id });
      if (!isDuesExemptMember(holder)) openCollect(holder, msg);
      return;
    }
    if (isDuesExemptMember(member)) {
      setFlash('Esta categoría no abona cuota. Marcá la solicitud como leída si corresponde.');
      return;
    }
    openCollect(member, msg);
  };

  return (
    <section className="members-app-desk fade-in" aria-labelledby="members-app-title">
      <header className="members-app-desk__head">
        <div className="members-app-desk__title-row">
          <span className="members-app-desk__icon" aria-hidden="true">
            <Smartphone size={22} />
          </span>
          <div>
            <h2 id="members-app-title" className="serif-font" style={{ margin: 0 }}>
              Socios con app
            </h2>
            <p className="ops-muted" style={{ margin: '0.25rem 0 0' }}>
              Buscá un socio con portal y operá pagos, reservas, ingresos, mensajes y reclamos en vivo.
            </p>
          </div>
        </div>
        <div className="members-app-desk__filters" role="toolbar" aria-label="Filtros de socios con app">
          {[
            { id: 'all', label: 'con app', value: stats.total },
            { id: 'debt', label: 'con deuda', value: stats.debt },
            { id: 'clear', label: 'al día / exentos', value: stats.clear },
            {
              id: 'incoming',
              label: 'pagos entrantes',
              value: stats.incoming,
              alert: true,
            },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`members-app-desk__filter${listFilter === opt.id ? ' is-on' : ''}${opt.alert ? ' is-incoming' : ''}`}
              aria-pressed={listFilter === opt.id}
              aria-label={opt.alert ? `pagos entrantes, ${opt.value}` : undefined}
              title={opt.alert
                ? `${stats.incomingDues} de cuota · ${stats.incomingBookings} de reserva`
                : undefined}
              onClick={() => {
                setListFilter((prev) => (prev === opt.id && opt.id !== 'all' ? 'all' : opt.id));
                if (opt.id === 'incoming') clearPick();
              }}
            >
              {opt.alert ? (
                <span className="members-app-desk__filter-badge">{opt.value}</span>
              ) : (
                <strong>{opt.value}</strong>
              )}
              <span>{opt.label}</span>
            </button>
          ))}
          <button
            type="button"
            className={`members-app-desk__filter is-requests${listFilter === 'access' ? ' is-on' : ''}`}
            aria-pressed={listFilter === 'access'}
            aria-label={`solicitudes para sumarse a la app, ${accessOpenCount}`}
            title="Pedidos del formulario para entrar a la app"
            onClick={() => {
              setListFilter((prev) => (prev === 'access' ? 'all' : 'access'));
              clearPick();
            }}
          >
            <span className="members-app-desk__filter-badge">{accessOpenCount}</span>
            <span>solicitudes de app</span>
          </button>
        </div>
      </header>

      {flash ? (
        <p className="members-app-desk__flash" role="status">{flash}</p>
      ) : null}

      {listFilter === 'incoming' ? (
        <>
        <MpReceiptJobsPanel />
        <div className="members-app-desk__incoming" aria-label="Pagos entrantes desde la app">
          <div className="members-app-desk__incoming-head">
            <Inbox size={16} aria-hidden="true" />
            <div>
              <strong>Pagos entrantes</strong>
              <p>
                Entran al momento. Cuota social y reservas van aparte.
                Mercado Pago queda acreditado hasta que lo cierres.
                La transferencia queda abierta hasta Imputar.
              </p>
            </div>
          </div>
          {incomingPayments.length === 0 ? (
            <EmptyBlock text="No hay pagos entrantes pendientes." />
          ) : (
            <>
              {[
                {
                  key: 'dues',
                  title: 'Cuota social',
                  hint: 'Transferencia, débito o tarjeta para imputar a la cuenta del titular.',
                  rows: incomingGrouped.dues,
                },
                {
                  key: 'booking',
                  title: 'Reservas',
                  hint: 'Seña o saldo de salón / cancha / pileta. No es mora de cuota.',
                  rows: incomingGrouped.bookings,
                },
              ].map((section) => (
                <section
                  key={section.key}
                  className={`members-app-desk__incoming-section is-${section.key}`}
                  aria-label={section.title}
                >
                  <header className="members-app-desk__incoming-section-head">
                    <div>
                      <strong>{section.title}</strong>
                      <p>{section.hint}</p>
                    </div>
                    <span className="members-app-desk__incoming-section-count">
                      {section.rows.length}
                    </span>
                  </header>
                  {section.rows.length === 0 ? (
                    <p className="members-app-desk__incoming-empty">Ninguna pendiente.</p>
                  ) : (
                    <ul className="members-app-desk__incoming-list">
                      {section.rows.map((msg) => {
                        const memberId = appPaymentRequestMemberId(msg);
                        const member = withApp.find((row) => String(row.memberId) === memberId)
                          || (members || []).find((row) => String(row.memberId) === memberId);
                        const amount = appPaymentRequestAmountLabel(msg);
                        const booking = isAppPaymentBookingRequest(msg);
                        const period = booking
                          ? null
                          : appPaymentRequestPeriodDisplay(msg, member);
                        const collected = incomingCollectedById[msg.id]
                          || findAppPaymentRequestCollection(msg, member);
                        const collectedLabel = collected
                          ? (auto
                            ? 'Acreditado por Mercado Pago. No hace falta imputar.'
                            : appPaymentRequestCollectionLabel(collected))
                          : '';
                        const auto = isAppPaymentAuto(msg) || booking;
                        return (
                          <li
                            key={msg.id}
                            className={`members-app-desk__incoming-card${booking ? ' is-booking' : ' is-dues'}${collected ? ' is-collected' : ''}`}
                          >
                            <div className="members-app-desk__incoming-main">
                              <div className="members-app-desk__incoming-title-row">
                                <strong>{msg.sender || member?.name || `Socio Nº ${memberId || '—'}`}</strong>
                                <span className={`members-app-desk__incoming-kind${booking ? ' is-booking' : ' is-dues'}`}>
                                  {appPaymentRequestKindLabel(msg)}
                                </span>
                              </div>
                              <span>
                                {memberId ? `Nº ${memberId}` : 'Sin Nº'}
                                {' · '}
                                {appPaymentRequestMethodLabel(msg)}
                                {amount ? ` · ${amount}` : ''}
                                {period?.periodLabel ? ` · ${period.periodLabel}` : ''}
                              </span>
                              {collectedLabel ? (
                                <p className="members-app-desk__incoming-status" role="status">
                                  {collectedLabel}
                                </p>
                              ) : (
                                <p>
                                  {period?.periodDueLabel
                                    ? `Vencimiento del período: ${period.periodDueLabel}`
                                    : String(msg.content || '').split('\n').slice(0, 2).join(' · ')}
                                  {period?.nextAccountDueLabel
                                    && period.periodDueOns?.[0]
                                    && period.nextAccountDueLabel
                                    ? ` · Próximo de cuenta: ${period.nextAccountDueLabel}`
                                    : ''}
                                </p>
                              )}
                              <RequestAttachment attachment={msg.meta?.attachment} />
                            </div>
                            <div className="members-app-desk__incoming-actions">
                              <span className="members-app-desk__incoming-when">
                                {formatShortDate(msg.date || String(msg.createdAt || '').slice(0, 10))}
                              </span>
                              {collected ? (
                                <button
                                  type="button"
                                  className="members-app-desk__action-btn is-collect"
                                  onClick={() => void markRequestHandled(msg.id)}
                                >
                                  <Check size={14} />
                                  Cerrar
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="members-app-desk__action-btn is-collect"
                                    onClick={() => void openIncomingRequest(msg)}
                                  >
                                    <Check size={14} />
                                    {auto ? 'Ver' : 'Imputar'}
                                  </button>
                                  <button
                                    type="button"
                                    className="members-app-desk__action-btn"
                                    onClick={() => void markRequestRead(msg.id)}
                                  >
                                    Marcar leída
                                  </button>
                                </>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              ))}
            </>
          )}
        </div>
        </>
      ) : null}

      {listFilter === 'access' ? (
        <MemberRequestsSection
          embedded
          scope="acceso"
          members={members}
          portalAccessRequests={portalAccessRequests}
          setPortalAccessRequests={setPortalAccessRequests}
          onOpenAccessCredentials={(member) => openCredentials(member)}
          onDeliverAccess={deliverAccessFromRequest}
        />
      ) : null}

      {listFilter === 'access' ? null : (
      <>
      <div className="members-app-desk__search-wrap">
        <label className="members-app-desk__search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (selectedId) {
                setSelectedId('');
                setHydrated(null);
              }
            }}
            placeholder="Buscar socio con app por nombre, Nº, DNI, mail o celular…"
            aria-label="Buscar socios con app"
            autoComplete="off"
          />
          {selected ? (
            <button type="button" className="members-app-desk__search-clear" onClick={clearPick}>
              Cambiar
            </button>
          ) : null}
        </label>
        {suggestions.length > 0 ? (
          <ul className="members-app-desk__suggest" role="listbox">
            {suggestions.map((m) => {
              const standing = memberDuesStandingSummary(m);
              return (
                <li key={m.memberId || m.id}>
                  <button type="button" onClick={() => pickMember(m)}>
                    <strong>{m.name}</strong>
                    <span>Nº {String(m.memberId || '').replace(/(\d{4})/g, '$1 ').trim()}</span>
                    <em>
                      {standing.clear
                        ? (standing.kind === 'clear' ? 'Al día' : '—')
                        : duesStandingDisplayAmount(standing, formatCurrency)}
                    </em>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {!selected && query.trim().length >= 2 && suggestions.length === 0 && !membersLoading ? (
          <p className="members-app-desk__empty">Ningún socio con app coincide con la búsqueda.</p>
        ) : null}
      </div>

      {membersLoading && !withApp.length ? (
        <p className="ops-muted">Cargando padrón…</p>
      ) : (
        <article className="members-app-desk__detail" aria-live="polite">
          {!selected ? (
            <EmptyBlock text="Escribí en el buscador para elegir un socio con app." />
          ) : (
              <>
                <div className="members-app-desk__detail-head">
                  <div className="members-app-desk__identity" aria-label={`Socio ${selected.name}`}>
                    <span className="members-app-desk__avatar" aria-hidden="true">
                      {selected.photo ? <img src={selected.photo} alt="" /> : memberInitials(selected.name)}
                    </span>
                    <span className="members-app-desk__copy">
                      <strong>{selected.name}</strong>
                      <span>
                        Nº {String(selected.memberId || '').replace(/(\d{4})/g, '$1 ').trim()}
                        {' · '}
                        <TierChip tier={selected.tier} catalog={tierCatalog} />
                        {' · '}
                        <em style={{ fontStyle: 'normal', color: 'var(--emerald-accent)' }}>{access?.label}</em>
                      </span>
                      {selectedStanding && !selectedStanding.clear ? (
                        <span className="members-app-desk__balance" title={duesStandingDisplayHint(selectedStanding, formatCurrency)}>
                          {duesStandingDisplayAmount(selectedStanding, formatCurrency)}
                          {selectedStanding.monthsBehind > 0 || selectedStanding.monthsPhrase ? (
                            <em style={{ display: 'block', fontStyle: 'normal', fontWeight: 500, fontSize: '0.78em', opacity: 0.85 }}>
                              {duesStandingDisplayHint(selectedStanding, formatCurrency, { compact: true })}
                            </em>
                          ) : null}
                        </span>
                      ) : selectedStanding?.kind === 'clear' ? (
                        <span className="members-app-desk__balance" style={{ color: 'var(--emerald-accent)' }}>Al día</span>
                      ) : null}
                    </span>
                  </div>

                  <div className="members-app-desk__actions">
                    <button type="button" className="members-app-desk__action-btn" onClick={() => onOpenProfile?.(selected.memberId)}>
                      <Pencil size={14} /> Ficha
                    </button>
                    {canCollect ? (
                      <button type="button" className="members-app-desk__action-btn is-collect" onClick={() => openCollect(selected, null)}>
                        <Check size={14} /> Cobrar
                      </button>
                    ) : null}
                    <button type="button" className="members-app-desk__action-btn" disabled={pdfBusy || isDuesExemptMember(selected)} onClick={() => handleDebtPdf(selected)}>
                      <FileDown size={14} /> Deuda
                    </button>
                    <button type="button" className="members-app-desk__action-btn" onClick={() => setCardMember(selected)}>
                      <CreditCard size={14} /> Tarjeta
                    </button>
                    <button type="button" className="members-app-desk__action-btn" onClick={() => openCredentials(selected)}>
                      <KeyRound size={14} /> Acceso
                    </button>
                    {wa ? (
                      <a className="members-app-desk__action-btn" href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer">
                        <WhatsAppIcon size={14} /> WhatsApp
                      </a>
                    ) : null}
                    {typeof onSendMessage === 'function' ? (
                      <button type="button" className="members-app-desk__action-btn" onClick={() => openMessage(selected)}>
                        <MessageSquare size={14} /> Mensaje
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className="members-app-desk__tabs" role="tablist" aria-label="Interacción del socio">
                  {DETAIL_TABS.map((tab) => {
                    const Icon = tab.icon;
                    const active = detailTab === tab.id;
                    const count = tabCounts[tab.id] || 0;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={`members-app-desk__tab${active ? ' is-active' : ''}`}
                        onClick={() => setDetailTab(tab.id)}
                      >
                        <Icon size={14} aria-hidden="true" />
                        <span>{tab.label}</span>
                        <em>{count}</em>
                      </button>
                    );
                  })}
                </div>

                <div className="members-app-desk__panel" role="tabpanel">
                  {detailTab === 'pagos' && (
                    payments.length === 0 ? (
                      <EmptyBlock text="Sin pagos registrados en la ficha." />
                    ) : (
                      payments.map((p) => (
                        <div key={p.id || `${p.date}-${p.amount}-${p.concept || ''}`} className="mp-list-row">
                          <span className="mp-list-when">{formatPaymentWhen(p)}</span>
                          <span className="mp-list-main">
                            {p.concept || `Cobro · ${duesMethodLabel(p.method, p.bankName)}`}
                            {p.status === 'void' ? (
                              <div className="mp-list-sub">Anulado{p.voidedBy ? ` · ${p.voidedBy}` : ''}</div>
                            ) : null}
                            {p.imputations?.length ? (
                              <div className="mp-list-sub">
                                {p.imputations.map((row) => (
                                  `${imputationPeriodLabel(row.dueOn)}: cuota ${formatCurrency(row.capital)}`
                                  + (row.surcharge > 0 ? ` · recargo ${formatCurrency(row.surcharge)}` : '')
                                )).join(' · ')}
                              </div>
                            ) : null}
                          </span>
                          <strong className="mp-list-amount" style={p.status === 'void' ? { textDecoration: 'line-through', opacity: 0.6 } : undefined}>
                            {formatCurrency(p.amount)}
                          </strong>
                        </div>
                      ))
                    )
                  )}

                  {detailTab === 'reservas' && (
                    bookings.length === 0 ? (
                      <EmptyBlock text="Sin reservas registradas." />
                    ) : (
                      bookings.map((r) => (
                        <div key={r.id} className="mp-list-row">
                          <span className="mp-list-when">{formatShortDate(r.date)} {r.time || ''}</span>
                          <span className="mp-list-main">
                            <strong>{r.facilityName || r.facility || 'Instalación'}</strong>
                            {r.guestNames ? <div className="mp-list-sub">Invitados: {r.guestNames}</div> : null}
                            {r.amount != null || r.totalPrice != null || r.price != null ? (
                              <div className="mp-list-sub">
                                Monto: {formatCurrency(r.amount ?? r.totalPrice ?? r.price)}
                                {r.depositPaid || r.depositAmount
                                  ? ` · Seña ${formatCurrency(r.depositPaid || r.depositAmount)}`
                                  : ''}
                              </div>
                            ) : null}
                          </span>
                          <span className={r.status === 'confirmed' ? 'tone-ok' : 'tone-warn'}>
                            {r.status === 'confirmed' ? 'Confirmada' : titleCase(r.status)}
                          </span>
                        </div>
                      ))
                    )
                  )}

                  {detailTab === 'ingresos' && (
                    entries.length === 0 ? (
                      <EmptyBlock text="Sin ingresos por QR / portería." />
                    ) : (
                      entries.map((e) => (
                        <div key={e.id} className="mp-list-row">
                          <span className="mp-list-when">{formatShortDate(e.date)} {e.time || ''}</span>
                          <span className="mp-list-main muted">{e.notes || e.role || e.gate || 'Ingreso'}</span>
                          <strong className={e.status === 'granted' ? 'tone-ok' : 'tone-danger'}>
                            {e.status === 'granted' ? 'Ingreso OK' : titleCase(e.status || 'Denegado')}
                          </strong>
                        </div>
                      ))
                    )
                  )}

                  {detailTab === 'mensajes' && (
                    memberMessages.length === 0 ? (
                      <EmptyBlock text="Sin mensajes vinculados." />
                    ) : (
                      memberMessages.map((m) => (
                        <div
                          key={m.id}
                          className={`mp-claim-row${activeRequestId && String(m.id) === String(activeRequestId) ? ' is-request' : ''}`}
                        >
                          <div className="mp-claim-top">
                            <strong>{m.subject}</strong>
                            <span>{formatShortDate(m.date || (m.createdAt || '').slice(0, 10))}</span>
                          </div>
                          <div className="mp-list-sub">
                            De: {m.sender || m.senderId} → {m.recipientId === selected.memberId ? 'Este socio' : m.recipientId}
                            {m.meta?.paymentRequest ? ' · Solicitud de pago' : ''}
                          </div>
                          <div className="mp-claim-body">{m.content}</div>
                          <RequestAttachment attachment={m.meta?.attachment} />
                        </div>
                      ))
                    )
                  )}

                  {detailTab === 'reclamos' && (
                    memberClaims.length === 0 ? (
                      <EmptyBlock text="Sin reclamos asociados." />
                    ) : (
                      memberClaims.map((c) => (
                        <div key={c.id} className="mp-claim-row">
                          <div className="mp-claim-top">
                            <strong>{c.title}</strong>
                            <span>{formatShortDate(c.date)}</span>
                          </div>
                          <div className="mp-claim-body">{c.description || c.detail}</div>
                          <div className="mp-claim-status">Estado: {titleCase(c.status)}</div>
                        </div>
                      ))
                    )
                  )}

                  {detailTab === 'cuenta' && (
                    movements.length === 0 ? (
                      <EmptyBlock text="Sin otros movimientos de cuenta (alquileres, cargos, etc.)." />
                    ) : (
                      movements.map((e) => {
                        const amount = (e.lines || []).find((l) => l.type === 'debit')?.amount
                          ?? (e.lines || []).find((l) => l.type === 'credit')?.amount;
                        return (
                          <div key={e.id} className="mp-list-row">
                            <span className="mp-list-when">{formatShortDate(e.date)}</span>
                            <span className="mp-list-main">{e.description || e.memo || 'Movimiento'}</span>
                            <strong className="mp-list-amount">
                              {amount != null ? formatCurrency(amount) : '—'}
                            </strong>
                          </div>
                        );
                      })
                    )
                  )}
                </div>
              </>
          )}
        </article>
      )}
      </>
      )}

      {collectMember ? (
        <CollectDuesModal
          member={collectMember}
          members={members}
          formatCurrency={formatCurrency}
          onClose={closeCollect}
          onConfirm={handleConfirmCollect}
          paymentPlans={paymentPlans}
          paymentTolerance={paymentTolerance}
          initialMethod={collectRequest ? appPaymentRequestCollectMethod(collectRequest) : null}
          initialBankId={collectRequest ? appPaymentRequestBankId(collectRequest) : null}
          seedReceipt={collectRequest ? appPaymentRequestReceipt(collectRequest) : null}
          seedRequestAmount={collectRequest
            ? (parseAppPaymentAmountLabel(appPaymentRequestAmountLabel(collectRequest))
              ?? collectRequest?.meta?.amount
              ?? null)
            : null}
          sourceNotice={(() => {
            if (!collectRequest) return '';
            const period = appPaymentRequestPeriodDisplay(collectRequest, collectMember);
            return [
              `Solicitud de pago desde la app · ${appPaymentRequestMethodLabel(collectRequest)}`,
              appPaymentRequestAmountLabel(collectRequest) || '',
              period.periodLabel ? `Período ${period.periodLabel}` : '',
              period.periodDueLabel ? `vence ${period.periodDueLabel}` : '',
            ].filter(Boolean).join(' · ');
          })()}
          seedPeriodDueOns={
            collectRequest
              ? (appPaymentRequestPeriodDisplay(collectRequest, collectMember).periodDueOns || null)
              : null
          }
        />
      ) : null}

      {cardMember ? (
        <ModalDialog
          onClose={() => setCardMember(null)}
          labelledBy="members-app-card-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '90%',
            maxWidth: 460,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.75rem' }}>
            <h4 id="members-app-card-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
              Tarjeta virtual
            </h4>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCardMember(null)} aria-label="Cerrar">
              <X size={14} />
            </button>
          </div>
          <VirtualCard member={cardMember} />
        </ModalDialog>
      ) : null}

      <MemberCredentialsModal
        key={credsTarget ? `creds-app-${credsTarget.memberId}` : 'creds-app-closed'}
        open={Boolean(credsTarget)}
        member={credsTarget}
        busy={credsBusy}
        sending={credsSending}
        error={credsError}
        notice={credsNotice}
        result={credsResult}
        onClose={() => {
          setCredsTarget(null);
          setCredsResult(null);
          setCredsError('');
          setCredsNotice('');
        }}
        onGenerate={handleCredentialsGenerate}
        onSendEmail={handleSendCredentialsEmail}
        onSendWhatsApp={handleSendCredentialsWhatsApp}
      />

      {msgTarget ? (
        <ModalDialog
          onClose={msgBusy ? undefined : () => setMsgTarget(null)}
          labelledBy="members-app-msg-title"
          contentStyle={{
            width: 'min(92vw, 480px)',
            padding: '1.25rem',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.85rem' }}>
            <div>
              <h4 id="members-app-msg-title" className="serif-font" style={{ margin: 0, color: 'var(--text-gold)' }}>
                Mensaje al portal
              </h4>
              <p className="ops-muted" style={{ margin: '0.35rem 0 0' }}>
                {msgTarget.name} · Nº {msgTarget.memberId}
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMsgTarget(null)} disabled={msgBusy} aria-label="Cerrar">
              <X size={14} />
            </button>
          </div>
          <label className="form-label" htmlFor="members-app-msg-subject">Asunto</label>
          <input id="members-app-msg-subject" className="form-input" value={msgSubject} onChange={(e) => setMsgSubject(e.target.value)} disabled={msgBusy} />
          <label className="form-label" htmlFor="members-app-msg-body" style={{ marginTop: '0.75rem' }}>Mensaje</label>
          <textarea id="members-app-msg-body" className="form-input" rows={5} value={msgBody} onChange={(e) => setMsgBody(e.target.value)} disabled={msgBusy} />
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={() => setMsgTarget(null)} disabled={msgBusy}>Cancelar</button>
            <button type="button" className="btn btn-primary" onClick={sendQuickMessage} disabled={msgBusy}>
              {msgBusy ? 'Enviando…' : 'Enviar MD'}
            </button>
          </div>
        </ModalDialog>
      ) : null}
    </section>
  );
}
