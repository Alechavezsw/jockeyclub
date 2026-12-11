// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import FiestaZonesBoard from './FiestaZonesBoard';
import { createLocalTicketSale } from '../../domain/events/fiestaTables';

const ticket = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../domain/events/exportFiestaTicketPdf', () => ({ exportFiestaTicketPdf: ticket }));
vi.mock('../../lib/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const z1 = { id: 'z1', code: 1, name: 'Zona 1', color: '#ec6a12', capacity: 40, price: 0, tablesCount: 4, seatsPerTable: 10 };
const z2 = { id: 'z2', code: 2, name: 'Zona 2', color: '#2f9a3c', capacity: 100, price: 0, tablesCount: 0, seatsPerTable: null };
const event = { id: 'ev', title: 'Cena de Navidad', status: 'published', startsAt: '2026-12-24T21:00:00-03:00', zones: [z1, z2] };
const members = Array.from({ length: 14 }, (_, i) => ({
  id: `m${i + 1}`, memberId: String(10001 + i), name: `Socio ${String(i + 1).padStart(2, '0')}`, status: 'active',
}));

function salesFor(count) {
  return members.slice(0, count).map((m, i) => ({
    ...createLocalTicketSale({ event, zone: z2, titular: m, quantity: 2 }),
    id: `s${i}`,
    registeredAt: `2026-12-${String(10 + i).padStart(2, '0')}T12:00:00Z`,
  }));
}

function renderBoard(props = {}) {
  const sellZoneSeats = props.sellZoneSeats || vi.fn(async (p) => ({ ...p, id: 'new', guestsCount: p.quantity, tableSeats: [], ticketCode: 'a'.repeat(64) }));
  render(
    <FiestaZonesBoard
      event={event}
      registrations={props.registrations || []}
      members={members}
      sellZoneSeats={sellZoneSeats}
      voidZoneSale={vi.fn()}
      saveEventZones={vi.fn()}
    />,
  );
  return { sellZoneSeats };
}

it('vende por cantidad con la mesa elegida', async () => {
  const { sellZoneSeats } = renderBoard();
  fireEvent.change(screen.getByLabelText('Buscar socio que compra'), { target: { value: 'Socio 03' } });
  fireEvent.click(screen.getByRole('button', { name: /Socio 03/ }));
  fireEvent.click(screen.getByRole('button', { name: /^1\s*Zona 1/ }));
  fireEvent.click(within(screen.getByLabelText('Cantidades rápidas')).getByRole('button', { name: '6' }));
  fireEvent.click(screen.getByRole('radio', { name: 'Mesa 3, 10 libres' }));
  expect(screen.getByText('Mesa 3', { selector: 'b' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /Vender 6 entradas/ }));
  await waitFor(() => expect(sellZoneSeats).toHaveBeenCalled());
  expect(sellZoneSeats.mock.calls[0][0]).toMatchObject({ zoneId: 'z1', quantity: 6, table: 3, total: 0 });
  expect(sellZoneSeats.mock.calls[0][0].titular.id).toBe('m3');
});

it('compradores: busca, pagina de a 10 y vuelve a comprar', () => {
  renderBoard({ registrations: salesFor(13) });
  fireEvent.click(screen.getByRole('tab', { name: /Compradores/ }));
  const table = screen.getByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(11);
  expect(screen.getByText('1–10 de 13')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
  expect(screen.getByText('11–13 de 13')).toBeTruthy();
  expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(4);

  fireEvent.change(screen.getByLabelText('Buscar comprador'), { target: { value: '10005' } });
  const rows = within(screen.getByRole('table')).getAllByRole('row');
  expect(rows).toHaveLength(2);
  expect(rows[1].textContent).toMatch(/Socio 05/);
  fireEvent.click(within(rows[1]).getByRole('button', { name: /Boleto/ }));
  expect(ticket).toHaveBeenCalledTimes(1);

  fireEvent.click(within(rows[1]).getByRole('button', { name: /Volver a comprar/ }));
  expect(screen.getByRole('tab', { name: /Vender/ }).getAttribute('aria-selected')).toBe('true');
  expect(screen.getByText(/Ya tiene 2 entradas: Zona 2 \(2\)/)).toBeTruthy();
});

it('mesas: muestra cada mesa con su ocupación', () => {
  const sale = { ...createLocalTicketSale({ event, zone: z1, titular: members[0], quantity: 7, tables: [{ table: 2, seats: 7 }] }), id: 'x' };
  renderBoard({ registrations: [sale] });
  fireEvent.click(screen.getByRole('tab', { name: /Mesas/ }));
  const mesa2 = screen.getByText('Mesa 2').closest('li');
  expect(mesa2.textContent).toMatch(/7\/10/);
  expect(mesa2.textContent).toMatch(/Socio 01/);
  expect(screen.getByText(/4 mesas de 10 · 1 con gente · 33 lugares libres/)).toBeTruthy();
});
