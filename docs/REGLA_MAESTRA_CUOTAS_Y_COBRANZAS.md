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

## Separación obligatoria: cuota social y demás prestaciones

**Regla general para todo Connect:** la cuota social y su mora legal/administrativa forman una cuenta y un cobro propios. Los demás conceptos (abono de tenis, pileta, Colonia, reservas, concesiones, actividades, invitados y otros servicios) se registran y cobran por sus circuitos independientes, aunque correspondan al mismo socio o grupo familiar.

- Nunca sumar una deuda de otra prestación a `members.outstanding_balance` ni a `member_dues_periods` de cuota social.
- Un recibo/imputación de cuota social no puede incluir simultáneamente abono de tenis ni otros servicios. El modal de Caja debe permitir elegir un solo concepto por operación; cambiar de concepto desmarca el anterior.
- **Pago mixto** significa varios medios para **un solo concepto**, no un recibo conjunto de conceptos. Los importes y asientos del medio de pago deben cerrar en ese concepto.
- El recargo de cuota social nunca se calcula sobre pileta, Colonia, tenis u otros conceptos. Un ajuste histórico sin mes no se convierte en cuota ni en recargo.
- La deuda familiar de cuota social reside únicamente en la cuenta del titular; los adicionales/servicios de integrantes conservan su propio origen y comprobante, aun si el titular es el pagador.
- Una transferencia real que incluya varios conceptos exige conciliación y desagregación documentada; **nunca duplicar el ingreso ni inventar pagos para separarlos**.
- La regularización o exclusión de un concepto no cancela otros; las deudas de Colonia y actividades no generan mora social ni restricciones de acceso por cuota social.
- Los recibos históricos que ya mezclaron conceptos no se reescriben automáticamente; se investigan y se rectifican con evidencia y auditoría.

## Conciliación

El saldo de la ficha es el control. No se modifica para que coincida con el teórico.

Si el teórico de meses verificados no cierra con el saldo, la diferencia queda a la vista y espera autorización. Los 249 ajustes sin mes se proponen, no se aplican solos.

## Casos que las pruebas cuidan

- 10632 Silvia Lorena Villalba: el historial de LILA verifica agosto y septiembre impagos, además de octubre y noviembre. Después del vencimiento son cuatro meses de $ 77.000 ($ 308.000). El saldo sigue en $ 275.000. La diferencia es $ 33.000 y no se escribe sola. Los $ 135.000 sin mes ya están explicados por ese historial y no se suman otra vez.
- Sin ese historial, agosto y septiembre no se inventan: quedan octubre, noviembre y el ajuste aparte.
- 10697: octubre y noviembre a $ 77.000, sin duplicar el recargo ya anotado. El débito no lleva recargo.
- 100132 Luciano Virhuez: cuota social de noviembre $ 42.000 y abono de tenis $ 12.000. Son **dos conceptos con cobros y comprobantes distintos**; $ 54.000 es solo la suma informativa, no un importe para un recibo conjunto.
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
