import { useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import {
  FIESTA_PUBLIC_ZONES,
  FIESTA_TOTAL_CAPACITY,
  formatZoneCapacity,
  formatZonePrice,
  lowestZonePrice,
} from '../../domain/fiestas/publicZones';
import './fiestasPromo.css';

/** Sección del inicio del socio que lleva al mapa 3D de zonas de la cena (/fiestas). */
export default function FiestasPromoCard() {
  const navigate = useNavigate();
  return (
    <button type="button" className="fpc" onClick={() => navigate('/fiestas')}>
      <span className="fpc-copy">
        <span className="fpc-eyebrow">Cena · Sector pileta</span>
        <span className="fpc-title">Navidad y Año Nuevo</span>
        <span className="fpc-sub">
          Elegí tu zona · {formatZoneCapacity(FIESTA_TOTAL_CAPACITY)} lugares · desde {formatZonePrice(lowestZonePrice())}
        </span>
        <span className="fpc-zones" aria-hidden="true">
          {FIESTA_PUBLIC_ZONES.map((z) => (
            <i key={z.code} style={{ background: z.color, color: z.ink }}>{z.code}</i>
          ))}
        </span>
      </span>
      <span className="fpc-go">
        Ver mapa 3D <ChevronRight size={16} aria-hidden="true" />
      </span>
    </button>
  );
}
