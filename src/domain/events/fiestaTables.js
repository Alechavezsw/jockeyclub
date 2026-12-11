/**
 * Fiestas con mesas y venta por cantidad.
 *
 * Una zona puede dividirse en mesas iguales. El socio compra una cantidad de
 * entradas y se le asigna mesa; puede volver a comprar en el mismo evento.
 * En la nube el reparto lo decide el servidor (vender_entradas_fiesta) con la
 * misma regla que acá: la mesa elegida, o la mesa donde el socio ya está si entra
 * la compra entera, o la primera donde entran todas juntas; si no entran en
 * ninguna, se reparten empezando por la más libre.
 */
import { isActiveSale, seatsOf, sortedZones, zoneInk, randomTicketCode } from './fiestaZones';

export const MAX_TICKETS_PER_SALE = 100;

export function zoneHasTables(zone) {
  return Number(zone?.tablesCount) > 0 && Number(zone?.seatsPerTable) > 0;
}

export function tableSeatsOf(sale) {
  return Array.isArray(sale?.tableSeats) ? sale.tableSeats : [];
}

/** «Mesa 3» o «Mesas 1 (10) y 2 (3)». */
export function tablesLabel(tableSeats = []) {
  const list = (tableSeats || []).filter((t) => Number(t?.seats) > 0);
  if (!list.length) return '';
  if (list.length === 1) return `Mesa ${list[0].table}`;
  const parts = list.map((t) => `${t.table} (${t.seats})`);
  return `Mesas ${parts.slice(0, -1).join(', ')} y ${parts[parts.length - 1]}`;
}

function activeZoneSales(zone, registrations = []) {
  return (registrations || []).filter((r) => r.zoneId === zone?.id && isActiveSale(r));
}

/** Mesas de una zona con lo vendido en cada una y quiénes la ocupan. */
export function zoneTables(zone, registrations = []) {
  if (!zoneHasTables(zone)) return [];
  const per = Number(zone.seatsPerTable);
  const tables = Array.from({ length: Number(zone.tablesCount) }, (_, i) => ({
    number: i + 1, seats: per, sold: 0, free: per, holders: [],
  }));
  for (const sale of activeZoneSales(zone, registrations)) {
    for (const part of tableSeatsOf(sale)) {
      const table = tables[Number(part.table) - 1];
      if (!table) continue;
      table.sold += Number(part.seats) || 0;
      table.holders.push({ sale, seats: Number(part.seats) || 0 });
    }
  }
  for (const t of tables) {
    t.free = Math.max(t.seats - t.sold, 0);
    t.full = t.free === 0;
  }
  return tables;
}

/**
 * Reparto de mesas igual al del servidor. Devuelve [{ table, seats }] o un
 * error si la mesa elegida no sirve o no hay lugar.
 */
export function allocateTables({ zone, registrations = [], memberId, quantity, table = null }) {
  if (!zoneHasTables(zone)) {
    return table ? { error: `La ${zone?.name || 'zona'} no está dividida en mesas.` } : { tables: [] };
  }
  const tables = zoneTables(zone, registrations);
  const free = tables.map((t) => t.free);
  let remaining = Number(quantity) || 0;
  const result = [];
  const take = (idx, n) => {
    const found = result.find((r) => r.table === idx + 1);
    if (found) found.seats += n;
    else result.push({ table: idx + 1, seats: n });
    free[idx] -= n;
    remaining -= n;
  };

  let preferred = [];
  if (table != null && table !== '') {
    const n = Number(table);
    if (!Number.isInteger(n) || n < 1 || n > tables.length) return { error: `La ${zone.name} no tiene mesa ${table}.` };
    if (free[n - 1] <= 0) return { error: `La mesa ${n} de la ${zone.name} está completa.` };
    preferred = [n];
  } else if (memberId) {
    preferred = [...new Set(activeZoneSales(zone, registrations)
      .filter((s) => s.memberId === memberId)
      .flatMap((s) => tableSeatsOf(s).map((p) => Number(p.table))))].sort((a, b) => a - b);
  }
  // La mesa elegida se llena y el resto sigue en otra; la mesa del socio se usa
  // sólo si entra la compra entera (así cada compra queda junta).
  const chosen = table != null && table !== '';
  for (const n of preferred) {
    if (remaining <= 0) break;
    const room = Math.max(free[n - 1] ?? 0, 0);
    const n2 = chosen ? Math.min(room, remaining) : (room >= remaining ? remaining : 0);
    if (n2 > 0) take(n - 1, n2);
  }
  while (remaining > 0) {
    let best = free.findIndex((f) => f >= remaining);
    if (best === -1) {
      best = -1;
      free.forEach((f, i) => { if (f > 0 && (best === -1 || f > free[best])) best = i; });
    }
    if (best === -1) return { error: `La ${zone.name} está completa.` };
    take(best, Math.min(free[best], remaining));
  }
  return { tables: result };
}

/** Controles de pantalla antes de cobrar; el servidor repite los mismos. */
export function evaluateTicketSale({ event, zone, titular, quantity, table = null, registrations = [], isOperational }) {
  const blockers = [];
  const qty = Number(quantity) || 0;
  if (!event) blockers.push('Elegí el evento.');
  else if (event.status && event.status !== 'published') blockers.push('El evento no está abierto a la venta.');
  if (!zone) blockers.push('Elegí la zona.');
  if (!titular) blockers.push('Buscá al socio que compra.');
  else if (typeof isOperational === 'function' && !isOperational(titular)) {
    blockers.push('El socio que compra tiene que estar activo.');
  }
  if (!Number.isInteger(qty) || qty < 1) blockers.push('Indicá cuántas entradas compra.');
  else if (qty > MAX_TICKETS_PER_SALE) blockers.push(`Máximo ${MAX_TICKETS_PER_SALE} entradas por compra.`);

  let free = 0;
  let tables = [];
  if (zone) {
    const sold = activeZoneSales(zone, registrations).reduce((s, r) => s + seatsOf(r), 0);
    free = Math.max((Number(zone.capacity) || 0) - sold, 0);
    if (qty > free) {
      blockers.push(free === 0 ? `La ${zone.name} está completa.`
        : `En la ${zone.name} ${free === 1 ? 'queda 1 entrada' : `quedan ${free} entradas`}.`);
    } else if (qty > 0) {
      const alloc = allocateTables({ zone, registrations, memberId: titular?.id || titular?.memberId, quantity: qty, table });
      if (alloc.error) blockers.push(alloc.error);
      else tables = alloc.tables;
    }
  }
  const price = Number(zone?.price) || 0;
  return {
    blockers: [...new Set(blockers)],
    canSell: blockers.length === 0,
    seats: qty > 0 ? qty : 0,
    price,
    total: Math.round(Math.max(qty, 0) * price * 100) / 100,
    free,
    tables,
  };
}

/** Venta en modo demo (sin base): misma forma que devuelve el servidor. */
export function createLocalTicketSale({ event, zone, titular, quantity, tables = [], tenders = [] }) {
  const splits = (tenders || []).filter((t) => Number(t?.amount) > 0);
  const paymentMethod = splits.length > 1 ? 'mixto' : (splits[0]?.method || 'sin_cargo');
  const total = quantity * (Number(zone.price) || 0);
  return {
    id: `ereg-z-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    eventId: event.id,
    zoneId: zone.id,
    memberId: titular.id || titular.memberId,
    memberNumber: titular.memberId,
    memberName: titular.name,
    kind: 'member',
    attendees: [],
    tableSeats: tables,
    guestsCount: quantity,
    amountPaid: total,
    paymentMethod: total > 0 ? paymentMethod : 'sin_cargo',
    paymentSplits: total > 0 ? splits : [],
    paymentStatus: total > 0 ? 'paid' : 'waived',
    status: 'active',
    ticketCode: randomTicketCode(),
    checkedInAt: null,
    registeredAt: new Date().toISOString(),
  };
}

function normalize(text = '') {
  return String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Compradores del evento: un renglón por socio con todas sus compras.
 * `memberLookup(id)` devuelve la ficha del padrón (nombre, Nº) si está cargada.
 */
export function buildBuyers(event, registrations = [], memberLookup = () => null) {
  const zonesById = new Map(sortedZones(event).map((z) => [z.id, z]));
  const byMember = new Map();
  const sales = (registrations || [])
    .filter((r) => r.eventId === event?.id && r.zoneId && isActiveSale(r))
    .sort((a, b) => String(a.registeredAt || '').localeCompare(String(b.registeredAt || '')));
  for (const sale of sales) {
    const key = sale.memberId || sale.id;
    const member = memberLookup(sale.memberId) || null;
    let row = byMember.get(key);
    if (!row) {
      row = {
        key,
        memberId: sale.memberId,
        name: member?.name || sale.memberName || 'Socio',
        number: member?.memberId || sale.memberNumber || '',
        member,
        tickets: 0,
        paid: 0,
        purchases: [],
        places: [],
        lastAt: '',
      };
      byMember.set(key, row);
    }
    const zone = zonesById.get(sale.zoneId);
    row.tickets += seatsOf(sale);
    row.paid += Number(sale.amountPaid) || 0;
    row.purchases.push({ sale, zone });
    row.lastAt = sale.registeredAt || row.lastAt;
    for (const part of tableSeatsOf(sale)) {
      const place = row.places.find((p) => p.zoneId === sale.zoneId && p.table === Number(part.table));
      if (place) place.seats += Number(part.seats) || 0;
      else row.places.push({ zoneId: sale.zoneId, zone, table: Number(part.table), seats: Number(part.seats) || 0 });
    }
    if (!tableSeatsOf(sale).length) {
      const place = row.places.find((p) => p.zoneId === sale.zoneId && p.table == null);
      if (place) place.seats += seatsOf(sale);
      else row.places.push({ zoneId: sale.zoneId, zone, table: null, seats: seatsOf(sale) });
    }
  }
  const rows = [...byMember.values()];
  for (const row of rows) {
    row.places.sort((a, b) => (Number(a.zone?.code) - Number(b.zone?.code)) || ((a.table ?? 0) - (b.table ?? 0)));
    row.purchases.reverse();
    row.search = normalize(`${row.name} ${row.number}`);
  }
  return rows.sort((a, b) => String(b.lastAt).localeCompare(String(a.lastAt)));
}

export function filterBuyers(rows = [], query = '') {
  const q = normalize(query.trim());
  if (!q) return rows;
  return rows.filter((r) => r.search.includes(q));
}

export function paginate(rows = [], page = 0, size = 10) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(0, page), pages - 1);
  const start = current * size;
  return {
    page: current,
    pages,
    from: rows.length ? start + 1 : 0,
    to: Math.min(start + size, rows.length),
    total: rows.length,
    items: rows.slice(start, start + size),
  };
}

/**
 * Datos del reporte: por zona, cada mesa con su gente y lo cobrado; totales
 * por zona y del evento; y por medio de pago.
 */
export function buildFiestaReport(event, registrations = [], memberLookup = () => null) {
  const buyers = buildBuyers(event, registrations, memberLookup);
  const nameOf = (sale) => memberLookup(sale.memberId)?.name || sale.memberName || 'Socio';
  const zones = sortedZones(event).map((zone) => {
    const sales = activeZoneSales(zone, registrations);
    const price = Number(zone.price) || 0;
    const sold = sales.reduce((s, r) => s + seatsOf(r), 0);
    const amount = sales.reduce((s, r) => s + (Number(r.amountPaid) || 0), 0);
    const tables = zoneTables(zone, registrations).map((t) => {
      const people = new Map();
      for (const h of t.holders) people.set(nameOf(h.sale), (people.get(nameOf(h.sale)) || 0) + h.seats);
      return {
        number: t.number,
        seats: t.seats,
        sold: t.sold,
        free: t.free,
        amount: t.sold * price,
        buyers: [...people.entries()].map(([name, seats]) => ({ name, seats })),
      };
    });
    const unassigned = sales.filter((s) => !tableSeatsOf(s).length);
    return {
      id: zone.id,
      code: zone.code,
      name: zone.name,
      color: zone.color,
      ink: zoneInk(zone.color),
      price,
      capacity: Number(zone.capacity) || 0,
      sold,
      free: Math.max((Number(zone.capacity) || 0) - sold, 0),
      amount,
      sales: sales.length,
      tables,
      unassigned: unassigned.map((s) => ({ name: nameOf(s), seats: seatsOf(s), amount: Number(s.amountPaid) || 0 })),
    };
  });
  const byMethod = {};
  for (const zone of sortedZones(event)) {
    for (const sale of activeZoneSales(zone, registrations)) {
      const parts = sale.paymentSplits?.length ? sale.paymentSplits : [{ method: sale.paymentMethod || 'sin_cargo', amount: sale.amountPaid }];
      for (const p of parts) byMethod[p.method || 'sin_cargo'] = (byMethod[p.method || 'sin_cargo'] || 0) + (Number(p.amount) || 0);
    }
  }
  const totals = zones.reduce((acc, z) => ({
    capacity: acc.capacity + z.capacity,
    sold: acc.sold + z.sold,
    free: acc.free + z.free,
    amount: acc.amount + z.amount,
    sales: acc.sales + z.sales,
    tablesUsed: acc.tablesUsed + z.tables.filter((t) => t.sold > 0).length,
    tables: acc.tables + z.tables.length,
  }), { capacity: 0, sold: 0, free: 0, amount: 0, sales: 0, tablesUsed: 0, tables: 0 });
  totals.buyers = buyers.length;
  return { event, zones, totals, byMethod, buyers };
}
