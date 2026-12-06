import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Mail, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ROLE_LABELS } from '../domain/auth/roles';
import { APP_TAGLINE } from '../domain/system/appBrand';
import { JockeyWordmark, SilksBand } from '../components/brand/JockeyBrand';

export default function LoginView({ onLoginStart }) {
  const { login, authError, setAuthError, isSupabase } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [demoUsers, setDemoUsers] = useState([]);
  const [demoPasswordHint, setDemoPasswordHint] = useState('');

  const allowDemoPanel = useMemo(() => {
    if (isSupabase || import.meta.env.PROD) return false;
    if (import.meta.env.VITE_SHOW_DEMO_LOGINS === 'false') return false;
    return import.meta.env.DEV || import.meta.env.VITE_SHOW_DEMO_LOGINS === 'true';
  }, [isSupabase]);

  useEffect(() => {
    // import.meta.env.DEV explícito: sin él, el build publica el chunk de demoUsers.
    if (!import.meta.env.DEV || !allowDemoPanel || !showDemo) return undefined;
    let cancelled = false;
    import('../domain/auth/demoUsers').then((mod) => {
      if (cancelled) return;
      setDemoUsers(mod.DEMO_USERS);
      setDemoPasswordHint(mod.DEMO_PASSWORD_HINT);
    });
    return () => { cancelled = true; };
  }, [allowDemoPanel, showDemo]);

  const onSubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const nextEmail = String(data.get('email') || email || '').trim();
    const nextPassword = String(data.get('password') || password || '');
    setEmail(nextEmail);
    setPassword(nextPassword);
    setSubmitting(true);
    onLoginStart?.();
    setAuthError('');
    try {
      await login({ email: nextEmail, password: nextPassword });
    } catch {
      // error en contexto
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fade-in login-shell"
      style={{
        minHeight: '85vh',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1.1fr) minmax(320px, 420px)',
        gap: '2rem',
        alignItems: 'center',
        padding: '2rem 1.25rem',
        maxWidth: 1100,
        margin: '0 auto',
      }}
    >
      <style>{`
        @media (max-width: 860px) {
          .login-shell { grid-template-columns: 1fr !important; gap: 1.5rem !important; padding: 0 !important; }
          .login-brand-panel { text-align: center; order: -1; }
          .login-brand-panel .login-brand-title > span { display: flex !important; justify-content: center; }
          .login-brand-panel .login-brand-silks { margin-left: auto; margin-right: auto; }
          .login-brand-panel .login-brand-tagline { margin-left: auto !important; margin-right: auto !important; }
        }
        .login-brand-panel .login-brand-silks { width: min(260px, 70%); border-radius: 2px; }
        @media (max-width: 480px) {
          .login-shell { padding: 0 !important; }
        }
      `}</style>

      <section className="login-brand-panel" style={{ padding: '0.5rem 0.25rem' }}>
        <h1 className="login-brand-title" style={{ margin: '0 0 0.95rem' }}>
          <span style={{ fontSize: 'clamp(2.6rem, 6vw, 3.9rem)', display: 'inline-flex' }}>
            <JockeyWordmark variant="stacked" />
          </span>
        </h1>
        <SilksBand height={8} className="login-brand-silks" />
        <p style={{
          fontSize: '0.72rem',
          letterSpacing: '0.22em',
          textTransform: 'uppercase',
          color: 'var(--text-gold)',
          margin: '1.1rem 0 0.4rem',
        }}>
          Jockey Club San Juan · Rivadavia
        </p>
        <p className="login-brand-tagline" style={{ color: 'var(--text-secondary)', fontSize: '1.02rem', maxWidth: 420, lineHeight: 1.55, margin: 0 }}>
          {APP_TAGLINE}
        </p>
      </section>

      <div
        className="glass-card"
        style={{
          width: '100%',
          padding: '2rem 1.75rem',
          display: 'flex',
          flexDirection: 'column',
          gap: '1.15rem',
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <img
            src="/escudo-connect-384.webp"
            alt="Escudo Jockey Club San Juan"
            className="club-mark"
            style={{
              width: 120,
              height: 120,
              marginBottom: '0.65rem',
            }}
          />
          <h2 className="serif-font" style={{ fontSize: '1.25rem', margin: 0, letterSpacing: '0.1em' }}>
            ACCESO SEGURO
          </h2>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '0.35rem' }}>
            Ingrese con su cuenta institucional
          </p>
        </div>

        <form onFocus={onLoginStart} onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div>
            <label className="form-label" htmlFor="login-email">Correo electrónico</label>
            <div style={{ position: 'relative' }}>
              <Mail size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                id="login-email"
                className="form-input"
                type="email"
                required
                autoComplete="username"
                spellCheck={false}
                name="email"
                placeholder="usuario@jockeyclubsanjuan.org"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                style={{ paddingLeft: '2.4rem' }}
              />
            </div>
          </div>
          <div>
            <label className="form-label" htmlFor="login-password">Contraseña</label>
            <div style={{ position: 'relative' }}>
              <Lock size={15} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
              <input
                id="login-password"
                className="form-input"
                type="password"
                name="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ paddingLeft: '2.4rem' }}
              />
            </div>
          </div>

          {authError && (
            <div role="alert" aria-live="assertive" style={{ color: '#ef4444', fontSize: '0.85rem', display: 'flex', gap: 6, alignItems: 'center' }}>
              <Shield size={14} aria-hidden="true" /> {authError}
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={submitting} style={{ width: '100%', marginTop: '0.15rem' }}>
            {submitting ? 'Validando…' : 'Ingresar al portal'}
          </button>
        </form>

        <nav className="login-self-service" aria-label="Trámites sin usuario">
          <Link to="/registro?tramite=acceso">Ya soy socio y no tengo usuario / olvidé la contraseña</Link>
          <Link to="/registro?tramite=alta">Quiero asociarme al club</Link>
        </nav>

        <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textAlign: 'center', margin: 0, lineHeight: 1.45 }}>
          Uso exclusivo de socios, personal y autoridades del club.
          Toda actividad queda sujeta a políticas internas de acceso.
        </p>

        {allowDemoPanel && (
          <div style={{ borderTop: '1px solid var(--border-glass)', paddingTop: '0.85rem' }}>
            <button
              type="button"
              onClick={() => setShowDemo((v) => !v)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-muted)',
                fontSize: '0.75rem',
                cursor: 'pointer',
                textDecoration: 'underline',
                padding: 0,
              }}
            >
              {showDemo ? 'Ocultar accesos de prueba' : 'Entorno de desarrollo — mostrar accesos de prueba'}
            </button>
            {showDemo && (
              <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: 0 }}>
                  Clave de prueba: <code>{demoPasswordHint}</code>
                </p>
                {demoUsers.map((demo) => (
                  <button
                    key={demo.id}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setEmail(demo.email);
                      setPassword(demo.password);
                      setAuthError('');
                    }}
                    style={{ justifyContent: 'space-between', display: 'flex', fontSize: '0.78rem' }}
                  >
                    <span>{demo.fullName}</span>
                    <span style={{ color: 'var(--text-gold)' }}>{ROLE_LABELS[demo.role]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
