// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PoolTab from './PoolTab';

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { fullName: 'Caja' }, role: 'admin' }),
}));

vi.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: null,
}));

vi.mock('../../data/repos', () => ({
  listHouseholdByPrincipal: vi.fn(async () => []),
  listPoolAccesses: vi.fn(async () => []),
}));

function person(memberId, name, birthDate, principal = '10809') {
  return {
    memberId,
    name,
    birthDate,
    status: 'active',
    tier: 'socio_familiar',
    familyPrincipalNumber: principal,
    outstandingBalance: 0,
    nextDueDate: '2026-12-10',
  };
}

const household = [
  person('10809', 'Matias Juan Espejo Costa', '1970-01-15', '10809'),
  person('8954', 'Gilberto Costa', '1975-03-01'),
  person('1058', 'Cristina Hermelinda Mosqueira', '1980-04-01'),
  person('3922', 'Franco Gilberto Espejo', '1985-05-01'),
  person('6109', 'Cira Amada Costa', '1990-06-01'),
  person('7843', 'Emma Guadalupe Espejo', '1995-07-01'),
  person('8435', 'Alicia Romero', '2000-08-01'),
];

const formatCurrency = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;

function checkbox(name) {
  return screen.getByRole('checkbox', { name: `Cobrar derecho a pileta de ${name}` });
}

afterEach(() => {
  cleanup();
});

describe('grupo familiar de pileta', () => {
  it('deja marcar a cualquier adulto aunque el tope automático ya esté lleno', () => {
    render(
      <MemoryRouter>
        <PoolTab
          members={household}
          formatCurrency={formatCurrency}
          dayCashOpen
          poolAccesses={[]}
          paymentPlans={[]}
        />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar socio de pileta' }), {
      target: { value: '7843' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Emma Guadalupe Espejo/ }));

    const emma = checkbox('Emma Guadalupe Espejo');
    const cira = checkbox('Cira Amada Costa');
    const alicia = checkbox('Alicia Romero');
    const matias = checkbox('Matias Juan Espejo Costa');

    expect(emma.disabled).toBe(false);
    expect(cira.disabled).toBe(false);
    expect(alicia.disabled).toBe(false);
    expect(emma.checked).toBe(false);
    expect(matias.checked).toBe(true);
    expect(screen.getByText('4 de 4 · tope del grupo')).toBeTruthy();
    expect(screen.queryByText(/Tope 4 personas por grupo/)).toBeNull();

    fireEvent.click(emma);

    expect(emma.checked).toBe(true);
    expect(matias.checked).toBe(false);
    expect(screen.getByRole('button', { name: /Cobrar 4/ }).textContent).toContain('360.000');
  });
});
