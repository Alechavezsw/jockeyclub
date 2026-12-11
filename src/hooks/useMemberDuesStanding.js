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
import { useMemberDataRevision } from './useMemberDataRevision';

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
  const revision = useMemberDataRevision(member);
  const memberKey = member?.id || member?.memberId || '';
  const seedLen = member?.paymentHistory?.length || 0;
  const seedId = member?.paymentHistory?.[0]?.id;
  const requestKey = JSON.stringify([memberKey, member?.memberId, member?.joinDate,
    member?.outstandingBalance, member?.updatedAt, seedLen, seedId, revision]);
  const [remoteResult, setRemoteResult] = useState(null);
  const [persistedResult, setPersistedResult] = useState(null);
  // No combinar el saldo de una revisión con el auxiliar o convenio de otra.
  const remote = remoteResult?.requestKey === requestKey ? remoteResult : null;
  const remoteFicha = remote?.member || null;
  const savedStanding = persistedResult?.requestKey === requestKey ? persistedResult.standing : null;
  // La RPC no incluye updated_at: si la ficha ya cambió, tampoco heredar sus fechas o meses.
  const sameFicha = !remoteFicha || (
    (remoteFicha.updatedAt || null) === (member?.updatedAt || null)
    && Number(remoteFicha.outstandingBalance) === Number(member?.outstandingBalance)
    && Math.abs(Number(remoteFicha.outstandingBalance) - Number(savedStanding?.outstanding)) < 0.01
  );
  const persisted = sameFicha ? savedStanding : null;
  const hasLookup = Boolean(member?.id || (member?.memberId && member.memberId !== 'session'));
  const loading = Boolean(isSupabaseConfigured && hasLookup && !remote);
  const familyPlanState = useFamilyReinstatementPlan(remoteFicha || member, { reloadToken: revision });
  const syncedFor = useRef('');

  useEffect(() => {
    let alive = true;
    if (!isSupabaseConfigured) return undefined;
    const number = member?.memberId && member.memberId !== 'session' ? member.memberId : null;
    const knownId = member?.id || null;
    if (!knownId && !number) return undefined;

    (async () => {
      try {
        const dbId = knownId || await repos.findMemberDbIdByNumber(number);
        if (!alive) return;
        if (!dbId) throw new Error('No se encontró la ficha del socio.');
        if (typeof repos.getMemberFinancialSnapshot === 'function') {
          const account = await repos.getMemberFinancialSnapshot(dbId);
          if (!alive) return;
          if (!account) throw new Error('No se encontró la ficha del socio.');
          setRemoteResult({
            requestKey,
            member: account,
            payments: account.paymentHistory,
            ledgerLines: account.feeLedgerLines,
            agreement: account.frozenDuesAgreement,
            adjustments: account.duesPeriodAdjustments,
            paymentPlan: account.duesPaymentPlan,
          });
          return;
        }
        const [rows, ficha, ledgerLines, agreement, adjustments, settled, paymentPlan] = await Promise.all([
          repos.listMemberPayments(dbId),
          repos.getMember(dbId, { withPayments: false }),
          number && typeof repos.listFeeLedgerLinesByMemberNumber === 'function'
            ? repos.listFeeLedgerLinesByMemberNumber(number)
            : Promise.resolve(undefined),
          typeof repos.listFrozenDuesAgreement === 'function'
            ? repos.listFrozenDuesAgreement(dbId)
            : Promise.resolve(undefined),
          typeof repos.listDuesPeriodAdjustments === 'function'
            ? repos.listDuesPeriodAdjustments(dbId)
            : Promise.resolve(undefined),
          typeof repos.listSettledSocialDueOns === 'function'
            ? repos.listSettledSocialDueOns(dbId)
            : Promise.resolve(undefined),
          typeof repos.listMemberPaymentPlan === 'function'
            ? repos.listMemberPaymentPlan(dbId)
            : Promise.resolve(undefined),
        ]);
        if (!alive) return;
        if (!ficha) throw new Error('No se encontró la ficha del socio.');
        const resolvedLedger = !number && ficha.memberId && typeof repos.listFeeLedgerLinesByMemberNumber === 'function'
          ? await repos.listFeeLedgerLinesByMemberNumber(ficha.memberId)
          : ledgerLines;
        if (!alive) return;
        setRemoteResult({
          requestKey,
          member: Array.isArray(settled) ? { ...ficha, settledSocialDueOns: settled } : ficha,
          payments: Array.isArray(rows) ? rows : [],
          ledgerLines: resolvedLedger,
          agreement,
          adjustments,
          paymentPlan,
        });
      } catch (error) {
        // Una consulta fallida no confirma que el convenio o el auxiliar estén vacíos.
        if (alive) setRemoteResult({ requestKey, error: error?.message || 'No se pudo actualizar la cuenta.' });
      }
    })();

    return () => { alive = false; };
  }, [member?.id, member?.memberId, requestKey]);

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
        if (alive && standing) setPersistedResult({ requestKey, standing });
      })
      .catch(() => {
        if (alive) syncedFor.current = '';
      });
    return () => { alive = false; };
  // La revisión invalida respuestas anteriores; syncedFor impide volver a escribir.
  }, [member?.id, member?.memberId, syncStanding, requestKey]);

  const today = useMemo(() => new Date(`${todayISODateAR()}T12:00:00`), []);
  const memberForHistory = useMemo(() => {
    if (!member) return member;
    const base = { ...(remoteFicha ? { ...member, ...remoteFicha } : member), familyReinstatementPlan: familyPlanState.plan };
    const withPlan = remote?.paymentPlan !== undefined
      ? { ...base, duesPaymentPlan: remote.paymentPlan }
      : base;
    const withAgreement = remote?.agreement !== undefined
      ? {
        ...withPlan,
        frozenDuesAgreement: remote.agreement,
        meta: { ...withPlan.meta, frozenDuesAgreement: remote.agreement },
      }
      : withPlan;
    const withLedgerBase = Array.isArray(remote?.ledgerLines)
      ? { ...withAgreement, feeLedgerLines: remote.ledgerLines }
      : withAgreement;
    const withAdjustments = Array.isArray(remote?.adjustments)
      ? { ...withLedgerBase, duesPeriodAdjustments: remote.adjustments }
      : withLedgerBase;
    const accessinHistory = accessinHistoryForMember(withAdjustments);
    const withLedger = accessinHistory.length && withAdjustments.accessinHistory !== accessinHistory
      ? { ...withAdjustments, accessinHistory }
      : withAdjustments;
    if (isDuesExemptMember(withLedger)) {
      return {
        ...withLedger,
        paymentHistory: remote?.payments ?? base.paymentHistory ?? [],
        outstandingBalance: 0,
        duesOpenPeriods: [],
      };
    }
    if (isSupabaseConfigured) {
      return {
        ...withLedger,
        paymentHistory: remote?.payments ?? withLedger.paymentHistory ?? [],
        lastPaymentDate: persisted?.lastPaymentDate || base.lastPaymentDate,
        nextDueDate: hasSocialRecoveryLifecycle(withLedger) && persisted ? persisted.nextDue : (persisted?.nextDue || base.nextDueDate),
        // El saldo y sus períodos vienen de la misma ficha; una RPC anterior no lo pisa.
        outstandingBalance: base.outstandingBalance,
      };
    }
    return withLedger;
  }, [member, persisted, remoteFicha, remote, familyPlanState.plan]);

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
    const documented = Array.isArray(memberForDebt.feeLedgerLines);
    const debt = stored > 0.01
      ? appMonthlyDebtForMember({ ...memberForDebt, outstandingBalance: stored }, { today, documentedOnly: documented })
      : null;
    const preview = collectionPreview(
      stored > 0.01 ? { ...memberForDebt, outstandingBalance: stored } : memberForDebt,
      today,
    );

    // Ficha en 0 sin obligaciones: no arrastrar monthsBehind del RPC ni del historial.
    const monthsBehind = financed
      ? (preview.periods || []).filter(row => row.kind === 'overdue').length
      // Los meses saldados entre cuotas abiertas no son nuevos meses adeudados.
      : stored > 0.01 && (documented || debt?.frozenHistorical)
      ? Math.max(0, Number(debt?.monthsBehind) || 0)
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

  const pending = Boolean(isSupabaseConfigured && (
    !familyPlanState.ready || (memberKey && !memberForHistory?.id) || loading || remote?.error
  ));

  return {
    summary,
    history,
    member: memberForHistory,
    familyPlanState,
    loading,
    error: remote?.error || familyPlanState.error || '',
    pending,
    lateLabel: formatMonthsBehind(summary.monthsBehind),
    behind: !pending
      && !isDuesExemptMember(memberForHistory)
      && ((summary.monthsBehind || 0) > 0 || (summary.outstanding || 0) > 0.01),
  };
}
