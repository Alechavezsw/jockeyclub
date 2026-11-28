/**
 * Fotos reales del panel local (modo demo) para el manual.
 * Chrome headless contra el Vite de 5174. No toca producción.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'manual', 'casos');
const base = 'http://127.0.0.1:5174';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = join(process.env.TEMP || 'C:\\Windows\\Temp', 'jockey-manual-chrome-2');
const MEMBER = '2026887744320988';

const src = readFileSync(join(root, 'src', 'domain', 'assistant', 'appManual.js'), 'utf8');
const lessons = [...src.matchAll(/id: '([^']+)',\s*\n\s*group: '[^']+',[\s\S]*?\n\s+tab: '([^']+)',/g)]
  .map((m) => ({ id: m[1], tab: m[2] }));
const focusOf = Object.fromEntries(
  [...src.matchAll(/id: '([^']+)',[\s\S]*?focus: '([^']+)',/g)].map((m) => [m[1], m[2]]),
);

const BOOKS = new Set(['diary', 'mayor', 'create']);
const REPORTS = new Set(['balance', 'balance_monthly', 'balance_summary', 'balance_liquidation', 'balance_patrimonial', 'results', 'charts', 'acct_reports', 'libre_deuda']);
const CAJA = new Set(['cash', 'other_incomes']);
const TREASURY = new Set(['colonia', 'cash', 'expenses', 'suppliers', 'retenciones', 'other_incomes', 'interest_generators', 'unidentified', 'galicia', 'prisma', 'debit_moves', 'fixed_expenses', 'balances', 'payment_orders', 'credit_purchases']);

function pathFor(lesson) {
  const id = lesson.id;
  if (id === 'cobrar-socio' || id === 'adelanto-cuota' || id === 'transferencia-socio') {
    return `/panel/members/${MEMBER}?cobrar=1`;
  }
  if (id === 'editar-ficha') return `/panel/members/${MEMBER}?editar=1`;
  if (id === 'portal-socio') return '/cuenta';
  if (id === 'no-puede-reservar') return '/reservas';
  const sectionIds = new Set([
    'anular-cobro', 'credencial-qr', 'grupo-familiar', 'documentos', 'tarjeta-ficha',
    'movimientos', 'entradas-ficha', 'trazabilidad', 'invitados', 'asistencia', 'boleto',
    'no-puede-pagar',
  ]);
  if (sectionIds.has(id)) return `/panel/members/${MEMBER}`;
  const focus = focusOf[id];
  const tab = lesson.tab;
  if (tab === 'qr_gate') return '/acceso';
  if (tab === 'pool') return '/pileta';
  if (tab === 'pool_gate') return '/entrada-pileta';
  if (tab === 'dashboard') return '/panel/dashboard';
  if (tab === 'books' && BOOKS.has(focus)) return `/panel/books?sub=${focus}`;
  if (tab === 'informes' && REPORTS.has(focus)) return `/panel/informes?sub=${focus}`;
  if ((tab === 'operation' || tab === 'caja' || tab === 'accounting') && focus) {
    if (CAJA.has(focus)) return `/panel/caja?sub=${focus}`;
    if (TREASURY.has(focus) && !CAJA.has(focus)) return `/panel/operation?sub=${focus}`;
    if (BOOKS.has(focus)) return `/panel/books?sub=${focus}`;
    if (REPORTS.has(focus)) return `/panel/informes?sub=${focus}`;
    return `/panel/accounting?sub=${focus}`;
  }
  return `/panel/${tab}`;
}

const SECTION = {
  'anular-cobro': 'Movimientos',
  'credencial-qr': 'Tarjeta',
  'grupo-familiar': 'Grupo familiar',
  documentos: 'Documentos',
  'tarjeta-ficha': 'Tarjeta',
  movimientos: 'Movimientos',
  'entradas-ficha': 'Entradas',
  trazabilidad: 'Trazabilidad',
  invitados: 'Invitados',
  asistencia: 'Asistencia',
  boleto: 'Ficha',
  'no-puede-pagar': 'Ficha',
};

mkdirSync(outDir, { recursive: true });
mkdirSync(profile, { recursive: true });

const chromeProc = spawn(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--window-size=1440,900',
  '--remote-debugging-port=9223',
  `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' });

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function debuggerUrl() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const pages = await fetch('http://127.0.0.1:9223/json/list').then((r) => r.json());
      const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* chrome todavía no escucha */
    }
    await sleep(250);
  }
  throw new Error('Chrome no abrió el puerto de depuración');
}

function client(ws) {
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(send, expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || result.exceptionDetails.exception?.description || 'evaluate falló');
  }
  return result.result?.value;
}

async function login(send, email) {
  await evalJs(send, `localStorage.clear(); sessionStorage.clear(); location.replace('/')`);
  await sleep(1600);
  await evalJs(send, `(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const emailEl = document.querySelector('#login-email');
    const passEl = document.querySelector('#login-password');
    if (!emailEl || !passEl) return 'sin-form ' + location.pathname;
    set.call(emailEl, ${JSON.stringify(email)});
    emailEl.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(passEl, 'demo-local');
    passEl.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form button[type="submit"]')?.click();
    return 'enviado';
  })()`);
  for (let i = 0; i < 25; i += 1) {
    await sleep(400);
    const href = await evalJs(send, `location.pathname`);
    if (href && href !== '/') return href;
  }
  return evalJs(send, `location.pathname + ' | ' + (document.body.innerText || '').slice(0, 160)`);
}

async function shot(send, id, path, section) {
  await send('Page.navigate', { url: `${base}${path}` });
  await sleep(1800);
  if (section) {
    await evalJs(send, `(() => {
      const b = [...document.querySelectorAll('.mp-nav button')].find((el) => (el.textContent || '').includes(${JSON.stringify(section)}));
      if (b) b.click();
    })()`);
    await sleep(600);
  }
  const title = await evalJs(send, `(document.querySelector('h1, h2')?.textContent || '').trim().slice(0, 80)`);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${id}.png`), Buffer.from(data, 'base64'));
  return title;
}

const wsUrl = await debuggerUrl();
const ws = new WebSocket(wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
const send = client(ws);
await send('Page.enable');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      try { return orig.call(this, key, value); }
      catch (e) { return undefined; }
    };
  })();`,
});
await send('Emulation.setDeviceMetricsOverride', {
  width: 1440,
  height: 900,
  deviceScaleFactor: 1,
  mobile: false,
});

await send('Page.navigate', { url: `${base}/` });
await sleep(1500);
await shot(send, 'portal-no-entra', '/', null);
console.log('login', 'pantalla de ingreso');

const where = await login(send, 'superadmin@jockey.sj');
console.log('sesión', where);

const memberLessons = new Set(['portal-socio', 'no-puede-reservar', 'portal-no-entra']);
for (const lesson of lessons) {
  if (lesson.id === 'login' || memberLessons.has(lesson.id)) continue;
  const path = pathFor(lesson);
  const title = await shot(send, lesson.id, path, SECTION[lesson.id]);
  console.log('ok', lesson.id, path, '|', title);
}

const socio = await login(send, 'socio@jockey.sj');
console.log('socio', socio);
for (const id of ['portal-socio', 'no-puede-reservar']) {
  const lesson = lessons.find((l) => l.id === id);
  const title = await shot(send, id, pathFor(lesson), null);
  console.log('ok', id, '|', title);
}

ws.close();
chromeProc.kill();
console.log('listo', lessons.length);
