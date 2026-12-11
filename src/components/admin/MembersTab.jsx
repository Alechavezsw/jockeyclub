import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, Filter, Plus, Check, CheckCircle2, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Trash2, Users, UserMinus, UserPlus, X, CreditCard, Camera, FileDown, FileSpreadsheet, Pencil, KeyRound, MoreVertical } from 'lucide-react';
import { duesOnJoin, isAmetDuesMember, isDuesExemptMember, pinDuesDueDate, toWhatsAppPhone } from '../../domain/members/dues';
import { persistDuesCollection, recordDuesCollection } from '../../domain/members/memberPayments';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';
import { exportMembersExcel } from '../../domain/members/exportMembersExcel';
import { exportMembersPdf } from '../../domain/members/exportMembersPdf';
import { DISCIPLINE_OPTIONS } from '../../domain/sports/disciplines';
import { findTier, getActiveTiers, getTierOptionLabel, getTierDisplayName, householdIntegranteTierFor, splitTierDisplayName, tierChipVars } from '../../domain/members/tiers';
import { filterOperationalMembers, isOperationalMember } from '../../domain/members/operationalVisibility';
import {
  bajaEffectiveOn,
  buildLifecycleMeta,
  canReactivateMember,
  collectMemberMeta,
  memberAppAccess,
  reasonLabel as lifecycleReasonLabel,
} from '../../domain/members/memberAdminActions';
import { buildBajaCertificate } from '../../domain/members/bajaCertificate';
import { exportBajaCertificatePdf } from '../../domain/members/exportBajaCertificatePdf';
import {
  memberDuesStandingSummary,
} from '../../domain/accounting/appMonthlyDebts';
import { libreDeudaClub } from '../../domain/accounting/libreDeuda';
import { allocateNextMemberNumber, attachHouseholdToMembers, assignDistinctStatColors, buildPadronHouseholdStats, detachMemberFromFamilyGroup, familyGroupMatchesQuery, isFamilyDependent, isLiveMember, isTitularMember, listFamilyGroups, memberMatchesDirectoryQuery, mergeMemberRecord, mergeMembersById, prepareFamilyMemberForBaja, rankMemberSearchHit, resolveFamilyForDisplay, suggestedTierAfterFamilyDetach } from '../../domain/members/households';
import { isClubPlaceholderEmail, portalAccessEmailCandidates, portalLoginFromEmail } from '../../domain/auth/credentials';
import { portalIdentityConflict } from '../../domain/auth/identityConflict';
import { memberAccountBalance } from '../../domain/members/memberAccountBalance';
import {
  accessInviteMailError,
  buildAccessInvite,
  markAccessApproved,
  markApplicationApproved,
  matchMemberForAccessRequest,
  portalLoginUrl,
  membershipApplicationStatusLabel,
  requestStatusLabel,
  searchRequestDirectoryHits,
  splitAccessRequestInbox,
} from '../../domain/members/selfService';
import { memberMoveKey, membershipMovesSeed, uniqueBajas } from '../../domain/members/membershipMoves';
import { filterOperationalSearchHits } from '../../domain/members/memberDuplicates';
import { useMemberDirectorySearch } from '../../hooks/useMemberDirectorySearch';
import { useSnapshotSeed } from '../../hooks/useSnapshots';
import VirtualCard from '../VirtualCard';
import CollectDuesModal from './CollectDuesModal';
import ModalDialog from '../ModalDialog';
import FoldableSection from './FoldableSection';
import FamilyGroupsPadron from './FamilyGroupsPadron';
import MemberTiersPanel from './MemberTiersPanel';
import MembershipMovesSection from './MembershipMovesSection';
import InactiveMembersSection from './InactiveMembersSection';
import MemberRequestsSection from './MemberRequestsSection';
import { MemberBajaModal, MemberLifecycleModal, MemberCredentialsModal, MemberReactivateModal } from './MemberAdminModals';
import { nowTimeAR, todayISODateAR, todayAR } from '../../lib/arDate';
import { effectiveJoinDate } from '../../domain/members/membership';
import { isSupabaseConfigured } from '../../lib/supabase';
import { repos } from '../../data/bootstrap';
import { useAuth } from '../../context/AuthContext';
import { canChangeHouseholdTitularidad, canOperateInactiveReinstatement } from '../../domain/auth/roles';

function emptyMemberForm() {
  const joinDate = todayISODateAR();
  return {
    name: '',
    photo: '',
    documentType: 'DNI',
    documentNumber: '',
    birthDate: '',
    gender: '',
    maritalStatus: '',
    nationality: 'Argentina',
    email: '',
    phone: '+549264',
    phoneAlt: '',
    address: '',
    city: 'San Juan',
    province: 'San Juan',
    postalCode: '',
    tier: 'socio_individual',
    status: 'active',
    joinDate,
    joinTime: nowTimeAR(),
    nextDueDate: duesOnJoin({ tier: 'socio_individual' }, joinDate).nextDueDate,
    paymentMethod: 'transferencia',
    billingName: '',
    cuitCuil: '',
    taxCondition: 'consumidor_final',
    disciplines: [],
    emergencyContact: '',
    emergencyPhone: '',
    bloodType: '',
    healthInsurance: '',
    emergencyClinic: '',
    notes: '',
    chargeFirstDues: true,
    familyGroup: [],
  };
}

const EMPTY_FAMILY_MEMBER = {
  name: '',
  photo: '',
  relationship: 'Cónyuge',
  documentNumber: '',
  birthDate: '',
  tier: 'socio_individual',
  disciplines: [],
};

/** Lee y comprime una foto a data URL (máx. ~360px) para ficha / credencial. */
function readPhotoFile(file) {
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
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function PhotoPicker({ value, onChange, label = 'Foto', size = 88 }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
      <div
        style={{
          width: size,
          height: size,
          borderRadius: 12,
          border: '1px solid var(--border-glass)',
          background: 'rgba(255,255,255,0.03)',
          overflow: 'hidden',
          flexShrink: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {value ? (
          <img src={value} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
        ) : (
          <Camera size={22} color="var(--text-muted)" />
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span className="form-label" style={{ margin: 0 }}>{label}</span>
        <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6, width: 'fit-content' }}>
          <Camera size={13} /> {value ? 'Cambiar foto' : 'Subir foto'}
          <input
            type="file"
            accept="image/*"
            style={{ display: 'none' }}
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              try {
                onChange(await readPhotoFile(file));
              } catch {
                /* ignore invalid */
              }
            }}
          />
        </label>
        {value && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onChange('')}
            style={{ width: 'fit-content', color: '#f87171' }}
          >
            Quitar
          </button>
        )}
      </div>
    </div>
  );
}

const RELATIONSHIP_OPTIONS = [
  'Cónyuge', 'Hijo/a', 'Padre/Madre', 'Hermano/a', 'Nieto/a', 'Otro',
];

const MEMBERS_PAGE_SIZE = 50;
const MEMBERS_PAGE_SIZE_PHONE = 12;

const PHONE_MEDIA_QUERY = '(max-width: 860px)';

function usePhoneLayout() {
  const [phone, setPhone] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.(PHONE_MEDIA_QUERY)?.matches)
  ));
  useEffect(() => {
    const media = window.matchMedia?.(PHONE_MEDIA_QUERY);
    if (!media) return;
    const sync = () => setPhone(media.matches);
    sync();
    if (media.addEventListener) {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, []);
  return phone;
}
const EMPTY_PADRON_HOUSEHOLD = {
  total: 0,
  titulares: 0,
  titularesActivos: 0,
  integrantes: 0,
  integrantesActivos: 0,
  gruposFamiliares: 0,
  byTier: [],
};
const MEMBERS_PANEL_STORAGE = 'membersPanel:v1';
const MEMBERS_PANEL_IDS = ['requests', 'moves', 'inactive', 'tiers', 'titulares', 'padron', 'families'];
const PADRON_LIST_PANELS = new Set(['titulares', 'padron']);

function readMembersPanel(fallback = 'titulares') {
  try {
    const raw = localStorage.getItem(MEMBERS_PANEL_STORAGE);
    if (MEMBERS_PANEL_IDS.includes(raw)) return raw;
  } catch {
    /* private mode */
  }
  return fallback;
}

const PADRON_FIXED_CARD_COLORS = {
  activos: '#CA390C',
  familia: '#096755',
  altas: '#0b7a55',
  bajas: '#c23b3b',
  inactivos: '#7a3048',
};
const PADRON_RESERVED_COLORS = [
  PADRON_FIXED_CARD_COLORS.activos,
  PADRON_FIXED_CARD_COLORS.familia,
  PADRON_FIXED_CARD_COLORS.altas,
  PADRON_FIXED_CARD_COLORS.bajas,
  PADRON_FIXED_CARD_COLORS.inactivos,
];

function memberStatusTone(status) {
  if (status === 'inactive') return { text: 'Baja', tone: 'baja' };
  if (status === 'suspended') return { text: 'Suspendida', tone: 'suspendida' };
  return { text: 'Habilitada', tone: 'ok' };
}

function joinDateNumbers(value) {
  const day = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—';
  const [year, month, date] = day.split('-');
  return `${date}/${month}/${year}`;
}

function memberInitials(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function WhatsAppIcon({ size = 13 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
      />
    </svg>
  );
}

function MemberWhatsAppLink({ phone, name }) {
  const digits = toWhatsAppPhone(phone);
  if (!digits) return <span>Sin registrar</span>;
  return (
    <span className="members-padron-contact">
      <span className="members-padron-phone-n">{phone}</span>
      <a
        className="members-wa-btn"
        href={`https://wa.me/${digits}`}
        target="_blank"
        rel="noopener noreferrer"
        title={`WhatsApp ${name || phone}`}
        aria-label={`Abrir WhatsApp de ${name || phone}`}
        onClick={(e) => e.stopPropagation()}
      >
        <WhatsAppIcon size={13} />
      </a>
    </span>
  );
}

function TierChip({ tier, catalog, compact = false, nameOverride = '' }) {
  const name = nameOverride || getTierDisplayName(tier, catalog);
  const { main, sub } = splitTierDisplayName(name);
  return (
    <span
      className={`tier-chip${compact ? ' is-compact' : ''}`}
      style={tierChipVars(tier, catalog)}
      title={name}
    >
      <span className="tier-chip-main">{main}</span>
      {sub ? <span className="tier-chip-sub">{sub}</span> : null}
    </span>
  );
}

function MemberRowMenu({ anchorRef, children }) {
  const menuRef = useRef(null);
  const [box, setBox] = useState(null);
  useEffect(() => {
    const place = () => {
      const anchor = anchorRef.current;
      const menu = menuRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.max(176, menu?.offsetWidth || 176);
      const height = menu?.offsetHeight || 210;
      let left = rect.right - width;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      let top = rect.bottom + 6;
      if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
      setBox((prev) => (
        prev && prev.top === top && prev.left === left ? prev : { top, left }
      ));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [anchorRef]);
  return createPortal(
    <div
      ref={menuRef}
      className="member-row-menu-panel is-floating"
      role="menu"
      style={box ? { top: box.top, left: box.left } : { visibility: 'hidden' }}
    >
      {children}
    </div>,
    document.body,
  );
}

function PadronStatCard({ label, value, color, active, onClick }) {
  const shown = typeof value === 'number' ? value.toLocaleString('es-AR') : value;
  return (
    <button
      type="button"
      className={`members-panel-tab${active ? ' is-on' : ''}`}
      onClick={onClick}
      style={color ? { '--panel-accent': color } : undefined}
      aria-pressed={active}
      title={label}
    >
      <span>{label}</span>
      <b className="tabular-nums">{shown}</b>
    </button>
  );
}

/** Alta de socio. El tipeo vive acá y no vuelve a dibujar el padrón. */
function MemberAltaForm({ formError, onCancel, onSubmit, tiers, tierCatalog, disciplineOptions, formatCurrency }) {
  const [form, setForm] = useState(() => ({ ...emptyMemberForm(), registroId: crypto.randomUUID() }));
  const submitLock = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const joinQuote = useMemo(
    () => duesOnJoin({
      tier: form.tier,
      status: form.status,
      familyGroup: form.familyGroup,
    }, form.joinDate || todayISODateAR()),
    [form.tier, form.status, form.familyGroup, form.joinDate],
  );
  const joinFee = joinQuote.socialCapital || 0;
  const duesAddOns = joinQuote.tennisCapital || 0;

  const updateForm = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'tier') {
        const tier = householdIntegranteTierFor(value);
        next.familyGroup = (prev.familyGroup || []).map((row) => ({ ...row, tier }));
      }
      return next;
    });
  };

  const toggleDiscipline = (discipline) => {
    setForm((prev) => {
      const has = prev.disciplines.includes(discipline);
      return {
        ...prev,
        disciplines: has
          ? prev.disciplines.filter((d) => d !== discipline)
          : [...prev.disciplines, discipline],
      };
    });
  };

  const toggleFamilyDiscipline = (index, discipline) => {
    setForm((prev) => ({
      ...prev,
      familyGroup: prev.familyGroup.map((row, i) => {
        if (i !== index) return row;
        const current = row.disciplines || [];
        const has = current.includes(discipline);
        return {
          ...row,
          disciplines: has
            ? current.filter((d) => d !== discipline)
            : [...current, discipline],
        };
      }),
    }));
  };

  const addFamilyMember = () => {
    setForm((prev) => ({
      ...prev,
      familyGroup: [
        ...prev.familyGroup,
        {
          ...EMPTY_FAMILY_MEMBER,
          tier: householdIntegranteTierFor(prev.tier),
          disciplines: [],
          id: crypto.randomUUID(),
        },
      ],
    }));
  };

  const updateFamilyMember = (index, field, value) => {
    setForm((prev) => ({
      ...prev,
      familyGroup: prev.familyGroup.map((row, i) =>
        i === index ? { ...row, [field]: value } : row
      ),
    }));
  };

  const removeFamilyMember = (index) => {
    setForm((prev) => ({
      ...prev,
      familyGroup: prev.familyGroup.filter((_, i) => i !== index),
    }));
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const el = document.getElementById('members-alta-form');
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      const name = el.querySelector('input[placeholder="Apellido y nombres"]');
      name?.focus?.();
    }, 30);
    return () => window.clearTimeout(timer);
  }, []);

  return (
<form
          id="members-alta-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (submitLock.current) return;
            submitLock.current = true;
            setSubmitting(true);
            try { await onSubmit(form); }
            finally { submitLock.current = false; setSubmitting(false); }
          }}
          className="glass-panel fade-in"
          style={{
            padding: '1.5rem',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            borderRadius: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: '1.35rem',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div>
              <h4 className="serif-font" style={{ fontSize: '1.25rem', margin: 0, color: 'var(--text-gold)' }}>
                Alta de socio titular
              </h4>
              <p style={{ margin: '0.35rem 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                Complete la ficha institucional y, si corresponde, el grupo familiar. Los campos con * son obligatorios.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onCancel}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <X size={14} /> Cerrar
            </button>
          </div>

          {/* 1. Datos personales */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              1. Datos personales
            </h5>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
              <div style={{ gridColumn: '1 / -1', marginBottom: '0.25rem' }}>
                <PhotoPicker
                  value={form.photo}
                  onChange={(photo) => updateForm('photo', photo)}
                  label="Foto del titular (credencial)"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                <label className="form-label">Nombre completo *</label>
                <input className="form-input" required value={form.name} onChange={(e) => updateForm('name', e.target.value)} placeholder="Apellido y nombres" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Tipo documento</label>
                <select className="form-input" value={form.documentType} onChange={(e) => updateForm('documentType', e.target.value)}>
                  <option value="DNI">DNI</option>
                  <option value="Pasaporte">Pasaporte</option>
                  <option value="CUIT">CUIT</option>
                  <option value="Otro">Otro</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">N° documento</label>
                <input className="form-input" value={form.documentNumber} onChange={(e) => updateForm('documentNumber', e.target.value)} placeholder="Sin puntos" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Fecha de nacimiento</label>
                <input type="date" className="form-input" value={form.birthDate} onChange={(e) => updateForm('birthDate', e.target.value)} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Género</label>
                <select className="form-input" value={form.gender} onChange={(e) => updateForm('gender', e.target.value)}>
                  <option value="">—</option>
                  <option value="femenino">Femenino</option>
                  <option value="masculino">Masculino</option>
                  <option value="otro">Otro / Prefiere no decir</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Estado civil</label>
                <select className="form-input" value={form.maritalStatus} onChange={(e) => updateForm('maritalStatus', e.target.value)}>
                  <option value="">—</option>
                  <option value="soltero">Soltero/a</option>
                  <option value="casado">Casado/a</option>
                  <option value="union">Unión convivencial</option>
                  <option value="divorciado">Divorciado/a</option>
                  <option value="viudo">Viudo/a</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Nacionalidad</label>
                <input className="form-input" value={form.nationality} onChange={(e) => updateForm('nationality', e.target.value)} />
              </div>
            </div>
          </section>

          {/* 2. Contacto */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              2. Contacto y domicilio
            </h5>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Email</label>
                <input type="email" className="form-input" value={form.email} onChange={(e) => updateForm('email', e.target.value)} placeholder="correo@ejemplo.com" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Celular WhatsApp *</label>
                <input className="form-input" required value={form.phone} onChange={(e) => updateForm('phone', e.target.value)} placeholder="+549264..." />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Teléfono alternativo</label>
                <input className="form-input" value={form.phoneAlt} onChange={(e) => updateForm('phoneAlt', e.target.value)} />
              </div>
              <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                <label className="form-label">Domicilio</label>
                <input className="form-input" value={form.address} onChange={(e) => updateForm('address', e.target.value)} placeholder="Calle, número, barrio" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Localidad</label>
                <input className="form-input" value={form.city} onChange={(e) => updateForm('city', e.target.value)} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Provincia</label>
                <input className="form-input" value={form.province} onChange={(e) => updateForm('province', e.target.value)} />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Código postal</label>
                <input className="form-input" value={form.postalCode} onChange={(e) => updateForm('postalCode', e.target.value)} />
              </div>
            </div>
          </section>

          {/* 3. Datos de emergencia */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              3. Datos de emergencia
            </h5>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Grupo sanguíneo</label>
                <select className="form-input" value={form.bloodType} onChange={(e) => updateForm('bloodType', e.target.value)}>
                  <option value="">Indique el grupo sanguíneo</option>
                  <option value="A+">A+</option>
                  <option value="A-">A−</option>
                  <option value="B+">B+</option>
                  <option value="B-">B−</option>
                  <option value="AB+">AB+</option>
                  <option value="AB-">AB−</option>
                  <option value="O+">O+</option>
                  <option value="O-">O−</option>
                  <option value="Desconocido">Desconocido</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Obra social</label>
                <input
                  className="form-input"
                  value={form.healthInsurance}
                  onChange={(e) => updateForm('healthInsurance', e.target.value)}
                  placeholder="Indique la obra social"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Contacto de emergencia</label>
                <input
                  className="form-input"
                  value={form.emergencyContact}
                  onChange={(e) => updateForm('emergencyContact', e.target.value)}
                  placeholder="Nombre del contacto"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Número de emergencia</label>
                <input
                  className="form-input"
                  value={form.emergencyPhone}
                  onChange={(e) => updateForm('emergencyPhone', e.target.value)}
                  placeholder="Indique el número de emergencia"
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                <label className="form-label">Clínica de emergencia</label>
                <input
                  className="form-input"
                  value={form.emergencyClinic}
                  onChange={(e) => updateForm('emergencyClinic', e.target.value)}
                  placeholder="Indique la clínica de emergencia"
                />
              </div>
            </div>
          </section>

          {/* 4. Membresía */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              4. Membresía y disciplinas
            </h5>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Categoría club *</label>
                <select className="form-input" value={form.tier} onChange={(e) => updateForm('tier', e.target.value)}>
                  {tiers.filter((t) => !String(t.id).startsWith('interes_por_transaccion')).map((t) => (
                    <option key={t.id} value={t.id}>{getTierOptionLabel(t)}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Estado</label>
                <select className="form-input" value={form.status} onChange={(e) => updateForm('status', e.target.value)}>
                  <option value="active">Activo</option>
                  <option value="pending">Pendiente de aprobación</option>
                  <option value="suspended">Suspendido</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Fecha de ingreso</label>
                <input
                  type="date"
                  className="form-input"
                  lang="es-AR"
                  value={form.joinDate}
                  onChange={(e) => {
                    const joinDate = e.target.value;
                    setForm((prev) => ({
                      ...prev,
                      joinDate,
                      nextDueDate: duesOnJoin({ tier: prev.tier }, joinDate || todayISODateAR()).nextDueDate,
                    }));
                  }}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Hora (Argentina)</label>
                <input
                  type="time"
                  className="form-input"
                  lang="es-AR"
                  value={form.joinTime || ''}
                  onChange={(e) => updateForm('joinTime', e.target.value)}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Próximo vencimiento de cuota</label>
                <input
                  type="date"
                  className="form-input"
                  lang="es-AR"
                  value={form.nextDueDate}
                  onChange={(e) => updateForm('nextDueDate', pinDuesDueDate(e.target.value))}
                />
                <p className="form-hint">Todas las cuotas vencen el día 10 de cada mes.</p>
              </div>
            </div>
            <div style={{ marginTop: '0.85rem' }}>
              <label className="form-label">Disciplinas <span className="members-alta-optional">Opcional</span></label>
              <p style={{ margin: '0.2rem 0 0.45rem', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Si participa en alguna actividad del club, márquela acá.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginTop: 4 }}>
                {disciplineOptions.map((d) => {
                  const active = form.disciplines.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => toggleDiscipline(d)}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: 20,
                        border: active ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
                        background: active ? 'rgba(var(--primary-gold-rgb),0.15)' : 'var(--bg-tertiary)',
                        color: active ? 'var(--text-gold)' : 'var(--text-secondary)',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 4. Facturación */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              5. Facturación y cobranza
            </h5>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Razón social / facturación</label>
                <input className="form-input" value={form.billingName} onChange={(e) => updateForm('billingName', e.target.value)} placeholder="Si difiere del titular" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">CUIT / CUIL</label>
                <input className="form-input" value={form.cuitCuil} onChange={(e) => updateForm('cuitCuil', e.target.value)} placeholder="XX-XXXXXXXX-X" />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Condición IVA</label>
                <select className="form-input" value={form.taxCondition} onChange={(e) => updateForm('taxCondition', e.target.value)}>
                  <option value="consumidor_final">Consumidor final</option>
                  <option value="monotributo">Monotributo</option>
                  <option value="ri">Responsable inscripto</option>
                  <option value="exento">Exento</option>
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Medio de pago habitual</label>
                <select className="form-input" value={form.paymentMethod} onChange={(e) => updateForm('paymentMethod', e.target.value)}>
                  <option value="transferencia">Transferencia</option>
                  <option value="efectivo">Efectivo en sede</option>
                  <option value="debito">Débito automático</option>
                  <option value="tarjeta">Pago POS</option>
                </select>
              </div>
            </div>
            <div style={{ marginTop: '0.9rem' }}>
              {joinQuote.outstandingBalance > 0.009 ? (
                <p style={{ margin: '0 0 0.65rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                  Antes de registrar hay que cobrar la cuota
                  {' '}
                  <strong style={{ color: 'var(--text-gold)' }}>{formatCurrency(joinQuote.outstandingBalance)}</strong>
                  . Los medios son los del cobro de cuotas: efectivo, transferencia, pago POS, débito, mixto y Mercado Pago.
                </p>
              ) : isAmetDuesMember({ tier: form.tier }) ? (
                <p style={{ margin: '0 0 0.65rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                  AMET se inscribe sin cobrar la cuota de entrada. El mes de ingreso no se cobra en el mostrador.
                </p>
              ) : (
                <p style={{ margin: '0 0 0.65rem', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                  Esta categoría no tiene cuota social para cobrar en el alta.
                </p>
              )}
              {joinQuote.outstandingBalance > 0.009 && (
                <div style={{
                  marginTop: '0.65rem',
                  padding: '0.75rem 0.9rem',
                  borderRadius: 10,
                  border: '1px solid var(--border-glass)',
                  background: 'rgba(255,255,255,0.02)',
                  fontSize: '0.82rem',
                  color: 'var(--text-secondary)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
                    <span>Categoría</span>
                    <span style={{ color: 'var(--text-primary)' }}>{getTierDisplayName(form.tier)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
                    <span>Ingreso</span>
                    <span style={{ color: 'var(--text-primary)' }}>{form.joinDate || todayISODateAR()}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
                    <span>{joinQuote.firstSocial?.label || 'Primera cuota social'}</span>
                    <span style={{ color: 'var(--text-primary)' }}>{formatCurrency(joinFee)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
                    <span>Recargo</span>
                    <span style={{ color: 'var(--text-primary)' }}>
                      {joinQuote.firstSocial?.joinedAfterDue ? 'Sin recargo retroactivo' : 'Según el vencimiento de ese mes'}
                    </span>
                  </div>
                  {duesAddOns > 0 ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
                      <span>Abono tenis</span>
                      <span style={{ color: 'var(--text-primary)' }}>{formatCurrency(duesAddOns)}</span>
                    </div>
                  ) : null}
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    Es la cuota social de {joinQuote.firstSocial?.label?.replace(/^Primera cuota social — /, '') || 'ese mes'}.
                    {' '}La siguiente es {joinQuote.nextDueDate}. No se vuelve a liquidar el mes de ingreso.
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* 5. Grupo familiar (opcional) */}
          <section className="members-alta-family">
            <div className="members-alta-family-head">
              <div>
                <h5>
                  6. Grupo familiar
                  <span className="members-alta-optional">Opcional</span>
                </h5>
                <p>
                  Adherentes del titular (cónyuge, hijos, etc.). No es obligatorio para dar el alta; también se pueden sumar después.
                  {householdIntegranteTierFor(form.tier) === 'grupo_familiar_amet' ? (
                    <> En AMET el integrante queda en Grupo familiar (AMET) y no paga cuota.</>
                  ) : null}
                  {joinFee > 0 ? (
                    <> La cuota del grupo es una sola, del titular, de <strong>{formatCurrency(joinFee)}</strong>, y se cobra antes de registrar.</>
                  ) : null}
                </p>
              </div>
              <button
                type="button"
                className="members-alta-add-member"
                onClick={addFamilyMember}
              >
                <Users size={15} aria-hidden /> Sumar integrante
              </button>
            </div>

            {form.familyGroup.length === 0 ? (
              <p className="members-alta-family-empty">
                Sin integrantes por ahora. Podés registrar solo al titular.
              </p>
            ) : (
              <div className="members-alta-family-list">
                {form.familyGroup.map((row, index) => (
                  <div key={row.id || index} className="members-alta-family-card">
                    <div className="members-alta-family-card-top">
                      <strong>Integrante {index + 1}</strong>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => removeFamilyMember(index)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#f87171' }}
                        aria-label="Quitar integrante"
                      >
                        <Trash2 size={14} /> Quitar
                      </button>
                    </div>
                    <div className="members-alta-family-grid">
                      <div style={{ gridColumn: '1 / -1' }}>
                        <PhotoPicker
                          value={row.photo}
                          onChange={(photo) => updateFamilyMember(index, 'photo', photo)}
                          label="Foto del adherente"
                          size={72}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                        <label className="form-label">Nombre completo</label>
                        <input
                          className="form-input"
                          value={row.name}
                          onChange={(e) => updateFamilyMember(index, 'name', e.target.value)}
                          placeholder="Apellido y nombres"
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">Vínculo</label>
                        <select
                          className="form-input"
                          value={row.relationship}
                          onChange={(e) => updateFamilyMember(index, 'relationship', e.target.value)}
                        >
                          {RELATIONSHIP_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">DNI</label>
                        <input
                          className="form-input"
                          value={row.documentNumber}
                          onChange={(e) => updateFamilyMember(index, 'documentNumber', e.target.value)}
                          placeholder="Sin puntos"
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">Nacimiento</label>
                        <input
                          type="date"
                          className="form-input"
                          value={row.birthDate}
                          onChange={(e) => updateFamilyMember(index, 'birthDate', e.target.value)}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">Categoría</label>
                        <input
                          className="form-input"
                          readOnly
                          tabIndex={-1}
                          value={getTierDisplayName(householdIntegranteTierFor(form.tier), tierCatalog)}
                        />
                      </div>
                      <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                        <label className="form-label">Disciplinas <span className="members-alta-optional">Opcional</span></label>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: 4 }}>
                          {disciplineOptions.map((d) => {
                            const active = (row.disciplines || []).includes(d);
                            return (
                              <button
                                key={d}
                                type="button"
                                onClick={() => toggleFamilyDiscipline(index, d)}
                                style={{
                                  padding: '0.3rem 0.65rem',
                                  borderRadius: 20,
                                  border: active ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
                                  background: active ? 'rgba(var(--primary-gold-rgb),0.15)' : 'var(--bg-tertiary)',
                                  color: active ? 'var(--text-gold)' : 'var(--text-secondary)',
                                  fontSize: '0.75rem',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  fontFamily: 'inherit',
                                }}
                              >
                                {d}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="members-alta-add-member is-block"
                  onClick={addFamilyMember}
                >
                  <Plus size={15} aria-hidden /> Sumar otro integrante
                </button>
              </div>
            )}
          </section>

          {/* 6. Notas */}
          <section>
            <h5 style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)' }}>
              7. Observaciones
            </h5>
            <textarea
              className="form-input"
              rows={3}
              value={form.notes}
              onChange={(e) => updateForm('notes', e.target.value)}
              placeholder="Notas internas de secretaría, condiciones especiales, etc."
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
          </section>

          {formError && (
            <p style={{ color: '#ef4444', margin: 0, fontSize: '0.88rem' }}>{formError}</p>
          )}

          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end', borderTop: '1px solid var(--border-glass)', paddingTop: '1rem' }}>
            <button type="button" className="btn btn-secondary" onClick={onCancel}>
              Cancelar
            </button>
            <button type="submit" disabled={submitting} className="btn btn-tan" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 180, justifyContent: 'center' }}>
              <UserPlus size={16} />
              {joinQuote.outstandingBalance > 0.009 ? 'Cobrar cuota y registrar' : 'Registrar socio'}
            </button>
          </div>
        </form>
  );
}

function CategoryFilter({ value, tiers, onChange }) {
  const options = useMemo(() => [
    { id: 'todos', name: 'Todas las categorías' },
    ...tiers.map((tier) => ({ id: tier.id, name: tier.name })),
  ], [tiers]);
  const selected = Math.max(0, options.findIndex((option) => option.id === value));
  const current = options[selected] || options[0];
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(selected);
  const rootRef = useRef(null);
  const menuRef = useRef(null);
  const [box, setBox] = useState(null);

  useEffect(() => {
    if (!open) return undefined;
    const place = () => {
      const node = rootRef.current;
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 360), window.innerWidth - 24);
      let left = rect.left;
      if (left + width > window.innerWidth - 12) left = Math.max(12, window.innerWidth - 12 - width);
      const estimated = Math.min(options.length * 48 + 20, Math.round(window.innerHeight * 0.7));
      let top = rect.bottom + 8;
      if (top + estimated > window.innerHeight - 12) top = Math.max(12, rect.top - 8 - estimated);
      setBox((prev) => (
        prev && prev.top === top && prev.left === left && prev.width === width
          ? prev
          : { top, left, width }
      ));
    };
    place();
    const onPointer = (event) => {
      const target = event.target;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('mousedown', onPointer);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open || !box) return;
    menuRef.current?.focus();
  }, [open, box]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, cursor]);

  function choose(id) {
    onChange(id);
    setOpen(false);
    rootRef.current?.querySelector('button')?.focus();
  }

  function onMenuKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      rootRef.current?.querySelector('button')?.focus();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setCursor((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setCursor((index) => Math.max(0, index - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setCursor(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setCursor(options.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = options[cursor];
      if (option) choose(option.id);
    }
  }

  return (
    <div className="members-toolbar-filter" ref={rootRef}>
      <span className="members-toolbar-filter-ico" aria-hidden="true">
        <Filter size={14} />
      </span>
      <button
        type="button"
        className="members-toolbar-select"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Filtrar por categoría"
        onClick={() => {
          setCursor(selected);
          setOpen((isOpen) => !isOpen);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setCursor(selected);
            setOpen(true);
          }
        }}
      >
        {current?.name || 'Todas las categorías'}
      </button>
      {open && box ? createPortal(
        <ul
          ref={menuRef}
          className="members-tier-menu"
          role="listbox"
          aria-label="Filtrar por categoría"
          tabIndex={-1}
          style={{ top: box.top, left: box.left, width: box.width }}
          onKeyDown={onMenuKey}
        >
          {options.map((option, index) => (
            <li key={option.id} role="none">
              <button
                type="button"
                role="option"
                aria-selected={option.id === value}
                data-cursor={index === cursor ? 'true' : undefined}
                className={index === cursor ? 'is-cursor' : undefined}
                onMouseEnter={() => setCursor(index)}
                onClick={() => choose(option.id)}
              >
                {option.name}
              </button>
            </li>
          ))}
        </ul>,
        document.body,
      ) : null}
    </div>
  );
}

/** Gestión de socios titulares y adherentes familiares. */
export default function MembersTab({
  members,
  setMembers,
  addJournalEntry,
  formatCurrency,
  onOpenProfile,
  disciplineOptions = DISCIPLINE_OPTIONS,
  tierCatalog = [],
  setTierCatalog,
  updateMember = null,
  /** false = solo cobro (caja); true = alta / baja / editar padrón. */
  canEditMember = true,
  onAccountEntry = null,
  membersCount = 0,
  membersLoading = false,
  membersProgress = { loaded: 0, total: 0 },
  membershipApplications = [],
  setMembershipApplications,
  portalAccessRequests = [],
  setPortalAccessRequests,
  onSendMessage,
  paymentPlans = [],
  paymentTolerance = 1000,
  /** Cabecera del panel: Alta / Baja / Reactivar con la misma lógica visual del contador. */
  onPadronOpsChange = null,
}) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const actorName = user?.fullName || user?.name || user?.email || '';
  const actorId = user?.id || '';
  const actorEmail = user?.email || '';
  const allowPadronWrite = canEditMember && Boolean(setMembers || updateMember);
  const {
    SOCIETAS_MEMBERSHIP_ALTAS,
    SOCIETAS_MEMBERSHIP_BAJAS,
  } = useSnapshotSeed(['societasMembershipMoves'], membershipMovesSeed);
  const tiers = getActiveTiers(tierCatalog);
  const defaultTierId = tiers[0]?.id || 'socio_individual';
  const [tierFilter, setTierFilter] = useState('todos');
  const [quickFilter, setQuickFilter] = useState(() => (
    readMembersPanel('titulares') === 'titulares' ? 'activos' : null
  ));
  const [exactTitulares, setExactTitulares] = useState(null);
  const [exactActivos, setExactActivos] = useState(() => Number(membersCount) || 0);
  const [inactiveOpenToken] = useState(0);
  const [inactiveCount, setInactiveCount] = useState(null);
  const [inactiveReady, setInactiveReady] = useState(false);
  const [inactiveLoading, setInactiveLoading] = useState(false);
  const [membersPanel, setMembersPanel] = useState(() => readMembersPanel('titulares'));
  const [searchQuery, setSearchQuery] = useState('');
  const [requestFocus, setRequestFocus] = useState(null);
  const { rows: remoteHits, busy: remoteSearching, error: directoryError, refresh: refreshSearch } = useMemberDirectorySearch(searchQuery);
  const [page, setPage] = useState(1);
  const phoneLayout = usePhoneLayout();
  const pageSize = phoneLayout ? MEMBERS_PAGE_SIZE_PHONE : MEMBERS_PAGE_SIZE;
  const [showAddForm, setShowAddForm] = useState(false);
  const [altaNonce, setAltaNonce] = useState(0);
  const [altaSuccess, setAltaSuccess] = useState(null);
  const [formError, setFormError] = useState('');
  const [expandedMemberId, setExpandedMemberId] = useState(null);
  const [actionsMenuId, setActionsMenuId] = useState(null);
  const actionsBtnRef = useRef(null);
  const [cardMember, setCardMember] = useState(null);
  const [collectMember, setCollectMember] = useState(null);
  const [altaPayDraft, setAltaPayDraft] = useState(null);
  const altaPayDraftRef = useRef(null);
  const altaPaySavedRef = useRef(null);
  const altaPayDoneRef = useRef(false);
  const altaPayAttemptRef = useRef(false);
  const [lifecycleTarget, setLifecycleTarget] = useState(null); // { member, action }
  const [bajaOpen, setBajaOpen] = useState(false);
  const [reactivationEpoch, setReactivationEpoch] = useState(0);
  const [reactivateOpen, setReactivateOpen] = useState(false);
  const [reactivateMember, setReactivateMember] = useState(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [lifecycleError, setLifecycleError] = useState('');
  const [credsTarget, setCredsTarget] = useState(null);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [credsBusy, setCredsBusy] = useState(false);
  const [credsError, setCredsError] = useState('');
  const [credsResult, setCredsResult] = useState(null);
  const [credsSending, setCredsSending] = useState('');
  const [credsNotice, setCredsNotice] = useState('');
  const [actionFlash, setActionFlash] = useState('');
  const [pendingApplicationId, setPendingApplicationId] = useState(null);
  const [credsFromRequest, setCredsFromRequest] = useState(null);

  const [showAddAdherentId, setShowAddAdherentId] = useState(null);
  const [adhName, setAdhName] = useState('');
  const [adhPhoto, setAdhPhoto] = useState('');
  const [adhRelationship, setAdhRelationship] = useState('Hijo/a');
  const [adhTier, setAdhTier] = useState(defaultTierId);
  const [adhDisciplines, setAdhDisciplines] = useState([]);

  useEffect(() => {
    if (altaSuccess) document.getElementById('members-alta-success')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }, [altaSuccess]);

  const resetAltaNotice = () => {
    setFormError('');
    setPendingApplicationId(null);
  };

  const openAltaForm = () => {
    setAltaSuccess(null);
    resetAltaNotice();
    setAltaNonce((n) => n + 1);
    setShowAddForm(true);
  };

  const closeAltaForm = () => {
    resetAltaNotice();
    setShowAddForm(false);
  };

  const persistApplication = async (next) => {
    if (typeof setMembershipApplications !== 'function') return;
    if (isSupabaseConfigured) {
      const saved = await repos.upsertMembershipApplication(next);
      setMembershipApplications((prev) => prev.map((a) => (a.id === saved.id ? saved : a)));
      return;
    }
    setMembershipApplications((prev) => prev.map((a) => (a.id === next.id ? next : a)));
  };

  const persistAccessRequest = async (next) => {
    if (typeof setPortalAccessRequests !== 'function') return;
    if (isSupabaseConfigured) {
      const saved = await repos.upsertPortalAccessRequest(next);
      setPortalAccessRequests((prev) => prev.map((r) => (r.id === saved.id ? saved : r)));
      return;
    }
    setPortalAccessRequests((prev) => prev.map((r) => (r.id === next.id ? next : r)));
  };

  const tierAccentById = useMemo(() => {
    const painted = assignDistinctStatColors(
      getActiveTiers(tierCatalog).map((t) => ({ id: t.id, color: t.color })),
      PADRON_RESERVED_COLORS,
    );
    return new Map(painted.map((t) => [String(t.id).toLowerCase(), t.color]));
  }, [tierCatalog]);
  const [listReady, setListReady] = useState(false);
  const [padronStatsReady, setPadronStatsReady] = useState(false);
  useEffect(() => {
    let idleId = 0;
    let timerId = 0;
    const clear = () => {
      if (idleId && typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      if (timerId) window.clearTimeout(timerId);
      idleId = 0;
      timerId = 0;
    };
    const arm = (fn, timeout) => {
      clear();
      if (typeof window.requestIdleCallback === 'function') {
        idleId = window.requestIdleCallback(fn, { timeout });
      } else {
        timerId = window.setTimeout(fn, 1);
      }
    };
    arm(() => {
      setListReady(true);
      arm(() => setPadronStatsReady(true), 520);
    }, 40);
    return clear;
  }, []);
  const household = useMemo(() => {
    if (!padronStatsReady) return EMPTY_PADRON_HOUSEHOLD;
    const stats = buildPadronHouseholdStats(members, {
      tierCatalog,
      reservedColors: PADRON_RESERVED_COLORS,
    });
    return {
      ...stats,
      byTier: stats.byTier.map((t) => ({
        ...t,
        color: tierAccentById.get(String(t.id).toLowerCase()) || t.color,
      })),
    };
  }, [padronStatsReady, members, tierCatalog, tierAccentById]);

  const moveIds = useMemo(() => ({
    altas: new Set(SOCIETAS_MEMBERSHIP_ALTAS.map((row) => memberMoveKey(row.memberId))),
    bajas: new Set(uniqueBajas(SOCIETAS_MEMBERSHIP_BAJAS).map((row) => memberMoveKey(row.memberId))),
  }), [SOCIETAS_MEMBERSHIP_ALTAS, SOCIETAS_MEMBERSHIP_BAJAS]);

  const localDirectory = useMemo(() => mergeMembersById(members), [members]);
  const localNumbers = useMemo(() => new Set(localDirectory.map(row => String(row.memberId))), [localDirectory]);
  const searchDirectory = useMemo(() => {
    const additional = remoteHits.filter(row => !localNumbers.has(String(row.memberId)));
    return additional.length ? mergeMembersById(localDirectory, additional) : localDirectory;
  }, [localDirectory, localNumbers, remoteHits]);

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    repos.countMembers('inactive')
      .then((count) => {
        if (!cancelled) setInactiveCount(count);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reactivationEpoch]);

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    const fromLoaded = household.titularesActivos;
    if (fromLoaded) {
      setExactTitulares((prev) => Math.max(Number(prev) || 0, fromLoaded));
    }
    repos.countActiveTitulares()
      .then((count) => {
        if (cancelled || !count) return;
        setExactTitulares((prev) => Math.max(Number(prev) || 0, Number(count) || 0));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [household.titularesActivos, reactivationEpoch]);

  useEffect(() => {
    setExactActivos((prev) => Math.max(Number(prev) || 0, Number(membersCount) || 0));
  }, [membersCount]);

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    repos.countMembers('active')
      .then((count) => {
        if (cancelled || !count) return;
        setExactActivos((prev) => Math.max(Number(prev) || 0, Number(count) || 0));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [reactivationEpoch]);

  const loadInactiveMembers = useCallback(() => {
    if (inactiveReady || inactiveLoading || !isSupabaseConfigured || typeof setMembers !== 'function') return;
    setInactiveLoading(true);
    repos.listInactivePreview()
      .then((rows) => {
        setMembers((prev) => mergeMembersById(prev, rows || []));
        setInactiveReady(true);
      })
      .catch(() => {})
      .finally(() => setInactiveLoading(false));
  }, [inactiveReady, inactiveLoading, setMembers]);

  useEffect(() => {
    if (quickFilter === 'bajas') loadInactiveMembers();
  }, [quickFilter, loadInactiveMembers]);

  useEffect(() => {
    if (!expandedMemberId || !isSupabaseConfigured || typeof setMembers !== 'function') return undefined;
    let cancelled = false;
    repos.getMemberByNumber(expandedMemberId, { withPayments: true })
      .then((full) => {
        if (cancelled || !full) return;
        setMembers((prev) => {
          const idx = (prev || []).findIndex((m) => String(m.memberId) === String(full.memberId));
          const current = idx >= 0 ? prev[idx] : null;
          const hydrated = mergeMemberRecord(current, { ...full, recordScope: 'full' });
          if (idx < 0) return mergeMembersById(prev, [hydrated]);
          return prev.map((m, i) => (i === idx ? hydrated : m));
        }, { alreadyPersisted: true });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [expandedMemberId, setMembers]);

  useEffect(() => {
    if (!actionsMenuId) return undefined;
    const closeOnOutsideClick = (e) => {
      if (!e.target.closest?.('.member-row-actions, .member-row-menu-panel')) setActionsMenuId(null);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [actionsMenuId]);

  const filteredMembers = useMemo(() => {
    if (!listReady && !searchQuery.trim()) return [];
    const raw = searchQuery.trim();
    const q = raw.toLowerCase();
    const remoteIds = new Set(remoteHits.map((hit) => String(hit?.memberId || '')));
    const hits = searchDirectory.filter((m) => {
      const matchesSearch = !q
        || remoteIds.has(String(m.memberId || ''))
        || memberMatchesDirectoryQuery(m, raw);
      if (!matchesSearch) return false;
      if (q) return true;
      if (quickFilter === 'activos') {
        return isTitularMember(m) && isLiveMember(m);
      }
      if (quickFilter === 'familia') {
        return isFamilyDependent(m) && isLiveMember(m);
      }
      if (quickFilter === 'altas') {
        return moveIds.altas.has(memberMoveKey(m.memberId));
      }
      if (quickFilter === 'bajas') {
        return moveIds.bajas.has(memberMoveKey(m.memberId)) || (m.status || '') === 'inactive';
      }
      if ((m.status || '') === 'inactive') return false;
      const matchesTier = tierFilter === 'todos'
        || String(m.tier || '').toLowerCase() === String(tierFilter).toLowerCase();
      return matchesTier;
    });
    // Duplicados históricos (ej. 10698 Yacante) no deben verse en padrón/búsqueda.
    const operational = filterOperationalSearchHits(hits, raw);
    if (!q) return operational;
    return operational.map(member => ({ member, rank: rankMemberSearchHit(member, raw) }))
      .sort((a, b) => a.rank - b.rank || String(a.member.name || '').localeCompare(String(b.member.name || ''), 'es'))
      .map(hit => hit.member);
  }, [listReady, searchDirectory, searchQuery, remoteHits, tierFilter, quickFilter, moveIds]);

  const requestHits = useMemo(
    () => searchRequestDirectoryHits(searchQuery, {
      applications: membershipApplications,
      accessRequests: portalAccessRequests,
      listedMembers: filteredMembers,
    }),
    [searchQuery, membershipApplications, portalAccessRequests, filteredMembers],
  );

  const openRequestsCount = useMemo(() => {
    const accessOpen = splitAccessRequestInbox(portalAccessRequests).open.length;
    const joinOpen = (membershipApplications || []).filter((a) => a.status === 'pending').length;
    return accessOpen + joinOpen;
  }, [portalAccessRequests, membershipApplications]);

  const selectMembersPanel = useCallback((panelId, keepFilters = false) => {
    if (!MEMBERS_PANEL_IDS.includes(panelId)) return;
    setMembersPanel(panelId);
    if (panelId === 'inactive') setSearchQuery('');
    if (!keepFilters && panelId === 'titulares') {
      setQuickFilter('activos');
      setTierFilter('todos');
    } else if (!keepFilters && panelId === 'padron') {
      setQuickFilter(null);
      setTierFilter('todos');
    }
    try {
      localStorage.setItem(MEMBERS_PANEL_STORAGE, panelId);
    } catch {
      /* private mode */
    }
  }, []);

  useEffect(() => {
    if (searchParams.get('alta') !== '1' || !allowPadronWrite) return;
    selectMembersPanel('titulares');
    setAltaSuccess(null);
    resetAltaNotice();
    setAltaNonce((n) => n + 1);
    setShowAddForm(true);
    const next = new URLSearchParams(searchParams);
    next.delete('alta');
    setSearchParams(next, { replace: true });
  }, [allowPadronWrite, searchParams, selectMembersPanel, setSearchParams]);

  const titularesCount = Math.max(
    Number(exactTitulares) || 0,
    Number(household.titularesActivos) || 0,
  );
  const clubDay = todayAR();
  const localActiveCount = useMemo(() => members.filter(member => isLiveMember(member, clubDay)).length, [members, clubDay]);
  const activosCount = Math.max(
    Number(exactActivos) || 0,
    Number(membersCount) || 0,
    localActiveCount,
  );

  useEffect(() => {
    if (typeof onPadronOpsChange !== 'function') return undefined;
    if (!allowPadronWrite) {
      onPadronOpsChange(null);
      return undefined;
    }
    onPadronOpsChange({
      altaOpen: showAddForm,
      openBaja: () => setBajaOpen(true),
      openReactivate: () => {
        setReactivateMember(null);
        setReactivateOpen(true);
      },
      openAlta: () => {
        selectMembersPanel('titulares');
        openAltaForm();
      },
      closeAlta: closeAltaForm,
      toggleAlta: () => {
        if (showAddForm) {
          closeAltaForm();
          return;
        }
        selectMembersPanel('titulares');
        openAltaForm();
      },
    });
    return undefined;
  }, [allowPadronWrite, onPadronOpsChange, showAddForm, selectMembersPanel]);

  useEffect(() => {
    if (typeof onPadronOpsChange !== 'function') return undefined;
    return () => onPadronOpsChange(null);
  }, [onPadronOpsChange]);

  const familyGroups = useMemo(
    () => (padronStatsReady ? listFamilyGroups(searchDirectory) : []),
    [padronStatsReady, searchDirectory],
  );

  const filteredFamilies = useMemo(() => {
    const q = searchQuery.trim();
    return familyGroups.filter((group) => {
      if (q && !familyGroupMatchesQuery(group, q)) return false;
      if (q) return true;
      if (quickFilter === 'activos') return (group.status || 'active') === 'active';
      if (quickFilter === 'familia') return true;
      if (quickFilter === 'altas') {
        return group.members.some((m) => moveIds.altas.has(memberMoveKey(m.memberId)));
      }
      if (quickFilter === 'bajas') {
        return group.members.some((m) => (
          moveIds.bajas.has(memberMoveKey(m.memberId)) || (m.status || '') === 'inactive'
        ));
      }
      if (!q && group.members.every((m) => (m.status || '') === 'inactive')) return false;
      if (tierFilter === 'todos') return true;
      const wanted = String(tierFilter).toLowerCase();
      return group.members.some((m) => String(m.tier || '').toLowerCase() === wanted);
    });
  }, [familyGroups, searchQuery, quickFilter, tierFilter, moveIds]);

  const totalPages = Math.max(1, Math.ceil(filteredMembers.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageMembers = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredMembers.slice(start, start + pageSize);
  }, [filteredMembers, safePage, pageSize]);

  useEffect(() => {
    setPage(1);
    setExpandedMemberId(null);
  }, [searchQuery, tierFilter, quickFilter]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const exportTierLabel = tierFilter === 'todos'
    ? 'Padrón completo'
    : getTierDisplayName(tierFilter, tierCatalog);
  const exportTierSlug = String(exportTierLabel)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '') || 'padron';

  const loadPadronForExport = async () => {
    let list = members;
    if (isSupabaseConfigured) {
      repos.invalidateMembersListCache();
      const fresh = await repos.listMembers();
      list = attachHouseholdToMembers(fresh || []);
    }
    list = filterOperationalMembers(list);
    if (tierFilter === 'todos') return list;
    const wanted = String(tierFilter).toLowerCase();
    return list.filter((member) => String(member.tier || '').toLowerCase() === wanted);
  };

  const handleExportPadronPdf = async () => {
    if (exportingPdf || exportingExcel) return;
    setExportingPdf(true);
    try {
      await exportMembersPdf(await loadPadronForExport(), {
        formatCurrency,
        filterLabel: exportTierLabel,
        fileName: `jockey_club_padron_${exportTierSlug}_${todayAR()}.pdf`,
        tierCatalog,
      });
    } catch (err) {
      window.alert(err?.message || 'No se pudo generar el PDF del padrón.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleExportPadronExcel = async () => {
    if (exportingPdf || exportingExcel) return;
    setExportingExcel(true);
    try {
      await exportMembersExcel(await loadPadronForExport(), {
        filterLabel: exportTierLabel,
        fileName: `jockey_club_padron_${exportTierSlug}_${todayAR()}.xlsx`,
        tierCatalog,
      });
    } catch (err) {
      window.alert(err?.message || 'No se pudo generar el Excel del padrón.');
    } finally {
      setExportingExcel(false);
    }
  };

  const handleAddMember = async (form) => {
    setFormError('');
    if (!allowPadronWrite) {
      setFormError('Tu rol no puede dar de alta socios.');
      return;
    }
    if (!form.name.trim()) {
      setFormError('El nombre completo es obligatorio.');
      return;
    }
    if (!form.phone.trim()) {
      setFormError('El teléfono WhatsApp es obligatorio.');
      return;
    }
    if (form.documentNumber.trim() && members.some((m) => m.documentNumber === form.documentNumber.trim())) {
      setFormError('Ya existe un socio con ese documento.');
      return;
    }

    if ((form.familyGroup || []).some(f => !String(f.name || '').trim() && (f.documentNumber || f.birthDate || f.photo))) {
      setFormError('Completá el nombre de cada integrante que tenga datos cargados.');
      return;
    }
    const familyReady = (form.familyGroup || []).filter((f) => String(f?.name || '').trim());

    let memberId = allocateNextMemberNumber(members);
    if (isSupabaseConfigured && typeof repos.nextClubMemberNumber === 'function') {
      try {
        memberId = await repos.nextClubMemberNumber(members);
      } catch {
        /* correlativo local si falla la RPC */
      }
    }
    const joinDate = form.joinDate || todayISODateAR();
    const joinTime = form.joinTime || nowTimeAR();
    const dues = duesOnJoin({
      name: form.name,
      tier: form.tier,
      familyGroup: familyReady,
      status: form.status,
    }, joinDate);
    const firstDues = dues.outstandingBalance;
    const mustPay = firstDues > 0.009;
    const nextDue = pinDuesDueDate(form.nextDueDate || dues.nextDueDate, { tier: form.tier });

    const adherents = familyReady.map((f) => ({
      id: f.id,
      name: f.name.trim(),
      photo: f.photo || '',
      relationship: f.relationship || 'Otro',
      documentNumber: (f.documentNumber || '').trim(),
      birthDate: f.birthDate || null,
      tier: householdIntegranteTierFor(form.tier),
      disciplines: f.disciplines || [],
      outstandingBalance: 0,
      status: 'active',
    }));

    const newMember = {
      registroId: form.registroId,
      name: form.name.trim(),
      photo: form.photo || '',
      memberId,
      documentType: form.documentType,
      documentNumber: form.documentNumber.trim(),
      birthDate: form.birthDate || null,
      gender: form.gender || null,
      maritalStatus: form.maritalStatus || null,
      nationality: form.nationality.trim() || 'Argentina',
      email: form.email.trim(),
      phone: form.phone.trim(),
      phoneAlt: form.phoneAlt.trim(),
      address: form.address.trim(),
      city: form.city.trim(),
      province: form.province.trim(),
      postalCode: form.postalCode.trim(),
      tier: form.tier,
      status: form.status,
      joinDate,
      joinTime,
      nextDueDate: nextDue,
      overdueSince: firstDues > 0 ? joinDate : null,
      paymentMethod: form.paymentMethod,
      billingName: form.billingName.trim() || form.name.trim(),
      cuitCuil: form.cuitCuil.trim(),
      taxCondition: form.taxCondition,
      disciplines: form.disciplines,
      emergencyContact: form.emergencyContact.trim(),
      emergencyPhone: form.emergencyPhone.trim(),
      bloodType: form.bloodType.trim(),
      healthInsurance: form.healthInsurance.trim(),
      emergencyClinic: form.emergencyClinic.trim(),
      notes: form.notes.trim(),
      outstandingBalance: firstDues,
      chargeFirstDues: mustPay,
      ...(firstDues > 0 && Array.isArray(dues.duesOpenPeriods) ? { duesOpenPeriods: dues.duesOpenPeriods } : {}),
      yearsActive: 1,
      adherents,
      meta: collectMemberMeta({
        bloodType: form.bloodType.trim(),
        healthInsurance: form.healthInsurance.trim(),
        emergencyClinic: form.emergencyClinic.trim(),
        joinTime,
        altaActorId: actorId || null,
        altaActorName: actorName || null,
        altaActorEmail: actorEmail || null,
        altaRegistradaAt: new Date().toISOString(),
        registeredByName: actorName || null,
      }),
    };

    if (mustPay) {
      altaPayDraftRef.current = newMember;
      altaPaySavedRef.current = null;
      altaPayDoneRef.current = false;
      altaPayAttemptRef.current = false;
      setAltaPayDraft(newMember);
      return;
    }

    try {
      if (isSupabaseConfigured && adherents.length) {
        const saved = await repos.upsertMember(newMember, { registroId: newMember.registroId });
        setMembers(prev => [saved, ...prev.filter(row => row.id !== saved.id)], { alreadyPersisted: true });
        await finishRegisteredAlta(saved, newMember);
      } else {
        setMembers([newMember, ...members]);
        await finishRegisteredAlta(newMember);
      }
    } catch (error) {
      setFormError(error.message || 'No se pudo guardar el alta.');
    }
  };

  const finishRegisteredAlta = async (registered, draft = registered) => {
    let familyCount = draft.adherents?.length || 0;
    let familyError = '';
    if (isSupabaseConfigured && familyCount) {
      try {
        const rows = await repos.persistAltaHousehold(registered.memberId);
        familyCount = rows.length;
        const ids = new Set(rows.map(row => row.id));
        setMembers(prev => [...rows, ...prev.filter(row => !ids.has(row.id))], { alreadyPersisted: true });
      } catch (error) {
        familyCount = 0;
        familyError = error.message || 'El grupo familiar está pendiente.';
      }
    }
    if (pendingApplicationId) {
      const app = membershipApplications.find((a) => a.id === pendingApplicationId);
      if (app) {
        deliverAccessFromRequest('alta', {
          ...app,
          fullName: registered.name,
          email: registered.email || app.email,
          phone: registered.phone || app.phone,
          documentNumber: registered.documentNumber || app.documentNumber,
        }, registered).catch(() => {
          void persistApplication(markApplicationApproved(app, registered));
        });
      }
    }
    setAltaSuccess({
      name: registered.name,
      memberId: registered.memberId,
      familyCount, familyError,
      member: registered,
    });
    setAltaPayDraft(null);
    altaPayDraftRef.current = null;
    resetAltaNotice();
    setShowAddForm(false);
  };

  const withAltaDues = (saved, draft) => {
    if (!saved) return draft;
    if (draft?.adherents?.length && saved.id) return { ...draft, ...saved };
    const periods = Array.isArray(saved.duesOpenPeriods) && saved.duesOpenPeriods.length
      ? saved.duesOpenPeriods
      : draft?.duesOpenPeriods;
    return {
      ...draft,
      ...saved,
      outstandingBalance: Number(saved.outstandingBalance) > 0.009
        ? saved.outstandingBalance
        : draft?.outstandingBalance,
      duesOpenPeriods: periods,
      nextDueDate: saved.nextDueDate || draft?.nextDueDate,
    };
  };

  async function recoverPaidFamily(saved, draft) {
    if (!draft.adherents?.length || !saved?.id || !isSupabaseConfigured) return false;
    if (!await repos.familyEnrollmentPaid(saved.id)) return false;
    const current = await repos.getMemberByNumber(saved.memberId, { withPayments: true }) || saved;
    altaPayDoneRef.current = true;
    setMembers(prev => [current, ...prev.filter(row => row.id !== current.id)], { alreadyPersisted: true });
    await finishRegisteredAlta(current, draft);
    return true;
  }

  const prepareAltaAccount = async () => {
    const draft = altaPayDraftRef.current;
    if (!draft) return null;
    if (!isSupabaseConfigured) return draft;
    const saved = altaPaySavedRef.current || withAltaDues(await repos.upsertMember(draft, { registroId: draft.adherents?.length ? draft.registroId : null }), draft);
    altaPaySavedRef.current = saved;
    if (await recoverPaidFamily(saved, draft)) throw new Error('El cobro del alta ya está registrado.');
    // El QR puede acreditarse aun después de cerrar esta ventana.
    if (draft.adherents?.length) altaPayAttemptRef.current = true;
    return saved;
  };

  const cancelAltaPayment = async () => {
    const saved = altaPaySavedRef.current;
    const done = altaPayDoneRef.current;
    const familyPaymentAttempted = altaPayAttemptRef.current && altaPayDraftRef.current?.adherents?.length;
    setAltaPayDraft(null);
    altaPayDraftRef.current = null;
    altaPaySavedRef.current = null;
    if (!done && !familyPaymentAttempted && saved?.id && isSupabaseConfigured && typeof repos.discardMember === 'function') {
      try {
        await repos.discardMember(saved.id);
      } catch (err) {
        setFormError(err?.message || 'No se pudo anular el alta sin pago.');
      }
    }
  };

  const handleConfirmAltaPay = async (payload) => {
    const draft = altaPayDraftRef.current;
    if (!draft) return;
    if (payload?.alreadyApplied) {
      altaPayDoneRef.current = true;
      let fresh = altaPaySavedRef.current || draft;
      if (isSupabaseConfigured && fresh.memberId) {
        try {
          fresh = await repos.getMemberByNumber(fresh.memberId, { withPayments: true }) || fresh;
        } catch {
          /* el webhook ya acreditó; se muestra la ficha que quedó */
        }
      }
      if (typeof setMembers === 'function') {
        setMembers((prev) => {
          const list = prev || [];
          const idx = list.findIndex((row) => row.memberId === fresh.memberId);
          if (idx < 0) return [fresh, ...list];
          return list.map((row) => (row.memberId === fresh.memberId ? { ...row, ...fresh } : row));
        }, { alreadyPersisted: true });
      }
      await finishRegisteredAlta(fresh, draft);
      return;
    }
    let saved = altaPaySavedRef.current;
    if (isSupabaseConfigured && !saved?.id) {
      saved = withAltaDues(await repos.upsertMember(draft, { registroId: draft.adherents?.length ? draft.registroId : null }), draft);
      altaPaySavedRef.current = saved;
    }
    if (await recoverPaidFamily(saved, draft)) return;
    const account = saved?.id ? saved : draft;
    altaPayAttemptRef.current = true;
    try {
      const result = await persistDuesCollection(
        recordDuesCollection(account, {
          ...payload, members, paymentPlans,
          operationId: draft.adherents?.length ? `alta-familiar-${draft.registroId}` : null,
        }),
        { setMembers, updateMember, addJournalEntry, onAccountEntry },
      );
      altaPayDoneRef.current = true;
      void deliverPaymentReceipt({
        member: result.member,
        payment: result.payment,
        onSendMessage,
        kind: 'cuota',
        deliverReceipt: payload.deliverReceipt,
      });
      if (result.also?.payment) {
        void deliverPaymentReceipt({
          member: result.also.member || result.member,
          payment: result.also.payment,
          onSendMessage,
          kind: 'cuota',
          deliverReceipt: payload.deliverReceipt,
        });
      }
      await finishRegisteredAlta(result.member || account, draft);
    } catch (err) {
      const paidAnyway = err?.code === 'JOURNAL_POST_FAILED' || err?.code === 'JOURNAL_MISSING_HANDLER';
      if (paidAnyway) {
        altaPayDoneRef.current = true;
        await finishRegisteredAlta(account, draft);
        return;
      }
      if (!draft.adherents?.length && !altaPayDoneRef.current && saved?.id && isSupabaseConfigured && typeof repos.discardMember === 'function') {
        try {
          await repos.discardMember(saved.id);
          altaPaySavedRef.current = null;
        } catch {
          /* queda la ficha y el reintento cobra sobre esa misma */
        }
      }
      throw err;
    }
  };

  const handleConfirmCollect = async (payload) => {
    const member = collectMember;
    if (!member) return;
    if (payload?.alreadyApplied) {
      if (member.memberId) {
        repos.getMemberByNumber(member.memberId, { withPayments: true })
          .then((fresh) => { if (fresh) updateMember?.(fresh); })
          .catch(() => {});
      }
      setCollectMember(null);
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
        deliverReceipt: payload.deliverReceipt,
      });
      if (result.also?.payment) {
        void deliverPaymentReceipt({
          member: result.also.member || result.member,
          payment: result.also.payment,
          onSendMessage,
          kind: 'cuota',
          deliverReceipt: payload.deliverReceipt,
        });
      }
      setCollectMember(null);
    } catch (err) {
      window.alert(err?.message || 'No se pudo registrar el cobro. El saldo no cambió.');
      throw err;
    }
  };

  const persistMember = async (next) => {
    if (typeof updateMember === 'function') {
      await updateMember(next);
      return;
    }
    setMembers((prev) => prev.map((x) => (x.memberId === next.memberId ? next : x)));
  };

  const openLifecycle = (member, action) => {
    if (!allowPadronWrite) return;
    if (action === 'activate') {
      openReactivate(member);
      return;
    }
    setLifecycleError('');
    setLifecycleTarget({ member, action });
  };

  const commitLifecycle = async (member, action, payload) => {
    if (action === 'delete' && isSupabaseConfigured && typeof repos.commitMemberBaja === 'function') {
      const savedMember = await repos.commitMemberBaja(member, {
        reasonId: payload.reasonId,
        reasonLabel: payload.reasonLabel || lifecycleReasonLabel('delete', payload.reasonId),
        detail: payload.detail,
        actorName,
        actorId,
        actorEmail,
        presentedOn: payload.presentedOn,
        amount: payload.amount,
      });
      if (typeof setMembers === 'function' && savedMember) {
        setMembers((prev) => (prev || []).map((row) => (
          String(row.memberId) === String(savedMember.memberId) ? { ...row, ...savedMember } : row
        )));
      }
      setActionFlash(
        savedMember?.pendingBaja
          ? `Baja el ${savedMember.bajaFecha}: ${member.name}. El mes en curso se cobra.`
          : `Baja registrada: ${member.name}`,
      );
      setTimeout(() => setActionFlash(''), 3200);
      return savedMember;
    }
    if (action === 'activate') {
      throw new Error('Usá el circuito de actualización de deuda y reincorporación familiar.');
    }
    const baseMember = action === 'delete' ? prepareFamilyMemberForBaja(member) : member;
    const nextMeta = buildLifecycleMeta(collectMemberMeta(baseMember), {
      action,
      reasonId: payload.reasonId,
      reasonLabel: payload.reasonLabel || lifecycleReasonLabel(action, payload.reasonId),
      detail: payload.detail,
      actorName,
      actorId,
      actorEmail,
      presentedOn: payload.presentedOn,
      amount: payload.amount,
      duesQuote: payload.duesQuote,
      discount: payload.discount,
      discountDetail: payload.discountDetail,
    });
    const nextStatus = action === 'activate'
      ? 'active'
      : action === 'suspend'
        ? 'suspended'
        : (nextMeta.pendingBaja ? 'active' : 'inactive');
    const next = {
      ...baseMember,
      status: nextStatus,
      meta: nextMeta,
        bajaMotivo: nextMeta.bajaMotivo,
        bajaFecha: nextMeta.bajaFecha,
        bajaPresentada: nextMeta.bajaPresentada,
        bajaMonto: nextMeta.bajaMonto,
        bajaDetail: nextMeta.bajaDetail,
        bajaKind: nextMeta.bajaKind,
        bajaActorId: nextMeta.bajaActorId,
        bajaActorName: nextMeta.bajaActorName,
        bajaActorEmail: nextMeta.bajaActorEmail,
        bajaRegistradaAt: nextMeta.bajaRegistradaAt,
        pendingBaja: nextMeta.pendingBaja,
        reactivateMotivo: nextMeta.reactivateMotivo,
        reactivateFecha: nextMeta.reactivateFecha,
        reactivateActorName: nextMeta.reactivateActorName,
        reactivateActorId: nextMeta.reactivateActorId,
        reactivateActorEmail: nextMeta.reactivateActorEmail,
        reactivateRegistradaAt: nextMeta.reactivateRegistradaAt,
        reactivateMonto: nextMeta.reactivateMonto,
        reactivateCuotas: nextMeta.reactivateCuotas,
      };

    let savedMember = next;
    if (isSupabaseConfigured) {
      const saved = await repos.setMemberLifecycle(next, {
        status: nextStatus,
        action,
        reasonId: payload.reasonId,
        reasonLabel: payload.reasonLabel || lifecycleReasonLabel(action, payload.reasonId),
          detail: payload.detail,
          actorName,
          actorId,
          actorEmail,
          presentedOn: payload.presentedOn,
          amount: payload.amount,
        });
      savedMember = saved || next;
      await persistMember(savedMember);
    } else {
      await persistMember(next);
    }

    setActionFlash(
      action === 'delete'
        ? (nextMeta.pendingBaja
          ? `Baja el ${nextMeta.bajaFecha}: ${member.name}. El mes en curso se cobra.`
          : `Baja registrada: ${member.name}`)
        : action === 'suspend'
          ? `Suspensión registrada: ${member.name}`
          : `Reactivación registrada: ${member.name}`,
    );
    setTimeout(() => setActionFlash(''), 3200);
    return savedMember;
  };

  const handleLifecycleConfirm = async (payload) => {
    if (payload?.error) {
      setLifecycleError(payload.error);
      return;
    }
    if (!lifecycleTarget?.member) return;
    const { member, action } = lifecycleTarget;
    setLifecycleBusy(true);
    setLifecycleError('');
    try {
      await commitLifecycle(member, action, payload);
      setLifecycleTarget(null);
    } catch (err) {
      setLifecycleError(err?.message || 'No se pudo guardar el cambio de estado.');
    } finally {
      setLifecycleBusy(false);
    }
  };

  const handleBajaConfirm = async (payload) => {
    const saved = await commitLifecycle(payload.member, 'delete', payload);
    const certificate = buildBajaCertificate({
      member: saved || payload.member,
      reasonLabel: payload.reasonLabel,
      detail: payload.detail,
      presentedOn: payload.presentedOn,
      effectiveOn: bajaEffectiveOn(payload.presentedOn),
      amount: payload.amount,
      actorName: saved?.bajaActorName || actorName,
      registeredAt: saved?.bajaRegistradaAt,
      tierLabel: getTierDisplayName(payload.member.tier, tierCatalog),
      club: libreDeudaClub(),
    });
    try {
      await exportBajaCertificatePdf(certificate);
    } catch {
      setActionFlash(`Baja registrada: ${payload.member.name}. No se pudo generar el PDF.`);
      setTimeout(() => setActionFlash(''), 4200);
    }
    setBajaOpen(false);
  };

  const openReactivate = (member = null) => {
    if (!allowPadronWrite) return;
    setReactivateMember(member);
    setReactivateOpen(true);
  };

  const handleReinstatementCompleted = async (result) => {
    // La RPC ya confirmó pago/convenio y todo el grupo. Aquí solo se actualizan las vistas.
    const ids = [...new Set(result.householdIds || [])];
    const reads = await Promise.allSettled(ids.map(id => repos.getMember(id)));
    const fresh = reads.flatMap((read, index) => (
      read.status === 'fulfilled' && read.value?.id === ids[index] && isOperationalMember(read.value)
        ? [{ ...read.value, recordScope: 'full' }] : []
    ));
    const byId = new Map(fresh.map(member => [member.id, member]));
    const merge = (rows = []) => {
      const existing = new Set(rows.map(row => row.id));
      return [
        ...rows.map(row => byId.has(row.id) ? mergeMemberRecord(row, byId.get(row.id)) : row),
        ...fresh.filter(row => !existing.has(row.id)),
      ];
    };
    if (fresh.length) {
      setMembers?.(merge);
    }
    refreshSearch();
    setReactivationEpoch(n => n + 1);
    const resolution = result.plan ? 'Plan registrado' : result.payment ? 'Pago registrado' : 'Cuenta revisada';
    const refreshNote = fresh.length === ids.length ? '' : ' Actualizá el padrón para ver todas las fichas.';
    setActionFlash(`${resolution}. Reincorporación familiar confirmada.${refreshNote}`);
  };

  const openCredentials = (member) => {
    setCredsError('');
    setCredsNotice('');
    setCredsSending('');
    setCredsResult(null);
    setCredsTarget(member);
  };

  const savePortalAccess = async (creds) => {
    if (!credsTarget) throw new Error('No hay socio seleccionado.');
    const email = String(creds.email || credsTarget.email || '').trim().toLowerCase();
    const username = email;
    const password = String(creds.password || '');
    if (!email.includes('@') || password.length < 6) {
      throw new Error('El email del socio y una contraseña (mín. 6) son obligatorios.');
    }
    const ready = { username, password, email };

    if (credsResult?.creds?.email === email && credsResult?.creds?.password === password) {
      return credsResult.creds;
    }

    let profileId = credsTarget.profileId || null;
    if (isSupabaseConfigured) {
      const byEmail = await repos.portalProfileIdForLogin(email, credsTarget.id);
      if (byEmail) profileId = byEmail;
    }

    if (isSupabaseConfigured && profileId) {
      await repos.resetPortalUserPassword(profileId, password, email, {
        memberId: credsTarget.id,
        actorName,
        username,
      });
      let saved;
      try {
        saved = await repos.linkMemberPortalAccess(
          credsTarget,
          profileId,
          ready,
          actorName,
        );
      } catch {
        saved = {
          ...credsTarget,
          profileId,
          meta: {
            ...collectMemberMeta(credsTarget),
            portalUsername: username,
            portalProvisionedAt: new Date().toISOString(),
            portalProvisionedBy: actorName || null,
          },
        };
      }
      putMemberInList(saved);
    } else if (isSupabaseConfigured) {
      const { member: saved, creds: out } = await repos.provisionMemberPortalAccess(
        credsTarget,
        ready,
        { actorName },
      );
      putMemberInList(saved);
      ready.username = out?.username || username;
      ready.email = out?.email || email;
      ready.password = out?.password || password;
    } else {
      const next = {
        ...credsTarget,
        email: credsTarget.email || email,
        meta: {
          ...collectMemberMeta(credsTarget),
          portalUsername: username,
          portalProvisionedAt: new Date().toISOString(),
          portalProvisionedBy: actorName || null,
        },
      };
      await persistMember(next);
    }
    if (credsFromRequest) {
      await persistAccessRequest(markAccessApproved(credsFromRequest, credsTarget));
      setCredsFromRequest(null);
    }
    setCredsResult({ creds: ready });
    setActionFlash(`Acceso generado para ${credsTarget.name}`);
    setTimeout(() => setActionFlash(''), 3200);
    return ready;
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
      setCredsNotice(`Mail enviado por Resend a ${ready.email}.`);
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

  const putMemberInList = (next) => {
    setMembers((prev) => {
      const same = (x) => x.memberId === next.memberId || (next.id && x.id === next.id);
      if (prev.some(same)) return prev.map((x) => (same(x) ? { ...x, ...next } : x));
      return [next, ...prev];
    });
  };

  const deliverAccessFromRequest = async (kind, item, existingMember = null, onReady) => {
    if (kind === 'alta') {
      throw new Error('Asociarse no entrega acceso acá: hay que completar los requisitos de ingreso con secretaría.');
    }
    let matched = existingMember || matchMemberForAccessRequest(members, item);
    if (!matched && isSupabaseConfigured) {
      matched = await repos.resolveMemberForApplication(item);
    }
    let member = matched;
    if (!member) {
      throw new Error('No hay ficha para vincular. Revisá DNI o Nº de socio.');
    }
    const dniConflict = portalIdentityConflict({
      memberNumber: member.memberId,
      memberDocument: member.documentNumber,
      accountDocument: item.documentNumber,
    });
    if (dniConflict) throw new Error(dniConflict);
    const requested = String(item.email || '').trim().toLowerCase();
    const stored = String(member.email || '').trim().toLowerCase();
    if (requested && requested !== stored && !isClubPlaceholderEmail(requested)) {
      if (isSupabaseConfigured && member.id) {
        const email = await repos.setMemberPortalEmail(member.id, requested);
        member = { ...member, email };
      } else {
        member = { ...member, email: requested };
      }
      putMemberInList(member);
    }

    const candidates = portalAccessEmailCandidates(item.email, member.email);
    let creds = null;
    let profileId = member.profileId || null;
    let blocked = null;
    for (const email of candidates) {
      const next = portalLoginFromEmail(email);
      if (!next) continue;
      if (!isSupabaseConfigured) {
        creds = next;
        break;
      }
      try {
        const byEmail = await repos.portalProfileIdForLogin(next.email, member.id);
        creds = next;
        if (byEmail) profileId = byEmail;
        blocked = null;
        break;
      } catch (err) {
        blocked = err;
        try {
          const claimed = await repos.claimPrincipalPortalProfile(member.id, next.email);
          if (claimed) {
            creds = next;
            profileId = claimed;
            blocked = null;
            break;
          }
        } catch (claimErr) {
          blocked = claimErr;
        }
      }
    }
    if (!creds) {
      throw blocked || new Error('Falta el email del socio para crear el acceso.');
    }

    if (profileId && isSupabaseConfigured) {
      await repos.resetPortalUserPassword(profileId, creds.password, creds.email, {
        memberId: member.id,
        actorName,
        username: creds.username,
      });
      try {
        member = await repos.linkMemberPortalAccess(member, profileId, creds, actorName);
      } catch {
        member = {
          ...member,
          profileId,
          meta: {
            ...collectMemberMeta(member),
            portalUsername: creds.username,
            portalProvisionedAt: new Date().toISOString(),
            portalProvisionedBy: actorName || null,
          },
        };
      }
      putMemberInList(member);
    } else if (isSupabaseConfigured) {
      const { member: saved } = await repos.provisionMemberPortalAccess(member, creds, { actorName });
      member = saved;
      putMemberInList(member);
    } else {
      member = {
        ...member,
        meta: {
          ...collectMemberMeta(member),
          portalUsername: creds.username,
          portalProvisionedAt: new Date().toISOString(),
          portalProvisionedBy: actorName || null,
        },
      };
      putMemberInList(member);
    }

    await persistAccessRequest(markAccessApproved(item, member));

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
    return invite;
  };

  const handleAddAdherent = (memberId) => {
    if (!allowPadronWrite) return;
    if (!adhName.trim()) return;
    if (!adhDisciplines.length) return;
    const newAdherent = {
      id: `adh-${Date.now()}`,
      name: adhName.trim(),
      photo: adhPhoto || '',
      relationship: adhRelationship,
      tier: adhTier,
      disciplines: adhDisciplines,
      outstandingBalance: 0,
      status: 'active'
    };

    setMembers(members.map(m => {
      if (m.memberId === memberId) {
        return {
          ...m,
          adherents: [...(m.adherents || []), newAdherent]
        };
      }
      return m;
    }));

    setAdhName('');
    setAdhPhoto('');
    setAdhDisciplines([]);
    setShowAddAdherentId(null);
  };

  const handleToggleAdherentStatus = (memberId, adherentId) => {
    setMembers(members.map(m => {
      if (m.memberId === memberId) {
        return {
          ...m,
          adherents: m.adherents.map(adh => {
            if (adh.id === adherentId) {
              return { ...adh, status: adh.status === 'active' ? 'suspended' : 'active' };
            }
            return adh;
          })
        };
      }
      return m;
    }));
  };

  const handleDeleteAdherent = (memberId, adherentId) => {
    setMembers(members.map(m => {
      if (m.memberId === memberId) {
        return {
          ...m,
          adherents: m.adherents.filter(adh => adh.id !== adherentId)
        };
      }
      return m;
    }));
  };

  const isSearching = Boolean(searchQuery.trim());
  const activePanel = isSearching && (membersPanel === 'requests' || membersPanel === 'moves' || membersPanel === 'tiers')
    ? 'padron'
    : membersPanel;
  const showPadronChrome = PADRON_LIST_PANELS.has(activePanel) || activePanel === 'families';
  const showingTitulares = activePanel === 'titulares' || quickFilter === 'activos';

  useEffect(() => {
    if (!isSearching) return;
    if (membersPanel === 'families' || membersPanel === 'inactive') return;
    if (!PADRON_LIST_PANELS.has(membersPanel)) selectMembersPanel('padron');
  }, [isSearching, membersPanel, selectMembersPanel]);

  useEffect(() => {
    if (!requestFocus?.id) return;
    selectMembersPanel('requests');
  }, [requestFocus, selectMembersPanel]);

  useEffect(() => {
    if (!inactiveOpenToken) return;
    selectMembersPanel('inactive');
  }, [inactiveOpenToken, selectMembersPanel]);

  return (
    <div className={`glass-card fade-in members-tab${isSearching ? ' is-searching' : ''}${showAddForm ? ' is-alta-only' : ''}${activePanel ? ` panel-${activePanel}` : ''}`}>
      {showAddForm ? (
        <MemberAltaForm
          key={altaNonce}
          formError={formError}
          onCancel={closeAltaForm}
          onSubmit={handleAddMember}
          tiers={tiers}
          tierCatalog={tierCatalog}
          disciplineOptions={disciplineOptions}
          formatCurrency={formatCurrency}
        />
      ) : (
        <>
      {actionFlash ? (
        <p className="member-action-flash" role="status">{actionFlash}</p>
      ) : null}
      {allowPadronWrite ? (
        <div className="padron-top-ops" role="group" aria-label="Gestión de socios">
          <button
            type="button"
            className="page-header-member-op is-baja"
            onClick={() => setBajaOpen(true)}
            title="Dar de baja a un socio"
          >
            <span className="page-header-member-op-label">
              <UserMinus size={15} aria-hidden />
              Baja
            </span>
            <span className="page-header-member-op-hint">sacar del padrón</span>
          </button>
          <button
            type="button"
            className="page-header-member-op is-reactivate"
            onClick={() => {
              setReactivateMember(null);
              setReactivateOpen(true);
            }}
            title="Reactivar un socio que estaba de baja"
          >
            <span className="page-header-member-op-label">
              <UserPlus size={15} aria-hidden />
              Reactivar
            </span>
            <span className="page-header-member-op-hint">volver al padrón</span>
          </button>
          <button
            type="button"
            className={`page-header-member-op is-alta${showAddForm ? ' is-on' : ''}`}
            onClick={() => {
              if (showAddForm) {
                closeAltaForm();
                return;
              }
              selectMembersPanel('titulares');
              openAltaForm();
            }}
            title={showAddForm ? 'Cerrar formulario de alta' : 'Dar de alta a un socio nuevo'}
            aria-pressed={Boolean(showAddForm)}
          >
            <span className="page-header-member-op-label">
              <Plus size={15} aria-hidden />
              {showAddForm ? 'Cerrar' : 'Alta'}
            </span>
            <span className="page-header-member-op-hint">
              {showAddForm ? 'ocultar ficha' : 'nuevo titular'}
            </span>
          </button>
        </div>
      ) : null}
      {activePanel !== 'inactive' && <div className="members-search-hero">
        <label className="members-search-label" htmlFor="members-search-input">
          {activePanel === 'requests' ? 'Buscar pedido o socio' : 'Buscar en el padrón'}
        </label>
        <div className="members-search-field">
          <Search size={20} aria-hidden="true" className="members-search-icon" />
          <input
            id="members-search-input"
            type="search"
            placeholder="Nombre, Nº de socio, DNI, email, teléfono o solicitud…"
            className="members-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            autoComplete="off"
          />
          {searchQuery ? (
            <button
              type="button"
              className="members-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label="Limpiar búsqueda"
            >
              <X size={16} />
            </button>
          ) : null}
        </div>
        {searchQuery.trim() ? (
          <p className="members-search-hint">
            {directoryError ? directoryError + ' · Coincidencias locales: ' : remoteSearching ? 'Buscando en el padrón… · ' : ''}
            {filteredMembers.length.toLocaleString('es-AR')} socio{filteredMembers.length === 1 ? '' : 's'}
            {requestHits.length > 0
              ? ` · ${requestHits.length.toLocaleString('es-AR')} solicitud${requestHits.length === 1 ? '' : 'es'}`
              : ''}
            {filteredFamilies.length > 0
              ? ` · ${filteredFamilies.length.toLocaleString('es-AR')} familia${filteredFamilies.length === 1 ? '' : 's'}`
              : ''}
          </p>
        ) : (
          <p className="members-search-hint">
            {membersLoading && membersProgress?.total
              ? `Cargando padrón… ${membersProgress.loaded.toLocaleString('es-AR')} de ${membersProgress.total.toLocaleString('es-AR')}. Podés buscar igual.`
              : activePanel === 'requests'
                ? 'Buscá un pedido por nombre, DNI o mail. Abajo está la bandeja.'
                : 'Escribí un nombre, DNI o Nº de socio. También aparece quien pidió unirse.'}
          </p>
        )}
        {requestHits.length > 0 ? (
          <ul className="members-search-requests" aria-label="Solicitudes que coinciden">
            {requestHits.map((hit) => (
              <li key={`${hit.kind}-${hit.id}`}>
                <button
                  type="button"
                  className="members-search-request"
                  onClick={() => {
                    setRequestFocus({ kind: hit.kind, id: hit.id, token: Date.now() });
                    selectMembersPanel('requests');
                  }}
                >
                  <strong>{hit.name}</strong>
                  <span>
                    {hit.kind === 'alta' ? 'Solicitó asociarse' : 'Pidió acceso a la app'}
                    {' · '}
                    {hit.kind === 'alta' ? membershipApplicationStatusLabel(hit.status) : requestStatusLabel(hit.status)}
                    {hit.documentNumber ? ` · DNI ${hit.documentNumber}` : ''}
                    {hit.memberNumber ? ` · Nº ${hit.memberNumber}` : ''}
                    {hit.email ? ` · ${hit.email}` : ''}
                    {hit.phone ? ` · ${hit.phone}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>}

      {showPadronChrome ? (
      <div className="admin-filters members-toolbar" role="toolbar" aria-label="Herramientas del padrón">
        <CategoryFilter
          value={tierFilter}
          tiers={tiers}
          onChange={(next) => {
            setQuickFilter(null);
            setTierFilter(next);
          }}
        />

        <div className="members-toolbar-divider" aria-hidden="true" />

        <div className="members-toolbar-group" role="group" aria-label="Exportar padrón">
          <button
            type="button"
            className="members-toolbar-btn"
            onClick={() => { void handleExportPadronPdf(); }}
            disabled={exportingPdf || exportingExcel}
            title={`Exportar ${exportTierLabel} a PDF`}
          >
            <FileDown size={14} aria-hidden />
            <span>{exportingPdf ? 'PDF…' : 'PDF'}</span>
          </button>
          <button
            type="button"
            className="members-toolbar-btn"
            onClick={() => { void handleExportPadronExcel(); }}
            disabled={exportingPdf || exportingExcel}
            title={`Exportar ${exportTierLabel} a Excel`}
          >
            <FileSpreadsheet size={14} aria-hidden />
            <span>{exportingExcel ? 'Excel…' : 'Excel'}</span>
          </button>
        </div>

      </div>
      ) : null}

      {altaSuccess ? (
        <div
          id="members-alta-success"
          className="members-alta-success"
          role="status"
          aria-live="polite"
        >
          <div className="members-alta-success-badge" aria-hidden="true">
            <CheckCircle2 size={28} />
          </div>
          <div className="members-alta-success-copy">
            <p className="members-alta-success-kicker">{altaSuccess.familyError ? 'Titular registrado' : 'Inscripción completa'}</p>
            <h4>{altaSuccess.familyError ? 'Grupo familiar pendiente' : 'Alta Registrada'}</h4>
            <p>
              {altaSuccess.familyError && <span role="alert">{altaSuccess.familyError} Podés completar el grupo desde la ficha del titular. </span>}
              <strong>{altaSuccess.name}</strong>
              {altaSuccess.memberId ? <> · Nº {altaSuccess.memberId}</> : null}
              {altaSuccess.familyCount > 0
                ? <> · {altaSuccess.familyCount} integrante{altaSuccess.familyCount === 1 ? '' : 's'} del grupo familiar</>
                : null}
            </p>
          </div>
          <div className="members-alta-success-actions">
            <button
              type="button"
              className="btn btn-tan btn-sm"
              onClick={() => openCredentials(altaSuccess.member)}
              disabled={!altaSuccess.member}
            >
              <KeyRound size={14} aria-hidden="true" /> Generar usuario en la app
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setAltaSuccess(null)}
            >
              Cerrar
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={openAltaForm}
            >
              <Plus size={14} aria-hidden /> Nueva alta
            </button>
          </div>
        </div>
      ) : null}

      <div className="members-panel-rail" aria-label="Secciones del padrón">
        <div className="members-panel-tabs" role="tablist" aria-label="Secciones del padrón">
        {[
          { id: 'requests', label: 'Solicitudes', count: openRequestsCount, accent: 'var(--emerald-accent)' },
          { id: 'moves', label: 'Altas y bajas', count: null, accent: '#c23b3b' },
          {
            id: 'inactive',
            label: 'Inactivos',
            count: inactiveCount,
            accent: '#7a3048',
          },
          { id: 'tiers', label: 'Categorías', count: tiers.length, accent: 'var(--primary-gold)' },
          {
            id: 'titulares',
            label: 'Titulares',
            count: titularesCount || filteredMembers.length,
            accent: '#CA390C',
          },
          {
            id: 'padron',
            label: 'Padrón completo',
            count: activosCount || filteredMembers.length,
            accent: 'var(--emerald-accent)',
          },
          { id: 'families', label: 'Familias', count: filteredFamilies.length, accent: '#b08d57' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activePanel === tab.id}
            className={`members-panel-tab${activePanel === tab.id ? ' is-on' : ''}`}
            style={{ '--panel-accent': tab.accent }}
            onClick={() => selectMembersPanel(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.count != null ? <b className="tabular-nums">{Number(tab.count).toLocaleString('es-AR')}</b> : null}
          </button>
        ))}
        </div>
        {showPadronChrome ? (
        <div className="members-panel-filters" aria-label="Resumen del padrón">
          <PadronStatCard
            label="Grupo familiar"
            value={padronStatsReady ? household.integrantesActivos : '…'}
            color={PADRON_FIXED_CARD_COLORS.familia}
            active={quickFilter === 'familia'}
            onClick={() => {
              selectMembersPanel('padron', true);
              setQuickFilter((cur) => (cur === 'familia' ? null : 'familia'));
              setTierFilter('todos');
            }}
          />
          <PadronStatCard
            label="Altas"
            value={SOCIETAS_MEMBERSHIP_ALTAS.length}
            color={PADRON_FIXED_CARD_COLORS.altas}
            active={quickFilter === 'altas'}
            onClick={() => {
              selectMembersPanel('padron', true);
              setQuickFilter((cur) => (cur === 'altas' ? null : 'altas'));
              setTierFilter('todos');
            }}
          />
          <PadronStatCard
            label="Bajas"
            value={uniqueBajas(SOCIETAS_MEMBERSHIP_BAJAS).length}
            color={PADRON_FIXED_CARD_COLORS.bajas}
            active={quickFilter === 'bajas'}
            onClick={() => {
              selectMembersPanel('padron', true);
              setQuickFilter((cur) => (cur === 'bajas' ? null : 'bajas'));
              setTierFilter('todos');
            }}
          />
          {[
            household.byTier.find((tier) => tier.name?.toUpperCase() === 'SOCIO INDIVIDUAL'),
            household.byTier.find((tier) => String(tier.id).toLowerCase() === 'socio_individual_amet'
              || tier.name?.toUpperCase() === 'SOCIO INDIVIDUAL (AMET)'),
            household.byTier.find((tier) => String(tier.id).toLowerCase() === 'grupo_familiar_familiar'
              || tier.name?.toUpperCase() === 'GRUPO FAMILIAR (FAMILIAR)'),
            household.byTier.find((tier) => String(tier.id).toLowerCase() === 'socio_familiar_amet'
              || tier.name?.toUpperCase() === 'SOCIO FAMILIAR (AMET)'),
            household.byTier.find((tier) => String(tier.id).toLowerCase() === 'grupo_familiar_amet'
              || tier.name?.toUpperCase() === 'GRUPO FAMILIAR (AMET)'),
          ].filter(Boolean).map((tier) => (
            <PadronStatCard
              key={tier.id}
              label={tier.name}
              value={tier.count}
              color={tier.color}
              active={!quickFilter && String(tierFilter).toLowerCase() === String(tier.id).toLowerCase()}
              onClick={() => {
                const id = String(tier.id);
                selectMembersPanel('padron', true);
                setQuickFilter(null);
                setTierFilter((cur) => (String(cur).toLowerCase() === id.toLowerCase() ? 'todos' : id));
              }}
            />
          ))}
        </div>
        ) : null}
      </div>

      {activePanel === 'requests' ? (
        <MemberRequestsSection
          embedded
          members={members}
          focusRequest={requestFocus}
          membershipApplications={membershipApplications}
          setMembershipApplications={setMembershipApplications}
          portalAccessRequests={portalAccessRequests}
          setPortalAccessRequests={setPortalAccessRequests}
          onOpenAccessCredentials={(member, request) => {
            setCredsFromRequest(request);
            openCredentials(member);
          }}
          onDeliverAccess={deliverAccessFromRequest}
        />
      ) : null}

      {activePanel === 'moves' ? (
        <MembershipMovesSection embedded members={members} />
      ) : null}

      {activePanel === 'inactive' ? (
        <InactiveMembersSection
          embedded
          members={members}
          openToken={inactiveOpenToken || 1}
          loading={inactiveLoading}
          revision={reactivationEpoch}
          totalCount={inactiveCount}
          onRequestLoad={loadInactiveMembers}
          onReactivate={allowPadronWrite && canOperateInactiveReinstatement(user) ? openReactivate : null}
          canSearchInactive={canOperateInactiveReinstatement(user)}
        />
      ) : null}

      {activePanel === 'tiers' ? (
        <MemberTiersPanel
          embedded
          catalog={tierCatalog}
          setCatalog={setTierCatalog}
          setMembers={setMembers}
          members={members}
          formatCurrency={formatCurrency}
          tierAccentById={tierAccentById}
        />
      ) : null}

      {PADRON_LIST_PANELS.has(activePanel) ? (
      <FoldableSection
        as="div"
        className="members-padron-results"
        id="members-padron-title"
        title={showingTitulares ? 'Titulares' : 'Padrón completo'}
        subtitle={
          filteredMembers.length === 0
            ? (listReady || searchQuery.trim() ? 'Sin resultados' : 'Preparando el listado…')
            : `${((safePage - 1) * pageSize) + 1}–${Math.min(safePage * pageSize, filteredMembers.length)} de ${filteredMembers.length.toLocaleString('es-AR')}`
        }
        count={(
          showingTitulares
            ? (titularesCount || filteredMembers.length)
            : (activosCount || filteredMembers.length)
        ).toLocaleString('es-AR')}
        defaultOpen
        storageKey="padron"
        embedded
        forceOpen={isSearching}
      >
      <div className="members-pager" aria-live="polite">
        <span>
          {filteredMembers.length === 0
            ? (listReady || searchQuery.trim() ? 'Sin resultados' : 'Preparando el listado…')
            : `${((safePage - 1) * pageSize) + 1}–${Math.min(safePage * pageSize, filteredMembers.length)} de ${filteredMembers.length.toLocaleString('es-AR')}`}
        </span>
        <div className="members-pager-controls">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={safePage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label="Hoja anterior"
          >
            <ChevronLeft size={16} /> Anterior
          </button>
          <span className="members-pager-page">
            Hoja {safePage} / {totalPages}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={safePage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            aria-label="Hoja siguiente"
          >
            Siguiente <ChevronRight size={16} />
          </button>
        </div>
      </div>

      <div className="table-responsive members-padron-wrap">
        <table className="admin-table members-padron-table">
          <thead>
            <tr>
              <th>Socio Titular</th>
              <th className="members-padron-id-h">Nº</th>
              <th>Categoría</th>
              <th>Ingreso</th>
              <th>Contacto</th>
              <th>Cuota / Saldo</th>
              <th className="members-padron-actions-h">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {pageMembers.map(m => (
              <React.Fragment key={m.memberId}>
                <tr className="members-padron-row">
                  <td data-label="Socio">
                    <div className="member-profile-cell">
                      <button
                        className="member-expand-btn"
                        onClick={() => {
                          const nextId = expandedMemberId === m.memberId ? null : m.memberId;
                          setExpandedMemberId(nextId);
                          if (
                            nextId
                            && isSupabaseConfigured
                            && m.id
                            && (!m.adherents || m.adherents.length === 0)
                            && setMembers
                          ) {
                            const fromPadron = resolveFamilyForDisplay(m, members).members
                              .filter((a) => a.fromPadron);
                            if (fromPadron.length) {
                              setMembers((prev) => prev.map((item) => (
                                item.memberId === m.memberId
                                  ? { ...item, adherents: fromPadron }
                                  : item
                              )), { alreadyPersisted: true });
                            } else {
                              repos.listMemberAdherents(m.id).then((adherents) => {
                                if (!adherents?.length) return;
                                setMembers((prev) => prev.map((item) => (
                                  item.memberId === m.memberId
                                    ? { ...item, adherents }
                                    : item
                                )), { alreadyPersisted: true });
                              }).catch(() => {});
                            }
                          }
                        }}
                        title="Grupo familiar"
                        type="button"
                      >
                        {expandedMemberId === m.memberId ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                      </button>
                      <button
                        type="button"
                        className="member-identity-btn"
                        onClick={() => onOpenProfile?.(m.memberId)}
                        title="Ver perfil del socio"
                      >
                        <div className="member-avatar" aria-hidden="true">
                          {m.photo ? (
                            <img src={m.photo} alt="" />
                          ) : (
                            <span>{memberInitials(m.name)}</span>
                          )}
                        </div>
                        <div className="member-identity-copy">
                          <strong className="member-identity-name">{m.name}</strong>
                          <span className="member-identity-meta">
                            <span className={`member-status-chip is-${memberStatusTone(m.status).tone}`}>
                              {memberStatusTone(m.status).text}
                            </span>
                            <span className={`member-app-chip${memberAppAccess(m).hasAccess ? ' is-on' : ''}`}>
                              {memberAppAccess(m).label}
                            </span>
                            {m.status === 'inactive' && m.bajaMotivo ? (
                              <span className="member-identity-note">{m.bajaMotivo}</span>
                            ) : null}
                            {m.status === 'inactive' && m.bajaActorName ? (
                              <span className="member-identity-note">{m.bajaActorName}</span>
                            ) : null}
                            {m.status === 'active' && m.reactivateActorName ? (
                              <span className="member-identity-note">Reactivado por {m.reactivateActorName}</span>
                            ) : null}
                          </span>
                        </div>
                      </button>
                    </div>
                  </td>
                  <td data-label="Credencial" className="members-padron-id">
                    <span className="members-padron-id-k">Nº</span>
                    <b className="tabular-nums">{m.memberId}</b>
                  </td>
                  <td data-label="Categoría">
                    <TierChip
                      tier={m.tier}
                      catalog={tierCatalog}
                      nameOverride={findTier(m.tier, tierCatalog) ? '' : (Array.isArray(m.cuotaCategories) ? m.cuotaCategories.find(Boolean) || '' : '')}
                    />
                  </td>
                  <td data-label="Ingreso" className="members-padron-join">
                    {joinDateNumbers(effectiveJoinDate(m))}
                  </td>
                  <td data-label="Contacto" className="members-padron-phone">
                    <MemberWhatsAppLink phone={m.phone} name={m.name} />
                  </td>
                  <td data-label="Cuota">
                    {(() => {
                      const standing = memberDuesStandingSummary(m, { documentedOnly: true });
                      const balance = memberAccountBalance(m);
                      const label = balance < -0.009 ? `${formatCurrency(-balance)} a favor`
                        : balance > 0.009 ? formatCurrency(balance)
                          : standing.kind === 'exempt' || standing.kind === 'dependent'
                            ? standing.title : 'Al día';
                      return (
                    <span className={`members-padron-due${balance > 0.009 ? ' is-due' : balance < -0.009 || !standing.billing ? ' is-quiet' : ' is-clear'}`}>
                      {label}
                    </span>
                      );
                    })()}
                  </td>
                  <td data-label="Acciones" className="members-padron-actions">
                    <div className="member-row-actions">
                      <button
                        type="button"
                        onClick={() => onOpenProfile?.(m.memberId)}
                        className="btn btn-secondary btn-xs"
                        title="Editar ficha"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          actionsBtnRef.current = event.currentTarget;
                          setActionsMenuId((cur) => (cur === m.memberId ? null : m.memberId));
                        }}
                        className="btn btn-secondary btn-xs"
                        title="Más acciones"
                        aria-expanded={actionsMenuId === m.memberId}
                      >
                        <MoreVertical size={12} />
                      </button>
                      {actionsMenuId === m.memberId && (
                        <MemberRowMenu anchorRef={actionsBtnRef}>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setActionsMenuId(null); openCredentials(m); }}
                            title="Generar usuario y contraseña"
                          >
                            <KeyRound size={13} /> Credenciales
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => { setActionsMenuId(null); setCardMember(m); }}
                            title="Ver tarjeta virtual"
                          >
                            <CreditCard size={13} /> Tarjeta
                          </button>
                          {!isFamilyDependent(m) && m.outstandingBalance > 0 && !isDuesExemptMember(m) && (
                            <button
                              type="button"
                              role="menuitem"
                              className="member-row-menu-item--emerald"
                              onClick={() => {
                                setActionsMenuId(null);
                                onOpenProfile
                                  ? onOpenProfile(`${m.memberId}?cobrar=1`)
                                  : setCollectMember(m);
                              }}
                              title="Cobrar Cuota Pendiente"
                            >
                              <Check size={13} /> Cobrar
                            </button>
                          )}
                          {canReactivateMember(m) ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => { setActionsMenuId(null); openReactivate(m); }}
                              title="Reactivar con motivo, usuario, fecha y hora"
                            >
                              <UserPlus size={13} /> Reactivar
                            </button>
                          ) : (
                            <button
                              type="button"
                              role="menuitem"
                              className="member-row-menu-item--danger"
                              onClick={() => { setActionsMenuId(null); openLifecycle(m, 'suspend'); }}
                              title="Suspender con motivo"
                            >
                              Suspender
                            </button>
                          )}
                          {m.status !== 'inactive' && !canReactivateMember(m) && (
                            <button
                              type="button"
                              role="menuitem"
                              className="member-row-menu-item--danger"
                              onClick={() => { setActionsMenuId(null); openLifecycle(m, 'delete'); }}
                              title="Dar de baja con motivo (trazable)"
                            >
                              <Trash2 size={13} /> Eliminar
                            </button>
                          )}
                        </MemberRowMenu>
                      )}
                    </div>
                  </td>
                </tr>

                {/* Fila Expandida de Adherentes Familiares */}
                {expandedMemberId === m.memberId && (
                  <tr className="members-padron-family">
                    <td colSpan="6">
                      <div className="adherents-subtable-box">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '0.4rem' }}>
                          <h5 className="serif-font" style={{ fontSize: '1rem', color: 'var(--text-gold)', display: 'flex', alignItems: 'center', gap: '0.35rem', margin: 0 }}>
                            <Users size={14} /> Grupo Familiar de {m.name}
                          </h5>
                          <button
                            disabled={!allowPadronWrite}
                            onClick={() => {
                              if (isSupabaseConfigured) {
                                navigate(`/panel/members/${encodeURIComponent(m.memberId)}?agregarIntegrante=1`);
                              } else {
                                setShowAddAdherentId(showAddAdherentId === m.memberId ? null : m.memberId);
                              }
                            }}
                            className="btn btn-secondary btn-sm members-add-adherent"
                          >
                            <UserPlus size={12} /> Agregar Adherente
                          </button>
                        </div>

                        {/* Formulario de Adherente */}
                        {showAddAdherentId === m.memberId && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', marginBottom: '1rem', background: 'rgba(255,255,255,0.02)', padding: '0.75rem', borderRadius: '6px' }}>
                            <PhotoPicker
                              value={adhPhoto}
                              onChange={setAdhPhoto}
                              label="Foto del adherente"
                              size={64}
                            />
                            <div className="adh-add-grid" style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr 100px', gap: '0.75rem', alignItems: 'end' }}>
                              <style>{`@media (max-width: 700px) { .adh-add-grid { grid-template-columns: 1fr !important; } }`}</style>
                              <div className="form-group" style={{ marginBottom: 0 }}>
                                <label className="form-label" style={{ fontSize: '0.7rem' }}>Nombre Completo</label>
                                <input
                                  type="text"
                                  className="form-input"
                                  style={{ padding: '0.4rem', fontSize: '0.8rem' }}
                                  placeholder="Nombre del familiar"
                                  value={adhName}
                                  onChange={(e) => setAdhName(e.target.value)}
                                />
                              </div>
                              <div className="form-group" style={{ marginBottom: 0 }}>
                                <label className="form-label" style={{ fontSize: '0.7rem' }}>Parentesco</label>
                                <select
                                  className="form-input"
                                  style={{ padding: '0.4rem', fontSize: '0.8rem' }}
                                  value={adhRelationship}
                                  onChange={(e) => setAdhRelationship(e.target.value)}
                                >
                                  {RELATIONSHIP_OPTIONS.map((opt) => (
                                    <option key={opt} value={opt}>{opt}</option>
                                  ))}
                                  <option value="Adherente Deportivo">Adherente Deportivo</option>
                                </select>
                              </div>
                              <div className="form-group" style={{ marginBottom: 0 }}>
                                <label className="form-label" style={{ fontSize: '0.7rem' }}>Categoría</label>
                                <select
                                  className="form-input"
                                  style={{ padding: '0.4rem', fontSize: '0.8rem' }}
                                  value={adhTier}
                                  onChange={(e) => setAdhTier(e.target.value)}
                                >
                                  {tiers.map((t) => (
                                    <option key={t.id} value={t.id}>{t.name}</option>
                                  ))}
                                </select>
                              </div>
                              <button
                                onClick={() => handleAddAdherent(m.memberId)}
                                className="btn btn-primary btn-sm"
                                style={{ padding: '0.45rem', width: '100%', fontSize: '0.8rem' }}
                                disabled={!adhName.trim() || !adhDisciplines.length}
                              >
                                Cargar
                              </button>
                            </div>
                            <div>
                              <label className="form-label" style={{ fontSize: '0.7rem' }}>Disciplinas *</label>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: 4 }}>
                                {disciplineOptions.map((d) => {
                                  const active = adhDisciplines.includes(d);
                                  return (
                                    <button
                                      key={d}
                                      type="button"
                                      onClick={() => setAdhDisciplines((prev) =>
                                        prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]
                                      )}
                                      style={{
                                        padding: '0.25rem 0.55rem',
                                        borderRadius: 16,
                                        border: active ? '1px solid var(--primary-gold)' : '1px solid var(--border-glass)',
                                        background: active ? 'rgba(var(--primary-gold-rgb),0.15)' : 'var(--bg-tertiary)',
                                        color: active ? 'var(--text-gold)' : 'var(--text-secondary)',
                                        fontSize: '0.72rem',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        fontFamily: 'inherit',
                                      }}
                                    >
                                      {d}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Listado de adherentes / grupo familiar del padrón */}
                        {(() => {
                          const family = resolveFamilyForDisplay(m, members).members;
                          if (!family.length) {
                            return (
                              <p style={{ fontSize: '0.8rem', color: 'var(--text-muted)', textAlign: 'center', margin: '0.5rem 0' }}>
                                No posee adherentes registrados actualmente.
                              </p>
                            );
                          }
                          return (
                          <div className="table-responsive">
                          <table className="admin-table" style={{ background: 'transparent' }}>
                            <thead>
                              <tr style={{ background: 'rgba(255,255,255,0.02)' }}>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem' }}>Familiar</th>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem' }}>Parentesco</th>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem' }}>Disciplinas</th>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem' }}>Nivel</th>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem' }}>Estado Credencial</th>
                                <th style={{ fontSize: '0.75rem', padding: '0.4rem', textAlign: 'right' }}>Acciones</th>
                              </tr>
                            </thead>
                            <tbody>
                              {family.map(adh => (
                                <tr key={adh.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.02)' }}>
                                  <td style={{ fontSize: '0.8rem', padding: '0.4rem' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      <div style={{
                                        width: 28,
                                        height: 28,
                                        borderRadius: '50%',
                                        overflow: 'hidden',
                                        flexShrink: 0,
                                        background: 'rgba(var(--primary-gold-rgb),0.12)',
                                        border: '1px solid var(--border-glass)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        fontSize: '0.65rem',
                                        fontWeight: 700,
                                        color: 'var(--text-gold)',
                                      }}>
                                        {adh.photo ? (
                                          <img src={adh.photo} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        ) : (
                                          (adh.name || '?').split(' ').map((n) => n[0]).slice(0, 2).join('').toUpperCase()
                                        )}
                                      </div>
                                      <div>
                                        <strong>{adh.name}</strong>
                                        {adh.memberId ? (
                                          <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>Nº {adh.memberId}</div>
                                        ) : null}
                                      </div>
                                    </div>
                                  </td>
                                  <td style={{ fontSize: '0.8rem', padding: '0.4rem', color: 'var(--text-secondary)' }}>{adh.relationship}</td>
                                  <td style={{ fontSize: '0.75rem', padding: '0.4rem', color: 'var(--text-secondary)' }}>
                                    {(adh.disciplines || []).length ? adh.disciplines.join(', ') : '—'}
                                  </td>
                                  <td style={{ fontSize: '0.8rem', padding: '0.4rem' }}>
                                    <TierChip tier={adh.tier} catalog={tierCatalog} compact />
                                  </td>
                                  <td style={{ fontSize: '0.8rem', padding: '0.4rem' }}>
                                    <span style={{ color: adh.status === 'active' ? 'var(--emerald-accent)' : 'var(--danger-accent)' }}>
                                      {adh.status === 'active' ? '● Activo' : '○ Suspendido'}
                                    </span>
                                  </td>
                                  <td style={{ fontSize: '0.8rem', padding: '0.4rem', textAlign: 'right' }}>
                                    <div className="members-family-actions">
                                      {adh.fromPadron && adh.memberId ? (
                                        <>
                                          <button
                                            type="button"
                                            onClick={() => onOpenProfile?.(adh.memberId)}
                                            className="btn btn-secondary btn-sm"
                                          >
                                            Ver ficha
                                          </button>
                                          {allowPadronWrite && (() => {
                                            const source = members.find((row) => String(row.memberId) === String(adh.memberId));
                                            if (!source || !isFamilyDependent(source)) return null;
                                            return (
                                              <>
                                                <button
                                                  type="button"
                                                  className="btn btn-secondary btn-sm"
                                                  title="Sacar del grupo: queda titular con categoría propia"
                                                  onClick={async () => {
                                                    if (!updateMember) return;
                                                    const ok = window.confirm(
                                                      `¿Sacar a ${source.name || adh.name} del grupo familiar?\n`
                                                      + `Queda en el padrón como ${suggestedTierAfterFamilyDetach(source).replace(/_/g, ' ')}.\n`
                                                      + 'No es una baja.',
                                                    );
                                                    if (!ok) return;
                                                    try {
                                                      const next = detachMemberFromFamilyGroup(source);
                                                      await updateMember(next);
                                                      setActionFlash(`${source.name || adh.name} salió del grupo familiar.`);
                                                      setTimeout(() => setActionFlash(''), 3200);
                                                    } catch (err) {
                                                      setActionFlash(err?.message || 'No se pudo sacar del grupo.');
                                                      setTimeout(() => setActionFlash(''), 4200);
                                                    }
                                                  }}
                                                >
                                                  <UserMinus size={10} /> Sacar
                                                </button>
                                                {String(source.status || '') !== 'inactive' ? (
                                                  <button
                                                    type="button"
                                                    className="btn btn-danger btn-sm"
                                                    title="Dar de baja con motivo"
                                                    onClick={() => openLifecycle(source, 'delete')}
                                                  >
                                                    <Trash2 size={10} /> Baja
                                                  </button>
                                                ) : null}
                                              </>
                                            );
                                          })()}
                                        </>
                                      ) : (
                                        <>
                                          <button
                                            onClick={() => handleToggleAdherentStatus(m.memberId, adh.id)}
                                            className="btn btn-secondary btn-sm"
                                          >
                                            {adh.status === 'active' ? 'Suspender' : 'Habilitar'}
                                          </button>
                                          <button
                                            onClick={() => handleDeleteAdherent(m.memberId, adh.id)}
                                            className="btn btn-danger btn-sm"
                                          >
                                            <Trash2 size={10} />
                                          </button>
                                        </>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          </div>
                          );
                        })()}
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {filteredMembers.length > pageSize ? (
        <div className="members-pager members-pager--bottom" aria-live="polite">
          <span>
            {((safePage - 1) * pageSize) + 1}–{Math.min(safePage * pageSize, filteredMembers.length)} de {filteredMembers.length.toLocaleString('es-AR')}
          </span>
          <div className="members-pager-controls">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage <= 1}
              onClick={() => {
                setPage((p) => Math.max(1, p - 1));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-label="Hoja anterior"
            >
              <ChevronLeft size={16} /> Anterior
            </button>
            <span className="members-pager-page">
              Hoja {safePage} / {totalPages}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage >= totalPages}
              onClick={() => {
                setPage((p) => Math.min(totalPages, p + 1));
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-label="Hoja siguiente"
            >
              Siguiente <ChevronRight size={16} />
            </button>
          </div>
        </div>
      ) : null}
      </FoldableSection>
      ) : null}

      {activePanel === 'families' ? (
        <FamilyGroupsPadron
          embedded
          groups={filteredFamilies}
          tierCatalog={tierCatalog}
          onOpenProfile={onOpenProfile}
          forceOpen={isSearching}
        />
      ) : null}

        </>
      )}
      {collectMember && (
        <CollectDuesModal
          member={collectMember}
          members={members}
          formatCurrency={formatCurrency}
          onClose={() => setCollectMember(null)}
          onConfirm={handleConfirmCollect}
          onPeriodAdjustments={(rows) => {
            if (typeof setMembers !== 'function' || !collectMember?.id) return;
            setMembers((prev) => (prev || []).map((row) => (
              row.id === collectMember.id ? { ...row, duesPeriodAdjustments: rows || [] } : row
            )));
          }}
          paymentPlans={paymentPlans}
          paymentTolerance={paymentTolerance}
        />
      )}

      {altaPayDraft ? (
        <CollectDuesModal
          member={altaPayDraft}
          members={[altaPayDraft, ...members]}
          formatCurrency={formatCurrency}
          previewAlta
          onClose={() => { void cancelAltaPayment(); }}
          onConfirm={handleConfirmAltaPay}
          onPrepareAccount={prepareAltaAccount}
          paymentPlans={paymentPlans}
          paymentTolerance={paymentTolerance}
        />
      ) : null}

      {cardMember && (
        <ModalDialog
          onClose={() => setCardMember(null)}
          labelledBy="card-member-title"
          contentClassName="modal-content glass-panel"
          contentStyle={{
            width: '90%',
            maxWidth: 460,
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-glass)',
            padding: '1.25rem',
          }}
        >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <div>
                <h4 id="card-member-title" className="serif-font" style={{ margin: 0, fontSize: '1.15rem', color: 'var(--text-gold)' }}>
                  Tarjeta virtual
                </h4>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                  {cardMember.name}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setCardMember(null)}
                aria-label="Cerrar"
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <X size={14} aria-hidden="true" /> Cerrar
              </button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <VirtualCard member={cardMember} />
            </div>
        </ModalDialog>
      )}

      <MemberBajaModal
        open={bajaOpen}
        members={members}
        onClose={() => setBajaOpen(false)}
        onConfirm={handleBajaConfirm}
      />

      <MemberReactivateModal
        open={reactivateOpen}
        members={members}
        initialMember={reactivateMember}
        onClose={() => {
          setReactivateOpen(false);
          setReactivateMember(null);
        }}
        onCompleted={handleReinstatementCompleted}
        canReviewFamily={allowPadronWrite && canChangeHouseholdTitularidad(user)}
      />

      <MemberLifecycleModal
        key={lifecycleTarget ? `${lifecycleTarget.member.memberId}-${lifecycleTarget.action}` : 'closed'}
        open={Boolean(lifecycleTarget)}
        member={lifecycleTarget?.member}
        action={lifecycleTarget?.action}
        busy={lifecycleBusy}
        error={lifecycleError}
        onClose={() => {
          if (!lifecycleBusy) {
            setLifecycleTarget(null);
            setLifecycleError('');
          }
        }}
        onConfirm={handleLifecycleConfirm}
      />

      <MemberCredentialsModal
        key={credsTarget ? `creds-${credsTarget.memberId}` : 'creds-closed'}
        open={Boolean(credsTarget)}
        member={credsTarget}
        busy={credsBusy}
        error={credsError}
        result={credsResult}
        sending={credsSending}
        notice={credsNotice}
        onClose={() => {
          if (!credsBusy) {
            setCredsTarget(null);
            setCredsError('');
            setCredsResult(null);
            setCredsNotice('');
            setCredsSending('');
            setCredsFromRequest(null);
          }
        }}
        onGenerate={handleCredentialsGenerate}
        onSendWhatsApp={handleSendCredentialsWhatsApp}
        onSendEmail={handleSendCredentialsEmail}
      />
    </div>
  );
}
