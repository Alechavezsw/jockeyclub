# Regla maestra de cuotas y cobranzas

Esta regla vale para todo Jockey Connect. Antes de tocar cobranzas, cuotas, imputaciones o el modal Cobrar cuota, hay que leerla.

## Tarifa vigente

Cada mes impago se cobra por separado, con la tarifa vigente de la categoría del socio, más el recargo de ese mes si corresponde.

La fecha del período identifica el mes y su vencimiento. La tarifa se toma con la fecha del cobro. La fecha del mes puede devolver la tarifa histórica y no se usa para valorizar.

Para un socio familiar, la tarifa vigente es $ 70.000. Para un socio individual, $ 40.000. Vitalicio, fundador y comisión no abonan cuota social.

Un mes impago entero se valoriza a esa tarifa. El importe original queda en el libro. La diferencia de tarifa se ve en el cobro y no se escribe sola en el saldo de la ficha.

Un pago parcial no se vuelve a inflar a la tarifa llena. El remanente es lo que falta de ese mes.

## Qué meses se deben

El mes sale del libro (`fee_ledger_lines`) o de las obligaciones ya guardadas. No se decide dividiendo el saldo por la tarifa.

Un ajuste sin fecha de mes, en particular `connect_admin_reconciliation_20261123`, es saldo histórico pendiente de conciliación. No es una cuota, no lleva recargo y no se reparte entre meses sin evidencia.

Hasta que un mes no está liquidado, nadie lo debe. Un `next_due_date` futuro no es deuda.

## Vencimiento y recargo

La cuota social vence el día 10. Hasta ese día, capital sin recargo. Desde el 11, 10 % sobre el capital exigible de ese mes, para familiar e individual.

El recargo es de cada mes. No es el 10 % del saldo. No se calcula sobre otro recargo. Si el libro ya tiene el recargo de ese mes, no se suma otro.

El débito no cobra el 10 %. El abono de tenis no lleva ese recargo y no se mezcla con la cuota social.

## Pagos, créditos y bonificaciones

El cobro es la suma de los meses elegidos, más sus recargos, menos el descuento o el crédito que corresponda. El descuento no cambia el capital del mes.

Cada imputación guarda socio, período, capital, recargo, descuento, medio e identificador. Repetir la misma lectura no reabre un mes ya cubierto.

## Una sola operación, contabilidad separada por concepto (regla general)

**Regla obligatoria de Connect:** una persona puede abonar cuota social y todos sus servicios
(tenis, pileta, Colonia, reservas, actividades, etc.) en **una sola operación**, con **un
único cobro al banco/caja, un solo comprobante por la operación y un único asiento
contable balanceado**.

Cada concepto conserva deuda propia, tarifa, imputación, mora (si corresponde), cuenta
contable y detalle en el mismo comprobante. Separación **contable**, no de la operación
de pago. La interfaz no bloquea por mezclar conceptos; sólo valida importe real,
autorización del operador, períodos exigibles y que no haya doble imputación.

- Ejemplo: efectivo/POS/transferencia/MP $82.000 → debe Banco/Caja $82.000;
  haber Cuotas Sociales $70.000 y Abonos de Tenis $12.000 (cuenta distinta).
  **No crear dos `member_payments`, ni dos ingresos o débitos bancarios.**
- A cuenta parcial: imputar según distribución comprobable (por defecto primero cuota
  social y su recargo, luego tenis); dejar pendientes visibles por concepto.
- El recargo del 10 % sólo aplica a cuota social, nunca al abono tenis ni otros servicios.
- Pago con dos o más medios **y** varios conceptos sigue siendo una sola operación con
  desglose de medios y conceptos que debe cuadrar con el total.
- Grupos familiares: la cuota social pertenece al titular; los servicios pueden referirse
  a integrantes sin generar otra cuota social.
- Si el medio externo cobra todos los conceptos juntos, un único identificador del
  proveedor y una sola acreditación; el sistema distribuye internamente sin nuevo cobro.
- Las decisiones administrativas ya registradas en Connect mandan en socios activos.
  No cambiar automáticamente recibos históricos ni sus pagos bancarios.
- **No desplegar una eliminación de guardas de Supabase** hasta probar el asiento,
  sus permisos e idempotencia con datos ficticios. No confundir las validaciones
  antifraude con una prohibición de pagar conceptos juntos.

En toda reincorporación familiar, Administración revisa el titular, busca integrantes activos o inactivos, recupera los vínculos y selecciona las categorías dentro del mismo trámite. La selección queda pendiente hasta la confirmación final. Esa confirmación guarda el grupo, la reincorporación y la resolución de la deuda en una transacción. Cancelar descarta la selección. Si el cierre falla, se revierte la operación completa.

## Agregar cuotas en reincorporación

Administración puede identificar un mes pendiente que falta en la actualización del titular individual o familiar y elegir $40.000 o $70.000 de capital, con motivo documentado. Se conserva la regla especial de mora desde octubre de 2026 y el mes vigente sin recargo hasta el día 10. No se duplican períodos registrados, pagados, regularizados ni financiados. No se agregan meses futuros. La reconstrucción automática sigue excluyendo los meses posteriores a la baja; Administración puede seleccionar expresamente esos meses como parte del acuerdo de reincorporación, con $40.000 o $70.000 y la mora aplicable. Cada mes durante la baja queda identificado por acuerdo en la cotización y auditoría; no constituye una liquidación automática. El mes de regreso puede incluirse una sola vez. Si parte de esa cuota ya estaba en la cuenta, se identifica ese importe para reclasificarlo sin duplicar la deuda. La cotización no escribe: el cierre atómico verifica nuevamente las cuotas y su importe y registra la auditoría junto con el pago o el plan. No cambia la categoría ni la tarifa de facturación ordinaria. El selector usa la fecha de baja para identificar los meses de acuerdo y la fecha del club para impedir meses futuros; recalcular y descargar el PDF cotizan los meses seleccionados y conservan las cuotas ya agregadas. Si una selección se rechaza, se conserva el último cálculo válido para consulta o descarga y nunca se lo presenta como si incluyera los meses rechazados.

## Colonia 2026/2027

Noviembre corresponde a inscripción ($50.000 por alumno) y anticipos; **no existe una mensualidad de noviembre de Colonia**. La primera mensualidad es diciembre: socio $150.000, no socio $180.000. Las cuotas llevan período explícito, aunque se reciban o generen por adelantado; el día 10 de diciembre no tiene mora y desde el 11 se aplica el 15 % según la regla de Colonia. Un cargo duplicado de noviembre se anula con auditoría, se conserva la cuota de diciembre y no se modifican los cobros, medios, referencias ni asientos originales. Si hubo un cobro adicional, queda como anticipo exclusivo de Colonia, identificado en el comprobante; se consume al generarse la próxima cuota. No se adelantan cargos futuros impagos ni se usa ese crédito para cuota social.

## Derecho de pileta por temporada

Se cobran como máximo cuatro integrantes distintos por grupo familiar durante la temporada, aunque paguen en varias tandas. Al completar los cuatro pagos, el resto del grupo queda cubierto. Los menores de cuatro años están exentos y no ocupan lugares pagos. Una asistencia sin cargo tampoco ocupa un lugar.

## Conciliación

El saldo de la ficha es el control. No se modifica para que coincida con el teórico.

Si el teórico de meses verificados no cierra con el saldo, la diferencia se conserva exclusivamente para auditoría y ajuste autorizado, fuera de Caja, del buscador de cobros y de la consulta operativa. Las partidas sin mes no se muestran como advertencias al cobrar, no integran el total exigible ni reciben imputaciones de un pago de meses seleccionados. No se las convierte en un período de apertura cobrable ni se las elimina automáticamente. La purga individual sigue siendo un ajuste contable con motivo y confirmación.

## Casos que las pruebas cuidan

- 10632 Silvia Lorena Villalba: el historial de LILA verifica agosto y septiembre impagos, además de octubre y noviembre. Después del vencimiento son cuatro meses de $ 77.000 ($ 308.000). El saldo sigue en $ 275.000. La diferencia es $ 33.000 y no se escribe sola. Los $ 135.000 sin mes ya están explicados por ese historial y no se suman otra vez.
- Sin ese historial, agosto y septiembre no se inventan: quedan octubre, noviembre y el ajuste aparte.
- 10697: octubre y noviembre a $ 77.000, sin duplicar el recargo ya anotado. El débito no lleva recargo.
- 100132 Luciano Virhuez: cuota social de noviembre $42.000 y tenis $12.000. Se pueden pagar juntos: **un cobro de $54.000, un recibo con dos conceptos y dos haberes contables**. Cada deuda se imputa por separado, sin duplicar ingreso.
- Saldo $ 0 con el mes cubierto: al día, aunque `next_due_date` sea viejo.

## Autorización para cobrar

La tarifa vigente sale del catálogo oficial (`app_settings.member_tiers`: `id`, `name`, `monthlyDues`, `isActive`). Si esa tarifa no existe o no está activa, el caso queda en revisión y no se cobra. Un importe en cero no reemplaza una tarifa que falta.

La diferencia entre las cuotas a tarifa vigente y el saldo de la ficha no es un cargo aparte y no frena el cobro. En el caso de Silvia Lorena Villalba el saldo sigue en $ 275.000 y se cobran los cuatro meses. No se muestra ni se exige autorizar esa diferencia de $ 33.000.

El 10 % de un mes que ya está a la tarifa vigente se cobra con el mes. El abono de tenis no se mezcla con la cuota social.

Los 249 ajustes sin mes siguen sin repartirse solos. Un mes pago o regularizado no se vuelve a abrir.

## Invariantes

- Importe histórico, importe exigible y saldo cobrado son tres cifras distintas.
- El total mostrado, el importe autorizado, el pago, la imputación y el asiento tienen que cerrar.
- No se cobra dos veces un mes cubierto.
- No se crea una cuota de un mes que no empezó.
- No se manda correo ni se registra un pago desde esta regla.
- No se toca el débito Galicia más allá de usar el mismo importe exigible, sin el 10 %.
