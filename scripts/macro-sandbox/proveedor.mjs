import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
export const checkoutURL = 'https://sandboxpp.asjservicios.com.ar/';
const api = 'https://sandboxpp.asjservicios.com.ar:8082/';
export function configuracion(env, correo) {
  let comercio = env.MACRO_SANDBOX_COMERCIO;
  let secreto = env.MACRO_SANDBOX_SECRET_KEY;
  let frase = env.MACRO_SANDBOX_FRASE;
  if (correo) {
    let texto = readFileSync(correo, 'utf8');
    const corte = /\r?\n\r?\n/.exec(texto);
    if (corte && /^Content-Transfer-Encoding:\s*base64\s*$/im.test(texto.slice(0, corte.index))) {
      texto = Buffer.from(texto.slice(corte.index + corte[0].length), 'base64').toString('utf8');
    }
    texto = texto.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|\u00a0/g, ' ');
    if (!texto.includes(checkoutURL)) throw new Error('Elegí el correo de prueba que contiene la URL de sandbox.');
    comercio = /IDENTIFICADOR DE COMERCIO:\s*([0-9a-f-]+)/i.exec(texto)?.[1];
    secreto = /SECRET-KEY:\s*([\w-]+)/i.exec(texto)?.[1];
    frase = /FRASE:\s*([A-Za-z0-9+/=]+)/i.exec(texto)?.[1];
  }
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(comercio || '') || !secreto || !frase) {
    throw new Error('Faltan las tres credenciales de sandbox. Indicá el archivo del correo o las variables MACRO_SANDBOX.');
  }
  return {
    comercio,
    secreto,
    frase
  };
}

// El formulario envía enteros en centavos. La consulta de Macro devuelve pesos, por ejemplo "100,00".
export function centavos(valor) {
  let texto = String(valor ?? '').trim();
  if (/^\d{1,3}(?:\.\d{3})+,\d{2}$/.test(texto)) texto = texto.replaceAll('.', '');
  const partes = /^(\d{1,9})(?:[.,](\d{1,2}))?$/.exec(texto);
  if (!partes) throw new Error('Ingresá un importe en pesos con hasta dos decimales.');
  const importe = Number(partes[1]) * 100 + Number((partes[2] || '').padEnd(2, '0'));
  if (!importe) throw new Error('El importe debe ser mayor que cero.');
  return importe;
}

// Formato de FormularioModel y AESEncrypter del SDK Java de ASJ.
function cifrar(valor, secreto) {
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const clave = pbkdf2Sync(secreto, salt, 100000, 32, 'sha256');
  const cipher = createCipheriv('aes-256-gcm', clave, iv);
  return Buffer.concat([salt, iv, cipher.update(valor, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
export function camposPago(config, orden, origen) {
  const monto = String(orden.centavos);
  const firmar = ['', config.comercio, '', monto].join('*');
  const retorno = new URL('/pruebas/macro?orden=' + encodeURIComponent(orden.ref), origen).href;
  return {
    Comercio: config.comercio,
    TransaccionComercioId: orden.ref,
    'Producto[0]': 'Prueba Connect',
    Monto: cifrar(monto, config.secreto),
    SucursalComercio: cifrar('', config.secreto),
    CallbackSuccess: cifrar(retorno, config.secreto),
    CallbackCancel: cifrar(retorno, config.secreto),
    Hash: createHmac('sha256', config.secreto).update(firmar).digest('hex')
  };
}
async function peticion(path, init, enviar) {
  const response = await enviar(new URL(path, api), {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('La API de prueba de Macro respondió HTTP ' + response.status + '.');
  const body = await response.json();
  if (body.status !== true || Number(body.code) !== 200) throw new Error('Macro todavía no confirmó la consulta. Volvé a consultar esta misma referencia.');
  return body.data;
}
export async function consultar(config, orden, enviar = fetch) {
  const token = await peticion('sesion', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      guid: config.comercio,
      frase: config.frase
    })
  }, enviar);
  if (typeof token !== 'string' || !token) throw new Error('Macro no entregó una sesión de prueba.');
  const raw = await peticion('transaction/' + encodeURIComponent(orden.ref), {
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/json'
    }
  }, enviar);
  const tx = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!tx || tx.TransaccionComercioId !== orden.ref || tx.Moneda !== 'ARS' || centavos(tx.Monto) !== orden.centavos) {
    throw new Error('La referencia, la moneda o el importe informado por Macro difieren de la orden.');
  }
  const estado = String(tx.Estado || '').trim().toUpperCase();
  if (!/^[A-ZÁÉÍÓÚ_ ]{1,45}$/.test(estado)) throw new Error('Macro devolvió un estado sin identificar.');
  return {
    estado,
    confirmada: Number(tx.EstadoId) === 3 && estado === 'REALIZADA'
  };
}
