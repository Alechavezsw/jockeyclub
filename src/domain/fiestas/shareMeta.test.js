import { describe, expect, it } from 'vitest';
import { FIESTAS_SHARE, withFiestasShareHead } from './shareMeta.js';

const INDEX = `<!doctype html>
<html lang="es">
  <head>
    <title>Jockey Connect · Jockey Club San Juan</title>
    <link rel="canonical" href="https://jockeyclubsj.com.ar/" />
    <meta name="description" content="Portal de socios" />
  </head>
  <body><div id="root"></div><script type="module" src="/assets/index.js"></script></body>
</html>`;

describe('withFiestasShareHead', () => {
  const html = withFiestasShareHead(INDEX);

  it('cambia título, descripción y canonical por los de /fiestas', () => {
    expect(html).toContain(`<title>${FIESTAS_SHARE.title}</title>`);
    expect(html).toContain('<link rel="canonical" href="https://www.jockeyclubsj.com.ar/fiestas" />');
    expect(html).toContain('desde $8.000 por persona');
    expect(html).not.toContain('Portal de socios');
  });

  it('agrega la imagen para WhatsApp y redes con su tamaño, y deja la app igual', () => {
    expect(html).toContain('<meta property="og:image" content="https://www.jockeyclubsj.com.ar/fiestas/og.jpg" />');
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(html).toContain('<script type="module" src="/assets/index.js"></script>');
  });
});
