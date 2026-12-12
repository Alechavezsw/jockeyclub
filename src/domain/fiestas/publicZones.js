/**
 * Zonas de la cena de Navidad y Año Nuevo alrededor de la pileta, para la página pública /fiestas
 * y la sección del inicio del socio. Mismos colores que el mapa impreso y que Admin → Fiestas.
 * Precio por persona y cupo de lugares de cada zona, según la lista del club (12/12/2026).
 */
export const FIESTA_PUBLIC_ZONES = [
  { code: 1, name: 'Zona 1', color: '#ec6a12', ink: '#ffffff', capacity: 400, price: 10000, where: 'Abajo a la izquierda, junto a las oficinas' },
  { code: 2, name: 'Zona 2', color: '#2f9a3c', ink: '#ffffff', capacity: 400, price: 10000, where: 'A la derecha de la pileta, junto al pelopincho' },
  { code: 3, name: 'Zona 3', color: '#f2c200', ink: '#3d2f00', capacity: 600, price: 8000, where: 'Arriba a la izquierda de la pileta' },
  { code: 4, name: 'Zona 4', color: '#d81b7d', ink: '#ffffff', capacity: 600, price: 8000, where: 'Arriba a la derecha, frente a La Fonda' },
  { code: 5, name: 'Zona 5', color: '#b8892b', ink: '#ffffff', capacity: 200, price: 10000, where: 'Abajo a la derecha, debajo de la Zona 2' },
];

export const FIESTA_TOTAL_CAPACITY = FIESTA_PUBLIC_ZONES.reduce((sum, z) => sum + z.capacity, 0);

const pesos = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });

export function formatZonePrice(value) {
  return `$${pesos.format(Number(value) || 0)}`;
}

export function formatZoneCapacity(value) {
  return pesos.format(Number(value) || 0);
}

/** El precio más bajo, para el «desde $…» del encabezado. */
export function lowestZonePrice(zones = FIESTA_PUBLIC_ZONES) {
  return zones.reduce((min, z) => Math.min(min, Number(z.price) || Infinity), Infinity);
}
