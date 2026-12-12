import { useEffect, useRef, useState } from 'react';
import FiestaZones3D from '../components/fiestas/FiestaZones3D';
import {
  FIESTA_PUBLIC_ZONES,
  FIESTA_TOTAL_CAPACITY,
  formatZoneCapacity,
  formatZonePrice,
  lowestZonePrice,
} from '../domain/fiestas/publicZones';
import { FIESTAS_SHARE } from '../domain/fiestas/shareMeta';
import './fiestasPublic.css';

/**
 * /fiestas — página pública (sin login) de la cena de Navidad y Año Nuevo: el mapa de zonas en 3D,
 * el precio por persona y el cupo de cada zona. Pensada primero para el celular.
 */
export default function FiestasPublicView() {
  const [selected, setSelected] = useState(null);
  const mapRef = useRef(null);
  const zone = FIESTA_PUBLIC_ZONES.find((z) => z.code === selected) || null;

  // Desde el inicio del socio se llega con la página bajada: arranca arriba.
  useEffect(() => { window.scrollTo(0, 0); }, []);

  // Si se llega desde la app (sin recargar), la pestaña también dice de qué se trata.
  useEffect(() => {
    const before = document.title;
    document.title = FIESTAS_SHARE.title;
    return () => { document.title = before; };
  }, []);

  // Elegida desde la lista: sube al mapa para ver cómo la encuadra.
  const pickFromList = (code) => {
    const next = code === selected ? null : code;
    setSelected(next);
    if (next != null) {
      const r = mapRef.current?.getBoundingClientRect();
      if (r && r.top < 0) mapRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="fp">
      <header className="fp-head">
        <div className="fp-medal"><img src="/fiestas/logo-160.webp" width="66" height="66" alt="Jockey Club San Juan" /></div>
        <p className="fp-eyebrow">Cena · Sector pileta</p>
        <h1 className="fp-title">Navidad y <em>Año Nuevo</em></h1>
        <p className="fp-lead">
          Elegí tu zona alrededor de la pileta. {FIESTA_PUBLIC_ZONES.length} zonas, {formatZoneCapacity(FIESTA_TOTAL_CAPACITY)} lugares,
          desde {formatZonePrice(lowestZonePrice())} por persona.
        </p>
      </header>

      <section ref={mapRef} className="fp-map" aria-label="Mapa de zonas">
        <FiestaZones3D zones={FIESTA_PUBLIC_ZONES} selectedCode={selected} onSelect={setSelected} />
        <div className={`fp-detail${zone ? ' is-on' : ''}`} aria-live="polite" style={zone ? { '--zc': zone.color } : undefined}>
          {zone ? (
            <div key={zone.code} className="fp-detail-row">
              <span className="fp-badge" style={{ background: zone.color, color: zone.ink }}>{zone.code}</span>
              <div className="fp-detail-copy">
                <strong>{zone.name}</strong>
                <span>{zone.where}</span>
              </div>
              <div className="fp-detail-num">
                <strong>{formatZonePrice(zone.price)}</strong>
                <span>{formatZoneCapacity(zone.capacity)} lugares</span>
              </div>
            </div>
          ) : (
            <p className="fp-detail-empty">Tocá una zona del mapa o de la lista para ver su precio y cupo.</p>
          )}
        </div>
      </section>

      <section className="fp-list" aria-label="Precios y cupo por zona">
        <h2 className="fp-h2">Precios por zona</h2>
        <ul>
          {FIESTA_PUBLIC_ZONES.map((z, i) => {
            const active = z.code === selected;
            return (
              <li key={z.code} style={{ '--i': i }}>
                <button
                  type="button"
                  className={`fp-zone${active ? ' is-active' : ''}`}
                  style={{ '--zc': z.color }}
                  aria-pressed={active}
                  onClick={() => pickFromList(z.code)}
                >
                  <span className="fp-badge" style={{ background: z.color, color: z.ink }}>{z.code}</span>
                  <span className="fp-zone-copy">
                    <strong>{z.name}</strong>
                    <span>Cupo {formatZoneCapacity(z.capacity)} lugares</span>
                  </span>
                  <span className="fp-zone-price">
                    <strong>{formatZonePrice(z.price)}</strong>
                    <span>por persona</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="fp-band" aria-label="Pulseras">
        <p className="fp-band-title">Conseguí tu pulsera <em>en el club</em></p>
      </section>

      <footer className="fp-foot">
        <p>Jockey Club San Juan</p>
      </footer>
    </div>
  );
}
