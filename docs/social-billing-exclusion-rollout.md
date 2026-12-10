# Protección de liquidación para titulares familiares recuperados

Borrador para revisión, no desplegar ni asignar la marca a socios hasta aprobar las pruebas.
La marca booleana `members.meta.socialBillingExcluded` es independiente de estado, categoría, deuda y crédito.
No usar `duesFreeThrough` ni eximir la deuda existente.

## Alcance inicial
- Generación manual y automática: excluir las nuevas cuotas sociales; conservar los adicionales.
- Padrón activo y detalle de la liquidación: mostrar el conjunto facturable correcto.
- Base de datos: rechazar los lotes antiguos que quieran imputar cuota social y proteger la marca administrativa.
- No hay actualizaciones de socios reales ni scripts de reactivación masiva en este cambio.

## Bloqueantes previos a una prueba real
1. Ejecutar suite completa, compilación y pruebas de PostgreSQL con los disparadores reales. Verificar también el guardado de ficha por socio, caja y administración.
2. Verificar si las funciones de estado de cuenta, adelantos, mora, acceso QR y el portal calculan obligaciones futuras en forma independiente de la liquidación; no esconder deuda histórica.
3. Probar liquidación automática y manual, cuotas sociales normales, tenis propio y de adherentes; lote obsoleto, saldo positivo, cero y crédito, y preservación de pagos.
4. Revisar que la marca se preserve en las operaciones de ciclo de vida y sincronizaciones; no permitir la reactivación cuando haya una baja administrativa documentada.
5. Revisión y despliegue autorizado de backend, frontend y Edge Function. No activar la marca antes de que todos estén compatibles.
6. Prueba piloto autorizada, comparar snapshots de saldo, movimientos, períodos y vínculos antes/después; probar Caja y acceso. Solo después evaluar otros casos individualmente.

## Regla transversal para servicios actuales y futuros
La exclusión sólo controla la generación de nueva cuota social y la oferta de adelantos sociales; nunca es una exención universal ni una autorización de acceso. Los servicios nuevos deben usar obligaciones, identificadores, imputaciones, recibos, reversas y reglas de acceso propias. La caja puede combinar conceptos, pero no puede inferir el pago de cuota social desde el pago de otro servicio. Los tests de Colonia, pileta, reservas y tenis verifican escenarios con titulares marcados; no sustituyen una prueba integral de producción. La protección de adelantos en UI no valida por sí sola todos los endpoints ni el acceso QR.

## Salida de recuperación
La transición explícita de `socialBillingExcluded: true` a `false` por superadmin guarda automáticamente `socialBillingResumeFrom`, desde el próximo mes calendario argentino. Es una decisión conservadora para no reabrir el mes en curso, que puede estar liquidado. El límite no puede retroceder ni perderse con guardados parciales. Los adicionales continúan y la deuda histórica conserva su circuito de cobro. Se requiere todavía una operación administrativa de cierre con motivo, auditoría y verificación de saldos; no se habilitan socios reales en esta rama. No considerar comprobada la protección de adelantos del servidor, estado de cuenta, ni QR solo por los tests de liquidación.

## Operación administrativa específica (sin aplicación automática)
`recuperar_titular_migracion` y su adaptador de frontend son una propuesta de RPC restringida a superadministración, con motivo, evidencia, versión y saldo esperados, clave idempotente y auditoría. Exige titular autorreferenciado, integrantes activos y antecedente histórico sin baja documentada; no reemplaza el flujo de reincorporación normal. La recuperación no modifica pagos, cuotas, antigüedad, categoría ni vínculos. El cierre conserva el requisito habitual de regularización o acuerdo vigente si queda deuda positiva y programa el retorno al mes siguiente. La ausencia de baja documentada no prueba un error de migración: el operador debe validar la evidencia. Falta conectar el adaptador a la interfaz de revisión y verificar todos los casos de autorización y disparadores de producción antes de usarlo.

## Interfaz
Socios → Revisión vínculos → Recuperación de titulares por migración. Solo superadmin. La cola se calcula en el servidor; cada decisión exige motivo, evidencia y confirmación explícita. Las bajas documentadas no aparecen en la cola; el RPC repite las validaciones. No hay botón masivo. Tras cada operación se vuelve a consultar el padrón. Falta comprobar los resultados de la suite y probar la interfaz en staging antes de producción.

## Vencimientos y adelantos: cierre de bloqueantes de código
La migración social_recovery_standing_and_advances corrige el cálculo de vencimientos para titulares recuperados utilizando obligaciones registradas de Connect, conserva saldo sin meses inferidos y evita imputar adelantos a períodos protegidos. Caja usa su ruta existente de crédito sin asignación si sobra efectivo. Los cobros sociales nuevos de Mercado Pago pasan por una validación específica antes de emitir el intent; no altera webhooks ni cancela dinero aprobado. Los servicios independientes quedan fuera del guard. Publicar la migración antes de la nueva Edge Function mp-create; no marcar socios hasta desplegar las capas. Pruebas nuevas pendientes. La conciliación de pagos aprobados, disparadores reales, permisos y prueba integral de portal/QR aún deben validarse en un entorno separado.

### Acreditación externa en conflicto
El webhook conserva status approved, provider_payment_id y el importe; si la intención social ya aprobada no corresponde a un período habilitado, registra reconciliación pendiente de forma idempotente sin crear un pago interno o un asiento ficticio. Las intenciones exclusivamente de otros servicios no entran a esta guarda. La nueva emisión consulta la reconciliación existente. El cambio y los fixtures requieren CI y una verificación integral antes de producción.

## Aislamiento adicional verificado en staging
El nuevo parche conserva el crédito social al liquidar exclusivamente tenis para titulares recuperados, identifica el cargo con alcance deportivo y no consume asignaciones sociales futuras. El cierre exige acuerdo solo si hay deuda social o saldo no conciliado; una deuda exclusivamente de tenis comprobada no lo bloquea. Los deltas mixtos incluyen capital deportivo para limitar la aplicación de crédito al componente social. No se reclasifican movimientos históricos ni se altera el flujo de socios ajenos a la recuperación. Verificar cobros, reversas y UI de conceptos mixtos antes de producción.

En el portal el remanente deportivo durante un período excluido se reconoce únicamente cuando coinciden el período abierto, el auxiliar de tenis y la ausencia de una línea social del mismo mes. No se registra como cuota social pagada.

Caja: el saldo neto negativo no bloquea un cobro exclusivamente deportivo si el capital está respaldado por entradas de abono tenis y se cumplen las validaciones de períodos y auxiliar. El cobro conserva imputación y asiento deportivos. No aplica a descuentos ni a pagos sociales mixtos.
