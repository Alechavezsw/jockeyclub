# Reincorporación familiar con actualización, descuento y pago o convenio

La reincorporación se confirma en una sola transacción. Consultar la deuda,
seleccionar integrantes y preparar un calendario no modifica la cuenta ni activa
fichas. La regla maestra de cuotas y cobranzas sigue siendo aplicable, con la
tarifa de actualización autorizada para este trámite que se detalla abajo.

El circuito es general para socios individuales y grupos familiares. La
categoría familiar ordinaria, AMET, vitalicia o fundadora se conserva según la
evidencia de cada ficha; no depende de una lista de nombres o números de socio.
Cada trámite reincorpora únicamente a las personas seleccionadas después de
resolver la cuenta del titular.

## Secuencia en Administración

1. **Actualización de deuda** consulta al servidor una revisión del titular, su
   grupo, los saldos, los antecedentes y las obligaciones existentes. Muestra una
   tabla por mes con el pendiente anterior, su capital y recargo registrados,
   el capital propuesto, el recargo propuesto y el total. La propuesta aplicable
   queda seleccionada y puede desmarcarse antes de continuar. **Recalcular
   actualización** obtiene una nueva revisión sin escribir en la cuenta.
2. **Reincorporar grupo familiar** permite elegir los integrantes que vuelven.
   La cuenta social se resuelve una sola vez, en el titular. Las fichas ajenas al
   grupo, duplicadas, dadas de baja por fallecimiento o con deuda propia sin
   conciliar no se incorporan por este trámite. Si existe una categoría familiar
   documentada que contradice el campo de categoría general, la pantalla muestra
   la corrección validada que se aplicará al confirmar.
3. **Descuento** es opcional. Requiere el permiso vigente de superadministración
   y una referencia de autorización. Se registra como ajuste, separado del pago.
4. **Pago o plan** permite cobrar el saldo final o distribuirlo entre 1 y 24
   cuotas, con vencimientos editables. El plan admite una entrega inicial real. La suma del
   calendario y la entrega debe coincidir exactamente con la deuda final.
   Superadministración también puede elegir **Regularización administrativa con deuda pendiente**.
   Esta opción conserva el saldo y las cuotas exigibles del titular. El motivo queda asociado al operador
   y a los integrantes seleccionados. La autorización se consume al reincorporarlos.
5. **Revisión final** vuelve a mostrar el desglose mensual seleccionado, el grupo
   y los importes antes de confirmar. El servidor verifica la revisión y aplica
   todas las operaciones juntas.

La operación no genera una cuota social adicional por el solo hecho de activar.
Las cuotas sociales posteriores siguen su circuito habitual. El plan conserva
la deuda como saldo financiado: formalizarlo no registra un ingreso ni equivale
a pagar las cuotas originales.

## Corrección de categorías familiares documentadas

Una ficha puede tener el vínculo familiar y la categoría de cuota correctos,
pero conservar `socio_individual` en el campo general `tier`. El servidor puede
validar su corrección dentro de este trámite cuando la ficha está inactiva y la
evidencia ya existe:

| Tipo de familia documentado | Categoría del titular | Categoría del integrante |
| --- | --- | --- |
| Familiar ordinario | `socio_familiar` | `grupo_familiar_familiar` |
| AMET | `socio_familiar_amet` | `grupo_familiar_amet` |
| Vitalicio | `socio_vitalicio` | `grupo_familiar_vitalicio` |
| Fundador | `fundador` | `grupo_familiar_fundador` |

El integrante debe estar vinculado exactamente al titular y no tener saldo ni
conceptos propios pendientes. El servidor verifica también que las categorías
de destino existan y estén activas en el catálogo. Las categorías vitalicia y
fundadora conservan su exención; una corrección no genera una cuota social.
Los servicios reconocidos que acompañan a la categoría social se conservan.
Una categoría social contradictoria o una ficha operativa con una decisión
administrativa diferente requiere revisión y no se recategoriza automáticamente.

El saldo cero por sí solo no demuestra el vínculo ni autoriza una categoría.
La selección respeta la elegibilidad informada por el servidor; el navegador no
deduce parentescos ni cambia categorías. Cada corrección se muestra junto a la
persona y vuelve a aparecer en la revisión final si fue seleccionada.

La normalización se aplica únicamente a las fichas seleccionadas, después de
resolver el pago o formalizar el plan del titular y antes de activarlas, dentro
de la misma transacción. No agrega un paso ni exige otra confirmación. Si falla
la regularización, no quedan categorías corregidas ni fichas activadas a medias.
Se conserva `cuotaCategories`, incluidos los servicios adicionales, y la cuota
social de los integrantes continúa en la cuenta del titular. El resultado
confirmado informa las correcciones efectivamente realizadas.

## Integrantes sin titular comprobado

La categoría de cuota de integrante también se reconoce cuando el campo `tier`
quedó individual durante la migración. Si falta el titular externo, el trámite
informa `needsFamilyReview: true`, explica qué vínculo debe revisarse e impide
continuar como si esa persona fuera un titular independiente.

El botón **Revisar vínculo familiar**, disponible para quienes ya pueden
administrar vínculos, abre **Socios → Revisión vínculos** con la búsqueda de esa
ficha y el filtro **Todos los inactivos**. Cuando el contenedor no ofrece esa
navegación, la pantalla muestra el mismo recorrido por escrito. Abrir la revisión
no escribe vínculos, categorías, pagos ni estados.

La auditoría existente compara Connect, el corte de LILA y el titular registrado
al dar la baja. La decisión documentada corrige el vínculo conservando el saldo
y el estado. Después se inicia nuevamente la reincorporación, que ya consulta
la cuenta y el grupo actualizados. Un titular inexistente o una cadena de
integrantes también requiere resolver el vínculo; no se inventa un hogar ni se
genera una cuota individual para poder avanzar.

## Regla de actualización de este trámite

La actualización autorizada utiliza **$70.000 de capital por mes completo
comprobado**, también cuando la categoría histórica era individual. La
actualización del importe por sí sola no cambia la categoría de la ficha ni las
tarifas del catálogo o del cobro ordinario. La corrección de una categoría
familiar ya documentada se valida por separado, como se describe arriba, y se
confirma dentro de la misma operación.

| Mes completo comprobado | Capital propuesto | Recargo propuesto | Total propuesto |
| --- | ---: | ---: | ---: |
| Anterior a octubre de 2026 | $70.000 | $0 | $70.000 |
| Octubre de 2026 | $70.000 | $7.000 | $77.000 |
| Noviembre de 2026 | $70.000 | $7.000 | $77.000 |
| Diciembre de 2026, hasta el día 10 inclusive | $70.000 | $0 | $70.000 |
| Diciembre de 2026, desde el día 11 | $70.000 | $7.000 | $77.000 |

El servidor determina los meses comprobados y el vencimiento con la fecha del
club. El navegador presenta su propuesta: no reconstruye cuotas dividiendo el
saldo ni decide recargos con su reloj. Si cambia la fecha o la cuenta después de
consultar, la confirmación exige volver a revisar la propuesta vigente.

Un **mes con pago parcial** conserva sus importes pendientes reales. Un **mes
saldado** permanece en cero. El detalle identifica esos estados para que no se
confundan con una nueva cuota completa. El recargo anterior atribuible se muestra
con el pendiente histórico; el recargo propuesto forma parte del nuevo total y
no se suma otra vez sobre el anterior.

El **saldo histórico sin período** aparece en una tabla propia, con su importe
anterior y el pendiente conservado. No se convierte en un mes, no recibe la
tarifa mensual y no genera recargo. Una categoría histórica contradictoria no
impide por sí sola aplicar la tarifa especial a meses con evidencia suficiente.
Los recargos históricos que carecen de atribución mensual permanecen en ese
saldo de conciliación y se identifican cuando el servidor informa su composición.
No se distribuyen entre meses ni se agregan nuevamente a la propuesta mensual.

El total actualizado es el saldo anterior más los cambios documentados de cada
mes. También se muestran el capital mensual, los recargos, el saldo sin período
y cualquier crédito o conciliación que ya estuviera reflejado en la cuenta. Ese
crédito se conserva en el total recibido del servidor; no se descuenta una
segunda vez al pagar. Si el saldo final es a favor, se mantiene con su signo y
no se crea un pago.

Consultar y recalcular sólo prepara la propuesta. La actualización seleccionada
se aplica en la confirmación final junto con el grupo, el descuento autorizado
y el pago o plan. Si el operador la desmarca, continúa con el saldo anterior.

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

La respuesta de preparación incluye `update.rows` con período, vencimiento,
estado (`full`, `partial`, `settled` o `unallocated`), fuente, capital y recargo
anteriores, total anterior, capital y recargo propuestos, total, diferencia y
explicación. `capitalTotal`, `surchargeTotal`, `unallocatedBalance`,
`creditsPreserved`, `balanceAfter` y `adjustment` son los totales del servidor.
Los primeros dos suman sólo las filas mensuales. La interfaz exige un desglose
válido para ofrecer una actualización y lo vuelve a mostrar en la revisión final.

Cada persona del grupo puede incluir `categoryCorrection` con `fromTier`,
`toTier`, `fromLabel`, `toLabel` y `reason`. La interfaz presenta esos datos sin
decidir la categoría de destino. La confirmación devuelve `categoryCorrections`
con las correcciones realizadas y el identificador de cada ficha seleccionada.
`needsFamilyReview` indica que debe resolverse el vínculo antes de avanzar al
grupo. El cliente presenta la derivación y conserva la validación del servidor.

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
