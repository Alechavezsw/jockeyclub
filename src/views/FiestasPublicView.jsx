import { useEffect, useState } from 'react';
import FiestaZones3D from '../components/fiestas/FiestaZones3D';
import {
  FIESTA_PUBLIC_ZONES,
  FIESTA_TOTAL_CAPACITY,
  formatZoneCapacity,
  formatZonePrice,
  lowestZonePrice,
} from '../domain/fiestas/publicZones';
import './fiestasPublic.css';

/**
 * /fiestas — página pública (sin login) de la cena de Navidad y Año Nuevo: el mapa de zonas en 3D,
 * el precio por persona y el cupo de cada zona. Pensada primero para el celular.
 */
export default function FiestasPublicView({ signedIn = false }) {
  const [selected, setSelected] = useState(null);
  const zone = FIESTA_PUBLIC_ZONES.find((z) => z.code === selected) || null;

  // Desde el inicio del socio se llega con la página bajada: arranca arriba.
  useEffect(() => { window.scrollTo(0, 0); }, []);

  return (
    <div className="fp">
      <header className="fp-head">
        <div className="fp-medal"><img src="/logo-jockey-club.png" alt="Jockey Club San Juan" /></div>
        <p className="fp-eyebrow">Cena · Sector pileta</p>
        <h1 className="fp-title">Navidad y <em>Año Nuevo</em></h1>
        <p className="fp-lead">
          Elegí tu zona alrededor de la pileta. {FIESTA_PUBLIC_ZONES.length} zonas, {formatZoneCapacity(FIESTA_TOTAL_CAPACITY)} lugares,
          desde {formatZonePrice(lowestZonePrice())} por persona.
        </p>
      </header>

      <section className="fp-map" aria-label="Mapa de zonas">
        <FiestaZones3D zones={FIESTA_PUBLIC_ZONES} selectedCode={selected} onSelect={setSelected} />
        <div className={`fp-detail${zone ? ' is-on' : ''}`} aria-live="polite">
          {zone ? (
            <>
              <span className="fp-badge" style={{ background: zone.color, color: zone.ink }}>{zone.code}</span>
              <div className="fp-detail-copy">
                <strong>{zone.name}</strong>
                <span>{zone.where}</span>
              </div>
              <div className="fp-detail-num">
                <strong>{formatZonePrice(zone.price)}</strong>
                <span>{formatZoneCapacity(zone.capacity)} lugares</span>
              </div>
            </>
          ) : (
            <p className="fp-detail-empty">Tocá una zona del mapa o de la lista para ver su precio y cupo.</p>
          )}
        </div>
      </section>

      <section className="fp-list" aria-label="Precios y cupo por zona">
        <h2 className="fp-h2">Precios por zona</h2>
        <ul>
          {FIESTA_PUBLIC_ZONES.map((z) => {
            const active = z.code === selected;
            return (
              <li key={z.code}>
                <button
                  type="button"
                  className={`fp-zone${active ? ' is-active' : ''}`}
                  style={{ '--zc': z.color }}
                  aria-pressed={active}
                  onClick={() => setSelected(active ? null : z.code)}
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

      <footer className="fp-foot">
        <p>Jockey Club San Juan</p>
        {signedIn ? <a href="/">Volver a Jockey Connect</a> : <a href="/">Ingresar a Jockey Connect</a>}
      </footer>
    </div>
  );
}
