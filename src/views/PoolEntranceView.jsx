import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search, X, CheckCircle2, AlertCircle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_POOL_SETTINGS,
  mergePoolSettings,
  evaluatePoolAccess,
  recordPoolAttendance,
  searchPoolMembers,
  poolSearchFlags,
  poolDayStats,
  mergePoolSearchHits,
  poolEntranceVerdict,
  poolCanonWaived,
  poolCanonWaiverLabel,
  guestDayAccessesForHost,
} from '../domain/pool/poolAccess';
import { todayISODateAR } from '../lib/arDate';
import { isSupabaseConfigured } from '../lib/supabase';
import { searchMembersDirectory, listMembersGateIndex, getMemberByNumber, attachPoolMedicalMarks } from '../data/repos';
import { poolIngressToAccessLog } from '../domain/credentials/accessLog';
import { familyPrincipalOf, memberNumberOf } from '../domain/members/households';
import { listHouseholdByPrincipal, listHouseholdPoolPasses } from '../data/repos';
import { poolSeasonWindow } from '../domain/pool/poolSeason';
import { memberHasPoolSeasonPass } from '../domain/pool/poolSeasonBilling';
import { accessDuesDebt } from '../domain/pool/seasonDuesGate';
import { withGateHolder } from '../data/gateStanding';
import { usePoolGateHolder } from '../hooks/usePoolGateHolder';

function PoolFact({ ok, bad, label, children }) {
  return (
    <div className={ok ? 'is-ok' : bad ? 'is-bad' : ''}>
      <dt>{label}</dt>
      <dd>
        <span>{children}</span>
        {ok ? <CheckCircle2 className="pool-fact-check" size={20} strokeWidth={2.75} aria-hidden="true" /> : null}
      </dd>
    </div>
  );
}



/**
 * Entrada de pileta: página de puerta, como /acceso.
 * Buscador grande y ficha completa del socio.
 */
export default function PoolEntranceView({
  members = [],
  formatCurrency,
  poolAccesses = [],
  setPoolAccesses,
  setEntryLogs,
  poolSettings = DEFAULT_POOL_SETTINGS,
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const actorName = user?.fullName || user?.name || user?.email || '';
  const today = todayISODateAR();
  const settings = useMemo(() => mergePoolSettings(poolSettings), [poolSettings]);

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [picked, setPicked] = useState(null);
  const [directory, setDirectory] = useState(members);
  const [, setIndexLoading] = useState(() => isSupabaseConfigured && members.length === 0);
  const [remoteHits, setRemoteHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [household, setHousehold] = useState([]);

  useEffect(() => {
    if (members.length > directory.length) setDirectory(members);
  }, [members, directory.length]);

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setIndexLoading(false);
      return undefined;
    }
    let cancelled = false;
    setIndexLoading(true);
    listMembersGateIndex()
      .then((rows) => {
        if (cancelled || !rows?.length) return;
        setDirectory((prev) => (prev.length >= rows.length ? prev : rows));
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'No se pudo cargar el padrón.');
      })
      .finally(() => {
        if (!cancelled) setIndexLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const candidate = useMemo(() => {
    if (!selectedId) return null;
    const id = String(selectedId);
    const full = picked && String(picked.memberId) === id && picked.recordScope === 'full' ? picked : null;
    if (full) return full;
    return directory.find((m) => String(m.memberId) === id)
      || members.find((m) => String(m.memberId) === id)
      || remoteHits.find((m) => String(m.memberId) === id)
      || (picked && String(picked.memberId) === id ? picked : null);
  }, [directory, members, remoteHits, picked, selectedId]);
  const gate = usePoolGateHolder(candidate, candidate?.outstandingBalance);
  const selected = gate.ready ? candidate : null;

  const householdPrincipal = selected
    ? (familyPrincipalOf(selected) || memberNumberOf(selected) || '')
    : '';

  const [passRead, setPassRead] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const passKey = householdPrincipal + '/' + today + '/' + attempt;
  const passesReady = !isSupabaseConfigured || (passRead?.key === passKey && !passRead.error);
  const gateAccesses = useMemo(() => {
    if (!isSupabaseConfigured || passRead?.key !== passKey || passRead.error) return poolAccesses;
    const recent = poolAccesses.filter(row => !passRead.numbers.has(String(row.memberId))
      || !memberHasPoolSeasonPass([row], row.memberId, today, settings));
    return [...passRead.passes, ...recent.filter(row => !passRead.ids.has(row.id))];
  }, [poolAccesses, passRead, passKey, today, settings]);
  const roster = useMemo(() => {
    const byId = new Map((directory || []).map((row) => [String(row.memberId), row]));
    for (const row of household) {
      byId.set(String(row.memberId), { ...byId.get(String(row.memberId)), ...row });
    }
    return withGateHolder([...byId.values()], gate.holder);
  }, [directory, household, gate.holder]);
  const eval_ = useMemo(
    () => evaluatePoolAccess(selected, { accesses: gateAccesses, today, settings, members: roster }),
    [selected, gateAccesses, today, settings, roster],
  );
  const householdSnaps = useMemo(
    () => household.map((person) => ({
      person,
      snap: evaluatePoolAccess(person, { accesses: gateAccesses, today, settings, members: roster }),
    })),
    [household, gateAccesses, today, settings, roster],
  );
  useEffect(() => {
    if (!selected) {
      setPassRead(null);
      setHousehold([]);
      return undefined;
    }
    const local = (directory || []).filter((row) => {
      const self = memberNumberOf(row);
      const group = familyPrincipalOf(row);
      return self === householdPrincipal || group === householdPrincipal;
    });
    setHousehold(local.length ? local : [selected]);
    if (!householdPrincipal || !isSupabaseConfigured) return undefined;
    let cancel = false;
    listHouseholdByPrincipal(householdPrincipal).then(async (rows) => {
      if (cancel) return;
      if (!rows?.length) throw new Error('No se pudo verificar el grupo familiar.');
      const passes = await listHouseholdPoolPasses(rows, poolSeasonWindow(today));
      if (cancel) return;
      setPassRead({ key: passKey, passes, numbers: new Set(rows.map(row => String(row.memberId))),
        ids: new Set(passes.map(row => row.id)) });
      const byNumber = new Map((directory || []).map((row) => [String(row.memberId), row]));
      setHousehold(rows.map((row) => {
        const localRow = byNumber.get(String(row.memberId));
        return localRow
          ? { ...row, ...localRow, birthDate: localRow.birthDate || row.birthDate }
          : row;
      }));
    }).catch(() => {
      if (!cancel) setPassRead({ key: passKey, error: true });
    });
    return () => { cancel = true; };
  }, [passKey]);

  const dues = accessDuesDebt(selected, roster, { today }).owed;
  const verdict = poolEntranceVerdict(selected, eval_, dues);
  const guests = selected ? guestDayAccessesForHost(poolAccesses, selected.memberId, today) : [];
  const dayStats = poolDayStats(poolAccesses, today);

  const hits = useMemo(() => {
    const local = searchPoolMembers(directory, query, { limit: 8 });
    return mergePoolSearchHits(local, remoteHits, { limit: 8 }).map((member) => ({
      member,
      snap: evaluatePoolAccess(member, { accesses: poolAccesses, today, settings, members: directory }),
      dues: isSupabaseConfigured ? null : accessDuesDebt(member, directory, { today }).owed,
    }));
  }, [directory, remoteHits, query, poolAccesses, today, settings]);

  const medicalAskedRef = useRef(new Set());
  const hitKey = hits.map((row) => String(row.member?.memberId || '')).join('|');
  useEffect(() => {
    if (!isSupabaseConfigured || !hitKey) return undefined;
    const pending = hits
      .map((row) => row.member)
      .filter((member) => (
        member?.memberId
        && !member.poolMedicalChecked
        && !member.poolMedicalExpiresAt
        && !member.poolMedicalTalonario
        && !member.meta?.poolMedicalExpiresAt
        && !medicalAskedRef.current.has(String(member.memberId))
      ));
    if (!pending.length) return undefined;
    pending.forEach((member) => medicalAskedRef.current.add(String(member.memberId)));
    let cancel = false;
    attachPoolMedicalMarks(pending).then((rows) => {
      if (cancel || !rows?.length) return;
      const byId = new Map(rows.map((row) => [String(row.memberId), row]));
      const paint = (list) => list.map((row) => byId.get(String(row.memberId)) || row);
      setDirectory((prev) => paint(prev));
      setRemoteHits((prev) => paint(prev));
    }).catch(() => {});
    return () => { cancel = true; };
  }, [hitKey, hits]);

  useEffect(() => {
    const raw = query.trim();
    const digits = raw.replace(/\D/g, '');
    const enough = raw.length >= 2 || digits.length >= 3;
    if (!enough || !isSupabaseConfigured) {
      setRemoteHits([]);
      setSearching(false);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchMembersDirectory(raw, { limit: 20 })
        .then((rows) => attachPoolMedicalMarks(rows || []))
        .then((rows) => {
          if (!cancelled) setRemoteHits(rows || []);
        })
        .catch((err) => {
          if (!cancelled) {
            setRemoteHits([]);
            setError(err?.message || 'No se pudo buscar.');
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const handleEnable = async () => {
    if (!selected || !passesReady) return;
    if (!eval_.medical?.ok) {
      setError('Falta el apto médico para anotar el ingreso.');
      return;
    }
    if ((Number(eval_.seasonAmountDue) || 0) > 0) {
      setError('Primero hay que cobrar el canon de temporada.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const { entry } = recordPoolAttendance({
        member: selected,
        accesses: gateAccesses,
        today,
        actorName,
        members: roster,
        settings,
      });
      setPoolAccesses([entry, ...poolAccesses]);
      if (typeof setEntryLogs === 'function') {
        const log = poolIngressToAccessLog(entry);
        if (log) setEntryLogs((prev) => [log, ...(prev || [])]);
      }
    } catch (err) {
      setError(err?.message || 'No se pudo anotar el ingreso.');
    } finally {
      setBusy(false);
    }
  };

  const pick = (member) => {
    setSelectedId(member.memberId);
    setPicked(member);
    setError('');
    if (!isSupabaseConfigured || !member?.memberId) return;
    getMemberByNumber(member.memberId).then((full) => {
      if (full && String(full.memberId) === String(member.memberId)) setPicked(full);
    }).catch(() => {});
  };

  const clearSearch = () => {
    setQuery('');
    setSelectedId(null);
    setPicked(null);
    setRemoteHits([]);
    setError('');
  };

  const handleClose = (event) => {
    event.preventDefault();
    event.stopPropagation();
    clearSearch();
  };

  useEffect(() => {
    if (!query && !selectedId) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') clearSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [query, selectedId]);

  return (
    <div className="pool-entrance">
      <header className="pool-entrance-header">
        <div className="pool-entrance-brand">
          <img className="club-mark" src="/escudo-connect-384.webp" alt="Jockey Club" />
          <div>
            <div className="serif-font pool-entrance-title">Entrada pileta</div>
            <div className="pool-entrance-sub">
              Sede Rivadavia · Puerta
              {dayStats.members
                ? ` · ${dayStats.members} ${dayStats.members === 1 ? 'asistió' : 'asistieron'} hoy`
                : ' · Canon de temporada y apto'}
            </div>
            <div className="pool-lanes" aria-hidden="true"><i /><i /><i /><i /></div>
          </div>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => navigate('/panel/dashboard')}>
          <ArrowLeft size={14} /> Panel
        </button>
      </header>

      <label className="pool-entrance-search-label" htmlFor="pool-entrance-search">
        Buscar socio
      </label>
      <div className="pool-entrance-search">
        <Search size={26} aria-hidden="true" />
        <input
          id="pool-entrance-search"
          value={query}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            if (!next.trim()) {
              setSelectedId(null);
              setError('');
            }
          }}
          placeholder="Nombre, DNI o Nº de socio…"
          autoComplete="off"
          autoFocus
        />
        {query || selected ? (
          <button
            type="button"
            className="pool-entrance-clear"
            onPointerDown={handleClose}
            onClick={handleClose}
            aria-label="Cerrar ficha y limpiar búsqueda"
          >
            <X size={22} strokeWidth={2.5} />
          </button>
        ) : null}
      </div>

      {candidate && !gate.ready && <p role="status">{gate.error
        ? <>No se pudo verificar la cuota social. <button type="button" onClick={gate.retry}>Reintentar</button></>
        : 'Verificando cuota social…'}</p>}
      {error ? <p className="conc-error" role="alert">{error}</p> : null}

      {selected && !passesReady && (passRead?.key === passKey && passRead.error
        ? <p role="alert">No se pudieron verificar los pases familiares. <button type="button" onClick={() => setAttempt(n => n + 1)}>Reintentar</button></p>
        : <p role="status">Consultando los pases de temporada del grupo…</p>)}
      {selected && passesReady ? (
        <section className={`pool-entrance-card is-${verdict.status}`} aria-live="polite">
          <button
            type="button"
            className="pool-entrance-card-close"
            onPointerDown={handleClose}
            onClick={handleClose}
            aria-label="Cerrar ficha"
          >
            <X size={22} strokeWidth={2.5} />
          </button>
          {selected.photo ? <img src={selected.photo} alt="" className="pool-entrance-photo" /> : null}
          {verdict.status === 'granted'
            ? <CheckCircle2 size={56} aria-hidden="true" />
            : <AlertCircle size={56} aria-hidden="true" />}
          <p className="pool-entrance-verdict">{verdict.title}</p>
          <h1 className="serif-font">{selected.name}</h1>
          <p className="pool-entrance-id">
            Nº {selected.memberId}
            {selected.documentNumber ? ` · DNI ${selected.documentNumber}` : ''}
          </p>
          <p className="pool-entrance-detail">{verdict.detail}</p>
          {isSupabaseConfigured && (eval_.duesBlocked || eval_.payBlocked) &&
            <button type="button" className="btn btn-secondary" onClick={gate.retry}>Volver a verificar cuota social</button>}

          <dl className="pool-entrance-facts">
            <PoolFact ok={selected.status === 'active'} bad={selected.status !== 'active'} label="Cuenta">
              {selected.status === 'active' ? 'Habilitada' : selected.status === 'inactive' ? 'Baja' : selected.status}
            </PoolFact>
            <PoolFact ok={dues <= 0} bad={dues > 0} label="Cuota social">
              {dues > 0 ? `Pendiente · ${formatCurrency(dues)}` : 'Cuota social al día'}
            </PoolFact>
            <PoolFact
              ok={Boolean(eval_.seasonPaid || eval_.paidToday || poolCanonWaived(eval_))}
              bad={!eval_.seasonPaid && !eval_.paidToday && !poolCanonWaived(eval_)}
              label="Derecho a pileta"
            >
              {eval_.seasonPaid || eval_.paidToday
                ? `Temporada abonada${eval_.seasonReason ? ` · ${eval_.seasonReason}` : ''}`
                : poolCanonWaived(eval_)
                  ? poolCanonWaiverLabel(eval_)
                  : `Pendiente · ${formatCurrency(eval_.seasonAmountDue ?? settings.memberSeasonFee)}`}
            </PoolFact>
            <PoolFact ok={Boolean(eval_.medical?.ok)} bad={!eval_.medical?.ok} label="Apto médico">
              {eval_.medical?.label || 'Sin revisación'}
              {eval_.medical?.expiresAt ? ` · vence ${eval_.medical.expiresAt}` : ''}
            </PoolFact>
            <PoolFact ok={Boolean(eval_.alreadyIn)} label="Hoy en pileta">
              {eval_.alreadyIn ? 'Ya ingresó' : 'Todavía no'}
            </PoolFact>
            <PoolFact label="Invitados hoy">
              {guests.length ? guests.map((g) => g.guestName).join(', ') : 'Ninguno'}
            </PoolFact>
          </dl>

          {householdSnaps.length > 0 ? (
            <section className="pool-household" aria-label="Grupo familiar">
              <h4>Grupo familiar</h4>
              <ul className="pool-household-list">
                {householdSnaps.map(({ person, snap }) => {
                  const id = String(person.memberId);
                  return (
                    <li key={id} className={id === String(selected.memberId) ? 'is-on' : ''}>
                      <button type="button" onClick={() => pick(person)}>
                        <strong>{person.name}</strong>
                        <span>Nº {person.memberId}</span>
                      </button>
                      <em>
                        {snap.seasonPaid || snap.paidToday
                          ? 'Abonado'
                          : (snap.seasonReason || 'Sin cargo')}
                      </em>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {eval_.alreadyIn ? (
            <p className="pool-entrance-attended">Anotado en ingresos de hoy</p>
          ) : (Number(eval_.seasonAmountDue) || 0) <= 0 ? (
            <button
              type="button"
              className="btn pool-entrance-attend"
              disabled={busy || !eval_.canEnable}
              onClick={handleEnable}
            >
              Habilitar ingreso
            </button>
          ) : null}

          <button
            type="button"
            className="btn btn-secondary pool-entrance-dismiss"
            onPointerDown={handleClose}
            onClick={handleClose}
          >
            Cerrar
          </button>
        </section>
      ) : null}

      {hits.length > 0 ? (
        <ul className="pool-entrance-hits">
          {hits.map(({ member: m, snap, dues: owed }) => (
            <li key={m.memberId}>
              <button
                type="button"
                className={String(selectedId) === String(m.memberId) ? 'is-on' : ''}
                onClick={() => pick(m)}
              >
                <strong>{m.name}</strong>
                <span>
                  Nº {m.memberId}
                  {m.documentNumber ? ` · DNI ${m.documentNumber}` : ''}
                </span>
                <span className="pool-hit-flags">
                  {poolSearchFlags(snap, owed, formatCurrency).map((flag) => (
                    <em key={flag.label} className={'is-' + flag.tone}>
                      {flag.label}
                    </em>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="pool-entrance-hint">
          {searching
            ? 'Buscando en el padrón…'
            : query.trim()
              ? 'Ningún socio con ese nombre, DNI o número.'
              : 'Escribí nombre, DNI o número. No hace falta esperar el padrón completo.'}
        </p>
      )}
    </div>
  );
}
