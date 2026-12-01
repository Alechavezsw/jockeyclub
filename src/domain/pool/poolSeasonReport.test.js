import { describe, expect, it } from 'vitest';
import { buildPoolSeasonReport } from './poolSeasonReport';
import { mergePoolSettings } from './poolAccess';

const settings = mergePoolSettings({});

describe('buildPoolSeasonReport', () => {
  const titular = {
    memberId: '100',
    name: 'Ana Titular',
    tier: 'socio_familiar',
    birthDate: '1980-01-15',
    status: 'active',
  };
  const adulto = {
    memberId: '101',
    name: 'Luis Adulto',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2005-06-01',
    status: 'active',
  };
  const nene = {
    memberId: '102',
    name: 'Teo Nene',
    tier: 'socio_familiar',
    familyPrincipalNumber: '100',
    birthDate: '2024-02-01',
    status: 'active',
  };

  it('separa pagados, impagos, menores sin cargo, edades y el flujo del día', () => {
    const report = buildPoolSeasonReport({
      today: '2026-12-15',
      settings,
      members: [titular, adulto, nene],
      accesses: [{
        id: 'a1',
        kind: 'member',
        memberId: '100',
        memberName: 'Ana Titular',
        date: '2026-12-02',
        status: 'active',
        entered: true,
        payment: { amount: 90000, method: 'efectivo', scope: 'season', concept: 'Canon pileta temporada' },
      }],
    });

    expect(report.paid.map((person) => person.memberId)).toEqual(['100']);
    expect(report.unpaid.map((person) => person.memberId)).toEqual(['101']);
    expect(report.freeCount).toBe(1);
    expect(report.collected).toBe(90000);
    expect(report.due).toBe(90000);
    expect(report.flows[0]).toMatchObject({ method: 'Efectivo', amount: 90000, count: 1 });
    expect(report.weekdays.reduce((sum, day) => sum + day.people, 0)).toBe(1);
    const canonOnly = buildPoolSeasonReport({
      today: '2026-12-01',
      settings,
      members: [titular],
      accesses: [{
        id: 'canon-1',
        kind: 'member',
        memberId: '100',
        date: '2026-12-01',
        status: 'active',
        payment: { amount: 90000, method: 'tarjeta', scope: 'season', concept: 'Canon pileta temporada' },
      }],
    });
    expect(canonOnly.days[0]).toMatchObject({ date: '2026-12-01', people: 1, amount: 90000 });
    expect(canonOnly.weekdays[1]).toMatchObject({ label: 'Martes', people: 1, amount: 90000 });
    expect(report.ages.find((band) => band.id === '0-3').free).toBe(1);
    expect(report.ages.find((band) => band.id === '40-59').paid).toBe(1);
    expect(report.ages.find((band) => band.id === '18-39').unpaid).toBe(1);
  });
});
