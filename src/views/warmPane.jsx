import { Suspense, useRef } from 'react';

const PANE_FALLBACK = (
  <article className="glass-card fade-in" style={{ padding: '1.25rem' }}>
    <p className="ops-muted" style={{ margin: 0 }}>Cargando módulo…</p>
  </article>
);

export function samePaneNode(prev, next) {
  if (Object.is(prev, next)) return true;
  if (typeof prev === 'function' || typeof next === 'function') {
    return typeof prev === 'function' && typeof next === 'function';
  }
  if (Array.isArray(prev) || Array.isArray(next)) {
    if (!Array.isArray(prev) || !Array.isArray(next) || prev.length !== next.length) return false;
    // Un padrón nuevo ya es otro dato: no se recorre socio por socio.
    if (prev.length > 40) return false;
    for (let i = 0; i < prev.length; i += 1) {
      if (!samePaneNode(prev[i], next[i])) return false;
    }
    return true;
  }
  if (!prev || !next || typeof prev !== 'object' || typeof next !== 'object') return false;
  if (prev.$$typeof || next.$$typeof) {
    if (prev.type !== next.type || prev.key !== next.key) return false;
    return samePaneProps(prev.props, next.props);
  }
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length || prevKeys.length > 12) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i];
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (!samePaneNode(prev[key], next[key])) return false;
  }
  return true;
}

function samePaneProps(prev, next) {
  if (prev === next) return true;
  if (!prev || !next) return false;
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (let i = 0; i < prevKeys.length; i += 1) {
    const key = prevKeys[i];
    if (!Object.prototype.hasOwnProperty.call(next, key)) return false;
    if (!samePaneNode(prev[key], next[key])) return false;
  }
  return true;
}

/** La pantalla que se deja sigue montada. No se redibuja si los datos son los mismos. */
export function WarmPane({ on, children }) {
  const frozen = useRef(null);
  // El elemento guardado es el último dibujo. Si los datos no cambiaron, no se vuelve a armar.
  // eslint-disable-next-line react-hooks/refs -- se lee y se escribe el último elemento a propósito
  if (on && (!frozen.current || !samePaneNode(frozen.current, children))) {
    frozen.current = children;
  }
  // eslint-disable-next-line react-hooks/refs
  if (!frozen.current) return null;
  return (
    <div hidden={!on}>
      <Suspense fallback={PANE_FALLBACK}>
        {/* eslint-disable-next-line react-hooks/refs */}
        {frozen.current}
      </Suspense>
    </div>
  );
}
