# Jockey Connect

Antes de modificar cuotas, cobranzas, imputaciones, Mercado Pago de cuota, débitos o el modal Cobrar cuota, leé `docs/REGLA_MAESTRA_CUOTAS_Y_COBRANZAS.md`.

Cada mes impago se cobra solo, a la tarifa vigente del catálogo, con el recargo de ese mes. La diferencia contra el saldo de la ficha no es un cargo aparte y no frena el cobro. Un ajuste sin período no es una cuota. El saldo de la ficha no se reescribe para forzar el cierre.

Toda corrección solicitada debe reflejarse en las pantallas y operaciones que consumen ese dato: ficha, padrón y búsqueda, Caja, consulta de deuda, portal del socio, accesos, libros y exportaciones. Antes de darla por terminada, verificá las fuentes persistidas, el refresco de las pantallas abiertas y los datos que usan los documentos nuevos. Una respuesta anterior o un snapshot importado no puede reemplazar una corrección vigente. Los ceros y listas vacías confirmados por la base también deben actualizar la interfaz. Conservá los pagos y documentos históricos; no inventes meses para igualar un saldo con el importe de un cobro.
