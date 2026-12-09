# Reincorporación familiar con actualización, descuento y pago o convenio

La reincorporación se confirma en una sola transacción. Consultar la deuda,
seleccionar integrantes y preparar un calendario no modifica la cuenta ni activa
fichas. La regla maestra de cuotas y cobranzas sigue siendo aplicable.

## Secuencia en Administración

1. **Actualización de deuda** consulta una revisión del titular, su grupo, los
   saldos, los antecedentes y las obligaciones existentes. La actualización
   automática solo se ofrece cuando hay períodos comprobados y una tarifa
   compatible. Un saldo acumulado sin mes no se transforma en cuotas inventadas.
2. **Reincorporar grupo familiar** permite elegir los integrantes que vuelven.
   La cuenta social se resuelve una sola vez, en el titular. Las fichas ajenas al
   grupo, duplicadas, dadas de baja por fallecimiento o con deuda propia sin
   conciliar no se incorporan por este trámite.
3. **Descuento** es opcional. Requiere el permiso vigente de superadministración
   y una referencia de autorización. Se registra como ajuste, separado del pago.
4. **Pago o plan** permite cobrar el saldo final o distribuirlo entre 1 y 24
   cuotas, con vencimientos editables. El plan admite una entrega inicial real. La suma del
   calendario y la entrega debe coincidir exactamente con la deuda final.
5. **Revisión final** muestra el grupo y los importes antes de confirmar. El
   servidor vuelve a verificar la revisión y aplica todas las operaciones juntas.

La operación no genera una cuota social adicional por el solo hecho de activar.
Las cuotas sociales posteriores siguen su circuito habitual. El plan conserva
la deuda como saldo financiado: formalizarlo no registra un ingreso ni equivale
a pagar las cuotas originales.

## Interfaces de servidor

| RPC | Finalidad |
| --- | --- |
| `preparar_reincorporacion_familiar(p_member_id)` | Lectura y revisión de la cuenta y del grupo. Resuelve al titular desde un integrante. |
| `confirmar_reincorporacion_familiar(p_payload)` | Actualización autorizada, descuento, pago o plan, y reincorporación de los seleccionados en una transacción. |
| `consultar_plan_reincorporacion(p_member_id)` | Calendario, importes pendientes, deuda original cubierta y vencimientos del convenio. |
| `cobrar_cuota_plan_reincorporacion(p_payload)` | Cobro real de una cuota y aplicación al saldo original, con recibo y asiento. |

Cada escritura recibe un `requestId` estable. Un reintento de la misma solicitud
recupera el resultado; usar la misma identificación con otra solicitud se rechaza.
Las confirmaciones incluyen la revisión y los saldos esperados. Si la cuenta
cambió, el operador debe consultar y revisar nuevamente antes de confirmar.

El cliente no encadena escrituras a la ficha, al plan y al pago. Tampoco guarda
el convenio mediante el editor anterior de `member_payment_plans`.

## Cobro y habilitación

Los cobros requieren un medio confirmado. Transferencia y POS requieren la
referencia del comprobante. Mercado Pago requiere una intención aprobada,
verificada por el servidor, perteneciente al titular y por el importe exacto,
sin una imputación anterior. Un estado enviado desde el navegador no acredita
dinero.

Las cuotas del convenio se cobran desde su calendario. Las obligaciones
originales financiadas se excluyen de la oferta ordinaria mientras corresponde,
sin ocultar cuotas sociales nuevas ni servicios independientes. La validación
también se realiza en la base para cubrir otros clientes de cobro.

Si un cargo adicional comparte mes con una obligación financiada, el remanente
sigue visible y requiere conciliar el convenio antes de cobrar ese mes. Las
cuotas de otros meses siguen disponibles para el cobro ordinario.

Puerta y el estado social consideran el vencimiento real de cada cuota del plan.
La deuda financiada aún no vencida no bloquea por su antigüedad original; una
cuota vencida del plan o una cuota social corriente vencida siguen siendo exigibles.

Después de confirmar, las pantallas consultan y refrescan las fichas del grupo.
Una falla de esa consulta posterior no transforma un cobro confirmado en un
cobro fallido ni debe iniciar otra escritura.

## Validación y despliegue

Las pruebas de escritura se ejecutan con identidades sintéticas en PostgreSQL
local. Deben cubrir permisos, repetición de solicitudes, revisión vencida,
rollback del grupo completo, descuento, pago, entrega inicial, calendario,
imputación única, saldo, asiento balanceado y habilitación por vencimiento.

La migración se publica antes de la interfaz que llama a las nuevas RPC. Las
comprobaciones de producción son de solo lectura; no se crean reincorporaciones,
planes ni cobros de prueba sobre socios reales.
