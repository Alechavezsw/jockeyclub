import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, FileDown, FileSpreadsheet, Search, UserMinus } from 'lucide-react';
import {
  bajaLicenciaLists,
  classifyBajaMotivo,
  combineMembershipBajas,
  membershipMovesSeed,
  summarizeBajas,
} from '../../domain/members/membershipMoves';
import { exportBajasLicenciasExcel, exportBajasLicenciasPdf } from '../../domain/members/exportBajasLicencias';
import { commitMemberBaja, getMember, listAppRegisteredBajas } from '../../data/repos/members.js';
import { MemberBajaModal } from './MemberAdminModals';
import { useAuth } from '../../context/AuthContext';
import { buildBajaCertificate } from '../../domain/members/bajaCertificate';
import { exportBajaCertificatePdf } from '../../domain/members/exportBajaCertificatePdf';
import { bajaEffectiveOn } from '../../domain/members/memberAdminActions';
import { getTierDisplayName } from '../../domain/members/tiers';
import { libreDeudaClub } from '../../domain/accounting/libreDeuda';
import { useSnapshotSeed } from '../../hooks/useSnapshots';
import { formatInstantAR } from '../../lib/arDate';
import { isSupabaseConfigured } from '../../lib/supabase';

const PAGE_SIZE = 40;

function formatAr(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function matchesQuery(row, query) {
  const q = fold(query).trim();
  if (!q) return true;
  const hay = fold([
    row.memberId,
    row.name,
    row.documentNumber,
    row.motivo,
    row.kindLabel,
    row.actorName,
  ].filter(Boolean).join(' '));
  return hay.includes(q);
}

export default function BajasLicenciasPage({ canEdit = false, setMembers = null }) {
  const { user } = useAuth();
  const [view, setView] = useState('bajas');
  const [kind, setKind] = useState(null);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [exporting, setExporting] = useState('');
  const [appBajas, setAppBajas] = useState([]);
  const [loading, setLoading] = useState(isSupabaseConfigured);
  const [loadError, setLoadError] = useState('');
  const [bajaOpen, setBajaOpen] = useState(false);
  const [flash, setFlash] = useState('');

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    listAppRegisteredBajas()
      .then((rows) => {
        if (!cancelled) setAppBajas(rows || []);
      })
      .catch(() => {
        if (!cancelled) setLoadError('No se pudieron sumar las bajas nuevas de la app.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const { SOCIETAS_MEMBERSHIP_BAJAS } = useSnapshotSeed(['societasMembershipMoves'], membershipMovesSeed);
  const all = useMemo(
    () => combineMembershipBajas(SOCIETAS_MEMBERSHIP_BAJAS, [], appBajas),
    [SOCIETAS_MEMBERSHIP_BAJAS, appBajas],
  );
  const { bajas, licencias } = useMemo(() => bajaLicenciaLists(all), [all]);
  const summary = useMemo(() => summarizeBajas(bajas), [bajas]);
  const source = view === 'licencias' ? licencias : bajas;
  const filtered = useMemo(() => {
    const narrowed = view === 'bajas' && kind ? source.filter((row) => row.kind === kind) : source;
    return narrowed.filter((row) => matchesQuery(row, query));
  }, [source, view, kind, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const visible = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const downloadLists = async (format) => {
    if (exporting) return;
    setExporting(format);
    try {
      if (format === 'pdf') await exportBajasLicenciasPdf(all);
      else await exportBajasLicenciasExcel(all);
    } catch (err) {
      window.alert(err?.message || 'No se pudo descargar la lista.');
    } finally {
      setExporting('');
    }
  };

  const openView = (next) => {
    setView(next);
    setKind(null);
    setPage(0);
  };

  const registerBaja = async (payload) => {
    const picked = payload?.member;
    const full = picked?.id ? await getMember(picked.id) : null;
    if (!full) throw new Error('No se pudo leer la ficha para registrar la baja.');
    const actorName = user?.fullName || user?.name || user?.email || '';
    const savedMember = await commitMemberBaja(full, {
      reasonId: payload.reasonId,
      reasonLabel: payload.reasonLabel,
      detail: payload.detail,
      actorName,
      actorId: user?.id || '',
      actorEmail: user?.email || '',
      presentedOn: payload.presentedOn,
      amount: payload.amount,
    });
    if (typeof setMembers === 'function') {
      setMembers((prev) => (Array.isArray(prev) ? prev : []).map((row) => (
        String(row.memberId) === String(savedMember.memberId) ? { ...row, ...savedMember } : row
      )));
    }
    setAppBajas((prev) => [
      savedMember,
      ...(prev || []).filter((row) => String(row.memberId) !== String(savedMember.memberId)),
    ]);
    setView(classifyBajaMotivo(payload.reasonLabel).id === 'licencia' ? 'licencias' : 'bajas');
    setKind(null);
    setQuery('');
    setPage(0);
    setBajaOpen(false);
    let message = savedMember.pendingBaja
      ? `Baja el ${savedMember.bajaFecha}: ${savedMember.name}. Quedó en la ficha y en la lista.`
      : `Baja registrada: ${savedMember.name}. Quedó en la ficha y en la lista.`;
    try {
      await exportBajaCertificatePdf(buildBajaCertificate({
        member: savedMember,
        reasonLabel: payload.reasonLabel,
        detail: payload.detail,
        presentedOn: payload.presentedOn,
        effectiveOn: bajaEffectiveOn(payload.presentedOn),
        amount: payload.amount,
        actorName: savedMember.bajaActorName || actorName,
        registeredAt: savedMember.bajaRegistradaAt,
        tierLabel: getTierDisplayName(full.tier),
        club: libreDeudaClub(),
      }));
    } catch {
      message = `Baja registrada: ${savedMember.name}. No se pudo generar el PDF.`;
    }
    setFlash(message);
    window.setTimeout(() => setFlash(''), 4200);
  };

  return (
    <div className="fade-in glass-card amet-desk bajas-desk">
      <header className="amet-desk__head">
        <div className="amet-desk__title-row">
          <span className="amet-desk__icon" aria-hidden="true">
            <UserMinus size={18} />
          </span>
          <div>
            <h2 className="amet-desk__title">Bajas y licencias</h2>
            <p className="amet-desk__lead">
              La planilla de Societas y las bajas que ya registró la app. Desde acá también se busca un socio y se le da la baja.
            </p>
          </div>
        </div>
        <p className="amet-desk__hint">
          {loading
            ? 'Sumando las bajas de la app…'
            : `${bajas.length.toLocaleString('es-AR')} bajas · ${licencias.length.toLocaleString('es-AR')} licencias`}
        </p>
      </header>

      <div className="membership-moves-downloads">
        {canEdit ? (
          <button type="button" className="btn btn-danger btn-sm" onClick={() => setBajaOpen(true)}>
            <UserMinus size={14} aria-hidden /> Dar de baja
          </button>
        ) : null}
        <span>Listado completo</span>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadLists('pdf')} disabled={Boolean(exporting)}>
          <FileDown size={14} aria-hidden /> {exporting === 'pdf' ? 'PDF…' : 'PDF'}
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadLists('xlsx')} disabled={Boolean(exporting)}>
          <FileSpreadsheet size={14} aria-hidden /> {exporting === 'xlsx' ? 'Excel…' : 'Excel'}
        </button>
      </div>

      {flash ? <p className="dues-flash" role="status">{flash}</p> : null}
      {loadError ? <p className="dues-flash" role="status">{loadError}</p> : null}

      <div className="membership-moves-tabs" role="tablist" aria-label="Bajas y licencias">
        <button
          type="button"
          className={view === 'bajas' ? 'is-on' : ''}
          style={{ '--stat-accent': '#c23b3b' }}
          onClick={() => openView('bajas')}
        >
          Bajas
          <b className="tabular-nums">{bajas.length.toLocaleString('es-AR')}</b>
        </button>
        <button
          type="button"
          className={view === 'licencias' ? 'is-on' : ''}
          style={{ '--stat-accent': '#c9a227' }}
          onClick={() => openView('licencias')}
        >
          Licencias
          <b className="tabular-nums">{licencias.length.toLocaleString('es-AR')}</b>
        </button>
      </div>

      {view === 'bajas' && summary.length ? (
        <div className="members-stat-cards" aria-label="Motivos de baja">
          {summary.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`members-stat-card${kind === item.id ? ' is-on' : ''}`}
              style={{ '--stat-accent': item.color }}
              aria-pressed={kind === item.id}
              onClick={() => {
                setKind((cur) => (cur === item.id ? null : item.id));
                setPage(0);
              }}
            >
              <b>{Number(item.count || 0).toLocaleString('es-AR')}</b>
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="amet-desk__toolbar">
        <label className="amet-desk__search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            className="form-input"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setPage(0); }}
            placeholder="Nombre, Nº, DNI o motivo…"
            aria-label="Buscar en bajas y licencias"
          />
        </label>
        <p className="amet-desk__count">
          {filtered.length.toLocaleString('es-AR')} en la lista
        </p>
      </div>

      <ul className="membership-moves-list">
        {visible.map((row) => {
          const label = row.name || `Socio ${row.memberId}`;
          const profileTo = row.memberId ? `/panel/members/${encodeURIComponent(row.memberId)}` : null;
          return (
            <li
              key={`${row.memberId}-${row.date}-${row.motivo}`}
              className="membership-moves-row"
              style={{ '--move-color': row.color }}
            >
              <div>
                {profileTo ? (
                  <Link to={profileTo} className="membership-moves-name" title={`Abrir ficha de ${label}`}>
                    {label}
                  </Link>
                ) : (
                  <strong>{label}</strong>
                )}
                <span className="membership-moves-meta">
                  Nº {row.memberId}
                  {row.documentNumber ? ` · DNI ${row.documentNumber}` : ''}
                  {row.date ? ` · ${formatAr(row.date)}` : ''}
                  {row.motivo ? ` · ${row.motivo}` : ''}
                  {row.actorName ? ` · ${row.actorName}` : ''}
                  {row.registeredAt && formatInstantAR(row.registeredAt) !== '—'
                    ? ` · ${formatInstantAR(row.registeredAt)}`
                    : ''}
                </span>
              </div>
              <div className="membership-moves-right">
                {row.fromApp ? <span className="membership-moves-chip is-app">App</span> : null}
                <span className="membership-moves-chip" style={{ '--move-color': row.color }}>
                  {row.kindLabel}
                </span>
                {profileTo ? (
                  <Link to={profileTo} className="membership-moves-link" title={`Ver perfil de ${label}`}>
                    Ver
                  </Link>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      {!visible.length ? (
        <p className="amet-desk__hint">No hay filas con ese filtro.</p>
      ) : null}

      {pages > 1 ? (
        <div className="bajas-desk__pager">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPage((n) => Math.max(0, n - 1))} disabled={safePage === 0}>
            <ChevronLeft size={14} aria-hidden /> Anterior
          </button>
          <span className="tabular-nums">{safePage + 1} / {pages}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPage((n) => Math.min(pages - 1, n + 1))} disabled={safePage >= pages - 1}>
            Siguiente <ChevronRight size={14} aria-hidden />
          </button>
        </div>
      ) : null}

      <MemberBajaModal
        open={bajaOpen}
        members={[]}
        onClose={() => setBajaOpen(false)}
        onConfirm={registerBaja}
      />
    </div>
  );
}
