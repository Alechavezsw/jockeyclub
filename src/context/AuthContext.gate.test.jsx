// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from './AuthContext';
import { supabase } from '../lib/supabase';

vi.mock('../lib/supabase', () => ({
  allowLocalDemoAuth: false, isSupabaseConfigured: true,
  supabase: { auth: { onAuthStateChange: vi.fn(), getSession: vi.fn(), refreshSession: vi.fn() }, from: vi.fn(), rpc: vi.fn() },
}));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('la pérdida de sesión en pleno turno pausa Portería y recupera la misma cuenta al volver la red', async () => {
  const session = { user: { id: 'operador-prueba' }, access_token: 'test-token' };
  let onAuth;
  supabase.auth.onAuthStateChange.mockImplementation(listener => {
    onAuth = listener;
    return { data: { subscription: { unsubscribe() {} } } };
  });
  supabase.from.mockImplementation(table => ({
    select: () => ({ eq: () => ({
      maybeSingle: async () => ({ data: { id: session.user.id, full_name: 'Prueba', role: 'gate_operator' } }),
      is: async () => ({ data: [] }),
      data: table === 'members' ? [] : null,
    }) }),
  }));
  function Status() {
    const { user, role, gateSessionIssue } = useAuth();
    return <p>{user ? role : 'sin usuario'} · {gateSessionIssue || 'lista'}</p>;
  }
  render(<StrictMode><AuthProvider><Status /></AuthProvider></StrictMode>);
  act(() => onAuth('INITIAL_SESSION', session));
  await screen.findByText('gate_operator · lista');
  supabase.auth.getSession.mockResolvedValue({ data: { session: null } });
  supabase.auth.refreshSession.mockResolvedValue({ data: { session: null }, error: { name: 'AuthSessionMissingError' } });
  act(() => onAuth('SIGNED_OUT', null));
  expect(screen.getByText('gate_operator · checking')).toBeTruthy();
  await screen.findByText('gate_operator · login');
  expect(supabase.auth.refreshSession).toHaveBeenCalledTimes(1);
  supabase.auth.getSession.mockResolvedValue({ data: { session } });
  act(() => window.dispatchEvent(new Event('online')));
  await waitFor(() => expect(screen.getByText('gate_operator · lista')).toBeTruthy());
});
