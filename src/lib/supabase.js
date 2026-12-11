import { createClient } from '@supabase/supabase-js';
import {
  cleanEnv, connectLabConfigurationError, createConnectLabFetch, isConnectLabEnabled,
} from './connectLabGuard.js';

const supabaseUrl = cleanEnv(import.meta.env.VITE_SUPABASE_URL).replace(/\/+$/, '');
const supabaseAnonKey = cleanEnv(import.meta.env.VITE_SUPABASE_ANON_KEY);

const urlLooksValid = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(supabaseUrl);
const keyLooksValid =
  (supabaseAnonKey.startsWith('eyJ') && supabaseAnonKey.length > 80)
  || (supabaseAnonKey.startsWith('sb_publishable_') && supabaseAnonKey.length > 20);

export const isConnectLab = isConnectLabEnabled(import.meta.env);
export const connectLabError = connectLabConfigurationError(import.meta.env)
  || (isConnectLab && !keyLooksValid ? 'Falta la clave pública de la base de pruebas. El laboratorio está bloqueado.' : '');

export const isSupabaseConfigured = Boolean(urlLooksValid && keyLooksValid && !connectLabError);

/** Producción sin backend: no caer a demo/localStorage con datos del club. */
export const isProductionWithoutBackend = Boolean(import.meta.env.PROD && !isSupabaseConfigured);

/** Login demo solo en desarrollo local, nunca en un build de producción. */
export const allowLocalDemoAuth = Boolean(import.meta.env.DEV && !isSupabaseConfigured && !isConnectLab);

if (import.meta.env.DEV && !isConnectLab && (supabaseUrl || supabaseAnonKey) && !isSupabaseConfigured) {
  console.warn(
    '[supabase] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY inválidos o incompletos. Se usa modo local.'
  );
}

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
    global: {
      ...(isConnectLab ? { fetch: createConnectLabFetch() } : {}),
      headers: {
        'X-Client-Info': 'jockey-club-web',
      },
    },
  })
  : null;
