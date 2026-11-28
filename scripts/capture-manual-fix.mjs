/** Segunda pasada: pantallas que quedaron en la sección equivocada y estados distintos. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'C:\\Users\\Usuario\\Desktop\\Proyectos\\jockey-desk\\public\\manual\\casos';
const base = 'http://127.0.0.1:5174';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = join(process.env.TEMP || 'C:\\Windows\\Temp', 'jockey-manual-chrome-11');
const MEMBER = '2026887744320988';

const chromeProc = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--window-size=1440,900',
  '--remote-debugging-port=9223', `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function debuggerUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const pages = await fetch('http://127.0.0.1:9223/json/list').then((r) => r.json());
      const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* todavía no */ }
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

async function login(send) {
  await send('Page.navigate', { url: `${base}/` });
  await sleep(1400);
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
    const href = await evalJs(send, `location.pathname`);
    if (href && href !== '/') return href;
  }
  return 'no';
}

async function shot(send, id) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${id}.png`), Buffer.from(data, 'base64'));
  const text = await evalJs(send, `(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 140)`);
  console.log(id, text);
}

const ws = new WebSocket(await debuggerUrl());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
const send = client(ws);
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => { const o = Storage.prototype.setItem; Storage.prototype.setItem = function(k,v){ try { return o.call(this,k,v); } catch(e) {} }; })();`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
console.log('sesión', await login(send));

await send('Page.navigate', { url: `${base}/panel/members/${MEMBER}` });
await sleep(1800);
const sections = [
  ['invitados', 'Invitados'],
  ['documentos', 'Documentos'],
  ['entradas-ficha', 'Entradas'],
  ['asistencia', 'Asistencia'],
  ['trazabilidad', 'Trazabilidad'],
  ['tarjeta-ficha', 'Tarjeta'],
  ['movimientos', 'Movimientos'],
];
for (const [id, label] of sections) {
  const active = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('.mp-nav button')].find((el) => (el.textContent || '').includes(${JSON.stringify(label)}));
    if (!b) return 'sin-boton';
    b.click();
    return 'click';
  })()`);
  await sleep(700);
  const now = await evalJs(send, `document.querySelector('.mp-nav button.is-active')?.innerText?.replace(/\\s+/g, ' ')?.trim()`);
  await evalJs(send, `document.querySelector('.mp-nav')?.scrollIntoView({ block: 'start' })`);
  await sleep(300);
  console.log('seccion', id, active, now);
  await shot(send, id);
}

await send('Page.navigate', { url: `${base}/panel/dues` });
await sleep(1800);
for (const [id, label] of [
  ['cuotas-deuda', 'Consultar deuda'],
  ['cuotas-saldos', 'Saldos'],
  ['cuotas-comprobantes', 'Comprobantes'],
  ['cuotas-mora', 'Control de mora'],
  ['cuotas-meses', 'Deudas mes a mes'],
]) {
  const hit = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes(${JSON.stringify(label)}));
    if (!b) return 'no';
    b.click();
    return 'ok';
  })()`);
  await sleep(900);
  console.log(id, hit);
  await shot(send, id);
}
await evalJs(send, `(() => {
  const b = [...document.querySelectorAll('button')].find((el) => /Cuotas de 2026/.test(el.textContent || ''));
  if (b) b.click();
})()`);
await sleep(700);
const eye = await evalJs(send, `(() => {
  const b = document.querySelector('button[title="Ver liquidación"], button[aria-label="Ver liquidación"]');
  if (!b) return 'sin-ojo';
  b.click();
  return 'ok';
})()`);
console.log('liquidar', eye);
await sleep(900);
await shot(send, 'liquidar-mes');

await send('Page.navigate', { url: `${base}/panel/members/${MEMBER}?cobrar=1` });
await sleep(1800);
for (const [id, label] of [['cobro-debito', 'Débito'], ['cobro-acuenta', 'A cuenta'], ['cobro-mixto', 'Mixto']]) {
  const hit = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim().startsWith(${JSON.stringify(label)}));
    if (!b) return 'no';
    b.click();
    return 'ok';
  })()`);
  await sleep(500);
  console.log(id, hit);
  await shot(send, id);
}

await send('Page.navigate', { url: `${base}/panel/members_tenis` });
await sleep(1600);
const tenis = await evalJs(send, `(() => {
  const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').includes('Cobrar'));
  if (!b) return 'sin-cobrar';
  b.click();
  return 'ok';
})()`);
console.log('tenis', tenis);
await sleep(800);
await shot(send, 'cobro-tenis');

await send('Page.navigate', { url: `${base}/acceso` });
await sleep(1400);
await evalJs(send, `(() => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const el = document.querySelector('#access-manual-code');
  set.call(el, 'zzzz');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.form?.requestSubmit();
})()`);
await sleep(900);
await shot(send, 'puerta-no-encontrado');

for (const vista of ['revision', 'predicciones']) {
  await send('Page.navigate', { url: `${base}/panel/jev?vista=${vista}` });
  await sleep(1500);
  await shot(send, `jev-${vista}`);
}

ws.close();
chromeProc.kill();
console.log('listo');
