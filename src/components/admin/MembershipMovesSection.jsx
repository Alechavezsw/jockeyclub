import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileDown, FileSpreadsheet } from 'lucide-react';
import FoldableSection from './FoldableSection';
import { combineMembershipBajas, membershipMovesSeed, summarizeBajas } from '../../domain/members/membershipMoves';
import { exportBajasLicenciasExcel, exportBajasLicenciasPdf } from '../../domain/members/exportBajasLicencias';
import { listAppRegisteredBajas } from '../../data/repos/members.js';
import { useSnapshotSeed } from '../../hooks/useSnapshots';
import { formatInstantAR } from '../../lib/arDate';
import { isSupabaseConfigured } from '../../lib/supabase';

function formatAr(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function MoveStatCard({ label, value, color, active, onClick }) {
  return (
    <button
      type="button"
      className={`members-stat-card${active ? ' is-on' : ''}`}
      onClick={onClick}
      style={color ? { '--stat-accent': color } : undefined}
      aria-pressed={active}
    >
      <b>{Number(value || 0).toLocaleString('es-AR')}</b>
      <span>{label}</span>
    </button>
  );
}

export default function MembershipMovesSection({ members = [], embedded = false }) {
  const [view, setView] = useState('bajas');
  const [kind, setKind] = useState(null);
  const [exporting, setExporting] = useState('');
  const [appBajas, setAppBajas] = useState([]);

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    listAppRegisteredBajas()
      .then((rows) => {
        if (!cancelled) setAppBajas(rows || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const {
    SOCIETAS_MEMBERSHIP_ALTAS: societasAltas,
    SOCIETAS_MEMBERSHIP_BAJAS,
    SOCIETAS_MEMBERSHIP_MOVES_SNAPSHOT: snap,
  } = useSnapshotSeed(['societasMembershipMoves'], membershipMovesSeed);
  const bajas = useMemo(
    () => combineMembershipBajas(SOCIETAS_MEMBERSHIP_BAJAS, members, appBajas),
    [SOCIETAS_MEMBERSHIP_BAJAS, members, appBajas],
  );
  // Socios dados de alta en la app (ej. solicitudes públicas aprobadas) después
  // del último sync de Societas: todavía no llegaron al importador.
  const altas = useMemo(() => {
    const knownIds = new Set(societasAltas.map((row) => String(row.memberId)));
    const liveAltas = (members || [])
      .filter((m) => m.joinDate && (!snap.periodTo || m.joinDate > snap.periodTo) && !knownIds.has(String(m.memberId)))
      .map((m) => ({
        memberId: m.memberId,
        name: m.name,
        documentNumber: m.documentNumber,
        date: m.joinDate,
        movimiento: 'Solicitud aprobada',
      }));
    // Más recientes primero (el Excel de Societas viene en otro orden).
    return [...liveAltas, ...societasAltas].toSorted((a, b) => (
      String(b.date || '').localeCompare(String(a.date || ''))
      || String(b.memberId || '').localeCompare(String(a.memberId || ''))
    ));
  }, [societasAltas, members, snap.periodTo]);
  const summary = useMemo(() => summarizeBajas(bajas), [bajas]);
  const downloadLists = async (format) => {
    if (exporting) return;
    setExporting(format);
    try {
      if (format === 'pdf') await exportBajasLicenciasPdf(bajas);
      else await exportBajasLicenciasExcel(bajas);
    } catch (err) {
      window.alert(err?.message || 'No se pudo descargar la lista.');
    } finally {
      setExporting('');
    }
  };
  const rows = view === 'altas'
    ? altas
    : (kind ? bajas.filter((row) => row.kind === kind) : bajas);

  return (
    <FoldableSection
      className="membership-moves"
      id="membership-moves-title"
      title="Altas y bajas"
      subtitle={`${altas.length.toLocaleString('es-AR')} altas · ${bajas.length.toLocaleString('es-AR')} bajas`}
      count={null}
      defaultOpen={false}
      storageKey="altasBajas"
      embedded={embedded}
      extra={(
        <div className="membership-moves-tabs">
          <button
            type="button"
            className={view === 'altas' ? 'is-on' : ''}
            style={{ '--stat-accent': '#1f7a4d' }}
            onClick={() => { setView('altas'); setKind(null); }}
          >
            Altas
          </button>
          <button
            type="button"
            className={view === 'bajas' ? 'is-on' : ''}
            style={{ '--stat-accent': '#c23b3b' }}
            onClick={() => setView('bajas')}
          >
            Bajas
          </button>
        </div>
      )}
    >

      {view === 'bajas' ? (
        <div className="membership-moves-downloads">
          <span>Lista de bajas y licencias</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadLists('pdf')} disabled={Boolean(exporting)}>
            <FileDown size={14} aria-hidden /> {exporting === 'pdf' ? 'PDF…' : 'PDF'}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => downloadLists('xlsx')} disabled={Boolean(exporting)}>
            <FileSpreadsheet size={14} aria-hidden /> {exporting === 'xlsx' ? 'Excel…' : 'Excel'}
          </button>
        </div>
      ) : null}

      {view === 'bajas' ? (
        <div className="members-stat-cards" aria-label="Motivos de baja">
          {summary.map((item) => (
            <MoveStatCard
              key={item.id}
              label={item.label}
              value={item.count}
              color={item.color}
              active={kind === item.id}
              onClick={() => setKind((cur) => (cur === item.id ? null : item.id))}
            />
          ))}
        </div>
      ) : null}

      <ul className="membership-moves-list">
        {rows.map((row) => {
          const color = view === 'altas' ? '#1f7a4d' : row.color;
          const label = row.name || `Socio ${row.memberId}`;
          const profileTo = row.memberId
            ? `/panel/members/${encodeURIComponent(row.memberId)}`
            : null;
          return (
            <li
              key={`${row.type || view}-${row.memberId}-${row.date}-${row.motivo}`}
              className="membership-moves-row"
              style={{ '--move-color': color }}
            >
              <div>
                {profileTo ? (
                  <Link
                    to={profileTo}
                    className="membership-moves-name"
                    title={`Abrir ficha de ${label}`}
                  >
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
                {view === 'bajas' && row.fromApp ? (
                  <span className="membership-moves-chip is-app">App</span>
                ) : null}
                <span className="membership-moves-chip" style={{ '--move-color': color }}>
                  {view === 'altas' ? (row.movimiento || row.motivo || 'Alta') : row.kindLabel}
                </span>
                {profileTo ? (
                  <Link
                    to={profileTo}
                    className="membership-moves-link"
                    title={`Ver perfil de ${label}`}
                  >
                    Ver
                  </Link>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </FoldableSection>
  );
}
