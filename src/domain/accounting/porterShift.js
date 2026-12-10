import { poolGuestQuote } from '../pool/poolAccess';
import { money } from '../money';

export const LARGE_GUEST_QUANTITY = 1000;
export const SHIFT_METHODS = { efectivo: 'Efectivo', mercadopago: 'Mercado Pago' };
export const SHIFT_CATEGORIES = {
  guestWithout: 'Invitados sin pileta',
  guestWith: 'Invitados con pileta',
  parking: 'Estacionamiento',
  other: 'Otro ingreso',
};

// El formulario escribe en es-AR; la base y los asientos reciben números.
// Un punto siempre separa miles en texto. La coma separa centavos.
// No usar Number(texto) ni quitar separadores mal formados a ciegas.
const MAX_CENTS = 99_999_999_999_999; // numeric(14,2)
export function parseShiftValue(raw, { quantity = false } = {}) {
  const invalid = () => new Error(quantity
    ? 'Ingresá una cantidad entera de entradas (ej.: 10).'
    : 'Usá puntos para miles y coma para centavos (ej.: 150.000,50).');
  if (raw == null || (typeof raw === 'string' && !raw.trim())) return 0;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || money(raw) !== raw ||
      !Number.isSafeInteger(Math.round(raw * 100)) || Math.round(raw * 100) > MAX_CENTS ||
      (quantity && !Number.isSafeInteger(raw))) throw invalid();
    return raw;
  }
  if (typeof raw !== 'string') throw invalid();
  const value = raw.trim();
  // Aceptar el signo monetario al pegar un importe, no en cantidades.
  const digits = quantity ? value : value.replace(/^\$\s*/, '');
  const pattern = quantity
    ? /^(?:\d+|\d{1,3}(?:\.\d{3})+)$/
    : /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/;
  if (!pattern.test(digits)) throw invalid();
  const [whole, fraction = ''] = digits.replace(/\./g, '').split(',');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) throw invalid();
  return cents / 100;
}

export function formatShiftValue(value) {
  return new Intl.NumberFormat('es-AR', {
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2,
  }).format(value);
}

export function shiftBreakdown(values = {}, settings) {
  const lines = [];
  const totals = { efectivo: 0, mercadopago: 0 };
  for (const [category, label] of Object.entries(SHIFT_CATEGORIES)) {
    const guest = category === 'guestWithout' || category === 'guestWith';
    for (const [method, methodLabel] of Object.entries(SHIFT_METHODS)) {
      let value;
      try { value = parseShiftValue(values[category]?.[method], { quantity: guest }); }
      catch (err) { throw new Error(label + ' · ' + methodLabel + ': ' + err.message); }
      if (!value) continue;
      const quantity = guest ? value : 1;
      const unitPrice = guest ? poolGuestQuote(settings, { withPool: category === 'guestWith' }).amount : value;
      const amount = money(quantity * unitPrice);
      if (!Number.isFinite(quantity * unitPrice) || amount < 0 ||
        Math.round(amount * 100) > MAX_CENTS) throw new Error('El importe supera el máximo permitido.');
      lines.push({ category, method, quantity, unitPrice, amount, description: label + ' · ' + methodLabel });
      totals[method] = money(totals[method] + amount);
    }
  }
  const amount = money(totals.efectivo + totals.mercadopago);
  if (Math.round(amount * 100) > MAX_CENTS) throw new Error('El total del turno supera el máximo permitido.');
  return { lines, totals, amount };
}
