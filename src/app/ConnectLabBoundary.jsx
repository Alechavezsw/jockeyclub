import { connectLabError, isConnectLab } from '../lib/supabase';
import './connectLab.css';

export default function ConnectLabBoundary({ children }) {
  if (!isConnectLab) return children;
  return (
    <div className="connect-lab">
      <aside className="connect-lab-banner" role="status">ENTORNO DE PRUEBAS · Datos ficticios</aside>
      {connectLabError ? (
        <main className="connect-lab-error" role="alert">
          <h1>Laboratorio bloqueado</h1>
          <p>{connectLabError}</p>
        </main>
      ) : children}
    </div>
  );
}
