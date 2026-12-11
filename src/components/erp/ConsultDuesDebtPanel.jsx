import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, Search, AlertTriangle, Loader2 } from 'lucide-react';
import { accessinHistoryForMember } from '../../domain/accounting/accessinMemberHistory';
import { ordinaryDuesMember } from '../../domain/members/familyReinstatementPlan';
import { todayISODateAR } from '../../lib/arDate';
import { downloadDuesDebtPdf } from '../../domain/accounting/exportDuesDebtPdf';
import {
  memberMatchesDirectoryQuery,
  memberNumberOf,
  rankMemberSearchHit,
  isFamilyDependent,
} from '../../domain/members/households';
import { isDuesExemptMember } from '../../domain/members/dues';
import {
  buildOperationalDuesStanding,
} from '../../domain/members/operationalDuesStanding';
import { isSupabaseConfigured } from '../../lib/supabase';
import { feeLedgerLineIsUnassignedAdjustment } from '../../domain/members/duesCollectObligations';
import { requireSnapshots } from '../../data/snapshots';
import HistoricalDebtAdjustment from './HistoricalDebtAdjustment';
import HistoricalDebtPicker from './HistoricalDebtPicker';
import * as repos from '../../data/repos';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';
import { useOptionalAuth } from '../../context/AuthContext';
import { canManageFrozenDuesAgreement } from '../../domain/auth/roles';
import MemberDuesCorrectionModal from '../admin/MemberDuesCorrectionModal';

function formatMoney(n) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(n) || 0);
}

function padNro(value) {
  const raw = String(value || '').replace(/\D/g, '');
  if (!raw) return '—';
  return raw.padStart(5, '0');
}

export default function ConsultDuesDebtPanel({
  members = [],
  accountEntries = [],
  onBack,
  manageHistorical = false,
  onBalanceChanged,
  formatCurrency = formatMoney,
}) {
  const auth = useOptionalAuth();
  const canCorrectDebt = isSupabaseConfigured && canManageFrozenDuesAgreement(auth);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [remoteHits, setRemoteHits] = useState([]);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [lastAdjustment, setLastAdjustment] = useState(null);
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [correctionMember, setCorrectionMember] = useState(null);
  const memberRevision = useMemberDataRevision(selected);
  const selectedUpdatedAt = (members || []).find(row => row.id && row.id === selected?.id)?.updatedAt
    || selected?.updatedAt;
  const snapshot = result?.selected === selected && result?.attempt === attempt
    && result?.revision === memberRevision && result?.updatedAt === selectedUpdatedAt ? result : null;
  useEffect(() => {
    if (typeof repos.invalidateMemberSearchCache === 'function') {
      repos.invalidateMemberSearchCache();
    }
  }, []);

  useEffect(() => {
    if (!selected || !isSupabaseConfigured) return undefined;
    let cancelled = false;
    async function loadAccount() {
      const number = memberNumberOf(selected);
      if ('getMemberFinancialSnapshot' in repos && typeof repos.getMemberFinancialSnapshot === 'function') {
        const id = selected.id || (await repos.getMemberByNumber(number))?.id;
        if (!id) throw new Error('No se encontró la ficha del socio.');
        const full = await repos.getMemberFinancialSnapshot(id);
        if (!full?.id) throw new Error('No se pudo leer la cuenta actual del socio.');
        if ((full.feeLedgerLines || []).some(line => line.pending > 0 && feeLedgerLineIsUnassignedAdjustment(line))) {
          await requireSnapshots(['accessinDetailedCurrentAccounts']);
        }
        return full;
      }
      const full = selected.id
        ? await repos.getMember(selected.id, { withPayments: true })
        : await repos.getMemberByNumber(number, { withPayments: true });
      if (!full?.id) throw new Error('No se encontró la ficha del socio.');
      const [feeLedgerLines, settledSocialDueOns, duesPeriodAdjustments, frozenDuesAgreement,
        duesPaymentPlan, familyReinstatementPlan] = await Promise.all([
        repos.listFeeLedgerLinesByMemberNumber(memberNumberOf(full)),
        repos.listSettledSocialDueOns(full.id),
        repos.listDuesPeriodAdjustments(full.id),
        repos.listFrozenDuesAgreement(full.id),
        repos.listMemberPaymentPlan(full.id),
        repos.getFamilyReinstatementPlan(full.id),
      ]);
      if (feeLedgerLines.some(line => line.pending > 0 && feeLedgerLineIsUnassignedAdjustment(line))) {
        await requireSnapshots(['accessinDetailedCurrentAccounts']);
      }
      return {
        ...full, feeLedgerLines, settledSocialDueOns, duesPeriodAdjustments,
        frozenDuesAgreement, duesPaymentPlan, familyReinstatementPlan,
        meta: { ...(full.meta || {}), frozenDuesAgreement: frozenDuesAgreement || null },
      };
    }
    loadAccount().then(member => {
      if (!cancelled) setResult({ selected, attempt, member, revision: memberRevision, updatedAt: selectedUpdatedAt });
    }).catch(err => {
      if (!cancelled) setResult({ selected, attempt, revision: memberRevision, updatedAt: selectedUpdatedAt,
        error: err?.message || 'No se pudo consultar la cuenta.' });
    });
    return () => { cancelled = true; };
  }, [selected, selectedUpdatedAt, memberRevision, attempt]);

  useEffect(() => {
    if (selected) return undefined;
    const needle = query.trim();
    const digits = needle.replace(/\D/g, '');
    const enough = needle.length >= 2 || digits.length >= 3;
    if (!enough || !isSupabaseConfigured) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setRemoteBusy(true);
      repos.searchMembersDirectory(needle, { limit: 14, signal: controller.signal })
        .then((rows) => {
          if (!cancelled) setRemoteHits(rows || []);
        })
        .catch(() => {
          if (!cancelled) setRemoteHits([]);
        })
        .finally(() => {
          if (!cancelled) setRemoteBusy(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, selected]);

  const suggestions = useMemo(() => {
    if (selected) return [];
    const q = query.trim();
    if (!q) return [];
    const local = (members || [])
      .filter((m) => memberMatchesDirectoryQuery(m, q))
      .toSorted((a, b) => rankMemberSearchHit(a, q) - rankMemberSearchHit(b, q))
      .slice(0, 14);
    const byId = new Map(local.map((m) => [String(m.memberId), m]));
    for (const row of remoteHits) {
      const id = String(row.memberId || '');
      if (id) byId.set(id, { ...(byId.get(id) || {}), ...row });
    }
    return [...byId.values()]
      .toSorted((a, b) => rankMemberSearchHit(a, q) - rankMemberSearchHit(b, q))
      .slice(0, 14);
  }, [members, query, remoteHits, selected]);

  const account = isSupabaseConfigured ? snapshot?.member : selected;
  const asOf = todayISODateAR();
  const standing = useMemo(() => {
    if (!account) return null;
    const nro = memberNumberOf(account);
    const entries = (accountEntries || []).filter((row) => {
      const id = String(row?.memberNumber || row?.memberId || '');
      return id && (id === String(nro) || id === String(account.memberId));
    });
    const member = ordinaryDuesMember({ ...account, accessinHistory: accessinHistoryForMember(account) });
    return buildOperationalDuesStanding(member, {
      today: new Date(asOf + 'T12:00:00'),
      entries,
      documentedOnly: true,
    });
  }, [account, accountEntries, asOf]);
  const debt = standing?.debt;
  const pick = (row) => {
    const fromPadron = (members || []).find((m) => String(m.memberId) === String(row.memberId));
    const full = { ...(fromPadron || {}), ...row };
    setLastAdjustment(null);
    setResult(null);
    setRemoteHits([]);
    setRemoteBusy(false);
    setSelected(full);
    setQuery(`${padNro(memberNumberOf(full) || full.memberId)} · ${full.name || ''}`.trim());
    setError('');
  };

  const clearPick = () => {
    setSelected(null);
    setQuery('');
    setError('');
  };

  const download = async () => {
    if (!account || !standing) return;
    setBusy(true);
    setError('');
    try {
      const printableDebt = !manageHistorical && debt?.reconciliationHold
        ? { ...debt, unallocated: 0, reconciliationHold: false }
        : debt;
      await downloadDuesDebtPdf({ member: account, debt: printableDebt, asOf: new Date(asOf + 'T12:00:00') });
    } catch (err) {
      setError(err?.message || 'No se pudo generar el PDF.');
    } finally {
      setBusy(false);
    }
  };

  const months = debt?.months || [];
  const debtTotal = Number(standing?.totalExigible) || 0;
  const exempt = account && isDuesExemptMember(account);
  const hasDebt = debtTotal > 0.009;
  const clear = standing?.clear;
  const historical = standing?.historical;
  const reviewMonths = historical?.periods || [];
  const sealLabel = standing?.seal;

  return (
    <div className="fade-in cuotas-panel consult-dues-debt-panel">
      <div className="cuotas-toolbar cuotas-toolbar--local">
        {onBack ? (
          <button type="button" className="cuotas-back" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden />
            Volver
          </button>
        ) : null}
      </div>

      <header className="consult-debt-head">
        <div>
          <p className="consult-debt-kicker">Cuota social</p>
          <h3 className="consult-debt-title">Consultar deuda</h3>
          <p className="consult-debt-meta">
            Buscá un socio y descargá el PDF con el capital de cada mes y los intereses (recargo 10 %).
          </p>
        </div>
        {sealLabel ? (
          <span className={`consult-debt-seal${hasDebt ? ' is-debt' : ''}`}>
            {sealLabel}
          </span>
        ) : null}
      </header>

      {error ? <p className="mb-folio-status is-error" role="alert">{error}</p> : null}

      <section className="consult-debt-search supplier-pay-import-block">
        <label className="consult-debt-search-label" htmlFor="consult-debt-q">
          <Search size={15} aria-hidden />
          Buscar socio
          {remoteBusy ? <Loader2 size={14} className="spin" aria-label="Buscando…" /> : null}
        </label>
        <input
          id="consult-debt-q"
          className="form-input"
          value={query}
          onChange={(e) => {
            setRemoteHits([]);
            setRemoteBusy(false);
            setQuery(e.target.value);
            setSelected(null);
            setError('');
          }}
          placeholder="Nº de socio o nombre"
          autoComplete="off"
        />
        {!selected && manageHistorical && isSupabaseConfigured ? <HistoricalDebtPicker onPick={pick} /> : null}
        {suggestions.length > 0 ? (
          <ul className="consult-debt-suggest">
            {suggestions.map((row) => {
              const nro = padNro(memberNumberOf(row) || row.memberId);
              return (
                <li key={row.memberId || nro}>
                  <button type="button" onClick={() => pick(row)}>
                    <strong>{nro}</strong>
                    <span>{row.name}</span>
                    <em>{row.outstandingBalance != null ? 'Saldo de ficha ' + formatCurrency(row.outstandingBalance) : null}</em>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {!selected && query.trim().length >= 2 && !remoteBusy && suggestions.length === 0 ? (
          <p className="consult-debt-hint">No hay coincidencias para «{query.trim()}».</p>
        ) : null}
      </section>

      {selected ? (
        <section className="consult-debt-result supplier-pay-import-block">
          <div className="consult-debt-result-head">
            <div>
              <h4>
                {padNro(memberNumberOf(selected) || selected.memberId)}
                {' · '}
                {selected.name}
              </h4>
              <p>
                {debt?.socialFee || selected.tier || '—'}
                {debt?.standing ? ` · ${debt.standing}` : null}
                {exempt ? ' · No abona cuota' : null}
              </p>
            </div>
            <div className="consult-debt-actions">
              {canCorrectDebt && account && !exempt && !isFamilyDependent(account) ? (
                <button type="button" className="btn btn-secondary consult-debt-action-btn" onClick={() => setCorrectionMember(account)}>
                  Corregir deuda
                </button>
              ) : null}
              <button type="button" className="btn btn-secondary consult-debt-action-btn" onClick={clearPick}>
                Cambiar socio
              </button>
              <button
                type="button"
                className="btn btn-primary consult-debt-action-btn"
                disabled={busy || !standing}
                onClick={() => { void download(); }}
              >
                <Download size={15} aria-hidden />
                {busy ? 'Generando…' : 'Descargar PDF'}
              </button>
            </div>
          </div>

          {lastAdjustment && lastAdjustment.memberNumber === String(selected.memberId) && (
            <p role="status">Ajuste histórico registrado por {formatCurrency(lastAdjustment.amount)}. Saldo de ficha: {formatCurrency(lastAdjustment.after)}.</p>
          )}
          {snapshot?.error ? (
            <div role="alert" className="consult-debt-note">
              {snapshot.error}
              <button type="button" className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>Reintentar</button>
            </div>
          ) : !standing ? (
            <p role="status" className="consult-debt-hint">Consultando cuotas y pagos…</p>
          ) : exempt ? (
            <p className="consult-debt-empty">
              Vitalicio, fundador o comisión: no genera deuda de cuota social.
            </p>
          ) : clear ? (
            <>
              <div className="consult-debt-kpis">
                <div>
                  <span>Capital exigible</span>
                  <strong className="tabular-nums">{formatCurrency(0)}</strong>
                </div>
                <div>
                  <span>Intereses exigibles</span>
                  <strong className="tabular-nums">{formatCurrency(0)}</strong>
                </div>
                <div>
                  <span>Total exigible</span>
                  <strong className="tabular-nums">{formatCurrency(0)}</strong>
                </div>
              </div>
              <p className="consult-debt-empty">
                {standing?.kind === 'credit'
                  ? `Saldo a favor: ${formatCurrency(standing.creditBalance || standing.credit || 0)}.`
                  : 'Estado operativo: Al día. Sin deuda de cuota social exigible.'}
              </p>
              {manageHistorical && reviewMonths.length ? (
                <div className="table-responsive" style={{ marginTop: '0.85rem' }}>
                  <h4 className="consult-debt-title" style={{ fontSize: '1rem', marginBottom: '0.5rem' }}>
                    Conciliación histórica
                  </h4>
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Período</th>
                        <th>Pendiente auxiliar</th>
                        <th>Estado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {reviewMonths.map((row) => (
                        <tr key={row.lineId || row.periodYm}>
                          <td>{row.periodYm}</td>
                          <td className="tabular-nums">{formatCurrency(row.pending)}</td>
                          <td>{row.statusLabel || row.label}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="consult-debt-note">
                    <AlertTriangle size={14} aria-hidden />
                    {historical?.note
                      || 'Pendiente de conciliación histórica. No es deuda exigible confirmada. Tesorería revisa el origen (Lila / Macro Click / débitos).'}
                  </p>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <div className="consult-debt-kpis">
                <div>
                  <span>Capital</span>
                  <strong>{formatCurrency(standing.capitalExigible)}</strong>
                </div>
                <div>
                  <span>Intereses</span>
                  <strong>{formatCurrency(standing.interestExigible)}</strong>
                </div>
                {manageHistorical && debt && Number(debt.unallocated) > 0.009 ? (
                  <div>
                    <span>Saldo pendiente de conciliación · fuera del total</span>
                    <strong>{formatCurrency(debt.unallocated)}</strong>
                  </div>
                ) : null}
                <div className="is-total">
                  <span>Total exigible</span>
                  <strong>{formatCurrency(debtTotal)}</strong>
                </div>
              </div>

              {manageHistorical && isSupabaseConfigured && debt?.reconciliationHold && (
                <HistoricalDebtAdjustment key={account.id} account={account} visibleAmount={debt.unallocated}
                  formatCurrency={formatCurrency} onRefresh={() => setAttempt(n => n + 1)}
                  onApplied={adjustment => {
                    setLastAdjustment(adjustment);
                    onBalanceChanged?.(adjustment);
                    repos.invalidateMemberSearchCache();
                    setAttempt(n => n + 1);
                  }} />
              )}
              {debt?.reviewPeriods?.length > 0 ? (
                <p className="consult-debt-note">Períodos en revisión, fuera del total: {debt.reviewPeriods.join(', ')}.</p>
              ) : null}
              <div className="table-responsive">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Período</th>
                      <th>Capital</th>
                      <th>Intereses</th>
                      <th>Subtotal</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ color: 'var(--text-muted)' }}>
                          Sin cuotas pendientes con período identificado.
                        </td>
                      </tr>
                    ) : months.map((row) => {
                      const sub = (Number(row.capital) || 0) + (Number(row.interest) || 0);
                      return (
                        <tr key={row.periodKey || row.periodLabel}>
                          <td>{row.periodLabel}</td>
                          <td className="tabular-nums">{formatCurrency(row.capital)}</td>
                          <td className="tabular-nums">{formatCurrency(row.interest)}</td>
                          <td className="tabular-nums" style={{ fontWeight: 700 }}>{formatCurrency(sub)}</td>
                          <td>{row.partial ? 'Pago parcial' : 'Pendiente'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <p className="consult-debt-note">
                <AlertTriangle size={14} aria-hidden />
                {debt?.frozenHistorical
                  ? 'Deuda histórica con importe congelado por autorización administrativa. No se aplican actualizaciones ni recargos a los períodos incluidos en el acuerdo.'
                  : 'Intereses = recargo del 10 % de cada mes vencido (desde el día 11). Solo cuota social.'}
              </p>
            </>
          )}
        </section>
      ) : (
        <p className="consult-debt-hint">Escribí el número o el nombre del socio para ver la deuda.</p>
      )}
      {correctionMember ? <MemberDuesCorrectionModal member={correctionMember} formatCurrency={formatCurrency}
        onClose={() => setCorrectionMember(null)} onApplied={async result => {
          const fresh = 'getMemberFinancialSnapshot' in repos && typeof repos.getMemberFinancialSnapshot === 'function'
            ? await repos.getMemberFinancialSnapshot(correctionMember.id) : result.state?.member;
          if (!fresh?.id) throw new Error('No se pudo actualizar la cuenta corregida.');
          onBalanceChanged?.({ memberId: fresh.id, memberNumber: String(memberNumberOf(fresh)),
            before: correctionMember.outstandingBalance, after: fresh.outstandingBalance, member: fresh });
          setLastAdjustment(null); setSelected(fresh); setCorrectionMember(null);
          setAttempt(value => value + 1);
        }} /> : null}
    </div>
  );
}
