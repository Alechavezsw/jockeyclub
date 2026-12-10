import { describe, expect, it } from 'vitest';
import { buildDuesCollectionJournalLines } from './memberPayments';

describe('desglose contable del crédito documentado en Caja', () => {
  it.each([
    { name: 'efectivo', options: { cashAccount: 'Caja General' } },
    { name: 'POS emisor', options: { cashAccount: 'Tarjetas a cobrar', isCardPos: true,
      cardFinancing: { mode: 'issuer_keeps', financingAmount: 1200 } } },
    { name: 'POS club', options: { cashAccount: 'Tarjetas a cobrar', isCardPos: true,
      cardFinancing: { mode: 'club_keeps', financingAmount: 1200 } } },
    { name: 'mixto', options: { mixedSplits: [
      { method: 'efectivo', amount: 20000 },
      { method: 'tarjeta', amount: 42000, cardFinancing: { mode: 'issuer_keeps', financingAmount: 1200 } },
    ] } },
  ])('$name conserva77k de ingreso y aplica10k de anticipo sin registrarlos como efectivo', ({ options }) => {
    const lines = buildDuesCollectionJournalLines({ cashReceived: 62000, socialIncome: 77000,
      discount: 5000, creditApplied: 10000, ...options });
    expect(lines).toContainEqual({ account: 'Cuotas Sociales', type: 'credit', amount: 77000 });
    expect(lines).toContainEqual({ account: 'Cuotas Sociales Cobradas por Adelantado', type: 'debit', amount: 10000 });
    expect(lines).toContainEqual({ account: 'Descuentos sobre cuotas', type: 'debit', amount: 5000 });
    expect(lines.reduce((n, l) => n + (l.type === 'debit' ? l.amount : -l.amount), 0)).toBe(0);
  });

  it('crédito puro genera sólo liberación del anticipo y su ingreso, sin Caja o banco ficticios', () => {
    expect(buildDuesCollectionJournalLines({ cashReceived: 0, socialIncome: 70000, creditApplied: 70000 })).toEqual([
      { account: 'Cuotas Sociales Cobradas por Adelantado', type: 'debit', amount: 70000 },
      { account: 'Cuotas Sociales', type: 'credit', amount: 70000 },
    ]);
  });

  it('separa tenis del bruto social conservando un único crédito aplicado', () => {
    const lines = buildDuesCollectionJournalLines({ cashReceived: 74000, socialIncome: 89000,
      tennisIncome: 12000, discount: 5000, creditApplied: 10000, isCardPos: true,
      cashAccount: 'Tarjetas a cobrar', cardFinancing: { mode: 'issuer_keeps', financingAmount: 0 } });
    expect(lines).toContainEqual({ account: 'Cuotas Sociales', type: 'credit', amount: 77000 });
    expect(lines).toContainEqual({ account: 'Abonos de Tenis', type: 'credit', amount: 12000 });
    expect(lines.filter(l => l.account === 'Cuotas Sociales Cobradas por Adelantado')).toHaveLength(1);
    expect(lines.reduce((n, l) => n + (l.type === 'debit' ? l.amount : -l.amount), 0)).toBe(0);
  });
});
