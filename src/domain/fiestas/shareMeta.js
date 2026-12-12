/**
 * Metadatos para compartir /fiestas en WhatsApp, Instagram, Facebook y X. Los lectores de enlaces
 * no ejecutan JavaScript: estas etiquetas tienen que venir en el HTML que sirve el sitio. Vite arma
 * `fiestas.html` (copia de index.html con este <head>) y vercel.json manda /fiestas a ese archivo.
 */
import { FIESTA_PUBLIC_ZONES, FIESTA_TOTAL_CAPACITY, formatZoneCapacity, formatZonePrice, lowestZonePrice } from './publicZones.js';

const SITE = 'https://www.jockeyclubsj.com.ar';

export const FIESTAS_SHARE = {
  url: `${SITE}/fiestas`,
  title: 'Navidad y Año Nuevo en el Jockey · Elegí tu zona',
  description: `Cena alrededor de la pileta: ${FIESTA_PUBLIC_ZONES.length} zonas, ${formatZoneCapacity(FIESTA_TOTAL_CAPACITY)} lugares, desde ${formatZonePrice(lowestZonePrice())} por persona. Conseguí tu pulsera en el club.`,
  image: `${SITE}/fiestas/og.jpg`,
  imageWidth: 1200,
  imageHeight: 630,
  imageAlt: 'Mapa de las 5 zonas de mesas alrededor de la pileta del Jockey Club San Juan',
  siteName: 'Jockey Club San Juan',
};

function esc(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Devuelve index.html con el título, la descripción, el canonical y las etiquetas Open Graph de /fiestas. */
export function withFiestasShareHead(html, meta = FIESTAS_SHARE) {
  const tags = [
    ['property', 'og:type', 'website'],
    ['property', 'og:locale', 'es_AR'],
    ['property', 'og:site_name', meta.siteName],
    ['property', 'og:url', meta.url],
    ['property', 'og:title', meta.title],
    ['property', 'og:description', meta.description],
    ['property', 'og:image', meta.image],
    ['property', 'og:image:secure_url', meta.image],
    ['property', 'og:image:type', 'image/jpeg'],
    ['property', 'og:image:width', String(meta.imageWidth)],
    ['property', 'og:image:height', String(meta.imageHeight)],
    ['property', 'og:image:alt', meta.imageAlt],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:title', meta.title],
    ['name', 'twitter:description', meta.description],
    ['name', 'twitter:image', meta.image],
  ].map(([attr, key, value]) => `    <meta ${attr}="${key}" content="${esc(value)}" />`).join('\n');

  return html
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(meta.title)}</title>`)
    .replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(meta.description)}" />`)
    .replace(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${esc(meta.url)}" />`)
    .replace('</head>', `${tags}\n  </head>`);
}
