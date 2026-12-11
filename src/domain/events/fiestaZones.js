/**
 * Fiestas con venta por zona (mapa de mesas alrededor de la pileta).
 *
 * Cada zona tiene número, nombre, color, cupo (lugares) y precio por lugar.
 * Una venta anota al socio que compra y a las personas que lleva: socios del
 * padrón o invitados con nombre. Cada persona ocupa un lugar.
 *
 * En la nube el cupo, el importe y el asiento los decide el servidor
 * (vender_lugares_fiesta). Estas funciones muestran lo mismo en pantalla y
 * permiten operar en modo demo sin base.
 */

/** Las cinco zonas del mapa de Navidad y Año Nuevo, con los colores del flyer. */
export const FIESTA_ZONE_PRESET = Object.freeze([
  { code: 1, name: 'Zona 1', color: '#ec6a12', colorName: 'Naranja' },
  { code: 2, name: 'Zona 2', color: '#2f9a3c', colorName: 'Verde' },
  { code: 3, name: 'Zona 3', color: '#f2c200', colorName: 'Amarillo' },
  { code: 4, name: 'Zona 4', color: '#d81b7d', colorName: 'Fucsia' },
  { code: 5, name: 'Zona 5', color: '#b8892b', colorName: 'Oro' },
]);

/** Mismos nombres que el cobro de cuota y la pileta. */
export const FIESTA_PAYMENT_METHODS = Object.freeze([
  { id: 'efectivo', label: 'Efectivo' },
  { id: 'transferencia', label: 'Transferencia' },
  { id: 'tarjeta', label: 'Pago POS' },
  { id: 'debito', label: 'Débito' },
  { id: 'mixto', label: 'Mixto' },
  { id: 'mercadopago', label: 'Mercado Pago' },
]);

const BANK_LABELS = { macro: 'Banco Macro', mercadopago: 'Mercado Pago' };

export const MAX_PEOPLE_PER_SALE = 40;

/** Texto legible sobre el color de la zona (el amarillo lleva texto oscuro). */
export function zoneInk(color = '') {
  const hex = String(color).replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(hex)) return '#ffffff';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.62 ? '#3d2f00' : '#ffffff';
}

export function normalizeGuestName(name = '') {
  return String(name).replace(/\s+/g, ' ').trim();
}

/** Invitado anotado sin nombre: compró la entrada pero no dijo quién va. */
export function isUnnamedGuest(p) {
  return p?.kind === 'invitado' && !normalizeGuestName(p?.name || '');
}

export function guestLabel(p) {
  return isUnnamedGuest(p) ? 'Invitado sin nombre' : p?.name;
}

/** QR del comprobante: versión, venta y código secreto que guarda el servidor. */
export const FIESTA_TICKET_PREFIX = 'JCF1';

export function fiestaTicketPayload(sale) {
  if (!sale?.id || !sale?.ticketCode) return '';
  return `${FIESTA_TICKET_PREFIX}.${sale.id}.${sale.ticketCode}`;
}

export function parseFiestaTicketPayload(text) {
  const m = /^JCF1\.([0-9a-z-]{8,64})\.([0-9a-f]{64})$/.exec(String(text || '').trim());
  return m ? { id: m[1], code: m[2] } : null;
}

/** El código en grupos de 4, para leerlo en voz alta o copiarlo. */
export function formatTicketCode(code = '') {
  return String(code).toUpperCase().match(/.{1,4}/g)?.join(' ') || '';
}

export function randomTicketCode() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isActiveSale(r) {
  return Boolean(r) && r.status !== 'revoked';
}

export function seatsOf(r) {
  if (Array.isArray(r?.attendees) && r.attendees.length) return r.attendees.length;
  return Math.max(1, Number(r?.guestsCount) || 1);
}

export function eventHasZones(event) {
  return Array.isArray(event?.zones) && event.zones.length > 0;
}

export function sortedZones(event) {
  return [...(event?.zones || [])].sort((a, b) => Number(a.code) - Number(b.code));
}

/** Zonas listas para guardar a partir del preset, con cupo y precio iguales para todas. */
export function presetZones({ capacity = '', price = '' } = {}) {
  return FIESTA_ZONE_PRESET.map(({ code, name, color }) => ({ code, name, color, capacity, price }));
}

/** Zonas del formulario con números, listas para el servidor. */
export function zonesForSave(zones = []) {
  return zones.map((z) => {
    const tablesCount = Math.max(0, Math.trunc(Number(z.tablesCount) || 0));
    const seatsPerTable = tablesCount > 0 ? Math.trunc(Number(z.seatsPerTable) || 0) : null;
    return {
      code: Number(z.code),
      name: String(z.name || '').trim(),
      color: z.color,
      capacity: tablesCount > 0 ? tablesCount * seatsPerTable : Number(z.capacity),
      price: Math.round(Number(z.price) * 100) / 100,
      tablesCount,
      seatsPerTable,
    };
  });
}

export function validateZonesDraft(zones = []) {
  const errors = [];
  if (!zones.length) errors.push('Agregá al menos una zona.');
  const codes = new Set();
  for (const z of zones) {
    const label = z.name || `Zona ${z.code}`;
    if (codes.has(Number(z.code))) errors.push(`Hay dos zonas con el número ${z.code}.`);
    codes.add(Number(z.code));
    if (!String(z.name || '').trim()) errors.push(`Poné nombre a la zona ${z.code}.`);
    const tables = Number(z.tablesCount) || 0;
    if (tables < 0 || tables > 300 || !Number.isInteger(tables)) errors.push(`${label}: las mesas van de 0 a 300.`);
    else if (tables > 0) {
      const per = Number(z.seatsPerTable);
      if (!Number.isInteger(per) || per < 1 || per > 50) errors.push(`Indicá cuántas personas entran en cada mesa de ${label} (de 1 a 50).`);
      else if (tables * per > 5000) errors.push(`${label} no puede tener más de 5000 lugares.`);
    } else if (!(Number(z.capacity) > 0)) errors.push(`Indicá cuántos lugares tiene ${label}.`);
    if (z.price === '' || z.price == null || !(Number(z.price) >= 0)) errors.push(`Indicá el precio por lugar de ${label}.`);
  }
  return errors;
}

/**
 * Tablero de un evento: por zona, lugares vendidos y libres, socios e
 * invitados, recaudación y ventas; y los totales del evento.
 */
export function buildZoneBoard(event, registrations = []) {
  const sales = (registrations || []).filter((r) => r.eventId === event?.id && isActiveSale(r) && r.zoneId);
  const zones = sortedZones(event).map((zone) => {
    const zoneSales = sales
      .filter((r) => r.zoneId === zone.id)
      .sort((a, b) => String(b.registeredAt || '').localeCompare(String(a.registeredAt || '')));
    let socios = 0;
    let invitados = 0;
    for (const sale of zoneSales) {
      for (const person of sale.attendees || []) {
        if (person.kind === 'socio') socios += 1;
        else invitados += 1;
      }
    }
    const sold = zoneSales.reduce((s, r) => s + seatsOf(r), 0);
    const capacity = Number(zone.capacity) || 0;
    const collected = zoneSales.reduce((s, r) => s + (Number(r.amountPaid) || 0), 0);
    return {
      ...zone,
      ink: zoneInk(zone.color),
      sold,
      free: Math.max(capacity - sold, 0),
      pct: capacity > 0 ? Math.min(100, Math.round((sold / capacity) * 100)) : 0,
      full: capacity > 0 && sold >= capacity,
      socios,
      invitados,
      collected,
      sales: zoneSales,
    };
  });

  const totals = zones.reduce((acc, z) => ({
    capacity: acc.capacity + (Number(z.capacity) || 0),
    sold: acc.sold + z.sold,
    free: acc.free + z.free,
    socios: acc.socios + z.socios,
    invitados: acc.invitados + z.invitados,
    collected: acc.collected + z.collected,
    sales: acc.sales + z.sales.length,
  }), { capacity: 0, sold: 0, free: 0, socios: 0, invitados: 0, collected: 0, sales: 0 });
  totals.pct = totals.capacity > 0 ? Math.min(100, Math.round((totals.sold / totals.capacity) * 100)) : 0;

  const byMethod = {};
  for (const sale of sales) {
    // Un mixto suma cada parte en su medio.
    const parts = Array.isArray(sale.paymentSplits) && sale.paymentSplits.length
      ? sale.paymentSplits
      : [{ method: sale.paymentMethod || 'sin_cargo', amount: sale.amountPaid }];
    for (const part of parts) {
      const key = part.method || 'sin_cargo';
      byMethod[key] = (byMethod[key] || 0) + (Number(part.amount) || 0);
    }
  }

  return { zones, totals, byMethod };
}

/** Socio ya ubicado en el evento (como persona anotada en cualquier zona). */
export function findSeatedMember(event, registrations = [], memberUuid) {
  if (!memberUuid) return null;
  for (const sale of registrations || []) {
    if (sale.eventId !== event?.id || !isActiveSale(sale) || !sale.zoneId) continue;
    if ((sale.attendees || []).some((p) => p.kind === 'socio' && p.memberId === memberUuid)) {
      const zone = (event.zones || []).find((z) => z.id === sale.zoneId);
      return { sale, zone };
    }
  }
  return null;
}

/**
 * Lo mismo que controla el servidor, para avisar antes de cobrar.
 * Devuelve los motivos que impiden la venta y el total a cobrar.
 */
export function evaluateZoneSale({ event, zone, titular, attendees = [], registrations = [], isOperational }) {
  const blockers = [];
  if (!event) blockers.push('Elegí el evento.');
  else if (event.status && event.status !== 'published') blockers.push('El evento no está abierto a la venta.');
  if (!zone) blockers.push('Elegí la zona en el mapa.');
  if (!titular) blockers.push('Buscá al socio que compra.');
  else if (typeof isOperational === 'function' && !isOperational(titular)) {
    blockers.push('El socio que compra tiene que estar activo.');
  }
  if (!attendees.length) blockers.push('Anotá al menos una persona.');
  if (attendees.length > MAX_PEOPLE_PER_SALE) blockers.push(`Máximo ${MAX_PEOPLE_PER_SALE} personas por venta.`);

  const seen = new Set();
  for (const person of attendees) {
    if (person.kind === 'socio') {
      if (seen.has(person.memberId)) blockers.push(`${person.name} está anotado dos veces.`);
      seen.add(person.memberId);
      const seated = findSeatedMember(event, registrations, person.memberId);
      if (seated) blockers.push(`${person.name} ya tiene lugar en ${seated.zone?.name || 'otra zona'}.`);
    } else if (!isUnnamedGuest(person) && normalizeGuestName(person.name).length < 3) {
      blockers.push('Escribí nombre y apellido del invitado, o dejalo sin nombre.');
    }
  }

  const board = zone && event ? buildZoneBoard(event, registrations).zones.find((z) => z.id === zone.id) : null;
  const free = board ? board.free : 0;
  if (zone && attendees.length > free) {
    blockers.push(free === 0 ? `La ${zone.name} está completa.` : `En la ${zone.name} ${free === 1 ? 'queda 1 lugar' : `quedan ${free} lugares`}.`);
  }
  const price = Number(zone?.price) || 0;
  return {
    blockers: [...new Set(blockers)],
    canSell: blockers.length === 0,
    seats: attendees.length,
    price,
    total: Math.round(attendees.length * price * 100) / 100,
    free,
  };
}

/** Venta en modo demo (sin base): misma forma que devuelve el servidor. */
export function createLocalZoneSale({ event, zone, titular, attendees, tenders = [], actorName = '' }) {
  const splits = (tenders || []).filter((t) => Number(t?.amount) > 0);
  const paymentMethod = splits.length > 1 ? 'mixto' : (splits[0]?.method || 'sin_cargo');
  const seats = attendees.length;
  const total = seats * (Number(zone.price) || 0);
  return {
    id: `ereg-z-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    eventId: event.id,
    zoneId: zone.id,
    memberId: titular.id || titular.memberId,
    memberNumber: titular.memberId,
    memberName: titular.name,
    kind: 'member',
    attendees: attendees.map((p) => (p.kind === 'socio'
      ? { kind: 'socio', memberId: p.memberId, memberNumber: p.memberNumber, name: p.name }
      : { kind: 'invitado', name: normalizeGuestName(p.name || '') || null })),
    guestsCount: seats,
    amountPaid: total,
    paymentMethod: total > 0 ? paymentMethod : 'sin_cargo',
    paymentSplits: total > 0 ? splits : [],
    paymentStatus: total > 0 ? 'paid' : 'waived',
    status: 'active',
    ticketCode: randomTicketCode(),
    checkedInAt: null,
    registeredAt: new Date().toISOString(),
    registeredBy: actorName || null,
  };
}

export function paymentMethodLabel(id) {
  if (id === 'sin_cargo') return 'Sin cargo';
  return FIESTA_PAYMENT_METHODS.find((m) => m.id === id)?.label || id || '—';
}

/** Cómo se cobró una venta: cada medio con su banco o plan; en un mixto, con su importe. */
export function salePaymentLabel(sale, formatMoney = (n) => String(n)) {
  const splits = Array.isArray(sale?.paymentSplits) ? sale.paymentSplits : [];
  if (!splits.length) return paymentMethodLabel(sale?.paymentMethod);
  const one = (t) => {
    const base = paymentMethodLabel(t.method);
    const extra = t.method === 'tarjeta' ? t.paymentPlanLabel : BANK_LABELS[t.bankId];
    return extra ? `${base} (${extra})` : base;
  };
  if (splits.length === 1) return one(splits[0]);
  return splits.map((t) => `${one(t)} ${formatMoney(t.amount)}`).join(' + ');
}
