import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { memberMatchesDirectoryQuery, mergeMembersById } from '../../domain/members/households';
import { isOperationalMember, isReactivateCandidate } from '../../domain/members/operationalVisibility';
import { isHistoricalDuplicateMember } from '../../domain/members/memberDuplicates';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import FoldableSection from './FoldableSection';

const PAGE = 40;
const ars = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });

function accountText(member) {
  const number = String(member.memberId || '');
  const principal = String(member.familyPrincipalNumber || member.meta?.familyPrincipalNumber || '');
  const balance = member.outstandingBalance == null ? NaN : Number(member.outstandingBalance);
  if (principal && principal !== number) return 'Cuenta del titular Nº ' + principal;
  if (!Number.isFinite(balance)) return 'Saldo sin consultar';
  if (balance < -0.009) return 'Saldo a favor ' + ars.format(Math.abs(balance));
  return balance > 0.009 ? 'Deuda ' + ars.format(balance) : 'Sin deuda';
}

export default function InactiveMembersSection({
  members = [], openToken = 0, loading = false, onRequestLoad,
  onReactivate = null, canSearchInactive = false, embedded = false,
  revision = 0, totalCount = null,
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const fullAccess = isSupabaseConfigured && canSearchInactive;
  useEffect(() => {
    if (!fullAccess) return undefined;
    let live = true;
    setRows(null); setError(''); setPage(1);
    repos.listMembers({ scope: 'inactive' }).then(data => {
      if (live) setRows(data || []);
    }).catch(err => { if (live) setError(err.message || 'No se pudo consultar el padrón de inactivos.'); });
    return () => { live = false; };
  }, [fullAccess, revision, reload]);
  const inactive = useMemo(() => {
    const source = fullAccess ? rows || [] : members;
    return mergeMembersById(source).filter(member => !isOperationalMember(member))
      .toSorted((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'));
  }, [members, rows, fullAccess]);
  const filtered = useMemo(() => inactive.filter(member => memberMatchesDirectoryQuery(member, query)), [inactive, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const safePage = Math.min(page, pages);
  const slice = filtered.slice((safePage - 1) * PAGE, safePage * PAGE);
  const pending = fullAccess ? rows === null && !error : loading;
  const partial = !fullAccess && Number.isFinite(totalCount) && inactive.length < totalCount;

  return <FoldableSection className="membership-moves inactive-members" id="socios-inactivos-title"
    title="Socios inactivos" subtitle="Deuda y reincorporación" count={inactive.length.toLocaleString('es-AR')}
    onOpen={fullAccess ? undefined : onRequestLoad} defaultOpen={false}
    storageKey="sociosInactivos" openToken={openToken} embedded={embedded}>
    <div className="inactive-members-tools">
      <label className="inactive-members-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" aria-label="Buscar socio inactivo" value={query}
          placeholder="Nombre, DNI o Nº de socio" onChange={e => { setQuery(e.target.value); setPage(1); }} />
      </label>
      <p className="inactive-members-count">{pending ? 'Cargando padrón…' : filtered.length.toLocaleString('es-AR') + ' socios'}</p>
    </div>
    {error ? <p role="alert">{error} <button type="button" className="btn btn-secondary btn-sm" onClick={()=>setReload(n=>n+1)}>Reintentar</button></p>
      : pending ? <p role="status">Cargando todos los inactivos…</p>
      : <>
        {partial && <p>Vista parcial. La consulta completa requiere permisos de reincorporación.</p>}
        {!slice.length && <p className="inactive-members-empty">{query ? 'No hay coincidencias.' : 'No hay socios inactivos.'}</p>}
        <ul className="membership-moves-list">
          {slice.map(member => {
            const profileTo = member.memberId ? '/panel/members/' + encodeURIComponent(member.memberId) : null;
            const historical = isHistoricalDuplicateMember(member);
            return <li key={member.id || member.memberId} className="membership-moves-row" style={{ '--move-color': '#7a3048' }}>
              <div>
                {profileTo ? <Link to={profileTo} className="membership-moves-name">{member.name || 'Socio ' + member.memberId}</Link> : <strong>{member.name || 'Sin nombre'}</strong>}
                <span className="membership-moves-meta">Nº {member.memberId || '—'}{member.documentNumber ? ' · DNI ' + member.documentNumber : ''}{member.bajaMotivo ? ' · ' + member.bajaMotivo : ''}</span>
                <p><strong>{accountText(member)}</strong>{historical ? ' · Ficha histórica duplicada' : ''}</p>
              </div>
              <div className="membership-moves-right">
                {onReactivate && !historical && isReactivateCandidate(member)
                  ? <button type="button" className="btn btn-emerald btn-sm" onClick={() => onReactivate(member)}>Ver deuda y reincorporar</button>
                  : profileTo ? <Link to={profileTo} className="membership-moves-link">Ver ficha</Link> : null}
              </div>
            </li>;
          })}
        </ul>
        {pages > 1 && <div className="members-pager members-pager--bottom" aria-live="polite">
          <span>{(safePage - 1) * PAGE + 1}–{Math.min(safePage * PAGE, filtered.length)} de {filtered.length.toLocaleString('es-AR')}</span>
          <div className="members-pager-controls">
            <button type="button" className="btn btn-secondary btn-sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)} aria-label="Hoja anterior"><ChevronLeft size={16} /> Anterior</button>
            <button type="button" className="btn btn-secondary btn-sm" disabled={safePage >= pages} onClick={() => setPage(safePage + 1)} aria-label="Hoja siguiente">Siguiente <ChevronRight size={16} /></button>
          </div>
        </div>}
      </>}
  </FoldableSection>;
}
