import { poolGuestQuote } from '../pool/poolAccess';
import { money } from '../money';

export const SHIFT_METHODS = { efectivo: 'Efectivo', mercadopago: 'Mercado Pago' };
export const SHIFT_CATEGORIES = {
  guestWithout: 'Invitados sin pileta',
  guestWith: 'Invitados con pileta',
  parking: 'Estacionamiento',
  other: 'Otro ingreso',
};

export function shiftBreakdown(values, settings) {
  const lines = [];
  const totals = { efectivo: 0, mercadopago: 0 };
  for (const [category, label] of Object.entries(SHIFT_CATEGORIES)) {
    const guest = category === 'guestWithout' || category === 'guestWith';
    for (const [method, methodLabel] of Object.entries(SHIFT_METHODS)) {
      const value = Number(values[category]?.[method] || 0);
      if (!Number.isFinite(value) || value < 0 || money(value) !== value || (guest && !Number.isSafeInteger(value))) {
        throw new Error('Revisá las cantidades y los importes.');
      }
      if (!value) continue;
      const quantity = guest ? value : 1;
      const unitPrice = guest ? poolGuestQuote(settings, { withPool: category === 'guestWith' }).amount : value;
      const amount = money(quantity * unitPrice);
      lines.push({ category, method, quantity, unitPrice, amount, description: label + ' · ' + methodLabel });
      totals[method] = money(totals[method] + amount);
    }
  }
  return { lines, totals, amount: money(totals.efectivo + totals.mercadopago) };
}
