import { describe, expect, it } from 'vitest';
import { matchReceiptToDuesMonths } from './receiptDuesMatch';

const months = [
  { dueOn: '2026-05-10', payable: 77000, selectKey: '2026-05-10' },
  { dueOn: '2026-06-10', payable: 77000, selectKey: '2026-06-10' },
  { dueOn: '2026-07-10', payable: 70000, selectKey: '2026-07-10' },
];

describe('lectura del comprobante a la cuota del mes', () => {
  it('marca el mes más viejo si el importe es esa cuota', () => {
    const match = matchReceiptToDuesMonths({ amount: 77000, confidence: 0.9 }, months);
    expect(match.ok).toBe(true);
    expect(match.dates).toEqual(['2026-05-10']);
  });

  it('suma meses enteros desde el más viejo', () => {
    const match = matchReceiptToDuesMonths({ amount: 154000, confidence: 0.8 }, months);
    expect(match.dates).toEqual(['2026-05-10', '2026-06-10']);
  });

  it('si el comprobante nombra esos meses y el importe cierra, los marca', () => {
    const match = matchReceiptToDuesMonths({
      amount: 154000,
      confidence: 0.85,
      coveredMonths: ['2026-06', '2026-05'],
    }, months);
    expect(match.ok).toBe(true);
    expect(match.dates).toEqual(['2026-05-10', '2026-06-10']);
  });

  it('no saltea un mes anterior aunque el comprobante nombre uno posterior', () => {
    const match = matchReceiptToDuesMonths({
      amount: 70000,
      confidence: 0.9,
      coveredMonths: ['2026-07'],
    }, months);
    expect(match.ok).toBe(false);
    expect(match.reason).toMatch(/anteriores/);
  });

  it('no marca nada si el importe no es una cuota entera', () => {
    const match = matchReceiptToDuesMonths({ amount: 50000, confidence: 0.9 }, months);
    expect(match.ok).toBe(false);
  });

  it('ignora una lectura con poca confianza', () => {
    expect(matchReceiptToDuesMonths({ amount: 77000, confidence: 0.2 }, months)).toBeNull();
  });
});
