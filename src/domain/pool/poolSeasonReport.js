/**
 * Lectura de la temporada de pileta: quién pagó, quién no, edades, días y medios.
 * No cobra. El canon no es la cuota social.
 */

import { isOperationalMember } from '../members/operationalVisibility';
import {
  familyPrincipalOf,
  isFamilyDependent,
  memberNumberOf,
} from '../members/households';
import { quoteHouseholdPoolSeason } from './poolSeasonBilling';
import {
  isGuestBooklet,
  poolMethodLabel,
  poolSeasonBounds,
  poolVisitCounts,
} from './poolAccess';

const AGE_BANDS = [
  { id: '0-3', label: '0 a 3', min: 0, max: 3 },
  { id: '4-12', label: '4 a 12', min: 4, max: 12 },
  { id: '13-17', label: '13 a 17', min: 13, max: 17 },
  { id: '18-39', label: '18 a 39', min: 18, max: 39 },
  { id: '40-59', label: '40 a 59', min: 40, max: 59 },
  { id: '60', label: '60 o más', min: 60, max: 130 },
];

const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

function weekdayIndex(iso) {
  const [year, month, day] = String(iso || '').slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return -1;
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return -1;
  return (date.getDay() + 6) % 7;
}

function emptyBands() {
  return AGE_BANDS.map((band) => ({ ...band, paid: 0, unpaid: 0, free: 0 }));
}

/**
 * @param {{ members?: object[], accesses?: object[], today?: string, settings?: object }} args
 */
export function buildPoolSeasonReport({
  members = [],
  accesses = [],
  today,
  settings = {},
} = {}) {
  const bounds = poolSeasonBounds(today);
  const groups = new Map();
  for (const member of members || []) {
    if (!isOperationalMember(member, today)) continue;
    const self = memberNumberOf(member) || String(member.memberId || '');
    const principal = isFamilyDependent(member)
      ? (familyPrincipalOf(member) || self)
      : self;
    const key = principal || self;
    if (!key) continue;
    const list = groups.get(key) || [];
    list.push(member);
    groups.set(key, list);
  }

  const paid = [];
  const unpaid = [];
  const free = [];
  const ages = emptyBands();
  let withoutAge = 0;
  const seen = new Set();

  for (const group of groups.values()) {
    const titular = group.find((person) => !isFamilyDependent(person)) || group[0];
    const quote = quoteHouseholdPoolSeason(titular, {
      today,
      settings,
      members: group,
      accesses,
    });
    for (const person of quote.people) {
      const id = String(person.memberId || '');
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const band = person.age == null
        ? null
        : ages.find((row) => person.age >= row.min && person.age <= row.max);
      if (!band) withoutAge += 1;
      if (person.pays && (person.alreadyPaid || !(Number(person.amount) > 0))) {
        paid.push(person);
        if (band) band.paid += 1;
      } else if (person.pays && Number(person.amount) > 0) {
        unpaid.push(person);
        if (band) band.unpaid += 1;
      } else {
        free.push(person);
        if (band) band.free += 1;
      }
    }
  }

  const weekdays = WEEKDAYS.map((label) => ({ label, people: 0, amount: 0 }));
  const byDate = new Map();
  const peopleByDate = new Map();
  const methods = new Map();
  let collected = 0;
  let guestVisits = 0;
  let memberVisits = 0;

  const countPerson = (date, row) => {
    const key = String(row?.memberId || row?.guestName || row?.id || '');
    if (!key) return;
    const seen = peopleByDate.get(date) || new Set();
    if (seen.has(key)) return;
    seen.add(key);
    peopleByDate.set(date, seen);
    const index = weekdayIndex(date);
    if (index >= 0) weekdays[index].people += 1;
    const day = byDate.get(date) || { date, people: 0, amount: 0 };
    day.people += 1;
    byDate.set(date, day);
  };

  for (const row of accesses || []) {
    if (row?.status === 'revoked' || isGuestBooklet(row)) continue;
    const date = String(row?.date || '').slice(0, 10);
    if (!date || date < bounds.open || date > bounds.close) continue;
    const amount = Number(row?.payment?.amount) || 0;
    const visit = poolVisitCounts(row);
    if (visit) {
      if (row.kind === 'guest') guestVisits += 1;
      else memberVisits += 1;
    }
    if (visit || amount > 0) countPerson(date, row);
    if (amount > 0) {
      collected += amount;
      const index = weekdayIndex(date);
      if (index >= 0) weekdays[index].amount += amount;
      const day = byDate.get(date) || { date, people: 0, amount: 0 };
      day.amount += amount;
      byDate.set(date, day);
      const method = poolMethodLabel(row?.payment?.method) || 'Otro';
      const current = methods.get(method) || { method, count: 0, amount: 0 };
      current.count += 1;
      current.amount += amount;
      methods.set(method, current);
    }
  }

  const due = unpaid.reduce((sum, person) => sum + (Number(person.amount) || 0), 0);
  const days = [...byDate.values()].sort((a, b) => b.people - a.people || b.date.localeCompare(a.date));
  const flows = [...methods.values()].sort((a, b) => b.amount - a.amount);

  paid.sort((a, b) => String(a.name).localeCompare(String(b.name), 'es'));
  unpaid.sort((a, b) => String(a.name).localeCompare(String(b.name), 'es'));

  return {
    open: bounds.open,
    close: bounds.close,
    live: bounds.live,
    paid,
    unpaid,
    freeCount: free.length,
    ages,
    withoutAge,
    weekdays,
    days,
    flows,
    collected,
    due,
    guestVisits,
    memberVisits,
  };
}
