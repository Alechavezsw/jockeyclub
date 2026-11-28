/** Secciones internas que el manual no tenía: colonia, informes, padrón contable, cuotas y configuración. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'C:\\Users\\Usuario\\Desktop\\Proyectos\\jockey-desk\\public\\manual\\casos';
const base = 'http://127.0.0.1:5174';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = join(process.env.TEMP || 'C:\\Windows\\Temp', 'jockey-manual-chrome-15');
const chromeProc = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,1100',
  '--remote-debugging-port=9223', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function debuggerUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const pages = await fetch('http://127.0.0.1:9223/json/list').then((r) => r.json());
      const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* */ }
    await sleep(250);
  }
  throw new Error('sin chrome');
}
function client(ws) {
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const box = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) box.reject(new Error(JSON.stringify(msg.error)));
    else box.resolve(msg.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalJs(send, expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'evaluate');
  return result.result?.value;
}
async function shot(send, id) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${id}.png`), Buffer.from(data, 'base64'));
  const text = await evalJs(send, `(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 220)`);
  console.log(id, text);
}
async function go(send, url) {
  await send('Page.navigate', { url: `${base}${url}` });
  await sleep(1600);
}

const ws = new WebSocket(await debuggerUrl());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
const send = client(ws);
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { try { return set.call(this, k, v); } catch (e) { return undefined; } }; })();`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
await go(send, '/');
await evalJs(send, `(() => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const email = document.querySelector('#login-email');
  const pass = document.querySelector('#login-password');
  set.call(email, 'superadmin@jockey.sj');
  email.dispatchEvent(new Event('input', { bubbles: true }));
  set.call(pass, 'demo-local');
  pass.dispatchEvent(new Event('input', { bubbles: true }));
  document.querySelector('form button[type="submit"]').click();
})()`);
for (let i = 0; i < 25; i += 1) {
  await sleep(400);
  if ((await evalJs(send, 'location.pathname')) !== '/') break;
}

await go(send, '/panel/colonia');
const labels = await evalJs(send, `[...document.querySelectorAll('.colonia-nav button')].map((b) => b.textContent.trim())`);
console.log('colonia-nav', labels);
for (const [id, label] of [
  ['colonia-inscripciones', 'Inscripciones'],
  ['colonia-alumnos', 'Alumnos'],
  ['colonia-asistencia', 'Asistencia'],
  ['colonia-grupos', 'Grupos'],
  ['colonia-actividades', 'Actividades'],
  ['colonia-reportes', 'Reportes'],
  ['colonia-resumen', 'Resumen'],
]) {
  const hit = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('.colonia-nav button')].find((el) => (el.textContent || '').trim() === ${JSON.stringify(label)});
    if (!b) return 'no';
    b.click();
    return 'ok';
  })()`);
  await sleep(700);
  console.log('click', id, hit);
  await shot(send, id);
}

for (const [id, sub] of [
  ['balance-resumido', 'balance_summary'],
  ['balance-ctacte', 'balance_liquidation'],
  ['balance-patrimonial', 'balance_patrimonial'],
  ['informes-graficos', 'charts'],
  ['saldos-familia', 'family_balances'],
  ['descuentos-extras', 'member_discounts'],
]) {
  const root = sub.startsWith('balance') || sub === 'charts' ? 'informes' : 'accounting';
  await go(send, `/panel/${root}?sub=${sub}`);
  await shot(send, id);
}

await go(send, '/panel/dues');
for (const [id, label] of [
  ['cuotas-contables', 'Cuentas contables'],
  ['cuotas-creditos', 'Créditos comprados'],
  ['cuotas-importar', 'Importar cobranzas'],
]) {
  await go(send, '/panel/dues');
  const hit = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('button.cuotas-tool')].find((el) => (el.innerText || '').includes(${JSON.stringify(label)}));
    if (!b) return 'no';
    b.click();
    return 'ok';
  })()`);
  await sleep(900);
  console.log('cuota', id, hit);
  await shot(send, id);
}

await go(send, '/panel/settings');
for (const [id, label] of [
  ['config-avisos', 'Regla de avisos'],
  ['config-pos', 'Planes con tarjetas'],
]) {
  const hit = await evalJs(send, `(() => {
    const el = [...document.querySelectorAll('p')].find((n) => (n.textContent || '').trim() === ${JSON.stringify(label)});
    if (!el) return 'no';
    el.scrollIntoView({ block: 'start' });
    return 'ok';
  })()`);
  console.log(id, hit);
  await sleep(400);
  await shot(send, id);
}

ws.close();
chromeProc.kill();
console.log('listo');
