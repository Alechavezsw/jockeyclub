# Cobros de diciembre — una operación, contabilidad por concepto

## Criterio definitivo del club (05/12/2026)

**Se permite pagar cuota social, tenis y otras prestaciones en una sola operación.**
Se generan **un solo ingreso de Caja/Banco/proveedor, un único comprobante y un asiento
contable balanceado**; el asiento tiene haberes independientes por concepto,
y cada deuda conserva su propio saldo y período.

Ejemplo: un pago de $82.000 tiene un único debe de $82.000, un haber de
$70.000 a `Cuotas Sociales` y $12.000 a `Abonos de Tenis`. Si el socio usa
dos medios (efectivo + tarjeta) se desglosan también los **medios**, pero
no se duplican los ingresos. Recargos sólo sobre cuota social.

## Estado real y seguridad

- Las migraciones `20261205090000`, `20261205091000` y
  `20261205092000` reflejan guardas **ya instaladas** en producción.
  La `092000` incluye la prohibición anterior de operar cuota+tenis en
  el mismo comprobante: **esa prohibición debe sustituirse**, no mantene­rse
  como requisito comercial.
- `20261205130000_abonos_tenis_cuenta_separada.sql` propone la cuenta
  `4.1.07 Abonos de Tenis`.
- `20261205132000_cobro_unico_social_y_tenis.sql` reemplaza, de forma
  versionada, el bloqueo anterior de `registrar_cobro` y divide los haberes
  del asiento POS, sin cambiar recibos o cobros históricos.
- La rama adapta `recordDuesCollection`, `CollectDuesModal`, vista previa
  y el PDF para la **operación única**. No subdividir un pago real en dos
  `member_payments` ni emitir dos cargos a banco/proveedor.
- Los pagos antiguos que ya combinan cuota y tenis se conservan; sus asientos
  podrían requerir reclasificación documentada, **sin nuevo efectivo**.
- El portal de la rama ofrece cuota y tenis en una operación. El descuento adicional
  de mostrador requiere el mismo permiso que registrar un cobro en Caja. Connect
  guarda el operador, el socio, el importe y el motivo al crear la intención.
  El socio abona el neto liquidado y sus créditos vigentes.
- El portal y Caja también permiten pagar únicamente abonos mensuales de tenis
  ya liquidados, incluso si la ficha está exenta de cuota social. El servidor
  verifica el importe del auxiliar contra el saldo de la ficha o las partidas
  identificadas como tenis. Una diferencia sin explicar impide emitir el QR.
  El comprobante identifica los meses y el ingreso se acredita a Abonos de Tenis.
  Un período mensual que incluye tenis baja por el importe abonado. Un período
  exclusivamente social conserva su saldo, vencimiento y mora.
- Cuando MP aprueba el pago y una obligación cambió de modo que impide aplicarlo,
  el intento conserva el importe aprobado y el identificador del proveedor.
  Administración puede consultarlo en **Socios con app → Pagos de Mercado Pago en
  conciliación**. El socio ve la operación en **Estado Contable**. La imputación o
  devolución requiere verificar el caso. Los avisos repetidos conservan la
  incidencia y el mismo pago.
- Los módulos de pileta, Colonia y reservas tienen circuitos propios:
  el checkout común deberá orquestarlos sin reinterpretar sus importes como
  cuotas sociales.

## Criterios de aceptación

1. Total cobrado = suma de conceptos; un único id de proveedor y único
   ingreso en cuenta bancaria/tesorería.
2. Desglose contable por concepto: Cuotas Sociales, Abonos de Tenis y
   otras cuentas oficiales; un asiento balanceado.
3. Cuota social sin mora de tenis, Colonia ni pileta.
4. Recibo único con renglones de conceptos, importes y períodos.
5. Pago parcial deja saldos abiertos en el concepto correspondiente;
   los anticipos requieren distribución documentada.
6. Confirmación por webhook idempotente: misma operación no vuelve a cobrar.
7. Reintento por error de conexión no crea recibos ni asientos duplicados.
8. Ningún cobro nuevo en producción para probar. Validar en PostgreSQL
   local y con datos ficticios antes de publicación.

## Publicación

El PR permanece en borrador, sin merge ni despliegue. Para publicar deben
aprobar pruebas de Caja, MP, POS, cuotas, tenis, pileta y Colonia,
y comprobarse que la versión de servidor es compatible con el frontend.
El usuario no autorizó staging de Supabase con costo recurrente.

**Fuentes operativas:** Connect y decisiones administrativas registradas;
archivos anteriores sólo para análisis posterior de inactivos/bajas.
