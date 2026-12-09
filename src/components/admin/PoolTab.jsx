import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Waves, Search, UserCheck, Upload, UserPlus,
  CheckCircle2, AlertTriangle, X, Trash2, FileHeart, ClipboardList, Download,
  ChevronLeft, ChevronRight,
} from 'lucide-react';
import { buildGateMemberIndex } from '../../domain/credentials/gateSearch';
import { useAuth } from '../../context/AuthContext';
import {
  DEFAULT_POOL_SETTINGS,
  mergePoolSettings,
  evaluatePoolAccess,
  attachPoolMedical,
  recordPoolAttendance,
  enableMemberPoolAccess,
  enableGuestPoolAccess,
  poolGuestQuote,
  openGuestBooklets,
  revokePoolAccess,
  poolDayStats,
  poolSeasonStats,
  poolAccessReportRows,
  guestDayAccessesForHost,
  searchPoolMembers,
  poolSearchFlags,
  memberPoolHistory,
  isPoolDayCashOpen,
  poolMethodLabel,
} from '../../domain/pool/poolAccess';
import {
  buildPoolAccountEntries,
  poolSeasonSaleTenders,
  allocatePoolMix,
  applyPoolAccountPass,
  chargePoolCanon,
  poolMixLabel,
  withChargedPoolEntry,
} from '../../domain/pool/poolCheckout';
import { verifyPoolCanonCircle } from '../../domain/pool/poolCircle';
import { poolHistoricalReceipt, poolSaleReceiptPayment } from '../../domain/pool/poolReceipt';
import { deliverPaymentReceipt } from '../../domain/payments/deliverPaymentReceipt';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { sayPoolFee } from '../../domain/pool/poolAccess';
import { isOperationalMember } from '../../domain/members/operationalVisibility';
import { familyPrincipalOf, memberNumberOf } from '../../domain/members/households';
import { isSupabaseConfigured } from '../../lib/supabase';
import { poolSeasonWindow } from '../../domain/pool/poolSeason';
import { listHouseholdByPrincipal, listPoolAccesses, listHouseholdPoolPasses, getPoolGuestTariff, getPoolSaleReceipt } from '../../data/repos';
import {
  quoteHouseholdPoolSeason,
  quotePersonPoolSeason,
  selectHouseholdCanonIds,
  householdCanonSelectable,
  chosenCanonAmount,
  toggleHouseholdCanonSelection,
} from '../../domain/pool/poolSeasonBilling';
import { poolIngressToAccessLog } from '../../domain/credentials/accessLog';
import { CLUB_BANK_ACCOUNTS } from '../../domain/members/clubBanks';
import { todayISODateAR } from '../../lib/arDate';
import { PoolDeskCheckout } from '../PoolSeasonCheckout';
import MercadoPagoCheckout from '../MercadoPagoCheckout';
import ModalDialog from '../ModalDialog';
import CollectMethodForm from '../CollectMethodForm';
import { accessDuesDebt } from '../../domain/pool/seasonDuesGate';
import { withGateHolder } from '../../data/gateStanding';
import { usePoolGateHolder } from '../../hooks/usePoolGateHolder';

const POOL_REPORT_PAGE = 10;



function PoolBoletos({ rows, busyId, onDownload }) {
  if (!rows?.length) return null;
  return (
    <div className="pool-boletos">
      {rows.map((row) => {
        const key = String(row.payment.id || row.payment.receiptNumber || row.member.memberId);
        return (
          <button
            key={key}
            type="button"
            className="btn btn-secondary btn-sm pool-boleto-btn"
            disabled={busyId === key}
            onClick={() => { void onDownload(row.member, row.payment); }}
          >
            <Download size={14} />
            {' '}
            Descargar boleto
            {rows.length > 1 ? ` · ${row.member.name}` : ''}
          </button>
        );
      })}
    </div>
  );
}

function joinNames(names = []) {
  const list = names.filter(Boolean);
  if (list.length <= 1) return list[0] || '';
  if (list.length === 2) return `${list[0]} y ${list[1]}`;
  return `${list.slice(0, -1).join(', ')} y ${list[list.length - 1]}`;
}

function poolBoletoPayment(charged, member, today) {
  return {
    id: charged?.journalEntryId || charged?.cashMovementId || charged?.id,
    receiptNumber: charged?.cashMovementId || charged?.journalEntryId || charged?.id,
    amount: Number(charged?.payment?.amount) || 0,
    date: charged?.date || today,
    method: charged?.payment?.method,
    methodLabel: poolMethodLabel(charged?.payment?.method),
    concept: sayPoolFee(charged?.payment?.concept || `Derecho a pileta temporada · ${member?.name || 'socio'}`),
    kind: 'pileta',
    cardFinancing: charged?.payment?.cardFinancing || null,
    paymentSplits: charged?.payment?.splits || null,
    poolHistoryDetail: true,
    poolReceiptJournalId: charged?.payment?.method !== 'mercadopago' ? charged?.journalEntryId || null : null,
  };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('Seleccioná un archivo.'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

/**
 * Operación de pileta: habilitar socios con revisación médica,
 * cobro del derecho a pileta (efectivo / QR MP) e invitados del día.
 */
export default function PoolTab({
  members = [],
  setMembers,
  updateMember = null,
  formatCurrency,
  recordPoolCanon,
  recordPoolSeasonSale,
  recordPoolGuestSale,
  onUpsertMemberAccountEntry = null,
  cashSessions = [],
  cashRegisters = [],
  onOpenDayCash,
  dayCashOpen: dayCashOpenProp = null,
  onRefreshDayCash,
  poolAccesses = [],
  setPoolAccesses,
  setEntryLogs,
  poolSettings = DEFAULT_POOL_SETTINGS,
  onSendMessage = null,
  paymentPlans = [],
}) {
  const { user } = useAuth();
  const actorName = user?.fullName || user?.name || user?.email || '';
  const today = todayISODateAR();
  const settings = useMemo(() => mergePoolSettings(poolSettings), [poolSettings]);

  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const seededSocio = useRef('');
  useEffect(() => {
    const socio = String(searchParams.get('socio') || '').replace(/\D/g, '');
    if (!socio || seededSocio.current === socio) return;
    const found = (members || []).find((row) => {
      const id = String(row.memberId || memberNumberOf(row) || '').replace(/\D/g, '');
      return id === socio;
    });
    if (!found) {
      setQuery((current) => current || socio);
      return;
    }
    seededSocio.current = socio;
    setSelectedId(found.memberId);
    setQuery('');
  }, [searchParams, members]);
  const [guestName, setGuestName] = useState('');
  const [busy, setBusy] = useState(false);
  const [openingCash, setOpeningCash] = useState(false);
  const [flash, setFlash] = useState('');
  const [error, setError] = useState('');
  const [payMethod, setPayMethod] = useState('efectivo');
  const saleBusy = useRef(false);
  const saleRequest = useRef(null);
  const guestBusy = useRef(false);
  const guestRequest = useRef(null);
  const [guestTariff, setGuestTariff] = useState(null);
  const canonDraftRef = useRef({ method: 'efectivo', rpcMethod: 'efectivo', bankId: '', ready: true, splits: null, blockReason: '' });
  const guestDraftRef = useRef({ method: 'efectivo', rpcMethod: 'efectivo', bankId: '', ready: true, splits: null, blockReason: '' });
  const [canonReady, setCanonReady] = useState(true);
  const [guestReady, setGuestReady] = useState(true);
  const [canonNeedsCash, setCanonNeedsCash] = useState(true);
  const [guestNeedsCash, setGuestNeedsCash] = useState(true);
  const [guestMethod, setGuestMethod] = useState('efectivo');
  const [guestWithPool, setGuestWithPool] = useState(true);
  const [payBankId, setPayBankId] = useState(CLUB_BANK_ACCOUNTS[0]?.id || 'macro');
  const [guestBankId, setGuestBankId] = useState(CLUB_BANK_ACCOUNTS[0]?.id || 'macro');
  const [medicalTickets, setMedicalTickets] = useState({});
  const [reportSheet, setReportSheet] = useState('day');
  const [reportPage, setReportPage] = useState(0);
  const [household, setHousehold] = useState([]);
  const [selection, setSelection] = useState(null);
  const [boletos, setBoletos] = useState([]);
  const [pdfBusyId, setPdfBusyId] = useState('');
  const [canonBanner, setCanonBanner] = useState(null);

  const candidate = useMemo(
    () => household.find(m => m.memberId === selectedId) || members.find(m => m.memberId === selectedId) || null,
    [household, members, selectedId]
  );
  const gate = usePoolGateHolder(candidate, candidate?.outstandingBalance);
  const selected = gate.ready ? candidate : null;


  const searchIndex = useMemo(() => buildGateMemberIndex(members), [members]);
  const searchHits = useMemo(() => {
    // Misma cota que Acceso / ingreso: pocas mejores coincidencias, no un listado largo.
    if (selected) return [];
    return searchPoolMembers(members, query, { limit: 8, index: searchIndex }).map((member) => ({
      member,
      snap: evaluatePoolAccess(member, { accesses: poolAccesses, today, settings, members }),
      dues: isSupabaseConfigured ? null : accessDuesDebt(member, members, { today }).owed,
    }));
  }, [selected, members, query, poolAccesses, today, settings, searchIndex]);

  const householdPrincipal = selected
    ? (familyPrincipalOf(selected) || memberNumberOf(selected) || '')
    : '';
  const roster = useMemo(() => {
    const group = household.filter(row => (familyPrincipalOf(row) || memberNumberOf(row)) === householdPrincipal);
    return withGateHolder(group.length ? group : (selected ? [selected] : []), gate.holder);
  }, [household, householdPrincipal, selected, gate.holder]);

  const eval_ = useMemo(
    () => evaluatePoolAccess(selected, { accesses: poolAccesses, today, settings, members: roster }),
    [selected, poolAccesses, today, settings, roster]
  );

  const householdSnaps = useMemo(
    () => household.map((person) => ({
      person,
      snap: evaluatePoolAccess(person, { accesses: poolAccesses, today, settings, members: roster }),
    })),
    [household, poolAccesses, today, settings, roster],
  );

  const seasonQuote = useMemo(
    () => (selected
      ? quoteHouseholdPoolSeason(selected, { today, settings, members: roster, accesses: poolAccesses })
      : null),
    [selected, today, settings, roster, poolAccesses],
  );

  const orderedSnaps = useMemo(() => {
    const rank = new Map((seasonQuote?.people || []).map((person, index) => [String(person.memberId), index]));
    return [...householdSnaps].sort((a, b) => (
      (rank.get(String(a.person.memberId)) ?? 999) - (rank.get(String(b.person.memberId)) ?? 999)
    ));
  }, [householdSnaps, seasonQuote]);

  const quoteById = useMemo(
    () => new Map((seasonQuote?.people || []).map((person) => [String(person.memberId), person])),
    [seasonQuote],
  );
  const canonFee = Number(settings.memberSeasonFee) || 0;
  const canonCap = Number(settings.maxPayingPerHousehold) || 0;
  const freeUnder = Number(settings.freeUnderAgeYears) || 0;
  const canonChoice = (person, snap) => isOperationalMember(person) && householdCanonSelectable(
    quoteById.get(String(person.memberId)),
    { payBlocked: snap.payBlocked, duesBlocked: snap.duesBlocked, freeUnderAgeYears: freeUnder },
  );
  const slotsLeft = seasonQuote?.slotsLeft ?? 0;
  const owingIds = selectHouseholdCanonIds(orderedSnaps, slotsLeft);
  const selectionKey = householdPrincipal + '/' + (seasonQuote?.seasonKey || '');
  const eligibleIds = orderedSnaps.filter(row => canonChoice(row.person, row.snap)).map(row => String(row.person.memberId));
  const chargeIds = (selection?.key === selectionKey ? selection.ids : owingIds)
    .filter(id => eligibleIds.includes(id)).slice(0, slotsLeft);
  const paying = orderedSnaps.filter(row => chargeIds.includes(String(row.person.memberId)));
  const payingTotal = paying.length * canonFee;
  const householdCanonSettled = seasonQuote?.total === 0;
  const showCanonDone = Boolean(canonBanner) || householdCanonSettled;

  const stats = useMemo(() => poolDayStats(poolAccesses, today), [poolAccesses, today]);
  const seasonStats = useMemo(() => poolSeasonStats(poolAccesses, today), [poolAccesses, today]);
  const reportRows = useMemo(
    () => poolAccessReportRows(poolAccesses, {
      scope: reportSheet === 'season' ? 'season' : 'day',
      today,
    }),
    [poolAccesses, reportSheet, today],
  );
  const reportPages = Math.max(1, Math.ceil(reportRows.length / POOL_REPORT_PAGE));
  const reportPageIndex = Math.min(reportPage, reportPages - 1);
  const reportSlice = reportRows.slice(
    reportPageIndex * POOL_REPORT_PAGE,
    reportPageIndex * POOL_REPORT_PAGE + POOL_REPORT_PAGE,
  );
  const hostGuests = selected
    ? guestDayAccessesForHost(poolAccesses, selected.memberId, today)
    : [];
  const guestTariffKey = `${selected?.memberId || ''}/${guestWithPool}`;
  const currentGuestTariff = guestTariff?.key === guestTariffKey && guestTariff.settings === poolSettings ? guestTariff : null;
  const guestTariffReady = !isSupabaseConfigured || currentGuestTariff?.quote?.enabled === true;
  const guestTariffReason = currentGuestTariff?.error || currentGuestTariff?.quote?.reason || 'Verificando la tarifa aprobada del invitado…';
  const guestQuote = { ...poolGuestQuote(settings, { withPool: guestWithPool }),
    ...(isSupabaseConfigured ? { amount: guestTariffReady ? Number(currentGuestTariff.quote.amount) : 0 } : {}) };
  const openBook = selected
    ? openGuestBooklets(poolAccesses, selected.memberId, guestWithPool)[0]
    : null;
  const selectedHistory = useMemo(
    () => (selected ? memberPoolHistory(poolAccesses, selected.memberId).slice(0, 12) : []),
    [poolAccesses, selected],
  );
  const selectedDues = useMemo(() => accessDuesDebt(selected, roster, { today }).owed, [selected, roster, today]);
  const poolPayer = roster.find(person => String(person.memberId) === String(householdPrincipal));
  const mergePasses = saved => {
    const ids = new Set(saved.map(pass => pass.id));
    setPoolAccesses(current => [...saved, ...(current || []).filter(pass => !ids.has(pass.id))]);
  };
  const refreshHouseholdPasses = async () => {
    mergePasses(await listHouseholdPoolPasses(household, poolSeasonWindow(today)));
  };
  const refreshPaidPasses = async () => {
    await refreshHouseholdPasses();
    gate.retry();
    showFlash('Derechos de pileta acreditados por Mercado Pago');
  };
  // Lo que dice la base manda: el operario de pileta no puede leer las sesiones de caja y
  // deducirlo de ellas lo mostraría cerrado después de recargar.
  const dayCashOpen = typeof dayCashOpenProp === 'boolean'
    ? dayCashOpenProp
    : isPoolDayCashOpen(cashSessions, cashRegisters);

  useEffect(() => {
    if (!isSupabaseConfigured || !selected?.memberId || !eval_.alreadyIn) return undefined;
    let active = true;
    getPoolGuestTariff(guestWithPool).then(quote => {
      if (active) setGuestTariff({ key: guestTariffKey, settings: poolSettings, quote });
    }).catch(err => {
      if (active) setGuestTariff({ key: guestTariffKey, settings: poolSettings, error: err?.message || 'No se pudo verificar la tarifa del invitado.' });
    });
    return () => { active = false; };
  }, [selected?.memberId, eval_.alreadyIn, guestWithPool, guestTariffKey, poolSettings]);

  useEffect(() => {
    if (typeof onRefreshDayCash === 'function') void onRefreshDayCash();
  }, [onRefreshDayCash]);

  useEffect(() => {
    if (!selected) {
      setHousehold([]);
      return undefined;
    }
    const local = (members || []).filter((row) => {
      const self = memberNumberOf(row);
      const group = familyPrincipalOf(row);
      return self === householdPrincipal || group === householdPrincipal;
    });
    setHousehold(local.length ? local : [selected]);
    if (!householdPrincipal || !isSupabaseConfigured) return undefined;
    let cancel = false;
    listHouseholdByPrincipal(householdPrincipal).then((rows) => {
      if (cancel || !Array.isArray(rows) || !rows.length) return;
      const byNumber = new Map((members || []).map((row) => [String(row.memberId), row]));
      setHousehold(rows.map((row) => {
        const localRow = byNumber.get(String(row.memberId));
        return localRow
          ? { ...row, ...localRow, birthDate: localRow.birthDate || row.birthDate }
          : row;
      }));
    }).catch(() => {});
    return () => { cancel = true; };
  }, [householdPrincipal]);

  useEffect(() => {
    if (!isSupabaseConfigured || !household.length) return undefined;
    let active = true;
    listHouseholdPoolPasses(household, poolSeasonWindow(today)).then(saved => {
      if (active && saved.length) mergePasses(saved);
    }).catch(() => { /* El servidor vuelve a revisar todos los pases al confirmar. */ });
    return () => { active = false; };
  }, [household, today]);

  useEffect(() => {
    setCanonBanner(null);
  }, [householdPrincipal]);

  useEffect(() => {
    if (dayCashOpen || typeof onOpenDayCash !== 'function') return undefined;
    let cancelled = false;
    setOpeningCash(true);
    void onOpenDayCash()
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setOpeningCash(false);
      });
    return () => { cancelled = true; };
  }, [dayCashOpen, onOpenDayCash]);

  const openDayCash = async () => {
    if (dayCashOpen || openingCash || typeof onOpenDayCash !== 'function') return;
    setOpeningCash(true);
    setError('');
    try {
      await onOpenDayCash();
      showFlash('Caja abierta.');
    } catch (err) {
      setError(err?.message || 'No se pudo asegurar la caja.');
    } finally {
      setOpeningCash(false);
    }
  };

  const persistMember = async (next) => {
    if (typeof updateMember === 'function') {
      const saved = await updateMember(next);
      if (!saved) throw new Error('No se pudo guardar el apto médico.');
      return saved;
    }
    setMembers((prev) => prev.map((m) => (m.memberId === next.memberId ? next : m)));
    return next;
  };

  const paintHouseholdMember = (next) => {
    if (!next?.memberId) return;
    setHousehold((prev) => prev.map((row) => (
      String(row.memberId) === String(next.memberId) ? { ...row, ...next } : row
    )));
  };

  const showFlash = (msg) => {
    setFlash(msg);
    setTimeout(() => setFlash(''), 3200);
  };

  const closeSelected = () => {
    setSelection(null);
    setSelectedId(null);
    setGuestName('');
    setMedicalTickets({});
    setCanonBanner(null);
    setError('');
  };

  const medicalBase = (person) => (
    (members || []).find((row) => String(row.memberId) === String(person?.memberId))
    || person
  );

  const clearMedicalTicket = (memberId) => {
    const key = String(memberId || '');
    setMedicalTickets((curr) => ({ ...curr, [key]: '' }));
  };

  const handleUploadMedical = async (person, file) => {
    if (!person || !file) return;
    const key = String(person.memberId);
    setBusy(true);
    setError('');
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const next = attachPoolMedical(medicalBase(person), {
        fileName: file.name,
        dataUrl,
        talonario: medicalTickets[key],
        actorName,
        validityDays: settings.medicalValidityDays,
      });
      const saved = await persistMember(next);
      paintHouseholdMember(saved || next);
      clearMedicalTicket(key);
      showFlash(`Apto médico cargado · ${person.name}`);
    } catch (err) {
      setError(err?.message || 'No se pudo subir la revisación.');
    } finally {
      setBusy(false);
    }
  };

  const handleMarkMedicalTalonario = async (person) => {
    if (!person) return;
    const key = String(person.memberId);
    const ticket = String(medicalTickets[key] || '').trim();
    if (!ticket) {
      setError(`Indicá el talonario de ${person.name}.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = attachPoolMedical(medicalBase(person), {
        talonario: ticket,
        actorName,
        validityDays: settings.medicalValidityDays,
      });
      const saved = await persistMember(next);
      paintHouseholdMember(saved || next);
      clearMedicalTicket(key);
      showFlash(`Apto médico · talón ${ticket} · ${person.name}`);
    } catch (err) {
      setError(err?.message || 'No se pudo marcar la revisación.');
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadBoleto = async (member, payment) => {
    if (!member || !payment) return;
    const key = String(payment.id || payment.receiptNumber || member.memberId);
    setPdfBusyId(key);
    setError('');
    try {
      let receipt = { member, payment };
      if (isSupabaseConfigured && payment.poolReceiptJournalId) {
        const saved = await getPoolSaleReceipt({ journalId: payment.poolReceiptJournalId });
        receipt = saved.legacy ? { member, payment: poolHistoricalReceipt(payment) } : poolSaleReceiptPayment(saved, member);
      } else if (isSupabaseConfigured && payment.poolHistoryDetail) {
        receipt.payment = poolHistoricalReceipt(payment);
      }
      await downloadPaymentReceiptPdf(receipt);
    } catch (err) {
      setError(err?.message || 'No se pudo descargar el boleto.');
    } finally {
      setPdfBusyId('');
    }
  };

  const settleCanon = async (person, accesses, { amount, splits = null } = {}) => {
    const draft = canonDraftRef.current || {};
    const slice = Array.isArray(splits) ? splits.filter((row) => Number(row?.amount) > 0.009) : null;
    const method = slice?.length === 1
      ? slice[0].method
      : (slice?.length > 1 ? 'mixto' : (draft.method || payMethod));
    const { entry, accesses: next } = enableMemberPoolAccess({
      member: person,
      accesses,
      method,
      amount,
      today,
      settings,
      actorName,
      members: roster,
      requireMedical: false,
    });
    const amountDue = Number(entry.payment?.amount) || 0;
    if (amountDue <= 0) {
      return { accesses: next, charged: entry, payment: null };
    }
    const charged = await chargePoolCanon({
      entry,
      member: person,
      recordPoolCanon,
      bankId: slice?.[0]?.bankId || draft.bankId || payBankId,
      splits: method === 'mixto' ? slice : null,
    });
    const circle = verifyPoolCanonCircle({ entry, charged, method });
    if (!circle.ok) {
      throw new Error(`Derecho a pileta incompleto: ${circle.issues.join(' · ')}`);
    }
    for (const row of charged.accountEntries || []) onUpsertMemberAccountEntry?.(row);
    if (typeof setMembers === 'function' && charged.accountEntries?.length) {
      setMembers((prev) => applyPoolAccountPass(prev, charged.accountEntries));
    }
    if (typeof setEntryLogs === 'function') {
      const log = poolIngressToAccessLog(charged);
      if (log) setEntryLogs((prev) => [log, ...(prev || [])]);
    }
    const payment = {
      ...poolBoletoPayment(charged, person, today),
      cardFinancing: draft.cardFinancing || null,
      paymentPlanLabel: draft.cardFinancing?.planLabel || null,
      paymentPlanSnapshot: draft.cardFinancing?.paymentPlanSnapshot || null,
    };
    return { accesses: withChargedPoolEntry(next, entry, charged), charged, payment };
  };

  const handleChargeCanon = async (people = []) => {
    if (saleBusy.current) return;
    if (!people.length) {
      setError('Elegí al menos una persona del grupo con el derecho a pileta pendiente.');
      return;
    }
    const draft = canonDraftRef.current || {};
    if ((draft.method || payMethod) === 'mercadopago') {
      setError('Usá el QR de Mercado Pago para este medio.');
      return;
    }
    if (draft.ready === false) {
      setError(draft.blockReason || 'Completá el medio de pago.');
      return;
    }
    saleBusy.current = true;
    setBusy(true);
    setError('');
    try {
      let accesses = poolAccesses;
      const chargedRows = [];
      const queue = [];
      for (const person of people) {
        const snap = evaluatePoolAccess(person, {
          accesses,
          today,
          settings,
          members: roster,
        });
        const personQuote = quotePersonPoolSeason(person, {
          accesses,
          today,
          settings,
          members: roster,
        });
        if (!householdCanonSelectable(personQuote, {
          payBlocked: snap.payBlocked,
          duesBlocked: snap.duesBlocked,
          freeUnderAgeYears: freeUnder,
        })) continue;
        queue.push({
          person,
          amount: chosenCanonAmount(personQuote, {
            selected: true,
            fee: canonFee,
            payBlocked: snap.payBlocked,
            duesBlocked: snap.duesBlocked,
            freeUnderAgeYears: freeUnder,
          }),
        });
      }
      if (!queue.length || queue.length !== people.length || queue.length > slotsLeft) {
        throw new Error('Revisá los lugares disponibles del grupo antes de cobrar.');
      }
      const mix = (draft.method || payMethod) === 'mixto';
      let receiptTenders = draft.splits;
      let savedSale = null;
      if (isSupabaseConfigured) {
        if (!poolPayer?.id || queue.length !== people.length || !queue.length) {
          throw new Error('Actualizá la selección de beneficiarios antes de cobrar.');
        }
        const total = queue.reduce((sum, row) => sum + row.amount, 0);
        const sale = {
          payer: poolPayer.id,
          numbers: queue.map(row => String(row.person.memberId)).sort(),
          total,
          tenders: poolSeasonSaleTenders(draft, total),
          seasonEnd: seasonQuote.close,
          reviewedBalance: Number(poolPayer.outstandingBalance) || 0,
        };
        const signature = JSON.stringify(sale);
        if (saleRequest.current?.signature !== signature) {
          saleRequest.current = { signature, id: crypto.randomUUID() };
        }
        const saved = await recordPoolSeasonSale({ ...sale, requestId: saleRequest.current.id });
        savedSale = saved;
        mergePasses(saved.passes);
        receiptTenders = saved.tenders;
        for (const pass of saved.passes) {
          const person = queue.find(row => String(row.person.memberId) === String(pass.memberId)).person;
          for (const entry of buildPoolAccountEntries({ entry: pass, member: person })) onUpsertMemberAccountEntry?.(entry);
          chargedRows.push({ person, payment: poolBoletoPayment(pass, person, today) });
        }
      } else {
        const slices = mix ? allocatePoolMix(draft.splits, queue.map((row) => row.amount)) : null;
        for (let index = 0; index < queue.length; index += 1) {
          const { person, amount } = queue[index];
          const settled = await settleCanon(person, accesses, {
            amount,
            splits: slices ? slices[index] : null,
          });
          accesses = settled.accesses;
          setPoolAccesses(accesses);
          if ((Number(settled.payment?.amount) || 0) > 0) {
            chargedRows.push({ person, payment: settled.payment });
          }
        }
      }
      if (!chargedRows.length) {
        setError('Esas personas no tienen el derecho a pileta pendiente.');
        return;
      }
      const names = chargedRows.map((row) => row.person.name);
      const total = chargedRows.reduce((sum, row) => sum + (Number(row.payment.amount) || 0), 0);
      const first = chargedRows[0].payment;
      const titular = roster.find((row) => String(row.memberId) === String(householdPrincipal)) || selected;
      const combined = savedSale ? poolSaleReceiptPayment(savedSale, titular).payment : {
        id: isSupabaseConfigured ? first.id : `canon-${householdPrincipal || titular?.memberId || 'grupo'}-${today}`,
        receiptNumber: first.receiptNumber,
        amount: total,
        date: today,
        method: mix ? 'mixto' : first.method,
        methodLabel: mix ? poolMixLabel(receiptTenders) : first.methodLabel,
        paymentSplits: mix ? receiptTenders : first.paymentSplits,
        concept: `Derecho a pileta temporada · ${joinNames(names)}`,
        kind: 'pileta',
        cardFinancing: (!mix && receiptTenders?.[0]?.cardFinancing) || first.cardFinancing || draft.cardFinancing || null,
        paymentPlanLabel: first.paymentPlanLabel || draft.cardFinancing?.planLabel || null,
        paymentPlanSnapshot: first.paymentPlanSnapshot || draft.cardFinancing?.paymentPlanSnapshot || null,
      };
      setSelection(null);
      setBoletos([{ member: titular, payment: combined }]);
      setCanonBanner({ total, count: names.length, names, payment: combined, member: titular });
      try {
        await downloadPaymentReceiptPdf({ member: titular, payment: combined });
      } catch (err) {
        setError(err?.message || 'El derecho a pileta quedó cobrado. No se pudo descargar el comprobante.');
      }
      if (combined.method !== 'mercadopago') {
        void deliverPaymentReceipt({
          member: titular,
          payment: combined,
          onSendMessage,
          kind: 'pileta',
        });
      }
    } catch (err) {
      setError(err?.message || 'No se pudo cobrar el derecho a pileta.');
      if (err?.cause?.code === 'JC001') {
        try { await refreshHouseholdPasses(); } catch { /* Se conserva el motivo del rechazo. */ }
      }
    } finally {
      saleBusy.current = false;
      setBusy(false);
    }
  };

  const handleEnableMember = async (member = selected) => {
    if (!member) return;
    const snap = evaluatePoolAccess(member, { accesses: poolAccesses, today, settings, members: roster });
    if (snap.payBlocked || snap.duesBlocked) {
      setError('En mora · regularizá la cuota para pagar pileta.');
      return;
    }
    if (!snap.medical?.ok) {
      setError('Falta el apto médico para anotar el ingreso.');
      return;
    }
    setSelectedId(member.memberId);
    setBusy(true);
    setError('');
    try {
      const { entry, accesses } = recordPoolAttendance({
        member, accesses: poolAccesses, today, settings, actorName, members: roster,
      });
      setPoolAccesses(accesses);
      if (typeof setEntryLogs === 'function') {
        const log = poolIngressToAccessLog(entry);
        if (log) setEntryLogs((prev) => [log, ...(prev || [])]);
      }
      showFlash(`Ingreso anotado · ${member.name}`);
    } catch (err) {
      setError(err?.message || 'No se pudo anotar el ingreso.');
    } finally {
      setBusy(false);
    }
  };

  const handleEnableGuest = async (useBook = false) => {
    if (!selected || guestBusy.current) return;
    if (!useBook && !guestTariffReady) {
      setError(guestTariffReason);
      return;
    }
    const guestDraft = guestDraftRef.current || {};
    if (!useBook && (guestDraft.method || guestMethod) === 'mercadopago') {
      setError('Usá el QR de Mercado Pago para este medio.');
      return;
    }
    if (!useBook && guestDraft.ready === false) {
      setError(guestDraft.blockReason || 'Completá el medio de pago.');
      return;
    }
    guestBusy.current = true;
    setBusy(true);
    setError('');
    try {
      const guestDraft = guestDraftRef.current || {};
      const guestPayMethod = guestDraft.method || guestMethod;
      if (isSupabaseConfigured && !useBook) {
        if (!selected.id || typeof recordPoolGuestSale !== 'function') throw new Error('Actualizá la pantalla para cobrar al invitado.');
        const sale = { host: selected.id, guestName: guestName.trim().replace(/\s+/g, ' '), withPool: guestWithPool,
          total: guestQuote.amount, tenders: poolSeasonSaleTenders(guestDraft, guestQuote.amount) };
        const signature = JSON.stringify({ ...sale, day: today });
        if (guestRequest.current?.signature !== signature) guestRequest.current = { signature, id: crypto.randomUUID() };
        const saved = await recordPoolGuestSale({ ...sale, requestId: guestRequest.current.id });
        mergePasses(saved.passes);
        for (const pass of saved.passes) {
          for (const row of buildPoolAccountEntries({ entry: pass, member: selected })) onUpsertMemberAccountEntry?.(row);
          const log = poolIngressToAccessLog(pass);
          if (log && typeof setEntryLogs === 'function') setEntryLogs(prev => [log, ...(prev || []).filter(row => row.id !== log.id)]);
        }
        const receipt = poolSaleReceiptPayment(saved, selected);
        setGuestName('');
        setBoletos([receipt]);
        void deliverPaymentReceipt({ ...receipt, onSendMessage, kind: 'pileta' });
        showFlash(`Invitado habilitado · ${saved.passes[0].guestName}`);
        return;
      }
      const { entry, accesses } = enableGuestPoolAccess({
        host: selected,
        guestName,
        accesses: poolAccesses,
        method: guestPayMethod,
        withPool: guestWithPool,
        useBook,
        today,
        settings,
        actorName,
      });
      if (useBook || Number(entry.payment?.amount) <= 0) {
        setPoolAccesses(accesses);
        setGuestName('');
        showFlash(`Pase de chequera · ${entry.guestName}`);
        return;
      }
      const charged = await chargePoolCanon({
        entry,
        member: selected,
        recordPoolCanon,
        bankId: guestDraft.bankId || guestBankId,
        splits: guestPayMethod === 'mixto' ? guestDraft.splits : null,
      });
      const circle = verifyPoolCanonCircle({ entry, charged, method: guestPayMethod });
      if (!circle.ok) {
        throw new Error(`Derecho a pileta incompleto: ${circle.issues.join(' · ')}`);
      }
      setPoolAccesses(withChargedPoolEntry(accesses, entry, charged));
      for (const row of charged.accountEntries || []) onUpsertMemberAccountEntry?.(row);
      if (typeof setMembers === 'function' && charged.accountEntries?.length) {
        setMembers((prev) => applyPoolAccountPass(prev, charged.accountEntries));
      }
      setGuestName('');
      if (typeof setEntryLogs === 'function') {
        const log = poolIngressToAccessLog(charged);
        if (log) setEntryLogs((prev) => [log, ...(prev || [])]);
      }
      const amount = Number(charged?.payment?.amount) || 0;
      const method = charged?.payment?.method || guestMethod;
      if (amount > 0 && method !== 'mercadopago') {
        void deliverPaymentReceipt({
          member: selected,
          payment: {
            amount,
            date: charged.date || today,
            method,
            methodLabel: poolMethodLabel(method),
            receiptNumber: charged.cashMovementId || charged.journalEntryId || charged.id,
            concept: sayPoolFee(charged.payment?.concept || `Derecho a pileta invitado · ${charged.guestName || 'invitado'}`),
            kind: 'pileta',
            cardFinancing: guestDraft.cardFinancing || null,
            paymentPlanLabel: guestDraft.cardFinancing?.planLabel || null,
            paymentPlanSnapshot: guestDraft.cardFinancing?.paymentPlanSnapshot || null,
          },
          onSendMessage,
          kind: 'pileta',
        });
      }
      showFlash(`Invitado habilitado · ${charged.guestName}`);
    } catch (err) {
      setError(err?.message || 'No se pudo habilitar al invitado.');
    } finally {
      guestBusy.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="fade-in pool-tab">
      <header className="pool-hero glass-card">
        <div className="pool-hero-copy">
          <p className="pool-kicker"><Waves size={14} aria-hidden="true" /> Pileta</p>
          <h2 className="serif-font">{settings.seasonLabel}</h2>
          <div className="pool-lanes" aria-hidden="true"><i /><i /><i /><i /></div>
          <p>
            Habilitar cobra el derecho a pileta de temporada con los mismos medios y el mismo formulario que una cuota.
            Mercado Pago se acredita cuando confirma. No es la cuota social y no lleva el 10&nbsp;% de mora.
          </p>
        </div>
        <div className="pool-hero-kpis">
          <div><strong>{stats.members}</strong><span>Socios hoy</span></div>
          <div><strong>{stats.guests}</strong><span>Invitados</span></div>
          <div><strong>{formatCurrency(stats.collected)}</strong><span>Derecho cobrado</span></div>
        </div>
      </header>

      {flash ? <p className="member-action-flash" role="status">{flash}</p> : null}
      {candidate && !gate.ready && <p role="status">{gate.error
        ? <>No se pudo verificar la cuota social. <button type="button" onClick={gate.retry}>Reintentar</button></>
        : 'Verificando cuota social…'}</p>}
      {error && !selected ? <p className="conc-error" role="alert">{error}</p> : null}

      <div className="pool-layout">
        <section className="glass-card pool-panel">
          <div className="members-search-hero pool-search-hero">
            <label className="members-search-label" htmlFor="pool-search-input">
              Buscar socio de pileta
            </label>
            <div className="members-search-field">
              <Search size={22} className="members-search-icon" aria-hidden="true" />
              <input
                id="pool-search-input"
                className="members-search-input"
                placeholder="Apellido, nombre, DNI o Nº de socio…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                autoComplete="off"
                autoFocus
              />
              {query ? (
                <button
                  type="button"
                  className="members-search-clear"
                  onClick={() => {
                    setQuery('');
                    closeSelected();
                  }}
                  aria-label="Limpiar"
                >
                  <X size={16} />
                </button>
              ) : null}
            </div>
            <p className="members-search-hint">
              {query.trim()
                ? (searchHits.length
                  ? `${searchHits.length.toLocaleString('es-AR')} mejor${searchHits.length === 1 ? '' : 'es'} coincidencia${searchHits.length === 1 ? '' : 's'} · afiná con DNI o Nº`
                  : 'Sin coincidencias · probá DNI o número de socio')
                : 'Apellido y nombre, DNI o Nº de socio. Se muestran hasta 8 resultados.'}
            </p>
          </div>
          {searchHits.length > 0 && !selected && (
            <ul className="pool-search-hits">
              {searchHits.map(({ member: m, snap, dues }) => (
                <li key={m.memberId} className="pool-search-hit">
                  <button
                    type="button"
                    className={`pool-hit-open${selectedId === m.memberId ? ' is-active' : ''}`}
                    onClick={() => {
                      setSelectedId(m.memberId);
                      setError('');
                    }}
                  >
                    <strong>{m.name}</strong>
                    <span>
                      Nº {m.memberId}
                      {m.documentNumber ? ` · DNI ${m.documentNumber}` : ''}
                      {' · '}
                      {m.status === 'active' ? 'Activo' : m.status === 'inactive' ? 'Baja' : m.status}
                    </span>
                    <span className="pool-hit-flags">
                      {poolSearchFlags(snap, dues, formatCurrency).map((flag) => (
                        <em key={flag.label} className={'is-' + flag.tone}>
                          {flag.label}
                        </em>
                      ))}
                    </span>
                  </button>
                  {snap.alreadyIn ? (
                    <span className="pool-hit-ready">Hoy</span>
                  ) : dues != null && snap.payBlocked ? (
                    <span className="pool-hit-mora">Mora</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary pool-hit-enable"
                      onClick={() => {
                        setSelectedId(m.memberId);
                        setError('');
                      }}
                    >
                      <UserCheck size={15} /> {dues != null && snap.canPayCanon ? 'Cobrar' : 'Ficha'}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}

          {!selected && searchHits.length === 0 ? (
            <p className="ops-muted" style={{ marginTop: '1rem' }}>
              Buscá un socio por nombre, DNI o número para ver si pagó pileta, la cuota y el apto médico.
            </p>
          ) : null}

          <ModalDialog
            open={Boolean(selected)}
            onClose={closeSelected}
            labelledBy="pool-member-title"
            overlayClassName="modal-overlay pool-member-overlay"
            contentClassName="modal-content glass-panel pool-member-modal"
          >
            {selected ? (
            <div className="pool-selected">
              <header>
                <div>
                  <h4 id="pool-member-title" className="serif-font">{selected.name}</h4>
                  <p>Nº {selected.memberId} · {selected.documentNumber ? `DNI ${selected.documentNumber}` : 'Sin DNI'}</p>
                </div>
                <div className="pool-selected-actions">
                  {eval_.alreadyIn ? (
                    <span className="pool-badge pool-badge--ok"><CheckCircle2 size={14} /> En pileta hoy</span>
                  ) : (
                    <span className="pool-badge"><UserCheck size={14} /> Seleccionado</span>
                  )}
                  <button type="button" className="btn btn-secondary btn-sm" onClick={closeSelected} aria-label="Cerrar ficha">
                    <X size={14} aria-hidden /> Cerrar
                  </button>
                </div>
              </header>
              {error ? <p className="conc-error" role="alert">{error}</p> : null}
              {flash ? <p className="member-action-flash" role="status">{flash}</p> : null}

              {orderedSnaps.length > 0 ? (
                <section className="pool-household" aria-label="Grupo familiar">
                  <h4>Grupo familiar</h4>
                  <p className="pool-household-cap">
                    {seasonQuote?.paidCount || 0} abonados · {paying.length} seleccionados · máximo {canonCap}
                    {slotsLeft > 0 && paying.length === slotsLeft && eligibleIds.length > paying.length
                      ? ' · Desmarcá uno para elegir a otro.' : ''}
                  </p>
                  <ul className="pool-household-list">
                    {orderedSnaps.map(({ person, snap }) => {
                      const id = String(person.memberId);
                      const checked = chargeIds.includes(id);
                      const selectable = canonChoice(person, snap);
                      const paid = snap.seasonPaid;
                      const marked = checked || paid;
                      const full = chargeIds.length >= slotsLeft;
                      const priceLabel = paid
                        ? 'Abonado'
                        : selectable
                          ? formatCurrency(canonFee)
                          : (snap.payBlocked || snap.duesBlocked
                            ? (snap.duesGate?.reason || 'En mora')
                            : (snap.seasonReason || 'Sin cargo'));
                      return (
                        <li key={id} className={[id === String(selected.memberId) ? 'is-on' : '', marked ? 'is-marked' : ''].filter(Boolean).join(' ')}>
                          <label className="pool-canon-pick">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy || !selectable || (full && !checked)}
                              onChange={() => setSelection(curr => {
                                const ids = curr?.key === selectionKey ? curr.ids.filter(key => eligibleIds.includes(key)).slice(0, slotsLeft) : chargeIds;
                                return { key: selectionKey, ids: toggleHouseholdCanonSelection(ids, id, slotsLeft) };
                              })}
                              aria-label={`Cobrar derecho a pileta de ${person.name}`}
                            />
                            <span><strong>{person.name}</strong><small>Nº {person.memberId}</small></span>
                          </label>
                          <button type="button" aria-label={`Ver ficha de ${person.name}`} onClick={() => {
                            setSelectedId(person.memberId);
                            setError('');
                          }}>Ver ficha</button>
                          <em>
                            {marked ? <CheckCircle2 size={16} aria-hidden /> : null}
                            {priceLabel}
                          </em>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}

              <div className="pool-checklist">
                <div className={`pool-check ${selected.status === 'active' ? 'is-ok' : 'is-bad'}`}>
                  <strong>Estado del socio</strong>
                  <span>{selected.status === 'active' ? 'Cuenta habilitada' : `Estado: ${selected.status}`}</span>
                </div>
                {isSupabaseConfigured && (eval_.duesBlocked || eval_.payBlocked) &&
                  <button type="button" className="btn btn-secondary" onClick={gate.retry}>Volver a verificar cuota social</button>}
                <div className={`pool-check ${selectedDues > 0 ? 'is-bad' : 'is-ok'}`}>
                  <strong>Cuota social</strong>
                  <span>
                    {selectedDues > 0
                      ? `Cuota social pendiente · ${formatCurrency(selectedDues)}`
                      : 'Cuota social al día'}
                  </span>
                </div>
                <div className={`pool-check ${(orderedSnaps.length ? orderedSnaps : [{ snap: eval_ }]).every((row) => row.snap.medical?.ok) ? 'is-ok' : 'is-bad'}`}>
                  <strong>Apto médico</strong>
                  <ul className="pool-medical-people">
                    {(orderedSnaps.length ? orderedSnaps : [{ person: selected, snap: eval_ }]).map(({ person, snap }) => {
                      const key = String(person.memberId);
                      const ticket = medicalTickets[key] || '';
                      const medical = snap.medical;
                      return (
                        <li key={key} className={medical?.ok ? 'is-ok' : 'is-bad'}>
                          <strong>{person.name}</strong>
                          <span>Nº {person.memberId}</span>
                          <span>
                            {medical?.label || 'Sin revisación médica'}
                            {medical?.expiresAt ? ` · vence ${medical.expiresAt}` : ''}
                          </span>
                          {medical?.ok ? (
                            <span className="pool-file-hint">
                              <FileHeart size={13} />{' '}
                              {medical.doc?.talonario
                                ? `Talón ${medical.doc.talonario}`
                                : (medical.doc?.fileName || 'Documento cargado')}
                            </span>
                          ) : (
                            <div className="pool-medical-actions">
                              <div className="pool-talonario-row">
                                <input
                                  className="form-input"
                                  type="text"
                                  inputMode="numeric"
                                  autoComplete="off"
                                  placeholder="Nº talonario"
                                  value={ticket}
                                  disabled={busy}
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    setMedicalTickets((curr) => ({ ...curr, [key]: value }));
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleMarkMedicalTalonario(person);
                                    }
                                  }}
                                  aria-label={`Talonario de ${person.name}`}
                                />
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={busy || !ticket.trim()}
                                  onClick={() => void handleMarkMedicalTalonario(person)}
                                >
                                  Marcar
                                </button>
                              </div>
                              <label className="pool-upload">
                                <Upload size={14} />
                                Subir archivo
                                <input
                                  type="file"
                                  accept="image/*,.pdf,application/pdf"
                                  hidden
                                  disabled={busy}
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) void handleUploadMedical(person, file);
                                  }}
                                />
                              </label>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
                <div className={`pool-check ${eval_.seasonAmountDue === 0 || eval_.paidToday ? 'is-ok' : 'is-bad'}`}>
                  <strong>Derecho a pileta</strong>
                  <span>
                    {eval_.seasonPaid || eval_.paidToday
                      ? `Abonado${eval_.seasonReason ? ` · ${eval_.seasonReason}` : ''}`
                      : (eval_.seasonAmountDue === 0 ? eval_.seasonReason : `Pendiente · ${formatCurrency(eval_.seasonAmountDue ?? settings.memberSeasonFee)}`)}
                    {eval_.alreadyIn ? ' · ya ingresó hoy' : ''}
                  </span>
                </div>
              </div>

              {showCanonDone ? (
                <div className="pool-canon-banner" role="status">
                  <CheckCircle2 size={72} strokeWidth={2.25} aria-hidden />
                  <p>{canonBanner ? 'DERECHO A PILETA COBRADO' : 'Derecho a pileta cubierto'}</p>
                  {canonBanner?.total ? <span>{formatCurrency(canonBanner.total)}</span> : null}
                  {canonBanner?.payment ? (
                    <button
                      type="button"
                      className="btn pool-canon-download"
                      disabled={pdfBusyId === String(canonBanner.payment.id)}
                      onClick={() => { void handleDownloadBoleto(canonBanner.member, canonBanner.payment); }}
                    >
                      <Download size={16} /> Descargar comprobante
                    </button>
                  ) : null}
                </div>
              ) : null}

              {eval_.payBlocked && !eval_.alreadyIn ? (
                <>
                  <p className="pool-mora-lock" role="status">
                    <AlertTriangle size={16} aria-hidden />
                    Para pagar pileta hay que regularizar la cuota social del titular.
                  </p>
                  {poolPayer && isOperationalMember(selected) && canonFee > 0 && slotsLeft !== 0 && householdCanonSelectable(
                    quoteById.get(String(selected.memberId)), {freeUnderAgeYears:freeUnder},
                  ) && <PoolDeskCheckout key={selected.memberId} payer={poolPayer} requireSocial
                    poolNumbers={[String(selected.memberId)]} poolAmount={canonFee}
                    onApproved={refreshPaidPasses} disabled={busy} />}
                </>
              ) : !eval_.alreadyIn || paying.length > 0 ? (
                <div className="pool-pay">
                  {paying.length > 0 ? (
                    <>
                      <CollectMethodForm
                        seasonSale={isSupabaseConfigured}
                        amount={payingTotal}
                        formatCurrency={formatCurrency}
                        disabled={busy}
                        paymentPlans={paymentPlans}
                        ariaLabel="Método de pago del derecho a pileta"
                        onDraft={(draft) => {
                          canonDraftRef.current = draft;
                          setPayMethod(draft.method);
                          setCanonReady(draft.ready !== false);
                          setCanonNeedsCash(
                            draft.method === 'efectivo'
                            || draft.method === 'a_cuenta'
                            || (draft.splits || []).some((row) => row.method === 'efectivo'),
                          );
                          if (draft.bankId) setPayBankId(draft.bankId);
                        }}
                        mercadoPago={payMethod === 'mercadopago' ? (
                        <PoolDeskCheckout
                          key={householdPrincipal}
                          payer={poolPayer}
                          poolNumbers={paying.map(row => String(row.person.memberId))}
                          poolAmount={payingTotal}
                          disabled={busy || paying.length === 0}
                          onApproved={refreshPaidPasses}
                        />
                      ) : null}
                      />
                      {payMethod === 'mercadopago' ? null : (
                        <button
                          type="button"
                          className="btn btn-primary pool-enable-btn"
                          disabled={
                            busy
                            || !canonReady
                            || (canonNeedsCash && !dayCashOpen)
                            || paying.length === 0
                          }
                          onClick={() => { void handleChargeCanon(paying.map((row) => row.person)); }}
                        >
                          <UserCheck size={16} />
                          {' '}
                          Cobrar
                          {paying.length > 1 ? ` ${paying.length}` : ''}
                          {' · '}
                          {formatCurrency(payingTotal)}
                        </button>
                      )}
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary pool-enable-btn"
                      disabled={busy || !eval_.canEnable || eval_.seasonAmountDue > 0}
                      onClick={() => handleEnableMember(selected)}
                    >
                      <UserCheck size={16} /> Habilitar ingreso
                    </button>
                  )}
                  {eval_.blockers.filter((line) => line !== eval_.medical?.label).length > 0 ? (
                    <ul className="pool-blockers">
                      {eval_.blockers.filter((line) => line !== eval_.medical?.label).map((b) => (
                        <li key={b}><AlertTriangle size={13} /> {b}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : eval_.alreadyIn ? (
                <div className="pool-guests">
                  <h4><UserPlus size={15} /> Invitados en temporada</h4>
                  <p className="ops-muted">
                    Hasta {settings.maxGuestsPerMember} por día.
                    {guestTariffReady && <> {guestQuote.label}: {formatCurrency(guestQuote.amount)}.</>}
                  </p>
                  {!guestTariffReady && <p role="status">{guestTariffReason}</p>}
                  <div className="pool-guest-modes" style={{ display: 'flex', gap: '0.4rem', margin: '0.55rem 0' }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${guestWithPool ? 'btn-primary' : 'btn-secondary'}`}
                      disabled={busy}
                      onClick={() => setGuestWithPool(true)}
                    >
                      Con pileta
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${guestWithPool ? 'btn-secondary' : 'btn-primary'}`}
                      disabled={busy}
                      onClick={() => setGuestWithPool(false)}
                    >
                      Sin pileta
                    </button>
                  </div>
                  {hostGuests.length > 0 ? (
                    <ul className="pool-guest-list">
                      {hostGuests.map((g) => (
                        <li key={g.id}>
                          <span>{g.guestName}</span>
                          <span>{formatCurrency(g.payment?.amount || 0)} · {g.payment?.method}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ops-muted">Sin invitados aún.</p>
                  )}
                  <div className="form-group" style={{ marginTop: '0.65rem', marginBottom: 0 }}>
                    <label className="form-label">Nombre del invitado</label>
                    <input
                      className="form-input"
                      value={guestName}
                      onChange={(e) => setGuestName(e.target.value)}
                      placeholder="Apellido y nombre"
                    />
                  </div>
                  <CollectMethodForm
                    seasonSale
                    amount={guestQuote.amount}
                    formatCurrency={formatCurrency}
                    disabled={busy || !guestTariffReady}
                    paymentPlans={paymentPlans}
                    ariaLabel="Método de pago del invitado"
                    onDraft={(draft) => {
                      guestDraftRef.current = draft;
                      setGuestMethod(draft.method);
                      setGuestReady(draft.ready !== false);
                      setGuestNeedsCash(
                        draft.method === 'efectivo'
                        || draft.method === 'a_cuenta'
                        || (draft.splits || []).some((row) => row.method === 'efectivo'),
                      );
                      if (draft.bankId) setGuestBankId(draft.bankId);
                    }}
                    mercadoPago={guestMethod === 'mercadopago' ? (guestWithPool ? (
                    <MercadoPagoCheckout
                      kind="pool"
                      mode="qr"
                      amount={guestQuote.amount}
                      memberNumber={selected.memberId}
                      guestName={guestName}
                      concept={`${guestQuote.label} · ${guestName || 'invitado'}`}
                      disabled={busy || !guestTariffReady || !guestName.trim() || hostGuests.length >= settings.maxGuestsPerMember}
                      onApproved={async () => {
                        const rows = await listPoolAccesses();
                        setPoolAccesses(rows);
                        setGuestName('');
                        showFlash('Invitado pago por Mercado Pago');
                      }}
                    />
                  ) : <p role="status">Mercado Pago no está disponible para invitados sin pileta. Elegí otro medio de pago.</p>) : null}
                  />
                  {guestMethod === 'mercadopago' ? null : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy || !guestTariffReady || !guestReady || (guestNeedsCash && !dayCashOpen) || !guestName.trim() || hostGuests.length >= settings.maxGuestsPerMember}
                        onClick={() => handleEnableGuest(false)}
                        style={{ width: '100%', marginTop: '0.65rem' }}
                      >
                        <UserPlus size={16} /> Sumar invitado{guestTariffReady ? ` · ${formatCurrency(guestQuote.amount)}` : ''}
                      </button>
                    </>
                  )}
                      {openBook ? (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy || !guestName.trim() || hostGuests.length >= settings.maxGuestsPerMember}
                          onClick={() => handleEnableGuest(true)}
                          style={{ width: '100%', marginTop: '0.4rem' }}
                        >
                          Usar chequera · quedan {openBook.payment?.passesOpen}
                        </button>
                      ) : null}
                </div>
              ) : null}

              {showCanonDone ? null : (
                <PoolBoletos
                  rows={boletos.filter((row) => (
                    String(row.member.memberId) === String(selected.memberId)
                    || chargeIds.includes(String(row.member.memberId))
                  ))}
                  busyId={pdfBusyId}
                  onDownload={handleDownloadBoleto}
                />
              )}

              {selectedHistory.length > 0 ? (
                <section className="pool-history">
                  <h4>Historial de pileta</h4>
                  <ul>
                    {selectedHistory.map((row) => (
                      <li key={row.id}>
                        <strong>
                          {row.kind === 'guest' ? `Invitado ${row.guestName}` : 'Socio'}
                          {row.status === 'revoked' ? ' · revocado' : ''}
                        </strong>
                        {(Number(row.payment?.amount) || 0) > 0 ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm pool-boleto-btn"
                            disabled={pdfBusyId === String(row.journalEntryId || row.cashMovementId || row.id)}
                            onClick={() => { void handleDownloadBoleto(selected, poolBoletoPayment(row, selected, today)); }}
                          >
                            <Download size={13} /> Boleto
                          </button>
                        ) : null}
                        <span>
                          {row.date}
                          {' · '}
                          {row.payment?.method === 'asistencia'
                            ? 'Asistió'
                            : `${row.payment?.amount != null ? formatCurrency(row.payment.amount) : 's/importe'} · ${row.payment?.method === 'mercadopago' ? 'Mercado Pago' : (row.payment?.method || '—')}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </div>
            ) : null}
          </ModalDialog>
        </section>
      </div>

      <section className="glass-card pool-panel pool-stats-panel">
        <h3><ClipboardList size={16} aria-hidden="true" /> Resumen</h3>
        <p className="pool-stats-note">
          {seasonStats.live ? 'Temporada en curso' : 'Última temporada'}
          {': '}
          {seasonStats.open}
          {' → '}
          {seasonStats.close}
          . Mismos números que el día y el cobro de pileta; no es la cuota social.
        </p>
        <div className="pool-kpi-grid">
          <article><span>Socios hoy</span><strong>{seasonStats.dayMembers}</strong></article>
          <article><span>Invitados hoy</span><strong>{seasonStats.dayGuests}</strong></article>
          <article><span>Derecho hoy</span><strong>{formatCurrency(seasonStats.dayCollected)}</strong></article>
          <article><span>Socios temporada</span><strong>{seasonStats.seasonMembers}</strong></article>
          <article><span>Invitados temporada</span><strong>{seasonStats.seasonGuests}</strong></article>
          <article><span>Ingresos temporada</span><strong>{seasonStats.seasonEntries}</strong></article>
          <article><span>Derecho temporada</span><strong>{formatCurrency(seasonStats.seasonCollected)}</strong></article>
          <article><span>Revocados</span><strong>{seasonStats.revoked}</strong></article>
        </div>
        <div className="pool-sheets" role="tablist" aria-label="Hojas de pileta">
          <button
            type="button"
            role="tab"
            aria-selected={reportSheet === 'day'}
            className={reportSheet === 'day' ? 'is-on' : ''}
            onClick={() => { setReportSheet('day'); setReportPage(0); }}
          >
            Hoy
            <b>{stats.total}</b>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={reportSheet === 'season'}
            className={reportSheet === 'season' ? 'is-on' : ''}
            onClick={() => { setReportSheet('season'); setReportPage(0); }}
          >
            Temporada
            <b>{seasonStats.seasonEntries}</b>
          </button>
        </div>
        <div className="table-container">
          <table className="admin-table pool-account-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Quién</th>
                <th>Tipo</th>
                <th>Anfitrión</th>
                <th>Importe</th>
                <th>Medio</th>
                <th>Estado</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {reportSlice.map((row) => (
                <tr key={row.id}>
                  <td>{row.date}</td>
                  <td>
                    <strong>{row.who}</strong>
                    {row.memberId && row.kind === 'Socio' ? (
                      <span className="muted"> Nº {row.memberId}</span>
                    ) : null}
                  </td>
                  <td>{row.kind}</td>
                  <td>{row.host}</td>
                  <td>{row.amount > 0 ? formatCurrency(row.amount) : '—'}</td>
                  <td>{row.method}</td>
                  <td>{row.status}</td>
                  <td>
                    {row.status === 'Activo' && reportSheet === 'day' ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        title="Revocar"
                        onClick={() => setPoolAccesses(revokePoolAccess(poolAccesses, row.id))}
                      >
                        <Trash2 size={13} />
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!reportSlice.length ? (
                <tr>
                  <td colSpan={8} className="muted">
                    {reportSheet === 'day'
                      ? 'Todavía no hay ingresos de hoy.'
                      : 'Sin ingresos en esta temporada.'}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        {reportRows.length > POOL_REPORT_PAGE ? (
          <div className="gate-income-pager" aria-live="polite">
            <span className="gate-income-pager-meta">
              {reportPageIndex * POOL_REPORT_PAGE + 1}
              –
              {Math.min(reportRows.length, (reportPageIndex + 1) * POOL_REPORT_PAGE)}
              {' de '}
              {reportRows.length}
            </span>
            <div className="gate-income-pager-controls">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={reportPageIndex <= 0}
                aria-label="Página anterior"
                onClick={() => setReportPage(reportPageIndex - 1)}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
              <span className="gate-income-pager-page">
                {reportPageIndex + 1}
                {' / '}
                {reportPages}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={reportPageIndex >= reportPages - 1}
                aria-label="Página siguiente"
                onClick={() => setReportPage(reportPageIndex + 1)}
              >
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
