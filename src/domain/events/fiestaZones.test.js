import { describe, expect, it } from 'vitest';
import {
  FIESTA_ZONE_PRESET,
  buildZoneBoard,
  createLocalZoneSale,
  evaluateZoneSale,
  presetZones,
  validateZonesDraft,
  zoneInk,
} from './fiestaZones';

const zones = presetZones({ capacity: 4, price: 1000 }).map((z) => ({ ...z, id: `z${z.code}` }));
const event = { id: 'ev1', title: 'Cena de Navidad', status: 'published', zones };
const ana = { id: 'u-ana', memberId: '10001', name: 'Ana', status: 'active' };
const socio = (m) => ({ kind: 'socio', memberId: m.id, memberNumber: m.memberId, name: m.name });

describe('zonas de fiesta', () => {
  it('trae las cinco zonas con los colores del flyer', () => {
    expect(FIESTA_ZONE_PRESET.map((z) => z.colorName)).toEqual(['Naranja', 'Verde', 'Amarillo', 'Fucsia', 'Oro']);
    expect(zoneInk('#f2c200')).toBe('#3d2f00');
    expect(zoneInk('#d81b7d')).toBe('#ffffff');
  });

  it('pide cupo y precio para cada zona', () => {
    expect(validateZonesDraft(presetZones({ capacity: 0, price: '' }))).toHaveLength(10);
    expect(validateZonesDraft(presetZones({ capacity: 1000, price: 1000 }))).toEqual([]);
  });

  it('cuenta lugares, socios, invitados y plata por zona', () => {
    const sale = createLocalZoneSale({
      event, zone: zones[0], titular: ana,
      tenders: [{ method: 'efectivo', amount: 1500 }, { method: 'transferencia', amount: 500, bankId: 'macro' }],
      attendees: [socio(ana), { kind: 'invitado', name: '  Juan   Pérez ' }],
    });
    expect(sale.paymentMethod).toBe('mixto');
    const board = buildZoneBoard(event, [sale, { ...sale, id: 'x', status: 'revoked' }]);
    expect(board.zones[0]).toMatchObject({ sold: 2, free: 2, pct: 50, socios: 1, invitados: 1, collected: 2000 });
    expect(board.totals).toMatchObject({ capacity: 20, sold: 2, free: 18, collected: 2000, sales: 1 });
    expect(board.byMethod).toEqual({ efectivo: 1500, transferencia: 500 });
    expect(sale.attendees[1].name).toBe('Juan Pérez');
  });

  it('avisa cupo lleno, socio repetido y titular no habilitado antes de cobrar', () => {
    const first = createLocalZoneSale({
      event, zone: zones[0], titular: ana, tenders: [{ method: 'efectivo', amount: 3000 }],
      attendees: [socio(ana), { kind: 'invitado', name: 'Uno Uno' }, { kind: 'invitado', name: 'Dos Dos' }],
    });
    const regs = [first];
    const full = evaluateZoneSale({
      event, zone: zones[0], titular: ana, registrations: regs,
      attendees: [{ kind: 'invitado', name: 'Tres Tres' }, { kind: 'invitado', name: 'Cuatro Cuatro' }],
    });
    expect(full.blockers).toContain('En la Zona 1 queda 1 lugar.');
    const repeated = evaluateZoneSale({ event, zone: zones[1], titular: ana, registrations: regs, attendees: [socio(ana)] });
    expect(repeated.blockers).toContain('Ana ya tiene lugar en Zona 1.');
    const blocked = evaluateZoneSale({
      event, zone: zones[1], titular: ana, registrations: [], attendees: [socio(ana)], isOperational: () => false,
    });
    expect(blocked.blockers).toContain('El socio que compra tiene que estar activo.');
    const ok = evaluateZoneSale({ event, zone: zones[1], titular: ana, registrations: [], attendees: [socio(ana), { kind: 'invitado', name: 'Ema Paz' }] });
    expect(ok).toMatchObject({ canSell: true, seats: 2, total: 2000 });
  });
});
