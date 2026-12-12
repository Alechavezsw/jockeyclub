import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSedeWeather } from '../hooks/useSedeWeather';
import VirtualCard from '../components/VirtualCard';
import MemberFacilitiesBooking from '../components/MemberFacilitiesBooking';
import ModalDialog from '../components/ModalDialog';
import { SilksBand } from '../components/brand/JockeyBrand';
import { FACILITIES } from '../domain/reservations/facilities';
import { getFacilityLiveStatus } from '../domain/reservations/availability';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { useMemberDataRevision } from '../hooks/useMemberDataRevision';
import { findTier } from '../domain/members/tiers';
import { isColoniaGuestMember, isPoolGuestMember, quotaHeadline } from '../domain/members/dues';
import { duesMonthsPhrase } from '../domain/members/duesImputations';
import { duesMonthBreakdown } from '../domain/accounting/appMonthlyDebts';
import {
  familyPrincipalOf,
  householdMemberAsAdherent,
  isFamilyDependent,
  memberMayOperateAccount,
  memberNumberOf,
  uniqueFamilyMembers,
} from '../domain/members/households';
import { dedupeMessages } from '../domain/messaging/messages';
import {
  membershipCaption,
  prettyMembershipName,
  yearsOnClub,
} from '../domain/members/membership';
import { upcomingMemberReservations } from '../domain/reservations/memberBookings';
import { reservationOpenBalance } from '../domain/reservations/bookingRules';
import MemberReservationCard from '../components/MemberReservationCard';
import FiestasPromoCard from '../components/fiestas/FiestasPromoCard';
import { todayISODateAR } from '../lib/arDate';
import { repos } from '../data/bootstrap';
import { publishMemberDataChange } from '../data/memberDataEvents';
import { DISCIPLINE_COLORS, resolveDiscipline } from '../domain/sports/disciplines';
import {
  Calendar, CreditCard, MapPin, ShieldAlert,
  ArrowRight, Mail, Users, Send, MessageSquare, CheckCircle2,
  Clock, Info, ChevronRight, ChevronLeft, X, Sparkles, Radio, Bell,
  Activity, Trophy, Wind, Loader2
} from 'lucide-react';

function duesAvailabilityNotice(monthsLabel, dueDay) {
  const phrase = String(monthsLabel || '').trim();
  const named = phrase ? phrase.charAt(0).toLowerCase() + phrase.slice(1) : '';
  const several = / y |,/.test(named);
  if (!named) return `Ya está disponible la cuota del mes y vence el ${dueDay}.`;
  if (several) return `Ya están disponibles las cuotas de ${named} y vencen el ${dueDay}.`;
  return `Ya está disponible la cuota de ${named} y vence el ${dueDay}.`;
}

const COMMS_PAGE_SIZE = 5;

function scrollToId(id) {
  if (typeof document === 'undefined') return;
  window.setTimeout(() => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, 40);
}

function memberSportCards(member) {
  const labels = [
    ...(Array.isArray(member?.disciplines) ? member.disciplines : []),
    ...(Array.isArray(member?.preferredSports) ? member.preferredSports : []),
  ]
    .map((label) => String(label || '').trim())
    .filter(Boolean);
  const unique = [];
  const seen = new Set();
  for (const label of labels) {
    const key = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(label);
  }
  return unique.map((label, index) => {
    const match = resolveDiscipline(label);
    const color = match?.color || DISCIPLINE_COLORS[index % DISCIPLINE_COLORS.length];
    return {
      name: match?.name || label,
      color,
      bg: `${color}14`,
      detail: match?.coachRole || 'Disciplina del club',
    };
  });
}

export default function DashboardView({ 
  member, 
  reservations, 
  cancelReservation,
  addReservation,
  setReservations,
  setCurrentView, 
  latestNews,
  claims = [],
  setClaims,
  messages = [],
  setMessages,
  isZondaActive,
  surveys = [],
  setSurveys,
  waitlist = [],
  setWaitlist,
  facilityCatalog = null,
  user = null,
  sendMessage,
  membersCanViewCurrentAccounts = true,
}) {
  const navigate = useNavigate();
  const [showNewClaimForm, setShowNewClaimForm] = useState(false);
  const [claimType, setClaimType] = useState('Mantenimiento');
  const [claimTitle, setClaimTitle] = useState('');
  const [claimDesc, setClaimDesc] = useState('');
  const [claimSuccess, setClaimSuccess] = useState(false);
  const [selectedAdherent, setSelectedAdherent] = useState(null);
  const [selectedOptions, setSelectedOptions] = useState({});
  const [hoveredSegments, setHoveredSegments] = useState({});
  const [householdRows, setHouseholdRows] = useState([]);
  const [householdReady, setHouseholdReady] = useState(false);
  const [commsPage, setCommsPage] = useState(0);

  const liveSnapshot = useMemo(() => {
    const highlightIds = ['salon_anhelo', 'salon_bustos', 'salon_maurin', 'salon_refugio', 'espacio_verde'];
    return highlightIds
      .map((id) => FACILITIES.find((f) => f.id === id))
      .filter(Boolean)
      .map((fac) => ({
        fac,
        live: getFacilityLiveStatus(fac, { reservations, isZondaActive }),
      }));
  }, [reservations, isZondaActive]);
  const { weather, status: weatherStatus } = useSedeWeather({ isZondaActive });
  const {
    summary: duesStanding,
    lateLabel: duesLateLabel,
    behind: duesBehind,
    pending: duesPending,
    error: duesError,
    member: duesMember,
  } = useMemberDuesStanding(member);
  const profile = duesMember || member;
  const memberRevision = useMemberDataRevision(member);
  const householdPrincipal = familyPrincipalOf(profile) || memberNumberOf(profile);

  useEffect(() => {
    const principal = householdPrincipal;
    if (!principal || typeof repos.listHouseholdByPrincipal !== 'function') {
      setHouseholdRows([]);
      setHouseholdReady(true);
      return undefined;
    }
    let cancelled = false;
    setHouseholdReady(false);
    (async () => {
      try {
        const rows = await repos.listHouseholdByPrincipal(principal);
        if (!cancelled) {
          const freshRows = Array.isArray(rows) ? rows : [];
          setHouseholdRows(freshRows);
          setSelectedAdherent(selected => selected
            ? freshRows.find(row => memberNumberOf(row) === memberNumberOf(selected)) || null
            : null);
        }
      } catch {
        if (!cancelled) setHouseholdRows([]);
      } finally {
        if (!cancelled) setHouseholdReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [householdPrincipal, profile?.memberId, profile?.updatedAt, memberRevision]);

  const familyRows = useMemo(() => {
    if (!householdReady || !householdRows.length) return [];
    const principal = familyPrincipalOf(profile) || memberNumberOf(profile);
    const titular = householdRows.find((row) => memberNumberOf(row) === principal)
      || householdRows.find((row) => !isFamilyDependent(row))
      || profile;
    const titularId = memberNumberOf(titular);
    const dependents = householdRows.filter((row) => memberNumberOf(row) !== titularId);
    return uniqueFamilyMembers([
      householdMemberAsAdherent(titular, 'Titular'),
      ...dependents.map((row) => householdMemberAsAdherent(row)),
    ]);
  }, [householdReady, householdRows, profile]);

  const memberMessages = useMemo(() => {
    const mid = member?.memberId;
    if (!mid) return [];
    const raw = (messages || []).filter((msg) => (
      msg.recipientId === mid || msg.recipientId === 'all'
    ));
    return dedupeMessages(raw).messages;
  }, [messages, member?.memberId]);

  if (!member?.memberId) {
    return (
      <div className="fade-in glass-card" style={{ padding: '1.5rem', textAlign: 'center' }}>
        <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
          Todavía no pudimos cargar tu ficha de socio. Recargá en unos segundos.
        </p>
      </div>
    );
  }

  const handleCastVote = (surveyId) => {
    const selectedOptId = selectedOptions[surveyId];
    if (!selectedOptId) return;
    const updatedSurveys = surveys.map((s) => {
      if (s.id !== surveyId) return s;
      const votedBy = Array.isArray(s.votedBy) ? s.votedBy : [];
      if (votedBy.includes(member.memberId)) return s;
      return {
        ...s,
        votedBy: [...votedBy, member.memberId],
        options: (s.options || []).map((opt) =>
          String(opt.id) === String(selectedOptId)
            ? { ...opt, votes: (Number(opt.votes) || 0) + 1 }
            : opt
        ),
      };
    });
    setSurveys(updatedSurveys);
  };

  const upcomingBookings = upcomingMemberReservations(
    reservations,
    member.memberId,
    todayISODateAR(),
  );
  const upcomingReservationsCount = upcomingBookings.length;
  const unreadMessagesCount = memberMessages.filter((msg) => !msg.isRead).length;
  const commsPageCount = Math.max(1, Math.ceil(memberMessages.length / COMMS_PAGE_SIZE));
  const safeCommsPage = Math.min(commsPage, commsPageCount - 1);
  const pagedMessages = memberMessages.slice(
    safeCommsPage * COMMS_PAGE_SIZE,
    safeCommsPage * COMMS_PAGE_SIZE + COMMS_PAGE_SIZE,
  );
  const memberClaims = claims.filter(clm => clm.memberId === member.memberId);
  const weatherSub = weather
    ? `${weather.pill?.label || 'Clima'} · ${weather.summary}`
    : weatherStatus === 'error'
      ? (isZondaActive ? 'Zonda declarado · outdoor suspendido' : 'Clima no disponible · reintentá más tarde')
      : (isZondaActive ? 'Zonda declarado · outdoor suspendido' : 'Consultando clima de la sede…');
  const openClaimForm = () => {
    setShowNewClaimForm(true);
    setClaimSuccess(false);
    scrollToId('db-claims');
  };
  const openWeatherPanel = () => {
    scrollToId('db-weather');
  };

  const formatCurrency = (amount) => {
    return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0 }).format(amount);
  };
  const quota = quotaHeadline(profile);
  const poolGuest = isPoolGuestMember(profile);
  const coloniaGuest = isColoniaGuestMember(profile);
  const activityGuest = poolGuest || coloniaGuest;
  const canOperateAccount = memberMayOperateAccount(profile);
  const sportCards = memberSportCards(profile);
  const duesPayable = duesStanding?.nextAmount != null
    ? Math.max(0, Number(duesStanding.nextAmount) || 0)
    : Number(duesStanding?.outstanding) || 0;
  const accountBalance = Number(profile?.outstandingBalance) || 0;
  const showAccountBalance = !activityGuest && !duesPending && membersCanViewCurrentAccounts
    && Math.abs(accountBalance - duesPayable) > 0.01;
  const duesDueDay = duesStanding?.dueDay || 10;
  const duesMonthsLabel = duesMonthsPhrase(
    (duesStanding?.debtMonths || []).map((row) => row.dueOn),
  );
  const duesBreakdown = duesMonthBreakdown(duesStanding?.debtMonths, formatCurrency).join('. ');
  const duesValue = coloniaGuest
    ? 'Colonia'
    : poolGuest
    ? 'Pileta'
    : duesError
    ? 'No disponible'
    : duesPending
    ? 'Consultando…'
    : !duesBehind
      ? 'Al día'
      : !membersCanViewCurrentAccounts
        ? 'En administración'
        : !quota.billing && quota.kind !== 'debt'
          ? quota.title
          : duesPayable > 0 ? formatCurrency(duesPayable) : 'Sin cuota abierta';
  const duesSub = activityGuest
    ? (quota.hint || (coloniaGuest
      ? 'No socio de colonia · sin cuota social'
      : 'No socio de pileta · sin cuota social'))
    : duesError
    ? 'No se pudo actualizar la cuenta'
    : duesPending
    ? 'Confirmando vencimientos'
    : !duesBehind
      ? (quota.hint || 'Sin deuda de cuota')
      : !membersCanViewCurrentAccounts
        ? 'Consultá el detalle en administración'
        : [
          duesMonthsLabel || (duesPayable > 0 ? duesLateLabel : 'Saldo pendiente de asignar a meses'),
          Number(duesStanding?.surcharge) > 0
            ? `capital ${formatCurrency(duesStanding.quota || 0)} + recargo ${formatCurrency(duesStanding.surcharge)}`
            : null,
          duesPayable > 0 ? 'Ver pagos' : 'Ver cuenta',
        ].filter(Boolean).join(' · ');
  const upcomingWithBalance = upcomingBookings.filter((res) => reservationOpenBalance(res) > 0).length;
  const upcomingTurnsSub = upcomingReservationsCount === 0
    ? 'Sin turnos a futuro'
    : upcomingWithBalance > 0
      ? (upcomingWithBalance === 1
        ? 'Confirmar pago del turno'
        : `${upcomingWithBalance} con saldo por pagar`)
      : (upcomingReservationsCount === 1 ? 'Turno confirmado' : 'Turnos desde hoy');
  const openUpcomingTurns = () => {
    navigate('/reservas#mfb-mis-reservas');
  };
  const tierRow = findTier(profile.tier);
  const membershipLabel = prettyMembershipName(tierRow?.name || profile.tier);
  const membershipYears = yearsOnClub(profile);
  const membershipSub = membershipCaption(profile);
  const heroNameParts = String(profile.name || member.name || '')
    .trim()
    .split(/\s+/)
    .filter((part) => part && !part.includes('@'))
    .map((part) => part.charAt(0).toLocaleUpperCase('es-AR') + part.slice(1));

  const handleMarkAsRead = (msgId) => {
    setMessages(prev => prev.map(msg => msg.id === msgId ? { ...msg, isRead: true } : msg));
  };

  const handleCreateClaim = (e) => {
    e.preventDefault();
    if (!claimTitle.trim() || !claimDesc.trim()) return;
    const newClaim = {
      id: Date.now(),
      date: new Date().toISOString().split('T')[0],
      memberName: member.name,
      memberId: member.memberId,
      type: claimType,
      title: claimTitle.trim(),
      description: claimDesc.trim(),
      status: 'pending',
      assignedStaff: '',
      response: ''
    };
    setClaims([newClaim, ...claims]);
    setClaimTitle('');
    setClaimDesc('');
    setClaimSuccess(true);
    setTimeout(() => { setClaimSuccess(false); setShowNewClaimForm(false); }, 2000);
  };

  const membershipHue = tierRow?.color || '#096755';

  return (
    <div className="fade-in">
      <style>{`
        /* ---- DASHBOARD PREMIUM STYLES ---- */
        .db-hero {
          position: relative;
          border-radius: 20px;
          overflow: visible;
          margin-bottom: 2rem;
          background: linear-gradient(135deg, var(--hero-grad-a) 0%, var(--hero-grad-b) 100%);
          border: 1px solid var(--border-glass);
          box-shadow: var(--shadow-premium), inset 0 1px 0 rgba(255,255,255,0.05);
        }
        .db-hero-bg {
          position: absolute;
          inset: 0;
          border-radius: inherit;
          overflow: hidden;
          background: 
            radial-gradient(ellipse 60% 50% at 80% 50%, ${membershipHue}26 0%, transparent 70%),
            radial-gradient(ellipse 40% 60% at 10% 80%, rgba(16,185,129,0.06) 0%, transparent 60%);
          pointer-events: none;
        }
        .db-hero-content {
          position: relative;
          z-index: 2;
          padding: 2.5rem;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 2rem;
          flex-wrap: wrap;
        }
        .db-hero-left { display: flex; flex-direction: column; gap: 1rem; }
        .db-hero-greeting {
          font-size: 0.85rem;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.2em;
          color: var(--text-muted);
        }
        .db-hero-silks { position: absolute; top: 0; left: 0; right: 0; }
        .db-hero-name {
          font-family: 'Playfair Display', serif;
          font-size: 2.5rem;
          font-weight: 700;
          line-height: 1.1;
          background: linear-gradient(135deg, var(--text-strong) 0%, var(--text-secondary) 100%);
          -webkit-background-clip: text;
          -webkit-text-fill-color: transparent;
          background-clip: text;
        }
        .db-hero-badge {
          display: inline-flex;
          align-items: center;
          gap: 0.5rem;
          padding: 0.4rem 1rem;
          border-radius: 30px;
          font-size: 0.8rem;
          font-weight: 700;
          letter-spacing: 0.05em;
          width: fit-content;
          border: 1px solid ${membershipHue}66;
          background: ${membershipHue}22;
          color: ${membershipHue};
        }
        .db-hero-stats {
          display: flex;
          gap: 2rem;
          margin-top: 0.5rem;
        }
        .db-hero-stat { display: flex; flex-direction: column; gap: 0.15rem; }
        .db-hero-stat-val {
          font-size: 1.75rem;
          font-weight: 800;
          color: var(--text-strong);
          line-height: 1;
        }
        .db-hero-stat-lbl {
          font-size: 0.7rem;
          text-transform: uppercase;
          letter-spacing: 0.08em;
          color: var(--text-muted);
        }
        .db-hero-card-wrapper {
          flex: 1 1 280px;
          min-width: 0;
          width: 100%;
          max-width: 360px;
          display: flex;
          justify-content: center;
        }
        .db-hero-card-wrapper .vc-wrap {
          margin-bottom: 0 !important;
          width: 100%;
        }
        @media (max-width: 720px) {
          .db-hero {
            margin-bottom: 1rem;
          }
          .db-hero-content {
            padding: 1.15rem 0.95rem 1.1rem;
            flex-direction: column;
            align-items: stretch;
            gap: 0.9rem;
          }
          .db-hero-card-wrapper {
            order: -1;
            max-width: 100%;
            flex-basis: 100%;
          }
          .db-hero-greeting {
            letter-spacing: 0.08em;
            font-size: 0.68rem;
          }
          .db-hero-name {
            font-size: 1.55rem;
          }
          .db-hero-stats {
            gap: 0.85rem 1.1rem;
            flex-wrap: wrap;
            margin-top: 0;
          }
          .db-hero-stat-val {
            font-size: 1.25rem;
          }
          .db-quick-bar {
            grid-template-columns: 1fr 1fr;
            gap: 0.55rem;
            margin-bottom: 1rem;
          }
          .db-quick-btn.is-reservas,
          .db-quick-btn.is-news {
            display: none;
          }
          .db-quick-btn {
            min-height: 64px;
            padding: 0.7rem 0.75rem;
            gap: 0.6rem;
          }
          .db-quick-btn-sub,
          .db-quick-btn-go {
            display: none;
          }
          .db-quick-btn-icon {
            width: 36px;
            height: 36px;
            border-radius: 11px;
          }
          .db-quick-btn-label {
            font-size: 0.98rem;
          }
        }

        /* Quick Actions Bar */
        .db-quick-bar {
          display: grid;
          grid-template-columns: 1.2fr 1fr 1fr 1.15fr;
          gap: 0.75rem;
          margin-bottom: 1.75rem;
        }
        .db-quick-btn {
          position: relative;
          display: flex;
          align-items: center;
          gap: 0.85rem;
          min-height: 92px;
          padding: 1rem 1.05rem;
          border-radius: 18px;
          background:
            linear-gradient(145deg, rgba(255,255,255,0.05), rgba(255,255,255,0.01)),
            var(--surface-soft);
          border: 1px solid color-mix(in srgb, var(--primary-gold) 18%, var(--border-glass));
          cursor: pointer;
          text-align: left;
          font: inherit;
          color: inherit;
          overflow: hidden;
          transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease, background 0.2s ease;
        }
        .db-quick-btn::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0.7rem;
          bottom: 0.7rem;
          width: 3px;
          border-radius: 999px;
          background: color-mix(in srgb, var(--primary-gold) 55%, transparent);
        }
        .db-quick-btn.is-news::before { background: color-mix(in srgb, var(--emerald-accent) 70%, transparent); }
        .db-quick-btn.is-claim::before { background: color-mix(in srgb, var(--primary-gold) 70%, #cfa13a); }
        .db-quick-btn.is-clima::before { background: color-mix(in srgb, #38bdf8 70%, transparent); }
        .db-quick-btn.is-clima.is-warn::before { background: #f59e0b; }
        .db-quick-btn.is-clima.is-danger::before { background: #ef4444; }
        .db-quick-btn:hover:not(:disabled):not(.is-static) {
          border-color: color-mix(in srgb, var(--primary-gold) 45%, var(--border-glass));
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
          transform: translateY(-1px);
        }
        .db-quick-btn:disabled {
          opacity: 0.45;
          cursor: not-allowed;
        }
        .db-quick-btn.is-static {
          cursor: default;
        }
        .db-quick-btn-icon {
          width: 46px;
          height: 46px;
          border-radius: 14px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .db-quick-btn-copy {
          display: flex;
          flex-direction: column;
          gap: 0.22rem;
          min-width: 0;
          flex: 1;
        }
        .db-quick-btn-label {
          font-family: 'Playfair Display', Georgia, serif;
          font-size: 1.05rem;
          font-weight: 600;
          color: var(--text-primary);
          line-height: 1.15;
        }
        .db-quick-btn-sub {
          font-size: 0.76rem;
          color: var(--text-muted);
          line-height: 1.35;
        }
        .db-quick-btn-go {
          color: var(--primary-gold);
          opacity: 0.75;
          flex-shrink: 0;
        }
        .db-quick-btn.is-clima.is-ok .db-quick-btn-icon {
          background: rgba(56, 189, 248, 0.12);
          color: #38bdf8;
        }
        .db-quick-btn.is-clima.is-warn .db-quick-btn-icon {
          background: rgba(245, 158, 11, 0.14);
          color: #f59e0b;
        }
        .db-quick-btn.is-clima.is-danger .db-quick-btn-icon {
          background: rgba(239, 68, 68, 0.16);
          color: #ef4444;
        }

        /* Content Grid */
        .db-grid {
          display: grid;
          grid-template-columns: minmax(280px, 0.95fr) minmax(0, 1.45fr);
          gap: 1.15rem;
          align-items: start;
        }
        @media (max-width: 1100px) {
          .db-grid { grid-template-columns: minmax(0, 1fr); }
          .db-quick-bar { grid-template-columns: repeat(2, 1fr); }
        }

        /* Cards premium */
        .db-card {
          background: var(--surface-card);
          border: 1px solid var(--border-glass);
          border-radius: 18px 8px 16px 10px;
          padding: 1.25rem 1.3rem 1.15rem;
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
          backdrop-filter: blur(10px);
          transition: border-color 0.2s ease;
        }
        .db-card:hover { border-color: var(--border-glass-hover); }
        .db-card-title {
          display: flex;
          align-items: center;
          gap: 0.6rem;
          font-family: 'Playfair Display', serif;
          font-size: 1.15rem;
          color: var(--text-primary);
          font-weight: 600;
        }
        .db-card-title-icon {
          width: 34px;
          height: 34px;
          border-radius: 10px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        /* Stat widgets */
        .db-stat-row {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 0.75rem;
          margin-bottom: 1.25rem;
        }
        @media (max-width: 900px) {
          .db-stat-row { grid-template-columns: 1fr 1fr; }
        }
        @media (max-width: 520px) {
          .db-stat-row {
            grid-template-columns: none;
            grid-auto-flow: column;
            grid-auto-columns: minmax(10.5rem, 78%);
            overflow-x: auto;
            scroll-snap-type: x mandatory;
            margin-bottom: 1rem;
            padding-bottom: 0.15rem;
          }
          .db-stat-card {
            scroll-snap-align: start;
            min-height: 0;
          }
        }
        .db-stat-card {
          background: var(--surface-card);
          border: 1px solid var(--border-glass);
          border-radius: 12px;
          padding: 0.95rem 1rem 1rem;
          display: flex;
          flex-direction: column;
          gap: 0.45rem;
          min-height: 7.25rem;
          box-shadow: var(--shadow-premium);
        }
        .db-stat-card.is-ok { border-color: rgba(var(--emerald-accent-rgb), 0.32); }
        .db-stat-card.is-late { border-color: rgba(var(--primary-gold-rgb), 0.38); }
        .db-stat-head {
          display: flex;
          align-items: center;
          gap: 0.5rem;
        }
        .db-stat-ico {
          width: 28px;
          height: 28px;
          border-radius: 8px;
          display: grid;
          place-items: center;
          flex-shrink: 0;
          background: rgba(var(--emerald-accent-rgb), 0.12);
          color: var(--emerald-accent);
        }
        .db-stat-card.is-late .db-stat-ico {
          background: rgba(var(--primary-gold-rgb), 0.12);
          color: var(--primary-gold);
        }
        .db-stat-card.is-membership .db-stat-ico {
          background: rgba(var(--emerald-accent-rgb), 0.1);
          color: var(--emerald-accent);
        }
        .db-stat-label {
          font-size: 0.68rem;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          color: var(--text-muted);
          font-weight: 650;
        }
        .db-stat-value {
          font-size: 1.2rem;
          font-weight: 700;
          line-height: 1.2;
          letter-spacing: -0.02em;
          color: var(--text-primary);
        }
        .db-stat-card.is-ok .db-stat-value { color: var(--emerald-accent); }
        .db-stat-card.is-late .db-stat-value { color: var(--primary-gold); }
        .db-stat-value.is-text { font-size: 1.02rem; font-weight: 650; }
        .db-stat-sub { font-size: 0.74rem; color: var(--text-secondary); }

        /* Sport cards */
        .db-sport-grid {
          display: grid;
          grid-template-columns: 1.2fr 1fr 0.9fr;
          gap: 0.75rem;
        }
        @media (max-width: 900px) {
          .db-sport-grid { grid-template-columns: 1fr 1fr; }
        }
        @media (max-width: 520px) {
          .db-sport-grid { grid-template-columns: 1fr; }
        }
        .db-sport-card {
          border-radius: 14px;
          padding: 1rem;
          border: 1px solid rgba(255,255,255,0.05);
          display: flex;
          flex-direction: column;
          gap: 0.6rem;
          transition: background-color 0.2s ease, border-color 0.2s ease;
          transform: none;
          border-color: rgba(255,255,255,0.1);
        }
        .db-sport-name { font-size: 0.95rem; font-weight: 700; color: var(--text-strong); }
        .db-sport-sub { font-size: 0.7rem; color: var(--text-muted); }
        .db-sport-progress-track {
          height: 4px;
          background: rgba(255,255,255,0.06);
          border-radius: 2px;
          overflow: hidden;
        }
        .db-sport-progress-bar {
          height: 100%;
          border-radius: 2px;
          transition: width 1s ease-out;
        }
        .db-sport-pill {
          display: inline-block;
          font-size: 0.68rem;
          font-weight: 700;
          padding: 0.15rem 0.5rem;
          border-radius: 10px;
          width: fit-content;
        }

        /* Messages */
        .db-msg-item {
          padding: 0.85rem 1rem;
          border-radius: 12px;
          border: 1px solid var(--border-glass);
          cursor: pointer;
          transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
          background: var(--surface-softer);
        }
        .db-msg-item.unread {
          border-left: 3px solid var(--primary-gold);
          background: rgba(var(--primary-gold-rgb),0.03);
        }
        .db-msg-item:hover { background: rgba(255,255,255,0.025); border-color: var(--border-glass-hover); }

        /* Reservations */
        .db-res-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: 0.85rem 1rem;
          border-radius: 12px;
          background: var(--surface-soft);
          border: 1px solid var(--border-glass);
          transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
          gap: 1rem;
          flex-wrap: wrap;
        }
        .db-res-item:hover { background: rgba(255,255,255,0.035); border-color: var(--border-glass-hover); }

        /* Claim items */
        .db-claim-item {
          padding: 1rem;
          border-radius: 12px;
          background: var(--surface-softer);
          border: 1px solid var(--border-glass);
          display: flex;
          flex-direction: column;
          gap: 0.5rem;
          transition: border-color 0.2s ease;
        }
        .db-claim-item:hover { border-color: var(--border-glass-hover); }

        /* News cards */
        .db-news-item {
          border-radius: 12px;
          overflow: hidden;
          border: 1px solid var(--border-glass);
          cursor: pointer;
          transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
          background: var(--surface-softer);
          display: grid;
          grid-template-columns: 80px 1fr;
        }
        .db-news-item:hover { border-color: var(--primary-gold); transform: none; box-shadow: none; }
        .db-news-thumb { background: rgba(255,255,255,0.03); display: flex; align-items: center; justify-content: center; }

        /* Facility status pills */
        .facility-row {
          display: flex;
          align-items: center;
          gap: 0.75rem;
          padding: 0.6rem 0.75rem;
          border-radius: 10px;
          background: var(--surface-softer);
          border: 1px solid rgba(255,255,255,0.03);
        }

        /* Modal */
        .db-modal-overlay {
          position: fixed;
          inset: 0;
          background: rgba(0,0,0,0.85);
          backdrop-filter: blur(8px);
          display: flex;
          justify-content: center;
          align-items: center;
          z-index: 1000;
          overscroll-behavior: contain;
        }
        .db-modal-content {
          animation: modalIn 0.3s cubic-bezier(0.34,1.56,0.64,1);
        }
        @keyframes modalIn {
          from { transform: scale(0.88) translateY(20px); opacity: 0; }
          to { transform: scale(1) translateY(0); opacity: 1; }
        }

        /* Weather widget */
        .db-weather {
          border-radius: 16px;
          padding: 1.25rem;
          background: var(--weather-grad);
          border: 1px solid rgba(16,185,129,0.12);
          display: flex;
          flex-direction: column;
          gap: 1rem;
        }
        .db-weather.zonda {
          background: var(--weather-grad-zonda);
          border-color: rgba(239,68,68,0.2);
        }
        .db-temp {
          font-size: 3rem;
          font-weight: 900;
          line-height: 1;
          color: #fff;
        }

        /* Adherent rows */
        .db-adherent-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0.65rem 0.85rem;
          border-radius: 12px;
          border: 1px solid var(--border-glass);
          background: var(--surface-softer);
          transition: background-color 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .db-adherent-row:hover { border-color: var(--primary-gold); background: rgba(var(--primary-gold-rgb),0.03); }
      `}</style>

      {/* ===== HERO BANNER ===== */}
      <div className="db-hero">
        <div className="db-hero-bg">
          <SilksBand height={6} className="db-hero-silks" />
        </div>
        <div className="db-hero-content">
          <div className="db-hero-left">
            <p className="db-hero-greeting">✦ Bienvenido a Jockey Connect</p>
            <h1 className="db-hero-name">
              {heroNameParts[0] || 'Socio'}
              {heroNameParts.length > 1 ? <><br />{heroNameParts.slice(1).join(' ')}</> : null}
            </h1>
            <div className="db-hero-badge">
              {membershipLabel}{membershipYears > 0 ? ` · ${membershipYears} años` : ''}
            </div>
            <div className="db-hero-stats">
              {activityGuest ? null : (
                <>
                  <div className="db-hero-stat">
                    <span className="db-hero-stat-val">{upcomingReservationsCount}</span>
                    <span className="db-hero-stat-lbl">Próximos turnos</span>
                  </div>
                  <div style={{ width: 1, background: 'rgba(255,255,255,0.08)' }} />
                </>
              )}
              <div className="db-hero-stat">
                <span className="db-hero-stat-val" style={{ color: duesPending ? 'var(--text-muted)' : duesBehind ? 'var(--primary-gold)' : 'var(--emerald-accent)' }}>
                  {duesValue}
                </span>
                <span className="db-hero-stat-lbl">{showAccountBalance ? 'Cuotas para pagar' : 'Estado de cuenta'}</span>
              </div>
              {showAccountBalance && (
                <div className="db-hero-stat">
                  <span className="db-hero-stat-val">{formatCurrency(accountBalance)}</span>
                  <span className="db-hero-stat-lbl">Saldo de cuenta</span>
                </div>
              )}
              {unreadMessagesCount > 0 && (
                <>
                  <div style={{ width: 1, background: 'rgba(255,255,255,0.08)' }} />
                  <div className="db-hero-stat">
                    <span className="db-hero-stat-val" style={{ color: 'var(--primary-gold)' }}>{unreadMessagesCount}</span>
                    <span className="db-hero-stat-lbl">Mensajes nuevos</span>
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="db-hero-card-wrapper">
            <VirtualCard member={profile} />
          </div>
        </div>
      </div>

      {duesError && membersCanViewCurrentAccounts && <div role="alert" className="dues-banner">
        <span>No se pudo actualizar el estado de cuenta. Reintentá para ver el saldo vigente.</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => publishMemberDataChange('refresh')}>
          Reintentar
        </button>
      </div>}

      {duesBehind && quota.billing && profile.notifyDues !== false && (
        <div className="dues-banner">
          <span>
            <ShieldAlert size={16} style={{ verticalAlign: -3, marginRight: 6 }} />
            {membersCanViewCurrentAccounts
              ? (duesPayable > 0
                ? `${duesAvailabilityNotice(duesMonthsLabel, duesDueDay)} ${duesBreakdown || formatCurrency(duesPayable)}.`
                : 'Hay saldo pendiente de asignar a meses. Consultá el detalle de tu cuenta.')
              : 'Hay un pendiente de cuota. Regularizalo en administración.'}
          </span>
          {membersCanViewCurrentAccounts && canOperateAccount ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setCurrentView('payments')}>
            {duesPayable > 0 ? 'Pagar ahora' : 'Ver cuenta'}
          </button>
          ) : null}
        </div>
      )}

      {/* ===== QUICK ACTIONS ===== */}
      <div className="db-quick-bar">
        {activityGuest ? null : (
        <button
          type="button"
          className="db-quick-btn is-reservas"
          disabled={!canOperateAccount}
          onClick={() => setCurrentView('reservations')}
        >
          <span className="db-quick-btn-icon" style={{ background: 'rgba(var(--primary-gold-rgb),0.14)', color: 'var(--primary-gold)' }}>
            <Calendar size={22} />
          </span>
          <span className="db-quick-btn-copy">
            <span className="db-quick-btn-label">Reservar</span>
            <span className="db-quick-btn-sub">Salones, Espacio Verde y canchas</span>
          </span>
          <ChevronRight size={16} className="db-quick-btn-go" aria-hidden="true" />
        </button>
        )}
        <button type="button" className="db-quick-btn is-news" onClick={() => setCurrentView('news')}>
          <span className="db-quick-btn-icon" style={{ background: 'rgba(16,185,129,0.14)', color: 'var(--emerald-accent)' }}>
            <Bell size={22} />
          </span>
          <span className="db-quick-btn-copy">
            <span className="db-quick-btn-label">Novedades</span>
            <span className="db-quick-btn-sub">Eventos y anuncios del club</span>
          </span>
          <ChevronRight size={16} className="db-quick-btn-go" aria-hidden="true" />
        </button>
        <button type="button" className="db-quick-btn is-claim" onClick={openClaimForm}>
          <span className="db-quick-btn-icon" style={{ background: 'rgba(var(--primary-gold-rgb), 0.12)', color: 'var(--primary-gold)' }}>
            <MessageSquare size={22} />
          </span>
          <span className="db-quick-btn-copy">
            <span className="db-quick-btn-label">Reclamo</span>
            <span className="db-quick-btn-sub">Escribile a administración</span>
          </span>
          <ChevronRight size={16} className="db-quick-btn-go" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`db-quick-btn is-clima is-${weather?.pill?.tone || (weatherStatus === 'error' ? 'warn' : 'ok')}`}
          onClick={openWeatherPanel}
          aria-live="polite"
        >
          <span className="db-quick-btn-icon">
            <Wind size={22} />
          </span>
          <span className="db-quick-btn-copy">
            <span className="db-quick-btn-label">Alertas climáticas</span>
            <span className="db-quick-btn-sub">{weatherSub}</span>
          </span>
          <ChevronRight size={16} className="db-quick-btn-go" aria-hidden="true" />
        </button>
      </div>

      {/* ===== FIESTAS: mapa 3D de zonas de la cena ===== */}
      <FiestasPromoCard />

      {/* ===== DISPONIBILIDAD EN VIVO + CALENDARIO + RESERVA ===== */}
      {addReservation && !activityGuest && (
        <div style={{ marginBottom: '1.75rem' }}>
          <MemberFacilitiesBooking
            setReservations={setReservations}
            member={member}
            reservations={reservations}
            addReservation={addReservation}
            isZondaActive={isZondaActive}
            waitlist={waitlist}
            setWaitlist={setWaitlist}
            facilityCatalog={facilityCatalog}
            user={user}
            sendMessage={sendMessage}
            compact
          />
        </div>
      )}

      {/* ===== MAIN GRID ===== */}
      <div className="db-grid">

        {/* ===== COLUMNA IZQUIERDA ===== */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>

          {/* Grupo Familiar — todos los integrantes desde la BD, cada uno con su tarjeta */}
          <div className="db-card">
            <div className="db-card-title">
              <div className="db-card-title-icon" style={{ background: 'rgba(var(--primary-gold-rgb),0.1)', color: 'var(--primary-gold)' }}>
                <Users size={16} />
              </div>
              Grupo Familiar
              <span style={{ marginLeft: 'auto', fontSize: '0.75rem', background: 'rgba(255,255,255,0.04)', padding: '0.2rem 0.5rem', borderRadius: '8px', color: 'var(--text-muted)' }}>
                {!householdReady
                  ? '…'
                  : `${familyRows.length} integrante${familyRows.length === 1 ? '' : 's'}`}
              </span>
            </div>
            {!householdReady ? (
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center', padding: '0.75rem', display: 'flex', gap: '0.4rem', alignItems: 'center', justifyContent: 'center' }}>
                <Loader2 size={14} className="mp-family-loading-spin" /> Cargando grupo…
              </p>
            ) : familyRows.length === 0 ? (
              <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center', padding: '0.75rem' }}>
                Sin integrantes en el grupo familiar.
              </p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {familyRows.map((adh) => {
                  const selfId = memberNumberOf(profile);
                  const rowId = String(adh.memberId || '').replace(/\D/g, '');
                  const isSelf = rowId && rowId === selfId;
                  const source = householdRows.find((row) => memberNumberOf(row) === rowId) || null;
                  return (
                    <div key={rowId || adh.id || adh.name} className="db-adherent-row">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                        <div style={{ width: 34, height: 34, borderRadius: '50%', overflow: 'hidden', background: 'rgba(var(--primary-gold-rgb),0.1)', border: '1px solid rgba(var(--primary-gold-rgb),0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.75rem', fontWeight: '700', color: 'var(--primary-gold)', flexShrink: 0 }}>
                          {adh.photo
                            ? <img src={adh.photo} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            : (adh.name || '?').split(' ').map((n) => n[0]).slice(0, 2).join('').toUpperCase()}
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '0.85rem', fontWeight: '600', color: 'var(--text-primary)' }}>
                            {adh.name}{isSelf ? ' · Vos' : ''}
                          </div>
                          <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>
                            {adh.relationship}{adh.memberId ? ` · Nº ${adh.memberId}` : ''}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedAdherent(source || adh)}
                        className="btn btn-secondary btn-sm"
                        style={{ padding: '0.2rem 0.6rem', fontSize: '0.7rem', display: 'flex', alignItems: 'center', gap: '0.2rem', flexShrink: 0 }}
                      >
                        Tarjeta <ChevronRight size={10} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Clima & Instalaciones */}
          <div id="db-weather" className={`db-weather ${weather?.zonda ? 'zonda' : ''}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <div>
                <p style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--text-muted)', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                  <MapPin size={10} /> Rivadavia, San Juan
                </p>
                <div className="db-temp" style={{ color: weather?.zonda ? '#f87171' : 'var(--text-strong)' }}>
                  {weather ? `${Math.round(weather.temperature)}°` : '—'}
                </div>
                <p style={{ fontSize: '0.9rem', fontWeight: '600', marginTop: '0.25rem' }}>
                  {weather?.condition || 'Leyendo clima…'}
                </p>
                <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '0.1rem' }}>
                  {weather
                    ? `Humedad: ${Math.round(weather.humidity)}% · ${weather.windLabel}${weather.gustsKmh ? ` · Ráfagas ${Math.round(weather.gustsKmh)}` : ''}`
                    : 'Estación Rivadavia'}
                </p>
              </div>
              <div style={{ fontSize: '3.5rem', opacity: 0.7 }}>{weather?.zonda ? '🌬️' : weather?.raining ? '🌧️' : '☀️'}</div>
            </div>

            {weather?.zonda && (
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.25)', borderRadius: '10px', padding: '0.75rem', fontSize: '0.8rem', color: '#f87171', display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }} className="fade-in">
                <ShieldAlert size={14} style={{ flexShrink: 0, marginTop: '1px' }} />
                <span>Reservas de canchas y actividades al aire libre suspendidas por razones de seguridad.</span>
              </div>
            )}

            <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {liveSnapshot.map(({ fac, live }) => {
                const ok = live.status === 'available';
                const warn = live.status === 'occupied';
                const color = ok ? 'var(--emerald-accent)' : warn ? '#f59e0b' : '#ef4444';
                return (
                  <div key={fac.id} className="facility-row">
                    <div style={{ width: 8, height: 8, borderRadius: '50%', background: color, boxShadow: `0 0 6px ${color}`, flexShrink: 0 }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '0.78rem', fontWeight: '600', color: 'var(--text-primary)' }}>{fac.name.split(' - ')[0]}</div>
                      <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{live.label} · {live.detail}</div>
                    </div>
                  </div>
                );
              })}
              <button
                type="button"
                onClick={() => setCurrentView('reservations')}
                className="btn btn-secondary btn-sm"
                style={{ marginTop: '0.25rem', alignSelf: 'stretch' }}
              >
                Ver calendario y reservar
              </button>
            </div>
          </div>

          {/* Últimos Anuncios */}
          {latestNews && latestNews.length > 0 && (
            <div className="db-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div className="db-card-title">
                  <div className="db-card-title-icon" style={{ background: 'rgba(var(--primary-gold-rgb), 0.1)', color: 'var(--primary-gold)' }}>
                    <Sparkles size={16} />
                  </div>
                  Novedades
                </div>
                <button onClick={() => setCurrentView('news')} className="btn btn-secondary btn-sm" style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}>
                  Ver todas
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {latestNews.filter((n) => n.isPublished !== false).slice(0, 3).map(item => (
                  <div key={item.id} className="db-news-item" onClick={() => setCurrentView('news')}>
                    <div className="db-news-thumb" style={{ padding: '0.75rem' }}>
                      <div style={{ fontSize: '1.5rem' }}>{item.category === 'deportes' ? '🏉' : item.category === 'eventos' ? '🎪' : '🏗️'}</div>
                    </div>
                    <div style={{ padding: '0.75rem' }}>
                      <p style={{ fontSize: '0.65rem', color: 'var(--primary-gold)', textTransform: 'uppercase', fontWeight: '700', marginBottom: '0.25rem' }}>{item.category}</p>
                      <p style={{ fontSize: '0.82rem', fontWeight: '600', color: 'var(--text-primary)', lineHeight: 1.3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.title}</p>
                      <p style={{ fontSize: '0.68rem', color: 'var(--text-muted)', marginTop: '0.25rem' }}>{item.date}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ===== COLUMNA DERECHA ===== */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>

          {/* Stats Row */}
          <div className="db-stat-row">
            <div
              className={`db-stat-card${membersCanViewCurrentAccounts ? ' is-clickable' : ''}${duesPending ? '' : duesBehind ? ' is-late' : ' is-ok'}`}
              role={membersCanViewCurrentAccounts ? 'button' : undefined}
              tabIndex={membersCanViewCurrentAccounts ? 0 : undefined}
              onClick={membersCanViewCurrentAccounts ? () => setCurrentView('payments') : undefined}
              onKeyDown={membersCanViewCurrentAccounts ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setCurrentView('payments');
                }
              } : undefined}
              title={membersCanViewCurrentAccounts ? 'Ver historial de pagos' : 'Consultá en administración'}
            >
              <div className="db-stat-head">
                <span className="db-stat-ico"><CreditCard size={15} /></span>
                <span className="db-stat-label">{showAccountBalance ? 'Cuotas para pagar' : 'Estado de cuenta'}</span>
              </div>
              <div className="db-stat-value">
                {duesValue}
              </div>
              <span className="db-stat-sub">{duesSub}</span>
              {showAccountBalance && <span className="db-stat-sub">Saldo de cuenta: {formatCurrency(accountBalance)}</span>}
            </div>

            {activityGuest ? null : (
            <div
              className={`db-stat-card is-clickable${upcomingWithBalance > 0 ? ' is-late' : ' is-ok'}`}
              role="button"
              tabIndex={0}
              onClick={openUpcomingTurns}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openUpcomingTurns();
                }
              }}
              title={upcomingWithBalance > 0 ? 'Ir al turno y confirmar el pago' : 'Ver mis turnos'}
            >
              <div className="db-stat-head">
                <span className="db-stat-ico"><Calendar size={15} /></span>
                <span className="db-stat-label">Próximos turnos</span>
              </div>
              <div className="db-stat-value">{upcomingReservationsCount}</div>
              <span className="db-stat-sub">{upcomingTurnsSub}</span>
            </div>
            )}

            <div className="db-stat-card is-membership">
              <div className="db-stat-head">
                <span className="db-stat-ico"><Trophy size={15} /></span>
                <span className="db-stat-label">Membresía</span>
              </div>
              <div className="db-stat-value is-text">{membershipLabel}</div>
              <span className="db-stat-sub">{membershipSub}</span>
            </div>
          </div>

          {/* Perfil Deportivo */}
          <div className="db-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: 'rgba(16,185,129,0.1)', color: 'var(--emerald-accent)' }}>
                  <Activity size={16} />
                </div>
                Mi Perfil Deportivo
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}
                onClick={() => navigate('/perfil?editar=1')}
              >
                Editar
              </button>
            </div>

            {sportCards.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '1.25rem 0.75rem' }}>
                <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                  Todavía no tenés disciplinas cargadas.
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ marginTop: '0.75rem' }}
                  onClick={() => navigate('/perfil?editar=1')}
                >
                  Elegir disciplinas
                </button>
              </div>
            ) : (
              <div className="db-sport-grid">
                {sportCards.map((sport) => (
                  <div key={sport.name} className="db-sport-card" style={{ background: sport.bg, borderColor: `${sport.color}33` }}>
                    <div>
                      <div className="db-sport-name" style={{ color: sport.color }}>{sport.name}</div>
                      <div className="db-sport-sub">{sport.detail}</div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <span className="db-sport-pill" style={{ background: `${sport.color}22`, color: sport.color }}>Activa</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Mensajes: 5 por página, sin duplicados */}
          <div className="db-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: 'rgba(var(--primary-gold-rgb),0.1)', color: 'var(--primary-gold)' }}>
                  <Mail size={16} />
                </div>
                Comunicados de Secretaría
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                {unreadMessagesCount > 0 && (
                  <span style={{ background: 'var(--primary-gold)', color: '#060e0a', borderRadius: '20px', padding: '0.2rem 0.65rem', fontSize: '0.72rem', fontWeight: '800' }}>
                    {unreadMessagesCount} nuevos
                  </span>
                )}
                {memberMessages.length > COMMS_PAGE_SIZE ? (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label="Comunicados anteriores"
                      disabled={safeCommsPage <= 0}
                      onClick={() => setCommsPage((p) => Math.max(0, p - 1))}
                      style={{ padding: '0.2rem 0.45rem' }}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', minWidth: '3.2rem', textAlign: 'center' }}>
                      {safeCommsPage + 1}/{commsPageCount}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      aria-label="Comunicados siguientes"
                      disabled={safeCommsPage >= commsPageCount - 1}
                      onClick={() => setCommsPage((p) => Math.min(commsPageCount - 1, p + 1))}
                      style={{ padding: '0.2rem 0.45rem' }}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                ) : null}
              </div>
            </div>

            {memberMessages.length === 0 ? (
              <p style={{ textAlign: 'center', padding: '1rem', fontSize: '0.82rem', color: 'var(--text-muted)' }}>Sin mensajes en el buzón.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {pagedMessages.map((msg) => (
                  <div key={msg.id} className={`db-msg-item ${!msg.isRead ? 'unread' : ''}`} onClick={() => handleMarkAsRead(msg.id)}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                      <span style={{ fontSize: '0.7rem', fontWeight: '700', color: 'var(--primary-gold)', textTransform: 'uppercase' }}>{msg.sender}</span>
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{msg.date}</span>
                    </div>
                    <p style={{ fontSize: '0.88rem', color: 'var(--text-primary)', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      {!msg.isRead && <span style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--primary-gold)', display: 'inline-block', flexShrink: 0 }} />}
                      {msg.subject}
                    </p>
                    <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', lineHeight: 1.4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{msg.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Reservas */}
          {activityGuest ? (
            <div className="db-card">
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: coloniaGuest ? 'rgba(20,184,166,0.14)' : 'rgba(14,165,233,0.12)', color: coloniaGuest ? '#14b8a6' : '#0ea5e9' }}>
                  <Activity size={16} />
                </div>
                {coloniaGuest ? 'Colonia' : 'Pileta'}
              </div>
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.88rem', lineHeight: 1.45, color: 'var(--text-secondary)' }}>
                {coloniaGuest
                  ? 'Esta app es la tuya: credencial, avisos y Colonia con tarifa de no socio. No incluye cuota social ni reservas de instalaciones.'
                  : 'Esta app es la tuya: credencial, avisos, el canon de temporada y Colonia con tarifa de no socio. No incluye cuota social ni reservas de instalaciones.'}
              </p>
            </div>
          ) : (
          <div className="db-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: 'rgba(16,185,129,0.1)', color: 'var(--emerald-accent)' }}>
                  <Calendar size={16} />
                </div>
                Mis Reservas
              </div>
              {canOperateAccount ? (
              <button onClick={() => setCurrentView('reservations')} className="btn btn-primary btn-sm" style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', padding: '0.35rem 0.75rem', fontSize: '0.8rem' }}>
                + Nueva <ArrowRight size={12} />
              </button>
              ) : null}
            </div>

            {upcomingBookings.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '2rem 1rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem' }}>
                <Calendar size={40} style={{ color: 'var(--text-muted)', strokeWidth: 1 }} />
                <div>
                  <p style={{ fontWeight: '600', marginBottom: '0.25rem' }}>Sin reservas programadas</p>
                  <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Reservá tus instalaciones favoritas</p>
                </div>
                {canOperateAccount ? (
                <button onClick={() => setCurrentView('reservations')} className="btn btn-primary" style={{ marginTop: '0.25rem' }}>
                  Hacer una Reserva
                </button>
                ) : (
                <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Las reservas las hace el titular.</p>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {upcomingBookings.map((res) => (
                  <MemberReservationCard
                    key={res.id}
                    reservation={res}
                    member={profile}
                    canPay={canOperateAccount}
                    onCancel={canOperateAccount ? cancelReservation : undefined}
                    sendMessage={sendMessage}
                    user={user}
                    onSettled={(row) => {
                      if (typeof setReservations !== 'function') return;
                      setReservations((prev) => (prev || []).map((item) => (
                        item.id === row.id ? { ...item, ...row } : item
                      )));
                    }}
                  />
                ))}
              </div>
            )}
          </div>
          )}

          {/* Reclamos */}
          <div id="db-claims" className="db-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: 'rgba(var(--primary-gold-rgb), 0.1)', color: 'var(--primary-gold)' }}>
                  <MessageSquare size={16} />
                </div>
                Pedidos & Reclamos
              </div>
              <button
                type="button"
                onClick={() => {
                  if (showNewClaimForm) {
                    setShowNewClaimForm(false);
                    return;
                  }
                  openClaimForm();
                }}
                className="btn btn-primary btn-sm"
                style={{ fontSize: '0.8rem', padding: '0.35rem 0.75rem' }}
              >
                {showNewClaimForm ? 'Cerrar' : '+ Nueva Solicitud'}
              </button>
            </div>

            {showNewClaimForm && (
              <form onSubmit={handleCreateClaim} style={{ background: 'var(--surface-soft)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }} className="fade-in">
                {claimSuccess ? (
                  <div style={{ textAlign: 'center', padding: '1rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.5rem' }}>
                    <CheckCircle2 size={36} color="var(--emerald-accent)" />
                    <p style={{ fontWeight: '600' }}>¡Solicitud enviada con éxito!</p>
                    <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Será evaluada por el supervisor del sector.</p>
                  </div>
                ) : (
                  <>
                    <div className="db-claim-grid" style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '0.75rem' }}>
                      <style>{`@media (max-width: 600px) { .db-claim-grid { grid-template-columns: 1fr !important; } }`}</style>
                      <div>
                        <label style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'block', marginBottom: '0.35rem' }}>Sector</label>
                        <select className="form-input" value={claimType} onChange={e => setClaimType(e.target.value)} style={{ padding: '0.5rem', fontSize: '0.82rem' }}>
                          {['Mantenimiento', 'Gourmet', 'Hípica', 'Administración', 'Otro'].map(opt => (
                            <option key={opt} value={opt} style={{ background: 'var(--bg-secondary)' }}>{opt}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'block', marginBottom: '0.35rem' }}>Asunto</label>
                        <input type="text" placeholder="Ej: Red de tenis desgarrada" className="form-input" value={claimTitle} onChange={e => setClaimTitle(e.target.value)} style={{ padding: '0.5rem', fontSize: '0.82rem' }} required />
                      </div>
                    </div>
                    <div>
                      <label style={{ fontSize: '0.72rem', textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.05em', display: 'block', marginBottom: '0.35rem' }}>Descripción</label>
                      <textarea placeholder="Describa ampliamente el reclamo..." className="form-input" value={claimDesc} onChange={e => setClaimDesc(e.target.value)} style={{ padding: '0.55rem', fontSize: '0.82rem', minHeight: '75px', fontFamily: 'inherit', resize: 'vertical' }} required />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button type="submit" className="btn btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.5rem 1.25rem', fontSize: '0.85rem' }}>
                        <Send size={12} /> Enviar a Secretaría
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}

            {memberClaims.length === 0 && !showNewClaimForm ? (
              <p style={{ textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-muted)', padding: '0.75rem' }}>Sin solicitudes enviadas en este período.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                {memberClaims.map(clm => (
                  <div key={clm.id} className="db-claim-item">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem' }}>
                      <span style={{ fontSize: '0.88rem', fontWeight: '600', color: 'var(--text-primary)' }}>{clm.title}</span>
                      <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>{clm.date}</span>
                    </div>
                    <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{clm.description}</p>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', paddingTop: '0.25rem', borderTop: '1px solid rgba(255,255,255,0.03)' }}>
                      {clm.status === 'pending' && <span style={{ fontSize: '0.75rem', color: '#f59e0b', display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Clock size={11} /> Pendiente</span>}
                      {clm.status === 'in_progress' && <span style={{ fontSize: '0.75rem', color: 'var(--primary-gold)', display: 'flex', alignItems: 'center', gap: '0.25rem' }}><Info size={11} /> En proceso</span>}
                      {clm.status === 'resolved' && <span style={{ fontSize: '0.75rem', color: 'var(--emerald-accent)', display: 'flex', alignItems: 'center', gap: '0.25rem' }}><CheckCircle2 size={11} /> Resuelto</span>}
                      {clm.response && <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginLeft: 'auto' }}>"{clm.response}"</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Encuestas */}
          {surveys.length > 0 && (
            <div className="db-card">
              <div className="db-card-title">
                <div className="db-card-title-icon" style={{ background: 'rgba(236,72,153,0.1)', color: '#ec4899' }}>
                  <Radio size={16} />
                </div>
                Encuestas & Decisiones
              </div>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '-0.5rem' }}>
                Su opinión guía el rumbo de la Sede Rivadavia.
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {surveys.map(survey => {
                  const options = Array.isArray(survey.options) ? survey.options : [];
                  const votedBy = Array.isArray(survey.votedBy) ? survey.votedBy : [];
                  const hasVoted = votedBy.includes(member.memberId);
                  const totalVotes = options.reduce((s, o) => s + (Number(o.votes) || 0), 0);
                  let accFrac = 0;
                  const activeHoverOpt = options.find(o => o.id === hoveredSegments[survey.id]);
                  const hoverPct = activeHoverOpt && totalVotes > 0 ? Math.round((activeHoverOpt.votes / totalVotes) * 100) : 0;
                  const colors = ['var(--primary-gold)', 'var(--emerald-accent)', '#CA390C', '#096755', '#000000', '#e04414'];

                  return (
                    <div key={survey.id} style={{ background: 'var(--surface-softer)', border: '1px solid var(--border-glass)', borderRadius: '14px', padding: '1.1rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
                        <span style={{ fontSize: '0.68rem', background: 'rgba(255,255,255,0.05)', padding: '0.15rem 0.5rem', borderRadius: '6px', color: 'var(--text-secondary)', fontWeight: '600' }}>{survey.category || 'Consulta'}</span>
                        <span style={{ fontSize: '0.68rem', color: survey.active ? 'var(--emerald-accent)' : '#ef4444', fontWeight: '600' }}>{survey.active ? '🟢 Abierta' : '🔴 Cerrada'}</span>
                      </div>
                      <p style={{ fontSize: '0.9rem', fontWeight: '600', color: 'var(--text-strong)', lineHeight: 1.4 }}>{survey.question || survey.title}</p>

                      {!hasVoted && survey.active ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                          {options.map(opt => (
                            <label key={opt.id} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', padding: '0.6rem 0.75rem', borderRadius: '10px', border: '1px solid', borderColor: selectedOptions[survey.id] === opt.id ? 'var(--primary-gold)' : 'var(--border-glass)', background: selectedOptions[survey.id] === opt.id ? 'rgba(var(--primary-gold-rgb),0.05)' : 'var(--surface-softer)', cursor: 'pointer', transition: 'background-color 0.15s ease, border-color 0.15s ease', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                              <input type="radio" name={`survey-${survey.id}`} value={opt.id} checked={selectedOptions[survey.id] === opt.id} onChange={() => setSelectedOptions(prev => ({ ...prev, [survey.id]: opt.id }))} style={{ accentColor: 'var(--primary-gold)', cursor: 'pointer' }} />
                              {opt.text}
                            </label>
                          ))}
                          <button onClick={() => handleCastVote(survey.id)} disabled={!selectedOptions[survey.id]} className="btn btn-primary" style={{ opacity: selectedOptions[survey.id] ? 1 : 0.4, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem', padding: '0.5rem', fontSize: '0.82rem' }}>
                            <Sparkles size={12} /> Registrar Mi Voto
                          </button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', gap: '1.25rem', alignItems: 'center', flexWrap: 'wrap' }}>
                          <div style={{ position: 'relative', width: 100, height: 100, flexShrink: 0 }}>
                            <svg viewBox="0 0 100 100" width="100" height="100">
                              <circle cx="50" cy="50" r="38" stroke="rgba(255,255,255,0.04)" strokeWidth="12" fill="transparent" />
                              {options.map((opt, i) => {
                                const frac = totalVotes > 0 ? opt.votes / totalVotes : 0;
                                if (!frac) return null;
                                const cur = accFrac;
                                accFrac += frac;
                                const isHov = hoveredSegments[survey.id] === opt.id;
                                return <circle key={opt.id} cx="50" cy="50" r="38" stroke={colors[i % colors.length]} strokeWidth={isHov ? 14 : 10} fill="transparent" strokeDasharray={`${frac * 238.76} 238.76`} transform={`rotate(${-90 + cur * 360} 50 50)`} style={{ transition: 'stroke-width 0.2s', cursor: 'pointer' }} onMouseEnter={() => setHoveredSegments(p => ({ ...p, [survey.id]: opt.id }))} onMouseLeave={() => setHoveredSegments(p => ({ ...p, [survey.id]: null }))} />;
                              })}
                            </svg>
                            <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
                              <span style={{ fontSize: activeHoverOpt ? '1.15rem' : '1rem', fontWeight: '800', color: 'var(--text-strong)', lineHeight: 1 }}>{activeHoverOpt ? `${hoverPct}%` : totalVotes}</span>
                              <span style={{ fontSize: '0.52rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>{activeHoverOpt ? 'votos' : 'Total'}</span>
                            </div>
                          </div>
                          <div style={{ flex: 1, minWidth: 150, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                            {options.map((opt, i) => {
                              const pct = totalVotes > 0 ? Math.round((opt.votes / totalVotes) * 100) : 0;
                              const isHov = hoveredSegments[survey.id] === opt.id;
                              return (
                                <div key={opt.id} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', cursor: 'pointer', padding: '0.15rem 0.3rem', borderRadius: '6px', background: isHov ? 'rgba(255,255,255,0.03)' : 'transparent', transition: 'background 0.15s' }} onMouseEnter={() => setHoveredSegments(p => ({ ...p, [survey.id]: opt.id }))} onMouseLeave={() => setHoveredSegments(p => ({ ...p, [survey.id]: null }))}>
                                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: colors[i % colors.length], flexShrink: 0, display: 'inline-block' }} />
                                  <span style={{ color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{opt.text}</span>
                                  <strong style={{ color: isHov ? 'var(--primary-gold)' : 'var(--text-strong)', flexShrink: 0 }}>{pct}%</strong>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* MODAL CREDENCIAL DEL INTEGRANTE (Nº real del padrón) */}
      {selectedAdherent && (
        <ModalDialog
          onClose={() => setSelectedAdherent(null)}
          labelledBy="adherent-card-title"
          overlayClassName="db-modal-overlay"
          contentClassName="db-modal-content"
        >
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.5rem' }}>
              <button
                type="button"
                onClick={() => setSelectedAdherent(null)}
                aria-label="Cerrar"
                style={{ background: 'none', border: 'none', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.85rem' }}
              >
                Cerrar <X size={16} aria-hidden="true" />
              </button>
            </div>
            <VirtualCard
              member={{
                name: selectedAdherent.name,
                memberId: selectedAdherent.memberId || memberNumberOf(selectedAdherent),
                photo: selectedAdherent.photo,
                tier: selectedAdherent.tier,
                outstandingBalance: selectedAdherent.outstandingBalance,
                yearsActive: selectedAdherent.yearsActive || 1,
                status: selectedAdherent.status || 'active',
                familyPrincipalNumber: selectedAdherent.familyPrincipalNumber
                  || familyPrincipalOf(selectedAdherent)
                  || familyPrincipalOf(profile)
                  || memberNumberOf(profile),
              }}
            />
            <div id="adherent-card-title" style={{ marginTop: '1rem', background: 'rgba(6,14,10,0.9)', border: '1px solid var(--primary-gold)', padding: '0.85rem 1.25rem', borderRadius: '10px', color: 'var(--text-gold)', fontSize: '0.82rem', textAlign: 'center', maxWidth: '350px' }}>
              <strong style={{ display: 'block', color: '#fff', marginBottom: '0.25rem' }}>
                {isFamilyDependent(selectedAdherent) || (selectedAdherent.relationship && selectedAdherent.relationship !== 'Titular')
                  ? 'Credencial de socio familiar'
                  : 'Credencial del titular'}
              </strong>
              Nº {selectedAdherent.memberId || memberNumberOf(selectedAdherent) || '—'}
              {profile?.name ? ` · Grupo de ${profile.name}` : ''}
            </div>
        </ModalDialog>
      )}
    </div>
  );
}
