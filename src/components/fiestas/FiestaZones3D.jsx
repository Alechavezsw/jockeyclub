import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ZONE_SHAPES } from '../erp/FiestaZoneMap';
import './fiestaZones3d.css';

/**
 * El mapa de zonas de la cena en 3D, hecho con transformaciones CSS (sin librerías): el predio
 * inclinado, cada zona es una plataforma de su color (más alta cuanto más cupo tiene) y la
 * pileta queda arriba, como en el mapa impreso.
 *
 * Rendimiento: la cámara (giro, inclinación, zoom y encuadre) vive en una ref y un solo
 * requestAnimationFrame escribe el transform de la escena; React no vuelve a renderizar mientras
 * se mueve. El bucle se apaga solo cuando la cámara llega a destino. Sin filtros CSS dentro del 3D.
 *
 * Interacción: arrastrar gira (con inercia), con mouse también inclina; tocar una zona la levanta
 * y la cámara la encuadra; «Plano» la ve desde arriba y «Centrar» vuelve al inicio.
 */

// El dibujo usa las coordenadas del mapa impreso: viewBox 30 190 420 390.
const VX = 30;
const VY = 190;
const WORLD_W = 420;
const WORLD_H = 390;
const HOME = { spin: -18, tilt: 54, zoom: 1, px: 0, py: 0 };
const FLAT = { spin: 0, tilt: 0 };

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

const Ground = memo(function Ground() {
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
});

const DECK = (
  <>
    <rect x="103" y="299" width="100" height="74" rx="37" />
    <rect x="185" y="262" width="55" height="113" />
    <path d="M225 340 H300 A39 39 0 0 1 300 418 H225 Z" />
    <rect x="160" y="230" width="88" height="34" />
    <rect x="168" y="372" width="70" height="46" />
    <circle cx="378" cy="352" r="19" strokeWidth="11" />
    <rect x="343" y="345" width="22" height="15" strokeWidth="11" />
  </>
);

const Pool = memo(function Pool() {
  return (
    <svg className="fz3-pool" viewBox={`${VX} ${VY} ${WORLD_W} ${WORLD_H}`} aria-hidden="true">
      <defs>
        <pattern id="fz3-venecita" width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="8" height="8" fill="#6fc3e6" />
          <path d="M0 .3H8M.3 0V8" stroke="#8fd3ef" strokeWidth=".6" />
        </pattern>
      </defs>
      {/* sombra barata: el mismo borde corrido y oscuro, sin filtros */}
      <g transform="translate(2 4)" fill="rgba(20,40,30,.22)" stroke="rgba(20,40,30,.22)" strokeWidth="20" strokeLinejoin="round">{DECK}</g>
      <g fill="#e4d9cf" stroke="#e4d9cf" strokeWidth="20" strokeLinejoin="round">{DECK}</g>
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
});

function reducedMotion() {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

export default function FiestaZones3D({ zones, selectedCode = null, onSelect }) {
  const wrapRef = useRef(null);
  const sceneRef = useRef(null);
  const cam = useRef({ cur: { ...HOME }, tgt: { ...HOME }, base: 0.8, idle: true, raf: 0, t0: 0 });
  const drag = useRef(null);
  const [flat, setFlat] = useState(false);
  const maxCapacity = Math.max(...zones.map((z) => Number(z.capacity) || 0));
  const poolZ = zoneHeight(maxCapacity, maxCapacity) + 1.5;

  const paint = useCallback(() => {
    const el = sceneRef.current;
    if (!el) return;
    const { cur, base } = cam.current;
    el.style.transform = `scale(${base * cur.zoom}) rotateX(${cur.tilt}deg) rotateZ(${cur.spin}deg) translate(${cur.px}px, ${cur.py}px)`;
    el.style.setProperty('--spin', String(cur.spin));
    el.style.setProperty('--tilt', String(cur.tilt));
  }, []);

  // Un solo bucle: acerca la cámara a su destino y se apaga cuando llega.
  const run = useCallback(() => {
    const c = cam.current;
    if (c.raf) return;
    const instant = reducedMotion();
    const step = (now) => {
      if (c.idle && !instant) {
        if (!c.t0) c.t0 = now;
        c.tgt.spin = HOME.spin + Math.sin((now - c.t0) / 2600) * 10;
      }
      let moving = false;
      for (const k of ['spin', 'tilt', 'zoom', 'px', 'py']) {
        const d = c.tgt[k] - c.cur[k];
        if (Math.abs(d) > (k === 'zoom' ? 0.0005 : 0.02)) {
          c.cur[k] += instant ? d : d * 0.14;
          moving = true;
        } else {
          c.cur[k] = c.tgt[k];
        }
      }
      paint();
      c.raf = moving || (c.idle && !instant) ? requestAnimationFrame(step) : 0;
    };
    c.raf = requestAnimationFrame(step);
  }, [paint]);

  useEffect(() => {
    const c = cam.current;
    return () => { if (c.raf) cancelAnimationFrame(c.raf); c.raf = 0; };
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const fit = () => { cam.current.base = el.clientWidth / (WORLD_W * 1.36); paint(); };
    fit();
    run();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [paint, run]);

  // Elegir una zona la encuadra; soltarla vuelve al plano general.
  useEffect(() => {
    const c = cam.current;
    const s = ZONE_SHAPES[selectedCode];
    if (s) {
      c.idle = false;
      c.tgt.zoom = 1.42;
      c.tgt.px = WORLD_W / 2 - (s.x - VX + s.w / 2);
      c.tgt.py = WORLD_H / 2 - (s.y - VY + s.h / 2);
      if (!flat) c.tgt.tilt = 50;
    } else {
      c.tgt.zoom = HOME.zoom;
      c.tgt.px = 0;
      c.tgt.py = 0;
    }
    run();
  }, [selectedCode, flat, run]);

  const toggleFlat = () => {
    const c = cam.current;
    const next = !flat;
    c.idle = false;
    if (next) { c.tgt.spin = FLAT.spin; c.tgt.tilt = FLAT.tilt; } else { c.tgt.spin = HOME.spin; c.tgt.tilt = HOME.tilt; }
    setFlat(next);
    run();
  };

  const recenter = () => {
    const c = cam.current;
    setFlat(false);
    Object.assign(c.tgt, HOME);
    c.idle = false;
    onSelect?.(null);
    run();
  };

  const onPointerDown = (e) => {
    if (e.target.closest?.('.fz3-ctrl')) return;
    const c = cam.current;
    drag.current = { x: e.clientX, y: e.clientY, spin: c.cur.spin, tilt: c.cur.tilt, moved: false, mouse: e.pointerType === 'mouse', lx: e.clientX, lt: performance.now(), v: 0 };
  };
  const onPointerMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 6) {
      d.moved = true;
      cam.current.idle = false;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
    if (!d.moved) return;
    const c = cam.current;
    const now = performance.now();
    const dt = Math.max(1, now - d.lt);
    d.v = d.v * 0.6 + (((e.clientX - d.lx) * 0.35) / dt) * 0.4;
    d.lx = e.clientX;
    d.lt = now;
    c.tgt.spin = c.cur.spin = d.spin + dx * 0.35;
    // Inclinar solo con mouse: en el celular el gesto vertical es para hacer scroll.
    if (d.mouse) c.tgt.tilt = c.cur.tilt = Math.max(0, Math.min(66, d.tilt - dy * 0.25));
    paint();
  };
  const endDrag = () => {
    const d = drag.current;
    if (d?.moved) {
      // Inercia: el giro sigue un poco en la dirección del gesto.
      cam.current.tgt.spin += Math.max(-80, Math.min(80, d.v * 260));
      run();
    }
    setTimeout(() => { drag.current = null; }, 0);
  };
  const pick = (zone) => {
    if (drag.current?.moved) return;
    cam.current.idle = false;
    if (zone.code !== selectedCode) navigator.vibrate?.(12);
    onSelect?.(zone.code === selectedCode ? null : zone.code);
  };

  return (
    <div
      ref={wrapRef}
      className={`fz3${selectedCode != null ? ' has-pick' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      role="group"
      aria-label="Mapa en 3D de las zonas alrededor de la pileta. Arrastrá de costado para girarlo."
    >
      <div ref={sceneRef} className="fz3-scene" style={{ width: WORLD_W, height: WORLD_H }}>
        <div className="fz3-base"><Ground /></div>
        {zones.map((z, i) => {
          const s = ZONE_SHAPES[z.code];
          if (!s) return null;
          const h = zoneHeight(z.capacity, maxCapacity);
          const active = selectedCode === z.code;
          const dim = selectedCode != null && !active;
          return (
            <div
              key={z.code}
              className={`fz3-zone${active ? ' is-active' : ''}${dim ? ' is-dim' : ''}`}
              style={{
                left: s.x - VX,
                top: s.y - VY,
                width: s.w,
                height: s.h,
                '--i': i,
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
        {zones.map((z, i) => {
          const s = ZONE_SHAPES[z.code];
          if (!s) return null;
          const [lx, ly] = s.label;
          const active = selectedCode === z.code;
          const h = zoneHeight(z.capacity, maxCapacity) + (active ? 7 : 0);
          return (
            <div
              key={`tag-${z.code}`}
              className="fz3-tag-anchor"
              style={{ left: lx - VX, top: ly - VY, transform: `translateZ(${Math.max(h, poolZ) + 2}px)`, '--i': i }}
            >
              <button
                type="button"
                className={`fz3-tag${active ? ' is-active' : ''}`}
                style={{ background: z.color, color: z.ink }}
                onClick={() => pick(z)}
                aria-pressed={active}
                aria-label={`${z.name}: ${z.capacity} lugares`}
              >
                {active ? <>Zona {z.code}</> : z.code}
              </button>
            </div>
          );
        })}
      </div>

      <div className="fz3-ctrls">
        <button type="button" className="fz3-ctrl" onClick={toggleFlat} aria-pressed={flat}>{flat ? '3D' : 'Plano'}</button>
        <button type="button" className="fz3-ctrl" onClick={recenter}>Centrar</button>
      </div>
      <p className="fz3-hint" aria-hidden="true">↔ Arrastrá para girar · tocá una zona</p>
    </div>
  );
}
