import { describe, expect, it, vi } from 'vitest';
import { readGateSession } from './gateSession';

const session = (id) => ({ data: { session: id ? { user: { id }, access_token: 'test-access' } : null } });
const missing = { data: { session: null }, error: { name: 'AuthSessionMissingError' } };
function auth(current, renewed) {
  return { getSession: vi.fn().mockResolvedValue(current), refreshSession: vi.fn().mockResolvedValue(renewed) };
}

describe('sesión del puesto de Portería', () => {
  it('usa la sesión local vigente sin renovar el token en cada lectura', async () => {
    const client = auth(session('turno'));
    expect(await readGateSession(client, 'turno')).toBe('ready');
    expect(client.refreshSession).not.toHaveBeenCalled();
  });
  it('recupera al mismo operador aunque no hubiese sesión al iniciar la lectura', async () => {
    expect(await readGateSession(auth(session(), session('turno')), 'turno')).toBe('ready');
  });
  it('un 401 obliga a renovar la credencial incluso cuando hay un token local', async () => {
    const client = auth(session('turno'), missing);
    expect(await readGateSession(client, 'turno', true)).toBe('login');
    expect(client.refreshSession).toHaveBeenCalledTimes(1);
  });
  it('separa la sesión perdida de una interrupción de red', async () => {
    expect(await readGateSession(auth(session(), missing), 'turno')).toBe('login');
    const client = auth(session(), { error: { status: 503 }, data: { session: null } });
    expect(await readGateSession(client, 'turno')).toBe('unavailable');
  });
  it('una lectura del operador anterior no continúa con una cuenta distinta', async () => {
    const client = auth(session('otro'));
    expect(await readGateSession(client, 'turno')).toBe('changed');
    expect(client.refreshSession).not.toHaveBeenCalled();
    expect(await readGateSession(auth(session(), session('otro')), 'turno')).toBe('changed');
  });
});
