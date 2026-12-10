import { money } from '../money.js';
import { duesMonthLabel } from './duesImputations.js';

const EPS = 0.009;
const FLAG_LABELS = {
  accumulated: 'Hay saldos acumulados que no equivalen a una cuota mensual.',
  after_baja: 'Hay períodos posteriores a la baja que requieren revisión.',
  contradictory_category: 'La categoría histórica difiere de la categoría de la ficha.',
  missing_baja: 'Falta verificar la fecha de baja.',
  non_social: 'El antecedente contiene conceptos que pueden no ser cuota social.',
  opening_balance: 'Hay un saldo de apertura sin distribución mensual.',
  partial_payment: 'Hay pagos parciales que requieren verificar el remanente.',
  surcharge_explained: 'Los recargos históricos se muestran por separado.',
};

function memberNumber(value) {
  return String(value ?? '').replace(/\D/g, '').replace(/^0+/, '');
}

function periodOf(value) {
  const raw = String(value || '').trim();
  const period = /^\d{4}-(0[1-9]|1[0-2])(?:-\d{2})?$/.test(raw) ? raw.slice(0, 7) : '';
  return period && period > '1900-01' ? period : '';
}

function labelForPeriod(period) {
  return period ? duesMonthLabel(`${period}-10`) : 'Sin período identificado';
}

function text(value) {
  return String(value ?? '').trim();
}

function finiteAmount(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value))
    ? money(value) : null;
}

function ledgerPeriod(line) {
  const explicit = periodOf(line?.periodYm || line?.period);
  if (explicit) return explicit;
  const type = text(line?.type || line?.type_label || line?.typeLabel);
  const description = text(line?.description);
  const source = text(line?.source);
  // A posting date does not assign an administrative/opening balance to a month.
  const adjustment = /ajust|saldo anterior|saldo hist[oó]rico|apertura|conciliaci|regulariz/i.test(type)
    || /connect_admin_reconciliation/i.test(source)
    || (!/cuota|recargo|tenis/i.test(type)
      && /ajuste administrativo|saldo hist[oó]rico|saldo anterior|apertura/i.test(description));
  if (adjustment) return '';
  const dated = periodOf(line?.date || line?.line_date || line?.lineDate);
  if (dated) return dated;
  const named = description.toLowerCase().match(/\b(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b(?:\s+(?:de|del))?\s+(20\d{2})\b/);
  if (!named) return '';
  const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const month = months.indexOf(named[1] === 'setiembre' ? 'septiembre' : named[1]) + 1;
  return `${named[2]}-${String(month).padStart(2, '0')}`;
}

function currentRows(member, ledgerLines, balance) {
  if (!(balance > EPS)) return [];
  const number = memberNumber(member?.memberId || member?.memberNumber);
  const seen = new Set();
  return (Array.isArray(ledgerLines) ? ledgerLines : []).flatMap((line, index) => {
    if (!line || !(money(line.pending) > EPS)) return [];
    const lineNumber = memberNumber(line.memberNumber || line.member_number);
    if (lineNumber && lineNumber !== number) return [];
    if (line.id && seen.has(String(line.id))) return [];
    if (line.id) seen.add(String(line.id));
    const period = ledgerPeriod(line);
    return [{
      key: `ledger:${line.id || index}`,
      period,
      periodLabel: labelForPeriod(period),
      concept: text(line.type || line.type_label || line.typeLabel) || 'Movimiento registrado',
      amount: money(line.amount),
      collected: money(line.collected),
      pending: money(line.pending),
      status: 'Pendiente en el libro',
      detail: text(line.description),
    }];
  }).sort((a, b) => (a.period || '9999').localeCompare(b.period || '9999'));
}

function historyFor(member, plan, corte, balance) {
  const number = memberNumber(member?.memberId || member?.memberNumber);
  const samePlan = plan && number && memberNumber(plan.member_number) === number
    && member?.id && String(plan.member_id || '') === String(member.id);
  const source = samePlan ? plan : null;
  if (!source && !corte) return null;

  const rawFlags = Array.isArray(source?.flags) ? source.flags : [];
  const flags = [...new Set(rawFlags.map(flag => FLAG_LABELS[flag]
    || `Observación del antecedente: ${text(flag).replace(/_/g, ' ')}.`))];
  const rows = [];
  const seen = new Set();
  const periods = new Set();
  let repeatedPeriod = false;
  for (const row of Array.isArray(source?.periods) ? source.periods : []) {
    if (!row || finiteAmount(row.capital) === null || Math.abs(money(row.capital)) <= EPS) continue;
    const period = periodOf(row.period);
    const amount = money(row.capital);
    const kind = text(row.lineKind);
    // Identical repeated source records are not another obligation. Different
    // records in one month remain visible and are explicitly marked for review.
    const identity = JSON.stringify([text(row.period), amount, kind, text(row.evidence), row.blocked, row.complete]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (period && periods.has(period)) repeatedPeriod = true;
    if (period) periods.add(period);
    const detail = [];
    if (kind === 'accumulated') detail.push('El período identifica el registro; el importe puede reunir más de un cargo.');
    if (kind === 'partial') detail.push('Saldo parcial informado en el antecedente.');
    if (row.evidence === 'deudas-mes') detail.push('Detalle mensual de LILA.');
    if (!period) detail.push('El archivo no identifica un período mensual válido.');
    rows.push({
      key: `history:${rows.length}:${period || 'unassigned'}`,
      period,
      periodLabel: labelForPeriod(period),
      concept: kind === 'accumulated' ? 'Saldo acumulado'
        : kind === 'partial' ? 'Saldo parcial'
          : kind === 'monthly' ? 'Cuota histórica' : 'Capital histórico',
      amount,
      status: row.blocked === true || row.complete === false || kind === 'accumulated'
        ? 'Pendiente de revisión' : 'Antecedente documentado',
      detail: detail.join(' '),
    });
  }
  rows.sort((a, b) => (a.period || '9999').localeCompare(b.period || '9999'));
  if (repeatedPeriod) flags.push('Hay más de un registro para el mismo período; deben revisarse antes de cobrar.');

  const periodsCapital = money(rows.reduce((sum, row) => sum + row.amount, 0));
  const capital = finiteAmount(corte?.capital) ?? finiteAmount(source?.original_capital) ?? periodsCapital;
  const surcharge = finiteAmount(corte?.recargos) ?? finiteAmount(source?.original_surcharge) ?? 0;
  const interest = finiteAmount(corte?.intereses) ?? 0;
  const sourceUnallocated = finiteAmount(corte?.sinImputar) ?? 0;
  const historicalCredit = money(Math.max(0, -sourceUnallocated));
  const total = finiteAmount(corte?.total) ?? money(capital + surcharge + interest + sourceUnallocated);
  const addUnassigned = (key, concept, amount, detail) => {
    if (Math.abs(amount) <= EPS) return;
    rows.push({
      key,
      period: '',
      periodLabel: 'Sin período identificado',
      concept,
      amount,
      status: 'Antecedente histórico',
      detail,
    });
  };
  addUnassigned('history:surcharge', 'Recargos históricos', surcharge,
    'Importe histórico sin distribución mensual. No autoriza un nuevo recargo.');
  addUnassigned('history:interest', 'Intereses históricos', interest,
    'Importe histórico sin distribución mensual. No autoriza un nuevo interés.');
  // El crédito del corte ya está incluido en el total neto: se repone sólo para
  // explicar el capital sin detalle y se deduce una vez en su propia fila.
  const unallocated = money(Math.max(0, total + historicalCredit - periodsCapital - surcharge - interest));
  addUnassigned('history:unallocated', 'Saldo histórico sin período identificado', unallocated,
    'Parte del antecedente que todavía no tiene detalle mensual.');
  addUnassigned('history:credit', 'Crédito histórico incluido en el total', -historicalCredit,
    'Importe acreedor informado en el corte de LILA, ya descontado del total histórico.');
  const documentedTotal = money(rows.reduce((sum, row) => sum + row.amount, 0));
  if (Math.abs(total - documentedTotal) > EPS) {
    flags.push('La suma del detalle histórico difiere del total del antecedente. Requiere conciliación.');
  }
  return {
    rows,
    capital,
    surcharge,
    interest,
    credit: historicalCredit,
    unallocated,
    total,
    documentedTotal,
    difference: money(Math.max(balance, 0) - total),
    builtAt: source?.built_at || corte?.corte || null,
    flags,
    blockReason: text(source?.block_reason),
  };
}

/**
 * Read-only explanation of the account. The historical plan is a snapshot,
 * never an input to collection, discounts, balance writes or reinstatement.
 */
export function reinstatementDebtBreakdown(member, { ledgerLines = [], corte = null, plan = null } = {}) {
  const balance = money(member?.outstandingBalance);
  const number = memberNumber(member?.memberId || member?.memberNumber);
  const principalNumber = memberNumber(member?.familyPrincipalNumber || member?.meta?.familyPrincipalNumber) || number;
  const rows = currentRows(member, ledgerLines, balance);
  const total = money(rows.reduce((sum, row) => sum + row.pending, 0));
  return {
    balance,
    current: { rows, total, difference: money(Math.max(balance, 0) - total) },
    history: historyFor(member, plan, corte, balance),
    principalNumber,
    isDependent: Boolean(number && principalNumber && number !== principalNumber),
  };
}
