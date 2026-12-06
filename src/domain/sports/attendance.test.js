import { describe, it, expect } from 'vitest';
import {
  duesStatus,
  upsertAttendanceMark,
  findAttendanceSession,
  markForMember,
  summarizeSession,
  disciplinesForTeacher,
} from './attendance';

describe('duesStatus', () => {
  it('marca al día o con deuda', () => {
    expect(duesStatus({ outstandingBalance: 0 }).ok).toBe(true);
    expect(duesStatus({ outstandingBalance: 12000, gateSocialPeriods: [{ dueOn: '2020-09-10', capital: 12000 }] }).id).toBe('debt');
    expect(duesStatus({ outstandingBalance: 32000, tier: 'socio_vitalicio' }).ok).toBe(true);
    expect(duesStatus({ outstandingBalance: 1466000, tier: 'comision', cuotaCategories: ['COMISION'] }).ok).toBe(true);
    expect(duesStatus({ outstandingBalance: 70000, unpaidCapital: 0, duesOpenPeriods: [] }).ok).toBe(true);
    expect(duesStatus({ status: 'suspended' }).id).toBe('suspended');
    expect(duesStatus({ status: 'inactive', outstandingBalance: 0 }).id).toBe('inactive');
    expect(duesStatus({ status: 'inactive', outstandingBalance: 0 }).ok).toBe(false);
  });

  it('adherente usa la deuda del titular', () => {
    const titular = {
      memberId: '1001',
      tier: 'socio_familiar',
      outstandingBalance: 70000,
      // Sin vencimiento viejo, un saldo de una cuota es solo el mes corriente y la puerta deja pasar.
      nextDueDate: '2026-09-10',
      gateSocialPeriods: [{ dueOn: '2026-09-10', capital: 70000 }],
      status: 'active',
    };
    const adherente = {
      memberId: '1002',
      tier: 'socio_familiar',
      familyPrincipalNumber: '1001',
      outstandingBalance: 0,
      status: 'active',
    };
    const dues = duesStatus(adherente, { members: [titular, adherente] });
    expect(dues.id).toBe('debt');
    expect(dues.label).toMatch(/titular/i);
    expect(dues.balance).toBe(70000);
  });
});

describe('asistencia', () => {
  it('guarda y alterna marcas por disciplina/día', () => {
    let sessions = [];
    sessions = upsertAttendanceMark(sessions, {
      date: '2026-09-01',
      disciplineId: 'tenis',
      disciplineName: 'Tenis',
      memberId: '1',
      memberName: 'A',
      status: 'present',
    });
    expect(findAttendanceSession(sessions, { date: '2026-09-01', disciplineId: 'tenis' })).toBeTruthy();
    expect(markForMember(sessions[0], '1').status).toBe('present');

    sessions = upsertAttendanceMark(sessions, {
      date: '2026-09-01',
      disciplineId: 'tenis',
      memberId: '1',
      status: 'absent',
    });
    expect(markForMember(sessions[0], '1').status).toBe('absent');

    const summary = summarizeSession(sessions[0], 3);
    expect(summary.absent).toBe(1);
    expect(summary.pending).toBe(2);
  });

  it('filtra disciplinas del profesor', () => {
    const catalog = [
      { id: 'tenis', name: 'Tenis', isActive: true },
      { id: 'rugby', name: 'Rugby', isActive: true },
    ];
    expect(disciplinesForTeacher(catalog, ['tenis']).map((d) => d.id)).toEqual(['tenis']);
    expect(disciplinesForTeacher(catalog, null)).toHaveLength(2);
  });
});
