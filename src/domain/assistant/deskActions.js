import { memberNumberOf } from '../members/households';

const SCREENS = {
  ir_socios: { path: '/panel/members', etiqueta: 'Te llevo a Socios.' },
  ir_cuotas: { path: '/panel/dues', etiqueta: 'Te llevo a Cuotas.' },
  ir_reservas: { path: '/panel/bookings', etiqueta: 'Te llevo a Reservas.' },
  ir_caja: { path: '/panel/caja', etiqueta: 'Te llevo a Caja.' },
  ir_pileta: { path: '/entrada-pileta', etiqueta: 'Te llevo a la entrada de pileta.' },
  ir_porteria: { path: '/panel/access', etiqueta: 'Te llevo a Ingresos.' },
  ir_mensajes: { path: '/panel/messaging', etiqueta: 'Te llevo a Mensajes.' },
};

const FIXED = new Set(Object.values(SCREENS).map((row) => row.path));
const MEMBER_PATH = /^\/panel\/members\/\d{3,9}(\?cobrar=1)?$/;

function fold(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function safeDeskAction(accion) {
  const path = String(accion?.path || '');
  if (!FIXED.has(path) && !MEMBER_PATH.test(path)) return null;
  return {
    tipo: String(accion?.tipo || '').slice(0, 24),
    path,
    etiqueta: String(accion?.etiqueta || 'Listo, te llevo.').replace(/\s+/g, ' ').trim().slice(0, 90),
  };
}

function memberAction(member, cobrar) {
  const number = memberNumberOf(member);
  if (!number || !/^\d{3,9}$/.test(number)) return null;
  const name = String(member?.fullName || member?.name || '').replace(/\s+/g, ' ').trim();
  const who = name ? `${name} (${number})` : number;
  return safeDeskAction({
    tipo: cobrar ? 'abrir_cobro' : 'abrir_ficha',
    path: cobrar ? `/panel/members/${number}?cobrar=1` : `/panel/members/${number}`,
    etiqueta: cobrar ? `Te abro el cobro de ${who}.` : `Te abro la ficha de ${who}.`,
  });
}

/** Orden del operario («abrime», «llevame»). Una explicación no mueve el panel. */
export function deskActionFromAsk(text, member = null) {
  const q = fold(text);
  const order = /\b(abrime|abri|abrir|abreme|llevame|lleva|mostrame|mostra|anda)\b/.test(q);
  if (!order) return null;
  if (/\bcobr/.test(q)) return memberAction(member, true);
  if (/\breserv/.test(q)) return safeDeskAction({ tipo: 'ir_reservas', ...SCREENS.ir_reservas });
  if (/\bpileta\b/.test(q)) return safeDeskAction({ tipo: 'ir_pileta', ...SCREENS.ir_pileta });
  if (/\b(porteria|ingreso|acceso)\b/.test(q)) return safeDeskAction({ tipo: 'ir_porteria', ...SCREENS.ir_porteria });
  if (/\bmensaj/.test(q)) return safeDeskAction({ tipo: 'ir_mensajes', ...SCREENS.ir_mensajes });
  if (/\bcaja\b/.test(q)) return safeDeskAction({ tipo: 'ir_caja', ...SCREENS.ir_caja });
  if (/\bcuota/.test(q)) return safeDeskAction({ tipo: 'ir_cuotas', ...SCREENS.ir_cuotas });
  if (/\bsocio/.test(q) && !member) return safeDeskAction({ tipo: 'ir_socios', ...SCREENS.ir_socios });
  return memberAction(member, false);
}
