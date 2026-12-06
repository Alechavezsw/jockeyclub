// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ConnectEntry from './ConnectEntry';

const fixture = vi.hoisted(() => ({
  auth: { loading: false, isAuthenticated: false },
  cloud: true, offlineBuild: false, portalLoaded: vi.fn(),
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => fixture.auth }));
vi.mock('../lib/supabase', () => ({
  get isSupabaseConfigured() { return fixture.cloud; },
  get isProductionWithoutBackend() { return fixture.offlineBuild; },
}));
vi.mock('../App.jsx', () => {
  fixture.portalLoaded();
  return { default: () => 'Panel de prueba' };
});
afterEach(cleanup);

it('abre el ingreso público en una ruta interna y carga el panel recién al tener sesión', async () => {
  const app = () => <MemoryRouter initialEntries={['/panel/members_search']}><ConnectEntry /></MemoryRouter>;
  const view = render(app());
  expect(await screen.findByLabelText('Correo electrónico')).toBeTruthy();
  expect(fixture.portalLoaded).not.toHaveBeenCalled();
  fixture.auth = { loading: false, isAuthenticated: true };
  view.rerender(app());
  expect(await screen.findByText('Panel de prueba')).toBeTruthy();
  fixture.auth = { loading: false, isAuthenticated: false };
  view.rerender(app());
  expect(screen.queryByText('Panel de prueba')).toBeNull();
  expect(screen.getByLabelText('Correo electrónico')).toBeTruthy();
});

it('conserva el aviso de configuración en el build sin conexión al club', () => {
  fixture.offlineBuild = true;
  try {
    render(<MemoryRouter><ConnectEntry /></MemoryRouter>);
    expect(screen.getByText('El club no está conectado')).toBeTruthy();
  } finally {
    fixture.offlineBuild = false;
  }
});
