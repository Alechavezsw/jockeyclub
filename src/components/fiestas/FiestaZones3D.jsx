import { useEffect, useRef, useState } from 'react';
import { ZONE_SHAPES } from '../erp/FiestaZoneMap';
import './fiestaZones3d.css';

/**
 * El mapa de zonas de la cena en 3D, hecho con transformaciones CSS (sin librerías): el predio
 * inclinado, cada zona es una plataforma de su color (más alta cuanto más cupo tiene) y la
 * pileta queda arriba, como en el mapa impreso. Se gira arrastrando de costado (en el celular el
 * gesto vertical sigue haciendo scroll) y cada zona se toca para elegirla.
 */

// El dibujo usa las coordenadas del mapa impreso: viewBox 30 190 420 390.
const VX = 30;
const VY = 190;
const WORLD_W = 420;
const WORLD_H = 390;
const BASE_TILT = 54;
const BASE_SPIN = -18;

function zoneHeight(capacity, maxCapacity) {
  return 6 + (Number(capacity) / (maxCapacity || 1)) * 10;
}

function tint(hex, alpha) {
  const h = String(hex || '#999999').replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function shade(hex, factor) {
  const h = String(hex || '#999999').replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * factor));
  return `rgb(${r}, ${g}, ${b})`;
}

function Ground() {
  return (
    <svg className="fz3-ground" viewBox={`${VX} ${VY} ${WORLD_W} ${WORLD_H}`} aria-hidden="true">
      <rect x={VX} y={VY} width={WORLD_W} height={WORLD_H} rx="14" fill="#cfdcbf" />
      <g fill="#b9cba7">
        <circle cx="45" cy="300" r="26" /><circle cx="215" cy="545" r="20" /><circle cx="440" cy="215" r="22" />
      </g>
      <g fill="#ece5d4" stroke="#ddd3bd" strokeWidth="1">
        <rect x="235" y={VY} width="14" height={WORLD_H} />
        <rect x={VX} y="350" width={WORLD_W} height="14" />
      </g>
      <path d="M30 416 L111 438 L95 562 L30 545 Z" fill="#dcd6cc" stroke="#c4bcae" strokeWidth="1.2" />
      <rect x="343" y="190" width="46" height="22" rx="2" fill="#5b86bd" />
    </svg>
  );
}

function Pool() {
  return (
    <svg className="fz3-pool" viewBox={`${VX} ${VY} ${WORLD_W} ${WORLD_H}`} aria-hidden="true">
      <defs>
        <pattern id="fz3-venecita" width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="8" height="8" fill="#6fc3e6" />
          <path d="M0 .3H8M.3 0V8" stroke="#8fd3ef" strokeWidth=".6" />
        </pattern>
      </defs>
      <g fill="#e4d9cf" stroke="#e4d9cf" strokeWidth="20" strokeLinejoin="round">
        <rect x="103" y="299" width="100" height="74" rx="37" />
        <rect x="185" y="262" width="55" height="113" />
        <path d="M225 340 H300 A39 39 0 0 1 300 418 H225 Z" />
        <rect x="160" y="230" width="88" height="34" />
        <rect x="168" y="372" width="70" height="46" />
        <circle cx="378" cy="352" r="19" strokeWidth="11" />
        <rect x="343" y="345" width="22" height="15" strokeWidth="11" />
      </g>
      <g fill="url(#fz3-venecita)">
        <rect x="103" y="299" width="100" height="74" rx="37" />
        <circle cx="181" cy="316" r="17" fill="#e4d9cf" />
        <rect x="185" y="262" width="55" height="113" />
        <path d="M225 340 H300 A39 39 0 0 1 300 418 H225 Z" />
        <circle cx="378" cy="352" r="19" />
      </g>
      <g stroke="#3d8fc4" strokeWidth="1.8" strokeLinecap="round" opacity=".55">
        <path d="M199 270 V368 M212 270 V368 M225 270 V368" />
      </g>
    </svg>
  );
}

export default function FiestaZones3D({ zones, selectedCode = null, onSelect }) {
  const wrapRef = useRef(null);
  const drag = useRef(null);
  const [scale, setScale] = useState(0.8);
  const [spin, setSpin] = useState(BASE_SPIN);
  const [tilt, setTilt] = useState(BASE_TILT);
  const [touched, setTouched] = useState(false);
  const maxCapacity = Math.max(...zones.map((z) => Number(z.capacity) || 0));
  const poolZ = zoneHeight(maxCapacity, maxCapacity) + 1.5;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const fit = () => setScale(el.clientWidth / (WORLD_W * 1.36));
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Vaivén lento hasta que la persona lo toca (y nunca con "reducir movimiento").
  useEffect(() => {
    if (touched) return undefined;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return undefined;
    let raf = 0;
    const t0 = performance.now();
    const step = (now) => {
      setSpin(BASE_SPIN + Math.sin((now - t0) / 2600) * 10);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [touched]);

  const onPointerDown = (e) => {
    drag.current = { x: e.clientX, y: e.clientY, spin, tilt, moved: false, mouse: e.pointerType === 'mouse' };
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 6) {
      d.moved = true;
      setTouched(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (!d.moved) return;
    setSpin(Math.max(BASE_SPIN - 60, Math.min(BASE_SPIN + 60, d.spin + dx * 0.35)));
    // Inclinar solo con mouse: en el celular el gesto vertical es para hacer scroll.
    if (d.mouse) setTilt(Math.max(28, Math.min(66, d.tilt - dy * 0.25)));
  };
  const endDrag = () => {
    setTimeout(() => { drag.current = null; }, 0);
  };
  const pick = (zone) => {
    if (drag.current?.moved) return;
    setTouched(true);
    onSelect?.(zone.code === selectedCode ? null : zone.code);
  };

  const sceneTransform = `scale(${scale}) rotateX(${tilt}deg) rotateZ(${spin}deg)`;
  const billboard = `rotateZ(${-spin}deg) rotateX(${-tilt}deg)`;

  return (
    <div
      ref={wrapRef}
      className="fz3"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="group"
      aria-label="Mapa en 3D de las zonas alrededor de la pileta. Arrastrá de costado para girarlo."
    >
      <div className="fz3-scene" style={{ width: WORLD_W, height: WORLD_H, transform: sceneTransform }}>
        <div className="fz3-shadow" />
        <Ground />
        {zones.map((z) => {
          const s = ZONE_SHAPES[z.code];
          if (!s) return null;
          const h = zoneHeight(z.capacity, maxCapacity);
          const active = selectedCode === z.code;
          const dim = selectedCode != null && !active;
          const lift = active ? 5 : 0;
          return (
            <div
              key={z.code}
              className={`fz3-zone${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}`}
              style={{
                left: s.x - VX,
                top: s.y - VY,
                width: s.w,
                height: s.h,
                transform: `translateZ(${lift}px)`,
                '--h': `${h}px`,
                '--top': tint(z.color, 0.92),
                '--side-s': shade(z.color, 0.8),
                '--side-e': shade(z.color, 0.68),
                '--side-n': shade(z.color, 0.58),
                '--edge': z.color,
              }}
              onClick={() => pick(z)}
            >
              <div className="fz3-face fz3-s" />
              <div className="fz3-face fz3-n" />
              <div className="fz3-face fz3-e" />
              <div className="fz3-face fz3-w" />
              <div className="fz3-top" />
            </div>
          );
        })}
        <div className="fz3-pool-layer" style={{ transform: `translateZ(${poolZ}px)` }}>
          <Pool />
        </div>
        {zones.map((z) => {
          const s = ZONE_SHAPES[z.code];
          if (!s) return null;
          const [lx, ly] = s.label;
          const h = zoneHeight(z.capacity, maxCapacity) + (selectedCode === z.code ? 5 : 0);
          return (
            <div
              key={`tag-${z.code}`}
              className="fz3-tag-anchor"
              style={{ left: lx - VX, top: ly - VY, transform: `translateZ(${Math.max(h, poolZ) + 2}px)` }}
            >
              <button
                type="button"
                className={`fz3-tag${selectedCode === z.code ? ' is-active' : ''}`}
                style={{ transform: `${billboard} translate(-50%, -100%)`, background: z.color, color: z.ink }}
                onClick={() => pick(z)}
                aria-pressed={selectedCode === z.code}
                aria-label={`${z.name}: ${z.capacity} lugares`}
              >
                {z.code}
              </button>
            </div>
          );
        })}
      </div>
      <p className="fz3-hint" aria-hidden="true">↔ Arrastrá para girar · tocá una zona</p>
    </div>
  );
}
