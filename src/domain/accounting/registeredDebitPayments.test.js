import { describe, expect, it } from 'vitest';
import {
  groupRegisteredDebitPayments,
  registeredDebitBrand,
  registeredDebitPaymentFromRow,
} from './registeredDebitPayments';

describe('registeredDebitBrand', () => {
  it('separa visa y mastercard, crédito y débito', () => {
    expect(registeredDebitBrand({ importSource: 'visa-debito-202612' })).toBe('VISA');
    expect(registeredDebitBrand({ importSource: 'visa-debito-202612-complementario-96' })).toBe('VISA DEBITO');
    expect(registeredDebitBrand({ sourceFile: 'Visa debito diciembre 2026.xlsx' })).toBe('VISA DEBITO');
    expect(registeredDebitBrand({ sourceFile: 'Visa diciembre 2026.xlsx' })).toBe('VISA');
    expect(registeredDebitBrand({ importSource: 'mastercard-debito-202612' })).toBe('MASTERCARD');
    expect(registeredDebitBrand({ sourceFile: 'Master diciembre 2026.xlsx' })).toBe('MASTERCARD');
    expect(registeredDebitBrand({ sourceFile: 'DATA DICIEMBRE 2026.xlsx' })).toBe('DATA');
    expect(registeredDebitBrand({ methodLabel: 'Débito Banco Macro' })).toBe('');
  });
});

describe('groupRegisteredDebitPayments', () => {
  it('deja las cuatro marcas y suma solo la que tiene cobros', () => {
    const row = registeredDebitPaymentFromRow({
      id: 'p1',
      amount: 70000,
      paid_at: '2026-12-01',
      concept: 'Cuota social · Diciembre de 2026 · Débito Visa',
      receipt_number: 'RC-1',
      meta: { importSource: 'visa-debito-202612' },
      members: { member_number: '11003', full_name: 'Castilla Guerra' },
    });
    const groups = groupRegisteredDebitPayments([row]);
    expect(groups.map((group) => group.label)).toEqual([
      'Visa crédito',
      'Visa débito',
      'Mastercard crédito',
      'DATA',
    ]);
    expect(groups[0].rows).toHaveLength(1);
    expect(groups[0].amount).toBe(70000);
    expect(groups[1].rows).toHaveLength(0);
    expect(groups[3].rows).toHaveLength(0);
    expect(row.memberId).toBe('11003');
  });
});
