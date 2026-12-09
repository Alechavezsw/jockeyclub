import { useEffect, useMemo, useRef, useState } from 'react';
import { appMonthlyDebtForMember } from '../domain/accounting/appMonthlyDebts';
import {
  formatMonthsBehind,
  isDuesExemptMember,
  socialDuesStoredBalance,
  confirmedTennisRemainder,
} from '../domain/members/dues';
import { collectionPreview } from '../domain/members/memberPayments';
import {
  getMemberPaymentHistory,
  summarizePaymentHistory,
} from '../domain/members/paymentHistory';
import { todayISODateAR } from '../lib/arDate';
import { hasSocialRecoveryLifecycle, isSocialBillingExcluded } from '../domain/members/socialBillingExclusion';
import { isSupabaseConfigured } from '../lib/supabase';
import { repos } from '../data/bootstrap';
import { accessinHistoryForMember } from '../domain/accounting/accessinMemberHistory';
import { ordinaryDuesMember, activeFamilyReinstatementPlan } from '../domain/members/familyReinstatementPlan';
import { useFamilyReinstatementPlan } from './useFamilyReinstatementPlan';

function standingFromRpc(raw) {
  if (!raw) return null;
  const row = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const outstanding = Number(row.outstanding);
  const monthsBehind = Number(row.monthsBehind ?? row.months_behind);
  if (!Number.isFinite(outstanding) && !Number.isFinite(monthsBehind)) return null;
  const surcharge = Number(row.surcharge);
  const payable = Number(row.payable);
  const dueDay = Number(row.dueDay ?? row.due_day);
  return {
    outstanding: Number.isFinite(outstanding) ? outstanding : 0,
    monthsBehind: Number.isFinite(monthsBehind) ? monthsBehind : 0,
    nextDue: row.nextDue || row.next_due || null,
    lastPaymentDate: row.lastPaymentDate || row.last_payment_date || null,
    overdueSince: row.overdueSince || row.overdue_since || null,
    surcharge: Number.isFinite(surcharge) ? surcharge : 0,
    payable: Number.isFinite(payable) ? payable : null,
    dueDay: Number.isFinite(dueDay) && dueDay > 0 ? dueDay : null,
  };
}

/**
 * Estado de cuota del socio logueado: pagos reales de la nube + persistencia en ficha.
 * Ficha en 0 sin obligaciones nuevas → no atrasado por monthsBehind / nextDue / historial.
 */
export function useMemberDuesStanding(member, {syncStanding = true} = {}) {
  const memberKey = member?.id || member?.memberId || '';
  const [remoteHistory, setRemoteHistory] = useState(() => (
    Array.isArray(member?.paymentHistory) ? member.paymentHistory : []
  ));
  const [remoteFicha, setRemoteFicha] = useState(null);
  const [remoteLedger, setRemoteLedger] = useState([]);
  const [frozenAgreement, setFrozenAgreement] = useState(null);
  const [remoteAdjustments, setRemoteAdjustments] = useState(null);
  const [persisted, setPersisted] = useState(null);
  const [loading, setLoading] = useState(false);
  const familyPlanState = useFamilyReinstatementPlan(remoteFicha || member);
  const syncedFor = useRef('');
  const seenMemberKey = useRef(memberKey);
  const seedLen = member?.paymentHistory?.length || 0;
  const seedId = member?.paymentHistory?.[0]?.id;

  // Cambio rápido de socio: reset en render (no en effect) para no mezclar mora/saldo.
  if (seenMemberKey.current !== memberKey) {
    seenMemberKey.current = memberKey;
    syncedFor.current = '';
    setRemoteHistory(Array.isArray(member?.paymentHistory) ? member.paymentHistory : []);
    setRemoteFicha(null);
    setRemoteLedger([]);
    setFrozenAgreement(null);
    setRemoteAdjustments(null);
    setPersisted(null);
    setLoading(false);
  }

  useEffect(() => {
    const seed = member?.paymentHistory;
    if (Array.isArray(seed) && seed.length) {
      setRemoteHistory((prev) => (prev.length ? prev : seed));
    }
  }, [member?.id, seedLen, seedId, member?.paymentHistory]);

  useEffect(() => {
    let alive = true;
    if (!isSupabaseConfigured) return undefined;
    const number = member?.memberId && member.memberId !== 'session' ? member.memberId : null;
    const knownId = member?.id || null;
    if (!knownId && !number) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);

    (async () => {
      try {
        const dbId = knownId || await repos.findMemberDbIdByNumber(number);
        if (!alive) return;
        const [rows, ficha, ledgerLines, agreement, adjustments, settled] = await Promise.all([
          dbId ? repos.listMemberPayments(dbId) : Promise.resolve([]),
          dbId ? repos.getMember(dbId, { withPayments: false }) : Promise.resolve(null),
          number && typeof repos.listFeeLedgerLinesByMemberNumber === 'function'
            ? repos.listFeeLedgerLinesByMemberNumber(number).catch(() => [])
            : Promise.resolve([]),
          dbId && typeof repos.listFrozenDuesAgreement === 'function'
            ? repos.listFrozenDuesAgreement(dbId).catch(() => null)
            : Promise.resolve(null),
          dbId && typeof repos.listDuesPeriodAdjustments === 'function'
            ? repos.listDuesPeriodAdjustments(dbId).catch(() => [])
            : Promise.resolve([]),
          dbId && typeof repos.listSettledSocialDueOns === 'function'
            ? repos.listSettledSocialDueOns(dbId).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!alive) return;
        if (rows.length) setRemoteHistory(rows);
        if (ficha) setRemoteFicha(Array.isArray(settled) ? { ...ficha, settledSocialDueOns: settled } : ficha);
        if (ledgerLines?.length) setRemoteLedger(ledgerLines);
        setFrozenAgreement(agreement || null);
        setRemoteAdjustments(adjustments || []);
      } catch {
        /* se conserva lo que ya se ve */
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => { alive = false; };
  }, [member?.id, member?.memberId, member?.joinDate, member?.outstandingBalance, member?.updatedAt, seedLen, seedId]);

  useEffect(() => {
    if (!isSupabaseConfigured || !syncStanding) return undefined;
    const key = member?.id || member?.memberId;
    if (!key || key === 'session') return undefined;
    if (syncedFor.current === key) return undefined;
    syncedFor.current = key;
    let alive = true;
    repos.syncOwnDuesStanding()
      .then((saved) => {
        const standing = standingFromRpc(saved);
        if (alive && standing) setPersisted(standing);
      })
      .catch(() => {
        if (alive) syncedFor.current = '';
      });
    return () => { alive = false; };
  }, [member?.id, member?.memberId, syncStanding]);

  const today = useMemo(() => new Date(`${todayISODateAR()}T12:00:00`), []);
  const memberForHistory = useMemo(() => {
    if (!member) return member;
    const base = { ...(remoteFicha ? { ...member, ...remoteFicha } : member), familyReinstatementPlan: familyPlanState.plan };
    const withAgreement = frozenAgreement
      ? { ...base, frozenDuesAgreement: frozenAgreement }
      : base;
    const withLedgerBase = remoteLedger.length
      ? { ...withAgreement, feeLedgerLines: remoteLedger }
      : withAgreement;
    const withAdjustments = Array.isArray(remoteAdjustments)
      ? { ...withLedgerBase, duesPeriodAdjustments: remoteAdjustments }
      : withLedgerBase;
    const accessinHistory = accessinHistoryForMember(withAdjustments);
    const withLedger = accessinHistory.length && withAdjustments.accessinHistory !== accessinHistory
      ? { ...withAdjustments, accessinHistory }
      : withAdjustments;
    if (isDuesExemptMember(withLedger)) {
      return {
        ...withLedger,
        paymentHistory: remoteHistory.length ? remoteHistory : (base.paymentHistory || []),
        outstandingBalance: 0,
        duesOpenPeriods: [],
      };
    }
    if (isSupabaseConfigured) {
      const rpcOutstanding = persisted?.outstanding != null
        ? Number(persisted.outstanding)
        : null;
      return {
        ...withLedger,
        paymentHistory: remoteHistory.length ? remoteHistory : (withLedger.paymentHistory || []),
        lastPaymentDate: persisted?.lastPaymentDate || base.lastPaymentDate,
        nextDueDate: hasSocialRecoveryLifecycle(withLedger) && persisted ? persisted.nextDue : (persisted?.nextDue || base.nextDueDate),
        // RPC solo pisa si viene; no perder duesOpenPeriods de la ficha remota.
        outstandingBalance: rpcOutstanding != null ? rpcOutstanding : base.outstandingBalance,
      };
    }
    return withLedger;
  }, [member, remoteHistory, persisted, remoteFicha, remoteLedger, frozenAgreement, remoteAdjustments, familyPlanState.plan]);

  const history = useMemo(
    () => getMemberPaymentHistory(memberForHistory, {
      today,
      allowDemo: !isSupabaseConfigured,
    }),
    [memberForHistory, today]
  );
  const summary = useMemo(() => {
    const ordinaryMember = ordinaryDuesMember(memberForHistory);
    const financed = Boolean(activeFamilyReinstatementPlan(memberForHistory));
    const fromHistory = summarizePaymentHistory(history, ordinaryMember, { today });
    if (isDuesExemptMember(ordinaryMember)) return fromHistory;

    const recovery = hasSocialRecoveryLifecycle(memberForHistory);
    const memberForDebt = {
      ...ordinaryMember,
      lastPaymentDate: persisted?.lastPaymentDate || fromHistory.lastDuesDate || memberForHistory?.lastPaymentDate,
      nextDueDate: financed ? ordinaryMember?.nextDueDate
        : recovery && persisted ? persisted.nextDue : (persisted?.nextDue || fromHistory.nextDue || memberForHistory?.nextDueDate),
    };
    // Misma cifra que Consultar deuda / acceso: ficha + períodos abiertos.
    const tennis = confirmedTennisRemainder(memberForDebt);
    const stored = Math.max(0, socialDuesStoredBalance(memberForDebt) - tennis);
    const debt = stored > 0.01
      ? appMonthlyDebtForMember({ ...memberForDebt, outstandingBalance: stored }, { today })
      : null;
    const preview = collectionPreview(
      stored > 0.01 ? { ...memberForDebt, outstandingBalance: stored } : memberForDebt,
      today,
    );

    // Ficha en 0 sin obligaciones: no arrastrar monthsBehind del RPC ni del historial.
    const monthsBehind = financed
      ? (preview.periods || []).filter(row => row.kind === 'overdue').length
      : stored > 0.01 && recovery && persisted
      ? Math.max(0, Number(persisted.monthsBehind) || 0)
      : stored > 0.01
      ? Math.max(
        Number(debt?.monthsBehind) || 0,
        Number(persisted?.monthsBehind) || 0,
        fromHistory.monthsBehind || 0,
      )
      : 0;
    const outstanding = stored;
    const owes = Boolean(debt) || outstanding > 0.01;
    const surcharge = debt
      ? (Number(debt.interest) || 0)
      : (owes ? (Number(preview.surcharge) || 0) : 0);
    const quota = debt
      ? (debt.reconciliationHold
        ? (Number(debt.capital) || 0)
        : ((Number(debt.capital) || 0) + (Number(debt.unallocated) || 0)))
      : (owes ? (Number(preview.quota) || outstanding) : 0);
    const nextAmount = debt
      ? (Number(debt.totalDebt) || 0)
      : (owes
        ? (Number(preview.cash) > 0.01 ? Number(preview.cash) : outstanding)
        : (tennis > 0 || isSocialBillingExcluded(memberForDebt, todayISODateAR(today)) ? 0 : Math.max(0, Number(preview.cash) || 0)));
    // next_due_date de ficha = próximo de cuenta (p. ej. 10/12). No es el período a pagar.
    const nextAccountDue = recovery && persisted ? persisted.nextDue : (persisted?.nextDue
      || memberForHistory?.nextDueDate
      || fromHistory.nextDue
      || null);
    const debtDueOns = (debt?.months || [])
      .map((row) => String(row?.dueOn || '').slice(0, 10))
      .filter(Boolean)
      .toSorted((a, b) => a.localeCompare(b));
    const previewDueOns = (preview.periods || [])
      .map((row) => String(row?.dueOn || '').slice(0, 10))
      .filter(Boolean);
    // Período a cobrar: meses de deuda / preview. Nunca sustituir por next_due_date.
    const chargeDue = owes
      ? (debtDueOns[0] || previewDueOns[0] || null)
      : null;
    const nextDue = owes ? (chargeDue || nextAccountDue) : nextAccountDue;
    return {
      ...fromHistory,
      outstanding,
      monthsBehind,
      nextDue,
      nextAccountDue,
      chargeDue,
      quota,
      lastDuesDate: persisted?.lastPaymentDate || fromHistory.lastDuesDate,
      nextAmount,
      surcharge,
      dueDay: persisted?.dueDay || fromHistory.dueDay,
      debtMonths: debt?.months || [],
      unallocated: Number(debt?.unallocated) || 0,
      standing: financed ? (monthsBehind ? 'En mora' : owes ? 'Cuota vigente' : 'Al día')
        : debt?.standing || (owes ? 'Con saldo' : 'Al día'),
    };
  }, [history, memberForHistory, today, persisted]);

  const hasLocalSignal = Boolean(
    history.length
    || persisted
    || memberForHistory?.lastPaymentDate
    || socialDuesStoredBalance(memberForHistory || {}) > 0.01
    || memberForHistory?.nextDueDate
  );
  const pending = Boolean(isSupabaseConfigured && (
    !familyPlanState.ready || (memberKey && !memberForHistory?.id) || (loading && !hasLocalSignal)
  ));

  return {
    summary,
    history,
    member: memberForHistory,
    familyPlanState,
    loading,
    pending,
    lateLabel: formatMonthsBehind(summary.monthsBehind),
    behind: !pending
      && !isDuesExemptMember(memberForHistory)
      && ((summary.monthsBehind || 0) > 0 || (summary.outstanding || 0) > 0.01),
  };
}
