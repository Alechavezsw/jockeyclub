import { describe, expect, it } from 'vitest';
import {
  MP_COMBINED_SCOPE,
  overlapsMpReconciliation,
  normalizeMpCombinedCharge,
  assertMpCombinedAgainstLedger,
  intentHasValidatedCombinedCharge,
} from '../../../supabase/functions/_shared/mpCombinedCharge.js';

const items = [
  { scope: 'cuota_social', dueOn: '2026-12-10', capital: 70000, surcharge: 0 },
  { scope: 'abono_tenis', dueOn: '2026-12-10', capital: 12000 },
];
const ledger = [
  { line_date: '2026-12-01', type_label: 'Cuota (SOCIO FAMILIAR)', pending: 70000 },
  { line_date: '2026-12-01', type_label: 'Cuota (ABONO TENIS)', pending: 12000 },
];

describe('Mercado Pago: una operación, conceptos separados', () => {
  it('acepta $82.000 y obtiene los dos conceptos para UN provider_payment_id', () => {
    const charge = normalizeMpCombinedCharge({ items }, { amount: 82000 });
    expect(charge).toMatchObject({
      chargeScope: MP_COMBINED_SCOPE, amount: 82000,
      socialAmount: 70000, socialCapital: 70000, socialSurcharge: 0,
      tennisAmount: 12000,
    });
    expect(charge.items).toHaveLength(2);
    expect(assertMpCombinedAgainstLedger(charge, ledger)).toEqual(charge);
    expect(intentHasValidatedCombinedCharge({
      kind: 'dues', amount: 82000,
      meta: { chargeScope: MP_COMBINED_SCOPE, chargeBreakdown: charge, combinedQuoteValidated: true },
    })).toBe(true);
  });

  it('el abono solo exige un desglose deportivo y excluye mora, descuento y crédito social', () => {
    const params = { amount:12000, chargeScope:'abono_tenis' };
    const quote = normalizeMpCombinedCharge({items:[items[1]]},params);
    expect(quote).toMatchObject({socialAmount:0, tennisAmount:12000, creditApplied:0});
    expect(intentHasValidatedCombinedCharge({kind:'dues',amount:12000,meta:{
      chargeScope:params.chargeScope,chargeBreakdown:quote,combinedQuoteValidated:true,
    }})).toBe(true);
    expect(() => normalizeMpCombinedCharge({items}, {...params,amount:82000})).toThrow(/sólo admite/);
    for (const adjustment of [{discount:5000}, {creditApplied:5000}]) {
      expect(() => normalizeMpCombinedCharge({items:[items[1]]},{...params,amount:7000,...adjustment})).toThrow(/crédito social/);
    }
    expect(() => normalizeMpCombinedCharge({items:[{...items[1],surcharge:100}]},{...params,amount:12100})).toThrow(/mora/);
    expect(() => normalizeMpCombinedCharge({items:[items[1],{...items[1],dueOn:'2026-12-01'}]},params)).toThrow(/repetido/);
  });

  it('mora SOLO en cuota social; $89.000 = $70.000 + $7.000 + $12.000', () => {
    const charge = normalizeMpCombinedCharge({
      items: [{ ...items[0], surcharge: 7000 }, items[1]],
    }, { amount: 89000 });
    expect(charge.socialSurcharge).toBe(7000);
    expect(charge.tennisAmount).toBe(12000);
    expect(assertMpCombinedAgainstLedger(charge, ledger)).toBe(charge);
  });

  it('acepta parcial explícito sin duplicar el ingreso; el resto permanece exigible', () => {
    const quote = normalizeMpCombinedCharge({
      items: [{ ...items[0], capital: 30000 }, items[1]],
    }, { amount: 42000 });
    expect(assertMpCombinedAgainstLedger(quote, ledger)).toEqual(quote);
    expect(quote.socialCapital + quote.tennisAmount).toBe(42000);
  });

  it('acepta descuento social documentado, no descuento sobre tenis', () => {
    const quote = normalizeMpCombinedCharge({ items }, { amount: 77000, discount: 5000 });
    expect(quote.amount + quote.discount).toBe(82000);
    expect(() => normalizeMpCombinedCharge({
      items: [{ ...items[0], capital: 1000 }, items[1]],
    }, { amount: 1000, discount: 12000 })).toThrow(/descuento o el crédito social no puede afectar/i);
  });

  it('rechaza diferencia de centavos y conceptos repetidos', () => {
    expect(() => normalizeMpCombinedCharge({ items }, { amount: 81999.99 })).toThrow(/no coincide/);
    expect(() => normalizeMpCombinedCharge({ items: [...items, items[0]] }, { amount: 152000 })).toThrow(/repetido/);
    expect(() => normalizeMpCombinedCharge({ items: [...items, { ...items[1], surcharge: 1200 }] }, { amount: 95200 })).toThrow(/mora/);
  });

  it('rechaza una obligación vencida que ya fue cobrada después del inicio', () => {
    const q = normalizeMpCombinedCharge({ items }, { amount: 82000 });
    expect(() => assertMpCombinedAgainstLedger(q, [ledger[0]])).toThrow(/cambió en Connect/);
    expect(() => assertMpCombinedAgainstLedger(q, [
      { ...ledger[0], pending: 50000 }, ledger[1],
    ])).toThrow(/cambió en Connect/);
  });

  it('un intent creado por el cliente sin validación no puede saltar el webhook', () => {
    const q = normalizeMpCombinedCharge({ items }, { amount: 82000 });
    expect(intentHasValidatedCombinedCharge({
      kind: 'dues', amount: 82000,
      meta: { chargeScope: MP_COMBINED_SCOPE, chargeBreakdown: q },
    })).toBe(false);
    expect(intentHasValidatedCombinedCharge({
      kind: 'subscription', amount: 82000,
      meta: { chargeScope: MP_COMBINED_SCOPE, chargeBreakdown: q, combinedQuoteValidated: true },
    })).toBe(false);
  });
});

it('recupera el pago en revisión sólo para conceptos y meses superpuestos o sin calendario', () => {
  expect(overlapsMpReconciliation(items, [{scope:'cuota_social',dueOn:'2026-12-18'}])).toBe(true);
  expect(overlapsMpReconciliation(items, undefined)).toBe(true);
  expect(overlapsMpReconciliation(items, [{scope:'cuota_social',dueOn:'2027-01-10'}])).toBe(false);
  expect(overlapsMpReconciliation(items, [{scope:'colonia',dueOn:'2026-12-10'}])).toBe(false);
});
