/** Capturas que tienen que coincidir con el caso: herramientas de Cuotas y el portal del socio. */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const outDir = 'C:\\Users\\Usuario\\Desktop\\Proyectos\\jockey-desk\\public\\manual\\casos';
const base = 'http://127.0.0.1:5174';
const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const profile = join(process.env.TEMP || 'C:\\Windows\\Temp', 'jockey-manual-chrome-12');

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

async function login(send, email) {
  await send('Page.navigate', { url: `${base}/` });
  await sleep(1400);
  await evalJs(send, `(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    const mail = document.querySelector('#login-email');
    const pass = document.querySelector('#login-password');
    set.call(mail, ${JSON.stringify(email)});
    mail.dispatchEvent(new Event('input', { bubbles: true }));
    set.call(pass, 'demo-local');
    pass.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('form button[type="submit"]').click();
  })()`);
  for (let i = 0; i < 25; i += 1) {
    await sleep(400);
    const href = await evalJs(send, 'location.pathname');
    if (href && href !== '/') return href;
  }
  return 'no';
}

async function shot(send, id) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, `${id}.png`), Buffer.from(data, 'base64'));
  const text = await evalJs(send, `(document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 180)`);
  console.log(id, text);
}

async function hub(send) {
  await send('Page.navigate', { url: `${base}/panel/dues` });
  for (let i = 0; i < 20; i += 1) {
    await sleep(300);
    const ok = await evalJs(send, `[...document.querySelectorAll('button.cuotas-tool strong')].some((el) => el.textContent.includes('Consultar deuda'))`);
    if (ok) return true;
  }
  return false;
}

async function clickTool(send, label) {
  return evalJs(send, `(() => {
    const b = [...document.querySelectorAll('button.cuotas-tool')].find((el) => (el.innerText || '').includes(${JSON.stringify(label)}));
    if (!b) return 'no';
    b.click();
    return 'ok';
  })()`);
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
    const proto = Storage.prototype;
    const set = proto.setItem;
    proto.setItem = function (key, value) {
      try { return set.call(this, key, value); } catch (e) { return undefined; }
    };
  })();`,
});
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });

const who = await login(send, 'superadmin@jockey.sj');
console.log('sesión', who);

const onHub = await hub(send);
console.log('hub', onHub);
await shot(send, 'liquidar-mes');
await shot(send, 'cuotas');

for (const [id, label] of [
  ['cuotas-saldos', 'Saldos'],
  ['cuotas-cc', 'CC detalladas'],
  ['cuotas-comprobantes', 'Comprobantes'],
  ['cuotas-meses', 'Deudas mes a mes'],
  ['cuotas-mora', 'Control de mora'],
]) {
  await hub(send);
  const hit = await clickTool(send, label);
  await sleep(900);
  console.log('tool', id, hit);
  await shot(send, id);
}

await hub(send);
const year = await clickTool(send, 'Cuotas de 2026');
await sleep(800);
console.log('anio', year);
await shot(send, 'cuotas-anio');
const eye = await evalJs(send, `(() => {
  const b = document.querySelector('button[aria-label="Ver liquidación"]');
  if (!b) return 'sin-ojo';
  b.scrollIntoView({ block: 'center' });
  b.click();
  return 'ok';
})()`);
console.log('ojo', eye);
await sleep(900);
await shot(send, 'liquidar-detalle');

await hub(send);
await clickTool(send, 'Consultar deuda');
await sleep(700);
const typed = await evalJs(send, `(() => {
  const input = document.querySelector('input');
  if (!input) return 'sin-input';
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(input, 'Alejandro');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return 'ok';
})()`);
await sleep(900);
console.log('deuda', typed);
await shot(send, 'cuotas-deuda');

await evalJs(send, `(() => {
  const b = [...document.querySelectorAll('button')].find((el) => (el.innerText || '').trim() === 'Salir');
  if (b) b.click();
})()`);
await sleep(800);
const member = await login(send, 'socio@jockey.sj');
console.log('socio', member);
await send('Page.navigate', { url: `${base}/perfil` });
await sleep(1800);
for (const [id, label] of [['invitados', 'Invitados'], ['documentos', 'Documentos']]) {
  const hit = await evalJs(send, `(() => {
    const b = [...document.querySelectorAll('.mp-nav button')].find((el) => (el.textContent || '').includes(${JSON.stringify(label)}));
    if (!b) return 'sin-boton ' + [...document.querySelectorAll('.mp-nav button')].map((el) => el.textContent.trim()).join('|');
    b.click();
    return 'ok';
  })()`);
  await sleep(700);
  await evalJs(send, `document.querySelector('.mp-nav')?.scrollIntoView({ block: 'start' })`);
  await sleep(250);
  console.log('portal', id, hit);
  await shot(send, id);
}

ws.close();
chromeProc.kill();
console.log('listo');
