import { describe, expect, it } from 'vitest';
import { approvedPoolGuestCheckout } from '../../../supabase/functions/_shared/mpPoolGuestCheckout.js';

const settings = { guestEnabled: true, guestTariffApproved: true, guestWithPoolFee: 40000, guestDayFee: 40000 };
const request = { guestName: 'Persona de prueba', amount: 40000, withPool: true };

describe('QR de invitados: tarifa aprobada antes de crear el cobro', () => {
  it.each([
    { guestEnabled: false },
    { guestTariffApproved: false },
    { guestEnabled: null },
    { guestTariffApproved: 'true' },
  ])('no autoriza QR con configuración cerrada %j', (overrides) => {
    expect(() => approvedPoolGuestCheckout({ ...settings, ...overrides }, request)).toThrow(/deshabilitado|no está aprobada/);
  });

  it('no inventa los importes de la interfaz cuando faltan tarifas', () => {
    expect(() => approvedPoolGuestCheckout({ ...settings, guestWithPoolFee: null, guestDayFee: null }, request))
      .toThrow(/Falta una tarifa aprobada/);
  });

  it.each([20000, 39999.99, 40000.01, 40000.001, -1, 'importe'])('rechaza importe %s distinto o inválido', (amount) => {
    expect(() => approvedPoolGuestCheckout(settings, { ...request, amount })).toThrow(/tarifa/);
  });

  it('conserva la tarifa con pileta aprobada y normaliza el nombre sin truncarlo', () => {
    expect(approvedPoolGuestCheckout({ ...settings, guestWithPoolFee: 45000, guestDayFee: 40000 }, {
      amount: 45000, guestName: '  Persona   de prueba  ',
    })).toEqual({ amount: 45000, guestName: 'Persona de prueba', withPool: true });
  });

  it('acepta el precio diario explícito compatible con una pestaña anterior', () => {
    expect(approvedPoolGuestCheckout({ ...settings, guestWithPoolFee: null }, {
      ...request, withPool: undefined,
    })).toEqual(request);
  });

  it('no acredita entrada sin pileta mediante el contrato del canon', () => {
    expect(() => approvedPoolGuestCheckout(settings, { ...request, amount: 20000, withPool: false }))
      .toThrow(/no está disponible para invitados sin pileta/);
  });

  it.each(['', ' '.repeat(10), 'a'.repeat(81)])('rechaza nombre vacío o truncable', (guestName) => {
    expect(() => approvedPoolGuestCheckout(settings, { ...request, guestName })).toThrow(/nombre completo/);
  });
});
