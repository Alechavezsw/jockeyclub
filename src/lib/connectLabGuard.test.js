import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  CONNECT_LAB_SUPABASE_URL, connectLabConfigurationError, createConnectLabFetch,
} from './connectLabGuard.js';

const client = vi.hoisted(() => ({ create: vi.fn(() => ({ fixture: true })) }));
vi.mock('@supabase/supabase-js', () => ({ createClient: client.create }));

beforeEach(() => {
  vi.resetModules();
  client.create.mockClear();
  vi.stubEnv('VITE_CONNECT_LAB', 'true');
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'sb_publishable_fixture_only_for_tests');
});
afterEach(() => vi.unstubAllEnvs());

it('bloquea producción antes de crear el cliente y no habilita el modo demo', async () => {
  vi.stubEnv('VITE_SUPABASE_URL', 'https://papdsxgcvyncdxdvbdaa.supabase.co');
  const config = await import('./supabase.js');
  expect(config.connectLabError).toContain('bloqueada');
  expect(config.isSupabaseConfigured).toBe(false);
  expect(config.allowLocalDemoAuth).toBe(false);
  expect(config.supabase).toBeNull();
  expect(client.create).not.toHaveBeenCalled();
});

it('habilita sólo la URL exacta del laboratorio con transporte aislado', async () => {
  vi.stubEnv('VITE_SUPABASE_URL', CONNECT_LAB_SUPABASE_URL);
  const config = await import('./supabase.js');
  expect(config.connectLabError).toBe('');
  expect(config.isSupabaseConfigured).toBe(true);
  expect(client.create).toHaveBeenCalledWith(CONNECT_LAB_SUPABASE_URL,
    'sb_publishable_fixture_only_for_tests', expect.objectContaining({
      global: expect.objectContaining({ fetch: expect.any(Function) }),
    }));
});

it('la rama del laboratorio no compila sin flag o con otro destino', () => {
  const env = { VERCEL_GIT_COMMIT_REF: 'staging/connect-lab', VITE_SUPABASE_URL: CONNECT_LAB_SUPABASE_URL };
  expect(connectLabConfigurationError(env, { build: true })).toContain('VITE_CONNECT_LAB=true');
  expect(connectLabConfigurationError({ ...env, VITE_CONNECT_LAB: 'true' }, { build: true })).toBe('');
  expect(connectLabConfigurationError({ ...env, VITE_CONNECT_LAB: 'true', VITE_SUPABASE_URL: `${CONNECT_LAB_SUPABASE_URL}/extra` }, { build: true })).toContain('bloqueada');
  expect(connectLabConfigurationError({ VERCEL_GIT_COMMIT_REF: 'main' }, { build: true })).toBe('');
});

it('bloquea funciones externas y otros proyectos antes de la red, pero permite SQL de pruebas', async () => {
  const network = vi.fn(async () => new Response('{}'));
  const labFetch = createConnectLabFetch(network);
  for (const target of [
    `${CONNECT_LAB_SUPABASE_URL}/functions/v1/mp-create`,
    `${CONNECT_LAB_SUPABASE_URL}/functions/v1/send-payment-receipt`,
    'https://papdsxgcvyncdxdvbdaa.supabase.co/rest/v1/members',
  ]) {
    expect((await labFetch(target)).status).toBe(403);
  }
  expect(network).not.toHaveBeenCalled();
  await labFetch(`${CONNECT_LAB_SUPABASE_URL}/rest/v1/members`);
  expect(network).toHaveBeenCalledTimes(1);
});

it('sin flag conserva el cliente habitual de producción', async () => {
  vi.stubEnv('VITE_CONNECT_LAB', '');
  vi.stubEnv('VITE_SUPABASE_URL', 'https://papdsxgcvyncdxdvbdaa.supabase.co');
  const config = await import('./supabase.js');
  expect(config.isSupabaseConfigured).toBe(true);
  expect(config.connectLabError).toBe('');
  expect(client.create.mock.calls[0][2].global).not.toHaveProperty('fetch');
});
