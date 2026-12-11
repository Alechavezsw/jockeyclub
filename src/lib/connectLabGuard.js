export const CONNECT_LAB_BRANCH = 'staging/connect-lab';
export const CONNECT_LAB_SUPABASE_URL = 'https://rkvjhezmkluimwoazpzo.supabase.co';

/** Configuración de Vercel/local: comillas, BOM y espacios accidentales. */
export function cleanEnv(value) {
  if (value == null) return '';
  return String(value)
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .replace(/[\r\n\t]/g, '');
}

export function isConnectLabEnabled(env) {
  return cleanEnv(env.VITE_CONNECT_LAB) === 'true';
}

export function connectLabConfigurationError(env, { build = false } = {}) {
  const enabled = isConnectLabEnabled(env);
  if (build && env.VERCEL_GIT_COMMIT_REF === CONNECT_LAB_BRANCH && !enabled) {
    return 'Build bloqueado: staging/connect-lab exige VITE_CONNECT_LAB=true.';
  }
  if (!enabled) return '';
  if (cleanEnv(env.VITE_SUPABASE_URL) !== CONNECT_LAB_SUPABASE_URL) {
    return 'El laboratorio requiere su base de pruebas. Revisá VITE_SUPABASE_URL: la conexión a otro proyecto está bloqueada.';
  }
  return '';
}

/** El cliente del laboratorio permite Auth/SQL/Storage, pero ninguna Edge Function. */
export function createConnectLabFetch(fetchImpl = globalThis.fetch) {
  return (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== CONNECT_LAB_SUPABASE_URL || url.pathname.startsWith('/functions/v1/')) {
      return Promise.resolve(new Response(JSON.stringify({
        error: 'Operación bloqueada en el laboratorio: las funciones externas, pagos y envíos están deshabilitados.',
      }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
    }
    return fetchImpl(input, init);
  };
}
