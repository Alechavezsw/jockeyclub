import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { camposPago, checkoutURL, consultar } from './proveedor.mjs';

const api = '/api/pruebas/macro';
const ruta = '/pruebas/macro';
const referenciaValida = /^JC[a-f0-9]{20}$/;
const centavos = 10001;
const escapar = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function macroSandbox({ config, dir, origen, consultarOrden = consultar }) {
  const firmaLocal = randomBytes(32);
  const token = ref => createHmac('sha256', firmaLocal).update(ref).digest('hex');
  mkdirSync(dir, { recursive: true, mode: 0o700 });

  return async (req, res, next) => {
    const url = new URL(req.url, origen);
    const ref = url.searchParams.get('orden') || '';
    const esRetorno = url.pathname === ruta && req.method === 'POST';
    if (!esRetorno && !url.pathname.startsWith(api + '/')) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(payload));
    };
    if (req.headers.host !== new URL(origen).host) return json(403, { error: 'Origen inválido.' });
    if (esRetorno) {
      res.writeHead(303, { Location: referenciaValida.test(ref) ? ruta + '?orden=' + ref : ruta });
      return res.end();
    }
    try {
      if (url.pathname === api + '/preparar' && req.method === 'GET') {
        const nueva = 'JC' + randomBytes(10).toString('hex');
        return json(200, { ref: nueva, token: token(nueva), centavos });
      }
      if (!referenciaValida.test(ref)) return json(400, { error: 'Referencia de prueba inválida.' });
      // El nombre del archivo identifica una orden emitida en este comercio. El importe lo fija el servidor.
      const archivo = join(dir, ref);
      if (url.pathname === api + '/estado' && req.method === 'GET') {
        if (!existsSync(archivo)) return json(404, { error: 'Este entorno no emitió esa orden.' });
        const importeGuardado = Number(readFileSync(archivo, 'utf8'));
        const resultado = await consultarOrden(config, { ref, centavos: importeGuardado });
        return json(200, { ref, centavos: importeGuardado, ...resultado });
      }
      if (url.pathname !== api + '/abrir' || req.method !== 'POST') return json(404, { error: 'Operación desconocida.' });
      if (req.headers.origin !== origen || req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        return json(403, { error: 'Abrí la orden desde Connect en esta computadora.' });
      }
      let body = '';
      for await (const part of req) {
        body += part;
        if (body.length > 256) return json(413, { error: 'Formulario inválido.' });
      }
      const params = new URLSearchParams(body);
      if (params.get('token') !== token(ref)) return json(403, { error: 'Volvé a preparar la orden desde Connect.' });
      const campos = camposPago(config, { ref, centavos }, origen);
      try {
        writeFileSync(archivo, String(centavos), { flag: 'wx', mode: 0o600 });
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        res.writeHead(303, { Location: ruta + '?orden=' + ref });
        return res.end();
      }
      const nonce = randomBytes(18).toString('base64');
      const inputs = Object.entries(campos).map(([name, value]) =>
        '<input type="hidden" name="' + escapar(name) + '" value="' + escapar(value) + '">'
      ).join('');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; form-action " + checkoutURL + "; base-uri 'none'; frame-ancestors 'none'",
      });
      res.end('<!doctype html><html lang="es-AR"><meta charset="utf-8"><title>Connect · Click de Pago</title>' +
        '<form method="post" action="' + checkoutURL + '">' + inputs + '<button>Abrir Click de Pago de prueba</button></form>' +
        '<script nonce="' + nonce + '">document.forms[0].submit()</script></html>');
    } catch (e) {
      const mensaje = /^(La API|Macro |La referencia)/.test(e.message) ? e.message : 'No se pudo consultar el sandbox. Volvé a consultar esta referencia.';
      json(502, { error: mensaje });
    }
  };
}
