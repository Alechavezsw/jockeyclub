import { describe, expect, it } from 'vitest';
import { socialAndTennisReceiptParts } from './dues';

describe('regla general: cuota social aislada de otros servicios', () => {
  const legacyMix = {
    amount: 82000,
    socialAmount: 70000,
    tennisAmount: 12000,
    periodDueOns: ['2026-12-10'],
  };

  it('no convierte un recibo explícitamente social en cuota social + tenis', () => {
    expect(socialAndTennisReceiptParts({
      ...legacyMix, chargeScope: 'social',
    }, null)).toBeNull();
    expect(socialAndTennisReceiptParts({
      ...legacyMix, meta: { chargeScope: 'cuota_social' },
    }, null)).toBeNull();
  });

  it('no reinterpreta el comprobante independiente de tenis como cuota social', () => {
    expect(socialAndTennisReceiptParts({
      ...legacyMix, chargeScope: 'abono_tenis',
    }, null)).toBeNull();
  });

  it('conserva datos históricos cuando el cobro antiguo no tenía scope', () => {
    expect(socialAndTennisReceiptParts(legacyMix, null))
      .toEqual({ social: 70000, tennis: 12000 });
  });
});
