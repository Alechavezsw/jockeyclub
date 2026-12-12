/**
 * Mapa de mesas alrededor de la pileta, el mismo dibujo del flyer de la cena.
 * Cada zona se pinta con su color y se va "llenando" a medida que se venden lugares.
 * Las zonas son botones: tocarlas las elige para vender.
 */

// Rectángulos de cada zona en el dibujo (coordenadas del flyer).
export const ZONE_SHAPES = {
  1: { x: 118, y: 371, w: 110, h: 199, label: [173, 498] },
  2: { x: 256, y: 371, w: 168, h: 95, label: [372, 424] },
  3: { x: 60, y: 222, w: 168, h: 121, label: [110, 248] },
  4: { x: 256, y: 222, w: 168, h: 121, label: [360, 270] },
  5: { x: 256, y: 476, w: 184, h: 94, label: [348, 516] },
};

function tint(hex, alpha) {
  const h = String(hex || '#999999').replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export default function FiestaZoneMap({ zones = [], selectedId = null, onSelect, compact = false }) {
  const byCode = new Map(zones.map((z) => [Number(z.code), z]));
  return (
    <svg
      className={`fiesta-map${compact ? ' fiesta-map--compact' : ''}`}
      viewBox="30 190 420 390"
      role="group"
      aria-label="Mapa de zonas alrededor de la pileta"
    >
      <defs>
        <pattern id="fz-venecita" width="8" height="8" patternUnits="userSpaceOnUse">
          <rect width="8" height="8" fill="#6fc3e6" />
          <path d="M0 .3H8M.3 0V8" stroke="#8fd3ef" strokeWidth=".6" />
        </pattern>
        <pattern id="fz-completa" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="7" height="7" fill="transparent" />
          <path d="M0 0V7" stroke="rgba(255,255,255,.55)" strokeWidth="2.4" />
        </pattern>
        <filter id="fz-sombra" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="1.8" stdDeviation="2.4" floodColor="#2d3b2a" floodOpacity=".28" />
        </filter>
        {Object.entries(ZONE_SHAPES).map(([code, s]) => (
          <clipPath key={code} id={`fz-clip-${code}`}>
            <rect x={s.x} y={s.y} width={s.w} height={s.h} rx="11" />
          </clipPath>
        ))}
      </defs>

      {/* césped y árboles insinuados */}
      <rect x="0" y="100" width="620" height="480" fill="#cfdcbf" />
      <g fill="#b9cba7">
        <circle cx="60" cy="160" r="30" /><circle cx="150" cy="150" r="22" /><circle cx="290" cy="170" r="20" />
        <circle cx="440" cy="150" r="26" /><circle cx="45" cy="300" r="26" /><circle cx="215" cy="545" r="20" />
      </g>
      {/* caminos que separan las zonas */}
      <g fill="#ece5d4" stroke="#ddd3bd" strokeWidth="1">
        <rect x="235" y="100" width="14" height="480" />
        <rect x="0" y="350" width="620" height="14" />
      </g>

      {/* zonas */}
      {[...byCode.entries()].filter(([code]) => ZONE_SHAPES[code]).map(([code, z]) => {
        const s = ZONE_SHAPES[code];
        const pct = Math.max(0, Math.min(100, Number(z.pct) || 0));
        const level = (s.h * pct) / 100;
        const active = selectedId === z.id;
        const dimmed = selectedId && !active;
        return (
          <g
            key={z.id || code}
            className={`fiesta-map-zone${active ? ' is-active' : ''}${z.full ? ' is-full' : ''}`}
            role="button"
            tabIndex={onSelect ? 0 : -1}
            aria-pressed={active}
            aria-label={`${z.name}: ${z.sold ?? 0} de ${z.capacity} lugares vendidos${z.full ? ', completa' : ''}`}
            onClick={() => onSelect?.(z)}
            onKeyDown={(e) => {
              if (onSelect && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                onSelect(z);
              }
            }}
            style={{ opacity: dimmed ? 0.55 : 1 }}
          >
            <rect x={s.x} y={s.y} width={s.w} height={s.h} rx="11" fill={tint(z.color, 0.28)} />
            <g clipPath={`url(#fz-clip-${code})`}>
              <rect
                className="fiesta-map-level"
                x={s.x}
                y={s.y + s.h - level}
                width={s.w}
                height={level}
                fill={tint(z.color, 0.62)}
              />
              {z.full ? <rect x={s.x} y={s.y} width={s.w} height={s.h} fill="url(#fz-completa)" /> : null}
            </g>
            <rect
              x={s.x}
              y={s.y}
              width={s.w}
              height={s.h}
              rx="11"
              fill="none"
              stroke={z.color}
              strokeWidth={active ? 4.5 : 2}
            />
          </g>
        );
      })}

      {/* oficinas y La Fonda, de referencia */}
      <g filter="url(#fz-sombra)" pointerEvents="none">
        <path d="M15 411 L111 438 L95 562 L-1 535 Z" fill="#dcd6cc" stroke="#c4bcae" strokeWidth="1.2" />
        <rect x="343" y="166" width="46" height="46" rx="2" fill="#5b86bd" />
      </g>

      {/* pileta */}
      <g pointerEvents="none">
        <g fill="#e4d9cf" stroke="#e4d9cf" strokeWidth="20" strokeLinejoin="round" filter="url(#fz-sombra)">
          <rect x="103" y="299" width="100" height="74" rx="37" />
          <rect x="185" y="262" width="55" height="113" />
          <path d="M225 340 H300 A39 39 0 0 1 300 418 H225 Z" />
          <rect x="160" y="230" width="88" height="34" />
          <rect x="168" y="372" width="70" height="46" />
          <circle cx="378" cy="352" r="19" strokeWidth="11" />
          <rect x="343" y="345" width="22" height="15" strokeWidth="11" />
        </g>
        <g fill="url(#fz-venecita)">
          <rect x="103" y="299" width="100" height="74" rx="37" />
          <circle cx="181" cy="316" r="17" fill="#e4d9cf" />
          <rect x="185" y="262" width="55" height="113" />
          <path d="M225 340 H300 A39 39 0 0 1 300 418 H225 Z" />
          <circle cx="378" cy="352" r="19" />
        </g>
        <g stroke="#3d8fc4" strokeWidth="1.8" strokeLinecap="round" opacity=".55">
          <path d="M199 270 V368 M212 270 V368 M225 270 V368" />
        </g>
      </g>

      {/* nombres y lugares libres */}
      <g pointerEvents="none" fontFamily="Outfit, Arial, sans-serif" textAnchor="middle">
        {[...byCode.entries()].filter(([code]) => ZONE_SHAPES[code]).map(([code, z]) => {
          const [cx, cy] = ZONE_SHAPES[code].label;
          const free = z.free ?? z.capacity;
          return (
            <g key={`l-${code}`} filter="url(#fz-sombra)">
              <rect x={cx - 38} y={cy - 15} width="76" height="30" rx="15" fill={z.color} />
              <text x={cx} y={cy + 5.5} fill={z.ink || '#fff'} fontSize="15" fontWeight="600" letterSpacing="1">
                {String(z.name || `Zona ${code}`).toUpperCase()}
              </text>
              {!compact ? (
                <text x={cx} y={cy + 32} fill="#21352b" fontSize="12.5" fontWeight="600">
                  {z.full ? 'Completa' : `${free} ${free === 1 ? 'libre' : 'libres'}`}
                </text>
              ) : null}
            </g>
          );
        })}
      </g>
    </svg>
  );
}
