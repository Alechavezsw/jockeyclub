import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { memberMatchesDirectoryQuery, mergeMembersById } from '../../domain/members/households';
import { filterOperationalSearchHits } from '../../domain/members/memberDuplicates';
import { INACTIVE_AUDIT_FLAGS, inactiveAuditOrigin } from '../../domain/members/inactiveAudit';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import FoldableSection from './FoldableSection';
import { formatInstantAR } from '../../lib/arDate';

const PLAN_CLASS = {
  A: 'Meses comprobados',
  B: 'Parcial',
  C: 'Saldo sin meses',
  D: 'Grupo pendiente',
  E: 'No socio',
  F: 'Convenio',
  G: 'Sin deuda',
  H: 'Crédito',
};

const PAGE = 40;

function categoryOf(member) {
  if (Array.isArray(member?.cuotaCategories)) {
    const named = member.cuotaCategories.find(Boolean);
    if (named) return named;
  }
  return '';
}

export default function InactiveMembersSection({
  members = [],
  openToken = 0,
  loading = false,
  onRequestLoad,
  onReactivate = null,
  embedded = false,
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [remoteHits, setRemoteHits] = useState([]);
  const [searchError, setSearchError] = useState('');
  const [auditRows, setAuditRows] = useState([]);
  const [auditError, setAuditError] = useState('');
  const [flag, setFlag] = useState('');
  const [planSummary, setPlanSummary] = useState([]);

  useEffect(() => {
    if (!isSupabaseConfigured || typeof repos.listInactiveMemberAudit !== 'function') return undefined;
    let cancelled = false;
    repos.listInactiveMemberAudit()
      .then((rows) => {
        if (!cancelled) {
          setAuditRows(rows || []);
          setAuditError('');
        }
      })
      .catch((error) => {
        if (!cancelled) setAuditError(error?.message || 'No se pudo leer la auditoría.');
      });
    return () => { cancelled = true; };
  }, [openToken]);

  useEffect(() => {
    if (!isSupabaseConfigured || typeof repos.inactiveDebtPlanSummary !== 'function') return undefined;
    let cancelled = false;
    repos.inactiveDebtPlanSummary()
      .then((rows) => {
        if (!cancelled) setPlanSummary(rows || []);
      })
      .catch(() => {
        if (!cancelled) setPlanSummary([]);
      });
    return () => { cancelled = true; };
  }, [openToken]);

  useEffect(() => {
    const raw = query.trim();
    const digits = raw.replace(/\D/g, '');
    const enough = raw.length >= 2 || digits.length >= 3;
    if (!enough || !isSupabaseConfigured) {
      setRemoteHits([]);
      setSearchError('');
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      repos.searchMembersForReactivate(raw, { limit: 40 })
        .then((rows) => {
          if (cancelled) return;
          setSearchError('');
          setRemoteHits(rows || []);
        })
        .catch((error) => {
          if (cancelled) return;
          setRemoteHits([]);
          setSearchError(error?.message || 'No se pudo buscar socios inactivos.');
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const inactive = useMemo(() => {
    const local = (members || []).filter((member) => (member.status || '') === 'inactive');
    return mergeMembersById(local, remoteHits);
  }, [members, remoteHits]);
  const auditByNumber = useMemo(() => {
    const map = new Map();
    for (const row of auditRows) map.set(String(row.member_number || ''), row);
    return map;
  }, [auditRows]);
  const registeredInactive = auditRows.filter((row) => row.status === 'inactive').length;
  const notOperational = auditRows.filter((row) => row.operational === false).length;
  const flagCounts = useMemo(() => {
    const counts = {};
    for (const row of auditRows) {
      for (const code of row.flags || []) counts[code] = (counts[code] || 0) + 1;
    }
    return counts;
  }, [auditRows]);
  const filtered = useMemo(() => {
    const raw = query.trim();
    const remoteIds = new Set(remoteHits.map((hit) => String(hit?.memberId || '')));
    const fromAudit = auditRows.map((row) => ({
      id: row.member_id,
      memberId: row.member_number,
      name: row.full_name,
      status: row.status,
      tier: row.tier,
      cuotaCategories: row.historical_category ? [row.historical_category] : [],
      bajaMotivo: row.baja_motivo,
      flags: row.flags || [],
    }));
    const base = fromAudit.length ? mergeMembersById(fromAudit, inactive) : inactive;
    const rows = base.filter((member) => {
      const audit = auditByNumber.get(String(member.memberId || ''));
      const flags = audit?.flags || member.flags || [];
      if (flag && !flags.includes(flag)) return false;
      if (!raw) return true;
      return remoteIds.has(String(member.memberId || '')) || memberMatchesDirectoryQuery(member, raw);
    });
    return filterOperationalSearchHits(rows, raw)
      .toSorted((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
  }, [inactive, query, remoteHits, auditRows, auditByNumber, flag]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const safePage = Math.min(page, pages);
  const slice = filtered.slice((safePage - 1) * PAGE, safePage * PAGE);

  return (
    <FoldableSection
      className="membership-moves inactive-members"
      id="socios-inactivos-title"
      title="Socios inactivos"
      subtitle={loading
        ? 'Cargando fichas dadas de baja…'
        : (auditRows.length
          ? `${registeredInactive.toLocaleString('es-AR')} inactivos registrados · ${notOperational.toLocaleString('es-AR')} no operativos. El estado efectivo mira la fecha de baja.`
          : 'Fichas dadas de baja. No entran en el padrón vigente.')}
      onOpen={onRequestLoad}
      count={(registeredInactive || inactive.length).toLocaleString('es-AR')}
      defaultOpen={false}
      storageKey="sociosInactivos"
      openToken={openToken}
      embedded={embedded}
    >
      {auditRows.length ? (
        <div className="inactive-members-tools" role="group" aria-label="Excepciones del padrón">
          {Object.entries(INACTIVE_AUDIT_FLAGS).map(([code, item]) => (
            <button
              key={code}
              type="button"
              className={`btn btn-secondary btn-sm${flag === code ? ' is-on' : ''}`}
              onClick={() => {
                setFlag((current) => (current === code ? '' : code));
                setPage(1);
              }}
            >
              {item.label} · {(flagCounts[code] || 0).toLocaleString('es-AR')}
            </button>
          ))}
        </div>
      ) : null}
      {flag ? <p className="inactive-members-empty">{inactiveAuditOrigin(flag)}</p> : null}
      {planSummary.length ? (
        <p className="inactive-members-count">
          Deuda histórica simulada, no exigible:
          {' '}
          {planSummary.map((row) => `${PLAN_CLASS[row.klass] || row.klass} ${Number(row.socios).toLocaleString('es-AR')}`).join(' · ')}
          {planSummary.some((row) => row.simulado != null) ? (
            <>
              {' '}
              Capital histórico {Number(planSummary.reduce((sum, row) => sum + Number(row.historico || 0), 0)).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
              . Capital actualizado de meses comprobados {Number(planSummary.reduce((sum, row) => sum + Number(row.simulado || 0), 0)).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
              . Saldos y restos bloqueados {Number(planSummary.reduce((sum, row) => sum + Number(row.bloqueado || 0), 0)).toLocaleString('es-AR', { style: 'currency', currency: 'ARS' })}
              . Esos importes no se suman entre sí.
            </>
          ) : null}
        </p>
      ) : null}

      <div className="inactive-members-tools">
        <label className="inactive-members-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder="Nombre, número, documento, mail o motivo"
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
        </label>
        <p className="inactive-members-count">
          {filtered.length.toLocaleString('es-AR')} en esta vista
        </p>
      </div>

      {searchError ? (
        <p className="inactive-members-empty" role="alert">{searchError}</p>
      ) : slice.length === 0 ? (
        <p className="inactive-members-empty">No hay fichas inactivas con ese criterio.</p>
      ) : (
        <ul className="membership-moves-list">
          {slice.map((member) => {
            const audit = auditByNumber.get(String(member.memberId || ''));
            const flags = audit?.flags || member.flags || [];
            const profileTo = member.memberId
              ? `/panel/members/${encodeURIComponent(member.memberId)}`
              : null;
            const category = categoryOf(member);
            return (
              <li key={member.id || member.memberId} className="membership-moves-row" style={{ '--move-color': '#7a3048' }}>
                <div>
                  {profileTo ? (
                    <Link to={profileTo} className="membership-moves-name">
                      {member.name || `Socio ${member.memberId}`}
                    </Link>
                  ) : (
                    <strong>{member.name || 'Sin nombre'}</strong>
                  )}
                  <span className="membership-moves-meta">
                    Nº {member.memberId || '—'}
                    {member.documentNumber ? ` · DNI ${member.documentNumber}` : ''}
                    {category ? ` · ${category}` : ''}
                    {member.familyTitular ? ' · Titular' : ''}
                    {Array.isArray(member.disciplines) && member.disciplines[0] ? ` · ${member.disciplines[0]}` : ''}
                    {flags.length ? ` · ${flags.map((code) => INACTIVE_AUDIT_FLAGS[code]?.label || code).join(', ')}` : ''}
                    {member.bajaMotivo ? ` · ${member.bajaMotivo}` : ' · Sin motivo'}
                    {member.bajaActorName ? ` · ${member.bajaActorName}` : ''}
                    {member.bajaRegistradaAt && formatInstantAR(member.bajaRegistradaAt) !== '—'
                      ? ` · ${formatInstantAR(member.bajaRegistradaAt)}`
                      : ''}
                  </span>
                </div>
                <div className="membership-moves-right">
                  {onReactivate ? (
                    <button
                      type="button"
                      className="btn btn-emerald btn-sm"
                      onClick={() => onReactivate(member)}
                    >
                      Reactivar
                    </button>
                  ) : null}
                  {profileTo ? (
                    <Link to={profileTo} className="membership-moves-link">Ver ficha</Link>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {pages > 1 ? (
        <div className="members-pager members-pager--bottom" aria-live="polite">
          <span>
            {((safePage - 1) * PAGE) + 1}–{Math.min(safePage * PAGE, filtered.length)} de {filtered.length.toLocaleString('es-AR')}
          </span>
          <div className="members-pager-controls">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage <= 1}
              onClick={() => setPage(safePage - 1)}
              aria-label="Hoja anterior"
            >
              <ChevronLeft size={16} /> Anterior
            </button>
            <span className="members-pager-page">Hoja {safePage} / {pages}</span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={safePage >= pages}
              onClick={() => setPage(safePage + 1)}
              aria-label="Hoja siguiente"
            >
              Siguiente <ChevronRight size={16} />
            </button>
          </div>
        </div>
      ) : null}
    </FoldableSection>
  );
}
