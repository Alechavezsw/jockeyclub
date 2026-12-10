/**
 * Mail del que paga el débito automático.
 *
 * En una adhesión sin plan, Mercado Pago rechaza el alta si el socio entra con
 * una cuenta de otro mail. Por eso el mail se muestra, se puede corregir y se
 * revisa antes de pedir la adhesión.
 */

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

// Dominios de las casillas más usadas en el club, mal escritos.
const MISSPELLED = {
  'gmail.con': 'gmail.com',
  'gmail.co': 'gmail.com',
  'gmail.cm': 'gmail.com',
  'gmail.om': 'gmail.com',
  'gmail.cmo': 'gmail.com',
  'gmail.comm': 'gmail.com',
  'gmail.com.ar': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'gamil.com': 'gmail.com',
  'gnail.com': 'gmail.com',
  'hotmail.con': 'hotmail.com',
  'hotmail.co': 'hotmail.com',
  'hotmail.cm': 'hotmail.com',
  'hotmal.com': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'hotmil.com': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'hotmail.com.ar.com': 'hotmail.com.ar',
  'outlook.con': 'outlook.com',
  'outlok.com': 'outlook.com',
  'yahoo.con': 'yahoo.com',
  'yaho.com': 'yahoo.com',
  'yahoo.com.ar.com': 'yahoo.com.ar',
};

export function normalizePayerEmail(value) {
  return String(value || '').trim().toLowerCase();
}

/** Texto del problema, o '' si el mail sirve para Mercado Pago. */
export function payerEmailProblem(value) {
  const email = normalizePayerEmail(value);
  if (!email) return 'Para el débito mensual hace falta el mail de tu cuenta de Mercado Pago.';
  if (!EMAIL.test(email)) return 'El mail no es válido. Revisalo.';
  const domain = email.split('@')[1];
  if (domain.includes('lila-jockey') || domain === 'jockeyclubsj.com') {
    return 'Ese mail es interno del club. Usá el de tu cuenta de Mercado Pago.';
  }
  const fixed = MISSPELLED[domain];
  if (fixed) return `El mail termina en «${domain}». ¿Quisiste poner «${fixed}»?`;
  return '';
}

const RESTARTABLE = new Set(['pending', 'in_process']);
const NO_LINK_GRACE_MS = 2 * 60 * 1000;

/**
 * Si una adhesión pendiente se puede dar de baja para empezar otra.
 * - sin-enlace: Mercado Pago no la creó (el pedido falló) y quedó colgada.
 * - otro-mail: el socio pide adherirse con otra cuenta de Mercado Pago.
 * - reintento: el socio pide empezar de nuevo.
 * Una adhesión autorizada nunca se reemplaza desde acá.
 */
export function adhesionRestartReason(pending, { payerEmail = '', restart = false, now = Date.now() } = {}) {
  if (!pending || !RESTARTABLE.has(String(pending.status || '').toLowerCase())) return '';
  const link = String(pending.init_point || pending.sandbox_init_point || '').trim();
  const created = Date.parse(String(pending.created_at || ''));
  if (!link && !pending.preapproval_id && Number.isFinite(created) && now - created > NO_LINK_GRACE_MS) {
    return 'sin-enlace';
  }
  const wanted = normalizePayerEmail(payerEmail);
  if (wanted && wanted !== normalizePayerEmail(pending.payer_email)) return 'otro-mail';
  if (restart === true) return 'reintento';
  return '';
}
