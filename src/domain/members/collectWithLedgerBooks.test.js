/**
 * Caja → «Cobrar cuota»: el modal arma los meses del recibo con el libro del socio
 * (`fee_ledger_lines`), pero quien lo abre registra con la ficha del padrón, que no
 * trae ese libro. Sin el libro, la ficha cotiza otros meses (un hueco del libro, como
 * septiembre, aparece; marzo y abril desaparecen) y el registro rechazaba los meses
 * elegidos con «Ese período no es cobrable en este momento».
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { setRuntimeTierCatalog } from './tiers';
import { choicesForCollection } from './dues';
import { collectionPreview, recordDuesCollection } from './memberPayments';
import {
  LEDGER, RECEIPT_DUE_ONS, TODAY, mixedPayload, padronMember,
} from './fixtures/ledgerGapMember';

const owedDueOns = (rows) => rows.filter((row) => row.kind !== 'advance').map((row) => row.dueOn);

beforeEach(() => {
  setRuntimeTierCatalog([
    { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
  ]);
});

describe('Cobrar cuota valida con los mismos libros que armaron el recibo', () => {
  it('con el libro, los meses son los del recibo: sin septiembre y con marzo y abril', () => {
    const withBooks = { ...padronMember(), feeLedgerLines: LEDGER };
    expect(owedDueOns(choicesForCollection(withBooks, TODAY, { chargeScope: 'social' })))
      .toEqual(RECEIPT_DUE_ONS);
    // La ficha sola cotiza otros meses: por eso el registro rechazaba marzo.
    const padron = owedDueOns(choicesForCollection(padronMember(), TODAY, { chargeScope: 'social' }));
    expect(padron).not.toContain('2026-03-10');
    expect(padron).toContain('2026-09-10');
  });

  it('pago mixto efectivo + POS financiado: con los libros del modal se registra', () => {
    const preview = collectionPreview({ ...padronMember(), feeLedgerLines: LEDGER }, TODAY, {
      periodDueOns: RECEIPT_DUE_ONS, chargeScope: 'social',
    });
    // Cada mes a la tarifa vigente ($ 40.000) y el 10 % solo en octubre y noviembre.
    expect(preview.quota).toBe(360000);
    expect(preview.surcharge).toBe(8000);
    const payload = mixedPayload(preview.cash, preview.surcharge, { feeLedgerLines: LEDGER });

    expect(() => recordDuesCollection(padronMember(), { ...payload, feeLedgerLines: undefined }))
      .toThrow('Ese período no es cobrable en este momento');

    const member = padronMember();
    const result = recordDuesCollection(member, { ...payload, members: [member] });
    expect(result.payment.method).toBe('mixto');
    expect(result.payment.amount).toBe(preview.cash);
    const pos = result.payment.paymentSplits.find((row) => row.method === 'tarjeta');
    expect(pos.paymentPlanId).toBe('mc-6');
    // El socio que pasa a persistencia conserva el libro: la validación previa al RPC
    // usa los mismos meses.
    expect(result.member.feeLedgerLines).toBe(LEDGER);
  });

  it('un libro de otro número no se usa para validar la cuenta que paga', () => {
    const member = padronMember();
    const foreign = LEDGER.map((row) => ({ ...row, memberNumber: '90002' }));
    expect(() => recordDuesCollection(member, {
      ...mixedPayload(368000, 8000, { feeLedgerLines: foreign }),
      members: [member],
    })).toThrow('Ese período no es cobrable en este momento');
  });

  it('un mes que el libro no tiene (septiembre) sigue rechazado con los libros', () => {
    const member = padronMember();
    expect(() => recordDuesCollection(member, {
      ...mixedPayload(368000, 8000, { feeLedgerLines: LEDGER }),
      periodDueOns: [...RECEIPT_DUE_ONS, '2026-09-10'],
      members: [member],
    })).toThrow('Ese período no es cobrable en este momento');
  });
});
