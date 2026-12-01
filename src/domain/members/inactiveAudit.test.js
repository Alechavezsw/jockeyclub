import { describe, expect, it } from 'vitest';
import { classifyCategoryLabels, historicalCategoryContradictsTier, isNonMemberCategory } from './inactiveAudit';

describe('auditoría de inactivos', () => {
  it('marca grupo familiar histórico guardado como socio individual', () => {
    expect(historicalCategoryContradictsTier('GRUPO FAMILIAR (Familiar)', 'socio_individual')).toBe(true);
    expect(historicalCategoryContradictsTier('GRUPO FAMILIAR (Familiar)', 'grupo_familiar_familiar')).toBe(false);
  });

  it('un abono de tenis no saca al socio individual de su categoría', () => {
    const reading = classifyCategoryLabels(['SOCIO INDIVIDUAL', 'ABONO TENIS'], 'socio_individual');
    expect(reading.contradicts).toBe(false);
    expect(reading.nonMember).toBe(false);
    expect(reading.social).toEqual(['individual']);
  });

  it('dos cuotas sociales distintas en la misma ficha son una contradicción', () => {
    const reading = classifyCategoryLabels(
      ['SOCIO FAMILIAR', 'GRUPO FAMILIAR (Familiar)'],
      'socio_individual',
    );
    expect(reading.contradicts).toBe(true);
    expect(reading.nonMember).toBe(false);
  });

  it('el vóley de socio no convierte al integrante en no socio', () => {
    const reading = classifyCategoryLabels(
      ['GRUPO FAMILIAR (Familiar)', 'VOLEIBOL (Socio)'],
      'grupo_familiar_familiar',
    );
    expect(reading.nonMember).toBe(false);
    expect(reading.contradicts).toBe(false);
  });

  it('colonia no socio, sin cuota social, sigue siendo no socio', () => {
    expect(isNonMemberCategory('COLONIA (No Socio)', 'socio_individual')).toBe(true);
    expect(historicalCategoryContradictsTier('COLONIA (No Socio)', 'socio_individual')).toBe(true);
    expect(historicalCategoryContradictsTier('BÁSQUET (No Socio)', 'basquet_no_socio')).toBe(false);
    expect(isNonMemberCategory(['BÁSQUET (No Socio)'], 'basquet_no_socio')).toBe(true);
  });

  it('una categoría histórica vacía queda para revisión', () => {
    expect(historicalCategoryContradictsTier([], 'socio_individual')).toBe(true);
  });
});
