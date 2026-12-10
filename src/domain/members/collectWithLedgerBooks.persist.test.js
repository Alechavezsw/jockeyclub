/**
 * El mismo cobro de `collectWithLedgerBooks.test.js`, hasta la RPC POS: la defensa de
 * `commitDuesCollection` vuelve a validar los meses y no debe rechazar marzo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true }));

const registrarCobroPos = vi.fn();
const registrarCobro = vi.fn();

vi.mock('../../data/repos', async () => {
  const actual = await vi.importActual('../../data/repos');
  return {
    ...actual,
    registrarCobroPos: (...args) => registrarCobroPos(...args),
    registrarCobro: (...args) => registrarCobro(...args),
    findDuesJournalBySourceId: vi.fn(async () => null),
    patchMemberPaymentChargeScope: vi.fn(async () => null),
  };
});

import { setRuntimeTierCatalog } from './tiers';
import { persistDuesCollection, recordDuesCollection } from './memberPayments';
import { LEDGER, RECEIPT_DUE_ONS, mixedPayload, padronMember } from './fixtures/ledgerGapMember';

beforeEach(() => {
  setRuntimeTierCatalog([
    { id: 'socio_individual', name: 'SOCIO INDIVIDUAL', monthlyDues: 40000, sortOrder: 1 },
  ]);
  registrarCobroPos.mockReset();
  registrarCobro.mockReset();
});

describe('persistir el cobro mixto con POS de una socia con hueco en el libro', () => {
  it('llega a la RPC POS con los meses del recibo y sin septiembre', async () => {
    registrarCobroPos.mockResolvedValue({
      payment: { id: '11111111-1111-4111-8111-111111111111', amount: 368000, method: 'mixto', date: '2026-12-10' },
      outstandingBalance: 21600,
      nextDueDate: null,
      imputations: [],
      journal: { entry: { id: '22222222-2222-4222-8222-222222222222', status: 'posted' }, lines: [], idempotent: false },
      authorized: true,
    });
    const member = padronMember();
    const draft = recordDuesCollection(member, {
      ...mixedPayload(368000, 8000, { feeLedgerLines: LEDGER }),
      members: [member],
    });
    draft.payment.id = 'local-mixto-1';

    const saved = await persistDuesCollection(draft, {
      setMembers: () => {},
      addJournalEntry: vi.fn(async () => { throw new Error('el asiento lo publica la RPC'); }),
    });

    expect(registrarCobroPos).toHaveBeenCalledTimes(1);
    expect(registrarCobro).not.toHaveBeenCalled();
    const { periods } = registrarCobroPos.mock.calls[0][0];
    const sent = (periods.dueOns || periods.schedule.map((row) => row.dueOn))
      .map((dueOn) => String(dueOn).slice(0, 10));
    expect(sent).toEqual(RECEIPT_DUE_ONS);
    // La RPC autoriza cada tramo POS con su financiación: el fijo cargado en caja tiene
    // que viajar en el tramo, o el servidor calcula el cupón sin financiación.
    const pos = periods.paymentSplits.find((row) => row.method === 'tarjeta');
    expect(Number(pos.financingFixed)).toBe(54750);
    expect(Number(pos.voucherAmount)).toBe(354750);
    expect(saved.payment.id).toBe('11111111-1111-4111-8111-111111111111');
  }, 15000);

  it('sin los libros, la defensa previa a la RPC lo rechazaría (el error de la caja)', async () => {
    const member = padronMember();
    const draft = recordDuesCollection(member, {
      ...mixedPayload(368000, 8000, { feeLedgerLines: LEDGER }),
      members: [member],
    });
    draft.payment.id = 'local-mixto-2';
    const { feeLedgerLines, ...withoutBooks } = draft.member;
    expect(feeLedgerLines).toBe(LEDGER);
    await expect(persistDuesCollection({ ...draft, member: withoutBooks }, { setMembers: () => {} }))
      .rejects.toThrow('Ese período no es cobrable en este momento');
    expect(registrarCobroPos).not.toHaveBeenCalled();
  }, 15000);
});
