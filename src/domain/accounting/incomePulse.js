import { getAccountById } from './chartOfAccounts';
import { normalizeLines } from './journal';
import { todayISODateAR } from '../../lib/arDate';

const BUCKETS = [
  { id: 'cuotas', label: 'Cuotas', test: /cuota|social|amet|d[eé]bito/i },
  { id: 'reservas', label: 'Reservas', test: /reserv|alquiler|sal[oó]n|cancha|instalaci/i },
  { id: 'pileta', label: 'Pileta', test: /pilet|canon/i },
  { id: 'colonia', label: 'Colonia', test: /colonia/i },
  { id: 'porteria', label: 'Portería', test: /porter|estacionamiento|cantina|concesi/i },
  { id: 'otros', label: 'Otros', test: null },
];

const SOURCE_BUCKET = {
  cuotas: 'cuotas',
  conciliacion_cuotas: 'cuotas',
  cuotas_rectificacion: 'cuotas',
  pileta: 'pileta',
  reservas: 'reservas',
  eventos: 'reservas',
  colonia: 'colonia',
};

export function incomeBucket(label) {
  const text = String(label || '');
  const hit = BUCKETS.find((bucket) => bucket.test && bucket.test.test(text));
  return hit ? hit.id : 'otros';
}

function bucketFor(entry, accountName) {
  const source = String(entry?.sourceModule || entry?.source_module || '');
  if (SOURCE_BUCKET[source]) return SOURCE_BUCKET[source];
  const concept = `${entry?.concept || ''} ${entry?.description || ''}`;
  if (/pilet/i.test(concept)) return 'pileta';
  const text = `${accountName || ''} ${concept}`;
  if ((source === 'otros_ingresos' || source === 'concessions') && /porter|estacionamiento/i.test(text)) {
    return 'porteria';
  }
  return incomeBucket(text);
}

function arDay(value) {
  const raw = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) {
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  }
  return raw.slice(0, 10);
}

function inScope(day, scope, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  if (scope === 'month') return day.slice(0, 7) === today.slice(0, 7);
  return day === today;
}

function roundMoney(amount) {
  return Math.round((Number(amount) || 0) * 100) / 100;
}

/** Tope redondo del dial, siempre por encima de lo entrado. */
export function gaugeCeiling(total) {
  const amount = Math.max(0, Number(total) || 0);
  const steps = [20000, 50000, 100000, 250000, 500000, 1000000, 2500000, 5000000, 10000000];
  for (const step of steps) {
    if (amount <= step) return step;
  }
  return Math.ceil(amount / 5000000) * 5000000;
}

/**
 * Dinero que entró en el día o en el mes, desglosado.
 * Prefiere créditos a cuentas de ingreso del diario. El rubro sale del origen
 * del asiento: la pileta usa la cuenta de reservas y no es alquiler.
 */
export function incomePulse({
  journalEntries = [],
  chartOfAccounts = [],
  cashMovements = [],
  scope = 'day',
  today = todayISODateAR(),
} = {}) {
  const period = scope === 'month' ? 'month' : 'day';
  const day = arDay(today) || todayISODateAR();
  const sums = new Map(BUCKETS.map((bucket) => [bucket.id, 0]));
  const seen = new Set();
  let fromJournal = false;

  for (const entry of journalEntries || []) {
    if (entry?.status === 'draft' || entry?.status === 'void') continue;
    const date = arDay(entry.date || entry.entry_date || entry.postedAt);
    if (!inScope(date, period, day)) continue;
    const lines = normalizeLines(entry.lines || [], chartOfAccounts);
    lines.forEach((line, index) => {
      const credit = Number(line.credit) || 0;
      if (credit <= 0) return;
      const account = getAccountById(chartOfAccounts, line.accountId)
        || (chartOfAccounts || []).find((row) => row.name === line.accountId);
      if (account?.accountType !== 'income') return;
      const key = `${entry.id || date}-${line.accountId}-${index}`;
      if (seen.has(key)) return;
      seen.add(key);
      fromJournal = true;
      const id = bucketFor(entry, account.name);
      sums.set(id, (sums.get(id) || 0) + credit);
    });
  }

  if (!fromJournal) {
    for (const row of cashMovements || []) {
      const type = String(row?.movementType || 'income');
      if (type === 'expense' || type === 'transfer_out') continue;
      const amount = Number(row?.amount) || 0;
      if (amount <= 0) continue;
      const date = arDay(row.date || row.createdAt);
      if (!inScope(date, period, day)) continue;
      const key = String(row?.accessinId ?? row?.id ?? '');
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      const id = incomeBucket(row?.concept);
      sums.set(id, (sums.get(id) || 0) + amount);
    }
  }

  const parts = BUCKETS
    .map((bucket) => ({
      id: bucket.id,
      label: bucket.label,
      amount: roundMoney(sums.get(bucket.id) || 0),
    }))
    .filter((part) => part.amount > 0);
  const total = roundMoney(parts.reduce((sum, part) => sum + part.amount, 0));

  return {
    scope: period,
    day,
    total,
    ceiling: gaugeCeiling(total),
    parts,
    source: fromJournal ? 'diario' : (parts.length ? 'caja' : 'vacio'),
  };
}
