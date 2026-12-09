import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Banknote, ChevronDown } from 'lucide-react';
import { buildWhatsAppDuesUrl, duesDueMoment } from '../../domain/members/dues';
import { memberNumberOf } from '../../domain/members/households';
import { todayISODateAR } from '../../lib/arDate';
import { formatCurrency } from '../../domain/accounting/journal';
import {
  appOwnsFeePeriod,
  findFeePeriodForMonth,
  resolveFeePeriods,
} from '../../domain/accounting/feeBilling';
import { liquidatedTotalForMonth } from '../../domain/accounting/feePeriodLiquidation';
import { collectDeltaAfterCut, composeClubFinance, dueCollectBoard, duesCollectionFromMonthlySummary, financeFromMonthlySummary, freshMonthCollectBoard, lilaBookCutDate, lilaContabilidadFromSnapshots } from '../../domain/accounting/opsFinanceSnapshot';
import { monthlyBalanceSeed } from '../../domain/accounting/monthlyBalance';
import { monthlyBalanceSummarySeed } from '../../domain/accounting/monthlyBalanceSummary';
import {
  detailedCcSeed,
  listUnpaidFeeMembersForPeriod,
  listUnpaidFeeMembersFromFeePeriod,
} from '../../domain/accounting/detailedCurrentAccounts';
import { cashSeed, cashMovementsSeed } from '../../domain/accounting/cashLedger';
import { cobranzasSeed } from '../../domain/accounting/cobranzas';
import { useSnapshotSeed } from '../../hooks/useSnapshots';
import { snapshotStatus } from '../../data/snapshots';

const LILA_MONEY_LIGHT = [
  'accessinMonthlyBalance',
  'accessinMonthlyBalanceSummary',
  'accessinCashSnapshot',
];
const LILA_MONEY_SNAPSHOTS = [
  ...LILA_MONEY_LIGHT,
  'accessinDetailedCurrentAccounts',
  'accessinCashMovements',
  'accessinCobranzas',
];

function readLilaMoney() {
  const summary = monthlyBalanceSummarySeed();
  const currentMonth = financeFromMonthlySummary({
    snapshot: summary.ACCESSIN_MONTHLY_BALANCE_SUMMARY_SNAPSHOT,
    sections: summary.ACCESSIN_MONTHLY_BALANCE_SUMMARY_SECTIONS,
  });
  const detailed = lilaContabilidadFromSnapshots({
    monthlySnapshot: monthlyBalanceSeed().ACCESSIN_MONTHLY_BALANCE_SNAPSHOT,
    detailedSnapshot: detailedCcSeed().ACCESSIN_DETAILED_CC_SNAPSHOT,
    cashSnapshot: cashSeed().ACCESSIN_CASH_SNAPSHOT,
    cobranzas: cobranzasSeed().ACCESSIN_COBRANZAS,
  });
  if (!currentMonth) return detailed;
  return {
    ...currentMonth,
    lastIncomes: detailed?.lastIncomes || [],
  };
}

function WhatsAppLogo({ size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="#25D366"
        d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.435 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"
      />
    </svg>
  );
}

function membersByNumber(members = []) {
  const map = new Map();
  for (const member of members) {
    const key = memberNumberOf(member);
    if (key) map.set(key, member);
  }
  return map;
}

const UNPAID_PAGE = 40;

function DueUnpaidAmountLink({
  rows = [],
  to = '/panel/dues?resumen=unpaid',
  formatMoney = formatCurrency,
}) {
  const total = rows.reduce((sum, row) => sum + (Number(row.owed) || 0), 0);
  if (!rows.length) return null;
  return (
    <div className="due-unpaid due-unpaid-link">
      <b className="tabular-nums">{formatMoney(total)}</b>
      <Link className="btn btn-secondary btn-sm" to={to}>
        Cuotas
      </Link>
    </div>
  );
}

function DueUnpaidMonthList({
  rows = [],
  monthLabel = '',
  formatMoney = formatCurrency,
  members = [],
  embedded = false,
}) {
  const [open, setOpen] = useState(embedded);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(UNPAID_PAGE);
  const deferredQuery = useDeferredValue(query);
  const visible = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const digits = q.replace(/\D/g, '');
    if (!q) return rows;
    return rows.filter((row) => {
      const name = String(row.memberName || '').toLowerCase();
      const number = String(row.memberNumber || '');
      return name.includes(q) || (digits && number.includes(digits));
    });
  }, [rows, deferredQuery]);
  const roster = useMemo(() => membersByNumber(members), [members]);
  const totalOwed = useMemo(
    () => rows.reduce((sum, row) => sum + (Number(row.owed) || 0), 0),
    [rows],
  );
  const count = rows.length;
  const active = embedded || open;
  const shown = active ? visible.slice(0, limit) : [];
  const hasMore = active && visible.length > limit;
  if (count === 0) return null;

  const body = (
    <div className="due-unpaid-body">
      <label className="due-unpaid-search">
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setLimit(UNPAID_PAGE);
          }}
          placeholder="Buscar nombre o Nº"
          aria-label="Buscar en quienes no pagaron"
        />
      </label>
      <p className="due-unpaid-hint">
        {visible.length === count
          ? 'Lista completa del mes. Cobrar abre la ficha; WhatsApp manda el aviso.'
          : `${visible.length.toLocaleString('es-AR')} de ${count.toLocaleString('es-AR')}`}
      </p>
      <ol className="due-unpaid-list">
        {shown.map((row) => {
          const id = row.memberNumber;
          const member = roster.get(String(id).replace(/\D/g, '')) || roster.get(String(id));
          const profileTo = `/panel/members/${encodeURIComponent(id)}`;
          const wa = buildWhatsAppDuesUrl({
            name: member?.name || row.memberName,
            phone: member?.phone,
            amountDue: row.owed,
            dueDate: member?.nextDueDate || member?.dueDate,
          }, formatMoney);
          return (
            <li key={id || row.memberName} className="due-unpaid-row">
              <Link to={`${profileTo}?cobrar=1`} className="due-unpaid-who">
                <strong>{row.memberName}</strong>
                <span>Nº {id}</span>
              </Link>
              <b className="tabular-nums">{formatMoney(row.owed)}</b>
              <div className="due-unpaid-actions">
                <Link
                  className="admin-overdue-btn admin-overdue-btn--icon"
                  to={`${profileTo}?cobrar=1`}
                  state={{ cobrar: true, memberId: id, member }}
                  title={`Cobrar a ${row.memberName}`}
                  aria-label={`Cobrar a ${row.memberName}`}
                >
                  <Banknote size={16} aria-hidden="true" />
                </Link>
                {wa ? (
                  <a
                    className="admin-overdue-btn admin-overdue-btn--wa"
                    href={wa}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`WhatsApp ${member.phone}`}
                    aria-label={`WhatsApp a ${row.memberName}`}
                  >
                    <WhatsAppLogo size={18} />
                  </a>
                ) : (
                  <span className="admin-overdue-btn admin-overdue-btn--wa is-disabled" aria-hidden="true">
                    <WhatsAppLogo size={18} />
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {hasMore ? (
        <button
          type="button"
          className="admin-overdue-strip-all"
          onClick={() => setLimit((n) => n + UNPAID_PAGE)}
        >
          Mostrar más ({(visible.length - limit).toLocaleString('es-AR')})
        </button>
      ) : null}
    </div>
  );

  if (embedded) {
    return (
      <div className="due-unpaid is-embedded" aria-label={`${count} socios no pagaron`}>
        {body}
      </div>
    );
  }

  return (
    <details
      className="due-unpaid"
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        setOpen(next);
        if (!next) setLimit(UNPAID_PAGE);
      }}
    >
      <summary className="due-unpaid-summary">
        <i className="due-fold-arrow" aria-hidden="true">
          <ChevronDown size={18} strokeWidth={2.5} />
        </i>
        <span>
          {count === 1 ? '1 socio no pagó' : `${count.toLocaleString('es-AR')} socios no pagaron`}
          {monthLabel ? ` ${monthLabel}` : ''}
        </span>
        <b className="tabular-nums">{formatMoney(totalOwed)}</b>
      </summary>
      {open ? body : null}
    </details>
  );
}

export default function DuesDueBanner({
  enabled = true,
  today = todayISODateAR(),
  members = [],
  membersLoading = false,
  journalEntries = [],
  chartOfAccounts = [],
  feePeriods = [],
  tierCatalog = [],
  cashMovements = null,
  afterCollect = null,
  unpaidTo = '',
  unpaidHost,
}) {
  const moment = duesDueMoment(today);
  const deferredMembers = useDeferredValue(members);
  const [heavyMoney, setHeavyMoney] = useState(false);
  useEffect(() => {
    if (!enabled) return undefined;
    const arm = () => setHeavyMoney(true);
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(arm, { timeout: 1200 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(arm, 500);
    return () => window.clearTimeout(id);
  }, [enabled]);
  const rosterReady = (deferredMembers?.length || 0) > 0;
  const lilaCut = useSnapshotSeed(
    enabled ? (heavyMoney ? LILA_MONEY_SNAPSHOTS : LILA_MONEY_LIGHT) : [],
    readLilaMoney,
  );
  const money = useMemo(
    () => composeClubFinance({
      lila: lilaCut,
      members: deferredMembers,
      journalEntries,
      chartOfAccounts,
      feePeriods,
      today,
    }) || lilaCut,
    [lilaCut, deferredMembers, journalEntries, chartOfAccounts, feePeriods, today],
  );
  const monthKey = String(today).slice(0, 7);
  const seededMoves = useMemo(() => {
    const recent = cashSeed().ACCESSIN_CASH_SNAPSHOT?.recentMovements || [];
    const all = cashMovementsSeed().ACCESSIN_CASH_MOVEMENTS || [];
    return [...recent, ...all];
  }, [lilaCut]);
  const cashMoves = cashMovements || seededMoves;
  const periods = useMemo(() => resolveFeePeriods(feePeriods), [feePeriods]);
  // El balance del mes es el recaudado. Mientras no está, no se muestra un recuento
  // parcial: al llegar las fichas el mismo cobro se imputa y el número baja.
  const summaryState = snapshotStatus('accessinMonthlyBalanceSummary');
  const summarySettled = summaryState === 'ready' || summaryState === 'error';
  const board = useMemo(() => {
    const summarySnapshot = monthlyBalanceSummarySeed().ACCESSIN_MONTHLY_BALANCE_SUMMARY_SNAPSHOT;
    const lilaMonth = duesCollectionFromMonthlySummary({
      snapshot: summarySnapshot,
      sections: monthlyBalanceSummarySeed().ACCESSIN_MONTHLY_BALANCE_SUMMARY_SECTIONS,
      monthKey,
    });
    const delta = lilaMonth
      ? collectDeltaAfterCut({
        movements: cashMoves,
        members: deferredMembers,
        journalEntries,
        chartOfAccounts,
        feePeriods,
        monthKey,
        baseLiquidated: lilaMonth.liquidated,
        cutDate: lilaBookCutDate(cashSeed().ACCESSIN_CASH_SNAPSHOT, summarySnapshot),
      })
      : null;
    const live = !lilaMonth && summarySettled
      ? freshMonthCollectBoard({
        monthKey,
        feePeriods,
        movements: cashMoves,
        members: deferredMembers,
        journalEntries,
        chartOfAccounts,
        liquidated: liquidatedTotalForMonth(periods, monthKey, {
          members: deferredMembers,
          tierCatalog,
        }),
      })
      : null;
    return dueCollectBoard({
      lilaMonth,
      summarySettled,
      membersLoading: false,
      rosterReady: summarySettled,
      live,
      delta,
    });
  }, [
    rosterReady,
    membersLoading,
    summarySettled,
    deferredMembers,
    journalEntries,
    chartOfAccounts,
    feePeriods,
    cashMoves,
    monthKey,
    today,
    periods,
    tierCatalog,
    lilaCut,
  ]);
  const collected = board?.collected ?? 0;
  const liquidated = board?.liquidated ?? 0;
  const moneyReady = Boolean(board);
  const monthPeriod = useMemo(() => {
    const year = Number(monthKey.slice(0, 4));
    const month = Number(monthKey.slice(5, 7));
    return findFeePeriodForMonth(periods, year, month);
  }, [periods, monthKey]);
  // Desde nov-2026 la lista sale del pack liquidado en Supabase + padrón vivo.
  // Meses anteriores (migración LILA) pueden caer al snapshot Accessin.
  const unpaidRows = useMemo(() => {
    if (!enabled || !monthKey) return [];
    if (monthPeriod && appOwnsFeePeriod(monthPeriod)) {
      return listUnpaidFeeMembersFromFeePeriod(monthPeriod, deferredMembers);
    }
    return listUnpaidFeeMembersForPeriod(monthKey, undefined, deferredMembers);
  }, [enabled, monthKey, monthPeriod, deferredMembers]);
  if (!enabled) return null;

  // Anillo = recaudado / liquidado (misma regla del monto grande).
  const pending = Math.max(0, liquidated - collected);
  const rate = Number.isFinite(board?.rate)
    ? board.rate
    : (liquidated > 0 ? Math.round((collected / liquidated) * 100) : 0);
  const collectedTotal = moneyReady
    ? (
      (Number(board?.cuotaMes) || 0)
      + (Number(board?.atrasadas) || 0)
      + (Number(board?.posteriores) || 0)
      + (Number(board?.recargos) || 0)
      + (Number(board?.reservas) || 0)
      + (Number(board?.porteria) || 0)
    )
    : 0;
  const monthName = moment.monthName.charAt(0).toUpperCase() + moment.monthName.slice(1);
  const monthLabel = `${monthName} de ${moment.year}`;

  let dueLead = 'Faltan';
  let dueWhen = moment.daysUntil === 1 ? '1 día' : `${moment.daysUntil} días`;
  let dueDetail = `Vence el ${moment.dueDay}. Recargo desde el 11.`;
  if (moment.phase === 'today') {
    dueLead = 'Hoy';
    dueWhen = 'vence';
    dueDetail = 'Recargo 10% desde mañana.';
  } else if (moment.phase === 'after') {
    dueLead = 'En mora';
    dueWhen = moment.daysSince === 1 ? '1 día' : `${moment.daysSince} días`;
    dueDetail = `Venció el ${moment.dueDay}. Recargo 10%.`;
  }
  const dueLine = `${dueLead} · ${dueWhen} · ${dueDetail}`;

  return (
    <div className="due-collect-stack">
      <section className={`due-collect phase-${moment.phase}`} aria-label="Vencimiento y recaudación">
        <div className="due-collect-copy">
          <p className="due-collect-kicker">Recaudado total · {monthLabel}</p>
          <p className="due-collect-amount tabular-nums">
            {moneyReady ? formatCurrency(collectedTotal) : '\u00a0'}
          </p>
          <p className="due-collect-rest due-collect-due-note">{dueLine}</p>
        </div>
        <div className="due-collect-money">
          <p className="due-collect-kicker">Cuota recaudada · {monthLabel}</p>
          <p className="due-collect-amount tabular-nums">
            {moneyReady ? formatCurrency(collected) : '\u00a0'}
          </p>
          <p className="due-collect-rest">
            {moneyReady ? (
              <>
                de {formatCurrency(liquidated)} liquidado
                {liquidated > 0 ? ` · ${rate}%` : ''}
                {pending > 0 ? ` · falta ${formatCurrency(pending)}` : (liquidated > 0 && pending === 0 ? ' · cubierto' : '')}
              </>
            ) : '\u00a0'}
          </p>
          <div
            className="due-collect-track"
            role="meter"
            aria-valuenow={Math.min(100, Math.max(0, rate))}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${rate}% recaudado sobre lo liquidado`}
          >
            <span style={{ width: `${Math.min(100, Math.max(0, rate))}%` }} />
          </div>
          {moneyReady ? (
            <ul className="due-collect-lines" aria-label="Desglose del recaudado">
              <li><span>Cuota del mes</span><b className="tabular-nums">{formatCurrency(board.cuotaMes)}</b></li>
              <li><span>Atrasadas</span><b className="tabular-nums">{formatCurrency(board.atrasadas)}</b></li>
              <li><span>Adelantos</span><b className="tabular-nums">{formatCurrency(board.posteriores)}</b></li>
              <li><span>Recargos</span><b className="tabular-nums">{formatCurrency(board.recargos)}</b></li>
              <li><span>Salón</span><b className="tabular-nums">{formatCurrency(board.reservas)}</b></li>
              <li><span>Portería</span><b className="tabular-nums">{formatCurrency(board.porteria)}</b></li>
            </ul>
          ) : null}
        </div>
      </section>
      {typeof afterCollect === 'function'
        ? afterCollect({
          unpaidCount: unpaidRows.length,
          unpaidTotal: unpaidRows.reduce((sum, row) => sum + (Number(row.owed) || 0), 0),
          unpaidMonth: monthLabel,
          unpaidBody: unpaidRows.length ? (
            <DueUnpaidMonthList
              embedded
              rows={unpaidRows}
              monthLabel={monthLabel}
              members={deferredMembers}
            />
          ) : null,
        })
        : unpaidTo ? (
          unpaidHost
            ? createPortal(<DueUnpaidAmountLink rows={unpaidRows} to={unpaidTo} />, unpaidHost)
            : (unpaidHost === undefined ? <DueUnpaidAmountLink rows={unpaidRows} to={unpaidTo} /> : null)
        ) : (
          <>
            {afterCollect}
            <DueUnpaidMonthList
              rows={unpaidRows}
              monthLabel={monthLabel}
              members={deferredMembers}
            />
          </>
        )}
    </div>
  );
}
