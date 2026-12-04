import { duesRuleSentences } from '../members/dues';

const R = duesRuleSentences();

/** Texto corto de cada acción. La clave es la que usa el signo de pregunta. */
export const ACTION_HELP = {
  'rail.dashboard': 'Inicio del día: el vencimiento, lo recaudado y lo que pide atención. Un número de acá no se cobra solo.',
  'rail.jev': 'La IA del panel. Preguntale cómo se hace algo del club. No cobra, no liquida y no cambia una ficha.',
  'rail.members': 'El padrón. Cada fila es un titular: ficha, grupo familiar y lo que debe de cuota. La cuota y el alquiler van a la cuenta del titular.',
  'rail.members_search': 'Buscador del padrón. Con 2 letras o 3 dígitos encuentra por nombre, número, DNI, mail o teléfono. No lista el padrón entero.',
  'rail.members_app': 'Socios que ya tienen la app. Ahí también están los pagos que avisaron y todavía no se imputaron.',
  'rail.members_amet': R.ametLine,
  'rail.members_tenis': 'Abono de tenis: $ 12.000 por mes, sin el 10 %. Se cobra aparte de la cuota social, en la cuenta del titular.',
  'rail.members_stats': 'Números del padrón: altas, bajas y cómo está repartido. No modifica socios ni saldos.',
  'rail.members_bajas': 'Bajas y licencias del padrón. Se puede buscar un socio y darle la baja desde acá. PDF y Excel bajan la lista completa.',
  'rail.dues': 'Cuotas sociales: consultar, cobrar, ver la mora e imputar lo que el socio avisó desde la app. Si tu perfil no cobra, esta sección es solo consulta y se llama Saldos.',
  'rail.subscriptions': 'Débito automático de Mercado Pago. La suscripción es el capital del mes. No suma el 10 % de mora.',
  'rail.bookings': 'Reservas de canchas, salones y pileta. La seña es el 50 % del precio y el resto queda en la cuenta del titular. No es cuota social. Comisión no paga salón ni Espacio Verde.',
  'rail.access': 'Ingresos al club: quién entró y a quién la puerta no dejó pasar.',
  'rail.gate_income': 'Cobros de portería y estacionamiento. Si el pagador es un socio, el comprobante sale solo.',
  'rail.gate_porter_books': 'Lo que cada portero registró en su turno.',
  'rail.qr_gate': 'Entrada con el código de la app del socio. El QR no se inventa con el número de padrón.',
  'rail.pool': 'Pileta: abonos, entradas y si el socio puede pagar. En mora no puede pagar pileta hasta regularizar la cuota.',
  'rail.pool_gate': 'La puerta de la pileta. Cobra la entrada o deja pasar a quien ya tiene abono.',
  'rail.pool_day': 'Los ingresos de pileta de hoy: quién entró, cuánto se cobró y con qué medio. Desde acá no se cobra.',
  'rail.pool_stats': 'La temporada de pileta: edades, días, quién pagó, quién no y por qué medio entró el canon.',
  'rail.colonia': 'Colonia de vacaciones. Tiene su propia cuenta: no se mezcla con la cuota social ni con el recargo del 10 %.',
  'rail.concessions': 'Locales y concesiones del club. No es el padrón ni la cuota.',
  'rail.disciplines': 'Actividades y deportes: grupos, horarios y profesores.',
  'rail.events': 'Fiestas del club: la lista y lo que se cobra en la entrada.',
  'rail.accounting': 'Los libros: asientos, cuentas y lo que ya se imputó. No cobra una cuota desde acá.',
  'rail.books': 'Libro diario y mayores. Es la lectura contable, no el cobro de mostrador.',
  'rail.informes': 'Informes para la comisión. Resumen de números, sin modificar saldos.',
  'rail.caja': 'La caja del día: lo que entró y lo que salió. Un cobro de socio acreditado manda el comprobante solo.',
  'rail.operation': 'Débitos y la operación del día. El débito de cuota cobra solo el capital, sin el 10 % de mora.',
  'rail.reports': 'Planillas para exportar. No cambian el padrón ni los saldos.',
  'rail.news': 'Novedades que el socio ve en la app.',
  'rail.surveys': 'Encuestas para los socios.',
  'rail.alerts': 'Avisos urgentes del club.',
  'rail.claims': 'Reclamos de los socios. Un reclamo no mueve el saldo ni abre la puerta.',
  'rail.messaging': 'Tres canales separados: el mail de socios@, el mensaje interno de la app y el recordatorio de WhatsApp.',
  'rail.staff': 'Personal del club. No es el padrón de socios.',
  'rail.teachers': 'Profesores y a qué disciplina están asignados.',
  'rail.system': 'Usuarios de la app y altas. Crear un usuario no cobra una cuota.',
  'rail.settings': 'Opciones del club: tarifas, vencimiento, reservas y colonia. También está el cambio de tu clave.',
  'rail.settings_colonia': 'Tarifas y opciones de la colonia. Sigue siendo una cuenta aparte de la cuota social.',
  'rail.settings_bookings': 'Precios y reglas de las reservas. La seña del alquiler es el 50 %.',
  'rail.migration': 'Pasaje de datos viejos al sistema. No es el padrón del día a día.',

  'tool.consult_debt': `Muestra lo que el socio debe de cuota, con el 10 % si el mes ya venció. Sirve para mirar o imprimir. No cobra ni cambia el saldo. ${R.dueLine}`,
  'tool.balances': 'El saldo de cada cuenta. El número es el capital de las cuotas ya liquidadas. El 10 % se suma recién al cobrar, si ese mes está en mora.',
  'tool.detailed_cc': 'El movimiento de la cuenta corriente: cada cargo y cada pago. La cuota y el alquiler figuran en la cuenta del titular.',
  'tool.payment_receipts': 'Comprobantes que ya se emitieron. Desde acá se descargan o se reenvían. No genera un cobro nuevo.',
  'tool.credit_purchases': 'Compras hechas a crédito que quedaron en la cuenta del socio.',
  'tool.monthly_debts': 'La deuda partida mes a mes. Un mes que todavía no se liquidó no aparece: nadie lo debe todavía.',
  'tool.accounts': 'Lo pendiente, agrupado por categoría contable.',
  'tool.collect_dues': `Busca al titular y cobra la cuota. Solo ofrece meses ya liquidados, y el recibo nombra el mes. ${R.lateLine} Efectivo, transferencia, tarjeta y Mercado Pago suman el 10 % si el mes venció. El débito cobra solo el capital. Vitalicio, fundador y comisión no entran.`,
  'tool.import_collections': 'Carga un Excel de débitos o de boleto y lo imputa a cada socio. El débito cobra solo el capital, sin el 10 % de mora.',
  'tool.mora': `Quién debe hoy. ${R.moraWhen} ${R.moraAfter}`,
  'tool.app_payments': 'Avisos de pago de cuota que el socio mandó desde la app. Imputar abre el cobro de ese titular. Las reservas no entran acá. Mercado Pago se acredita solo.',
  'tool.boleto': 'Arma el boleto de pago de esa liquidación para imprimir. No cobra ni acredita el pago.',

  'resumen.unpaid': 'Titulares que todavía no pagaron la cuota del mes en curso. El mes existe recién cuando se liquidó.',
  'resumen.mora': `Socios en mora. ${R.moraAfter}`,
  'resumen.year': 'Los períodos de cuota de este año. Hasta que un mes no se liquida, no es deuda.',
  'resumen.cc': 'Si el socio ve su cuenta corriente en la app. No cambia el saldo.',

  'msg.mail': 'Correo de socios@jockeyclubsj.com.ar. Nuevo mail arma un envío a un socio o a todo el padrón con mail real.',
  'msg.md': 'Mensaje interno de la app. El socio lo ve en su buzón, sin correo.',
  'msg.whatsapp': 'Recordatorio de cuota para el WhatsApp del teléfono de la ficha. No manda el mail.',
  'msg.inbox': 'Lo que llegó a socios@jockeyclubsj.com.ar.',
  'msg.outbox': 'Comunicados que se enviaron desde acá.',
  'msg.compose': 'Redacta un mail. Mientras sale, la bandeja muestra la barra. Al terminar, avisa. Que el envío salga de acá no confirma que ya llegó a cada casilla.',
  'msg.md_inbox': 'Mensajes internos que los socios envían a Secretaría, dentro de la app.',
  'msg.md_outbox': 'Comprobantes, avisos y respuestas que ya quedaron en el buzón del socio.',
  'msg.md_compose': 'Redacta un mensaje interno. Queda en la app del socio, sin correo.',
  'msg.md_full': 'Abre el mismo buzón interno en pantalla completa.',
};

export function actionHelpText(id) {
  return ACTION_HELP[id] || '';
}

export function hasActionHelp(id) {
  return Boolean(ACTION_HELP[id]);
}

const BY_LABEL = {
  inicio: 'rail.dashboard',
  'ia jockey': 'rail.jev',
  socios: 'rail.members',
  'buscar socio': 'rail.members_search',
  'socios con app': 'rail.members_app',
  amet: 'rail.members_amet',
  tenis: 'rail.members_tenis',
  estadisticas: 'rail.members_stats',
  'bajas y licencias': 'rail.members_bajas',
  cuotas: 'rail.dues',
  saldos: 'tool.balances',
  suscripciones: 'rail.subscriptions',
  reservas: 'rail.bookings',
  ingresos: 'rail.access',
  'ingresos porteria': 'rail.gate_income',
  'lo que lleva cada portero': 'rail.gate_porter_books',
  'cuenta de porteria': 'rail.gate_porter_books',
  'acceso qr': 'rail.qr_gate',
  pileta: 'rail.pool',
  'entrada pileta': 'rail.pool_gate',
  'ingresos de hoy': 'rail.pool_day',
  estadistica: 'rail.pool_stats',
  colonia: 'rail.colonia',
  concesiones: 'rail.concessions',
  disciplinas: 'rail.disciplines',
  fiestas: 'rail.events',
  contabilidad: 'rail.accounting',
  libros: 'rail.books',
  informes: 'rail.informes',
  caja: 'rail.caja',
  debitos: 'rail.operation',
  operacion: 'rail.operation',
  reportes: 'rail.reports',
  novedades: 'rail.news',
  encuestas: 'rail.surveys',
  alertas: 'rail.alerts',
  reclamos: 'rail.claims',
  mensajeria: 'rail.messaging',
  mensajes: 'rail.messaging',
  personal: 'rail.staff',
  profesores: 'rail.teachers',
  'usuarios y altas': 'rail.system',
  configuracion: 'rail.settings',
  migracion: 'rail.migration',
  'consultar deuda': 'tool.consult_debt',
  'cc detalladas': 'tool.detailed_cc',
  comprobantes: 'tool.payment_receipts',
  'creditos comprados': 'tool.credit_purchases',
  'deudas mes a mes': 'tool.monthly_debts',
  'cuentas contables': 'tool.accounts',
  'cobrar cuota': 'tool.collect_dues',
  'importar cobranzas': 'tool.import_collections',
  'control de mora': 'tool.mora',
  'pagos por la app': 'tool.app_payments',
  'boleto de pago': 'tool.boleto',
  'en mora': 'resumen.mora',
  'cuentas corrientes': 'resumen.cc',
  mail: 'msg.mail',
  md: 'msg.md',
  whatsapp: 'msg.whatsapp',
  recibidos: 'msg.inbox',
  enviados: 'msg.outbox',
  'nuevo mail': 'msg.compose',
  'vista completa': 'msg.md_full',
  'nuevo md': 'msg.md_compose',
  'ver enviados': 'msg.outbox',
};

function fold(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function controlName(button) {
  const labelled = button?.getAttribute?.('aria-label');
  if (labelled) return labelled.replace(/\s+/g, ' ').trim();
  const strong = button?.querySelector?.('strong')?.textContent?.replace(/\s+/g, ' ').trim();
  if (strong) return strong;
  const written = (button?.innerText || '').replace(/\s+/g, ' ').trim();
  const title = button?.getAttribute?.('title') || '';
  if (title && written.toLowerCase().startsWith(title.toLowerCase())) return title;
  return written || title || 'Este botón';
}

function lookupLabel(name, button) {
  let key = fold(name)
    .replace(/[·•].*$/, '')
    .replace(/,?\s*\d+\s+pendientes?/, '')
    .replace(/^ir al\s+/, '')
    .trim();
  if (key.startsWith('cuotas de')) return ACTION_HELP['resumen.year'];
  if (/no pago/.test(key)) return ACTION_HELP['resumen.unpaid'];
  if (key === 'recibidos' && button?.closest?.('.ops-msg-pane--md')) return ACTION_HELP['msg.md_inbox'];
  if (key === 'enviados' && button?.closest?.('.ops-msg-pane--md')) return ACTION_HELP['msg.md_outbox'];
  if (key === 'saldos' && button?.closest?.('.admin-rail, .admin-dock')) return ACTION_HELP['rail.dues'];
  const id = BY_LABEL[key];
  return id ? ACTION_HELP[id] : '';
}

function phraseHelp(name) {
  const key = fold(name);
  if (key === 'cerrar sesion' || key.startsWith('cerrar sesion')) {
    return 'Sale de la cuenta en este aparato. No borra datos del club.';
  }
  if (key === 'cerrar' || key.startsWith('cerrar ')) {
    return 'Cierra esta ventana o este aviso. No confirma un cobro, un envío ni un guardado.';
  }
  if (key.startsWith('volver')) return 'Vuelve a la pantalla anterior. No guarda un cambio nuevo.';
  if (key === 'anterior') return 'Pasa a la hoja anterior de esta lista.';
  if (key === 'siguiente' || key.startsWith('siguiente')) return 'Pasa a la hoja siguiente de esta lista.';
  if (key === 'entendido') return 'Oculta este aviso. No cambia el saldo ni reenvía nada.';
  if (key.startsWith('guardar')) return 'Escribe en el sistema lo que está cargado en este formulario.';
  if (key.startsWith('cancelar')) return 'Descarta lo que estabas haciendo y no lo guarda.';
  if (key.startsWith('buscar') || key.startsWith('limpiar busqueda')) return 'Filtra la lista con lo que escribiste. No modifica fichas.';
  if (key.startsWith('limpiar')) return 'Borra lo escrito en este campo para ver la lista completa.';
  if (key === 'alta' || key.startsWith('alta ') || key.startsWith('nuevo ') || key.startsWith('nueva ')) {
    return 'Empieza un alta. Todavía no queda guardado hasta confirmar.';
  }
  if (key === 'baja' || key.startsWith('baja ') || key.startsWith('dar de baja')) {
    return 'Saca a la persona del padrón activo. Pide motivo y queda en la trazabilidad.';
  }
  if (key.startsWith('reactivar')) return 'Vuelve a dejar activa una ficha que estaba de baja.';
  if (key.startsWith('editar') || key === 'lapiz') return 'Abre los datos para cambiarlos. Guardar es lo que los escribe.';
  if (key.startsWith('eliminar') || key.startsWith('borrar') || key.startsWith('quitar')) {
    return 'Saca este dato. Confirmá solo si corresponde: no se deshace solo.';
  }
  if (key.startsWith('suspender')) return 'Suspende la ficha. Pide motivo y queda en la trazabilidad. No cobra la cuota.';
  if (key.startsWith('imputar')) return 'Asigna este aviso a la cuenta del titular y abre el cobro. No inventa un pago.';
  if (key === 'cobrar' || key.startsWith('cobrar ')) return 'Abre el cobro. El saldo cambia recién cuando confirmás el pago.';
  if (key.startsWith('anular')) return 'Deja el cobro anulado, con motivo, y el saldo vuelve a deberse.';
  if (key === 'pdf' || key.startsWith('descargar') || key.includes(' pdf')) return 'Baja o arma un PDF. No modifica el saldo ni el padrón.';
  if (key === 'excel' || key.includes('excel')) return 'Exporta una planilla. No modifica el saldo ni el padrón.';
  if (key.startsWith('reenviar') || key.startsWith('enviar mail') || key.startsWith('enviar')) {
    return 'Manda este aviso. En el mail, la barra muestra el avance y avisa cuando termina.';
  }
  if (key.startsWith('enviando')) return 'El envío está en curso. La barra dice cuántos van. No lo vuelvas a lanzar.';
  if (key.startsWith('confirmo') || key.startsWith('confirmar')) return 'Confirma la acción que está en pantalla. Recién ahí se guarda o se cobra.';
  if (key.includes('whatsapp')) return 'Arma el recordatorio para el WhatsApp del teléfono de la ficha. No manda el mail.';
  if (key.includes('mercado pago')) return 'Cobra o acredita por Mercado Pago. Si ya se acreditó solo, no se cobra de nuevo.';
  if (key.startsWith('menu') || key.startsWith('abrir menu')) return 'Abre el menú con todas las secciones. Cada una lleva su signo de pregunta.';
  if (key.startsWith('cerrar menu')) return 'Cierra el menú y te deja en la pantalla actual.';
  if (key.includes('modo oscuro') || key.includes('modo claro') || key === 'tema') return 'Cambia el color de la pantalla en este aparato. No toca datos del club.';
  if (key.startsWith('notificacion')) return 'Avisos de esta sesión: pagos, mensajes y vencimientos. Descartar uno solo lo oculta acá.';
  if (key.startsWith('descartar')) return 'Oculta este aviso en esta pantalla. No borra el hecho del club.';
  if (key.startsWith('cambiar clave')) return 'Cambia la contraseña de tu usuario. No modifica la ficha del socio.';
  if (key.startsWith('hola,')) return 'Tu usuario. Desde acá se ve la sesión. Cerrar sesión está al lado.';
  if (key.includes('acceso qr') || key.includes('molinete')) return 'Abre la puerta con el QR del socio. El código no se inventa con el número de padrón.';
  if (key.startsWith('pagos entrantes')) return 'Filtra los pagos que el socio avisó desde la app y todavía no se imputaron.';
  if (key.startsWith('operacion') || key === 'club' || key === 'gestion' || key === 'comunicacion' || key === 'administracion' || key === 'sistema') {
    return 'Abre o cierra este grupo del menú. No entra a una pantalla: adentro están las secciones.';
  }
  if (key.startsWith('abrir ia') || key === 'ia') return ACTION_HELP['rail.jev'];
  return '';
}

export function explainControl(name, button) {
  return lookupLabel(name, button) || phraseHelp(name) || fallbackHelp(name, button);
}

function fallbackHelp(name, button) {
  const heading = nearbyHeading(button);
  const clean = String(name || 'Este botón').replace(/\s+/g, ' ').trim();
  if (heading) {
    return `En «${heading}», «${clean}» hace esa acción en esta pantalla. No abre otra sección del menú ni cambia un saldo por sí solo.`;
  }
  return `«${clean}» hace lo que dice el rótulo, en la pantalla donde está. No abre otra sección del menú.`;
}

function nearbyHeading(button) {
  const pane = button?.closest?.('section, form, [role="dialog"], .glass-card, .page-header, .ops-msg-pane, .cuotas-panel');
  const node = pane?.querySelector?.('h1, h2, h3');
  const text = node?.innerText?.replace(/\s+/g, ' ').trim() || '';
  if (!text || text.length > 80) return '';
  return text;
}

export function shortControlTitle(name) {
  const clean = String(name || 'Esto').replace(/\s+/g, ' ').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean;
}
