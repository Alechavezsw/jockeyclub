/** Transferencia, pileta y Mercado Pago: la captura tiene que ser esa sección. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'C:\\Users\\Usuario\\Desktop\\Proyectos\\jockey-desk\\public\\manual\\casos';
const base = 'http://127.0.0.1:5174';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = join(process.env.TEMP || 'C:\\Windows\\Temp', 'jockey-manual-chrome-13');
const MEMBER = '2026887744320988';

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

async function shot(send, id) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${id}.png`), Buffer.from(data, 'base64'));
  const text = await evalJs(send, `(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 200)`);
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
  source: `(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      try { return set.call(this, key, value); } catch (e) { return undefined; }
    };
  })();`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });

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
  const href = await evalJs(send, 'location.pathname');
  if (href && href !== '/') break;
}

await send('Page.navigate', { url: `${base}/panel/members/${MEMBER}?cobrar=1` });
await sleep(1800);
const transfer = await evalJs(send, `(() => {
  const b = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === 'Transfer.' || (el.textContent || '').trim() === 'Transferencia');
  if (!b) return 'no ' + [...document.querySelectorAll('button')].map((el) => el.textContent.trim()).filter(Boolean).slice(0, 20).join('|');
  b.click();
  b.scrollIntoView({ block: 'center' });
  return 'ok';
})()`);
console.log('transfer', transfer);
await sleep(500);
await shot(send, 'transferencia-socio');

await send('Page.navigate', { url: `${base}/panel/settings` });
await sleep(1600);
for (const [id, label] of [['config-pileta', 'Pileta'], ['mercado-pago', 'Mercado Pago'], ['boleto', 'Boleto']]) {
  const hit = await evalJs(send, `(() => {
    const card = [...document.querySelectorAll('article, section, header')].find((el) => {
      const p = el.querySelector(':scope > p, :scope > header > p');
      return p && p.textContent.trim() === ${JSON.stringify(label)};
    });
    const head = [...document.querySelectorAll('p')].find((el) => el.textContent.trim() === ${JSON.stringify(label)});
    const node = card || head;
    if (!node) return 'no';
    node.scrollIntoView({ block: 'start' });
    return 'ok';
  })()`);
  console.log(id, hit);
  await sleep(400);
  await shot(send, id);
}

ws.close();
chromeProc.kill();
console.log('listo');
