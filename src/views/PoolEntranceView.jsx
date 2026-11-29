import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Search, X, CheckCircle2, AlertCircle, Download } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_POOL_SETTINGS,
  mergePoolSettings,
  evaluatePoolAccess,
  enableMemberPoolAccess,
  recordPoolAttendance,
  searchPoolMembers,
  poolSearchFlags,
  poolDayStats,
  mergePoolSearchHits,
  poolEntranceVerdict,
  guestDayAccessesForHost,
  poolMethodLabel,
  memberPoolHistory,
} from '../domain/pool/poolAccess';
import { todayISODateAR } from '../lib/arDate';
import { isSupabaseConfigured } from '../lib/supabase';
import { searchMembersDirectory, listMembersGateIndex, getMemberByNumber, attachPoolMedicalMarks } from '../data/repos';
import { poolIngressToAccessLog } from '../domain/credentials/accessLog';
import {
  applyPoolAccountPass,
  chargePoolCanon,
  withChargedPoolEntry,
} from '../domain/pool/poolCheckout';
import { verifyPoolCanonCircle } from '../domain/pool/poolCircle';
import { deliverPaymentReceipt } from '../domain/payments/deliverPaymentReceipt';
import { downloadPaymentReceiptPdf } from '../domain/members/exportPaymentReceiptPdf';
import { familyPrincipalOf, memberNumberOf } from '../domain/members/households';
import { CLUB_BANK_ACCOUNTS } from '../domain/members/clubBanks';
import MercadoPagoCheckout from '../components/MercadoPagoCheckout';
import CollectMethodForm from '../components/CollectMethodForm';
import { listHouseholdByPrincipal, listPoolAccesses } from '../data/repos';
import { isPoolSeasonLive } from '../domain/pool/poolSeason';
import { SEASON_DUES_GATE_COPY } from '../domain/pool/seasonDuesGate';
import { isDuesExemptMember } from '../domain/members/dues';

function poolBoletoPayment(charged, member, today) {
  return {
    id: charged?.journalEntryId || charged?.cashMovementId || charged?.id,
    receiptNumber: charged?.cashMovementId || charged?.journalEntryId || charged?.id,
    amount: Number(charged?.payment?.amount) || 0,
    date: charged?.date || today,
    method: charged?.payment?.method,
    methodLabel: poolMethodLabel(charged?.payment?.method),
    concept: charged?.payment?.concept || `Canon pileta temporada · ${member?.name || 'socio'}`,
    kind: 'pileta',
  };
}

function poolDuesOwed(member) {
  if (!member || isDuesExemptMember(member)) return 0;
  return Number(member.outstandingBalance) || 0;
}

/**
 * Entrada de pileta: página de puerta, como /acceso.
 * Buscador grande y ficha completa del socio.
 */
export default function PoolEntranceView({
  members = [],
  setMembers = null,
  formatCurrency,
  recordPoolCanon,
  onUpsertMemberAccountEntry = null,
  dayCashOpen = null,
  onOpenDayCash,
  onRefreshDayCash,
  poolAccesses = [],
  setPoolAccesses,
  setEntryLogs,
  poolSettings = DEFAULT_POOL_SETTINGS,
  onSendMessage = null,
  paymentPlans = [],
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const actorName = user?.fullName || user?.name || user?.email || '';
  const today = todayISODateAR();
  const settings = mergePoolSettings(poolSettings);

  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const [picked, setPicked] = useState(null);
  const [directory, setDirectory] = useState(members);
  const [, setIndexLoading] = useState(() => isSupabaseConfigured && members.length === 0);
  const [remoteHits, setRemoteHits] = useState([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [payMethod, setPayMethod] = useState('efectivo');
  const payDraftRef = useRef({ method: 'efectivo', bankId: '', ready: true, splits: null, blockReason: '' });
  const [payReady, setPayReady] = useState(true);
  const [payNeedsCash, setPayNeedsCash] = useState(true);
  const [payBankId, setPayBankId] = useState(CLUB_BANK_ACCOUNTS[0]?.id || 'macro');
  const [household, setHousehold] = useState([]);
  const [chargeIds, setChargeIds] = useState([]);
  const [boletos, setBoletos] = useState([]);
  const [pdfBusyId, setPdfBusyId] = useState('');
  // false = la base dice que no hay caja del día abierta; null = todavía no se sabe.
  const cashClosed = dayCashOpen === false;

  useEffect(() => {
    if (typeof onRefreshDayCash === 'function') void onRefreshDayCash();
  }, [onRefreshDayCash]);

  useEffect(() => {
    if (!cashClosed || typeof onOpenDayCash !== 'function') return undefined;
    let cancelled = false;
    void onOpenDayCash().catch(() => {
      if (!cancelled) setError('No se pudo asegurar la caja para cobrar el canon.');
    });
    return () => { cancelled = true; };
  }, [cashClosed, onOpenDayCash]);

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

  const selected = useMemo(() => {
    if (!selectedId) return null;
    const id = String(selectedId);
    const full = picked && String(picked.memberId) === id && picked.recordScope === 'full' ? picked : null;
    if (full) return full;
    return directory.find((m) => String(m.memberId) === id)
      || members.find((m) => String(m.memberId) === id)
      || remoteHits.find((m) => String(m.memberId) === id)
      || (picked && String(picked.memberId) === id ? picked : null);
  }, [directory, members, remoteHits, picked, selectedId]);
  const roster = useMemo(() => {
    const byId = new Map((directory || []).map((row) => [String(row.memberId), row]));
    for (const row of household) {
      if (!byId.has(String(row.memberId))) byId.set(String(row.memberId), row);
    }
    return [...byId.values()];
  }, [directory, household]);
  const eval_ = useMemo(
    () => evaluatePoolAccess(selected, { accesses: poolAccesses, today, settings, members: roster }),
    [selected, poolAccesses, today, settings, roster],
  );
  const householdSnaps = useMemo(
    () => household.map((person) => ({
      person,
      snap: evaluatePoolAccess(person, { accesses: poolAccesses, today, settings, members: roster }),
    })),
    [household, poolAccesses, today, settings, roster],
  );
  const chargeTargets = householdSnaps.filter((row) => (
    chargeIds.includes(String(row.person.memberId)) && row.snap.canPayCanon
  ));
  const paying = chargeTargets.length
    ? chargeTargets
    : (eval_.canPayCanon && selected ? [{ person: selected, snap: eval_ }] : []);
  const householdPrincipal = selected
    ? (familyPrincipalOf(selected) || memberNumberOf(selected) || '')
    : '';

  useEffect(() => {
    if (!selected) {
      setHousehold([]);
      setChargeIds([]);
      return undefined;
    }
    const local = (directory || []).filter((row) => {
      const self = memberNumberOf(row);
      const group = familyPrincipalOf(row);
      return self === householdPrincipal || group === householdPrincipal;
    });
    setHousehold(local.length ? local : [selected]);
    setChargeIds([String(selected.memberId)]);
    if (!householdPrincipal || !isSupabaseConfigured) return undefined;
    let cancel = false;
    listHouseholdByPrincipal(householdPrincipal).then((rows) => {
      if (cancel || !Array.isArray(rows) || !rows.length) return;
      const byNumber = new Map((directory || []).map((row) => [String(row.memberId), row]));
      setHousehold(rows.map((row) => {
        const localRow = byNumber.get(String(row.memberId));
        return localRow
          ? { ...row, ...localRow, birthDate: localRow.birthDate || row.birthDate }
          : row;
      }));
    }).catch(() => {});
    return () => { cancel = true; };
  }, [householdPrincipal]);

  const dues = poolDuesOwed(selected);
  const verdict = poolEntranceVerdict(selected, eval_, dues);
  const guests = selected ? guestDayAccessesForHost(poolAccesses, selected.memberId, today) : [];
  const dayStats = poolDayStats(poolAccesses, today);

  const hits = useMemo(() => {
    const local = searchPoolMembers(directory, query, { limit: 8 });
    return mergePoolSearchHits(local, remoteHits, { limit: 8 }).map((member) => ({
      member,
      snap: evaluatePoolAccess(member, { accesses: poolAccesses, today, settings, members: directory }),
      dues: poolDuesOwed(member),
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

  const rememberBoleto = (charged, member) => {
    const payment = poolBoletoPayment(charged, member, today);
    if (!(payment.amount > 0)) return payment;
    setBoletos((prev) => [{ member, payment }, ...prev.filter((row) => row.payment.id !== payment.id)]);
    return payment;
  };

  const handleDownloadBoleto = async (member, payment) => {
    if (!member || !payment) return;
    const key = String(payment.id || payment.receiptNumber || member.memberId);
    setPdfBusyId(key);
    setError('');
    try {
      await downloadPaymentReceiptPdf({ member, payment });
    } catch (err) {
      setError(err?.message || 'No se pudo descargar el boleto.');
    } finally {
      setPdfBusyId('');
    }
  };

  const handleCharge = async (people) => {
    if (!people?.length) {
      setError('Elegí al menos una persona del grupo con canon pendiente.');
      return;
    }
    const draft = payDraftRef.current || {};
    const method = draft.method || payMethod;
    if (method === 'mercadopago') {
      setError('Usá el QR de Mercado Pago para este medio.');
      return;
    }
    if (draft.ready === false) {
      setError(draft.blockReason || 'Completá el medio de pago.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let accesses = poolAccesses;
      const names = [];
      for (const person of people) {
        const snap = evaluatePoolAccess(person, { accesses, today, settings, members: roster });
        if (!snap.canPayCanon) continue;
        const { entry, accesses: next } = enableMemberPoolAccess({
          member: person,
          accesses,
          method,
          today,
          settings,
          actorName,
          members: roster,
          requireMedical: false,
        });
        const charged = await chargePoolCanon({
          entry,
          member: person,
          recordPoolCanon,
          bankId: draft.bankId || payBankId,
          splits: method === 'mixto' ? draft.splits : null,
        });
        const circle = verifyPoolCanonCircle({ entry, charged, method });
        if (!circle.ok) throw new Error(`Canon incompleto: ${circle.issues.join(' · ')}`);
        accesses = withChargedPoolEntry(next, entry, charged);
        setPoolAccesses(accesses);
        for (const row of charged.accountEntries || []) onUpsertMemberAccountEntry?.(row);
        if (typeof setMembers === 'function' && charged.accountEntries?.length) {
          setMembers((prev) => applyPoolAccountPass(prev, charged.accountEntries));
        }
        if (typeof setEntryLogs === 'function') {
          const log = poolIngressToAccessLog(charged);
          if (log) setEntryLogs((prev) => [log, ...(prev || [])]);
        }
        const payment = rememberBoleto(charged, person);
        if (payment.method !== 'mercadopago') {
          void deliverPaymentReceipt({ member: person, payment, onSendMessage, kind: 'pileta' });
        }
        names.push(person.name);
      }
      if (!names.length) {
        setError('Esas personas no tienen canon pendiente.');
        return;
      }
    } catch (err) {
      setError(err?.message || 'No se pudo cobrar el canon.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnable = async () => {
    if (!selected) return;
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
      const { entry, accesses } = recordPoolAttendance({
        member: selected,
        accesses: poolAccesses,
        today,
        actorName,
        members: roster,
      });
      setPoolAccesses(accesses);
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
          <img className="club-mark" src="/logo-jockey-club.png?v=clavos-blancos" alt="Jockey Club" />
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

      {settings.seasonBlocksUnpaidDues !== false ? (
        <p className="season-dues-rule">
          {SEASON_DUES_GATE_COPY.lead}
          {' '}
          {SEASON_DUES_GATE_COPY.mora}
          {isPoolSeasonLive(today) ? '' : ' Rige en temporada, diciembre a marzo.'}
        </p>
      ) : null}

      {cashClosed ? (
        <p className="ops-muted" role="status" style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          Asegurando la caja para cobrar el canon…
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void onOpenDayCash?.(); }}>
            Reintentar
          </button>
        </p>
      ) : null}

      {error ? <p className="conc-error" role="alert">{error}</p> : null}

      {selected ? (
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

          <dl className="pool-entrance-facts">
            <div className={selected.status === 'active' ? 'is-ok' : 'is-bad'}>
              <dt>Cuenta</dt>
              <dd>{selected.status === 'active' ? 'Habilitada' : selected.status === 'inactive' ? 'Baja' : selected.status}</dd>
            </div>
            <div className={dues > 0 ? 'is-bad' : 'is-ok'}>
              <dt>Cuota social</dt>
              <dd>{dues > 0 ? `No pagó · ${formatCurrency(dues)}` : 'Pagó / al día'}</dd>
            </div>
            <div className={eval_.paidToday ? 'is-ok' : 'is-bad'}>
              <dt>Canon pileta</dt>
              <dd>{eval_.seasonPaid || eval_.paidToday
                ? `Temporada abonada${eval_.seasonReason ? ` · ${eval_.seasonReason}` : ''}`
                : `Pendiente · ${formatCurrency(eval_.seasonAmountDue ?? settings.memberSeasonFee)}`}</dd>
            </div>
            <div className={eval_.medical?.ok ? 'is-ok' : 'is-bad'}>
              <dt>Apto médico</dt>
              <dd>
                {eval_.medical?.label || 'Sin revisación'}
                {eval_.medical?.expiresAt ? ` · vence ${eval_.medical.expiresAt}` : ''}
              </dd>
            </div>
            <div className={eval_.alreadyIn ? 'is-ok' : ''}>
              <dt>Hoy en pileta</dt>
              <dd>{eval_.alreadyIn ? 'Ya ingresó' : 'Todavía no'}</dd>
            </div>
            <div>
              <dt>Invitados hoy</dt>
              <dd>
                {guests.length
                  ? guests.map((g) => g.guestName).join(', ')
                  : 'Ninguno'}
              </dd>
            </div>
          </dl>

          {householdSnaps.length > 0 ? (
            <section className="pool-household" aria-label="Grupo familiar">
              <h4>Grupo familiar</h4>
              <ul className="pool-household-list">
                {householdSnaps.map(({ person, snap }) => {
                  const id = String(person.memberId);
                  const owes = snap.canPayCanon;
                  return (
                    <li key={id} className={id === String(selected.memberId) ? 'is-on' : ''}>
                      <label>
                        <input
                          type="checkbox"
                          checked={chargeIds.includes(id)}
                          disabled={busy || !owes}
                          onChange={() => {
                            setChargeIds((curr) => (
                              curr.includes(id) ? curr.filter((item) => item !== id) : [...curr, id]
                            ));
                          }}
                          aria-label={`Cobrar canon de ${person.name}`}
                        />
                      </label>
                      <button type="button" onClick={() => pick(person)}>
                        <strong>{person.name}</strong>
                        <span>Nº {person.memberId}</span>
                      </button>
                      <em>
                        {owes
                          ? formatCurrency(snap.seasonAmountDue)
                          : (snap.seasonPaid ? 'Abonado' : (snap.seasonReason || 'Sin cargo'))}
                      </em>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {eval_.payBlocked ? (
            <p className="pool-pay-note">En mora. No puede pagar pileta hasta regularizar la cuota social.</p>
          ) : paying.length > 0 ? (
            <div className="pool-entrance-paybox">
              <CollectMethodForm
                amount={paying.reduce((sum, row) => sum + (Number(row.snap.seasonAmountDue) || 0), 0)}
                formatCurrency={formatCurrency}
                disabled={busy}
                paymentPlans={paymentPlans}
                ariaLabel="Método de pago del canon de temporada"
                onDraft={(next) => {
                  payDraftRef.current = next;
                  setPayMethod(next.method);
                  setPayReady(next.ready !== false);
                  setPayNeedsCash(
                    next.method === 'efectivo'
                    || next.method === 'a_cuenta'
                    || (next.splits || []).some((row) => row.method === 'efectivo'),
                  );
                  if (next.bankId) setPayBankId(next.bankId);
                }}
                mercadoPago={payMethod === 'mercadopago' ? (
                <MercadoPagoCheckout
                  kind="pool"
                  mode="qr"
                  amount={paying.reduce((sum, row) => sum + (Number(row.snap.seasonAmountDue) || 0), 0)}
                  memberNumber={selected.memberId}
                  concept={`Canon pileta temporada · ${selected.name}`}
                  disabled={busy || !eval_.canPayCanon}
                  onApproved={async () => {
                    try {
                      const rows = await listPoolAccesses();
                      setPoolAccesses(rows);
                    } catch (err) {
                      setError(err?.message || 'El pago entró. Recargá la puerta para verlo.');
                    }
                  }}
                  />
              ) : null}
              />
              {payMethod === 'mercadopago' ? null : (
                <button
                  type="button"
                  className="btn btn-primary pool-entrance-pay"
                  disabled={busy || !payReady || paying.length === 0 || (payNeedsCash && cashClosed)}
                  onClick={() => { void handleCharge(paying.map((row) => row.person)); }}
                >
                  {eval_.medical?.ok && paying.length === 1 ? 'Cobrar temporada e ingresar' : 'Cobrar temporada'}
                  {paying.length > 1 ? ` · ${paying.length}` : ''}
                  {' · '}
                  {formatCurrency(paying.reduce((sum, row) => sum + (Number(row.snap.seasonAmountDue) || 0), 0))}
                </button>
              )}
            </div>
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

          {[
            ...boletos.filter((row) => String(row.member.memberId) === String(selected.memberId)),
            ...memberPoolHistory(poolAccesses, selected.memberId)
              .filter((row) => row.status !== 'revoked' && (Number(row.payment?.amount) || 0) > 0)
              .slice(0, 1)
              .map((row) => ({ member: selected, payment: poolBoletoPayment(row, selected, today) })),
          ].filter((row, index, list) => list.findIndex((item) => item.payment.id === row.payment.id) === index).map((row) => (
            <button
              key={row.payment.id}
              type="button"
              className="btn btn-secondary pool-boleto-btn"
              disabled={pdfBusyId === String(row.payment.id)}
              onClick={() => { void handleDownloadBoleto(row.member, row.payment); }}
            >
              <Download size={14} /> Descargar boleto
            </button>
          ))}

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
                    <em key={flag.label} className={flag.tone === 'ok' ? 'is-ok' : 'is-bad'}>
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
