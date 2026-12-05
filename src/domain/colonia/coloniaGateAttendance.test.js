import { describe, expect, it } from 'vitest';
import { shouldMarkColoniaFromGate } from './coloniaGateAttendance';

const guestNumbers = new Set(['5001']);

describe('asistencia de Colonia desde portería', () => {
  it('pide el presente para el no socio de Colonia y para el alumno de su grupo', () => {
    expect(shouldMarkColoniaFromGate({
      memberId: '5001',
      tier: 'colonia_no_socio',
      cuotaCategories: ['COLONIA (No socio)'],
    }, guestNumbers)).toBe(true);
    expect(shouldMarkColoniaFromGate({
      memberId: '5002',
      familyPrincipalNumber: '5001',
      tier: 'grupo_familiar',
    }, guestNumbers)).toBe(true);
  });

  it('reconoce al titular de Colonia recuperado al leer una credencial fuera del padrón en memoria',()=>{
    const child={memberId:'5002',familyPrincipalNumber:'5001',tier:'grupo_familiar'};
    expect(shouldMarkColoniaFromGate(child,new Set(),{memberId:'5001',tier:'colonia_no_socio'})).toBe(true);
    expect(shouldMarkColoniaFromGate(child,new Set(),{memberId:'5010',tier:'colonia_no_socio'})).toBe(false);
  });

  it('no pide el presente para un socio del club', () => {
    expect(shouldMarkColoniaFromGate({
      memberId: '10613',
      tier: 'socio_familiar',
      cuotaCategories: ['SOCIO FAMILIAR'],
    }, guestNumbers)).toBe(false);
    expect(shouldMarkColoniaFromGate({
      memberId: '10614',
      familyPrincipalNumber: '10613',
      tier: 'grupo_familiar',
    }, guestNumbers)).toBe(false);
  });
});
