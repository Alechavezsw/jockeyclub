import { describe, expect, it } from 'vitest';
import {
  allocatePoolMix,
  applyPoolAccountPass,
  buildPoolAccountEntries,
  chargePoolCanon,
  POOL_MP_PENDING,
} from './poolCheckout';

const entry = {
  id: 'pool-1',
  date: '2026-09-27',
  kind: 'member',
  memberId: '100',
  memberName: 'Ana Pérez',
  payment: { amount: 5000, method: 'efectivo', concept: 'Canon pileta socio' },
};

describe('chargePoolCanon', () => {
  it('manda el efectivo a la caja y deja cargo+pago en la cuenta del socio', async () => {
    const charged = await chargePoolCanon({
      entry,
      member: {
        id: '11111111-1111-4111-8111-111111111111',
        memberId: '100',
        name: 'Ana Pérez',
      },
      recordPoolCanon: async (payload) => {
        expect(payload.amount).toBe(5000);
        expect(payload.concept).toBe('Derecho a pileta — Ana Pérez');
        expect(payload.memberDbId).toBe('11111111-1111-4111-8111-111111111111');
        return {
          journalEntry: { id: 'je-1' },
          movement: { id: 'cm-1' },
        };
      },
    });
    expect(charged.journalEntryId).toBe('je-1');
    expect(charged.cashMovementId).toBe('cm-1');
    expect(charged.memberDbId).toBe('11111111-1111-4111-8111-111111111111');
    expect(charged.accountEntries).toHaveLength(2);
    expect(charged.accountEntries[0]).toMatchObject({
      type: 'otro',
      source: 'pool_canon',
      memberNumber: '100',
      value: 5000,
    });
    expect(charged.accountEntries[1]).toMatchObject({
      type: 'pago',
      source: 'pool_canon',
      memberNumber: '100',
      value: -5000,
    });
  });

  it('no cobra la asistencia ni escribe cuenta', async () => {
    const charged = await chargePoolCanon({
      entry: { ...entry, payment: { amount: 0, method: 'asistencia' } },
      member: { id: 'm1', memberId: '100' },
      recordPoolCanon: () => {
        throw new Error('no debería cobrar');
      },
    });
    expect(charged.memberDbId).toBe('m1');
    expect(charged.journalEntryId).toBeUndefined();
    expect(charged.accountEntries).toEqual([]);
  });

  it('deja Mercado Pago para la app', async () => {
    await expect(chargePoolCanon({
      entry: { ...entry, payment: { ...entry.payment, method: 'mercadopago' } },
      member: { name: 'Ana' },
      recordPoolCanon: async () => ({ journalEntry: { id: 'x' }, movement: { id: 'y' } }),
    })).rejects.toThrow(POOL_MP_PENDING);
  });

  it('acredita transferencia en el banco elegido', async () => {
    const charged = await chargePoolCanon({
      entry: { ...entry, payment: { ...entry.payment, method: 'transferencia' } },
      member: { id: 'm1', memberId: '100', name: 'Ana Pérez' },
      bankId: 'macro',
      recordPoolCanon: async (payload) => {
        expect(payload.method).toBe('transferencia');
        expect(payload.bankJournal).toBe('Banco Macro');
        return { journalEntry: { id: 'je-t' }, movement: null };
      },
    });
    expect(charged.journalEntryId).toBe('je-t');
    expect(charged.payment.method).toBe('transferencia');
    expect(charged.accountEntries[1].paymentMethods[0].method).toBe('transferencia');
  });

  it('Pago POS va a Tarjetas a cobrar sin movimiento de caja', async () => {
    const charged = await chargePoolCanon({
      entry: { ...entry, payment: { ...entry.payment, method: 'pos' } },
      member: { id: 'm1', memberId: '100', name: 'Ana Pérez' },
      recordPoolCanon: async (payload) => {
        expect(payload.method).toBe('tarjeta');
        expect(payload.bankJournal).toBe('Tarjetas a cobrar');
        return { journalEntry: { id: 'je-pos' }, movement: null };
      },
    });
    expect(charged.journalEntryId).toBe('je-pos');
    expect(charged.cashMovementId).toBeNull();
    expect(charged.payment.method).toBe('tarjeta');
    expect(charged.payment.methodLabel).toBe('Pago POS');
    expect(charged.payment.bankJournal).toBe('Tarjetas a cobrar');
  });
});

describe('allocatePoolMix', () => {
  it('reparte el mixto del grupo para que cada derecho cierre con su parte', () => {
    const slices = allocatePoolMix(
      [
        { method: 'efectivo', amount: 100000 },
        { method: 'transferencia', amount: 80000, bankId: 'macro' },
      ],
      [90000, 90000],
    );
    expect(slices[0]).toEqual([{ method: 'efectivo', amount: 90000 }]);
    expect(slices[1]).toEqual([
      { method: 'efectivo', amount: 10000 },
      { method: 'transferencia', amount: 80000, bankId: 'macro' },
    ]);
  });

  it('rechaza un mixto que no suma el total', () => {
    expect(() => allocatePoolMix(
      [{ method: 'efectivo', amount: 40000 }, { method: 'tarjeta', amount: 40000 }],
      [90000],
    )).toThrow(/suma del mixto/i);
  });
});

describe('chargePoolCanon mixto', () => {
  it('asienta cada medio y deja el efectivo en caja', async () => {
    const calls = [];
    const charged = await chargePoolCanon({
      entry: { ...entry, payment: { amount: 90000, method: 'mixto' } },
      member: { id: 'm1', memberId: '100', name: 'Ana Pérez' },
      splits: [
        { method: 'efectivo', amount: 40000 },
        { method: 'debito', amount: 50000, bankId: 'macro' },
      ],
      recordPoolCanon: async (payload) => {
        calls.push(payload);
        return {
          journalEntry: { id: `j-${payload.method}` },
          movement: payload.method === 'efectivo' ? { id: 'cash-mix' } : null,
        };
      },
    });
    expect(calls.map((row) => [row.method, row.amount])).toEqual([
      ['efectivo', 40000],
      ['debito', 50000],
    ]);
    expect(calls[1].bankJournal).toBe('Banco Macro');
    expect(charged.cashMovementId).toBe('cash-mix');
    expect(charged.payment.methodLabel).toBe('Pago mixto (Efectivo + Débito)');
    expect(charged.accountEntries[1].paymentMethods).toEqual([
      { method: 'efectivo', amount: 40000 },
      { method: 'debito', amount: 50000 },
    ]);
  });
});

describe('buildPoolAccountEntries / applyPoolAccountPass', () => {
  it('no mueve el saldo de cuota (cargo + pago = neto 0)', () => {
    const rows = buildPoolAccountEntries({
      entry: { ...entry, cashMovementId: 'cm-1' },
      member: { memberId: '100', name: 'Ana Pérez' },
    });
    const next = applyPoolAccountPass(
      [{ memberId: '100', outstandingBalance: 32000 }],
      rows,
    );
    expect(next[0].outstandingBalance).toBe(32000);
  });

  it('anota el invitado en la cuenta del anfitrión', () => {
    const rows = buildPoolAccountEntries({
      entry: {
        ...entry,
        id: 'pool-guest-1',
        kind: 'guest',
        guestName: 'Juan',
        hostMemberId: '100',
      },
      member: { memberId: '100', name: 'Ana Pérez' },
    });
    expect(rows[0].description).toMatch(/invitado/i);
    expect(rows[0].memberNumber).toBe('100');
  });
});
