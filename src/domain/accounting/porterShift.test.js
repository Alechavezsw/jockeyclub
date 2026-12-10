import { describe, expect, it } from 'vitest';
import { shiftBreakdown } from './porterShift';

describe('rendición de turno', () => {
  it('suma entradas individuales y estacionamiento por medio de pago', () => {
    const shift = shiftBreakdown({
      guestWithout: { efectivo: 2, mercadopago: 1 },
      guestWith: { efectivo: 1, mercadopago: 3 },
      parking: { efectivo: 5000, mercadopago: 7500 },
    }, { guestWithoutPoolFee: 15000, guestWithPoolFee: 30000 });
    expect(shift.lines).toHaveLength(6);
    expect(shift.totals).toEqual({ efectivo: 65000, mercadopago: 112500 });
    expect(shift.amount).toBe(177500);
  });

  it('rechaza cantidades fraccionarias y montos negativos', () => {
    expect(() => shiftBreakdown({ guestWith: { efectivo: 1.5 } })).toThrow();
    expect(() => shiftBreakdown({ parking: { mercadopago: -500 } })).toThrow();
  });
});
