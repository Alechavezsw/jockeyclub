/** Cada paso del manual, con la captura de esa situación. */

const COBRAR = [
  {
    shot: 'socios',
    title: 'Buscar al socio',
    text: 'Operación → Socios. El buscador acepta número de socio, DNI, apellido, mail o teléfono. PDF y Excel exportan el padrón; el cobro no se hace desde ahí.',
  },
  {
    shot: 'socios-ficha',
    title: 'La cabecera y Cobrar',
    text: 'Abrí la ficha. Arriba están la categoría, si la cuenta está habilitada y si tiene app. A la derecha, la deuda nombra los meses, separa capital y recargo, y dice si puede pagar pileta. Tocá Cobrar. También se cobra desde Cuotas → Saldos.',
  },
  {
    shot: 'cobrar-socio',
    title: 'Meses, cuota y recargo',
    text: 'El cobro lista los meses que debe. Cada uno es capital entero más el 10 % si ese mes ya venció (desde el 11). En la foto: octubre y noviembre, $ 70.000 + $ 7.000 cada uno, total $ 154.000. Lo que no marques sigue pendiente. El recargo se cobra junto con la cuota.',
  },
  {
    shot: 'cobro-debito',
    title: 'Débito: solo capital',
    text: 'Con Débito marcado, octubre y noviembre pasan a $ 70.000 «sin recargo» y el total es $ 140.000. La pantalla dice «Solo capital: no se cobra el 10 % de mora». El alias de esta caja es Jockey.club.sj y el comprobante es obligatorio (Adjuntar imagen o PDF).',
  },
  {
    shot: 'transferencia-socio',
    title: 'Transferencia',
    text: 'Transfer. está marcado. Octubre y noviembre quedan a $ 77.000 cada uno y el total es $ 154.000. Alias Jockey.club.sj. Sin adjuntar el comprobante (imagen o PDF) no confirma. El aviso en Mensajes no cobra solo.',
  },
  {
    shot: 'cobro-acuenta',
    title: 'A cuenta',
    text: 'A cuenta está marcado. Octubre y noviembre figuran a $ 77.000 cada uno (cuota $ 70.000 + recargo $ 7.000). Capital $ 140.000, recargo $ 14.000 y el total en $ 0 hasta que se escribe el importe entregado. El texto de la pantalla dice que se imputa del mes más viejo al más nuevo y que entra en Caja General. El botón es Registrar a cuenta.',
  },
  {
    shot: 'cobro-mixto',
    title: 'Pago mixto',
    text: 'Mixto combina efectivo, transferencia y Pago POS en el mismo cobro. La suma de los medios tiene que cerrar con el total. Cada transferencia y cada POS llevan su comprobante. Mercado Pago por QR no entra en el mixto.',
  },
  {
    shot: 'socios-mensajes',
    title: 'El recibo, en Mensajes',
    text: 'En esta ficha Mensajes dice «Sin mensajes vinculados a este socio»: todavía no hay un aviso. Cuando el cobro queda acreditado, el PDF entra en este buzón y al mail real. Si el mail falla, el cobro igual queda registrado.',
  },
];

const ANULAR = [
  {
    shot: 'movimientos',
    title: 'Movimientos de la ficha',
    text: 'Ficha → Movimientos. En Alejandro dice «Sin movimientos contables vinculados a este socio». No hay una línea de cobro y no hay botón Anular. La deuda de $ 154.000 está en la cabecera y todavía no se cobró desde esta ficha.',
  },
  {
    shot: 'cuotas-comprobantes',
    title: 'Comprobantes de pago',
    text: 'Cuotas → Comprobantes abre el buscador. Pide al menos 2 letras o 3 dígitos y, en esta captura, está vacío: no hay un recibo en pantalla ni un botón Anular. Al elegir el socio y el mes aparecen los recibos para bajar o reenviar. Anular, cuando el cobro existe, está en esa línea: pide un motivo y deja el cobro tachado. No se borra.',
  },
  {
    shot: 'cobrar-socio',
    title: 'Cobrar de nuevo',
    text: 'Después se cobra otra vez desde Cobrar, con el importe y el medio correctos. Anular no saca el recargo: en el mostrador el recargo sigue sumado cuando el mes venció.',
  },
];

const LIQUIDAR = [
  {
    shot: 'liquidar-mes',
    title: 'El tablero de Cuotas',
    text: 'Operación → Cuotas. Arriba: recaudado de noviembre y «En mora · 18 días · Venció el 10. Recargo 10 %». El resumen de esta sesión dice 0 no pagaron noviembre ($ 0), 1 socio en mora, Cuotas de 2026 (12 períodos) y cuentas corrientes visibles. No hay un botón que diga Liquidar en este tablero. Consultar: deuda, saldos, CC detalladas, comprobantes, créditos, deudas mes a mes y cuentas contables. Operar: cobrar cuota, importar cobranzas y control de mora.',
  },
  {
    shot: 'cuotas-anio',
    title: 'Cuotas de 2026',
    text: 'Cuotas de 2026 abre el año. La leyenda dice que el día 1 de cada mes se genera sola desde el padrón. Enero del 2026 figura Procesada, monto $ 64.645.500, generada el 31 de diciembre de 2025. Cada fila procesada tiene el ojo (ver), Excel y PDF. Un mes ya procesado no se vuelve a liquidar desde acá.',
  },
  {
    shot: 'liquidar-detalle',
    title: 'El detalle de un mes ya liquidado',
    text: 'El ojo de enero abre «Liquidación - Enero del 2026». El detalle dice total $ 0 y cada renglón en 0 socios titulares. Los valores de esa grilla (socio familiar $ 50.000, socio individual $ 30.000) son los del paquete de enero, con el total en cero. No son la tarifa de noviembre. Excel y PDF están arriba, junto a Volver.',
  },
  {
    shot: 'cuotas-mora',
    title: 'Control de mora',
    text: 'Control de mora, en esta sesión: En mora 1 socio, $ 154.000, «Después del 10 · con recargo». Vence hoy 0. A vencer 0. La fila es Alejandro Chávez, 49 días, próximo vencimiento 10 de octubre de 2026, importe $ 154.000, con WhatsApp y Cobrar. Vitalicio, fundador y comisión no entran en esta lista.',
  },
];

const TENIS = [
  {
    shot: 'cobrar-abono-tenis',
    title: 'Socios → Tenis',
    text: 'Operación → Socios → Tenis. En esta sesión la lista dice «No hay abonos de tenis con este filtro»: abonos 0, mes $ 0, cuentas con saldo 0. Cuando un socio tiene ABONO TENIS, la fila trae Cobrar. Ese cobro es $ 12.000, sin el 10 %, y no marca la cuota social como paga. Entra en la cuenta del titular.',
  },
  {
    shot: 'cobrar-socio',
    title: 'La cuota social es otra pantalla',
    text: 'La cuota social se cobra en Cobrar cuota, con los meses y el 10 % si vencieron. El abono de tenis no se marca ahí. Quien es vitalicio, fundador o comisión no paga cuota y sí puede tener el abono.',
  },
];

const PUERTA = [
  {
    shot: 'pasar-porteria',
    title: 'El molinete',
    text: 'Acceso QR abre el molinete de la sede. Se escanea la credencial o se busca por DNI, apellido o número. El cartel no se apaga solo: se cierra con Cerrar, o lo reemplaza la lectura siguiente.',
  },
  {
    shot: 'no-pasa-puerta',
    title: 'Denegado por deuda',
    text: 'ACCESO DENEGADO · DEUDA: debe meses anteriores. En la foto, Alejandro Chávez, $ 140.000. No ingresa hasta regularizar en Caja o en Mi cuenta. Fuera de temporada de pileta, si solo debe el mes en curso, sí pasa.',
  },
  {
    shot: 'puerta-no-encontrado',
    title: 'No está en el padrón',
    text: 'Si el número o el código no figuran, el cartel dice Socio no encontrado. No se inventa un pase: lo resuelve Secretaría. Un QR cortado o que no es del club queda como no válido, y también se anota en Ingresos.',
  },
  {
    shot: 'ingresos',
    title: 'Queda anotado',
    text: 'Cada lectura (autorizada, denegada o sin verificar) queda en Operación → Ingresos, con quién la hizo. Si se corta internet, la tablet guarda las lecturas y las manda cuando vuelve.',
  },
];

const PILETA = [
  {
    shot: 'entrada-pileta',
    title: 'La entrada',
    text: 'El ingreso del día se controla en Entrada pileta. Ahí se habilita al socio y, si corresponde, a sus invitados.',
  },
  {
    shot: 'cobrar-pileta',
    title: 'La caja de pileta',
    text: 'Operación → Pileta es la caja de la temporada, distinta de la puerta de la sede. Efectivo va a Caja General; el POS a tarjetas; la transferencia al banco. Al habilitar se escribe el ingreso, el asiento y el comprobante.',
  },
  {
    shot: 'socios-ficha',
    title: 'En mora no entra',
    text: 'La cabecera de la ficha dice si puede pagar pileta. En mora (cuota vencida desde el 11, o saldo) no puede hasta regularizar. Vitalicio, fundador y comisión no tienen cuota, así que no quedan en mora por la cuota social.',
  },
  {
    shot: 'config-pileta',
    title: 'Canon, apto e invitados',
    text: 'Configuración → Pileta, en esta sesión: canon de temporada $ 90.000 por persona, hasta 4 personas que pagan por grupo, menores de 4 no pagan, invitado con pileta $ 40.000, invitado sin pileta $ 20.000, apto 365 días, 3 invitados por socio y día. La temporada se llama «Temporada de pileta 2026/2027». «Desde el día 11, mora bloquea el ingreso» está en Sí. El socio puede cargar el apto.',
  },
];

const JEV = [
  {
    shot: 'preguntar-jev',
    title: 'La consulta',
    text: 'IA → Consulta. Se escribe un número de socio, un DNI o cómo se hace algo. Los atajos (El mes, Caja, La puerta, Enseñame) arman la pregunta. Responde con las reglas de la caja y de la puerta. No cobra, no liquida y no manda mail.',
  },
  {
    shot: 'jev-revision',
    title: 'Revisión',
    text: 'Revisión es la cola en vivo del padrón y de la plata: lo que falta, se repite o no cierra. Se baja a Excel. Priorizá, La plata y Las fichas usan esa misma cola.',
  },
  {
    shot: 'jev-predicciones',
    title: 'Predicciones',
    text: 'Predicciones proyecta el vencimiento del 10 y la pileta con el padrón de la sesión. Es una lectura: no liquida ni cobra.',
  },
];

const TRANSFER = [
  {
    shot: 'mensajeria',
    title: 'El aviso',
    text: 'Comunicación → Mensajería abre en Mail, casilla socios@jockeyclubsj.com.ar. En esta sesión la bandeja dice «Supabase no configurado» y «Todavía no llegó ningún mail a socios@jockeyclubsj.com.ar». También están MD y WhatsApp. Un aviso, cuando llega, no cobra ni baja el saldo.',
  },
  {
    shot: 'transferencia-socio',
    title: 'Acreditar en la ficha',
    text: 'Ficha → Cobrar → Transfer. En Alejandro quedan octubre y noviembre a $ 77.000 (cuota $ 70.000 + recargo $ 7.000), total $ 154.000. El alias es Jockey.club.sj y el comprobante es obligatorio: sin el archivo no confirma. La leyenda dice «Banco del club + comprobante».',
  },
  {
    shot: 'sin-identificar',
    title: 'Sin número de socio',
    text: 'Si no hay número, o el número no existe, el ingreso va a Contabilidad → Sin identificar. Al identificar al socio, baja la cuenta corriente. Mientras siga pendiente, la consulta lo marca.',
  },
];

const NO_PASA = [
  {
    shot: 'no-pasa-puerta',
    title: 'Denegado por deuda',
    text: 'El cartel de esta lectura es ACCESO DENEGADO · DEUDA. Alejandro Chávez, deuda $ 140.000, con deuda de meses anteriores: no ingresa hasta regularizar. Hoy no es temporada de pileta (corre del 1 de diciembre al 31 de marzo). En esa temporada, desde el día 11, el cartel pasa a ser ACCESO DENEGADO · MORA si falta la cuota de ese mes. Fuera de temporada, deber solo el mes en curso no frena la puerta.',
  },
  {
    shot: 'puerta-no-encontrado',
    title: 'No está en el padrón',
    text: 'Buscar «zzzz» devuelve Socio no encontrado: nadie en el padrón coincide. No se inventa un pase. Un QR que no es del club, cortado o de un carnet viejo, sale como no válido y también se anota.',
  },
  {
    shot: 'pasar-porteria',
    title: 'Antes de leer a alguien',
    text: 'Esta es la pantalla vacía del molinete: el buscador y «Hoy · 0». Todavía no hay un cartel. Se escanea la credencial o se escribe DNI, apellido o número. El cartel queda hasta que el operador toca Cerrar. Si se corta la conexión, el cartel amarillo dice NO SE PUDO VERIFICAR: no es un rechazo, se busca por DNI y se deja pasar a mano.',
  },
  {
    shot: 'socios-menu',
    title: 'Suspender, desde la fila',
    text: 'Los tres puntos de la fila tienen Credenciales, Tarjeta, Cobrar, Suspender y Eliminar. Suspender pide motivo y la puerta pasa a denegar aunque la cuota esté al día. La mora no suspende sola. La rehabilitación queda en Trazabilidad.',
  },
  {
    shot: 'ingresos',
    title: 'Dónde queda la lectura',
    text: 'Operación → Ingresos, hoy 28 de noviembre de 2026: 0 registros, 0 autorizados, 0 denegados. El calendario marca el 28 y los filtros están en Todos. Los ingresos de julio de Alejandro no están en el día de hoy: están en la solapa Entradas de su ficha. El aviso «Ya ingresó hace unos minutos» no bloquea.',
  },
];

const NO_PAGA = [
  {
    shot: 'portal-socio',
    title: 'Mi cuenta',
    text: 'En Mi cuenta, si debe, aparecen Pagar ahora, el débito del mes y la transferencia con comprobante. Si no hay botones, es exento (vitalicio, fundador o comisión), es adherente (paga el titular) o la cuota todavía se está confirmando.',
  },
  {
    shot: 'socios-ficha',
    title: 'Pileta y la cabecera',
    text: 'La tarjeta de la ficha dice si puede pagar pileta. En mora, suspendido, de baja o con la cuenta no habilitada, no puede. Cobrar en caja a un adherente entra en el titular. Si el titular no está en el padrón, no deja cobrar.',
  },
  {
    shot: 'mercado-pago',
    title: 'Mercado Pago apagado',
    text: 'En Configuración, Cobros habilitados está en No. Con eso no se abre el checkout, ni el QR, ni la adhesión. La caja QR de esta sesión es jcsj-caja. El token no se escribe en esta pantalla.',
  },
  {
    shot: 'transferencia-socio',
    title: 'Sin comprobante no cierra',
    text: 'Transferencia y tarjeta piden el comprobante. Sin ese archivo el cobro no se confirma, aunque el importe esté escrito.',
  },
];

const NO_RESERVA = [
  {
    shot: 'no-puede-reservar',
    title: 'Desde el portal',
    text: 'Reservar lo hace el titular. Si entra un adherente, la pantalla lo dice: las reservas las hace el titular de la cuenta.',
  },
  {
    shot: 'reservar-cancha',
    title: 'El turno',
    text: 'En Reservas del panel se ve el espacio y el horario. «Ese turno ya está reservado» o «ya empezó» se resuelve eligiendo otro. Cada espacio fija hasta cuántos días antes y con cuántas horas de anticipación.',
  },
  {
    shot: 'config-reservas',
    title: 'La regla del espacio',
    text: 'El tope de invitados, la categoría que puede reservar y si el espacio está suspendido se editan en Configuración → Reservas. Una reserva vigente por espacio. Con Zonda declarado se suspende lo que está al aire libre.',
  },
];

const CUOTAS = [
  {
    shot: 'liquidar-mes',
    title: 'El tablero',
    text: 'Operación → Cuotas. Resumen de esta sesión: 0 no pagaron noviembre ($ 0) y 1 socio en mora. El 10 ya venció, recargo 10 %.',
  },
  {
    shot: 'cuotas-saldos',
    title: 'Saldos',
    text: 'Saldos lista una fila: Alejandro Chávez, 2026887744320988. Capital $ 140.000, recargos $ 0, saldo $ 140.000, balance familiar $ 140.000, estado Habilitado. El 10 % no está en el saldo: se suma al cobrar, si el mes ya venció.',
  },
  {
    shot: 'cuotas-deuda',
    title: 'Consultar deuda',
    text: 'Consultar deuda, al escribir Alejandro, muestra la fila 2026887744320988 Alejandro Chávez, $ 154.000. Ese importe ya incluye el recargo. Elegir la fila baja el PDF. Esta pantalla no cobra.',
  },
  {
    shot: 'cuotas-comprobantes',
    title: 'Comprobantes',
    text: 'Comprobantes pide al menos 2 letras o 3 dígitos. Vacío, no lista recibos. Al elegir socio y mes se baja o se reenvía el recibo.',
  },
  {
    shot: 'cuotas-mora',
    title: 'Control de mora',
    text: 'Control de mora: 1 en mora por $ 154.000, 0 que vencen hoy, 0 a vencer. Alejandro, 49 días, próximo vencimiento 10 de octubre de 2026. Desde ahí se cobra o se le escribe por WhatsApp.',
  },
];

const BY_ID = {
  cuotas: CUOTAS,
  'cobrar-socio': COBRAR,
  'anular-cobro': ANULAR,
  'liquidar-mes': LIQUIDAR,
  'cobrar-abono-tenis': TENIS,
  'pasar-porteria': PUERTA,
  'cobrar-pileta': PILETA,
  'preguntar-jev': JEV,
  'transferencia-socio': TRANSFER,
  'no-pasa-puerta': NO_PASA,
  'no-puede-pagar': NO_PAGA,
  'no-puede-reservar': NO_RESERVA,
};

export function scenesFor(lesson) {
  if (!lesson) return [];
  if (lesson.scenes?.length) return lesson.scenes;
  if (BY_ID[lesson.id]) return BY_ID[lesson.id];
  return [{
    shot: lesson.id,
    title: lesson.title,
    text: (lesson.steps || []).join(' '),
  }];
}
