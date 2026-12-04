import { describe, expect, it } from 'vitest';
import {
  classifyBajaMotivo,
  decorateBaja,
  PADRON_BAJA_OPTIONS,
  parseArDate,
  summarizeBajas,
  membershipMoveExportRows,
  uniqueBajas,
  livePadronBajas,
  combineMembershipBajas,
  bajaLicenciaLists,
  bajaLicenciaTableRows,
} from './membershipMoves';

describe('membershipMoves', () => {
  it('ofrece en el padrón los mismos motivos que las tarjetas de baja', () => {
    expect(PADRON_BAJA_OPTIONS.map((opt) => opt.label)).toEqual([
      'Mora / falta de pago',
      'Licencia',
      'Baja con nota',
      'Duplicado',
      'Mayoridad',
      'Grupo familiar',
      'Otro',
    ]);
    for (const opt of PADRON_BAJA_OPTIONS) {
      expect(classifyBajaMotivo(opt.label).id).toBe(opt.id);
    }
  });

  it('colorea los motivos de baja', () => {
    expect(classifyBajaMotivo('LICENCIA 1 AÑO - CON NOTA FECHA 03/8/26').id).toBe('licencia');
    expect(classifyBajaMotivo('Baja x mora - fecha 10/9/26').id).toBe('mora');
    expect(classifyBajaMotivo('Baja x duplicado- fecha 20/8/26').id).toBe('duplicado');
    expect(classifyBajaMotivo('BAJA CON NOTA AUTORIZADA 11/8/26').id).toBe('renuncia');
    expect(classifyBajaMotivo('Baja x cumplir la mayoría de edad (26 años)').id).toBe('mayoria');
    expect(classifyBajaMotivo('BAJA POR PERTENECER AL G-F DE 9379').id).toBe('grupo');
    expect(classifyBajaMotivo('Baja Familiar').id).toBe('grupo');
    expect(classifyBajaMotivo('Baja Familiar por Mora').id).toBe('mora');
    expect(classifyBajaMotivo('Liga no socio').id).toBe('liga');
    expect(classifyBajaMotivo('baja por afiliarse nuevamente 01/08/2026').id).toBe('reempadron');
    expect(classifyBajaMotivo('BAJA X MOR + 6 MESES').id).toBe('mora');
    expect(classifyBajaMotivo('Bja x morosidas').id).toBe('mora');
    expect(classifyBajaMotivo('baja x morodiad').id).toBe('mora');
    expect(classifyBajaMotivo('socio moroso').id).toBe('mora');
  });

  it('parsea fecha argentina y resume colores', () => {
    expect(parseArDate('03/08/2026')).toBe('2026-08-03');
    const rows = uniqueBajas([
      { memberId: '10798', name: 'Monica Vives', date: '2026-08-03', motivo: 'LICENCIA 1 AÑO' },
      { memberId: '10798', name: 'Monica Vives', date: '2026-08-03', motivo: 'LICENCIA 1 AÑO' },
      { memberId: '10446', name: 'Andrea Calvo', date: '2026-08-11', motivo: 'BAJA POR NO PAGAR' },
    ]);
    expect(rows).toHaveLength(2);
    expect(decorateBaja(rows[0]).color).toBeTruthy();
    const summary = summarizeBajas(rows);
    expect(summary.find((s) => s.id === 'mora')?.count).toBe(1);
    expect(summary.find((s) => s.id === 'licencia')?.count).toBe(1);
    const live = uniqueBajas(livePadronBajas([
      { memberId: '55', name: 'Ana', status: 'active', pendingBaja: true, bajaPresentada: '2026-11-06', bajaMotivo: 'Licencia', bajaActorName: 'Ana Admin', bajaRegistradaAt: '2026-11-06T11:46:00.000Z' },
      { memberId: '56', name: 'Luis', status: 'active' },
    ]));
    expect(live).toHaveLength(1);
    expect(live[0].kind).toBe('licencia');
    expect(live[0].fromApp).toBe(true);
    expect(live[0].actorName).toBe('Ana Admin');
    expect(live[0].registeredAt).toContain('T11:46');
  });

  it('marca la baja de la app y no vuelve a listar a quien ya reactivó', () => {
    const rows = livePadronBajas([
      {
        memberId: '70',
        name: 'Inés',
        status: 'inactive',
        bajaMotivo: 'Baja con nota',
        bajaPresentada: '2026-12-01',
        bajaFecha: '2026-12-01',
        bajaRegistradaAt: '2026-12-01T15:00:00.000Z',
        bajaActorName: 'Secretaría',
      },
      {
        memberId: '71',
        name: 'Omar',
        status: 'active',
        bajaMotivo: 'Licencia',
        bajaPresentada: '2026-10-01',
        bajaRegistradaAt: '2026-10-01T12:00:00.000Z',
        reactivateRegistradaAt: '2026-11-20T12:00:00.000Z',
      },
    ]);
    expect(rows.map((row) => row.memberId)).toEqual(['70']);
    expect(rows[0].fromApp).toBe(true);
    const listed = uniqueBajas([
      ...rows,
      { memberId: '70', name: 'Inés', date: '2026-12-01', motivo: 'Baja con nota' },
    ]);
    expect(listed).toHaveLength(1);
    expect(listed[0].fromApp).toBe(true);
    expect(bajaLicenciaTableRows(listed)[0][6]).toBe('App · Baja con nota');
    const combined = combineMembershipBajas(
      [{ memberId: '70', name: 'Inés', date: '2026-12-01', motivo: 'Baja con nota' }],
      [],
      [{ memberId: '70', name: 'Inés', status: 'inactive', bajaMotivo: 'Baja con nota', bajaPresentada: '2026-12-01', bajaRegistradaAt: '2026-12-01T15:00:00.000Z' }],
    );
    expect(combined).toHaveLength(1);
    expect(combined[0].fromApp).toBe(true);
  });

  it('arma altas y bajas con el motivo clasificado y suma altas nuevas del portal', () => {
    const rows = membershipMoveExportRows({
      periodTo: '2026-09-01',
      altas: [{ memberId: '100', name: 'Ana', date: '2026-08-02', movimiento: 'Alta Societas' }],
      bajas: [{ memberId: '200', name: 'Luis', date: '2026-08-10', motivo: 'Baja x mora' }],
      members: [
        { memberId: '300', name: 'Eva', joinDate: '2026-09-12', documentNumber: '30111222' },
        { memberId: '100', name: 'Ana', joinDate: '2026-09-20' },
      ],
    });
    expect(rows.map((row) => row.memberId)).toEqual(['300', '200', '100']);
    expect(rows[0].kind).toBe('Alta en el portal');
    expect(rows[1].kind).toBe('Mora / falta de pago');
    expect(rows[2].kind).toBe('Alta');
  });

  it('separa bajas y licencias para la lista descargable', () => {
    const { bajas, licencias } = bajaLicenciaLists([
      { memberId: '10798', name: 'Monica Vives', date: '2026-08-03', motivo: 'LICENCIA 1 AÑO', effectiveOn: '2026-09-01' },
      { memberId: '10446', name: 'Andrea Calvo', date: '2026-08-11', motivo: 'BAJA POR NO PAGAR' },
    ]);
    expect(licencias.map((row) => row.memberId)).toEqual(['10798']);
    expect(bajas.map((row) => row.memberId)).toEqual(['10446']);
    expect(bajaLicenciaTableRows(licencias)[0]).toEqual([
      '10798',
      'Monica Vives',
      '',
      '03/08/2026',
      '01/09/2026',
      'LICENCIA 1 AÑO',
      'Licencia',
      '',
    ]);
  });
});
