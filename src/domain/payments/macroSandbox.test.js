// @vitest-environment node
import { Buffer } from 'node:buffer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { macroSandbox } from '../../../scripts/macro-sandbox/middleware.mjs';
import { consultar, checkoutURL } from '../../../scripts/macro-sandbox/proveedor.mjs';

const config = { comercio: 'demo-comercio', frase: 'frase-demo', secreto: 'clave-demo-local' };
const ref = 'JC01234567890123456789';
const tx = { TransaccionComercioId: ref, Monto: '100,01', Moneda: 'ARS', Estado: 'REALIZADA', EstadoId: 3 };
const banco = data => async (url, options) => {
  expect(url.origin).toBe('https://sandboxpp.asjservicios.com.ar:8082');
  if (url.pathname === '/sesion') {
    expect(JSON.parse(options.body)).toEqual({ guid: config.comercio, frase: config.frase });
    return Response.json({ code: 200, status: true, data: 'token-demo' });
  }
  expect(url.pathname).toBe('/transaction/' + ref);
  expect(options.headers.Authorization).toBe('Bearer token-demo');
  return Response.json({ code: 200, status: true, data: JSON.stringify(data) });
};
const consultarTx = data => consultar(config, { ref, centavos: 10001 }, banco(data));

describe('Consulta autenticada de Macro', () => {
  it.each([{ Moneda: 'USD' }, { Monto: '100,00' }, { TransaccionComercioId: 'otra' }])('rechaza diferencias %o', async diff => {
    await expect(consultarTx({ ...tx, ...diff })).rejects.toThrow(/difieren/);
  });
  it('confirma únicamente el código y estado acordados por la referencia', async () => {
    expect((await consultarTx(tx)).confirmada).toBe(true);
    expect((await consultarTx({ ...tx, Estado: 'CREADA', EstadoId: 1 })).confirmada).toBe(false);
    expect((await consultarTx({ ...tx, EstadoId: 1 })).confirmada).toBe(false);
  });
});

function descifrar(campo) {
  const b = Buffer.from(campo, 'base64');
  const key = pbkdf2Sync(config.secreto, b.subarray(0, 16), 100000, 32, 'sha256');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(16, 28));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(28, -16)), d.final()]).toString();
}

describe('Macro desde Connect local', () => {
  let server, base, dir, consultarOrden;
  const api = '/api/pruebas/macro';
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'macro-portal-'));
    consultarOrden = vi.fn().mockResolvedValue({ estado: 'CREADA', confirmada: false });
    const http = createServer();
    http.listen(0, '127.0.0.1');
    await once(http, 'listening');
    base = 'http://127.0.0.1:' + http.address().port;
    const middleware = macroSandbox({ config, dir, origen: base, consultarOrden });
    server = http.on('request', (req, res) => middleware(req, res, () => { res.writeHead(404); res.end(); }));
  });
  afterEach(async () => {
    await new Promise(done => server.close(done));
    rmSync(dir, { recursive: true, force: true });
  });
  const abrir = (orden, origin = base) => fetch(base + api + '/abrir?orden=' + orden.ref, {
    method: 'POST', headers: { Origin: origin }, redirect: 'manual', body: new URLSearchParams({ token: orden.token, monto: '999' }),
  });
  it('envía un solo formulario de importe fijo y consulta después de volver', async () => {
    const orden = await (await fetch(base + api + '/preparar')).json();
    const estado = base + api + '/estado?orden=' + orden.ref;
    expect((await fetch(estado)).status).toBe(404);
    expect((await abrir(orden, 'https://otro.invalid')).status).toBe(403);
    expect((await abrir({ ...orden, token: 'ajeno' })).status).toBe(403);
    const intentos = await Promise.all([abrir(orden), abrir(orden)]);
    expect(intentos.map(r => r.status).sort()).toEqual([200, 303]);
    const form = await intentos.find(r => r.status === 200).text();
    expect(form).toContain(checkoutURL);
    expect(form).not.toContain(config.secreto);
    expect(form).not.toContain(config.frase);
    const campo = nombre => form.match(new RegExp('name="' + nombre + '" value="([^"]+)"'))[1];
    expect(descifrar(campo('Monto'))).toBe('10001');
    expect(descifrar(campo('CallbackSuccess'))).toBe(base + '/pruebas/macro?orden=' + orden.ref);
    const vuelta = await fetch(base + '/pruebas/macro?orden=' + orden.ref + '&Estado=REALIZADA', { method: 'POST', redirect: 'manual' });
    expect(vuelta.status).toBe(303);
    expect(vuelta.headers.get('location')).toBe('/pruebas/macro?orden=' + orden.ref);
    expect(consultarOrden).not.toHaveBeenCalled();
    expect(await (await fetch(estado)).json()).toEqual({ ref: orden.ref, centavos: 10001, estado: 'CREADA', confirmada: false });
    expect(consultarOrden).toHaveBeenCalledWith(config, { ref: orden.ref, centavos: 10001 });
  });
});
