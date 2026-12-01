import { describe, expect, it } from 'vitest';
import { historicalCategoryContradictsTier, isNonMemberCategory } from './inactiveAudit';

describe('auditoría de inactivos', () => {
  it('marca grupo familiar histórico guardado como socio individual', () => {
    expect(historicalCategoryContradictsTier('GRUPO FAMILIAR (Familiar)', 'socio_individual')).toBe(true);
    expect(historicalCategoryContradictsTier('GRUPO FAMILIAR (Familiar)', 'grupo_familiar_familiar')).toBe(false);
  });

  it('no trata como contradicción al socio individual que ya era individual', () => {
    expect(historicalCategoryContradictsTier('SOCIO INDIVIDUAL', 'socio_individual')).toBe(false);
  });

  it('reconoce no socios deportivos y de colonia', () => {
    expect(isNonMemberCategory('COLONIA (No Socio)', 'socio_individual')).toBe(true);
    expect(isNonMemberCategory('BÁSQUET (No Socio)', 'basquet_no_socio')).toBe(true);
    expect(historicalCategoryContradictsTier('VOLEIBOL (No Socio)', 'socio_individual')).toBe(true);
    expect(historicalCategoryContradictsTier('BÁSQUET (No Socio)', 'basquet_no_socio')).toBe(false);
  });

  it('una categoría histórica vacía queda para revisión', () => {
    expect(historicalCategoryContradictsTier('', 'socio_individual')).toBe(true);
  });
});
