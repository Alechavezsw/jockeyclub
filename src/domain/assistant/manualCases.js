/** Socios de práctica. No están en el padrón. */

export const MANUAL_CAST = [
  { rol: 'Familiar', nombre: 'Ana Pérez', numero: '900201', dni: '30.111.222' },
  { rol: 'Adherente', nombre: 'Luis Pérez', numero: '900202', dni: '40.222.333' },
  { rol: 'Individual', nombre: 'Martín Ruiz', numero: '900310', dni: '27.444.555' },
  { rol: 'Vitalicio', nombre: 'Rosa Gómez', numero: '900088', dni: '12.666.777' },
  { rol: 'AMET', nombre: 'Elena Soto', numero: '900410', dni: '33.555.666' },
];

const ANA = { persona: 'Ana Pérez', numero: '900201', detalle: 'Familiar · DNI 30.111.222 · titular' };
const LUIS = { persona: 'Luis Pérez', numero: '900202', detalle: 'Adherente · DNI 40.222.333 · grupo de Ana' };
const MARTIN = { persona: 'Martín Ruiz', numero: '900310', detalle: 'Individual · DNI 27.444.555' };
const ROSA = { persona: 'Rosa Gómez', numero: '900088', detalle: 'Vitalicio · DNI 12.666.777 · no abona cuota' };
const ELENA = { persona: 'Elena Soto', numero: '900410', detalle: 'AMET · DNI 33.555.666 · vence el 18' };

function scene(base, extra) {
  return { ...base, ...extra };
}

const CASOS = {
  'abrir-dia': scene(ANA, {
    pantalla: 'Inicio',
    cifras: [
      { label: 'Día del ejemplo', value: '12 nov 2026' },
      { label: 'Ana debe', value: '2 cuotas' },
    ],
    pasos: [
      'El ejemplo es el 12 de noviembre. Ana Pérez (900201) debe octubre y noviembre.',
      'En Inicio, la franja dice que el 10 ya pasó: desde el 11 hay mora.',
      'El anillo no suma la portería ni una transferencia que todavía no se imputó.',
    ],
  }),
  'cobrar-socio': scene(ANA, {
    pantalla: 'Cobrar cuota',
    cifras: [
      { label: 'Octubre', value: '$ 77.000' },
      { label: 'Noviembre', value: '$ 77.000' },
      { label: 'Total', value: '$ 154.000' },
      { label: 'Si es débito', value: '$ 140.000' },
    ],
    pasos: [
      'Buscá 900201 o «Pérez». Si aparecen Ana y Luis, elegí el 900201.',
      'Octubre venció el 10: capital $ 70.000 + 10 % = $ 77.000. Noviembre, el día 12, igual.',
      'En efectivo, transferencia, tarjeta o Mercado Pago el recibo es $ 154.000.',
      'Si el medio es débito, no lleva el 10 %: $ 140.000.',
      'Luis (900202) no se cobra: la cuota entra en la cuenta de Ana.',
    ],
  }),
  'anular-cobro': scene(MARTIN, {
    pantalla: 'Anular cobro',
    cifras: [
      { label: 'Recibo', value: 'RC-900310' },
      { label: 'Importe', value: '$ 44.000' },
    ],
    pasos: [
      'El ejemplo: se cargó el noviembre de Martín Ruiz (900310) por $ 44.000 en la ficha de Ana.',
      'Cuotas → Comprobantes → Anular. Motivo: «Se imputó al socio equivocado».',
      'El cobro queda tachado. Después se cobra de nuevo en el 900310.',
    ],
  }),
  'liquidar-mes': scene(ANA, {
    pantalla: 'Liquidar noviembre',
    cifras: [
      { label: 'Familiar', value: '$ 70.000' },
      { label: 'Individual', value: '$ 40.000' },
    ],
    pasos: [
      'Noviembre liquida una cuota del grupo Pérez: la de Ana (900201). Luis no suma otra.',
      'Martín Ruiz (900310) liquida $ 40.000, su tarifa de individual.',
      'Rosa Gómez (900088) queda en cero: es vitalicio.',
    ],
  }),
  'cobrar-abono-tenis': scene(ANA, {
    pantalla: 'Abono tenis',
    cifras: [{ label: 'Abono', value: '$ 12.000' }, { label: 'Recargo', value: '$ 0' }],
    pasos: [
      'Ana (900201) tiene ABONO TENIS. Socios → Tenis → Cobrar abono.',
      'El recibo dice el mes y $ 12.000. No lleva el 10 %, aunque sea el día 12.',
      'Ese cobro no marca la cuota social de noviembre como paga.',
    ],
  }),
  'pasar-porteria': scene(LUIS, {
    pantalla: 'Acceso QR',
    cifras: [
      { label: 'Luis', value: 'Denegado' },
      { label: 'Rosa', value: 'Autorizado' },
    ],
    pasos: [
      'Luis Pérez (900202) apoya el QR. El titular, Ana, debe octubre: ACCESO DENEGADO · DEUDA.',
      'Rosa Gómez (900088) no tiene cuota: ACCESO AUTORIZADO.',
      'Martín (900310), si solo debe noviembre y no es temporada de pileta, sí pasa.',
    ],
  }),
  'cobrar-pileta': scene(MARTIN, {
    pantalla: 'Entrada pileta',
    cifras: [
      { label: 'Socio', value: 'Martín' },
      { label: 'Invitada', value: 'Sofía Ruiz' },
    ],
    pasos: [
      'Martín Ruiz (900310) está al día. Entrá su número en Entrada pileta.',
      'Lleva a Sofía Ruiz. El invitado es el cupo de pileta, aparte del pase de la sede.',
      'Si fuera el 12 de diciembre y Martín no pagó la cuota, no entra hasta regularizar.',
    ],
  }),
  'preguntar-jev': scene(LUIS, {
    pantalla: 'IA Connect',
    cifras: [{ label: 'Pregunta', value: '900202' }],
    pasos: [
      'Escribí: «¿por qué el 900202 no entra?».',
      'La respuesta tiene que nombrar a Luis Pérez y decir que la cuenta es la de Ana (900201).',
      '«Llevame a la ficha de Ana» abre el 900201. El cobro lo confirmás vos.',
    ],
  }),
  'transferencia-socio': scene(ANA, {
    pantalla: 'Transferencia',
    cifras: [
      { label: 'Aviso', value: '$ 77.000' },
      { label: 'Referencia', value: 'TR-88421' },
    ],
    pasos: [
      'Ana manda el comprobante TR-88421 por $ 77.000: el octubre con el 10 %.',
      'Primero se mira el banco. El mensaje no cobra solo.',
      'Ficha 900201 → Cobrar → Transferencia, con el archivo. El recibo le vuelve a Ana.',
    ],
  }),
  'no-pasa-puerta': scene(LUIS, {
    pantalla: 'Cartel de la puerta',
    cifras: [{ label: 'Motivo', value: 'Deuda' }],
    pasos: [
      'El cartel de Luis (900202) dice DEUDA, no un error del lector.',
      'Se cobra el octubre de Ana (900201), $ 77.000 si ya es después del 10.',
      'Recién ahí el mismo QR de Luis pasa a AUTORIZADO.',
    ],
  }),
  'credencial-qr': scene(ANA, {
    pantalla: 'Credencial',
    cifras: [{ label: 'Código', value: 'JCSJ-900201' }],
    pasos: [
      'La tarjeta de Ana muestra el QR y el código JCSJ-900201.',
      'Si el lector no toma el QR, en Acceso QR se escribe 900201 o el DNI 30.111.222.',
      'Una foto del QR mandada por WhatsApp también abre: por eso el aviso amarillo si entra dos veces.',
    ],
  }),
  'no-puede-pagar': scene(LUIS, {
    pantalla: 'Mi cuenta',
    cifras: [{ label: 'Luis', value: 'Sin botón' }, { label: 'Rosa', value: 'Sin botón' }],
    pasos: [
      'Luis (900202) es adherente: Mi cuenta no le muestra Pagar. Paga Ana.',
      'Rosa (900088) es vitalicio: tampoco tiene botón, y no hay que inventarle una deuda.',
      'Martín (900310) sí ve el botón. En noviembre vencido, Mercado Pago cobra capital + 10 %.',
    ],
  }),
  'no-puede-reservar': scene(LUIS, {
    pantalla: 'Reservar',
    cifras: [{ label: 'Turno', value: 'Sáb 10:00' }],
    pasos: [
      'Luis quiere la cancha 2 el sábado a las 10. El cartel dice que reserva el titular.',
      'La reserva la carga Ana (900201). El precio de ejemplo no es la tarifa del club.',
      'Si Ana ya tiene una reserva en esa cancha, no se carga otra encima.',
    ],
  }),
  'no-veo-pantalla': scene(MARTIN, {
    pantalla: 'Menú de caja',
    cifras: [{ label: 'Perfil', value: 'Caja' }],
    pasos: [
      'Con el perfil Caja no aparece Contabilidad. No está rota: el perfil no la abre.',
      'Cuotas, para ese perfil, se llama Saldos.',
      'Liquidar noviembre lo hace el contador o el superadmin, no la caja.',
    ],
  }),
  'numeros-no-cierran': scene(ANA, {
    pantalla: 'Saldos',
    cifras: [{ label: 'Ficha', value: '$ 140.000' }],
    pasos: [
      'La ficha de Ana dice $ 140.000 de capital: octubre y noviembre, sin el 10 %.',
      'El recibo, si se cobra el día 12, es $ 154.000. El 10 % no está metido en el saldo.',
      'Un Excel de LILA con otra fecha no se iguala a mano con esa ficha.',
    ],
  }),
  'portal-no-entra': scene(ANA, {
    pantalla: 'Ingreso del socio',
    cifras: [{ label: 'Mail', value: 'ana@ejemplo.test' }],
    pasos: [
      'Ana entra con ana@ejemplo.test, el mail de la ficha 900201. Es un mail de práctica.',
      'Si olvidó la clave, el pedido llega a Usuarios y altas. Por esa pantalla no se entrega la clave.',
      'Si entra y no ve su ficha, el usuario no está pegado al 900201.',
    ],
  }),
  'mora-que-pasa': scene(ANA, {
    pantalla: 'Mora',
    cifras: [{ label: 'Desde', value: 'Día 11' }, { label: 'Recibo', value: '$ 77.000' }],
    pasos: [
      'El 10 de noviembre Ana paga $ 70.000 y el recibo dice sin intereses.',
      'El 12, el mismo mes es $ 77.000. El 10 % se suma al cobrar, no al liquidar.',
      'Mora no es suspensión. Suspender a Ana pide un motivo y queda en la ficha.',
    ],
  }),
  'alta-baja-socio': scene(ANA, {
    pantalla: 'Alta',
    cifras: [{ label: 'Pedido', value: 'Clara Díaz' }, { label: 'Número', value: '900450' }],
    pasos: [
      'Clara Díaz pide el alta. Queda pendiente hasta que Secretaría la aprueba y sale el 900450.',
      'Si Ana pide la baja, el mes en curso se cobra y deja de facturar el 1 del mes siguiente.',
      'Sacar a Luis del grupo no es una baja: sigue activo, como individual.',
    ],
  }),
  invitados: scene(ANA, {
    pantalla: 'Pase del día',
    cifras: [{ label: 'Invitado', value: 'Pedro Díaz' }, { label: 'Cupo', value: '1 de 3' }],
    pasos: [
      'Ana (900201) genera un pase a nombre de Pedro Díaz. Vale solo ese día.',
      'Si Ana debe un mes anterior, Pedro no entra: el cartel dice anfitrión con deuda.',
      'Ese pase no es el invitado de pileta. El de pileta se cobra en la caja de pileta.',
    ],
  }),
  glosario: scene(ANA, {
    pantalla: 'Palabras del mostrador',
    cifras: [{ label: 'Titular', value: '900201' }, { label: 'Adherente', value: '900202' }],
    pasos: [
      'Titular: Ana. Adherente: Luis. La cuota y el alquiler van a Ana.',
      'Capital es la cuota ($ 70.000 familiar, $ 40.000 individual). El 10 % es otra línea.',
      'RC- es el recibo. 900201 no existe en el padrón: es el ejemplo de este manual.',
    ],
  }),
  roles: scene(ROSA, {
    pantalla: 'Quién liquida',
    cifras: [{ label: 'Liquida', value: 'Contador' }, { label: 'No liquida', value: 'Caja' }],
    pasos: [
      'Caja cobra el mostrador de Ana. No liquida el mes.',
      'Pileta y portería tampoco liquidan.',
      'El contador y el superadmin liquidan noviembre.',
    ],
  }),
  inicio: scene(ANA, {
    pantalla: 'Inicio',
    cifras: [{ label: 'Para mirar', value: '900201' }],
    pasos: [
      'Inicio muestra el día, no la ficha. Para Ana hay que abrir Socios y buscar 900201.',
      'La agenda de la semana está en el mismo tablero.',
    ],
  }),
  socios: scene(ANA, {
    pantalla: 'Padrón',
    cifras: [{ label: 'Búsqueda', value: 'Pérez' }],
    pasos: [
      'En Socios, «Pérez» trae a Ana (900201) y a Luis (900202). Se abre el número, no el primero de la lista.',
      'Rosa (900088) se busca por el número o por Gómez.',
    ],
  }),
  cuotas: scene(ANA, {
    pantalla: 'Cuotas',
    cifras: [{ label: 'Ana', value: '$ 140.000' }, { label: 'Martín', value: '$ 40.000' }],
    pasos: [
      'Cuotas lista el capital abierto. Ana tiene dos meses a $ 70.000. Martín, uno a $ 40.000.',
      'El 10 % no está en esa columna: aparece cuando se cobra, si el mes ya venció.',
    ],
  }),
  'reglas-cuota': scene(ANA, {
    pantalla: 'La regla, con nombres',
    cifras: [
      { label: 'Familiar', value: '$ 70.000' },
      { label: 'Individual', value: '$ 40.000' },
      { label: 'Día 12', value: '+ 10 %' },
    ],
    pasos: [
      'Ana, familiar: $ 70.000 por mes. Martín, individual: $ 40.000.',
      'Paga el 10 o antes: sin el 10 %. Desde el 11, el recibo suma el 10 %.',
      'Rosa, vitalicio, no entra en esa cuenta. El abono de tenis de Ana son $ 12.000 aparte.',
    ],
  }),
  reservas: scene(ANA, {
    pantalla: 'Reserva de salón',
    cifras: [{ label: 'Precio de ejemplo', value: '$ 80.000' }, { label: 'Seña', value: '$ 40.000' }],
    pasos: [
      'Ana reserva un salón. En el ejemplo el precio es $ 80.000: no es la tarifa, es para ver la cuenta.',
      'La seña es el 50 %: $ 40.000. El resto queda en la cuenta de Ana.',
      'Esa plata no es cuota y no lleva el 10 % de mora.',
    ],
  }),
  ingresos: scene(LUIS, {
    pantalla: 'Libro de ingresos',
    cifras: [{ label: 'Lectura', value: '900202' }],
    pasos: [
      'La lectura de Luis queda en Ingresos con el motivo que mostró el cartel.',
      'Ahí se ve quién pasó la credencial, no se cobra.',
    ],
  }),
  'acceso-qr': scene(ROSA, {
    pantalla: 'Molinete',
    cifras: [{ label: '900088', value: 'Pasa' }],
    pasos: [
      'Rosa (900088) pasa. No se le pide una cuota que no tiene.',
      'El cartel se cierra con Cerrar, o lo reemplaza la credencial siguiente.',
    ],
  }),
  'entrada-pileta': scene(MARTIN, {
    pantalla: 'Entrada pileta',
    cifras: [{ label: '900310', value: 'Habilitar' }],
    pasos: [
      'Se escribe 900310. Si está al día y tiene apto, se habilita.',
      'El canon del invitado se cobra ahí, no en la cuota.',
    ],
  }),
  pileta: scene(MARTIN, {
    pantalla: 'Pileta',
    cifras: [{ label: 'Temporada', value: 'Dic–mar' }],
    pasos: [
      'Si solo debe el mes en curso, Martín puede entrar hasta el vencimiento. Después debe regularizar y volver a presentar la credencial.',
      'Del 1 de diciembre al 31 de marzo, desde el día 11 sin la cuota no entra ni a pileta ni a la sede.',
    ],
  }),
  disciplinas: scene(LUIS, {
    pantalla: 'Disciplina',
    cifras: [{ label: 'Alumno', value: 'Luis Pérez' }],
    pasos: [
      'Luis (900202) figura en la lista. La cuota de la disciplina no se mezcla con la de Ana.',
    ],
  }),
  fiestas: scene(ANA, {
    pantalla: 'Fiesta',
    cifras: [{ label: 'Anotada', value: 'Ana Pérez' }],
    pasos: [
      'La anotación de ejemplo es Ana (900201) más Luis. El cupo se lee en la misma pantalla.',
    ],
  }),
  concesiones: scene(ANA, {
    pantalla: 'Concesión',
    cifras: [{ label: 'Local', value: 'Buffet Norte' }],
    pasos: [
      'Buffet Norte es un nombre de práctica. El canon del mes se mira en Concesiones, no en la ficha de un socio.',
    ],
  }),
  contabilidad: scene(ANA, {
    pantalla: 'Contabilidad',
    cifras: [{ label: 'Cuenta', value: '900201' }],
    pasos: [
      'El cobro de Ana entra en la cuenta del titular y en el libro. No se reescribe el saldo a mano.',
    ],
  }),
  reportes: scene(ANA, {
    pantalla: 'Reporte',
    cifras: [{ label: 'Corte', value: '12 nov' }],
    pasos: [
      'Un reporte del 12 de noviembre no se compara con la ficha de Ana de otro día.',
    ],
  }),
  diario: scene(ANA, {
    pantalla: 'Libro diario',
    cifras: [{ label: 'Asiento', value: 'RC-900201' }],
    pasos: [
      'El recibo de Ana deja una línea. Si se anula, queda el contraasiento, no se borra la línea.',
    ],
  }),
  mayor: scene(ANA, {
    pantalla: 'Mayor',
    cifras: [{ label: 'Socio', value: '900201' }],
    pasos: [
      'En el mayor, 900201 junta sus cuotas. El 10 % aparece en el cobro, no en la liquidación.',
    ],
  }),
  asiento: scene(MARTIN, {
    pantalla: 'Asiento',
    cifras: [{ label: 'Detalle', value: 'Ajuste 900310' }],
    pasos: [
      'Un asiento de práctica: «Ajuste de caja, no es cuota de Martín Ruiz».',
      'No se usa un asiento para cobrarle la cuota: eso es la ficha.',
    ],
  }),
  caja: scene(ANA, {
    pantalla: 'Caja del día',
    cifras: [{ label: 'Efectivo', value: '$ 77.000' }],
    pasos: [
      'El octubre de Ana en efectivo, $ 77.000, entra en la caja del día.',
      'Una transferencia no entra ahí hasta que el banco la acreditó y se cargó en la ficha.',
    ],
  }),
  gastos: scene(ANA, {
    pantalla: 'Gasto',
    cifras: [{ label: 'Proveedor', value: 'Limpieza Sur' }],
    pasos: [
      'Limpieza Sur es un proveedor de práctica. El gasto no se carga en la ficha 900201.',
    ],
  }),
  'libre-deuda': scene(ROSA, {
    pantalla: 'Libre deuda',
    cifras: [{ label: '900088', value: 'Sin cuota' }],
    pasos: [
      'Rosa no tiene cuota social. El libre deuda no le inventa un saldo en cero de meses que no debe.',
    ],
  }),
  descuentos: scene(ANA, {
    pantalla: 'Descuento',
    cifras: [{ label: 'Mostrador', value: '$ 2.000' }],
    pasos: [
      'En el ejemplo se descuentan $ 2.000 del cobro de Ana. El capital sigue $ 70.000 y el 10 % se calcula igual.',
      'El descuento baja la plata que entra y queda escrito en el recibo.',
    ],
  }),
  galicia: scene(MARTIN, {
    pantalla: 'Débito',
    cifras: [{ label: '900310', value: '$ 40.000' }],
    pasos: [
      'El débito de Martín cobra el capital, $ 40.000. Aunque sea el día 12, no suma el 10 %.',
    ],
  }),
  prisma: scene(ANA, {
    pantalla: 'Tarjeta',
    cifras: [{ label: '900201', value: '$ 77.000' }],
    pasos: [
      'La tarjeta de Ana por el octubre vencido es $ 77.000: el 10 % sí entra, porque no es débito.',
    ],
  }),
  novedades: scene(ANA, {
    pantalla: 'Novedad',
    cifras: [{ label: 'Título', value: 'Pileta' }],
    pasos: [
      'Una novedad de práctica: «La pileta abre el sábado». La ven Ana y el resto del padrón.',
    ],
  }),
  encuestas: scene(LUIS, {
    pantalla: 'Encuesta',
    cifras: [{ label: 'Responde', value: 'Luis' }],
    pasos: [
      'Luis puede responder. La encuesta no cobra ni cambia su grupo.',
    ],
  }),
  alertas: scene(ANA, {
    pantalla: 'Zonda',
    cifras: [{ label: 'Aire libre', value: 'Suspendido' }],
    pasos: [
      'Con Zonda, la reserva al aire libre de Ana se suspende. El salón cubierto sigue.',
    ],
  }),
  reclamos: scene(MARTIN, {
    pantalla: 'Reclamo',
    cifras: [{ label: 'De', value: '900310' }],
    pasos: [
      'Martín reclama un cobro. El reclamo no anula el recibo: la anulación es otro paso, en Tesorería.',
    ],
  }),
  mensajeria: scene(ANA, {
    pantalla: 'Mensaje',
    cifras: [{ label: 'Para', value: '900201' }],
    pasos: [
      'El comprobante de Ana le llega una sola vez. El mismo recibo no se reenvía.',
    ],
  }),
  personal: scene(ANA, {
    pantalla: 'Personal',
    cifras: [{ label: 'Legajo', value: 'De práctica' }],
    pasos: [
      'Un legajo de práctica no se mezcla con el padrón 900201.',
    ],
  }),
  profesores: scene(LUIS, {
    pantalla: 'Profesor',
    cifras: [{ label: 'Alumno', value: '900202' }],
    pasos: [
      'El profesor ve a Luis en la lista. No le cobra la cuota a Ana.',
    ],
  }),
  usuarios: scene(ANA, {
    pantalla: 'Usuario',
    cifras: [{ label: 'Mail', value: 'ana@ejemplo.test' }],
    pasos: [
      'El usuario de práctica se pega al 900201. Sin ese número, Ana entra y no ve su ficha.',
    ],
  }),
  configuracion: scene(ANA, {
    pantalla: 'Configuración',
    cifras: [{ label: 'Familiar', value: '$ 70.000' }],
    pasos: [
      'La tarifa que ve el cobro de Ana sale de acá. No se cambia para un solo recibo.',
    ],
  }),
  'mercado-pago': scene(MARTIN, {
    pantalla: 'Mercado Pago',
    cifras: [{ label: '900310', value: '$ 44.000' }],
    pasos: [
      'Martín, el día 12, paga noviembre por Mercado Pago: $ 40.000 + 10 % = $ 44.000.',
      'Rosa no tiene el botón. Luis tampoco: paga el titular.',
    ],
  }),
  migracion: scene(ANA, {
    pantalla: 'Corte LILA',
    cifras: [{ label: 'Corte', value: '3 nov 2026' }],
    pasos: [
      'Lo de Ana anterior al 3 de noviembre se lee en el archivo. El saldo para cobrar es el de la ficha de hoy.',
    ],
  }),
  'portal-socio': scene(ANA, {
    pantalla: 'Mi cuenta',
    cifras: [{ label: 'Ana', value: '$ 154.000' }],
    pasos: [
      'Ana entra a Mi cuenta y ve octubre y noviembre. Pagar ahora cobra los dos con el 10 % si ya es 12.',
      'Luis ve su inicio y no ve Pagar.',
    ],
  }),
  asistencia: scene(LUIS, {
    pantalla: 'Asistencia',
    cifras: [{ label: 'Presente', value: '900202' }],
    pasos: [
      'El profesor marca presente a Luis. El sistema avisa si Ana está al día.',
      'El profesor no cobra.',
    ],
  }),
  'socios-app': scene(ANA, {
    pantalla: 'Socios con app',
    cifras: [{ label: 'Ana', value: 'Con app' }, { label: 'Luis', value: 'Sin app' }],
    pasos: ['Ana (900201) tiene usuario. Luis (900202) todavía no.'],
  }),
  'buscar-socio': scene(ANA, {
    pantalla: 'Buscar socio',
    cifras: [{ label: 'Ana', value: '900201' }],
    pasos: [
      'Socios → Buscar. Con «Pérez» o 900201 aparece Ana. La lista no se abre sola.',
      'Abrir ficha entra a la ficha de Ana (900201). Desde ahí se cobra.',
    ],
  }),
  amet: scene(ELENA, {
    pantalla: 'Padrón AMET',
    cifras: [{ label: 'Vence', value: 'Día 18' }, { label: 'Recargo', value: '$ 0' }],
    pasos: ['Elena Soto (900410) vence el 18. El descuento de la categoría es tarifa, no es el 10 %.'],
  }),
  estadisticas: scene(ANA, {
    pantalla: 'Estadísticas',
    cifras: [{ label: 'Ejemplo', value: 'Familiares' }],
    pasos: ['El tablero cuenta categorías. No es el saldo de Ana.'],
  }),
  'bajas-licencias': scene(ANA, {
    pantalla: 'Bajas y licencias',
    cifras: [{ label: 'Lista', value: 'PDF y Excel' }],
    pasos: ['Socios → Bajas y licencias. Dar de baja busca al socio y lo anota con el motivo. PDF y Excel bajan las dos listas.'],
  }),
  suscripciones: scene(MARTIN, {
    pantalla: 'Suscripción',
    cifras: [{ label: 'Cada mes', value: '$ 40.000' }],
    pasos: ['Martín (900310) adherido: el débito del mes es el capital, sin el 10 %.'],
  }),
  'grupo-familiar': scene(ANA, {
    pantalla: 'Grupo Pérez',
    cifras: [{ label: 'Titular', value: '900201' }, { label: 'Integrante', value: '900202' }],
    pasos: ['La cuota del grupo se cobra una sola vez, en Ana. Luis tiene su propia tarjeta.'],
  }),
  'adelanto-cuota': scene(ANA, {
    pantalla: 'Adelanto',
    cifras: [{ label: 'Diciembre', value: '$ 70.000' }, { label: 'Recargo', value: '$ 0' }],
    pasos: ['Si Ana está al día, puede adelantar hasta 6 meses. No es deuda y no lleva el 10 %. No se saltea un mes.'],
  }),
  boleto: scene(ANA, {
    pantalla: 'Boleto',
    cifras: [{ label: 'Para', value: '900201' }],
    pasos: ['El boleto sale si está prendido en Configuración. No cobra solo.'],
  }),
  solicitudes: scene(ANA, {
    pantalla: 'Solicitud',
    cifras: [{ label: 'Clara Díaz', value: 'Pendiente' }],
    pasos: ['Clara pide el alta. Secretaría aprueba y recién ahí existe el número.'],
  }),
  'ingresos-porteria': scene(ANA, {
    pantalla: 'Portería',
    cifras: [{ label: 'Estacionamiento', value: 'Efectivo' }],
    pasos: ['Un auto que no es cuota se carga en Ingresos portería. No va a la ficha de Ana.'],
  }),
  'libro-portero': scene(LUIS, {
    pantalla: 'Libro del portero',
    cifras: [{ label: 'Lecturas', value: 'Del turno' }],
    pasos: ['Ahí se ve qué pasó cada portero. No reemplaza el cartel del molinete.'],
  }),
  colonia: scene(ANA, {
    pantalla: 'Colonia',
    cifras: [{ label: 'Alumno', value: 'Tomás Pérez' }, { label: 'Cuota socio', value: '$ 150.000' }],
    pasos: ['Tomás es hijo de Ana. La cuota de colonia no es la cuota social.'],
  }),
  'colonia-cobro': scene(ANA, {
    pantalla: 'Cobrar colonia',
    cifras: [{ label: 'Noviembre', value: '$ 150.000' }, { label: 'Desde diciembre', value: '+ 15 %' }],
    pasos: ['En noviembre la cuota de Tomás no lleva 15 %. Desde diciembre, el 10 no lleva interés y desde el 11 se suma al cobrar.'],
  }),
  'colonia-hermanos': scene(ANA, {
    pantalla: 'Hermanos',
    cifras: [{ label: '2 hermanos', value: '$ 280.000' }, { label: '4.º', value: 'Solo inscripción' }],
    pasos: ['La promo es de temporada, no de un mes. El cuarto hermano paga solo la inscripción de $ 50.000.'],
  }),
  'editar-ficha': scene(ANA, {
    pantalla: 'Editar ficha',
    cifras: [{ label: 'Mail', value: 'ana@ejemplo.test' }],
    pasos: ['El mail de Ana se cambia en Editar. Es el que usa para entrar al portal.'],
  }),
  documentos: scene(ANA, {
    pantalla: 'Documentos',
    cifras: [{ label: 'Ficha', value: '900201' }],
    pasos: ['El archivo de Ana queda en Documentos de su ficha, no en el escritorio.'],
  }),
  'tarjeta-ficha': scene(LUIS, {
    pantalla: 'Tarjeta',
    cifras: [{ label: 'Número', value: '900202' }],
    pasos: ['Luis tiene su tarjeta con su número. No se usa la de Ana.'],
  }),
  movimientos: scene(ANA, {
    pantalla: 'Movimientos',
    cifras: [{ label: 'Recibo', value: 'RC-900201' }],
    pasos: ['Ahí está cada cobro de Ana. Anular se hace desde esa lista, con motivo.'],
  }),
  'entradas-ficha': scene(LUIS, {
    pantalla: 'Entradas',
    cifras: [{ label: 'Última', value: 'Denegada' }],
    pasos: ['La ficha de Luis muestra que no entró porque Ana debe octubre.'],
  }),
  trazabilidad: scene(ANA, {
    pantalla: 'Trazabilidad',
    cifras: [{ label: 'Acción', value: 'Suspensión' }],
    pasos: ['Si se suspende a Ana, el motivo queda escrito. No se borra.'],
  }),
  balance: scene(ANA, {
    pantalla: 'Balance',
    cifras: [{ label: 'Corte', value: '12 nov' }],
    pasos: ['El balance es del club a una fecha. No es el saldo de la ficha 900201.'],
  }),
  resultados: scene(ANA, {
    pantalla: 'Resultados',
    cifras: [{ label: 'Mes', value: 'Noviembre' }],
    pasos: ['Ingresos y gastos del mes. La cuota de Ana entra cuando se cobró, no cuando se liquidó.'],
  }),
  'cierre-mes': scene(ANA, {
    pantalla: 'Cierre',
    cifras: [{ label: 'Pendiente', value: 'TR-88421' }],
    pasos: ['Antes de cerrar se imputa lo que sigue sin socio. El aviso de Ana no puede quedar colgado.'],
  }),
  proveedores: scene(ANA, {
    pantalla: 'Proveedor',
    cifras: [{ label: 'Limpieza Sur', value: 'Deuda del club' }],
    pasos: ['Limpieza Sur es de práctica. Su saldo no se carga en un socio.'],
  }),
  'ordenes-pago': scene(ANA, {
    pantalla: 'Orden de pago',
    cifras: [{ label: 'A', value: 'Limpieza Sur' }],
    pasos: ['La orden paga al proveedor. No es un recibo de cuota.'],
  }),
  'otros-ingresos': scene(ANA, {
    pantalla: 'Otro ingreso',
    cifras: [{ label: 'Estacionamiento', value: 'Efectivo' }],
    pasos: ['Entra a caja o a Mercado Pago según el medio. No suma al anillo de cuotas.'],
  }),
  'sin-identificar': scene(ANA, {
    pantalla: 'Sin identificar',
    cifras: [{ label: 'Importe', value: '$ 77.000' }],
    pasos: ['Llegó una transferencia sin número. Cuando se reconoce a Ana, se imputa al 900201.'],
  }),
  retenciones: scene(ANA, {
    pantalla: 'Retención',
    cifras: [{ label: 'Sobre', value: 'Orden a Limpieza Sur' }],
    pasos: ['La retención es del pago al proveedor. Entra en Impuestos del mes.'],
  }),
  siap: scene(ANA, {
    pantalla: 'SIAP',
    cifras: [{ label: 'Mes', value: 'Noviembre' }],
    pasos: ['Es el informe impositivo. No modifica la ficha de Ana.'],
  }),
  impuestos: scene(ANA, {
    pantalla: 'Impuestos',
    cifras: [{ label: 'Cuotas', value: 'No se facturan' }],
    pasos: ['IVA e IIBB salen de gastos, otros ingresos y retenciones. La cuota de Ana no se factura.'],
  }),
  'plan-cuentas': scene(ANA, {
    pantalla: 'Plan de cuentas',
    cifras: [{ label: 'Cuota social', value: 'Cuenta de ingreso' }],
    pasos: ['El plan es el catálogo. El cobro de Ana usa esas cuentas: no se inventa una por socio.'],
  }),
  bonificaciones: scene(ANA, {
    pantalla: 'Bonificación',
    cifras: [{ label: 'Ana', value: 'Sin bonificación' }],
    pasos: ['Si Ana tuviera una bonificación, bajaría la cuota de este mes. El 10 % se calcula sobre lo que corresponde.'],
  }),
  'gastos-fijos': scene(ANA, {
    pantalla: 'Gasto fijo',
    cifras: [{ label: 'Luz', value: 'Todos los meses' }],
    pasos: ['El fijo se genera solo. No se vuelve a cargar como gasto suelto.'],
  }),
  'debitos-padron': scene(MARTIN, {
    pantalla: 'Padrón de débitos',
    cifras: [{ label: '900310', value: 'Activo' }],
    pasos: ['Martín está adherido. El mes en curso se descuenta por el capital.'],
  }),
  creditos: scene(ANA, {
    pantalla: 'Saldo a favor',
    cifras: [{ label: 'Ana', value: '$ 2.000' }],
    pasos: ['Si sobró plata, queda a favor de Ana y se descuenta en el próximo cobro. No se vuelve a usar dos veces.'],
  }),
  intereses: scene(ANA, {
    pantalla: 'Intereses',
    cifras: [{ label: 'Cuota', value: 'El 10 % al cobrar' }],
    pasos: ['El 10 % de la cuota no se genera en esta pantalla: se suma al cobrar, desde el día 11.'],
  }),
  'saldos-tesoreria': scene(ANA, {
    pantalla: 'Saldos de tesorería',
    cifras: [{ label: 'Caja', value: 'Efectivo del día' }, { label: 'Socios', value: 'Deuda viva' }],
    pasos: ['Mezcla la caja, lo que deben los socios y lo que el club debe. El detalle de Ana sigue en su ficha.'],
  }),
  informes: scene(ANA, {
    pantalla: 'Informes',
    cifras: [{ label: 'Corte', value: '12 nov 2026' }],
    pasos: ['Cada informe dice su fecha. No se compara con la ficha de otro día.'],
  }),
  'config-reservas': scene(ANA, {
    pantalla: 'Reglas de reserva',
    cifras: [{ label: 'Seña', value: '50 %' }],
    pasos: ['La seña es la mitad del precio. No se cambia para un solo salón.'],
  }),
  'config-colonia': scene(ANA, {
    pantalla: 'Tarifas de colonia',
    cifras: [{ label: 'Socio', value: '$ 150.000' }, { label: 'No socio', value: '$ 180.000' }],
    pasos: ['La temporada de socio es $ 390.000. Esas tarifas no se tocan para un solo alumno.'],
  }),
  'config-pileta': scene(MARTIN, {
    pantalla: 'Reglas de pileta',
    cifras: [{ label: 'Invitados', value: '3 por día' }, { label: 'Temporada', value: 'Dic–mar' }],
    pasos: ['El tope y el canon se cambian acá. Desde el 11 de diciembre, sin la cuota del mes no entra.'],
  }),
  'reservar-cancha': scene(ANA, {
    pantalla: 'Reservar cancha',
    cifras: [{ label: 'Titular', value: '900201' }, { label: 'Sábado', value: '10:00' }],
    pasos: ['Ana reserva desde el portal. Luis no puede: la reserva la hace el titular.'],
  }),
  'colonia-inscripciones': scene(ANA, {
    pantalla: 'Inscripciones de colonia',
    cifras: [{ label: 'Inscripciones', value: '0' }, { label: 'Mes a mes', value: '$ 150.000' }],
    pasos: ['Inscripciones está en 0. El plan socio mes a mes es $ 150.000 más inscripción $ 50.000.'],
  }),
  'colonia-alumnos': scene(ANA, {
    pantalla: 'Alumnos de colonia',
    cifras: [{ label: 'Inscriptos', value: '0' }],
    pasos: ['Alumnos dice que no hay inscriptos en esta temporada.'],
  }),
  'colonia-asistencia': scene(ANA, {
    pantalla: 'Asistencia de colonia',
    cifras: [{ label: 'En lista', value: '0' }, { label: 'Día', value: '28/11/2026' }],
    pasos: ['Asistencia de colonia, 28/11/2026: todavía no hay inscriptos para pasar lista.'],
  }),
  'colonia-grupos': scene(ANA, {
    pantalla: 'Grupos de colonia',
    cifras: [{ label: 'Grupos', value: '0' }],
    pasos: ['Grupos dice que no hay inscriptos para agrupar por edad.'],
  }),
  'colonia-actividades': scene(ANA, {
    pantalla: 'Actividades de colonia',
    cifras: [{ label: 'Tipo', value: 'natación' }],
    pasos: ['Actividades arranca en natación y no tiene ninguna cargada.'],
  }),
  'colonia-reportes': scene(ANA, {
    pantalla: 'Reportes de colonia',
    cifras: [{ label: 'Falta cobrar', value: '$ 0' }],
    pasos: ['Reportes de la mañana: falta cobrar $ 0 e inscriptos 0.'],
  }),
  'colonia-resumen': scene(ANA, {
    pantalla: 'Resumen de colonia',
    cifras: [{ label: 'Datos', value: 'sin cargar' }],
    pasos: ['Resumen dice que no hay datos cargados o que la migración está pendiente.'],
  }),
  'balance-resumido': scene(ANA, {
    pantalla: 'Balance resumido',
    cifras: [{ label: 'Ingresos netos', value: '$ 647.809.000' }, { label: 'Asientos', value: '497' }],
    pasos: ['Resumido es todo el libro: 497 asientos, ingresos netos $ 647.809.000.'],
  }),
  'balance-ctacte': scene(ANA, {
    pantalla: 'Cuenta corriente del mes',
    cifras: [{ label: 'Liquidación', value: '$ 70.000' }, { label: 'Recargos', value: '$ 7.000' }],
    pasos: ['Cta. cte. de noviembre: Alejandro, liquidación $ 70.000 y recargo $ 7.000, en mora.'],
  }),
  'balance-patrimonial': scene(ANA, {
    pantalla: 'Balance patrimonial',
    cifras: [{ label: 'Caja General', value: '$ 66.267.262,33' }],
    pasos: ['Patrimonial sale del Libro Diario. Caja General $ 66.267.262,33 y Banco Macro $ 653.552.116,14.'],
  }),
  'informes-graficos': scene(ANA, {
    pantalla: 'Reportes y gráficos',
    cifras: [{ label: 'Superávit', value: '$ 647.659.000' }],
    pasos: ['Reportes y gráficos: superávit $ 647.659.000, casi todo en cuotas sociales.'],
  }),
  'saldos-familia': scene(ANA, {
    pantalla: 'Saldos de grupo familiar',
    cifras: [{ label: 'Deudor', value: '$ 140.000' }],
    pasos: ['Un grupo con saldo: Familia Chávez, $ 140.000, 2 meses.'],
  }),
  'descuentos-extras': scene(ANA, {
    pantalla: 'Descuentos extras',
    cifras: [{ label: 'Reglas', value: '0' }],
    pasos: ['Descuentos extras no cargó el histórico y la lista está vacía.'],
  }),
  'cuotas-cc': scene(ANA, {
    pantalla: 'Cuentas corrientes detalladas',
    cifras: [{ label: 'Socios', value: '7.488' }, { label: 'Corte', value: '3 nov 2026' }],
    pasos: ['CC detalladas: corte del 3 de noviembre, 32.232 movimientos y 7.488 socios.'],
  }),
  'cuotas-meses': scene(ANA, {
    pantalla: 'Deudas mes a mes',
    cifras: [{ label: 'Total', value: '$ 154.000' }],
    pasos: ['Deudas mes a mes: Alejandro, capital $ 140.000, intereses $ 14.000, 2 meses.'],
  }),
  'cuotas-contables': scene(ANA, {
    pantalla: 'Cuentas contables de cuotas',
    cifras: [{ label: 'Pendiente', value: '$ 140.000' }],
    pasos: ['Cuentas contables: socio familiar con 1 socio y $ 140.000 pendientes.'],
  }),
  'cuotas-creditos': scene(ANA, {
    pantalla: 'Créditos comprados',
    cifras: [{ label: 'Compras', value: '0' }],
    pasos: ['Créditos comprados está en cero. El export de septiembre no tiene compras.'],
  }),
  'cuotas-importar': scene(ANA, {
    pantalla: 'Importar cobranzas',
    cifras: [{ label: 'Mes', value: 'Noviembre 2026' }],
    pasos: ['Importar cobranzas: Excel manual, noviembre 2026, deuda más antigua primero.'],
  }),
  'config-avisos': scene(ANA, {
    pantalla: 'Avisos de la cuota',
    cifras: [{ label: 'Día 10', value: 'sin recargo' }, { label: 'Día 11', value: 'en mora' }],
    pasos: ['El aviso del día 10 dice que vence sin recargo si se abona hoy. El del 11 avisa la mora.'],
  }),
  'config-pos': scene(ANA, {
    pantalla: 'Planes con tarjetas',
    cifras: [{ label: 'Visa 3', value: 'Activo' }],
    pasos: ['Planes activos: Visa contado, Visa 3, DATA 3 y Mastercard. El POS solo registra el cobro.'],
  }),
};

const VISTA = {
  'abrir-dia': 'inicio',
  'cobrar-socio': 'cobro',
  'anular-cobro': 'anular',
  'liquidar-mes': 'liquidar',
  'cobrar-abono-tenis': 'tenis',
  'pasar-porteria': 'puerta-no',
  'cobrar-pileta': 'pileta',
  'preguntar-jev': 'chat',
  'transferencia-socio': 'transferencia',
  'no-pasa-puerta': 'puerta-no',
  'credencial-qr': 'credencial',
  'no-puede-pagar': 'cuenta-sin',
  'no-puede-reservar': 'reserva-no',
  'no-veo-pantalla': 'menu',
  'numeros-no-cierran': 'saldos',
  'portal-no-entra': 'login',
  'mora-que-pasa': 'mora',
  'alta-baja-socio': 'alta',
  invitados: 'pase',
  glosario: 'buscar',
  roles: 'menu',
  inicio: 'inicio',
  socios: 'buscar',
  cuotas: 'cuotas',
  'reglas-cuota': 'mora',
  reservas: 'reserva',
  ingresos: 'libro',
  'acceso-qr': 'puerta-si',
  'entrada-pileta': 'pileta',
  pileta: 'pileta',
  disciplinas: 'lista',
  fiestas: 'lista',
  concesiones: 'lista',
  contabilidad: 'libro',
  reportes: 'saldos',
  diario: 'libro',
  mayor: 'libro',
  asiento: 'libro',
  caja: 'caja',
  gastos: 'lista',
  'libre-deuda': 'cuenta-sin',
  descuentos: 'cobro',
  galicia: 'debito',
  prisma: 'cobro',
  novedades: 'lista',
  encuestas: 'lista',
  alertas: 'alerta',
  reclamos: 'lista',
  mensajeria: 'transferencia',
  personal: 'lista',
  profesores: 'asistencia',
  usuarios: 'login',
  configuracion: 'lista',
  'mercado-pago': 'cuenta-con',
  migracion: 'saldos',
  'portal-socio': 'cuenta-con',
  asistencia: 'asistencia',
  'socios-app': 'lista',
  'buscar-socio': 'lista',
  amet: 'lista',
  estadisticas: 'lista',
  'bajas-licencias': 'lista',
  suscripciones: 'debito',
  'grupo-familiar': 'grupo',
  'adelanto-cuota': 'adelanto',
  boleto: 'lista',
  solicitudes: 'alta',
  'ingresos-porteria': 'caja',
  'libro-portero': 'libro',
  colonia: 'colonia',
  'colonia-cobro': 'colonia',
  'colonia-hermanos': 'colonia',
  'editar-ficha': 'lista',
  documentos: 'lista',
  'tarjeta-ficha': 'credencial',
  movimientos: 'libro',
  'entradas-ficha': 'puerta-no',
  trazabilidad: 'lista',
  balance: 'saldos',
  resultados: 'saldos',
  'cierre-mes': 'transferencia',
  proveedores: 'lista',
  'ordenes-pago': 'lista',
  'otros-ingresos': 'caja',
  'sin-identificar': 'transferencia',
  retenciones: 'lista',
  siap: 'lista',
  impuestos: 'lista',
  'plan-cuentas': 'lista',
  bonificaciones: 'lista',
  'gastos-fijos': 'lista',
  'debitos-padron': 'debito',
  creditos: 'lista',
  intereses: 'mora',
  'saldos-tesoreria': 'saldos',
  informes: 'saldos',
  'config-reservas': 'reserva',
  'config-colonia': 'colonia',
  'config-pileta': 'pileta',
  'reservar-cancha': 'reserva',
  'colonia-inscripciones': 'colonia',
  'colonia-alumnos': 'colonia',
  'colonia-asistencia': 'colonia',
  'colonia-grupos': 'colonia',
  'colonia-actividades': 'colonia',
  'colonia-reportes': 'colonia',
  'colonia-resumen': 'colonia',
  'balance-resumido': 'saldos',
  'balance-ctacte': 'saldos',
  'balance-patrimonial': 'saldos',
  'informes-graficos': 'saldos',
  'saldos-familia': 'grupo',
  'descuentos-extras': 'lista',
  'cuotas-cc': 'cuotas',
  'cuotas-meses': 'cuotas',
  'cuotas-contables': 'cuotas',
  'cuotas-creditos': 'cuotas',
  'cuotas-importar': 'cuotas',
  'config-avisos': 'lista',
  'config-pos': 'lista',
};

export function casoForLesson(lesson) {
  if (!lesson?.id) return null;
  const caso = CASOS[lesson.id];
  if (!caso) return null;
  return { ...caso, id: lesson.id, vista: VISTA[lesson.id] || 'lista' };
}
