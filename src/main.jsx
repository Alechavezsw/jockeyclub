import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import './styles/mobile.css'
import './styles/mobile-ui.css'
import ConnectEntry from './app/ConnectEntry.jsx'
import ConnectLabBoundary from './app/ConnectLabBoundary.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <ConnectLabBoundary>
        <BrowserRouter>
          <AuthProvider>
            <ConnectEntry />
          </AuthProvider>
        </BrowserRouter>
      </ConnectLabBoundary>
    </ErrorBoundary>
  </StrictMode>,
)

// Registro de Service Worker para PWA (solo en producción: en dev rompe el HMR
// de Vite sirviendo módulos y CSS viejos desde caché)
if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then((reg) => console.log('Service Worker registrado con éxito:', reg.scope))
        .catch((err) => console.error('Error al registrar Service Worker:', err));
    });
  } else {
    // En dev, desregistrar cualquier SW previo y limpiar sus cachés
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
    if (window.caches) caches.keys().then((keys) => keys.forEach((k) => caches.delete(k)));
  }
}
