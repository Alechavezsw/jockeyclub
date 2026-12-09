/** El QR legado de invitados sólo acredita acceso con pileta. */
export function approvedPoolGuestCheckout(settings, { amount, guestName, withPool } = {}) {
  if (settings?.guestEnabled !== true || settings?.guestTariffApproved !== true) {
    throw new Error('El cobro de invitados está deshabilitado o su tarifa no está aprobada.');
  }
  if (withPool !== undefined && withPool !== true) {
    throw new Error('Mercado Pago no está disponible para invitados sin pileta.');
  }
  const name = String(guestName || '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80) throw new Error('Revisá el nombre completo del invitado.');
  const tariff = Number(settings.guestWithPoolFee ?? settings.guestDayFee);
  const requested = Number(amount);
  const hasCents = (value) => Number.isFinite(value) && value > 0
    && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001;
  if (!hasCents(tariff)) throw new Error('Falta una tarifa aprobada para invitados con pileta.');
  if (!hasCents(requested) || Math.round(requested * 100) !== Math.round(tariff * 100)) {
    throw new Error('Cambió la tarifa del invitado. Revisá el importe antes de generar el QR.');
  }
  return { guestName: name, withPool: true, amount: tariff };
}
