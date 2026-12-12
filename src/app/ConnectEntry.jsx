import { lazy, Suspense, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { isProductionWithoutBackend, isSupabaseConfigured } from '../lib/supabase';
import { BrandSplash } from '../components/brand/JockeyBrand';
import ConfigError from '../components/ConfigError';
import PublicRoutes from './routes/PublicRoutes';

const loadClubPortal = () => import('../App.jsx');
const ClubPortal = lazy(loadClubPortal);
const FiestasPublicView = lazy(() => import('../views/FiestasPublicView.jsx'));

function isFiestasPublicPath(pathname) {
  return pathname === '/fiestas' || String(pathname || '').startsWith('/fiestas/');
}

function clearCloudBusinessLocalCache() {
  if (!isSupabaseConfigured || typeof localStorage === 'undefined') return;
  const keep = new Set([
    'jockey-theme',
    'jockey-alert-acks',
    'jockey-notif-dismissed-v2',
    'jockey-saved-news',
    'padronFold:v1',
  ]);
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (keep.has(key)) continue;
      if (key.startsWith('sb-') || key.includes('supabase')) continue;
      if (key.startsWith('jockey-read-messages:')) continue;
      if (key.startsWith('jockey-') || key.startsWith('padronFold:')) keys.push(key);
    }
    keys.forEach((key) => localStorage.removeItem(key));
  } catch {
    /* private mode / quota */
  }
}

export default function ConnectEntry() {
  const { loading, isAuthenticated } = useAuth();
  const { pathname } = useLocation();
  useEffect(clearCloudBusinessLocalCache, []);

  if (isProductionWithoutBackend) return <ConfigError />;
  const splash = <div className="app-container"><BrandSplash page message="Cargando sesión…" detail="Validando credenciales." /></div>;
  // /fiestas es pública: no espera la sesión ni pasa por el login (el enlace se comparte en redes).
  if (isFiestasPublicPath(pathname)) {
    return <Suspense fallback={splash}><FiestasPublicView signedIn={isAuthenticated} /></Suspense>;
  }
  if (loading) return splash;
  if (isSupabaseConfigured && !isAuthenticated) {
    return <PublicRoutes pathname={pathname} onLoginStart={() => { void loadClubPortal().catch(() => {}); }} />;
  }
  return <Suspense fallback={splash}><ClubPortal /></Suspense>;
}
