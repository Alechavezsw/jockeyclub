import { isOperationalMember } from '../../domain/members/operationalVisibility';
import { isHistoricalDuplicateMember } from '../../domain/members/memberDuplicates';
import PendingFamilyEnrollment from './PendingFamilyEnrollment';
import { usePoolGateHolder } from '../../hooks/usePoolGateHolder';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, User, CreditCard, Users, Wallet, DoorOpen, CalendarDays, Receipt,
  MessageSquare, ClipboardList, Activity, Phone, Mail, MapPin,
  Pencil, FileText, Ticket, Bell, IdCard, Cake, Heart, Flag, Clock,
  ShieldCheck, CalendarClock, Banknote, Building2, AlertTriangle,
  Camera, X, Plus, Loader2, UserMinus, Trash2, Baby, FileDown, Waves,
} from 'lucide-react';
import MemberColoniaPanel from './MemberColoniaPanel';
import MemberPaymentPlanSection from './MemberPaymentPlanSection';
import MemberDuesCorrectionModal from './MemberDuesCorrectionModal';
import FamilyReinstatementPlanSection from './FamilyReinstatementPlanSection';
import { useFamilyReinstatementPlan } from '../../hooks/useFamilyReinstatementPlan';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';
import { ordinaryDuesMember } from '../../domain/members/familyReinstatementPlan';
import { coloniaBadgeForHouseholdMember } from '../../domain/colonia/coloniaPortal';
import { isSupabaseConfigured } from '../../lib/supabase';
import { repos } from '../../data/bootstrap';
import { audit } from '../../data/repos/shared';
import VirtualCard from '../VirtualCard';
import GuestPassPanel from '../GuestPassPanel';
import CollectDuesModal from './CollectDuesModal';
import HistoricalDebtAdjustment from '../erp/HistoricalDebtAdjustment';
import { accessinHistoryForMember } from '../../domain/accounting/accessinMemberHistory';
import { unreconciledHistoricalBalance } from '../../domain/members/duesCollectObligations';
import ModalDialog from '../ModalDialog';
import { HouseholdGroupBajaModal, MemberLifecycleModal } from './MemberAdminModals';
import { downloadMemberFichaPdf } from '../../domain/members/exportMemberFichaPdf';
import {
  dbMemberIsDuesExempt,
  formatShortDate,
  isDuesExemptMember,
  memberDueFact,
  quotaHeadline,
} from '../../domain/members/dues';
import {
  categoryChangeIdempotencyKey,
  previewCategoryChangeDues,
} from '../../domain/members/categoryChangeDues';
import { imputationPeriodLabel } from '../../domain/members/duesImputations';
import { familyChildStanding, regularidadOf, upsertRegularidad } from '../../domain/members/familyStanding';
import {
  effectiveJoinDate,
  membershipTenureLabel,
  shouldOfferVitalicio,
} from '../../domain/members/membership';
import { canAdjustMemberBalance, canManageFrozenDuesAgreement, canChangeHouseholdTitularidad, canCollectDues, canRemoveDuesSurcharge, canVoidDuesPayment, hasSystemAdminRole } from '../../domain/auth/roles';
import { profileEmailDisplay } from '../../domain/messaging/clubMailSearch';
import { useAuth } from '../../context/AuthContext';
import { formatDateTimeAR, formatInstantAR, todayISODateAR } from '../../lib/arDate';
import { formatPaymentWhen, paymentWhenStamp } from '../../domain/members/paymentHistory';
import { DEFAULT_POOL_SETTINGS } from '../../domain/pool/poolAccess';
import { piletaPayAccess } from '../../domain/pool/seasonDuesGate';
import { memberDuesStandingSummary } from '../../domain/accounting/appMonthlyDebts';
import { cobranzasSeed, filterAccessinCobranzas } from '../../domain/accounting/cobranzas';
import { buildDetailedCcAccountEntries } from '../../domain/accounting/detailedCurrentAccounts';
import useSnapshots from '../../hooks/useSnapshots';
import {
  bajaEffectiveOn,
  buildLifecycleMeta,
  collectMemberMeta,
  isPendingBaja,
  memberAppAccess,
  reasonLabel as lifecycleReasonLabel,
} from '../../domain/members/memberAdminActions';
import {
  getActiveTiers,
  getTierDisplayName,
  householdIntegranteTierFor,
  isHouseholdIntegranteTierId,
  titularTierCarriesFamilyGroup,
  tierBadgeStyle,
} from '../../domain/members/tiers';
import { DISCIPLINE_OPTIONS, getDisciplineOptions, normalizeLabel } from '../../domain/sports/disciplines';
import {
  allocateNextMemberNumber,
  applyMemberListRefresh,
  attachHouseholdToMembers,
  assignHouseholdPrincipal,
  correctedFamilyLink,
  groupNameWithNumber,
  detachMemberFromFamilyGroup,
  familyPrincipalOf,
  householdAccountHint,
  householdMemberAsAdherent,
  householdMembersForGroupBaja,
  householdRoleLabel,
  isFamilyDependent,
  isFamilyGroupVisibleMember,
  memberNumberOf,
  prepareFamilyMemberForBaja,
  suggestedTierAfterFamilyDetach,
  uniqueFamilyMembers,
} from '../../domain/members/households';
import { assessHouseholdIntegrity } from '../../domain/members/householdIntegrity';
import {
  applyMemberProfileUpdate,
  upsertMemberDocument,
  DOCUMENT_TYPES,
  withProfileEditTrace,
} from '../../domain/members/profileEdit';
import { duesMethodLabel, isDuesCollectionJournal, journalEntryBelongsToMember, persistDuesCollection, persistDuesVoid, recordDuesCollection, removeDuesSurcharge, voidMemberDuesPayment } from '../../domain/members/memberPayments';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';
import { signedDuesReceiptUrl } from '../../data/storage';
import CurrentAccountCutNote from '../erp/CurrentAccountCutNote';
import { isMpAdhered } from '../../domain/payments/mercadoPago';

const SECTIONS = [
  { id: 'ficha', label: 'Ficha', icon: User },
  { id: 'editar', label: 'Editar', icon: Pencil },
  { id: 'tarjeta', label: 'Tarjeta', icon: CreditCard },
  { id: 'invitados', label: 'Invitados', icon: Ticket, memberOnly: true },
  { id: 'docs', label: 'Documentos', icon: FileText, memberOnly: true },
  { id: 'familia', label: 'Grupo familiar', icon: Users },
  { id: 'colonia', label: 'Colonia', icon: Baby },
  { id: 'plan', label: 'Plan de pagos', icon: CalendarClock },
  { id: 'movimientos', label: 'Movimientos', icon: Wallet },
  { id: 'cuenta', label: 'Cuenta corriente', icon: Receipt },
  { id: 'entradas', label: 'Entradas', icon: DoorOpen },
  { id: 'asistencia', label: 'Asistencia', icon: CalendarDays },
  { id: 'reclamos', label: 'Reclamos', icon: ClipboardList },
  { id: 'mensajes', label: 'Mensajes', icon: MessageSquare },
  { id: 'trazabilidad', label: 'Trazabilidad', icon: Activity },
];

const STATUS_COPY = {
  active: { label: 'Cuenta habilitada', hint: 'Puede ingresar y usar instalaciones', tone: 'ok' },
  pending: { label: 'Pendiente de aprobación', hint: 'Alta en revisión de Secretaría', tone: 'warn' },
  suspended: { label: 'Cuenta suspendida', hint: 'Acceso restringido hasta regularizar', tone: 'danger' },
  inactive: { label: 'Baja del padrón', hint: 'Registro inactivo con motivo auditado', tone: 'danger' },
};

const PAYMENT_LABELS = {
  transferencia: 'Transferencia bancaria',
  efectivo: 'Efectivo',
  mercadopago: 'Mercado Pago',
  /** Preferencia LILA / Galicia: no es la adhesión de MP en Mi cuenta. */
  debito: 'Débito Galicia',
  debito_automatico: 'Débito Galicia',
  galicia: 'Débito Galicia',
};

const TAX_LABELS = {
  consumidor_final: 'Consumidor final',
  monotributo: 'Monotributo',
  responsable_inscripto: 'Responsable inscripto',
  exento: 'Exento',
};

function paymentAccountKind(payment) {
  const scope = String(payment?.chargeScope || payment?.meta?.chargeScope || '').toLowerCase();
  const text = `${payment?.concept || ''} ${payment?.periodLabel || ''}`.toLowerCase();
  const tennis = Number(payment?.meta?.tennis || 0);
  const quota = Number(payment?.quota || 0);
  if (scope === 'abono_tenis' || (tennis > 0 && !(quota > 0)) || (/tenis/.test(text) && scope !== 'mixto' && scope !== 'social')) return 'Tenis';
  if (scope === 'mixto' && tennis > 0) return 'Cuota y tenis';
  if (scope === 'pileta' || scope === 'cuenta_pileta' || /pilet/.test(text)) return 'Pileta';
  if (scope.includes('colonia') || /colonia/.test(text)) return 'Colonia';
  return 'Cuota social';
}

function titleCase(value) {
  if (!value) return null;
  return String(value)
    .replace(/_/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDocument(type, number) {
  if (!number) return null;
  const digits = String(number).replace(/\D/g, '');
  const formatted = digits.length >= 7
    ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
    : String(number);
  return `${type || 'DNI'} ${formatted}`;
}

function documentParts(type, number) {
  const formatted = formatDocument(type, number);
  if (!formatted) return { kind: type || 'Documento', nro: null };
  const digits = String(number).replace(/\D/g, '');
  const nro = digits.length >= 7
    ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
    : String(number);
  return { kind: type || 'DNI', nro };
}

function SheetHead({ index, title, kicker }) {
  return (
    <header className="mp-sheet-head">
      <span className="mp-sheet-idx">{index}</span>
      <div>
        <h5>{title}</h5>
        {kicker ? <p>{kicker}</p> : null}
      </div>
    </header>
  );
}

function ageFromBirth(iso) {
  if (!iso) return null;
  const birth = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const m = now.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age -= 1;
  return age >= 0 ? age : null;
}

function Fact({ icon: Icon, label, value, hint }) {
  const empty = value == null || value === '';
  return (
    <div className={`mp-fact${empty ? ' is-empty' : ''}`}>
      {Icon ? (
        <span className="mp-fact-stamp" aria-hidden>
          <Icon size={14} />
        </span>
      ) : null}
      <div>
        <div className="mp-fact-label">{label}</div>
        <div className={`mp-fact-value${empty ? ' muted' : ''}`}>{empty ? 'Sin dato' : value}</div>
        {hint && !empty ? <div className="mp-fact-hint">{hint}</div> : null}
      </div>
    </div>
  );
}

function ContactRow({ icon: Icon, label, value, href }) {
  const empty = !value;
  const content = empty ? (
    <span className="mp-contact-value muted">No cargado</span>
  ) : href ? (
    <a href={href} className="mp-contact-value link">{value}</a>
  ) : (
    <span className="mp-contact-value">{value}</span>
  );
  return (
    <div className={`mp-contact-row${empty ? ' is-empty' : ''}`}>
      <span className="mp-contact-stamp" aria-hidden>
        <Icon size={15} />
      </span>
      <div>
        <span className="mp-contact-label">{label}</span>
        {content}
      </div>
    </div>
  );
}

function Empty({ text }) {
  return <p className="mp-empty">{text}</p>;
}

function CuentaCorriente({ payments = [], pileta = [], colonia = [], formatCurrency }) {
  const seen = new Set();
  const rows = [];
  const push = (row) => {
    const key = `${row.kind}|${row.when}|${row.amount}`;
    if (seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  for (const payment of payments) {
    if (String(payment.status || '') === 'void') continue;
    push({
      id: payment.id || `${payment.date}-${payment.amount}`,
      kind: paymentAccountKind(payment),
      when: formatPaymentWhen(payment),
      sort: paymentWhenStamp(payment) || payment.date || '',
      detail: payment.concept || duesMethodLabel(payment.method, payment.bankName),
      amount: Number(payment.amount) || 0,
    });
  }
  for (const pass of pileta) {
    const amount = Number(pass.payment_amount) || 0;
    if (!(amount > 0)) continue;
    push({
      id: `pileta-${pass.id}`,
      kind: 'Pileta',
      when: formatShortDate(pass.access_date),
      sort: pass.access_date || '',
      detail: pass.payment_concept || 'Canon de pileta',
      amount,
    });
  }
  for (const pay of colonia) {
    const amount = Number(pay.amount) || 0;
    if (!(amount > 0) || String(pay.status || '') === 'void') continue;
    push({
      id: `colonia-${pay.id}`,
      kind: 'Colonia',
      when: formatShortDate(pay.created_at),
      sort: pay.created_at || '',
      detail: 'Pago de Colonia',
      amount,
    });
  }
  rows.sort((a, b) => String(b.sort).localeCompare(String(a.sort)));
  if (!rows.length) return <Empty text="Sin pagos de cuota, tenis, pileta ni colonia." />;
  return (
    <div>
      <p className="mp-section-lead">Todo lo cobrado: cuota social, tenis, pileta y colonia.</p>
      {rows.map((row) => (
        <div key={row.id} className="mp-list-row">
          <span className="mp-list-when">{row.when}</span>
          <span className="mp-list-main">
            <strong>{row.kind}</strong>
            <div className="mp-list-sub">{row.detail}</div>
          </span>
          <strong className="mp-list-amount">{formatCurrency(row.amount)}</strong>
        </div>
      ))}
    </div>
  );
}

function AsistenciaSocio({ ready, pileta = [], colonia = [], bookings = [] }) {
  const visits = pileta.filter((row) => row.payment_method === 'asistencia' || row.source === 'attendance' || !(Number(row.payment_amount) > 0));
  const coloniaDays = colonia.filter((row) => row.status && row.status !== 'ausente');
  if (!ready) return <Empty text="Leyendo la asistencia…" />;
  if (!visits.length && !coloniaDays.length && !bookings.length) {
    return <Empty text="Sin asistencia de pileta, colonia ni reservas." />;
  }
  return (
    <div>
      <p className="mp-section-lead">Pileta, colonia y reservas de este socio.</p>
      {visits.map((row) => (
        <div key={`p-${row.id}`} className="mp-list-row">
          <span className="mp-list-when">{formatShortDate(row.access_date)}</span>
          <span className="mp-list-main">Pileta</span>
          <strong className="tone-ok">{row.status === 'active' ? 'Ingresó' : titleCase(row.status)}</strong>
        </div>
      ))}
      {coloniaDays.map((row) => (
        <div key={`c-${row.id}`} className="mp-list-row">
          <span className="mp-list-when">{formatShortDate(row.day)}</span>
          <span className="mp-list-main">Colonia{row.note ? ` · ${row.note}` : ''}</span>
          <strong className="tone-ok">{titleCase(row.status)}</strong>
        </div>
      ))}
      {bookings.map((row) => (
        <div key={`r-${row.id}`} className="mp-list-row">
          <span className="mp-list-when">{formatShortDate(row.date)} {row.time}</span>
          <span className="mp-list-main">{row.facilityName || 'Reserva'}</span>
          <strong className={row.status === 'confirmed' ? 'tone-ok' : 'tone-warn'}>
            {row.status === 'confirmed' ? 'Confirmada' : titleCase(row.status)}
          </strong>
        </div>
      ))}
    </div>
  );
}

const FAMILY_RELATIONSHIPS = ['Titular', 'Cónyuge', 'Hijo/a', 'Padre/Madre', 'Hermano/a', 'Nieto/a', 'Grupo familiar', 'Otro'];

function findMemberByNumber(members, id) {
  const digits = String(id || '').replace(/\D/g, '');
  if (!digits) return null;
  return (members || []).find((m) => {
    const mid = String(m.memberId || '');
    return mid === String(id) || mid.replace(/\D/g, '') === digits || memberNumberOf(m) === digits;
  }) || null;
}

function familyCardMember(adh, fallbackHost) {
  return {
    memberId: adh.memberId || adh.id || fallbackHost?.memberId,
    name: adh.name,
    photo: adh.photo,
    tier: adh.tier,
    status: adh.status || 'active',
    familyPrincipalNumber: fallbackHost ? (isFamilyDependent(fallbackHost) ? fallbackHost.familyPrincipalNumber : memberNumberOf(fallbackHost)) : adh.memberId,
  };
}

function canonDisciplineList(labels = [], catalogNames = []) {
  const byKey = new Map((catalogNames || []).map((name) => [normalizeLabel(name), name]));
  const seen = new Set();
  const next = [];
  for (const label of labels || []) {
    const canon = byKey.get(normalizeLabel(label)) || String(label || '').trim();
    const key = normalizeLabel(canon);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    next.push(canon);
  }
  return next;
}

function editFormFromMember(member, disciplineOptions) {
  if (!member) return null;
  return {
    name: member.name || '',
    documentNumber: member.documentNumber || '',
    birthDate: member.birthDate || '',
    tier: member.tier || '',
    phone: member.phone || '',
    phoneAlt: member.phoneAlt || '',
    email: member.email || '',
    address: member.address || '',
    city: member.city || '',
    province: member.province || '',
    postalCode: member.postalCode || '',
    emergencyContact: member.emergencyContact || '',
    emergencyPhone: member.emergencyPhone || '',
    photo: member.photo || '',
    disciplines: canonDisciplineList(
      member.disciplines?.length ? member.disciplines : (member.preferredSports || []),
      disciplineOptions
    ),
    notifyDues: isDuesExemptMember(member) ? false : member.notifyDues !== false,
    notifyReservations: member.notifyReservations !== false,
    notifyEvents: member.notifyEvents !== false,
  };
}

function isDisciplineSelected(current, name) {
  const key = normalizeLabel(name);
  return (current || []).some((d) => normalizeLabel(d) === key);
}

function toggleDiscipline(current, name) {
  const key = normalizeLabel(name);
  const list = current || [];
  if (list.some((d) => normalizeLabel(d) === key)) {
    return list.filter((d) => normalizeLabel(d) !== key);
  }
  return [...list, name];
}

function readMemberPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Seleccione una imagen válida.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Imagen inválida.'));
      img.onload = () => {
        const max = 360;
        const scale = Math.min(1, max / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function TimelineItem({ when, title, detail, actorName = '', tone = 'neutral' }) {
  const actor = String(actorName || '').trim();
  return (
    <div className={`mp-timeline-item tone-${tone}`}>
      <div className="mp-timeline-when">{when}</div>
      <div>
        <div className="mp-timeline-title">{title}</div>
        {detail ? <div className="mp-timeline-detail">{detail}</div> : null}
        {actor ? (
          <div className="mp-timeline-actor-line">
            Registró: <strong className="mp-timeline-actor">{actor}</strong>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function applyRegularidadForm(person, form) {
  const year = Number(String(todayISODateAR()).slice(0, 4));
  const withStart = upsertRegularidad(person || {}, {
    year,
    term: 'start',
    present: Boolean(form?.regularidadStart),
  });
  return upsertRegularidad(withStart, {
    year,
    term: 'end',
    present: Boolean(form?.regularidadEnd),
  });
}

/** Perfil institucional completo del socio titular. */
const NO_ENROLLMENTS = [];

async function readProfileAccount(member) {
  if (typeof repos.getMemberFinancialSnapshot === 'function') {
    const full = await repos.getMemberFinancialSnapshot(member.id);
    if (!full) throw new Error('No se encontró la ficha del socio.');
    return full;
  }
  const number = memberNumberOf(member) || member.memberId;
  const [full, lines, agreement, paymentPlan, adjustments, settledSocialDueOns] = await Promise.all([
    typeof repos.getMember === 'function' ? repos.getMember(member.id, { withPayments: true }) : member,
    number && typeof repos.listFeeLedgerLinesByMemberNumber === 'function' ? repos.listFeeLedgerLinesByMemberNumber(number) : [],
    typeof repos.listFrozenDuesAgreement === 'function' ? repos.listFrozenDuesAgreement(member.id) : null,
    typeof repos.listMemberPaymentPlan === 'function' ? repos.listMemberPaymentPlan(member.id) : null,
    typeof repos.listDuesPeriodAdjustments === 'function' ? repos.listDuesPeriodAdjustments(member.id) : [],
    typeof repos.listSettledSocialDueOns === 'function' ? repos.listSettledSocialDueOns(member.id) : [],
  ]);
  if (!full) throw new Error('No se encontró la ficha del socio.');
  return {
    ...member,
    ...full,
    feeLedgerLines: lines || [],
    frozenDuesAgreement: agreement || null,
    duesPaymentPlan: paymentPlan || null,
    duesPeriodAdjustments: adjustments || [],
    settledSocialDueOns: settledSocialDueOns || [],
    meta: { ...(full.meta || {}), frozenDuesAgreement: agreement || null },
  };
}

export default function MemberProfilePanel({
  member: memberProp,
  members = [],
  onBack,
  onOpenMember = null,
  backLabel = 'Padrón',
  formatCurrency,
  journalEntries = [],
  entryLogs = [],
  reservations = [],
  claims = [],
  messages = [],
  updateMember = null,
  setMembers = null,
  /** false = solo cobro (caja); true = editar ficha / grupo familiar. */
  canEditMember = true,
  addJournalEntry = null,
  onAccountEntry = null,
  guestPasses = [],
  setGuestPasses = null,
  selfService = false,
  showCurrentAccounts = true,
  tierCatalog,
  disciplineCatalog = [],
  onSendMessage,
  accessinCobranzas = [],
  poolSettings = DEFAULT_POOL_SETTINGS,
  paymentPlans = [],
  paymentTolerance = 1000,
}) {
  const memberRevision = useMemberDataRevision(memberProp);
  const [bookRevision, setBookRevision] = useState(0);
  const [duesBooksSnapshot, setDuesBooks] = useState(null);
  const duesBooks = duesBooksSnapshot?.memberId === memberProp?.id
    && duesBooksSnapshot?.updatedAt === memberProp?.updatedAt
    && duesBooksSnapshot?.revision === memberRevision
    && duesBooksSnapshot?.bookRevision === bookRevision
    ? duesBooksSnapshot : null;
  const member = duesBooks?.member || memberProp;
  const navigate = useNavigate();
  const { roles, role, user } = useAuth();
  const actorId = user?.id || null;
  const actorName = user?.fullName || user?.email || 'Usuario';
  const canVoid = canVoidDuesPayment({ roles, role });
  const canRemoveSurcharge = canRemoveDuesSurcharge({ roles, role });
  const [section, setSection] = useState('ficha');
  const [editForm, setEditForm] = useState(null);
  const [editMsg, setEditMsg] = useState('');
  const [categoryChangePreview, setCategoryChangePreview] = useState(null);
  const [categoryChangeBusy, setCategoryChangeBusy] = useState(false);
  const [collectOpen, setCollectOpen] = useState(false);
  const [collectFlash, setCollectFlash] = useState('');
  const [regularizeOpen, setRegularizeOpen] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [regularizeBusy, setRegularizeBusy] = useState(false);
  const [regularizeError, setRegularizeError] = useState('');
  const [regularizeReason, setRegularizeReason] = useState('');
  const [regularizeAmount, setRegularizeAmount] = useState('');
  const [regularizeSnap, setRegularizeSnap] = useState(null);
  const regularizeKeyRef = useRef('');
  const [cardMember, setCardMember] = useState(null);
  const [familyEdit, setFamilyEdit] = useState(null);
  const [familyEditMsg, setFamilyEditMsg] = useState('');
  const [familySaving, setFamilySaving] = useState(false);
  const familySaveLock = useRef(false);
  const [familyFix, setFamilyFix] = useState(null);
  const [familyFixBusy, setFamilyFixBusy] = useState(false);
  const [familyFixMsg, setFamilyFixMsg] = useState('');
  const [familyDetach, setFamilyDetach] = useState(null);
  const [familyDetachMsg, setFamilyDetachMsg] = useState('');
  const [familyDetachBusy, setFamilyDetachBusy] = useState(false);
  const [familyBajaTarget, setFamilyBajaTarget] = useState(null);
  const [familyBajaBusy, setFamilyBajaBusy] = useState(false);
  const [familyBajaError, setFamilyBajaError] = useState('');
  const [groupBajaMode, setGroupBajaMode] = useState(null);
  const [groupBajaBusy, setGroupBajaBusy] = useState(false);
  const [groupBajaError, setGroupBajaError] = useState('');
  const [groupBajaMsg, setGroupBajaMsg] = useState('');
  const [titularidad, setTitularidad] = useState(null);
  const [titularidadBusy, setTitularidadBusy] = useState(false);
  const [titularidadMsg, setTitularidadMsg] = useState('');
  const [titularidadHits, setTitularidadHits] = useState([]);
  const [titularidadSearch, setTitularidadSearch] = useState(false);
  const [householdPayments, setHouseholdPayments] = useState([]);
  const [householdExtras, setHouseholdExtras] = useState([]);
  const [householdReady, setHouseholdReady] = useState(false);
  const [householdEpoch, setHouseholdEpoch] = useState(0);
  const [groupPrincipal, setGroupPrincipal] = useState({ memberId: '', number: '' });
  const [enrollments, setEnrollments] = useState(null);
  const coloniaEnrollments = enrollments && enrollments.memberId === member?.id ? enrollments.rows : NO_ENROLLMENTS;
  const [accountExtras, setAccountExtras] = useState({ pileta: [], colonia: [] });
  const [attendanceRows, setAttendanceRows] = useState({ pileta: [], colonia: [], ready: false });
  const profileBodyRef = useRef(null);
  const [fichaPdfBusy, setFichaPdfBusy] = useState(false);
  const [duesAdjustments, setDuesAdjustments] = useState(null);
  const [planReload, setPlanReload] = useState(0);
  const familyPlanState = useFamilyReinstatementPlan(member, { reloadToken: planReload });
  const [lilaCorte, setLilaCorte] = useState(null);
  const setMembersRef = useRef(setMembers);
  useEffect(() => { setMembersRef.current = setMembers; }, [setMembers]);
  const [searchParams, setSearchParams] = useSearchParams();
  const needLedger = !selfService && (section === 'movimientos' || section === 'trazabilidad');
  const { version: cobrosSnapshotVersion } = useSnapshots(
    needLedger ? ['accessinCobranzas', 'accessinDetailedCurrentAccounts'] : []
  );
  const hideCurrentAccount = selfService && !showCurrentAccounts;
  const allowEdit = canEditMember && Boolean(updateMember || setMembers);
  const visibleSections = SECTIONS.filter((s) => {
    if (s.memberOnly && !selfService) return false;
    if (hideCurrentAccount && (s.id === 'movimientos' || s.id === 'cuenta')) return false;
    if (!allowEdit && s.id === 'editar') return false;
    return true;
  });
  const canCollect = !selfService && Boolean(setMembers || updateMember);
  const canRegularize = !selfService && isSupabaseConfigured && canAdjustMemberBalance({ roles, role });
  const canCorrectDebt = !selfService && isSupabaseConfigured && canManageFrozenDuesAgreement({ roles, role });
  const disciplineOptions = useMemo(() => {
    const fromCatalog = getDisciplineOptions(disciplineCatalog);
    return fromCatalog.length ? fromCatalog : DISCIPLINE_OPTIONS;
  }, [disciplineCatalog]);

  useEffect(() => {
    if (selfService || !member?.memberId || !isSupabaseConfigured) {
      setLilaCorte(null);
      return undefined;
    }
    let cancelled = false;
    Promise.all([
      repos.getLilaDeudaAnterior(member.memberId).catch(() => null),
      repos.getLilaGrupoFamiliar(member.memberId).catch(() => null),
    ]).then(([deuda, grupo]) => {
      if (!cancelled) setLilaCorte({ deuda, grupo });
    }).catch(() => {
      if (!cancelled) setLilaCorte(null);
    });
    return () => { cancelled = true; };
  }, [selfService, member?.memberId]);

  useEffect(() => {
    if (selfService || !memberProp?.id || !isSupabaseConfigured) {
      setDuesBooks(null);
      setDuesAdjustments(null);
      return undefined;
    }
    let cancelled = false;
    const number = memberNumberOf(memberProp) || memberProp.memberId;
    const request = { memberId: memberProp.id, updatedAt: memberProp.updatedAt, revision: memberRevision, bookRevision, number };
    readProfileAccount(memberProp).then((fresh) => {
      if (cancelled) return;
      setDuesAdjustments(fresh.duesPeriodAdjustments);
      setDuesBooks({ ...request, member: fresh, lines: fresh.feeLedgerLines, agreement: fresh.frozenDuesAgreement });
    }).catch((error) => {
      if (!cancelled) setDuesBooks({ ...request, error: error?.message || 'No se pudo actualizar la ficha.', lines: [] });
    });
    return () => { cancelled = true; };
  }, [selfService, memberProp?.id, memberProp?.memberId, memberProp?.updatedAt, memberRevision, bookRevision]);

  const profileMemberId = memberNumberOf(member) || String(member?.memberId || member?.id || '');
  useEffect(() => {
    setSection('ficha');
    setEditForm(null);
    setEditMsg('');
    setCollectOpen(false);
    setCorrectionOpen(false);
    setCollectFlash('');
    setCardMember(null);
    setFamilyEdit(null);
    setFamilyEditMsg('');
  }, [profileMemberId]);

  useEffect(() => {
    if (selfService || !member || searchParams.get('cobrar') !== '1') return undefined;
    if (canCollect && !isDuesExemptMember(member) && !isFamilyDependent(member)) {
      setCollectOpen(true);
    }
    setSearchParams((prev) => {
      if (prev.get('cobrar') !== '1') return prev;
      const next = new URLSearchParams(prev);
      next.delete('cobrar');
      return next;
    }, { replace: true });
    return undefined;
  }, [member?.memberId, selfService, searchParams, setSearchParams, canCollect]);

  useEffect(() => {
    if (!member || searchParams.get('editar') !== '1') return undefined;
    if (!allowEdit) return undefined;
    setSection('editar');
    setEditForm(editFormFromMember(member, disciplineOptions));
    setEditMsg('');
    setSearchParams((prev) => {
      if (prev.get('editar') !== '1') return prev;
      const next = new URLSearchParams(prev);
      next.delete('editar');
      return next;
    }, { replace: true });
    return undefined;
  }, [member?.memberId, allowEdit, searchParams, setSearchParams, disciplineOptions]);

  const householdPrincipal = (
    groupPrincipal.memberId === String(member?.memberId || '') && groupPrincipal.number
  ) ? groupPrincipal.number : (familyPrincipalOf(member) || memberNumberOf(member));

  /** Grupo familiar solo desde Supabase (titular + integrantes). Sin padrón local. */
  useEffect(() => {
    if (!member) return undefined;
    const principal = householdPrincipal;
    if (!principal) {
      setHouseholdExtras([]);
      setHouseholdReady(true);
      return undefined;
    }
    let cancelled = false;
    setHouseholdReady(false);
    setHouseholdExtras([]);

    (async () => {
      try {
        if (typeof repos.listHouseholdByPrincipal !== 'function') {
          if (!cancelled) {
            setHouseholdExtras([]);
            setHouseholdReady(true);
          }
          return;
        }
        const rows = await repos.listHouseholdByPrincipal(principal);
        if (cancelled) return;
        let list = Array.isArray(rows) ? rows : [];
        if (list.length && typeof repos.listFamilyGroupMoves === 'function') {
          try {
            const moves = await repos.listFamilyGroupMoves(list.map((row) => row.id));
            const byId = new Map((moves || []).map((row) => [row.id, row.history]));
            list = list.map((row) => {
              const history = byId.get(row.id);
              if (!Array.isArray(history) || !history.length) return row;
              return {
                ...row,
                meta: { ...(row.meta || {}), familyGroupHistory: history },
              };
            });
          } catch {
            /* el grupo se muestra igual si el historial no llega */
          }
        }
        if (cancelled) return;
        setHouseholdExtras(list);
        const push = setMembersRef.current;
        if (list.length && typeof push === 'function') {
          push((prev) => attachHouseholdToMembers(
            applyMemberListRefresh(prev || [], list, { done: false }),
          ));
        }
      } catch {
        if (!cancelled) setHouseholdExtras([]);
      } finally {
        if (!cancelled) setHouseholdReady(true);
      }
    })();

    return () => { cancelled = true; };
  }, [member?.memberId, member?.updatedAt, memberRevision, householdPrincipal, householdEpoch]);

  /** Colonia del hogar (cuenta independiente; no toca outstanding_balance). */
  useEffect(() => {
    if (!member?.id || !isSupabaseConfigured) {
      setEnrollments(null);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        if (typeof repos.coloniaListForMember !== 'function') {
          if (!cancelled) setEnrollments(null);
          return;
        }
        const res = await repos.coloniaListForMember(member.id);
        if (!cancelled) setEnrollments({ memberId: member.id, rows: res?.enrollments || [] });
      } catch {
        if (!cancelled) setEnrollments(null);
      }
    })();
    return () => { cancelled = true; };
  }, [member?.id, householdEpoch]);

  useEffect(() => {
    if (!member?.id || !isSupabaseConfigured || (section !== 'cuenta' && section !== 'asistencia')) return undefined;
    let cancelled = false;
    const enrollmentIds = (coloniaEnrollments || []).map((row) => row.id || row.enrollment_id).filter(Boolean);
    setAttendanceRows((prev) => ({ ...prev, ready: false }));
    Promise.all([
      typeof repos.listMemberPoolAccesses === 'function'
        ? repos.listMemberPoolAccesses(member.id, member.memberId).catch(() => [])
        : Promise.resolve([]),
      enrollmentIds.length && typeof repos.listColoniaPaymentsForEnrollments === 'function'
        ? repos.listColoniaPaymentsForEnrollments(enrollmentIds).catch(() => [])
        : Promise.resolve([]),
      enrollmentIds.length && typeof repos.listColoniaAttendanceForEnrollments === 'function'
        ? repos.listColoniaAttendanceForEnrollments(enrollmentIds).catch(() => [])
        : Promise.resolve([]),
    ]).then(([pileta, coloniaPays, coloniaDays]) => {
      if (cancelled) return;
      setAccountExtras({ memberId: member.id, pileta: pileta || [], colonia: coloniaPays || [] });
      setAttendanceRows({ memberId: member.id, pileta: pileta || [], colonia: coloniaDays || [], ready: true });
    });
    return () => { cancelled = true; };
  }, [section, member?.id, member?.memberId, coloniaEnrollments]);

  const recoverySearch = titularidad?.recovery === true;
  const titularidadQuery = titularidad?.query || '';
  useEffect(() => {
    if (!titularidad?.step || titularidad.step === 'menu') {
      setTitularidadHits([]);
      setTitularidadSearch(false);
      return undefined;
    }
    const raw = String(titularidadQuery || '').trim();
    const digits = raw.replace(/\D/g, '');
    const enough = raw.length >= 2 || digits.length >= 2;
    const search = recoverySearch ? repos.searchMembersHistorical : repos.searchMembersDirectory;
    if (!enough || !isSupabaseConfigured || typeof search !== 'function') {
      setTitularidadHits([]);
      setTitularidadSearch(false);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setTitularidadSearch(true);
      search(raw, { limit: 8 })
        .then((rows) => {
          if (!cancelled) setTitularidadHits(rows || []);
        })
        .catch((err) => {
          if (!cancelled) {
            setTitularidadHits([]);
            if (recoverySearch) setTitularidadMsg(err?.message || 'No se pudo consultar el padrón.');
          }
        })
        .finally(() => {
          if (!cancelled) setTitularidadSearch(false);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [titularidad?.step, titularidadQuery, recoverySearch]);

  const familyGroup = useMemo(() => {
    const titular = householdExtras.find((row) => memberNumberOf(row) === householdPrincipal)
      || householdExtras.find((row) => !isFamilyDependent(row))
      || null;
    const titularId = memberNumberOf(titular) || householdPrincipal;
    // El RPC ya acota al hogar; ocultamos bajas del desglose vivo.
    const dependents = householdExtras.filter((row) => (
      memberNumberOf(row) !== titularId && isFamilyGroupVisibleMember(row)
    ));
    return {
      titular,
      members: dependents.map((row) => householdMemberAsAdherent(row)),
    };
  }, [householdExtras, householdPrincipal]);

  const shownGroupName = familyGroup.titular?.familyGroupName
    || householdExtras.find((row) => row.familyGroupName)?.familyGroupName
    || member?.familyGroupName
    || '';

  const familyRows = useMemo(() => {
    if (!householdReady) return [];
    if (!householdExtras.length) return [];
    const titular = familyGroup.titular;
    const titularRow = titular
      ? [householdMemberAsAdherent(titular, 'Titular')]
      : [];
    return uniqueFamilyMembers([
      ...titularRow,
      ...(familyGroup.members || []),
    ]);
  }, [householdReady, householdExtras.length, familyGroup.titular, familyGroup.members]);

  const familyMoves = useMemo(() => {
    const rows = [];
    for (const person of householdExtras || []) {
      const list = person?.meta?.familyGroupHistory;
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        rows.push({
          ...item,
          who: person?.name || memberNumberOf(person) || 'Socio',
        });
      }
    }
    return rows
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, 6);
  }, [householdExtras]);

  const groupBajaMembers = useMemo(
    () => householdMembersForGroupBaja(householdExtras),
    [householdExtras],
  );

  const familySource = householdExtras;
  const canEditFamily = !selfService && allowEdit;
  const canChangeTitularidad = canEditFamily && canChangeHouseholdTitularidad({ roles, role });
  const householdHealth = useMemo(
    () => assessHouseholdIntegrity({
      member,
      householdRows: householdReady ? householdExtras : [],
    }),
    [member, householdReady, householdExtras],
  );
  const tiers = useMemo(() => getActiveTiers(tierCatalog), [tierCatalog]);
  const detachTiers = useMemo(
    () => tiers.filter((t) => !isHouseholdIntegranteTierId(t.id)),
    [tiers],
  );
  const defaultFamilyTier = useMemo(
    () => householdIntegranteTierFor(familyGroup.titular?.tier || member?.tier),
    [familyGroup.titular?.tier, member?.tier],
  );
  const lockedFamilyTier = titularTierCarriesFamilyGroup(familyGroup.titular?.tier || member?.tier)
    ? defaultFamilyTier
    : '';

  const commitFamilyMemberBaja = async (person, payload) => {
    const presentedOn = payload.presentedOn || todayISODateAR();
    const savedMember = isSupabaseConfigured && typeof repos.commitMemberBaja === 'function'
      ? await repos.commitMemberBaja(person, {
        reasonId: payload.reasonId,
        reasonLabel: payload.reasonLabel || lifecycleReasonLabel('delete', payload.reasonId),
        detail: payload.detail,
        actorName,
        actorId,
        actorEmail: user?.email || '',
        presentedOn,
        amount: payload.amount,
      })
      : null;
    if (!savedMember) {
      if (typeof updateMember !== 'function') return person;
      const prepared = prepareFamilyMemberForBaja(person);
      const nextMeta = buildLifecycleMeta(collectMemberMeta(prepared), {
        action: 'delete',
        reasonId: payload.reasonId,
        reasonLabel: payload.reasonLabel || lifecycleReasonLabel('delete', payload.reasonId),
        detail: payload.detail,
        actorName,
        actorId,
        actorEmail: user?.email || '',
        presentedOn,
        amount: payload.amount,
      });
      const next = {
        ...prepared,
        status: nextMeta.pendingBaja ? 'active' : 'inactive',
        meta: nextMeta,
        bajaMotivo: nextMeta.bajaMotivo,
        bajaFecha: nextMeta.bajaFecha,
        pendingBaja: nextMeta.pendingBaja,
      };
      return updateMember(next) || next;
    }
    if (typeof setMembers === 'function' && savedMember) {
      const id = memberNumberOf(savedMember);
      setMembers((prev) => (prev || []).map((row) => (
        memberNumberOf(row) === id ? { ...row, ...savedMember } : row
      )));
    }
    return savedMember;
  };

  const commitHouseholdGroupBaja = async (payload) => {
    const people = householdMembersForGroupBaja(householdExtras);
    if (people.length < 2) {
      throw new Error('El grupo necesita al titular y al menos un integrante.');
    }
    const presentedOn = payload.presentedOn || todayISODateAR();
    const effective = bajaEffectiveOn(presentedOn);
    const pending = Boolean(effective && effective > presentedOn);
    const note = String(payload.detail || '').trim();
    const detail = payload.reasonId === 'grupo' || /grupo familiar completo/i.test(note)
      ? note
      : [note, 'Grupo familiar completo'].filter(Boolean).join('. ');
    const savedRows = [];
    for (const person of people) {
      const status = pending ? 'active' : 'inactive';
      const lifecycle = {
        status,
        action: 'delete',
        reasonId: payload.reasonId,
        reasonLabel: payload.reasonLabel,
        detail,
        actorName,
        actorId,
        actorEmail: user?.email || '',
        presentedOn,
        amount: person.outstandingBalance || 0,
      };
      let saved = person;
      if (isSupabaseConfigured && typeof repos.setMemberLifecycle === 'function') {
        saved = await repos.setMemberLifecycle(person, lifecycle) || person;
      } else if (typeof updateMember === 'function') {
        const nextMeta = buildLifecycleMeta(collectMemberMeta(person), lifecycle);
        const next = {
          ...person,
          status,
          meta: nextMeta,
          bajaMotivo: nextMeta.bajaMotivo,
          bajaFecha: nextMeta.bajaFecha,
          bajaPresentada: nextMeta.bajaPresentada,
          bajaMonto: nextMeta.bajaMonto,
          bajaDetail: nextMeta.bajaDetail,
          bajaKind: nextMeta.bajaKind,
          bajaActorName: nextMeta.bajaActorName,
          pendingBaja: nextMeta.pendingBaja,
        };
        saved = await updateMember(next) || next;
      }
      savedRows.push(saved);
    }
    if (typeof setMembers === 'function' && savedRows.length) {
      const byNumber = new Map(savedRows.map((row) => [memberNumberOf(row), row]));
      setMembers((prev) => (prev || []).map((row) => {
        const saved = byNumber.get(memberNumberOf(row));
        return saved ? { ...row, ...saved } : row;
      }));
    }
    return { savedRows, effective, pending };
  };

  const openAddFamily = useCallback(() => {
    setFamilyEditMsg('');
    setFamilyEdit({
      isNew: true,
      source: null,
      adherentId: null,
      form: {
        name: '',
        documentNumber: '',
        birthDate: '',
        phone: '',
        email: '',
        tier: defaultFamilyTier,
        disciplines: [],
        photo: '',
        relationship: 'Grupo familiar',
        id: crypto.randomUUID(),
        memberId: isSupabaseConfigured ? '' : allocateNextMemberNumber(members),
        regularidadStart: false,
        regularidadEnd: false,
      },
    });
  }, [defaultFamilyTier, members]);

  useEffect(() => {
    if (!profileMemberId || !canEditFamily || searchParams.get('agregarIntegrante') !== '1') return;
    setSection('familia');
    openAddFamily();
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('agregarIntegrante');
      return next;
    }, { replace: true });
  }, [profileMemberId, canEditFamily, searchParams, openAddFamily, setSearchParams]);

  useEffect(() => {
    if (!profileMemberId || !canChangeTitularidad || searchParams.get('recuperarGrupo') !== '1') return;
    setSection('familia');
    setTitularidadMsg('');
    setTitularidad({ step: 'sumar', recovery: true, query: '', host: null, reason: '' });
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('recuperarGrupo');
      return next;
    }, { replace: true });
  }, [profileMemberId, canChangeTitularidad, searchParams, setSearchParams]);

  const traceFamilyMove = async (person, next) => {
    const entry = next?.meta?.familyGroupCorrection;
    if (!entry) return;
    await audit('family_group_move', 'members', person?.id || next?.id || null, {
      memberNumber: memberNumberOf(person) || entry.memberNumber || null,
      name: person?.name || null,
      kind: entry.kind || null,
      from: entry.from,
      to: entry.to,
      reason: entry.reason,
      by: entry.by,
      at: entry.at,
      groupName: next?.familyGroupName || null,
    });
  };

  const openTitularidad = () => {
    if (!canChangeTitularidad) return;
    setTitularidadMsg('');
    setTitularidad({ step: 'menu', query: '', host: null, reason: '' });
  };

  const saveTitularidad = async () => {
    if (!canChangeTitularidad || !updateMember || titularidadBusy || !titularidad || titularidad.step === 'menu') return;
    const reason = String(titularidad.reason || '').trim();
    if (reason.length < 8) {
      setTitularidadMsg('Falta el motivo (mínimo 8 caracteres).');
      return;
    }
    if (!titularidad.host) {
      setTitularidadMsg('Elegí un socio de la lista. La búsqueda sale de la base.');
      return;
    }
    const actorName = user?.fullName || user?.name || 'Administración';
    setTitularidadBusy(true);
    setTitularidadMsg('');
    try {
      const number = memberNumberOf(titularidad.host);
      const loadPerson = async (person) => {
        const id = memberNumberOf(person);
        if (!id || typeof repos.getMemberByNumber !== 'function') return person;
        const full = await repos.getMemberByNumber(id).catch(() => null);
        if (!full) {
          if (isSupabaseConfigured) {
            throw new Error('No se pudo leer la ficha en la base. No se cambió el grupo.');
          }
          return person;
        }
        return {
          ...person,
          ...full,
          meta: { ...(person?.meta || {}), ...(full.meta || {}) },
        };
      };
      const target = await loadPerson(titularidad.host);
      if (titularidad.step === 'numero') {
        const groupName = groupNameWithNumber(shownGroupName, number, target.name);
        const people = [];
        const seen = new Set();
        for (const row of [...(householdExtras || []), target]) {
          const id = memberNumberOf(row);
          if (!id || seen.has(id)) continue;
          seen.add(id);
          people.push(memberNumberOf(row) === number ? target : await loadPerson(row));
        }
        for (const person of people) {
          const next = assignHouseholdPrincipal(person, {
            principalNumber: number,
            groupName,
            reason,
            actorName,
          });
          if (next !== person) {
            await updateMember(next);
            await traceFamilyMove(person, next);
          }
        }
        setGroupPrincipal({ memberId: String(member?.memberId || ''), number });
      } else {
        if ((familyRows || []).some((row) => memberNumberOf(row) === number)) {
          throw new Error('Esa persona ya está en este grupo.');
        }
        if (titularidad.recovery) {
          if (isHistoricalDuplicateMember(target) || /fallec|defunci|difunt/i.test([target.bajaMotivo, target.meta?.bajaMotivo, target.meta?.bajaKind].join(' '))) {
            throw new Error('La ficha es histórica o registra fallecimiento. Revisá su identidad antes de vincularla.');
          }
          if (isOperationalMember(target) && !isOperationalMember(member)) {
            throw new Error('Esta persona está activa. Primero reincorporá al titular para conservar el acceso del integrante.');
          }
          const prior = familyPrincipalOf(target);
          if (householdPrincipal !== profileMemberId || (prior && prior !== number)) {
            throw new Error('La ficha pertenece a otro titular. Revisá el vínculo en la sección Familia.');
          }
          if (await repos.hasHouseholdDependents(number)) {
            throw new Error('Esta persona tiene integrantes a cargo. Revisá su grupo antes de vincularla.');
          }
        }
        const next = correctedFamilyLink(target, {
          principalNumber: householdPrincipal,
          groupName: shownGroupName || `Grupo ${householdPrincipal}`,
          reason,
          actorName,
        });
        const saved = await updateMember(next);
        if (titularidad.recovery && (!saved || familyPrincipalOf(saved) !== householdPrincipal)) {
          throw new Error('La base no confirmó el vínculo. Consultá nuevamente la ficha.');
        }
        await traceFamilyMove(target, next);
      }
      setTitularidad(null);
      setHouseholdEpoch((n) => n + 1);
    } catch (err) {
      setTitularidadMsg(err?.message || 'No se pudo cambiar la titularidad.');
    } finally {
      setTitularidadBusy(false);
    }
  };

  const persistNewFamilyMember = async (form) => {
    const host = familyGroup.titular || member;
    const principalId = householdPrincipal || familyPrincipalOf(host) || memberNumberOf(host);
    const requested = String(form.memberId || '').trim();
    if (isSupabaseConfigured) {
      const certs = applyRegularidadForm({}, form);
      const rows = await repos.persistAltaHousehold(principalId, { ...form, regularidadCertificates: certs.regularidadCertificates });
      setMembers?.(prev => [...rows, ...prev.filter(row => row.id !== rows[0].id)], { alreadyPersisted: true });
      return null;
    }
    const memberId = requested || allocateNextMemberNumber(members);
    if (findMemberByNumber(members, memberId)) return 'Ya existe un socio con esa credencial.';
    const groupName = host?.familyGroupName || member?.familyGroupName || `Grupo ${principalId}`;
    const principalNum = Number.parseInt(principalId, 10);
    const familyPrincipalNumber = Number.isFinite(principalNum) ? principalNum : principalId;
    const withCerts = applyRegularidadForm({}, form);
    const hostTier = host?.tier || member?.tier;
    const tier = titularTierCarriesFamilyGroup(hostTier)
      ? householdIntegranteTierFor(hostTier)
      : (form.tier || defaultFamilyTier);
    const newMember = {
      name: String(form.name || '').trim(),
      memberId,
      documentType: 'DNI',
      documentNumber: form.documentNumber || '',
      birthDate: form.birthDate || '',
      phone: form.phone || '',
      email: form.email || '',
      address: host?.address || member?.address || '',
      city: host?.city || member?.city || '',
      province: host?.province || member?.province || '',
      postalCode: host?.postalCode || member?.postalCode || '',
      tier,
      disciplines: form.disciplines || [],
      photo: form.photo || '',
      relationship: form.relationship || 'Grupo familiar',
      status: 'active',
      joinDate: todayISODateAR(),
      outstandingBalance: 0,
      yearsActive: 0,
      paymentMethod: host?.paymentMethod || member?.paymentMethod || '',
      familyPrincipalNumber,
      familyGroupName: groupName,
      adherents: [],
      regularidadCertificates: withCerts.regularidadCertificates,
      meta: collectMemberMeta({
        familyPrincipalNumber,
        familyGroupName: groupName,
        regularidadCertificates: withCerts.regularidadCertificates,
      }),
    };

    if (setMembers) {
      setMembers((prev) => [newMember, ...(prev || [])]);
    } else if (updateMember) {
      updateMember({
        ...host,
        adherents: [
          ...(host.adherents || []),
          {
            id: `adh-${Date.now()}`,
            name: newMember.name,
            relationship: newMember.relationship,
            documentNumber: newMember.documentNumber,
            birthDate: newMember.birthDate,
            phone: newMember.phone,
            email: newMember.email,
            tier: newMember.tier,
            disciplines: newMember.disciplines,
            photo: newMember.photo,
            status: 'active',
            outstandingBalance: 0,
            regularidadCertificates: withCerts.regularidadCertificates,
          },
        ],
        updatedAt: new Date().toISOString(),
      });
    }
    if (host && !familyPrincipalOf(host) && updateMember) {
      updateMember({
        ...host,
        familyPrincipalNumber,
        familyGroupName: groupName,
        updatedAt: new Date().toISOString(),
      });
    }
    return null;
  };

  const movements = useMemo(() => {
    if (!member) return [];
    return (journalEntries || [])
      .filter((entry) => journalEntryBelongsToMember(entry, member) && !isDuesCollectionJournal(entry))
      .slice()
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [journalEntries, member]);

  const entries = useMemo(() => {
    if (!member) return [];
    return (entryLogs || [])
      .filter((e) => e.memberId === member.memberId)
      .slice()
      .sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`));
  }, [entryLogs, member]);

  const bookings = useMemo(() => {
    if (!member) return [];
    return (reservations || [])
      .filter((r) => r.memberId === member.memberId || r.memberName === member.name)
      .slice()
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }, [reservations, member]);

  const memberClaims = useMemo(() => {
    if (!member) return [];
    return (claims || []).filter((c) => c.memberId === member.memberId);
  }, [claims, member]);

  const memberMessages = useMemo(() => {
    if (!member) return [];
    return (messages || []).filter(
      (m) => m.recipientId === member.memberId || m.senderId === member.memberId
    );
  }, [messages, member]);

  const householdNumbers = useMemo(() => {
    const nums = new Set();
    const add = (value) => {
      const n = String(value || '').replace(/\D/g, '');
      if (!n) return;
      nums.add(n);
      nums.add(String(Number(n)));
      if (n.length < 6) nums.add(n.padStart(5, '0'));
      if (n.length < 6) nums.add(n.padStart(6, '0'));
    };
    add(member?.memberId);
    add(familyPrincipalOf(member));
    add(memberNumberOf(familyGroup.titular));
    (familyRows || []).forEach((row) => add(row.memberId));
    return [...nums];
  }, [member, familyGroup.titular, familyRows]);

  const householdKey = householdNumbers.join('|');
  useEffect(() => {
    const numbers = householdKey ? householdKey.split('|') : [];
    if (selfService || !numbers.length) {
      setHouseholdPayments([]);
      return undefined;
    }
    if (section !== 'movimientos' && section !== 'trazabilidad') return undefined;
    let cancelled = false;
    setHouseholdPayments([]);
    Promise.all(
      numbers.map((n) => repos.getMemberByNumber(n, { withPayments: true }).catch(() => null))
    ).then((rows) => {
      if (cancelled) return;
      setHouseholdPayments(rows.flatMap((m) => m?.paymentHistory || []));
    });
    return () => { cancelled = true; };
  }, [selfService, householdKey, section]);

  const timeline = useMemo(() => {
    if (section !== 'trazabilidad' || !member) return [];
    const items = [];
    const tierName = getTierDisplayName(member.tier, tierCatalog);

    const joinIso = effectiveJoinDate(member);
    const altaActor = String(
      member.meta?.altaActorName
      || member.altaActorName
      || member.meta?.registeredByName
      || '',
    ).trim();
    items.push({
      when: joinIso ? formatShortDate(joinIso) : 'Alta',
      title: 'Alta de socio titular',
      detail: joinIso
        ? `Categoría ${tierName} · Credencial ${member.memberId}`
        : `Categoría ${tierName} · Credencial ${member.memberId} · fecha de ingreso sin dato`,
      actorName: altaActor,
      tone: 'ok',
      sort: joinIso || '1970-01-01',
    });

    movements.forEach((e) => {
      const amount = (e.lines || []).find((l) => l.type === 'debit')?.amount;
      items.push({
        when: formatShortDate(e.date),
        title: e.description,
        detail: amount != null ? formatCurrency(amount) : null,
        actorName: e.createdByName || e.recordedByName || '',
        tone: 'neutral',
        sort: e.date,
      });
    });

    const seenCobros = new Set();
    const pushCobro = (p) => {
      const key = `${String(p.date || '').slice(0, 10)}|${Number(p.amount) || 0}`;
      if (seenCobros.has(key)) return;
      seenCobros.add(key);
      items.push({
        when: formatPaymentWhen(p),
        title: p.concept || `Cobro · ${duesMethodLabel(p.method, p.bankName)}`,
        detail: [
          formatCurrency(p.amount),
          duesMethodLabel(p.method, p.bankName),
          p.receiptNumber || p.receipt || p.receiptId,
          p.receiptName ? `Comp. ${p.receiptName}` : null,
        ].filter(Boolean).join(' · '),
        actorName: String(p.recordedByName || '').trim(),
        tone: 'ok',
        sort: paymentWhenStamp(p) || p.date || '',
      });
    };
    (member.paymentHistory || []).forEach(pushCobro);
    householdPayments.forEach(pushCobro);
    const paymentsByDayAmount = new Map();
    [...(member.paymentHistory || []), ...householdPayments].forEach((p) => {
      const key = `${String(p.date || '').slice(0, 10)}|${Number(p.amount) || 0}`;
      if (p.time || p.paidAt || p.createdAt || p.recordedByName) paymentsByDayAmount.set(key, p);
    });
    const liveCobranzas = accessinCobranzas.length
      ? accessinCobranzas
      : cobranzasSeed().ACCESSIN_COBRANZAS;
    filterAccessinCobranzas(liveCobranzas, {
      memberNumbers: householdNumbers,
    }).forEach((row) => {
      const isCuota = row.type === 'Cuotas' || /cuota/i.test(String(row.concept || ''));
      if (!isCuota) return;
      const key = `${String(row.date || '').slice(0, 10)}|${Number(row.amount) || 0}`;
      const timed = paymentsByDayAmount.get(key);
      pushCobro({
        date: row.date,
        amount: row.amount,
        method: row.paymentMethod,
        bankName: row.bankName,
        concept: row.concept || 'Cobro de cuota',
        receiptNumber: row.receiptId,
        time: row.time || timed?.time || '',
        paidAt: row.paidAt || timed?.paidAt || null,
        createdAt: row.createdAt || timed?.createdAt || null,
        recordedByName: timed?.recordedByName || '',
        recordedBy: timed?.recordedBy || null,
      });
    });
    householdNumbers.forEach((n) => {
      buildDetailedCcAccountEntries(n)
        .filter((e) => e.type === 'pago')
        .forEach((e) => {
          const key = `${String(e.date || '').slice(0, 10)}|${Math.abs(Number(e.value) || 0)}`;
          const timed = paymentsByDayAmount.get(key);
          pushCobro({
            date: e.date,
            amount: Math.abs(Number(e.value) || 0),
            concept: e.description ? `Cobro de cuota · ${e.description}` : 'Cobro de cuota',
            method: (e.paymentMethods || [])[0]?.method || '',
            receiptNumber: e.accessinId ? String(e.accessinId) : '',
            recordedByName: timed?.recordedByName || e.recordedByName || '',
            recordedBy: timed?.recordedBy || e.recordedBy || null,
          });
        });
    });

    entries.forEach((e) => {
      items.push({
        when: `${formatShortDate(e.date)} ${e.time || ''}`.trim(),
        title: e.status === 'granted' ? 'Ingreso al club autorizado' : 'Ingreso denegado',
        detail: e.notes || e.role,
        actorName: e.operator || '',
        tone: e.status === 'granted' ? 'ok' : 'danger',
        sort: `${e.date}T${e.time || '00:00'}`,
      });
    });

    bookings.forEach((r) => {
      items.push({
        when: formatShortDate(r.date),
        title: `Reserva · ${r.facilityName || r.facilityId}`,
        detail: `${r.time || ''} · ${r.status}`,
        actorName: r.recordedByName || '',
        tone: r.status === 'confirmed' ? 'ok' : 'warn',
        sort: `${r.date}T${r.time || '00:00'}`,
      });
    });

    memberClaims.forEach((c) => {
      items.push({
        when: formatShortDate(c.date),
        title: `Reclamo · ${c.title || c.subject || 'Sin asunto'}`,
        detail: [c.status, c.assignedStaff ? `Asignado: ${c.assignedStaff}` : null].filter(Boolean).join(' · '),
        actorName: c.recordedByName || c.createdByName || c.assignedStaff || '',
        tone: c.status === 'resolved' ? 'ok' : 'warn',
        sort: c.date,
      });
    });

    const history = member.meta?.lifecycleHistory || member.lifecycleHistory || [];
    history.forEach((h) => {
      const titles = {
        suspend: 'Suspensión de cuenta',
        activate: 'Reactivación de cuenta',
        delete: 'Baja del padrón',
      };
      const at = h.at || '';
      items.push({
        when: at ? formatInstantAR(at) : '—',
        title: titles[h.action] || `Cambio de estado (${h.action})`,
        detail: [h.reason, h.detail, h.action === 'activate' && h.previousBajaFecha
          ? `Baja anterior del ${formatShortDate(h.previousBajaFecha)}` : null].filter(Boolean).join(' · ') || null,
        actorName: h.actorName || '',
        tone: h.action === 'activate' ? 'ok' : 'danger',
        sort: at || '1970-01-01',
      });
    });

    const profileEdits = member.meta?.profileEditHistory || member.profileEditHistory || [];
    profileEdits.forEach((h) => {
      const at = h.at || '';
      const fieldBits = (h.changes || []).slice(0, 4).map((c) => (
        `${c.label}: ${c.from} → ${c.to}`
      ));
      const extra = (h.changes || []).length > 4
        ? `+${(h.changes || []).length - 4} más`
        : null;
      items.push({
        when: at ? formatDateTimeAR(at.slice(0, 10), at.slice(11, 16)) || formatShortDate(at.slice(0, 10)) : '—',
        title: h.source === 'portal' ? 'Edición desde el portal' : 'Edición de ficha',
        detail: [fieldBits.join(' · ') || 'Datos actualizados', extra].filter(Boolean).join(' · '),
        actorName: h.actorName || '',
        tone: 'ok',
        sort: at || '1970-01-01',
      });
    });

    if (member.meta?.portalProvisionedAt) {
      const at = member.meta.portalProvisionedAt;
      items.push({
        when: formatDateTimeAR(at.slice(0, 10), at.slice(11, 16)) || formatShortDate(at.slice(0, 10)),
        title: 'Acceso portal generado',
        detail: member.meta.portalUsername ? `usuario ${member.meta.portalUsername}` : null,
        actorName: member.meta.portalProvisionedBy || '',
        tone: 'ok',
        sort: at,
      });
    }

    return items.sort((a, b) => String(b.sort).localeCompare(String(a.sort)));
  }, [section, member, movements, entries, bookings, memberClaims, formatCurrency, tierCatalog, accessinCobranzas, householdNumbers, householdPayments, cobrosSnapshotVersion]);

  const gate = usePoolGateHolder(member, member?.outstandingBalance);
  if (!member) {
    return (
      <div className="glass-card fade-in member-profile">
        <Empty text="Socio no encontrado." />
        <button type="button" className="btn btn-secondary" onClick={onBack} style={{ marginTop: '1rem' }}>
          Volver al padrón
        </button>
      </div>
    );
  }

  const handleConfirmCollect = async (payload) => {
    if (payload?.alreadyApplied) {
      if (isSupabaseConfigured && member.id) {
        const fresh = await readProfileAccount(member);
        setMembers?.(previous => (previous || []).map(row => row.id === fresh.id ? { ...row, ...fresh } : row), { alreadyPersisted: true });
        setDuesBooks(null); setBookRevision(value => value + 1);
      }
      setPlanReload((value) => value + 1);
      setCollectOpen(false);
      setSection('movimientos');
      setCollectFlash('Pago de Mercado Pago acreditado en la cuenta.');
      window.setTimeout(() => setCollectFlash(''), 5000);
      return;
    }
    const result = recordDuesCollection(member, { ...payload, members, paymentPlans });
    const saved = await persistDuesCollection(result, {
      setMembers,
      updateMember,
      addJournalEntry,
      onAccountEntry,
    });
    void deliverPaymentReceipt({
      member: saved?.member || result.member,
      payment: saved?.payment || result.payment,
      onSendMessage,
      kind: 'cuota',
      deliverReceipt: payload.deliverReceipt,
    });
    if (saved?.also?.payment) {
      void deliverPaymentReceipt({
        member: saved.also.member || saved.member,
        payment: saved.also.payment,
        onSendMessage,
        kind: 'cuota',
        deliverReceipt: payload.deliverReceipt,
      });
    }
    setPlanReload((value) => value + 1);
    setCollectOpen(false);
    setSection('movimientos');
    setCollectFlash(
      `Cobro registrado · ${duesMethodLabel(payload.method, payload.bankName)} · ${formatCurrency((saved?.payment || result.payment).amount)}`
    );
    window.setTimeout(() => setCollectFlash(''), 5000);
  };

  const openRegularize = async () => {
    setRegularizeError('');
    setRegularizeReason('');
    setRegularizeSnap(null);
    setRegularizeOpen(true);
    regularizeKeyRef.current = crypto.randomUUID();
    try {
      const fresh = await readProfileAccount(member);
      const lines = fresh.feeLedgerLines || [];
      const auxiliary = Math.round(lines.reduce((sum, line) => sum + (Number(line.pending) || 0), 0) * 100) / 100;
      const principal = Math.round((Number(fresh.outstandingBalance) || 0) * 100) / 100;
      setRegularizeSnap({ principal, auxiliary });
      setRegularizeAmount(String(principal > 0 ? principal : ''));
    } catch (error) {
      setRegularizeError(error?.message || 'No se pudo leer el saldo.');
    }
  };

  const submitRegularize = async () => {
    if (regularizeBusy || !regularizeSnap) return;
    const raw = Number(String(regularizeAmount).replace(',', '.'));
    if (!(raw > 0)) {
      setRegularizeError('El importe tiene que ser mayor a cero.');
      return;
    }
    setRegularizeBusy(true);
    setRegularizeError('');
    try {
      const result = await repos.regularizarDeudaAdministrativa({
        memberId: member.id,
        amount: -raw,
        expectedBalance: regularizeSnap.principal,
        expectedAuxiliary: regularizeSnap.auxiliary,
        reason: regularizeReason,
        idempotencyKey: regularizeKeyRef.current,
      });
      const fresh = await readProfileAccount(member);
      setMembers?.(previous => (previous || []).map(row => row.id === fresh.id ? { ...row, ...fresh } : row), { alreadyPersisted: true });
      setDuesBooks(null); setBookRevision(value => value + 1); setPlanReload(value => value + 1);
      setRegularizeOpen(false);
      setCollectFlash(result.already_applied
        ? 'Esa regularización ya estaba registrada.'
        : 'Deuda regularizada. No se generó un cobro.');
      window.setTimeout(() => setCollectFlash(''), 5000);
    } catch (error) {
      setRegularizeError(error?.message || 'No se pudo regularizar la deuda.');
    } finally {
      setRegularizeBusy(false);
    }
  };

  const status = STATUS_COPY[member.status] || STATUS_COPY.pending;
  const appAccess = memberAppAccess(member);
  const duesExempt = isDuesExemptMember(member);
  const duesBooksReady = (selfService || !isSupabaseConfigured || (duesBooks && !duesBooks.error)) && familyPlanState.ready;
  const duesStanding = memberDuesStandingSummary(ordinaryDuesMember({
    ...member,
    familyReinstatementPlan: familyPlanState.plan,
    ...(Array.isArray(duesAdjustments) ? { duesPeriodAdjustments: duesAdjustments } : {}),
    ...(duesBooks && !duesBooks.error ? { feeLedgerLines: duesBooks.lines, frozenDuesAgreement: duesBooks.agreement } : {}),
  }), { documentedOnly: isSupabaseConfigured });
  const balance = Number(member.outstandingBalance) || 0;
  const hasDebt = balance > 0.009;
  const heldHistory = canRegularize && duesBooks?.number === profileMemberId && !isFamilyDependent(member)
    ? unreconciledHistoricalBalance({ ...member, feeLedgerLines: duesBooks.lines, accessinHistory: accessinHistoryForMember(member) }).amount : 0;
  const debtMonthCount = (duesStanding.months || []).length;
  const debtMonthCountLabel = debtMonthCount === 1 ? '1 mes' : `${debtMonthCount} meses`;
  const quota = quotaHeadline(member);
  const poolPay = gate.ready
    ? piletaPayAccess(member, { settings: poolSettings, members: gate.holder ? [gate.holder, ...members] : members })
    : { label: gate.error ? 'Cuota social sin verificar' : 'Verificando cuota social…', detail: '' };
  const tierName = getTierDisplayName(member.tier, tierCatalog);
  const age = ageFromBirth(member.birthDate);
  const tenure = membershipTenureLabel(member);
  const dueFact = memberDueFact(member);
  const childStanding = isFamilyDependent(member)
    ? familyChildStanding(member)
    : { kind: 'ok', age: null, label: null };
  const vitalicioOffer = shouldOfferVitalicio(member);
  const pendingBaja = isPendingBaja(member);
  const debitFailed = String(member?.mpAdhesion || member?.mercadoPagoAdhesion || member?.meta?.mpAdhesion || '').toLowerCase() === 'rejected'
    || Boolean(member?.meta?.lastDebitFailedAt);
  const joinIso = effectiveJoinDate(member);
  const joinLabel = joinIso
    ? (member.joinTime
      ? formatDateTimeAR(joinIso, member.joinTime)
      : formatShortDate(joinIso))
    : null;
  const initials = (member.name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .map((n) => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const phoneHref = member.phone
    ? `https://wa.me/${String(member.phone).replace(/\D/g, '')}`
    : null;
  const shownMail = profileEmailDisplay(member.email, { selfService });
  const mailHref = shownMail.href || null;
  const addressLine = [
    member.address,
    [member.city, member.province].filter(Boolean).join(', '),
    member.postalCode ? `CP ${member.postalCode}` : null,
  ].filter(Boolean).join(' · ');
  const doc = documentParts(member.documentType, member.documentNumber);

  const downloadFichaPdf = async () => {
    if (!duesBooksReady) return;
    setFichaPdfBusy(true);
    setEditMsg('');
    try {
      const fresh = isSupabaseConfigured ? await readProfileAccount(member) : member;
      const plan = fresh.financialRevision ? fresh.familyReinstatementPlan
        : isSupabaseConfigured && typeof repos.getFamilyReinstatementPlan === 'function'
          ? await repos.getFamilyReinstatementPlan(fresh.id) : familyPlanState.plan;
      await downloadMemberFichaPdf({ ...fresh, familyReinstatementPlan: plan || null }, {
        tierCatalog,
        household: householdReady ? householdExtras : [],
        formatCurrency,
      });
    } catch (err) {
      setEditMsg(err?.message || 'No se pudo generar el PDF de la ficha.');
    } finally {
      setFichaPdfBusy(false);
    }
  };

  return (
    <div className="glass-card fade-in member-profile">
      {duesBooks?.error && <p role="alert">{duesBooks.error} <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBookRevision(n => n + 1)}>Volver a consultar la ficha</button></p>}
      {familyPlanState.error && <p role="alert">{familyPlanState.error} <button type="button" className="btn btn-secondary btn-sm" onClick={familyPlanState.reload}>Volver a consultar el plan</button></p>}
      {familyPlanState.plan?.status === 'active' && <p className="mp-balance-hint">Plan de reincorporación vigente · pendiente {formatCurrency(familyPlanState.plan.outstandingAmount)}. <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSection('plan')}>Ver calendario del plan</button></p>}
      <header className="mp-hero">
        <div className="mp-hero-main">
          <div className="mp-hero-toolbar">
            <button type="button" className="btn btn-secondary mp-tool mp-tool--back" onClick={onBack}>
              <ArrowLeft size={12} /> {backLabel}
            </button>
            <button
              type="button"
              className="btn btn-secondary mp-tool mp-tool--pdf"
              disabled={fichaPdfBusy || !member || !duesBooksReady}
              onClick={downloadFichaPdf}
              title="Descargar ficha del socio en PDF"
            >
              <FileDown size={12} aria-hidden="true" />
              {fichaPdfBusy ? 'PDF…' : 'Descargar ficha PDF'}
            </button>
            {!selfService && hasSystemAdminRole({ roles, role }) ? (
              <>
                <button
                  type="button"
                  className="btn btn-primary mp-tool mp-tool--dues"
                  onClick={() => {
                    if (String(member?.status || '').toLowerCase() !== 'active') {
                      setCollectOpen(true);
                      return;
                    }
                    navigate(`/panel/dues?cobrar=1&socio=${encodeURIComponent(profileMemberId)}`);
                  }}
                >
                  <Banknote size={13} aria-hidden="true" /> Cobrar cuota social
                </button>
                <button
                  type="button"
                  className="btn btn-secondary mp-tool mp-tool--colonia"
                  onClick={() => navigate(`/panel/colonia?seccion=inscripciones&socio=${encodeURIComponent(profileMemberId)}`)}
                >
                  <Baby size={11} aria-hidden="true" /> Inscripción colonia
                </button>
                <button
                  type="button"
                  className="btn btn-secondary mp-tool mp-tool--pool"
                  onClick={() => navigate(`/pileta?socio=${encodeURIComponent(profileMemberId)}`)}
                >
                  <Waves size={12} aria-hidden="true" /> Pagar pileta
                </button>
              </>
            ) : null}
          </div>

          <div className="mp-identity">
            <div
              className="mp-avatar"
              style={{ '--tier-ring': tierBadgeStyle(member.tier, tierCatalog).borderColor || 'var(--primary-gold)' }}
            >
              {(section === 'editar' && editForm?.photo) || member.photo ? (
                <img src={(section === 'editar' && editForm?.photo) || member.photo} alt="" />
              ) : (
                <span>{initials}</span>
              )}
            </div>
            <div className="mp-identity-copy">
              <p className="mp-kicker">Ficha del socio</p>
              <h3 className="serif-font mp-name">{member.name}</h3>
              <div className="mp-meta-row">
                <span className="mp-cred">Credencial {member.memberId}</span>
                <span className="mp-tier-pill" style={tierBadgeStyle(member.tier, tierCatalog)}>
                  {tierName}
                </span>
                <span className={`mp-status mp-status--${status.tone}`} title={status.hint}>
                  <span className="mp-status-dot" aria-hidden />
                  {status.label}
                </span>
                <span
                  className={`mp-status mp-status--${appAccess.hasAccess ? 'ok' : 'warn'}`}
                  title={appAccess.hint}
                >
                  <span className="mp-status-dot" aria-hidden />
                  {appAccess.label}
                </span>
              </div>
              {tenure ? <p className="mp-tenure">{tenure}</p> : null}
            </div>
          </div>
        </div>

        <aside
          className={`mp-balance ${hasDebt ? 'has-debt' : quota.kind === 'clear' ? 'is-clear' : 'is-off'}`}
          aria-label="Estado de cuota y pileta"
        >
          <div className="mp-balance-label">
            {hideCurrentAccount ? 'Estado de cuenta' : 'Saldo de cuenta'}
            {selfService ? null : <CurrentAccountCutNote members={members} />}
          </div>
          <div className="mp-balance-value">
            {!duesBooksReady
              ? '…'
              : hideCurrentAccount
                ? (hasDebt ? 'En administración' : (duesStanding.title || quota.title || 'Al día'))
                : balance < -0.009
                  ? `${formatCurrency(-balance)} a favor`
                  : formatCurrency(balance)}
          </div>
          <div className="mp-balance-hint">
            {!duesBooksReady
              ? 'Leyendo los meses de la ficha…'
              : hideCurrentAccount
                ? 'Consultá el detalle en administración'
                : balance < -0.009
                  ? 'Se descuenta en el próximo cobro'
                  : debtMonthCount
                    ? `${debtMonthCountLabel} documentados · Cuotas a cobrar ${formatCurrency(duesStanding.totalDebt)}`
                    : (duesStanding.hint || 'Sin cuotas sociales abiertas')}
          </div>
          {(() => {
            const meta = member?.meta && typeof member.meta === 'object' ? member.meta : {};
            const adminNotes = Object.entries(meta)
              .filter(([k, v]) => /LedgerStatus$/i.test(k) && /conciliado administrativamente/i.test(String(v || '')))
              .map(([, v]) => String(v));
            const rows = Array.isArray(meta.feeLedgerAdminReconcile) ? meta.feeLedgerAdminReconcile : [];
            if (!adminNotes.length && !rows.length) return null;
            return (
              <p className="mp-balance-pool" style={{ marginTop: '0.45rem' }}>
                Conciliado admin
                <span>
                  {[...adminNotes, ...rows.map((r) => `${r.period || ''}: ${r.reason || 'conciliado'}`)]
                    .filter(Boolean)
                    .slice(0, 2)
                    .join(' · ')}
                </span>
              </p>
            );
          })()}
          <p className={`mp-balance-pool ${poolPay.canPay ? 'is-ok' : 'is-no'}`}>
            {poolPay.label}
            <span>{poolPay.detail}</span>
          </p>
          {canCollect && (hasDebt || Number(lilaCorte?.deuda?.total) > 0.01) && !isFamilyDependent(member) && !isDuesExemptMember(member) ? (
            <button
              type="button"
              className="btn btn-primary btn-sm mp-collect-btn"
              onClick={() => setCollectOpen(true)}
            >
              <Banknote size={13} aria-hidden="true" /> Cobrar deuda
            </button>
          ) : null}
          {heldHistory > 0 && (
            <HistoricalDebtAdjustment key={member.id} account={member} visibleAmount={heldHistory}
              formatCurrency={formatCurrency} onRefresh={() => { setDuesBooks(null); setBookRevision(n => n + 1); }}
              onApplied={adjustment => {
                setMembers?.(current => current.map(row => row.id === adjustment.memberId && Number(row.outstandingBalance) === Number(adjustment.before)
                  ? { ...row, outstandingBalance: Number(adjustment.after) } : row), { alreadyPersisted: true });
                setCollectFlash('Ajuste histórico registrado por ' + formatCurrency(adjustment.amount) + '. Saldo de ficha: ' + formatCurrency(adjustment.after) + '.');
                repos.invalidateMemberSearchCache();
                setDuesBooks(null);
                setBookRevision(n => n + 1);
              }} />
          )}
          {canRegularize && hasDebt ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm mp-collect-btn"
              onClick={openRegularize}
            >
              Regularizar
            </button>
          ) : null}
          {canCorrectDebt && !isFamilyDependent(member) && !isDuesExemptMember(member) ? (
            <button type="button" className="btn btn-secondary btn-sm mp-collect-btn" onClick={() => setCorrectionOpen(true)}>
              Corregir deuda
            </button>
          ) : null}
          {collectFlash ? <p className="mp-collect-flash">{collectFlash}</p> : null}
        </aside>
      </header>

      {(pendingBaja || vitalicioOffer || debitFailed || (childStanding.kind === 'leave')
        || (!selfService && (householdHealth.warnings.length || householdHealth.gaps.some((g) => g.severity === 'warn')))) ? (
        <div className="mp-ops-notes">
          {pendingBaja ? (
            <p className="mp-ops-note">
              Baja programada el {member.bajaFecha || member.meta?.bajaFecha}. La nota es con un mes de anticipación: el mes en curso se cobra.
            </p>
          ) : null}
          {vitalicioOffer ? (
            <p className="mp-ops-note is-warn">
              Este socio llegó para pasar a vitalicio. Avisarle y cambiar la categoría.
            </p>
          ) : null}
          {debitFailed ? (
            <p className="mp-ops-note is-warn">
              {selfService
                ? 'No pasó el débito automático de tu cuota. Entrá a Mi cuenta para regularizarlo.'
                : 'No pasó el débito de Mercado Pago. Hay que avisarle al socio.'}
            </p>
          ) : null}
          {childStanding.kind === 'leave' ? (
            <p className="mp-ops-note is-warn">{childStanding.label}</p>
          ) : null}
          {!selfService ? householdHealth.warnings.map((w) => (
            <p
              key={`${w.code}-${w.principalNumber || ''}`}
              className={`mp-ops-note${w.severity === 'error' ? ' is-error' : ' is-warn'}`}
            >
              {w.message}
            </p>
          )) : null}
          {!selfService && householdHealth.gaps.some((g) => g.severity === 'warn') ? (
            <p className="mp-ops-note is-warn">
              Ficha incompleta: falta{' '}
              {householdHealth.gaps
                .filter((g) => g.severity === 'warn')
                .map((g) => g.label.toLowerCase())
                .join(', ')}.
            </p>
          ) : null}
        </div>
      ) : null}

      <nav className="mp-nav section-chips" aria-label="Secciones del perfil">
        {visibleSections.map((s) => {
          const Icon = s.icon;
          const active = section === s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setSection(s.id);
                if (s.id === 'editar' && member) {
                  setEditForm(editFormFromMember(member, disciplineOptions));
                  setEditMsg('');
                }
                requestAnimationFrame(() => {
                  profileBodyRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                });
              }}
              className={`mp-nav-btn${active ? ' is-active' : ''}`}
            >
              <Icon size={13} /> {s.label}
            </button>
          );
        })}
      </nav>

      {/* En otras pestañas el grupo queda a la vista. En Grupo familiar no se repite. */}
      {section !== 'familia' ? (
      <section className="mp-family-banner" aria-label="Grupo familiar">
        <div className="mp-family-toolbar">
          <p className="mp-section-lead">
            <Users size={14} aria-hidden />{' '}
            {shownGroupName ? `${shownGroupName} · ` : 'Grupo familiar · '}
            {!householdReady
              ? 'cargando…'
              : `${familyRows.length} integrante${familyRows.length === 1 ? '' : 's'}`}
            {!selfService && householdReady && householdHealth.warnings.length
              ? ` · ${householdHealth.warnings.length} aviso${householdHealth.warnings.length === 1 ? '' : 's'}`
              : ''}
          </p>
          {canEditFamily ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {groupBajaMembers.length >= 2 ? (
                <>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => {
                      setSection('familia');
                      setGroupBajaError('');
                      setGroupBajaMsg('');
                      setGroupBajaMode('baja');
                    }}
                  >
                    <UserMinus size={14} /> Baja del grupo
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSection('familia');
                      setGroupBajaError('');
                      setGroupBajaMsg('');
                      setGroupBajaMode('licencia');
                    }}
                  >
                    Licenciar grupo
                  </button>
                </>
              ) : null}
              {canChangeTitularidad ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={openTitularidad}>
                  Cambio de titularidad
                </button>
              ) : null}
              <button type="button" className="btn btn-primary btn-sm" onClick={openAddFamily}>
                <Plus size={14} /> Agregar
              </button>
            </div>
          ) : null}
        </div>
        {!selfService && familyMoves.length ? (
          <ul className="mp-family-trace" aria-label="Movimientos del grupo">
            {familyMoves.map((move) => (
              <li key={`${move.at}-${move.memberNumber}-${move.to}`}>
                {move.who}: del {move.from || '—'} al {move.to}. {move.reason}
                {move.by ? ` · ${move.by}` : ''}
              </li>
            ))}
          </ul>
        ) : null}
        {groupBajaMsg ? (
          <p className="member-action-flash" role="status">{groupBajaMsg}</p>
        ) : null}
        {!householdReady ? (
          <p className="mp-family-loading" role="status" aria-live="polite">
            <Loader2 size={16} className="mp-family-loading-spin" />
            Cargando el grupo familiar desde la base…
          </p>
        ) : !familyRows.length ? (
          <p className="mp-fact-value muted" style={{ margin: 0 }}>
            {isFamilyDependent(member)
              ? `Sin hogar operativo para el titular Nº ${householdPrincipal || '—'}. Revisá el vínculo.`
              : 'Este socio no tiene integrantes asociados en el grupo familiar.'}
          </p>
        ) : (
          <div className="mp-family">
            {isFamilyDependent(member) && householdAccountHint(member) ? (
              <p className="mp-family-account-hint">
                {householdAccountHint(member)}
                {onOpenMember && familyGroup.titular && memberNumberOf(familyGroup.titular) !== memberNumberOf(member) ? (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="mp-family-goto-titular"
                      onClick={() => onOpenMember(memberNumberOf(familyGroup.titular))}
                    >
                      Ir al titular
                    </button>
                  </>
                ) : null}
              </p>
            ) : null}
            {familyRows.map((adh) => {
              const selfId = memberNumberOf(member);
              const rowId = String(adh.memberId || '').replace(/\D/g, '');
              const isSelf = rowId && rowId === selfId;
              const source = findMemberByNumber(familySource, adh.memberId);
              const role = householdRoleLabel(source || adh, householdPrincipal);
              const canOpen = Boolean(onOpenMember && adh.memberId && !isSelf);
              const ageYears = ageFromBirth(adh.birthDate || source?.birthDate);
              return (
                <div
                  key={rowId || adh.id || adh.name}
                  className={`mp-family-row${canOpen ? ' is-clickable' : ''}`}
                  role={canOpen ? 'button' : undefined}
                  tabIndex={canOpen ? 0 : undefined}
                  onClick={canOpen ? () => onOpenMember(adh.memberId) : undefined}
                  onKeyDown={canOpen ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenMember(adh.memberId);
                    }
                  } : undefined}
                >
                  <div className="mp-family-avatar">
                    {adh.photo ? (
                      <img src={adh.photo} alt="" />
                    ) : (
                      (adh.name || '?').split(' ').map((n) => n[0]).slice(0, 2).join('').toUpperCase()
                    )}
                  </div>
                  <div>
                    <strong>
                      {adh.name}{isSelf ? ' · Vos' : ''}
                      <span className={`mp-role-chip is-${role === 'Titular' ? 'titular' : 'integrante'}`}>
                        {role}
                      </span>
                    </strong>
                    <div className="mp-family-meta">
                      {adh.relationship && adh.relationship !== 'Titular' && adh.relationship !== 'Grupo familiar'
                        ? adh.relationship
                        : (role === 'Titular' ? 'Titular del grupo' : 'Parentesco sin cargar')}
                      {adh.memberId ? ` · Nº ${adh.memberId}` : ''}
                      {ageYears != null ? ` · ${ageYears} años` : ''}
                      {(() => {
                        const badge = coloniaBadgeForHouseholdMember(source || adh, coloniaEnrollments);
                        return (
                          <span className={`mp-colonia-chip is-${badge.tone}`}>
                            {' · '}
                            {badge.key === 'enrolled' ? 'Colonia: ' : ''}
                            {badge.label}
                          </span>
                        );
                      })()}
                    </div>
                  </div>
                  <span className="mp-tier-pill" style={tierBadgeStyle(adh.tier, tierCatalog)}>
                    {getTierDisplayName(adh.tier, tierCatalog)}
                  </span>
                  <div className="mp-family-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCardMember(source || familyCardMember(adh, member));
                      }}
                    >
                      <CreditCard size={13} /> Tarjeta
                    </button>
                    {coloniaBadgeForHouseholdMember(source || adh, coloniaEnrollments).enrollment ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSection('colonia');
                        }}
                      >
                        <Baby size={13} /> Colonia
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      ) : null}

      <div className="mp-panel glass-panel" ref={profileBodyRef}>
        {section === 'ficha' && (
          <div className="mp-dossier">
            <section className="mp-sheet mp-sheet--id">
              <SheetHead index="01" title="Identidad" kicker="Documento y datos personales del padrón" />
              {!selfService && householdHealth.gaps.length ? (
                <div className="mp-ficha-gaps" aria-label="Campos faltantes">
                  {householdHealth.gaps.map((gap) => (
                    <span key={gap.code} className={`mp-ficha-gap is-${gap.severity}`}>
                      Falta {gap.label.toLowerCase()}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="mp-id-spotlight">
                <div className={`mp-id-doc${doc.nro ? '' : ' is-empty'}`}>
                  <span className="mp-fact-label">Documento</span>
                  <span className="mp-id-kind">{doc.kind}</span>
                  <strong>{doc.nro || 'Sin documento'}</strong>
                </div>
                <div className={`mp-id-join${joinLabel ? '' : ' is-empty'}`}>
                  <span className="mp-fact-stamp" aria-hidden><Clock size={16} /></span>
                  <div>
                    <span className="mp-fact-label">Ingreso al club</span>
                    <strong>{joinLabel || 'Sin fecha'}</strong>
                    {tenure ? <span className="mp-fact-hint">{tenure}</span> : null}
                  </div>
                </div>
              </div>
              <div className="mp-ledger">
                <Fact
                  icon={Cake}
                  label="Nacimiento"
                  value={formatShortDate(member.birthDate)}
                  hint={age != null ? `${age} años` : null}
                />
                <Fact icon={User} label="Género" value={titleCase(member.gender)} />
                <Fact icon={Heart} label="Estado civil" value={titleCase(member.maritalStatus)} />
                <Fact icon={Flag} label="Nacionalidad" value={member.nationality || 'Argentina'} />
              </div>
            </section>

            <section className="mp-sheet mp-sheet--contact">
              <SheetHead index="02" title="Contacto y domicilio" kicker="Cómo ubicar al socio" />
              <div className="mp-contact-grid">
                <ContactRow icon={Phone} label="WhatsApp" value={member.phone} href={phoneHref} />
                <ContactRow icon={Phone} label="Tel. alternativo" value={member.phoneAlt} />
                <ContactRow icon={Mail} label="Email" value={shownMail.text || null} href={mailHref} />
                <ContactRow icon={MapPin} label="Domicilio" value={addressLine || null} />
              </div>
            </section>

            <section className="mp-sheet mp-sheet--alert">
              <SheetHead index="03" title="Datos de emergencia" kicker="Grupo sanguíneo, obra social y contactos médicos" />
              <div className="mp-facts">
                <Fact icon={Heart} label="Grupo sanguíneo" value={member.bloodType || member.meta?.bloodType || null} />
                <Fact icon={ShieldCheck} label="Obra social" value={member.healthInsurance || member.meta?.healthInsurance || null} />
                <Fact
                  icon={AlertTriangle}
                  label="Contacto emergencia"
                  value={[member.emergencyContact, member.emergencyPhone].filter(Boolean).join(' · ') || null}
                />
                <Fact icon={Building2} label="Clínica de emergencia" value={member.emergencyClinic || member.meta?.emergencyClinic || null} />
              </div>
            </section>

            <section className="mp-sheet mp-sheet--dues">
              <SheetHead index="04" title="Membresía y cobranza" kicker="Categoría, cuota y datos de facturación" />
              <div className="mp-facts mp-facts--dues">
                <Fact icon={ShieldCheck} label="Categoría" value={tierName} hint={status.hint} />
                <Fact icon={ShieldCheck} label="Estado de cuenta" value={status.label} />
                <Fact
                  icon={CalendarClock}
                  label={dueFact.label}
                  value={dueFact.value}
                  hint={dueFact.hint}
                />
                <Fact
                  icon={Banknote}
                  label="Medio de pago"
                  value={PAYMENT_LABELS[member.paymentMethod] || titleCase(member.paymentMethod)}
                />
                <Fact
                  icon={Banknote}
                  label="Débito Mercado Pago"
                  value={duesExempt
                    ? 'No aplica'
                    : (isMpAdhered(member)
                      ? 'Adherido (día 10)'
                      : (debitFailed ? 'Falló el último cobro' : 'Sin adhesión'))}
                  hint="Se gestiona en Mi cuenta, no en la ficha."
                />
                <Fact icon={Building2} label="Facturar a" value={member.billingName || member.name} />
                <Fact icon={IdCard} label="CUIT / CUIL" value={member.cuitCuil} />
                <Fact
                  icon={FileText}
                  label="Condición IVA"
                  value={TAX_LABELS[member.taxCondition] || titleCase(member.taxCondition)}
                />
              </div>
              <div className="mp-disciplines">
                <div className="mp-fact-label">Disciplinas</div>
                {(member.disciplines || []).length ? (
                  <div className="mp-chips">
                    {member.disciplines.map((d) => (
                      <span key={d} className="mp-chip">{d}</span>
                    ))}
                  </div>
                ) : (
                  <p className="mp-fact-value muted">Sin disciplinas cargadas</p>
                )}
              </div>
            </section>

            {member.notes ? (
              <section className="mp-sheet mp-sheet--notes mp-notes">
                <SheetHead index="05" title="Observaciones" />
                <p>{member.notes}</p>
              </section>
            ) : null}
          </div>
        )}

        {section === 'tarjeta' && (
          <div className="mp-card-wrap">
            <VirtualCard member={member} />
            <p className="mp-card-hint">
              {isFamilyDependent(member)
                ? 'Tu credencial de socio familiar. Tocá para agrandarla o descargarla.'
                : 'Tocá la credencial para agrandarla o descargala en PDF.'}
            </p>
          </div>
        )}

        {section === 'editar' && editForm && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!updateMember) return;
              const sports = canonDisciplineList(editForm.disciplines || [], disciplineOptions);
              let updated = applyMemberProfileUpdate(member, {
                ...editForm,
                preferredSports: sports,
                disciplines: sports,
              });
              if (!selfService) {
                if (editForm.name?.trim()) updated.name = editForm.name.trim();
                updated.documentNumber = editForm.documentNumber || '';
                updated.birthDate = editForm.birthDate || '';
                if (editForm.tier) updated.tier = editForm.tier;
              }
              if (isDuesExemptMember(updated) || dbMemberIsDuesExempt(updated.tier, updated.meta)) {
                updated.notifyDues = false;
              }
              updated.recordScope = 'full';
              updated = withProfileEditTrace(member, updated, {
                actorId,
                actorName,
                source: selfService ? 'portal' : 'panel',
              });
              const wasExempt = dbMemberIsDuesExempt(member.tier, member.meta);
              const willExempt = dbMemberIsDuesExempt(updated.tier, updated.meta);
              if (willExempt && !wasExempt) {
                const reason = window.prompt('Motivo de la exención (mínimo 8 caracteres)');
                if (!reason || reason.trim().length < 8) {
                  setEditMsg('Falta el motivo de la exención (mínimo 8 caracteres).');
                  return;
                }
                updated = { ...updated, exemptionReason: reason.trim() };
              }
              const tierChanged = !selfService
                && String(updated.tier || '') !== String(member.tier || '');
              if (tierChanged && !willExempt) {
                const preview = previewCategoryChangeDues(member, updated.tier);
                if (preview.blocked) {
                  setEditMsg(preview.blockReason || 'No se puede ajustar la cuota con este cambio.');
                  return;
                }
                if (preview.needsAdjustment || preview.periods.length) {
                  setCategoryChangePreview({ updated, preview });
                  return;
                }
              }
              const saved = await updateMember(updated);
              if (!saved) {
                setEditMsg('No se pudo guardar.');
                return;
              }
              setEditMsg(saved.meta?.lastProfileEdit
                ? `Guardado · ${saved.meta.lastProfileEdit.actorName || actorName}`
                : 'Datos actualizados correctamente.');
            }}
            className="mp-edit-form"
          >
            {(!selfService ? [
              ['name', 'Nombre completo'],
              ['documentNumber', 'Documento'],
              ['birthDate', 'Nacimiento'],
            ] : []).concat([
              ['phone', 'WhatsApp'],
              ['phoneAlt', 'Tel. alternativo'],
              ['email', 'Email'],
              ['address', 'Domicilio'],
              ['city', 'Localidad'],
              ['province', 'Provincia'],
              ['postalCode', 'CP'],
              ['emergencyContact', 'Contacto emergencia'],
              ['emergencyPhone', 'Tel. emergencia'],
            ]).map(([key, label]) => (
              <div
                key={key}
                className="mp-edit-field"
                style={{ gridColumn: key === 'address' ? '1 / -1' : undefined }}
              >
                <label className="form-label">{label}</label>
                <input
                  className="form-input"
                  type={key === 'birthDate' ? 'date' : key === 'email' ? 'email' : 'text'}
                  value={editForm[key] || ''}
                  onChange={(ev) => setEditForm((curr) => ({ ...curr, [key]: ev.target.value }))}
                />
              </div>
            ))}
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <span className="form-label">Disciplinas</span>
              <div className="mp-family-chips">
                {[
                  ...disciplineOptions,
                  ...(editForm.disciplines || []).filter(
                    (d) => !disciplineOptions.some((opt) => normalizeLabel(opt) === normalizeLabel(d))
                  ),
                ].map((d) => {
                  const active = isDisciplineSelected(editForm.disciplines, d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`mp-family-chip${active ? ' is-on' : ''}`}
                      onClick={() => setEditForm((curr) => ({
                        ...curr,
                        disciplines: toggleDiscipline(curr.disciplines, d),
                      }))}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <span className="form-label">Foto</span>
              <div className="mp-family-photo">
                <div className="mp-family-avatar" style={{ width: 76, height: 76, borderRadius: 14 }}>
                  {editForm.photo ? <img src={editForm.photo} alt="" /> : <Camera size={20} />}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                    {editForm.photo ? 'Cambiar foto' : 'Subir del ordenador'}
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={async (ev) => {
                        const file = ev.target.files?.[0];
                        ev.target.value = '';
                        if (!file) return;
                        try {
                          const photo = await readMemberPhoto(file);
                          setEditForm((curr) => ({ ...curr, photo }));
                          setEditMsg('');
                        } catch {
                          setEditMsg('No se pudo leer la imagen.');
                        }
                      }}
                    />
                  </label>
                  {editForm.photo ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setEditForm((curr) => ({ ...curr, photo: '' }))}
                    >
                      Quitar
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
            {!selfService ? (
              <div className="mp-edit-field">
                <label className="form-label">Categoría</label>
                <select
                  className="form-input"
                  value={editForm.tier || ''}
                  onChange={(ev) => setEditForm((curr) => ({ ...curr, tier: ev.target.value }))}
                >
                  {tiers.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="mp-edit-notices">
              {[
                !isDuesExemptMember({ ...member, ...editForm }) ? ['notifyDues', 'Avisos de cuota'] : null,
                ['notifyReservations', 'Avisos de reservas'],
                ['notifyEvents', 'Avisos de eventos'],
              ].filter(Boolean).map(([key, label]) => (
                <label key={key} className="mp-edit-check">
                  <input
                    type="checkbox"
                    checked={Boolean(editForm[key])}
                    onChange={(ev) => setEditForm({ ...editForm, [key]: ev.target.checked })}
                  />
                  <Bell size={13} /> {label}
                </label>
              ))}
            </div>
            <div className="mp-edit-actions">
              <button type="submit" className="btn btn-primary" disabled={!updateMember}>Guardar cambios</button>
              {editMsg && <span className="mp-edit-ok">{editMsg}</span>}
            </div>
          </form>
        )}

        {section === 'invitados' && selfService && setGuestPasses && (
          <GuestPassPanel
            member={member}
            guestPasses={guestPasses}
            setGuestPasses={setGuestPasses}
          />
        )}

        {section === 'docs' && selfService && (
          <div className="mp-docs">
            <p className="mp-section-lead">
              Subí documentación para revisión de Secretaría.
            </p>
            {DOCUMENT_TYPES.map((doc) => {
              const existing = (member.documents || []).find((d) => d.type === doc.id);
              return (
                <div key={doc.id} className="mp-doc-row">
                  <div>
                    <strong>{doc.label}</strong>
                    <div className="mp-doc-meta">
                      {existing
                        ? `${existing.fileName} · ${existing.status === 'pending_review' ? 'En revisión' : existing.status}`
                        : 'Sin archivo'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={!updateMember}
                    onClick={() => {
                      if (!updateMember) return;
                      updateMember(upsertMemberDocument(member, {
                        type: doc.id,
                        fileName: `${doc.id}-${member.memberId}.pdf`,
                        note: 'Carga desde portal socio',
                      }));
                    }}
                  >
                    {existing ? 'Reemplazar' : 'Cargar'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {section === 'familia' && (
          <div>
            <div className="mp-family-toolbar">
              <p className="mp-section-lead">
                {shownGroupName ? `${shownGroupName} · ` : ''}
                {!householdReady
                  ? 'cargando grupo…'
                  : `${familyRows.length} integrante${familyRows.length === 1 ? '' : 's'}`}
              </p>
              {canEditFamily ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {groupBajaMembers.length >= 2 ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={() => {
                          setGroupBajaError('');
                          setGroupBajaMsg('');
                          setGroupBajaMode('baja');
                        }}
                      >
                        <UserMinus size={14} /> Baja del grupo
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setGroupBajaError('');
                          setGroupBajaMsg('');
                          setGroupBajaMode('licencia');
                        }}
                      >
                        Licenciar grupo
                      </button>
                    </>
                  ) : null}
                  {canChangeTitularidad ? (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={openTitularidad}>
                      Cambio de titularidad
                    </button>
                  ) : null}
                  <button type="button" className="btn btn-primary btn-sm" onClick={openAddFamily}>
                    <Plus size={14} /> Agregar integrante
                  </button>
                </div>
              ) : null}
            </div>
            {isSupabaseConfigured && canEditFamily && member?.id && householdPrincipal === memberNumberOf(member) && (
              <PendingFamilyEnrollment key={member.id} titular={member} onComplete={rows => {
                const ids = new Set(rows.map(row => row.id));
                setMembers?.(prev => [...rows, ...prev.filter(row => !ids.has(row.id))], { alreadyPersisted: true });
                setHouseholdEpoch(n => n + 1);
              }} />
            )}
            {!householdReady ? (
              <p className="mp-family-loading" role="status" aria-live="polite">
                <Loader2 size={16} className="mp-family-loading-spin" />
                Cargando el grupo familiar desde la base…
              </p>
            ) : !familyRows.length ? (
              <Empty text={isFamilyDependent(member)
                ? `Sin hogar operativo para el titular Nº ${householdPrincipal || '—'}. Revisá el vínculo.`
                : 'Este socio no tiene integrantes asociados en el grupo familiar.'}
              />
            ) : (
              <div className="mp-family">
                {isFamilyDependent(member) && householdAccountHint(member) ? (
                  <p className="mp-family-account-hint">
                    {householdAccountHint(member)}
                    {onOpenMember && familyGroup.titular && memberNumberOf(familyGroup.titular) !== memberNumberOf(member) ? (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="mp-family-goto-titular"
                          onClick={() => onOpenMember(memberNumberOf(familyGroup.titular))}
                        >
                          Ir al titular
                        </button>
                      </>
                    ) : null}
                  </p>
                ) : null}
                {familyRows.map((adh) => {
                  const selfId = memberNumberOf(member);
                  const rowId = String(adh.memberId || '').replace(/\D/g, '');
                  const isSelf = rowId && rowId === selfId;
                  const canOpen = Boolean(onOpenMember && adh.memberId && !isSelf);
                  const source = findMemberByNumber(familySource, adh.memberId);
                  const role = householdRoleLabel(source || adh, householdPrincipal);
                  const ageYears = ageFromBirth(adh.birthDate || source?.birthDate);
                  return (
                    <div
                      key={rowId || adh.id || adh.name}
                      className={`mp-family-row${canOpen ? ' is-clickable' : ''}`}
                      role={canOpen ? 'button' : undefined}
                      tabIndex={canOpen ? 0 : undefined}
                      onClick={canOpen ? () => onOpenMember(adh.memberId) : undefined}
                      onKeyDown={canOpen ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onOpenMember(adh.memberId);
                        }
                      } : undefined}
                    >
                      <div className="mp-family-avatar">
                        {adh.photo ? (
                          <img src={adh.photo} alt="" />
                        ) : (
                          (adh.name || '?').split(' ').map((n) => n[0]).slice(0, 2).join('').toUpperCase()
                        )}
                      </div>
                      <div>
                        <strong>
                          {adh.name}{isSelf ? ' · Vos' : ''}
                          <span className={`mp-role-chip is-${role === 'Titular' ? 'titular' : 'integrante'}`}>
                            {role}
                          </span>
                        </strong>
                        <div className="mp-family-meta">
                          {adh.relationship && adh.relationship !== 'Titular' && adh.relationship !== 'Grupo familiar'
                            ? adh.relationship
                            : (role === 'Titular' ? 'Titular del grupo' : 'Parentesco sin cargar')}
                          {adh.memberId ? ` · Nº ${adh.memberId}` : ''}
                          {ageYears != null ? ` · ${ageYears} años` : ''}
                          {' · '}
                          {(adh.disciplines || []).join(', ') || 'Sin disciplina'}
                          {role !== 'Titular' && familyChildStanding(source || adh).label ? (
                            <span className="mp-family-standing">
                              {familyChildStanding(source || adh).label}
                            </span>
                          ) : null}
                          {(() => {
                            const badge = coloniaBadgeForHouseholdMember(source || adh, coloniaEnrollments);
                            return (
                              <span className={`mp-colonia-chip is-${badge.tone}`}>
                                {badge.key === 'enrolled' ? 'Colonia: ' : ''}
                                {badge.label}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                      <span className="mp-tier-pill" style={tierBadgeStyle(adh.tier, tierCatalog)}>
                        {getTierDisplayName(adh.tier, tierCatalog)}
                      </span>
                      <div className="mp-family-actions">
                        {canEditFamily ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              const person = source || adh;
                              setFamilyEditMsg('');
                              setFamilyEdit({
                                source,
                                adherentId: adh.id || adh.memberId,
                                form: {
                                  name: person.name || '',
                                  documentNumber: source?.documentNumber || '',
                                  birthDate: source?.birthDate || '',
                                  phone: source?.phone || '',
                                  email: source?.email || '',
                                  tier: source?.tier || adh.tier || '',
                                  disciplines: canonDisciplineList(
                                    source?.disciplines || adh.disciplines || [],
                                    disciplineOptions
                                  ),
                                  photo: source?.photo || adh.photo || '',
                                  relationship: adh.relationship || source?.relationship || 'Grupo familiar',
                                  regularidadStart: regularidadOf(person, Number(String(todayISODateAR()).slice(0, 4))).start,
                                  regularidadEnd: regularidadOf(person, Number(String(todayISODateAR()).slice(0, 4))).end,
                                },
                              });
                            }}
                          >
                            <Pencil size={13} /> Editar
                          </button>
                        ) : null}
                        {canEditFamily && source ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFamilyFixMsg('');
                              setFamilyFix({
                                source,
                                principal: String(familyPrincipalOf(source) || ''),
                                reason: '',
                              });
                            }}
                          >
                            Corregir grupo
                          </button>
                        ) : null}
                        {canEditFamily
                          && adh.relationship !== 'Titular'
                          && source
                          && isFamilyDependent(source) ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm mp-family-detach"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFamilyDetachMsg('');
                              setFamilyDetach({
                                source,
                                form: { tier: suggestedTierAfterFamilyDetach(source) },
                              });
                            }}
                          >
                            <UserMinus size={13} /> Sacar del grupo
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCardMember(source || familyCardMember(adh, member));
                          }}
                        >
                          <CreditCard size={13} /> Tarjeta
                        </button>
                        {canEditFamily
                          && adh.relationship !== 'Titular'
                          && source
                          && String(source.status || '') !== 'inactive' ? (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            title="Dar de baja con motivo (sale del padrón y del grupo)"
                            onClick={(e) => {
                              e.stopPropagation();
                              setFamilyBajaError('');
                              setFamilyBajaTarget(source);
                            }}
                          >
                            <Trash2 size={13} /> Baja
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {section === 'plan' && (
          <FamilyReinstatementPlanSection key={member.id} member={member} planState={familyPlanState}
            formatCurrency={formatCurrency} selfService={selfService}
            canCollect={canCollect && canCollectDues({ roles, role })}
            onPaid={async () => {
              const fresh = await readProfileAccount(member);
              if (fresh) {
                setMembers?.(previous => (previous || []).map(row => row.id === fresh.id ? { ...row, ...fresh } : row), { alreadyPersisted: true });
              }
              setDuesBooks(null); setBookRevision(value => value + 1);
              setPlanReload(value => value + 1);
            }}
            empty={<MemberPaymentPlanSection
              member={member}
              ledgerLines={duesBooks?.lines || []}
              agreement={duesBooks?.agreement || null}
              corte={lilaCorte?.deuda || null}
              adjustments={duesAdjustments}
              formatCurrency={formatCurrency}
              selfService={selfService}
              canEdit={canCorrectDebt}
              onCollect={() => setCollectOpen(true)}
              reloadToken={planReload}
            />}
          />
        )}

        {section === 'colonia' && (
          <MemberColoniaPanel member={member} />
        )}

        {section === 'movimientos' && (
          <div>
            {(member.paymentHistory || []).length === 0 && movements.length === 0 ? (
              <Empty text="Sin movimientos contables vinculados a este socio." />
            ) : (
              <>
                {(member.paymentHistory || []).map((p) => (
                  <div key={p.id || `${p.date}-${p.amount}`} className="mp-list-row">
                    <span className="mp-list-when">{formatPaymentWhen(p)}</span>
                    <span className="mp-list-main">
                      {p.concept || `Cobro · ${duesMethodLabel(p.method, p.bankName)}`}
                      {p.status === 'void' ? (
                        <div className="mp-list-sub">
                          Anulado
                          {p.voidedByName || (p.voidedBy && !/^[0-9a-f-]{36}$/i.test(String(p.voidedBy)))
                            ? ` · ${p.voidedByName || p.voidedBy}`
                            : ''}
                          {p.voidReason ? ` · ${p.voidReason}` : ''}
                        </div>
                      ) : p.surcharge > 0 ? (
                        <div className="mp-list-sub">Cuota {formatCurrency(p.quota)} · Recargo {formatCurrency(p.surcharge)}</div>
                      ) : p.removedSurcharge > 0 ? (
                        <div className="mp-list-sub">Recargo borrado{p.surchargeRemovedBy ? ` · ${p.surchargeRemovedBy}` : ''}</div>
                      ) : null}
                      {Number(p.discount) > 0.009 ? (
                        <div className="mp-list-sub">
                          Descuento {formatCurrency(p.discount)}
                          {p.discountDetail ? ` · ${p.discountDetail}` : ''}
                        </div>
                      ) : null}
                      {Number(p.creditApplied) > 0.01 ? (
                        <div className="mp-list-sub">Saldo a favor imputado {formatCurrency(p.creditApplied)}</div>
                      ) : null}
                      {Number(p.creditLeftover) > 0.01 ? (
                        <div className="mp-list-sub">Saldo a favor {formatCurrency(p.creditLeftover)}</div>
                      ) : null}
                      {Number(p.cardFinancing?.financingAmount) > 0.01 ? (
                        <div className="mp-list-sub">
                          Contado {formatCurrency(p.cardFinancing.baseAmount ?? p.amount)}
                          {' · '}cupón {formatCurrency(p.cardFinancing.voucherTotal)}
                          {p.cardFinancing.installments > 1
                            ? ` · ${p.cardFinancing.installments} cuotas tarjeta`
                            : ''}
                        </div>
                      ) : null}
                      {p.imputations?.length ? (
                        <div className="mp-list-sub">
                          {p.imputations.map((row) => (
                            `${imputationPeriodLabel(row.dueOn)}: cuota ${formatCurrency(row.capital)}`
                            + (row.surcharge > 0 ? ` · recargo ${formatCurrency(row.surcharge)}` : '')
                            + (row.surchargeOpen > 0 ? ` · queda recargo ${formatCurrency(row.surchargeOpen)}` : '')
                          )).join(' · ')}
                        </div>
                      ) : null}
                      {p.receiptName || p.receiptPath ? (
                        <div className="mp-list-sub">
                          Comprobante: {p.receiptName || 'adjunto'}
                          {p.receiptPath ? (
                            <>
                              {' · '}
                              <button
                                type="button"
                                className="link-button"
                                style={{ background: 'none', border: 0, padding: 0, color: 'var(--text-gold)', cursor: 'pointer', textDecoration: 'underline' }}
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  const url = await signedDuesReceiptUrl(p.receiptPath);
                                  if (url) window.open(url, '_blank', 'noopener,noreferrer');
                                  else setCollectFlash('No se pudo abrir el comprobante.');
                                }}
                              >
                                Abrir
                              </button>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </span>
                    <strong className="mp-list-amount" style={p.status === 'void' ? { textDecoration: 'line-through', opacity: 0.6 } : undefined}>
                      {formatCurrency(p.amount)}
                    </strong>
                    {canCollect && p.status !== 'void' && p.id && canRemoveSurcharge && p.surcharge > 0 ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          if (!window.confirm('¿Borrar el recargo de este cobro? El importe cobrado queda y el recargo pasa a saldo a favor.')) return;
                          const reason = window.prompt('Motivo para quitar el recargo (mínimo 8 caracteres)') || '';
                          if (reason.trim().length < 8) {
                            setCollectFlash('Falta el motivo para quitar el recargo (mínimo 8 caracteres).');
                            window.setTimeout(() => setCollectFlash(''), 5000);
                            return;
                          }
                          try {
                            const result = removeDuesSurcharge(member, p.id, {
                              removedBy: user?.name || 'Administración',
                              reason: reason.trim(),
                            });
                            await persistDuesCollection(result, {
                              setMembers,
                              updateMember,
                              addJournalEntry,
                              onAccountEntry,
                            });
                            setCollectFlash(`Recargo borrado · ${formatCurrency(p.surcharge)}`);
                            window.setTimeout(() => setCollectFlash(''), 5000);
                          } catch (err) {
                            setCollectFlash(err.message || 'No se pudo borrar el recargo.');
                            window.setTimeout(() => setCollectFlash(''), 5000);
                          }
                        }}
                      >
                        Borrar recargo
                      </button>
                    ) : null}
                    {canCollect && p.status !== 'void' && p.id && canVoid ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          const reason = window.prompt('Motivo de la anulación (mínimo 8 caracteres)');
                          if (reason == null) return;
                          if (reason.trim().length < 8) {
                            setCollectFlash('Falta el motivo de la anulación (mínimo 8 caracteres).');
                            window.setTimeout(() => setCollectFlash(''), 5000);
                            return;
                          }
                          try {
                            const result = voidMemberDuesPayment(member, p.id, {
                              voidedBy: user?.fullName || user?.name || 'Caja',
                              voidedById: user?.id || null,
                              reason,
                            });
                            const outcome = await persistDuesVoid(result, {
                              setMembers,
                              updateMember,
                              addJournalEntry,
                              onAccountEntry,
                            });
                            if (outcome?.reviewPending) {
                              setCollectFlash(outcome.message);
                              return;
                            }
                            if (isSupabaseConfigured && member?.id) {
                              const fresh = await readProfileAccount(member);
                              setMembers?.(previous => (previous || []).map(row => row.id === fresh.id ? { ...row, ...fresh } : row), { alreadyPersisted: true });
                              setDuesBooks(null); setBookRevision(value => value + 1); setPlanReload(value => value + 1);
                            }
                            if (typeof onSendMessage === 'function') {
                              try {
                                const { duesVoidedReceiptMessage } = await import('../../domain/members/duesPaymentNotice');
                                await onSendMessage(duesVoidedReceiptMessage({
                                  member: result.member,
                                  payment: result.payment,
                                  reason,
                                }));
                              } catch {
                                /* aviso al socio: best-effort */
                              }
                            }
                            setCollectFlash(`Cobro anulado · ${formatCurrency(p.amount)}`);
                            window.setTimeout(() => setCollectFlash(''), 5000);
                          } catch (err) {
                            setCollectFlash(err.message || 'No se pudo anular.');
                            window.setTimeout(() => setCollectFlash(''), 5000);
                          }
                        }}
                      >
                        Anular cobro
                      </button>
                    ) : null}
                  </div>
                ))}
                {movements.map((e) => {
                  const amount = (e.lines || []).find((l) => l.type === 'debit')?.amount;
                  return (
                    <div key={e.id} className="mp-list-row">
                      <span className="mp-list-when">{formatShortDate(e.date)}</span>
                      <span className="mp-list-main">{e.description}</span>
                      <strong className="mp-list-amount">
                        {amount != null ? formatCurrency(amount) : '—'}
                      </strong>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        )}

        {section === 'cuenta' && (
          <CuentaCorriente
            payments={member?.paymentHistory || []}
            pileta={accountExtras.memberId === member?.id ? accountExtras.pileta : []}
            colonia={accountExtras.memberId === member?.id ? accountExtras.colonia : []}
            formatCurrency={formatCurrency}
          />
        )}

        {section === 'entradas' && (
          <div>
            {entries.length === 0 ? (
              <Empty text="Sin registros de ingreso por QR / portería." />
            ) : (
              entries.map((e) => (
                <div key={e.id} className="mp-list-row">
                  <span className="mp-list-when">{formatShortDate(e.date)} {e.time}</span>
                  <span className="mp-list-main muted">{e.notes || e.role}</span>
                  <strong className={e.status === 'granted' ? 'tone-ok' : 'tone-danger'}>
                    {e.status === 'granted' ? 'Ingreso OK' : 'Denegado'}
                  </strong>
                </div>
              ))
            )}
          </div>
        )}

        {section === 'asistencia' && (
          <AsistenciaSocio
            ready={attendanceRows.memberId === member?.id && attendanceRows.ready}
            pileta={attendanceRows.pileta}
            colonia={attendanceRows.colonia}
            bookings={bookings}
          />
        )}

        {section === 'reclamos' && (
          <div>
            {memberClaims.length === 0 ? (
              <Empty text="Sin reclamos asociados." />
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
            )}
          </div>
        )}

        {section === 'mensajes' && (
          <div>
            {memberMessages.length === 0 ? (
              <Empty text="Sin mensajes vinculados a este socio." />
            ) : (
              memberMessages.map((m) => (
                <div key={m.id} className="mp-claim-row">
                  <div className="mp-claim-top">
                    <strong>{m.subject}</strong>
                    <span>{formatShortDate(m.date)}</span>
                  </div>
                  <div className="mp-list-sub">
                    De: {m.sender} → {m.recipientId === member.memberId ? 'Este socio' : m.recipientId}
                  </div>
                  <div className="mp-claim-body">{m.content}</div>
                </div>
              ))
            )}
          </div>
        )}

        {section === 'trazabilidad' && (
          <div>
            <p className="mp-section-lead">
              Línea de tiempo de lo registrado en esta app: alta, cobros, comprobantes, ingresos, reservas, reclamos, suspensiones, bajas y accesos portal. En cada ítem figura quién lo registró (desde esta app en adelante).
            </p>
            {timeline.length === 0 ? (
              <Empty text="Sin eventos de trazabilidad." />
            ) : (
              timeline.map((item, idx) => (
                <TimelineItem
                  key={`${item.sort}-${idx}`}
                  when={item.when}
                  title={item.title}
                  detail={item.detail}
                  actorName={item.actorName}
                  tone={item.tone}
                />
              ))
            )}
          </div>
        )}
      </div>

      {correctionOpen ? <MemberDuesCorrectionModal member={member} formatCurrency={formatCurrency}
        onClose={() => setCorrectionOpen(false)} onApplied={async () => {
          const fresh = await readProfileAccount(member);
          setMembers?.(previous => (previous || []).map(row => row.id === fresh.id ? { ...row, ...fresh } : row), { alreadyPersisted: true });
          setCorrectionOpen(false); setDuesBooks(null); setBookRevision(value => value + 1);
          setPlanReload(value => value + 1);
          setCollectFlash('Corrección guardada y validada para el cobro.');
        }} /> : null}
      {regularizeOpen ? (
        <ModalDialog
          onClose={() => { if (!regularizeBusy) setRegularizeOpen(false); }}
          labelledBy="regularize-debt-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '94%',
            maxWidth: 520,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <h2 id="regularize-debt-title" style={{ marginTop: 0 }}>Regularizar deuda</h2>
          <p className="mp-list-sub">
            Baja el saldo de la ficha y el pendiente del libro. No genera cobro, recibo ni ingreso de caja.
          </p>
          {regularizeSnap ? (
            <p>
              Ficha {formatCurrency(regularizeSnap.principal)}
              {' · '}
              Libro {formatCurrency(regularizeSnap.auxiliary)}
            </p>
          ) : (
            <p>Leyendo los saldos…</p>
          )}
          <label className="form-group">
            <span>Importe que se baja</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={regularizeAmount}
              onChange={(event) => setRegularizeAmount(event.target.value)}
              disabled={regularizeBusy || !regularizeSnap}
            />
          </label>
          <label className="form-group">
            <span>Motivo</span>
            <textarea
              rows={3}
              value={regularizeReason}
              onChange={(event) => setRegularizeReason(event.target.value)}
              disabled={regularizeBusy}
            />
          </label>
          {regularizeError ? <p className="mp-collect-flash">{regularizeError}</p> : null}
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" disabled={regularizeBusy} onClick={() => setRegularizeOpen(false)}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={regularizeBusy || !regularizeSnap || regularizeReason.trim().length < 8}
              onClick={submitRegularize}
            >
              {regularizeBusy ? 'Regularizando…' : 'Regularizar'}
            </button>
          </div>
        </ModalDialog>
      ) : null}

      {collectOpen ? (
        <CollectDuesModal
          member={{ ...member, lilaDeudaCorte: lilaCorte?.deuda || null }}
          members={members}
          formatCurrency={formatCurrency}
          onClose={() => setCollectOpen(false)}
          onConfirm={handleConfirmCollect}
          onPeriodAdjustments={(rows) => {
            setDuesAdjustments(rows || []);
            if (typeof setMembers === 'function') {
              setMembers((prev) => (prev || []).map((row) => (
                row.id === member.id ? { ...row, duesPeriodAdjustments: rows || [] } : row
              )));
            }
          }}
          paymentPlans={paymentPlans}
          paymentTolerance={paymentTolerance}
        />
      ) : null}

      {categoryChangePreview ? (
        <ModalDialog
          onClose={() => !categoryChangeBusy && setCategoryChangePreview(null)}
          labelledBy="category-change-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '94%',
            maxWidth: 560,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          {(() => {
            const { updated, preview } = categoryChangePreview;
            const delta = Number(preview.totalDelta) || 0;
            return (
              <>
                <div className="mp-family-modal-head">
                  <div>
                    <h4 id="category-change-title" className="serif-font" style={{ margin: 0, fontSize: '1.15rem', color: 'var(--text-gold)' }}>
                      Cambio de categoría — Socio {member.memberId}
                    </h4>
                    <p style={{ margin: '0.35rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      Revisá el impacto en las cuotas pendientes antes de confirmar.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={categoryChangeBusy}
                    onClick={() => setCategoryChangePreview(null)}
                  >
                    <X size={14} /> Cancelar
                  </button>
                </div>
                <table className="admin-table" style={{ width: '100%', marginTop: '0.85rem', fontSize: '0.84rem' }}>
                  <thead>
                    <tr>
                      <th>Concepto</th>
                      <th>Antes</th>
                      <th>Después</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Categoría</td>
                      <td>{preview.fromLabel}</td>
                      <td>{preview.toLabel}</td>
                    </tr>
                    <tr>
                      <td>Saldo abierto</td>
                      <td>{formatCurrency(preview.oldBalance)}</td>
                      <td>{formatCurrency(preview.newBalance)}</td>
                    </tr>
                    <tr>
                      <td>Diferencia</td>
                      <td>—</td>
                      <td style={{ color: delta > 0 ? 'var(--warning-accent)' : delta < 0 ? 'var(--emerald-accent)' : undefined }}>
                        {delta === 0 ? '—' : `${delta > 0 ? '+' : ''}${formatCurrency(delta)}`}
                      </td>
                    </tr>
                    {preview.periods.map((row) => (
                      <tr key={row.dueOn}>
                        <td>{row.label}</td>
                        <td>{formatCurrency(row.oldCapital)}</td>
                        <td>{formatCurrency(row.newCapital)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p style={{ margin: '0.85rem 0 0', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  No se modifican pagos ni recibos ya emitidos. Solo se ajusta el capital pendiente con un movimiento trazable.
                </p>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={categoryChangeBusy}
                    onClick={() => setCategoryChangePreview(null)}
                  >
                    Volver
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={categoryChangeBusy}
                    onClick={async () => {
                      if (!updateMember) return;
                      setCategoryChangeBusy(true);
                      setEditMsg('');
                      try {
                        const reason = `Cambio de categoría ${preview.fromLabel} → ${preview.toLabel}`;
                        const payload = {
                          ...updated,
                          categoryChangeAdjust: preview.needsAdjustment
                            ? {
                              amount: preview.totalDelta,
                              reason,
                              periods: preview.periods.map((row) => ({
                                dueOn: row.dueOn,
                                label: row.label,
                                oldCapital: row.oldCapital,
                                newCapital: row.newCapital,
                                delta: row.delta,
                              })),
                              idempotencyKey: categoryChangeIdempotencyKey(
                                member.id,
                                preview.fromTier,
                                preview.toTier,
                                preview.periods,
                              ),
                            }
                            : null,
                        };
                        const saved = await updateMember(payload);
                        if (!saved) {
                          setEditMsg('No se pudo guardar el cambio de categoría.');
                          return;
                        }
                        setCategoryChangePreview(null);
                        setEditMsg(
                          preview.needsAdjustment
                            ? `Categoría actualizada · deuda ${formatCurrency(preview.oldBalance)} → ${formatCurrency(preview.newBalance)}`
                            : 'Categoría actualizada.',
                        );
                      } catch (err) {
                        setEditMsg(err?.message || 'No se pudo guardar el cambio de categoría.');
                      } finally {
                        setCategoryChangeBusy(false);
                      }
                    }}
                  >
                    {categoryChangeBusy ? 'Guardando…' : 'Confirmar cambio'}
                  </button>
                </div>
              </>
            );
          })()}
        </ModalDialog>
      ) : null}

      {cardMember ? (
        <ModalDialog
          onClose={() => setCardMember(null)}
          labelledBy="family-card-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '90%',
            maxWidth: 460,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <div className="mp-family-modal-head">
            <div>
              <h4 id="family-card-title" className="serif-font" style={{ margin: 0, fontSize: '1.15rem', color: 'var(--text-gold)' }}>
                Tarjeta virtual
              </h4>
              <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                {cardMember.name}
              </p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setCardMember(null)}>
              <X size={14} /> Cerrar
            </button>
          </div>
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <VirtualCard member={cardMember} />
          </div>
        </ModalDialog>
      ) : null}

      {familyEdit ? (
        <ModalDialog
          onClose={() => { if (!familySaveLock.current) setFamilyEdit(null); }}
          labelledBy="family-edit-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '92%',
            maxWidth: 560,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <div className="mp-family-modal-head">
            <h4 id="family-edit-title" className="serif-font" style={{ margin: 0, fontSize: '1.15rem', color: 'var(--text-gold)' }}>
              {familyEdit.isNew ? 'Agregar integrante' : 'Editar integrante'}
            </h4>
            <button type="button" className="btn btn-secondary btn-sm" disabled={familySaving} onClick={() => setFamilyEdit(null)}>
              <X size={14} /> Cerrar
            </button>
          </div>
          <form
            className="mp-edit-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!updateMember) return;
              const form = familyEdit.form;
              const name = String(form.name || '').trim();
              if (!name) {
                setFamilyEditMsg('El nombre es obligatorio.');
                return;
              }
              if (familySaveLock.current) return;
              familySaveLock.current = true;
              setFamilySaving(true);
              void (async () => {
                if (familyEdit.isNew) {
                  const error = await persistNewFamilyMember({ ...form, name });
                  if (error) {
                    setFamilyEditMsg(error);
                    return;
                  }
                  setFamilyEdit(null);
                  setHouseholdEpoch((n) => n + 1);
                  return;
                }
                if (!familyEdit.source) {
                  setFamilyEditMsg('Ese integrante no está en el padrón de la base. Agregalo al grupo familiar.');
                  return;
                }
                const nextPerson = withProfileEditTrace(
                  familyEdit.source,
                  applyRegularidadForm({
                    ...familyEdit.source,
                    name,
                    documentNumber: form.documentNumber || '',
                    birthDate: form.birthDate || '',
                    phone: form.phone || '',
                    email: form.email || '',
                    tier: form.tier || familyEdit.source.tier,
                    disciplines: form.disciplines || [],
                    photo: form.photo || '',
                    relationship: form.relationship || familyEdit.source.relationship,
                    updatedAt: new Date().toISOString(),
                  }, form),
                  { actorId, actorName, source: 'familia' },
                );
                const saved = await updateMember(nextPerson);
                if (isSupabaseConfigured && !saved) {
                  setFamilyEditMsg('No se pudo guardar el integrante en la base.');
                  return;
                }
                setFamilyEdit(null);
                setHouseholdEpoch((n) => n + 1);
              })().catch(error => setFamilyEditMsg(error.message || 'No se pudo guardar el integrante.'))
                .finally(() => { familySaveLock.current = false; setFamilySaving(false); });
            }}
          >
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <span className="form-label">Foto</span>
              <div className="mp-family-photo">
                <div className="mp-family-avatar" style={{ width: 64, height: 64, borderRadius: 12 }}>
                  {familyEdit.form.photo ? <img src={familyEdit.form.photo} alt="" /> : <Camera size={18} />}
                </div>
                <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer' }}>
                  {familyEdit.form.photo ? 'Cambiar foto' : 'Subir foto'}
                  <input
                    type="file"
                    accept="image/*"
                    hidden
                    onChange={async (ev) => {
                      const file = ev.target.files?.[0];
                      ev.target.value = '';
                      if (!file) return;
                      try {
                        const photo = await readMemberPhoto(file);
                        setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, photo } } : curr);
                      } catch {
                        setFamilyEditMsg('No se pudo leer la imagen.');
                      }
                    }}
                  />
                </label>
              </div>
            </div>
            {familyEdit.isNew ? (
              <div className="mp-edit-field">
                <label className="form-label">Credencial</label>
                <input
                  className="form-input"
                  placeholder="Automática al guardar"
                  value={familyEdit.form.memberId || ''}
                  onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, memberId: ev.target.value } } : curr)}
                />
              </div>
            ) : null}
            <div className="mp-edit-field" style={{ gridColumn: familyEdit.isNew ? undefined : '1 / -1' }}>
              <label className="form-label">Nombre completo</label>
              <input
                className="form-input"
                value={familyEdit.form.name}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, name: ev.target.value } } : curr)}
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Parentesco</label>
              <select
                className="form-input"
                value={familyEdit.form.relationship}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, relationship: ev.target.value } } : curr)}
              >
                {(FAMILY_RELATIONSHIPS.includes(familyEdit.form.relationship)
                  ? FAMILY_RELATIONSHIPS
                  : [familyEdit.form.relationship, ...FAMILY_RELATIONSHIPS].filter(Boolean)
                ).map((opt) => (
                  <option key={opt} value={opt}>{opt}</option>
                ))}
              </select>
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Documento</label>
              <input
                className="form-input"
                value={familyEdit.form.documentNumber}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, documentNumber: ev.target.value } } : curr)}
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Nacimiento</label>
              <input
                type="date"
                className="form-input"
                value={familyEdit.form.birthDate}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, birthDate: ev.target.value } } : curr)}
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Edad</label>
              <input
                className="form-input"
                readOnly
                tabIndex={-1}
                value={(() => {
                  const years = ageFromBirth(familyEdit.form.birthDate);
                  if (years == null) return 'Sin fecha de nacimiento';
                  return `${years} año${years === 1 ? '' : 's'}`;
                })()}
                aria-live="polite"
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">WhatsApp</label>
              <input
                className="form-input"
                value={familyEdit.form.phone}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, phone: ev.target.value } } : curr)}
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Email</label>
              <input
                type="email"
                className="form-input"
                value={familyEdit.form.email}
                onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, email: ev.target.value } } : curr)}
              />
            </div>
            <div className="mp-edit-field">
              <label className="form-label">Categoría</label>
              {lockedFamilyTier ? (
                <input
                  className="form-input"
                  readOnly
                  tabIndex={-1}
                  aria-readonly="true"
                  value={getTierDisplayName(lockedFamilyTier, tierCatalog)}
                />
              ) : (
                <select
                  className="form-input"
                  value={familyEdit.form.tier}
                  onChange={(ev) => setFamilyEdit((curr) => curr ? { ...curr, form: { ...curr.form, tier: ev.target.value } } : curr)}
                >
                  {tiers.filter(t => familyEdit.isNew ? String(t.id).startsWith('grupo_familiar_') : !String(t.id).startsWith('interes_por_transaccion')).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              )}
              {lockedFamilyTier === 'grupo_familiar_amet' ? (
                <p style={{ margin: '0.35rem 0 0', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  Grupo familiar AMET. No paga cuota: la cuota es la del titular.
                </p>
              ) : null}
            </div>
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <span className="form-label">Certificado de regularidad {String(todayISODateAR()).slice(0, 4)}</span>
              <label className="mp-family-cert">
                <input
                  type="checkbox"
                  checked={Boolean(familyEdit.form.regularidadStart)}
                  onChange={(ev) => setFamilyEdit((curr) => curr
                    ? { ...curr, form: { ...curr.form, regularidadStart: ev.target.checked } }
                    : curr)}
                />
                Inicio de año
              </label>
              <label className="mp-family-cert">
                <input
                  type="checkbox"
                  checked={Boolean(familyEdit.form.regularidadEnd)}
                  onChange={(ev) => setFamilyEdit((curr) => curr
                    ? { ...curr, form: { ...curr.form, regularidadEnd: ev.target.checked } }
                    : curr)}
                />
                Fin de año
              </label>
            </div>
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <span className="form-label">Disciplinas</span>
              <div className="mp-family-chips">
                {[
                  ...disciplineOptions,
                  ...(familyEdit.form.disciplines || []).filter(
                    (d) => !disciplineOptions.some((opt) => normalizeLabel(opt) === normalizeLabel(d))
                  ),
                ].map((d) => {
                  const active = isDisciplineSelected(familyEdit.form.disciplines, d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={`mp-family-chip${active ? ' is-on' : ''}`}
                      onClick={() => setFamilyEdit((curr) => {
                        if (!curr) return curr;
                        return {
                          ...curr,
                          form: {
                            ...curr.form,
                            disciplines: toggleDiscipline(curr.form.disciplines, d),
                          },
                        };
                      })}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="mp-edit-actions">
              <button type="submit" className="btn btn-primary" disabled={familySaving || (!updateMember && !setMembers)}>
                {familyEdit.isNew ? 'Agregar al grupo' : 'Guardar'}
              </button>
              {familyEditMsg ? <span className="mp-edit-ok" style={{ color: '#f87171' }}>{familyEditMsg}</span> : null}
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {familyFix ? (
        <ModalDialog
          onClose={() => {
            if (familyFixBusy) return;
            setFamilyFix(null);
            setFamilyFixMsg('');
          }}
          labelledBy="family-fix-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '92%',
            maxWidth: 480,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <h4 id="family-fix-title" className="serif-font" style={{ marginTop: 0 }}>Corregir grupo</h4>
          <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
            {familyFix.source?.name || 'La ficha'} pasa al titular que indiques. El saldo y las cuotas no se mueven.
          </p>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (!updateMember || familyFixBusy) return;
              setFamilyFixBusy(true);
              setFamilyFixMsg('');
              try {
                const principal = String(familyFix.principal || '').replace(/\D/g, '');
                const host = principal && typeof repos.getMemberByNumber === 'function'
                  ? await repos.getMemberByNumber(principal).catch(() => null)
                  : null;
                if (!host) throw new Error('No hay un socio con ese número de titular.');
                const next = correctedFamilyLink(familyFix.source, {
                  principalNumber: memberNumberOf(host) || principal,
                  groupName: host.familyGroupName || `Grupo ${memberNumberOf(host) || principal}`,
                  reason: familyFix.reason,
                  actorName: user?.fullName || user?.name || 'Administración',
                });
                await updateMember(next);
                await traceFamilyMove(familyFix.source, next);
                setFamilyFix(null);
              } catch (err) {
                setFamilyFixMsg(err?.message || 'No se pudo corregir el grupo.');
              } finally {
                setFamilyFixBusy(false);
              }
            }}
          >
            <label className="form-group" style={{ display: 'block' }}>
              <span className="form-label">Nº del titular correcto</span>
              <input
                className="form-input"
                value={familyFix.principal}
                onChange={(ev) => setFamilyFix((curr) => (curr ? { ...curr, principal: ev.target.value } : curr))}
                inputMode="numeric"
                disabled={familyFixBusy}
              />
            </label>
            <label className="form-group" style={{ display: 'block' }}>
              <span className="form-label">Motivo</span>
              <textarea
                className="form-input"
                rows={2}
                value={familyFix.reason}
                onChange={(ev) => setFamilyFix((curr) => (curr ? { ...curr, reason: ev.target.value } : curr))}
                placeholder="Al menos 8 caracteres. Queda en la ficha."
                disabled={familyFixBusy}
              />
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={familyFixBusy}
                onClick={() => { setFamilyFix(null); setFamilyFixMsg(''); }}
              >
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={!updateMember || familyFixBusy}>
                {familyFixBusy ? 'Guardando…' : 'Guardar corrección'}
              </button>
            </div>
            {familyFixMsg ? <p className="conc-error" role="alert">{familyFixMsg}</p> : null}
          </form>
        </ModalDialog>
      ) : null}

      {familyDetach ? (
        <ModalDialog
          onClose={() => {
            if (familyDetachBusy) return;
            setFamilyDetach(null);
            setFamilyDetachMsg('');
          }}
          labelledBy="family-detach-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '92%',
            maxWidth: 480,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <div className="mp-family-modal-head">
            <h4 id="family-detach-title" className="serif-font" style={{ margin: 0, fontSize: '1.15rem', color: 'var(--text-gold)' }}>
              Sacar del grupo familiar
            </h4>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={familyDetachBusy}
              onClick={() => {
                setFamilyDetach(null);
                setFamilyDetachMsg('');
              }}
            >
              <X size={14} /> Cerrar
            </button>
          </div>
          <form
            className="mp-edit-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!updateMember || familyDetachBusy) return;
              setFamilyDetachBusy(true);
              setFamilyDetachMsg('');
              try {
                const next = withProfileEditTrace(
                  familyDetach.source,
                  detachMemberFromFamilyGroup(familyDetach.source, {
                    tier: familyDetach.form.tier,
                  }),
                  { actorId, actorName, source: 'familia-detach' },
                );
                const saved = await updateMember(next);
                if (typeof setMembers === 'function' && saved) {
                  const id = memberNumberOf(saved);
                  setMembers((prev) => (prev || []).map((row) => (
                    memberNumberOf(row) === id ? saved : row
                  )));
                }
                setFamilyDetach(null);
                setHouseholdEpoch((n) => n + 1);
              } catch (err) {
                setFamilyDetachMsg(err?.message || 'No se pudo sacar del grupo.');
              } finally {
                setFamilyDetachBusy(false);
              }
            }}
          >
            <p className="mp-family-detach-lead">
              {familyDetach.source.name || 'El integrante'} deja el hogar del titular
              {' '}
              Nº {familyPrincipalOf(familyDetach.source) || '—'}
              . Sigue en el padrón como socio titular con su propia cuota.
              No es una baja.
            </p>
            <div className="mp-edit-field" style={{ gridColumn: '1 / -1' }}>
              <label className="form-label">Nueva categoría</label>
              <select
                className="form-input"
                value={familyDetach.form.tier}
                onChange={(ev) => setFamilyDetach((curr) => (
                  curr ? { ...curr, form: { ...curr.form, tier: ev.target.value } } : curr
                ))}
              >
                {(detachTiers.length ? detachTiers : tiers).map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div className="mp-edit-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={familyDetachBusy}
                onClick={() => {
                  setFamilyDetach(null);
                  setFamilyDetachMsg('');
                }}
              >
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary" disabled={!updateMember || familyDetachBusy}>
                {familyDetachBusy ? 'Sacando…' : 'Sacar del grupo'}
              </button>
              {familyDetachMsg ? (
                <span className="mp-edit-ok" style={{ color: '#f87171' }}>{familyDetachMsg}</span>
              ) : null}
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {titularidad && canChangeTitularidad ? (
        <ModalDialog
          onClose={() => {
            if (titularidadBusy) return;
            setTitularidad(null);
            setTitularidadMsg('');
          }}
          labelledBy="titularidad-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '92%',
            maxWidth: 520,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
          <h4 id="titularidad-title" className="serif-font" style={{ marginTop: 0 }}>{titularidad.recovery ? 'Vincular integrante al grupo' : 'Cambio de titularidad'}</h4>
          {titularidad.step === 'menu' ? (
            <div style={{ display: 'grid', gap: '0.45rem' }}>
              <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                El saldo de cada ficha no se mueve.
              </p>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setTitularidad((curr) => (curr ? { ...curr, step: 'numero', query: '', host: null, reason: '' } : curr))}
              >
                Cambiar el número del grupo
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setTitularidad((curr) => (curr ? { ...curr, step: 'sumar', query: '', host: null, reason: '' } : curr))}
              >
                Sumar un socio de otro grupo
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setTitularidad(null);
                  openAddFamily();
                }}
              >
                Agregar integrante nuevo
              </button>
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveTitularidad();
              }}
            >
              <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                {titularidad.recovery ? `Buscá la ficha activa o inactiva que corresponde al grupo de ${member.name} (Nº ${profileMemberId}). Dejale un motivo al vínculo y volvé al trámite para actualizar los integrantes.`
                  : titularidad.step === 'numero'
                  ? 'El grupo pasa a este número en toda la app: cuota, alquiler y portal. El saldo de cada ficha no se mueve.'
                  : 'Esa persona sale de su grupo y entra en este, en toda la app. El saldo no se mueve.'}
              </p>
              <label className="form-group" style={{ display: 'block' }}>
                <span className="form-label">Buscar en la base</span>
                <input
                  className="form-input"
                  value={titularidad.query}
                  onChange={(ev) => {
                    setTitularidadMsg('');
                    setTitularidadHits([]);
                    setTitularidad((curr) => (curr ? { ...curr, query: ev.target.value, host: null } : curr));
                  }}
                  placeholder="Número o apellido"
                  autoComplete="off"
                  disabled={titularidadBusy}
                />
              </label>
              {titularidad.host ? (
                <p style={{ margin: '0 0 0.75rem', fontSize: '0.86rem' }}>
                  Elegido: <b>{titularidad.host.name || 'Socio'}</b>
                  {' · Nº '}
                  {memberNumberOf(titularidad.host)}
                </p>
              ) : null}
              {titularidadSearch ? (
                <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Buscando en la base…</p>
              ) : null}
              {!titularidad.host && titularidadHits.length ? (
                <ul style={{ listStyle: 'none', margin: '0 0 0.75rem', padding: 0, display: 'grid', gap: '0.35rem', maxHeight: 180, overflow: 'auto' }}>
                  {titularidadHits.filter(hit => !titularidad.recovery || memberNumberOf(hit) !== profileMemberId).map((hit) => {
                    const hitNumber = memberNumberOf(hit);
                    return (
                      <li key={hit.id || hitNumber}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ width: '100%', justifyContent: 'space-between' }}
                          disabled={titularidadBusy}
                          onClick={() => setTitularidad((curr) => (curr ? { ...curr, query: hitNumber, host: hit } : curr))}
                        >
                          <span>{hit.name || 'Socio'}{titularidad.recovery && hit.status === 'inactive' ? ' · Inactivo' : ''}</span>
                          <b>Nº {hitNumber}</b>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              <label className="form-group" style={{ display: 'block' }}>
                <span className="form-label">Motivo</span>
                <textarea
                  className="form-input"
                  rows={2}
                  value={titularidad.reason}
                  onChange={(ev) => setTitularidad((curr) => (curr ? { ...curr, reason: ev.target.value } : curr))}
                  placeholder="Al menos 8 caracteres. Queda en la ficha."
                  disabled={titularidadBusy}
                />
              </label>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={titularidadBusy}
                  onClick={() => titularidad.recovery ? setTitularidad(null) : openTitularidad()}
                >
                  Volver
                </button>
                <button type="submit" className="btn btn-primary" disabled={titularidadBusy || !updateMember}>
                  {titularidadBusy ? 'Guardando…' : 'Guardar'}
                </button>
              </div>
              {titularidadMsg ? <p className="conc-error" role="alert">{titularidadMsg}</p> : null}
            </form>
          )}
        </ModalDialog>
      ) : null}

      <HouseholdGroupBajaModal
        key={groupBajaMode ? `grupo-${groupBajaMode}` : 'grupo-closed'}
        open={Boolean(groupBajaMode)}
        mode={groupBajaMode || 'baja'}
        members={groupBajaMembers}
        busy={groupBajaBusy}
        error={groupBajaError}
        onClose={() => {
          if (groupBajaBusy) return;
          setGroupBajaMode(null);
          setGroupBajaError('');
        }}
        onConfirm={async (payload) => {
          setGroupBajaBusy(true);
          setGroupBajaError('');
          try {
            const result = await commitHouseholdGroupBaja(payload);
            const count = result.savedRows.length;
            const when = result.effective
              ? ` Rige el ${result.effective.split('-').reverse().join('/')}.`
              : '';
            setGroupBajaMsg(
              payload.mode === 'licencia'
                ? `Licencia del grupo: ${count} personas.${when} El mes en curso se cobra.`
                : `Baja del grupo: ${count} personas.${when} El mes en curso se cobra.`,
            );
            setGroupBajaMode(null);
            setHouseholdEpoch((n) => n + 1);
          } catch (err) {
            setGroupBajaError(err?.message || 'No se pudo registrar la baja del grupo.');
            setHouseholdEpoch((n) => n + 1);
          } finally {
            setGroupBajaBusy(false);
          }
        }}
      />

      <MemberLifecycleModal
        key={familyBajaTarget ? `baja-${familyBajaTarget.memberId}` : 'baja-closed'}
        open={Boolean(familyBajaTarget)}
        member={familyBajaTarget}
        action="delete"
        busy={familyBajaBusy}
        error={familyBajaError}
        onClose={() => {
          if (familyBajaBusy) return;
          setFamilyBajaTarget(null);
          setFamilyBajaError('');
        }}
        onConfirm={async (payload) => {
          if (payload?.error) {
            setFamilyBajaError(payload.error);
            return;
          }
          if (!familyBajaTarget) return;
          setFamilyBajaBusy(true);
          setFamilyBajaError('');
          try {
            await commitFamilyMemberBaja(familyBajaTarget, payload);
            setFamilyBajaTarget(null);
            setHouseholdEpoch((n) => n + 1);
          } catch (err) {
            setFamilyBajaError(err?.message || 'No se pudo registrar la baja.');
          } finally {
            setFamilyBajaBusy(false);
          }
        }}
      />
    </div>
  );
}
