// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import MpVoidReviews from './MpVoidReviews';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { from: vi.fn() } }));
afterEach(cleanup);

function renderReviews(response) {
  const query = { select: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), range: vi.fn().mockResolvedValue(response) };
  supabase.from.mockReturnValue(query);
  render(<MpVoidReviews formatCurrency={String} />);
  return query;
}

it('muestra el motivo y la operación pendiente que debe verificar Contaduría', async () => {
  const query = renderReviews({ data: [{ payment_id: 'test', provider_payment_id: 'MP-TEST', member_number: '123',
    amount: 82000, reason: 'Verificar devolución' }] });
  expect((await screen.findByRole('listitem')).textContent).toContain('Socio Nº 123 · 82000 · Operación MP-TEST · Verificar devolución');
  expect(query.is).toHaveBeenCalledWith('resolved_at', null);
  expect(screen.getByText(/Los recibos siguen pagados/)).toBeTruthy();
});

it('informa a Administración si la consulta falla', async () => {
  renderReviews({ error: { message: 'Error de conexión' } });
  expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron consultar');
});
