import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft, CheckCircle2, AlertCircle, Camera, CameraOff, History, CalendarRange, LogOut, X,
} from 'lucide-react';
import { parseCredentialQRPayload } from '../domain/credentials/qr';
import {
  parseCredentialBarcodePayload,
  resolveAccessScanPayload,
  sanitizeBarcodeScan,
} from '../domain/credentials/barcode';
import { createCredentialVerifier } from '../domain/credentials/credentialCheck';
import { parseGuestPassPayload, isGuestPassValid } from '../domain/credentials/guestPass';
import {
  accessLogsForClubDay,
  buildAccessLogEntry,
  GATE_HISTORY_PAGE,
  recentEntryFor,
  recentEntryLabel,
  tierToGroup,
} from '../domain/credentials/accessLog';
import { todayISODateAR } from '../lib/arDate';
import { mergePoolSearchHits, mergePoolSettings } from '../domain/pool/poolAccess';
import { buildGateMemberIndex, memberByCredentialCode, queryGateMemberIndex } from '../domain/credentials/gateSearch';
import '../styles/accessGate.css';
import { clubEntryGate } from '../domain/pool/seasonDuesGate';
import { memberNumberOf } from '../domain/members/households';
import DeniedGateHistory from '../components/DeniedGateHistory';
import { hydrateGateMember } from '../data/gateStanding';
import { isOperationalMember } from '../domain/members/operationalVisibility';
import ColoniaGateDocument from '../components/ColoniaGateDocument';
import { shouldMarkColoniaFromGate, coloniaGateStatus } from '../domain/colonia/coloniaGateAttendance';
import { isActiveReservation, reservationDay } from '../domain/reservations/memberBookings';
import {
  getGuestPassById,
  getMemberByDocument,
  getMemberByNumber,
  coloniaMarkPresentFromGate,
  verifyMemberCredential,
} from '../data/repos';
import { isSupabaseConfigured } from '../lib/supabase';
import { useMemberDirectorySearch } from '../hooks/useMemberDirectorySearch';
import { useWakeLock } from '../hooks/useWakeLock';
import { useOptionalAuth } from '../context/AuthContext';
import QrLiveScanner from '../components/QrLiveScanner';
import { loadWasmReader } from '../lib/qrWasm';

function reservationStatusLabel(status) {
  const s = String(status || 'confirmed').toLowerCase();
  if (s === 'pending') return 'Pendiente';
  if (s === 'approved' || s === 'confirmed') return 'OK';
  return s || 'OK';
}

/** Evita re-leer la misma credencial seguida. El cartel no se apaga solo: lo cierra el operador. */
const COOLDOWN_MS = 2200;

let sharedAudioCtx = null;

/** Un solo AudioContext para todo el turno: crear uno por lectura los acumulaba hasta que el navegador dejaba de sonar. */
function audioContext() {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') sharedAudioCtx = new Ctx();
  if (sharedAudioCtx.state === 'suspended') void sharedAudioCtx.resume();
  return sharedAudioCtx;
}

function playBeep(success) {
  try {
    navigator.vibrate?.(success ? 40 : [60, 40, 60]);
  } catch {
    /* sin vibración */
  }
  try {
    const audioCtx = audioContext();
    if (!audioCtx) return;
    if (success) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, audioCtx.currentTime);
      gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.005, audioCtx.currentTime + 0.18);
      osc.start(audioCtx.currentTime);
      osc.stop(audioCtx.currentTime + 0.18);
    } else {
      const buzz = (delay) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(140, audioCtx.currentTime + delay);
        gain.gain.setValueAtTime(0.12, audioCtx.currentTime + delay);
        gain.gain.exponentialRampToValueAtTime(0.005, audioCtx.currentTime + delay + 0.22);
        osc.start(audioCtx.currentTime + delay);
        osc.stop(audioCtx.currentTime + delay + 0.22);
      };
      buzz(0);
      buzz(0.24);
    }
  } catch {
    /* ignore */
  }
}

/**
 * Página de acceso / molinete — responsive (móvil, tablet y escritorio).
 * Lee el QR de la tarjeta virtual del socio.
 */
export default function AccessControlView(props) {
  const auth = useOptionalAuth();
  const checkSession = auth?.checkGateSession;
  const operatorId = auth?.user?.id;
  useEffect(() => { if (operatorId) void checkSession?.(); }, [operatorId, checkSession]);

  const issue = auth?.gateSessionIssue;
  if (issue) {
    const checking = issue === 'checking';
    const loginNeeded = issue === 'login' || issue === 'changed';
    return (
      <section className="access-gate">
        <div className="access-panel" role="status">
          <h2>Lecturas en pausa</h2>
          <p>{checking ? 'Verificando la sesión de Portería…' : loginNeeded
            ? 'Volvé a iniciar sesión con tu cuenta de Portería y repetí la lectura.'
            : 'No se pudo comprobar la sesión de Portería. Revisá la conexión y volvé a intentar.'}</p>
          {!checking && <button type="button" className="btn btn-primary"
            onClick={() => { if (loginNeeded) void auth.logout(); else void checkSession(); }}>
            {loginNeeded ? 'Volver a iniciar sesión' : 'Reintentar conexión'}
          </button>}
        </div>
      </section>
    );
  }
  return <GateReader key={operatorId} {...props} checkSession={checkSession} />;
}

function GateReader({
  checkSession,
  members = [],
  entryLogs = [],
  setEntryLogs,
  formatCurrency,
  guestPasses = [],
  poolSettings,
  reservations = [],
  operatorName = '',
}) {
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const porterOnly = auth?.role === 'gate_operator';
  const cooldownTimerRef = useRef(null);
  const lastPayloadRef = useRef({ raw: '', at: 0 });
  const lastAdmitRef = useRef({ id: '', at: 0 });
  const [cameraOn, setCameraOn] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [result, setResult] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [manualHint, setManualHint] = useState('');
  const [cameraLive, setCameraLive] = useState(false);
  const [scannerGen, setScannerGen] = useState(0);
  const [clubDay, setClubDay] = useState(() => todayISODateAR());
  const [historyShown, setHistoryShown] = useState(GATE_HISTORY_PAGE);
  const manualRef = useRef(null);
  const poolCfg = mergePoolSettings(poolSettings);

  // Antes apagaba el cartel solo. Ahora solo deja pasar otra lectura: el operador cierra a mano.
  const beginCooldown = useCallback(() => {
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
  }, []);

  const dismissResult = useCallback(() => {
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current);
      cooldownTimerRef.current = null;
    }
    setResult(null);
    lastPayloadRef.current = { raw: '', at: 0 };
  }, []);

  const [verifier] = useState(() => createCredentialVerifier({
    verifyRemote: verifyMemberCredential,
    fetchMember: getMemberByNumber,
  }));

  // La pantalla de la tablet no se duerme mientras el molinete está abierto.
  useWakeLock(true);

  const stopCamera = useCallback(() => {
    setCameraOn(false);
    setCameraLive(false);
    setCameraError('');
  }, []);

  const canRead = useCallback(async () => {
    const ready = checkSession ? await checkSession() : true;
    return ready && active.current;
  }, [checkSession]);

  // Si el servidor rechaza el token durante una lectura, el socio se vuelve a leer
  // desde cero después de la recuperación. No se repite un ingreso automáticamente.
  const renewAfterUnauthorized = useCallback(async () => {
    if (!active.current) return;
    stopCamera();
    setResult({ status: 'denied', tone: 'warn', title: 'VERIFICANDO SESIÓN',
      detail: 'Esperá antes de repetir la lectura.' });
    const ready = await checkSession?.(true);
    if (ready && active.current) {
      lastPayloadRef.current = { raw: '', at: 0 };
      setResult({ status: 'denied', tone: 'warn', title: 'SESIÓN RECUPERADA',
        detail: 'Volvé a leer la credencial para comprobar el ingreso.' });
    }
  }, [checkSession, stopCamera]);

  const coloniaGuestNumbers = useMemo(() => {
    const numbers = new Set();
    for (const row of members) {
      if (!shouldMarkColoniaFromGate(row, null)) continue;
      const number = memberNumberOf(row);
      if (number) numbers.add(String(number));
    }
    return numbers;
  }, [members]);

  const recordLog = useCallback(fields => {
    if (!active.current) return;
    const log = buildAccessLogEntry(fields);
    setEntryLogs(prev => [log, ...(prev || [])]);
  }, [setEntryLogs]);

  /** Lectura que no se pudo resolver por falta de conexión: no es un rechazo, y se anota aparte. */
  const showUnverified = useCallback((who, detail, notes, memberId = null) => {
    setResult({
      status: 'denied',
      tone: 'warn',
      title: 'NO SE PUDO VERIFICAR',
      detail,
      memberName: null,
    });
    playBeep(false);
    recordLog({
      memberName: who,
      memberId,
      role: '—',
      group: '—',
      activity: 'Sin verificar',
      status: 'denied',
      notes,
      operator: operatorName,
    });
    beginCooldown(4000);
  }, [recordLog, beginCooldown, operatorName]);

  const admitMember = useCallback(async (seed, { via = 'manual' } = {}) => {
    if (!seed || !active.current || (via === 'manual' && !await canRead())) return;
    let snapshot;
    try {
      snapshot = await hydrateGateMember(seed, members);
    } catch (error) {
      if (!active.current) return;
      if (error?.status === 401) { await renewAfterUnauthorized(); return; }
      showUnverified(seed.name || 'Socio', 'No se pudo consultar el estado actual del socio o de su titular. Reintentá la lectura.',
        'Ficha o titular sin verificar', seed.memberId);
      return;
    }
    if (!active.current) return;
    const { member, gateMembers } = snapshot;
    if (!member) {
      showUnverified(seed.name || 'Socio', 'La ficha ya no está disponible. Verificá la identidad en Administración.',
        'Ficha no disponible al comprobar el ingreso', seed.memberId);
      return;
    }
    // La misma ficha dos veces en un instante (doble toque, doble lectura) cuenta una sola vez.
    const nowMs = Date.now();
    if (lastAdmitRef.current.id === member.memberId && nowMs - lastAdmitRef.current.at < 1500) return;
    lastAdmitRef.current = { id: member.memberId, at: nowMs };

    const isSuspended = !isOperationalMember(member);
    const entry = clubEntryGate(member, { today: todayISODateAR(), settings: poolCfg, members: gateMembers });
    const { holder, owed, hasDebt, currentMonthOnly } = entry;
    const isAllowed = !isSuspended && !entry.blocked;
    const status = isAllowed ? 'granted' : 'denied';
    const debtNote = holder && holder !== member ? 'Deuda del titular' : 'Deuda';
    const viaNote = via === 'barcode'
      ? 'Código de barras'
      : via === 'qr'
        ? 'QR'
        : 'Búsqueda manual';
    const standingNote = currentMonthOnly
      ? `Mes en curso pendiente${owed > 0.01 ? ` (${formatCurrency(owed)})` : ''} · puede pasar`
      : 'Al día';
    let coloniaNote = '';
    if (isAllowed && isSupabaseConfigured && shouldMarkColoniaFromGate(member, coloniaGuestNumbers,holder)) {
      try {
        const mark = await coloniaMarkPresentFromGate({
          memberUuid: member.id || null,
          memberNumber: member.memberId || '',
          documentNumber: member.documentNumber || '',
          day: clubDay,
          operatorName,
        });
        if (mark?.marked) coloniaNote = 'Colonia · Presente registrado';
        else if (mark && mark.reason !== 'not_found') coloniaNote = coloniaGateStatus(mark);
      } catch {
        coloniaNote = 'Asistencia de Colonia pendiente de verificar por DNI.';
      }
    }
    if (!active.current) return;
    const notes = isSuspended
      ? (member.status === 'suspended' ? 'Cuenta suspendida' : 'Socio no operativo')
      : entry.blocked
        ? `${debtNote} ${formatCurrency(owed)}. ${entry.reason}`
        : `Acceso aprobado · ${standingNote} · ${viaNote}`;

    // Misma credencial dos veces en poco rato: un QR prestado o mandado por WhatsApp se nota así.
    // Solo avisa; quien decide es el portero (puede haber salido y vuelto).
    const repeat = isAllowed ? recentEntryFor(entryLogs, member.memberId) : null;
    const warning = repeat ? recentEntryLabel(repeat) : '';

    setResult({
      status,
      title: isAllowed
        ? 'ACCESO AUTORIZADO'
        : (isSuspended ? 'ACCESO DENEGADO' : (entry.title || 'ACCESO DENEGADO')),
      detail: isAllowed
        ? `${member.name} · ${member.tier?.toUpperCase() || 'SOCIO'} · ${standingNote}${coloniaNote ? ` · ${coloniaNote}` : ''}`
        : `${member.name} · ${notes}`,
      warning,
      memberName: member.name,
      photo: member.photo,
    });
    playBeep(isAllowed);
    recordLog({
      memberName: member.name,
      memberId: member.memberId,
      memberDbId: member.id || null,
      role: tierToGroup(member.tier),
      group: tierToGroup(member.tier),
      activity: isSuspended
        ? 'Acceso denegado'
        : hasDebt
          ? 'Acceso denegado · deuda'
          : entry.blocked
            ? 'Acceso denegado · mora'
            : 'Ingreso sede',
      status,
      notes: warning ? `${notes} · ${warning}` : notes,
      operator: operatorName,
    });
    setManualCode('');
    setManualHint('');
    beginCooldown(warning ? COOLDOWN_MS + 1200 : COOLDOWN_MS);
  }, [formatCurrency, recordLog, beginCooldown, clubDay, poolCfg, members, entryLogs, operatorName, coloniaGuestNumbers, showUnverified, canRead, renewAfterUnauthorized]);

  const processPayload = useCallback(async (raw, { allowUnsignedNumber = false } = {}) => {
    const text = String(raw || '');
    // La misma credencial todavía frente a la cámara no se procesa de nuevo; una distinta sí, al instante.
    const nowMs = Date.now();
    if (lastPayloadRef.current.raw === text && nowMs - lastPayloadRef.current.at < COOLDOWN_MS) return;
    lastPayloadRef.current = { raw: text, at: nowMs };

    if (!await canRead()) return;
    const guestParsed = parseGuestPassPayload(text);
    if (guestParsed) {
      let pass;
      let host;
      let gateMembers = members;
      const day = todayISODateAR();
      try {
        pass = isSupabaseConfigured ? await getGuestPassById(guestParsed.id) : guestPasses.find(p => p.id === guestParsed.id);
        if (pass && String(pass.hostMemberId) === String(guestParsed.hostMemberId) && isGuestPassValid(pass, { today: day, parsed: guestParsed })) {
          const current = await hydrateGateMember({ memberId: pass.hostMemberId }, members);
          host = current.member;
          gateMembers = current.gateMembers;
        }
      } catch (error) {
        if (!active.current) return;
        if (error?.status === 401) { await renewAfterUnauthorized(); return; }
        showUnverified('Invitado', 'No se pudo verificar el pase o la cuenta de su anfitrión. Reintentá la lectura.',
          'Pase o anfitrión sin verificar', guestParsed.hostMemberId);
        return;
      }
      if (!active.current) return;
      const hostEntry = host ? clubEntryGate(host, { today: day, settings: poolCfg, members: gateMembers }) : null;
      const hostBlocked = Boolean(hostEntry?.blocked);
      const valid = Boolean(isOperationalMember(host) && !hostBlocked);
      const guestReason = hostBlocked ? `Anfitrión: ${hostEntry.reason}`
        : host ? 'El anfitrión no está operativo.' : 'Pase vencido, revocado o no registrado.';
      setResult({
        status: valid ? 'granted' : 'denied',
        title: valid
          ? 'INVITADO AUTORIZADO'
          : (hostBlocked ? 'ANFITRIÓN CON DEUDA' : 'PASE INVÁLIDO'),
        detail: valid
          ? `${pass.guestName} · invitado de ${host?.name || 'socio'}`
          : guestReason,
        memberName: pass?.guestName || null,
      });
      playBeep(valid);
      recordLog({
        memberName: pass?.guestName ? `${pass.guestName} (invitado)` : 'Invitado',
        memberId: host?.memberId || guestParsed.hostMemberId,
        role: 'Invitado del día',
        group: 'Invitado',
        activity: valid ? 'Pase invitado' : 'Acceso denegado',
        status: valid ? 'granted' : 'denied',
        notes: valid
          ? `Pase ${pass.id} · anfitrión ${host?.name || ''}`
          : guestReason,
        operator: operatorName,
      });
      beginCooldown();
      return;
    }

    // Pistola HID / Code 128 del carnet, o QR de la app.
    const barcode = parseCredentialBarcodePayload(text);
    const qrParsed = barcode ? null : parseCredentialQRPayload(sanitizeBarcodeScan(text) || text);
    const parsed = barcode
      ? {
        memberId: barcode.memberId,
        token: null,
        signed: false,
        scanKind: 'barcode',
        checkOk: barcode.checkOk,
      }
      : (qrParsed ? { ...qrParsed, scanKind: 'qr' } : null);
    const memberId = parsed?.memberId || null;
    // Barras del carnet son sin firma (Nº + check): se admiten en molinete con pistola.
    const allowUnsigned = allowUnsignedNumber || parsed?.scanKind === 'barcode';
    if (!memberId || (!parsed.signed && !allowUnsigned)) {
      setResult({
        status: 'denied',
        title: parsed?.scanKind === 'barcode' ? 'Código de barras no válido' : 'QR no válido',
        detail: parsed && !parsed.signed
          ? 'Esta credencial no está firmada. Pedí al socio que abra la app o ingresá el número a mano.'
          : 'Acercá la credencial digital del Jockey Club (pantalla completa) o pasá el carnet por la pistola.',
        memberName: null,
      });
      playBeep(false);
      recordLog({
        memberName: 'Desconocido',
        memberId: null,
        role: '—',
        group: '—',
        activity: parsed?.scanKind === 'barcode' ? 'Barras inválido' : 'QR inválido',
        status: 'denied',
        notes: 'Credencial no válida / no es Jockey Club',
        operator: operatorName,
      });
      beginCooldown(1600);
      return;
    }

    let member = memberByCredentialCode(members, memberId);
    let signatureOk = !parsed.signed;

    if (parsed.signed) {
      // El servidor dice si la firma es la de este socio (y se acuerda un turno). Nunca se baja la firma.
      const check = await verifier.verify(memberId, parsed.token, { member });
      if (!active.current) return;
      if (check.status === 'unauthenticated') { await renewAfterUnauthorized(); return; }
      if (check.status === 'unreachable') {
        showUnverified(
          'Sin verificar',
          'No se pudo comprobar la firma. Reintentá con conexión o verificá la ficha por DNI o número.',
          `Credencial ${memberId}: no se pudo verificar la firma (sin conexión)`,
        );
        return;
      }
      if (check.status === 'invalid') {
        setResult({
          status: 'denied',
          title: 'QR adulterado',
          detail: 'La firma de la credencial no coincide con el padrón.',
          memberName: null,
        });
        playBeep(false);
        recordLog({
          memberName: 'Firma inválida',
          memberId,
          role: '—',
          group: '—',
          activity: 'QR adulterado',
          status: 'denied',
          notes: 'Token de credencial no coincide',
          operator: operatorName,
        });
        beginCooldown();
        return;
      }
      if (check.status === 'unknown_member') {
        setResult({
          status: 'denied',
          title: 'Socio no encontrado',
          detail: 'La credencial no figura en el padrón o no se pudo validar la firma.',
          memberName: null,
        });
        playBeep(false);
        recordLog({
          memberName: 'No empadronado',
          memberId,
          role: '—',
          group: '—',
          activity: 'No empadronado',
          status: 'denied',
          notes: `Credencial ${memberId}: verify unknown_member`,
          operator: operatorName,
        });
        beginCooldown();
        return;
      }
      signatureOk = check.status === 'valid';
    }

    let lookupFailed = false;
    if (!member && isSupabaseConfigured) {
      // El padrón en memoria todavía no lo tiene (carga de a poco): se pide solo ese socio.
      // El carnet físico puede traer el DNI, no el número.
      try {
        member = await getMemberByNumber(memberId);
      } catch (error) {
        if (error?.status === 401) { await renewAfterUnauthorized(); return; }
        lookupFailed = true;
      }
      if (!member) {
        try {
          member = await getMemberByDocument(memberId);
        } catch (error) {
          if (error?.status === 401) { await renewAfterUnauthorized(); return; }
          lookupFailed = true;
        }
      }
    }
    if (!active.current) return;
    if (!member) {
      // Firma OK en caché pero sin ficha offline: no es “no empadronado”, es sin verificar.
      if (lookupFailed || (parsed.signed && signatureOk)) {
        showUnverified(
          'Sin verificar',
          'No se pudo cargar la ficha actual. Reintentá con conexión o buscá por DNI o número.',
          `Credencial ${memberId}: ficha no disponible`,
          memberId,
        );
        return;
      }
      setResult({
        status: 'denied',
        title: 'Socio no encontrado',
        detail: `Credencial ${memberId.slice(0, 8)}… no figura en el padrón.`,
        memberName: null,
      });
      playBeep(false);
      recordLog({
        memberName: 'No empadronado',
        memberId,
        role: '—',
        group: '—',
        activity: 'No empadronado',
        status: 'denied',
        notes: `Credencial ${memberId} no figura en el padrón`,
        operator: operatorName,
      });
      beginCooldown();
      return;
    }

    void admitMember(member, { via: parsed.scanKind === 'barcode' ? 'barcode' : 'qr' });
  }, [members, guestPasses, recordLog, beginCooldown, admitMember, showUnverified, verifier, poolCfg, operatorName, canRead, renewAfterUnauthorized]);

  // El lector llama siempre a la versión más nueva sin reiniciar la cámara cada vez que cambia algo.
  const processRef = useRef(processPayload);
  useEffect(() => {
    processRef.current = processPayload;
  }, [processPayload]);
  const handleDecode = useCallback((raw) => {
    void processRef.current?.(raw);
  }, []);

  const startCamera = useCallback(({ remount = false } = {}) => {
    setCameraError('');
    setResult(null);
    setCameraLive(false);
    if (remount) setScannerGen((n) => n + 1);
    setCameraOn(true);
  }, []);

  const handleCameraError = useCallback((msg) => {
    const text = String(msg || '').trim();
    // Éxito limpia el error con '' — no apagar la cámara.
    if (!text) {
      setCameraError('');
      return;
    }
    setCameraError(text);
    setCameraOn(false);
    setCameraLive(false);
  }, []);

  // Precalienta el lector; la cámara solo con el botón.
  useEffect(() => {
    void loadWasmReader().catch(() => {});
  }, []);

  useEffect(() => {
    if (!cameraError) return undefined;
    const id = window.setTimeout(() => manualRef.current?.focus(), 60);
    return () => window.clearTimeout(id);
  }, [cameraError]);

  useEffect(() => () => {
    if (cooldownTimerRef.current) clearTimeout(cooldownTimerRef.current);
  }, []);

  const memberIndex = useMemo(() => buildGateMemberIndex(members), [members]);
  const localHits = useMemo(
    () => queryGateMemberIndex(memberIndex, manualCode, 8),
    [memberIndex, manualCode],
  );
  const digits = manualCode.trim().replace(/[^0-9]/g, '');
  const localExact = /^[\d.\s-]+$/.test(manualCode) && localHits.some(member => (
    String(member.memberId || '').replace(/\D/g, '') === digits
    || String(member.documentNumber || '').replace(/\D/g, '') === digits
  ));
  const { rows: remoteHits, busy: searching, error: searchError } = useMemberDirectorySearch(
    manualCode, 'operational', !localExact, 12,
  );
  const hits = useMemo(
    () => mergePoolSearchHits(localHits, remoteHits, { limit: 8, query: manualCode }),
    [localHits, remoteHits, manualCode],
  );

  const pickExactHit = (list, raw) => {
    const digits = String(raw || '').replace(/\D/g, '');
    if (digits) {
      const byDni = list.filter((m) => String(m.documentNumber || '').replace(/\D/g, '') === digits);
      if (byDni.length === 1) return byDni[0];
      const byNro = list.filter((m) => String(m.memberId || '').replace(/\D/g, '') === digits);
      if (byNro.length === 1) return byNro[0];
    }
    if (list.length === 1) return list[0];
    return null;
  };

  useEffect(() => {
    const tick = () => {
      const next = todayISODateAR();
      setClubDay((prev) => (prev === next ? prev : next));
    };
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setHistoryShown(GATE_HISTORY_PAGE);
  }, [clubDay]);

  const todayLogs = useMemo(
    () => accessLogsForClubDay(entryLogs, clubDay),
    [entryLogs, clubDay],
  );
  const visibleLogs = todayLogs.slice(0, historyShown);
  const hasMoreToday = todayLogs.length > historyShown;
  const todayReservations = useMemo(
    () => (reservations || [])
      .filter((res) => (
        !res?.occupancyOnly
        && isActiveReservation(res)
        && reservationDay(res) === clubDay
      ))
      .toSorted((a, b) => {
        const ta = String(a.time || a.time_slot || '');
        const tb = String(b.time || b.time_slot || '');
        if (ta !== tb) return ta.localeCompare(tb);
        return String(a.memberName || '').localeCompare(String(b.memberName || ''), 'es');
      }),
    [reservations, clubDay],
  );

  const renderResultCard = (extraClass = '') => (
    result ? (
      <div
        className={`access-result-card ${result.status}${result.tone ? ` ${result.tone}` : ''}${extraClass ? ` ${extraClass}` : ''}`}
        role="status"
        aria-live="assertive"
      >
        <button
          type="button"
          className="access-result-close"
          onClick={dismissResult}
          aria-label="Cerrar cartel"
        >
          <X size={18} aria-hidden="true" />
          <span>Cerrar</span>
        </button>
        {result.photo ? (
          <img
            src={result.photo}
            alt=""
            width={64}
            height={64}
            className="access-result-photo"
          />
        ) : null}
        {result.status === 'granted'
          ? <CheckCircle2 size={44} aria-hidden="true" />
          : <AlertCircle size={44} aria-hidden="true" />}
        <h2 className="serif-font access-result-title">{result.title}</h2>
        <p className="access-result-detail">{result.detail}</p>
        {result.warning ? <p className="access-result-warning">{result.warning}</p> : null}
      </div>
    ) : null
  );

  return (
    <div className={`access-gate${result && !cameraOn ? ' has-result' : ''}`}>
      <div className="access-gate-stack">
        <header className="access-gate-header">
          <div className="access-gate-brand">
            <img className="club-mark" src="/escudo-connect-384.webp" alt="Jockey Club San Juan" width={44} height={44} />
            <div style={{ minWidth: 0 }}>
              <div className="serif-font" style={{ fontSize: '1rem', color: 'var(--text-gold)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
                Acceso
              </div>
              <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                Molinete · teléfono
              </div>
            </div>
          </div>
          <div className="access-gate-header-actions">
            {!cameraOn ? (
              <button
                type="button"
                className="btn btn-tan btn-sm access-camera-icon-btn"
                onClick={() => startCamera({ remount: Boolean(cameraError) })}
                title={cameraError ? 'Reintentar cámara' : 'Abrir cámara'}
                aria-label={cameraError ? 'Reintentar cámara' : 'Abrir cámara'}
              >
                <Camera size={15} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm access-camera-icon-btn"
                onClick={stopCamera}
                title="Detener cámara"
                aria-label="Detener cámara"
              >
                <CameraOff size={15} aria-hidden="true" />
              </button>
            )}
            {porterOnly ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => { void auth?.logout?.(); }}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <LogOut size={14} aria-hidden="true" /> Salir
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => navigate('/panel')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <ArrowLeft size={14} /> Panel
              </button>
            )}
          </div>
        </header>

        {!cameraOn && renderResultCard('is-sheet')}

        {cameraOn ? (
          <div className="access-scanner-shell">
            <QrLiveScanner
              key={scannerGen}
              active={cameraOn}
              onDecode={handleDecode}
              onError={handleCameraError}
              onLiveChange={setCameraLive}
            />
            {renderResultCard()}
          </div>
        ) : null}

        <section className="access-panel">
          <form
            className="access-manual"
            onSubmit={async (e) => {
              e.preventDefault();
              const raw = manualCode.trim();
              if (!raw) return;
              // Pistola HID: Enter al final → resolveAccessScanPayload (QR / barras / invitado).
              const scan = resolveAccessScanPayload(raw);
              if (scan?.kind === 'guest' || scan?.kind === 'qr' || scan?.kind === 'barcode') {
                processPayload(raw, { allowUnsignedNumber: true });
                setManualCode('');
                setManualHint('');
                return;
              }
              if (!localExact && (searching || searchError || (isSupabaseConfigured && raw.length < 2))) {
                setManualHint(raw.length < 2 ? 'Escribí al menos dos caracteres.' : '');
                return;
              }
              const exact = pickExactHit(hits, raw);
              if (exact) {
                admitMember(exact, { via: 'manual' });
                return;
              }
              if (hits.length > 1) {
                setManualHint('Hay varios socios. Elegí uno de la lista.');
                return;
              }
              if (/[a-záéíóúüñ]/i.test(raw)) {
                if (!await canRead()) return;
                setResult({
                  status: 'denied',
                  title: 'Socio no encontrado',
                  detail: `Nadie en el padrón coincide con “${raw}”.`,
                  memberName: null,
                });
                playBeep(false);
                recordLog({ memberName: raw, activity: 'No empadronado', status: 'denied', notes: 'Sin coincidencias en la búsqueda manual', operator: operatorName });
                beginCooldown(1600);
                return;
              }
              processPayload(raw, { allowUnsignedNumber: true });
              setManualCode('');
              setManualHint('');
            }}
          >
            <label className="access-manual-label" htmlFor="access-manual-code">
              Buscar socio
            </label>
            <div className="access-manual-row">
              <input
                id="access-manual-code"
                ref={manualRef}
                name="member-code"
                className="form-input"
                value={manualCode}
                onChange={(e) => {
                  setManualCode(e.target.value);
                  setManualHint('');
                }}
                placeholder="DNI, apellido o N°"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                aria-describedby="access-manual-hint"
                aria-autocomplete="list"
                aria-controls="access-manual-hits"
                translate="no"
              />
            </div>
            {hits.length > 0 ? (
              <ul id="access-manual-hits" className="access-manual-hits" role="listbox" aria-label="Socios encontrados">
                {hits.map((member) => {
                  const coloniaGuest = shouldMarkColoniaFromGate(member, coloniaGuestNumbers);
                  return (
                  <li key={member.memberId || member.id} role="option">
                    <button
                      type="button"
                      className={coloniaGuest ? 'is-colonia' : ''}
                      onClick={() => admitMember(member)}
                    >
                      <strong>{member.name}</strong>
                      <span>
                        {coloniaGuest ? 'Colonia · no socio · ' : ''}
                        {member.documentNumber ? `DNI ${member.documentNumber}` : 'Sin DNI'}
                        {member.memberId ? ` · N° ${member.memberId}` : ''}
                      </span>
                    </button>
                  </li>
                  );
                })}
              </ul>
            ) : null}
            <p id="access-manual-hint" className="access-manual-hint">
              {searchError || (searching ? 'Buscando en el padrón…' : manualHint)
                || 'DNI, apellido o número. Con la pistola, Enter verifica solo.'}
            </p>
          </form>

          {isSupabaseConfigured && <ColoniaGateDocument key={clubDay} operatorName={operatorName}/>}

          {cameraError ? (
            <p className="access-camera-error" role="alert">{cameraError}</p>
          ) : null}

          <button
            type="button"
            className="btn btn-secondary btn-sm access-history-toggle"
            onClick={() => setShowHistory((v) => !v)}
          >
            <History size={14} aria-hidden="true" />
            {showHistory ? 'Ocultar hoy' : `Hoy · ${todayLogs.length}`}
          </button>

          <DeniedGateHistory entryLogs={entryLogs} members={members} />

          {showHistory ? (
            <div className="access-history">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                <strong style={{ fontSize: '0.85rem', color: 'var(--text-gold)' }}>Lecturas de hoy</strong>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                  {todayLogs.length}
                </span>
              </div>
              {visibleLogs.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                  Sin lecturas hoy.
                </p>
              ) : (
                <>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                    {visibleLogs.map((log) => (
                      <li key={log.id} className="access-history-item">
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ color: 'var(--text-primary)' }}>{log.memberName}</strong>
                          <div style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>{log.notes}</div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ color: log.status === 'granted' ? 'var(--emerald-accent)' : 'var(--danger-accent)', fontWeight: 700 }}>
                            {log.status === 'granted' ? 'OK' : 'NO'}
                          </div>
                          <div style={{ color: 'var(--text-muted)', fontSize: '0.7rem' }}>{log.time}</div>
                        </div>
                      </li>
                    ))}
                  </ul>
                  {hasMoreToday ? (
                    <button
                      type="button"
                      className="btn btn-tan btn-sm access-history-more"
                      onClick={() => setHistoryShown((n) => n + GATE_HISTORY_PAGE)}
                    >
                      Más ({todayLogs.length - historyShown})
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </section>

        <details className="access-today-bookings">
          <summary className="access-today-bookings-head">
            <strong>
              <CalendarRange size={16} aria-hidden="true" />
              Reservas de hoy
            </strong>
            <span>{todayReservations.length}</span>
          </summary>
          {todayReservations.length === 0 ? (
            <p className="access-today-bookings-empty">No hay reservas para hoy.</p>
          ) : (
            <ul className="access-today-bookings-list">
              {todayReservations.map((res) => {
                const time = String(res.time || res.time_slot || '—');
                const status = String(res.status || 'confirmed').toLowerCase();
                const pending = status === 'pending';
                return (
                  <li
                    key={res.id || `${reservationDay(res)}-${time}-${res.memberId || res.memberName}`}
                    className="access-today-bookings-item"
                  >
                    <span className="access-today-bookings-time">{time}</span>
                    <div style={{ minWidth: 0 }}>
                      <strong>{res.facilityName || res.facilityId || 'Espacio'}</strong>
                      <em>
                        {res.memberName || 'Socio'}
                        {res.memberId ? ` · N° ${res.memberId}` : ''}
                      </em>
                      {String(res.notes || '').trim() ? (
                        <div style={{
                          marginTop: 4,
                          fontSize: '0.68rem',
                          color: 'var(--text-gold)',
                          fontWeight: 600,
                          lineHeight: 1.3,
                          whiteSpace: 'pre-wrap',
                        }}>
                          {String(res.notes).trim()}
                        </div>
                      ) : null}
                    </div>
                    <span className={`access-today-bookings-status${pending ? ' is-pending' : ' is-ok'}`}>
                      {reservationStatusLabel(status)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </details>
      </div>
    </div>
  );
}
