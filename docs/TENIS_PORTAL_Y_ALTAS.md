# Tenis: portal, altas y cuenta de cobro

## Recorrido operativo

En el portal, Estado Contable ofrece pagar el abono de tenis con tarjeta o Mercado
Pago cuando existe un pendiente deportivo emitido. Funciona con cuota social
saldada, exención social y abonos parcialmente pagados. La confirmación de la
acreditación vuelve a consultar la ficha, los pagos y el auxiliar.

Administración puede usar **Tenis → Agregar a tenis**, buscar por nombre, DNI o
número y confirmar el primer mes a la tarifa activa del catálogo. Si la persona
todavía no figura en el padrón, **Nuevo socio** abre el alta ordinaria. La
inscripción deportiva exige `members.write`, una ficha activa y una tarifa válida.

El alta registra la categoría, la disciplina y una obligación del mes en una
transacción. No registra un pago. Repetir la solicitud, abrir dos pantallas o
intentar agregar un abono ya registrado no vuelve a generar el cargo. Los períodos
pagados o cubiertos administrativamente se conservan.

Cuando el alta emite el primer cargo, guarda el período y la prueba
`tennisEnrollment.createdCharge = true`. La liquidación de ese mismo mes excluye
solo ese abono ya emitido, incluida la actualización de borradores. La cuota
social conserva su cálculo y el mes siguiente vuelve a liquidar tenis normalmente.
Un cálculo de cargos vacío tiene total cero; no recupera importes anteriores.
Si una liquidación pendiente ya contiene un abono positivo de ese socio y mes,
el alta pide procesarla o corregirla antes de crear otro cargo. No cambia su pack.

## Titulares e integrantes

Las altas nuevas tienen `meta.tennisBillingOwner = "member"`: el abono se liquida
y cobra en la ficha de quien practica tenis. Para un integrante se genera solo el
servicio deportivo; la cuota familiar conserva su titular. La liquidación manual
y `auto-fee-liquidation` excluyen ese abono de la suma del titular.

Los abonos anteriores sin esa marca mantienen su cuenta de facturación. Al cobrar,
manda la cuenta donde existe la obligación. El padrón de Tenis incluye también
pendientes reales cuya categoría esté incompleta. Una lectura fallida muestra
**Sin verificar**; una respuesta vacía válida reemplaza los datos anteriores.

## Acceso a los datos

- `list_member_fee_ledger_lines`: auxiliar propio para el socio autenticado o
  consulta con los permisos vigentes de lectura del auxiliar; incluye filas
  pagadas y saldos cero.
- `list_tennis_member_accounts`: padrón deportivo operativo con esos mismos
  permisos, paginado desde el cliente y con el auxiliar de cada cuenta.
- `enroll_tennis_member`: alta auditada con bloqueo de la ficha y clave de
  idempotencia; conserva créditos, metadatos familiares y la base de mora social.

Los wrappers públicos usan `SECURITY INVOKER`. Las funciones privilegiadas viven
en `member_api_private`, fuera de la Data API, con permisos explícitos y
`search_path` vacío. No se abre el acceso general a `fee_ledger_lines` ni a
`app_private`.

La lectura administrativa replica la autorización existente de
`fee_ledger_lines`: acceso contable, acceso de administración, rol
`admin_employee` o `pool_operator`, o capacidad `dues.liquidate`. No depende de
`members.read`, que no existe en el catálogo de permisos. Tener `staff.access`
por sí solo no permite consultar los saldos. Las altas siguen exigiendo
`members.write`.

## Verificación y publicación

Las pruebas de PostgreSQL usan datos ficticios y los triggers reales: permisos,
concurrencia, pagos previos, remanentes, conservación de saldos, reversión ante
fallos y cobro en la cuenta del integrante. Las pruebas de interfaz verifican el
botón de pago, el alta, la selección de cuenta, el refresco y los errores de lectura.
La prueba de liquidación compara la función mensual real con la liquidación manual.

Orden de publicación: aplicar
`20261211150318_tenis_portal_y_altas.sql`,
`20261211154149_tenis_alta_marca_cargo_inicial.sql` y
`20261211155853_tenis_lectura_permisos_existentes.sql`, publicar `auto-fee-liquidation` con el
procedimiento oficial de Edge Functions y publicar la interfaz del mismo cambio.
La función de alta no se debe habilitar en la interfaz mientras el liquidador
mensual no reconozca el titular deportivo personal.

El soporte de pago de tenis en `mp-create` y `mp-webhook` ya es compatible con la
cuenta propia; esta corrección no modifica esos publicadores. Las comprobaciones
de acreditación se realizan en PostgreSQL aislado, sin cobrar ni crear socios de
prueba en producción.
