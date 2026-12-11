import { describe, expect, it } from 'vitest';
import {
  allocateTables,
  buildBuyers,
  buildFiestaReport,
  createLocalTicketSale,
  evaluateTicketSale,
  filterBuyers,
  paginate,
  tablesLabel,
  zoneTables,
} from './fiestaTables';
import { validateZonesDraft, zonesForSave } from './fiestaZones';

const z1 = { id: 'z1', code: 1, name: 'Zona 1', color: '#ec6a12', capacity: 12, price: 1000, tablesCount: 3, seatsPerTable: 4 };
const z2 = { id: 'z2', code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 50, price: 500, tablesCount: 0, seatsPerTable: null };
const event = { id: 'ev', title: 'Cena', status: 'published', zones: [z1, z2] };
const ana = { id: 'ana', memberId: '10001', name: 'Ana', status: 'active' };
const bruno = { id: 'bruno', memberId: '10002', name: 'Bruno', status: 'active' };

function sell(regs, { zone = z1, member = ana, quantity, table = null }) {
  const check = evaluateTicketSale({ event, zone, titular: member, quantity, table, registrations: regs });
  if (!check.canSell) throw new Error(check.blockers[0]);
  const sale = createLocalTicketSale({ event, zone, titular: member, quantity, tables: check.tables,
    tenders: [{ method: 'efectivo', amount: check.total }] });
  return [...regs, sale];
}

describe('fiestas con mesas', () => {
  it('reparte igual que el servidor y deja volver a comprar', () => {
    let regs = sell([], { quantity: 3 });
    expect(regs[0].tableSeats).toEqual([{ table: 1, seats: 3 }]);
    regs = sell(regs, { member: bruno, quantity: 2 });
    expect(regs[1].tableSeats).toEqual([{ table: 2, seats: 2 }]);
    // Vuelve a comprar: a su mesa si entra la compra entera…
    regs = sell(regs, { quantity: 1 });
    expect(regs[2].tableSeats).toEqual([{ table: 1, seats: 1 }]);
    // …y si no entra, junta en otra mesa (no la parte).
    regs = sell(regs, { quantity: 3 });
    expect(regs[3].tableSeats).toEqual([{ table: 3, seats: 3 }]);
    expect(zoneTables(z1, regs).map((t) => [t.number, t.sold, t.free])).toEqual([[1, 4, 0], [2, 2, 2], [3, 3, 1]]);
  });

  it('respeta la mesa elegida y avisa si está llena o no entra', () => {
    const regs = sell([], { quantity: 4 });
    expect(allocateTables({ zone: z1, registrations: regs, quantity: 1, table: 1 }).error).toMatch(/mesa 1 de la Zona 1 está completa/);
    expect(allocateTables({ zone: z1, registrations: regs, quantity: 2, table: 3 }).tables).toEqual([{ table: 3, seats: 2 }]);
    expect(allocateTables({ zone: z2, registrations: [], quantity: 2, table: 1 }).error).toMatch(/no está dividida en mesas/);
    const over = evaluateTicketSale({ event, zone: z1, titular: ana, quantity: 9, registrations: regs });
    expect(over.blockers).toContain('En la Zona 1 quedan 8 entradas.');
  });

  it('un grupo más grande que una mesa se reparte', () => {
    const big = { ...z1, id: 'z9', capacity: 30, tablesCount: 3, seatsPerTable: 10 };
    expect(allocateTables({ zone: big, registrations: [], quantity: 13 }).tables).toEqual([{ table: 1, seats: 10 }, { table: 2, seats: 3 }]);
    expect(tablesLabel([{ table: 1, seats: 10 }, { table: 2, seats: 3 }])).toBe('Mesas 1 (10) y 2 (3)');
    expect(tablesLabel([{ table: 4, seats: 2 }])).toBe('Mesa 4');
  });

  it('agrupa compras por socio, busca y pagina de a 10', () => {
    let regs = sell([], { quantity: 2 });
    regs = sell(regs, { zone: z2, quantity: 5 });
    regs = sell(regs, { member: bruno, quantity: 1 });
    const buyers = buildBuyers(event, regs, (id) => ({ ana, bruno }[id]));
    const a = buyers.find((b) => b.memberId === 'ana');
    expect(a).toMatchObject({ tickets: 7, paid: 4500, number: '10001' });
    expect(a.purchases).toHaveLength(2);
    expect(a.places.map((p) => [p.zone.code, p.table, p.seats])).toEqual([[1, 1, 2], [2, null, 5]]);
    expect(filterBuyers(buyers, 'brú').map((b) => b.name)).toEqual(['Bruno']);
    expect(filterBuyers(buyers, '10001').map((b) => b.name)).toEqual(['Ana']);

    const many = Array.from({ length: 23 }, (_, i) => i);
    expect(paginate(many, 0)).toMatchObject({ page: 0, pages: 3, from: 1, to: 10, total: 23 });
    expect(paginate(many, 2)).toMatchObject({ from: 21, to: 23 });
    expect(paginate(many, 9).page).toBe(2);
    expect(paginate([], 0)).toMatchObject({ from: 0, to: 0, pages: 1 });
  });

  it('el reporte cuenta personas por mesa, importe por zona y monto final', () => {
    let regs = sell([], { quantity: 3 });
    regs = sell(regs, { member: bruno, quantity: 2 });
    regs = sell(regs, { zone: z2, quantity: 4 });
    regs = [...regs, { ...regs[1], id: 'anulada', status: 'revoked' }];
    const report = buildFiestaReport(event, regs, (id) => ({ ana, bruno }[id]));
    expect(report.zones[0].tables.map((t) => [t.number, t.sold, t.amount, t.buyers])).toEqual([
      [1, 3, 3000, [{ name: 'Ana', seats: 3 }]],
      [2, 2, 2000, [{ name: 'Bruno', seats: 2 }]],
      [3, 0, 0, []],
    ]);
    expect(report.zones.map((z) => [z.name, z.sold, z.amount])).toEqual([['Zona 1', 5, 5000], ['Zona 2', 4, 2000]]);
    expect(report.zones[1].unassigned).toEqual([{ name: 'Ana', seats: 4, amount: 2000 }]);
    expect(report.totals).toMatchObject({ sold: 9, amount: 7000, buyers: 2, tables: 3, tablesUsed: 2 });
    expect(report.byMethod).toEqual({ efectivo: 7000 });
  });

  it('zonas con mesas: el cupo sale de mesas × personas', () => {
    const [saved] = zonesForSave([{ code: 1, name: 'Zona 1', color: '#ec6a12', tablesCount: '10', seatsPerTable: '8', capacity: '', price: '15000' }]);
    expect(saved).toMatchObject({ capacity: 80, tablesCount: 10, seatsPerTable: 8, price: 15000 });
    expect(validateZonesDraft([{ code: 1, name: 'Zona 1', tablesCount: 10, seatsPerTable: '', price: 1 }]))
      .toEqual(['Indicá cuántas personas entran en cada mesa de Zona 1 (de 1 a 50).']);
    expect(validateZonesDraft([{ code: 1, name: 'Zona 1', tablesCount: 10, seatsPerTable: 8, price: 1 }])).toEqual([]);
  });
});
