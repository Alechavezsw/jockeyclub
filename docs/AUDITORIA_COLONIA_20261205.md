# Colonia de Verano 2026/27 · revisión del 5 de diciembre

La rama del PR #158 recorre desde la solicitud de inscripción hasta el cobro, el comprobante, el asiento y la asistencia. La revisión de Connect en producción fue de lectura. Las acreditaciones, anulaciones de cargos y reintentos de prueba se ejecutaron con alumnos ficticios en PostgreSQL descartable y Mercado Pago simulado.

## Qué se verificó

| Circuito | Resultado |
| --- | --- |
| Portal y padrón | La familia consulta el catálogo vigente y su propia inscripción. El servidor verifica al responsable y las autorizaciones de pago. Una revocación prevalece sobre el vínculo familiar. La edad se calcula al inicio de la temporada. |
| Alta, plan y hermanos | Inscripción por alumno. Sin promoción, cada alumno paga su mes o su temporada. El portal conserva el número de hermanos al enviar la solicitud. El cuarto hermano paga únicamente la inscripción cuando cumple la regla. Caja coteja los cargos de cada alumno con el presupuesto antes de guardar el grupo. |
| Caja | Se puede elegir inscripción, plan o todo. El monto y el destino se guardan juntos. Si falla un alumno, se revierten altas, cargos, pagos y asientos de la operación de mostrador. Un reintento con la misma referencia devuelve el resultado original. El cupón POS conserva su distribución por alumno. |
| Interés | Para una cuota mensual de Colonia vencida después del día 10, desde diciembre, se calcula el 15 % sobre el capital abierto de ese mes. Un cobro de interés no cancela capital de otro período. Se probó diciembre al 10 y al 11 con enero también cargado. |
| Transferencias | El aviso del portal reserva sus cargos y queda pendiente de confirmación. Conserva la referencia, el interés y el estado de validación de la inscripción. La confirmación de Caja sigue su circuito de tesorería. |
| Mercado Pago | El portal y el QR de mostrador toman el importe de la inscripción. Un no socio puede usar el QR sin que el cobro se atribuya al cajero. Se verificaron dos notificaciones simultáneas y el cambio de deuda entre la emisión y la acreditación. En este último caso, el pago aprobado queda identificado para conciliación y se impide volver a cobrar esa inscripción por Caja, portal o QR. |
| Recibo y contabilidad | Para una acreditación de Colonia por Mercado Pago, el PDF detalla período, capital e interés. El no socio dispone de una copia en Caja. La prueba contable de $207.000 verificó el débito en Mercado Pago y el crédito en Ingresos Colonia. El saldo social de la ficha ficticia se conservó. |
| Cobro familiar | Caja puede emitir un único QR al inscribir a los hermanos o al seleccionar entre dos y cuatro alumnos de la misma familia y temporada con saldo. Dos operadores que eligen el mismo grupo recuperan la misma orden. Si cambia la deuda de un alumno antes de la acreditación, el pago familiar completo queda en conciliación. |
| Tesorería y comprobante familiar | El alta grupal distribuye el dinero por alumno y registra un único asiento por el importe recibido. En efectivo y tarjeta también comparte el movimiento de Caja. El comprobante conserva el mismo número y el detalle de cada alumno al reimprimirlo desde una ficha. |
| Operación diaria | Se revisaron grupo, contactos, ficha de salud, actividades, retiro, portería, asistencia y reportes. Las pruebas del repositorio cubren el recorrido de Administración, los permisos de Caja y profesores, asistencia y exportación. La validación presencial de portería queda pendiente. |

## Tarifario confirmado con el folleto del club

La inscripción de $50.000 por alumno incluye remera. Las promociones son opcionales y se cobran una vez por familia. Los importes de las dos últimas columnas excluyen las inscripciones.

| Condición | Cuota individual | Temporada individual | 2 hermanos, total del grupo | 3 hermanos, total del grupo |
| --- | ---: | ---: | ---: | ---: |
| Socio | $150.000 | $390.000 | $280.000 | $410.000 |
| No socio | $180.000 | $490.000 | $340.000 | $500.000 |

Con todas las inscripciones pendientes, dos no socios pagan $440.000 y tres pagan $650.000. En la prueba de tres hermanos, el alta posterior del cuarto agregó únicamente su inscripción de $50.000. En producción la función de alta todavía repetía la promoción por cada alumno no socio. No había inscripciones activas en esos dos planes de no socios en el corte de la revisión. La migración corrige los nuevos cargos de la temporada 2026/27 y evita asignar el precio de la promoción a un segundo hermano.

## Lo que consta en producción

Al 05/12, Connect registraba 31 inscripciones en el alcance revisado. No se encontraron inscripciones activas duplicadas ni alumnos activos fuera del rango de edad de la temporada. Los 32 pagos confirmados tenían un asiento contabilizado con débitos y créditos iguales. No había transferencias pendientes ni pagos de Colonia confirmados por Mercado Pago en ese corte.

Las diez inscripciones confirmadas figuraban sin grupo asignado y sin registro de ficha de salud. No se encontraron grupos, actividades ni marcas de asistencia de la temporada en Connect. Los responsables de las inscripciones vigentes tenían teléfono cargado. Administración puede cotejar esos faltantes con las planillas de la actividad, asignar los grupos reales y completar las fichas que correspondan.

## Definiciones y límites para la publicación

- **Cuenta y Colonia.** En el portal y en Caja, el responsable autorizado puede reunir de una a cuatro inscripciones de una misma familia y temporada con la cuota social, el abono de tenis o ambos. Caja permite elegir inscripción, plan o todos los cargos. El saldo a favor social se aplica a la cuota. Cada ficha permite reimprimir el mismo recibo con el detalle de los alumnos.
- **Prueba de mostrador.** Dos chicos no socios con promoción de $340.000 y dos inscripciones de $50.000 sumaron $440.000 de Colonia. Con $70.000 de cuota social y $12.000 de tenis del responsable, el asiento registró $522.000 en Mercado Pago y tres créditos por concepto. Dos avisos simultáneos acreditaron una sola vez. Con un cambio en el segundo alumno o una autorización de pago revocada, la operación completa quedó en conciliación.
- **QR de Caja.** Para la misma selección y saldos, un reintento recupera la orden. Una orden en procesamiento queda a la espera de confirmación. Caja puede renovar el QR cuando Mercado Pago informa que venció o fue cancelado.
- **Validación local del QR.** La API de órdenes QR identifica la moneda con `currency` y confirma la orden y su transacción con `processed` y `accredited`. El cobrador verifica el identificador de la orden, la referencia a la intención, ARS y el importe efectivamente pagado antes de acreditar. Se procesó una notificación firmada de prueba por $522.000 con el webhook y los triggers de PostgreSQL. Otra prueba recuperó la misma clase de cobro a partir de la orden cuando faltó la notificación. La repetición conservó una sola acreditación. La credencial y la respuesta del proveedor fueron ficticias. [Orden QR](https://www.mercadopago.com.ar/developers/es/reference/in-person-payments/qr-code/orders/get-order/get) · [Compra de prueba](https://www.mercadopago.com.ar/developers/es/docs/qr-code/test-integration/test-purchase)
- **Validación local de portería.** En el navegador de prueba, la consulta por DNI mostró al alumno inscripto. La confirmación registró el presente y al recargar se conservó una sola marca. El DNI del responsable dejó la asistencia intacta. La lectura automática respeta los días y el horario del turno. En un día de actividad, el operador puede confirmar por DNI una asistencia observada fuera de hora. La búsqueda advierte cuando los identificadores apuntan a alumnos distintos. Portería conserva las justificadas y los retiros anticipados.
- **Pileta de temporada.** En Caja, el QR suma los derechos de las personas marcadas. En el portal, el titular consulta su propio pase. En ambos canales puede sumar cuota social y tenis con el desglose del titular. La acreditación registra cada beneficiario y conserva el control de asistencia en puerta. Si cambia un pase, la tarifa o la deuda elegida, Administración recibe la operación para conciliación.
- **Pendientes.** Quedan la prueba del QR contra la cuenta de prueba de Mercado Pago, el lector físico en portería y la incorporación de reservas y entradas de invitados al pago conjunto.
- **Conciliación.** Un pago aprobado con deuda diferente requiere seguimiento de la operación por Administración. Desde la ficha de cualquiera de los alumnos, Caja muestra el importe total y la referencia de Mercado Pago y retira las opciones de cobro mientras la operación sigue pendiente. La imputación definitiva o devolución requiere una decisión documentada.
