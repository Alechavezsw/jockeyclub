import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import LoginView from '../../views/LoginView';
import RouteFallback from './RouteFallback';
import { macroSandboxRoute } from './macroSandboxRoute';

const ConcessionPortalView = lazy(() => import('../../views/ConcessionPortalView'));
const MemberAccessView = lazy(() => import('../../views/MemberAccessView'));

export default function PublicRoutes({ pathname, concessions, canonPayments, onLoginStart }) {
  const join = pathname.startsWith('/registro');
  return (
    <div className={`app-container ${join ? 'is-public-join' : 'is-public-login'}`} data-theme="light">
      {!join && <>
        <div className="ambient-glow ambient-glow-1" />
        <div className="ambient-glow ambient-glow-2" />
      </>}
      <main className="main-content" style={join ? { padding: 0, maxWidth: 'none' } : undefined}>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            {macroSandboxRoute}
            <Route
              path="/concesionario/:code"
              element={
                <ConcessionPortalView
                  code={decodeURIComponent(String(pathname || '').split('/').pop() || '')}
                  concessions={concessions || []}
                  canonPayments={canonPayments || []}
                />
              }
            />
            <Route path="/registro" element={<MemberAccessView />} />
            <Route path="*" element={<LoginView onLoginStart={onLoginStart} />} />
          </Routes>
        </Suspense>
      </main>
    </div>
  );
}
