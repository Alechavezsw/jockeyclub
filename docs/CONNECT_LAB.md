# Laboratorio de Connect

Estado verificado el **11 de diciembre de 2026**: disponible para pruebas de interfaz y SQL con datos sintéticos. Se reutiliza la instancia existente; no se creó otra base de Supabase.

## Accesos y versiones

| Elemento | Identificación |
|---|---|
| Preview publicado | https://jockeyclub-k3rmxq1os-imedia86-5505s-projects.vercel.app/ |
| Alias de la rama | https://jockeyclub-git-staging-connect-lab-imedia86-5505s-projects.vercel.app/ |
| Rama de código | `staging/connect-lab` |
| Código base | `fc693f490bbfa049569e66d6e96a0fd8a0071746`, main observado al iniciar |
| Código compilado del preview | `5cd6ab01e7063ec5b989d99802ee7b5457688a86` |
| Deployment | `dpl_3ktP8ryktL8cbZnCq8eVe6YJNdSg`, READY, Preview |
| Rama Supabase existente | `connect-pr172-schema-validation` |
| Proyecto Supabase del laboratorio | `rkvjhezmkluimwoazpzo` |
| Proyecto de producción, excluido de las escrituras | `papdsxgcvyncdxdvbdaa` |
| Marcador interno | `app_private.connect_lab_environment` |

Los commits posteriores que agregan este registro y los SQL no alteran el bundle ya publicado. El acceso del preview sigue protegido por Vercel SSO. Se conservaron los cinco usuarios sintéticos existentes; no se crearon usuarios ni se cambiaron sus contraseñas. No se verificó una sesión completa de navegador con esas credenciales.

## Aislamiento aplicado

La rama tiene tres variables propias, limitadas a **Preview + staging/connect-lab**: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` y `VITE_CONNECT_LAB=true`. La URL y la clave pública del bundle servido se verificaron contra el proyecto de pruebas. Las 21 variables previas del proyecto Vercel se mantuvieron iguales.

La interfaz muestra **ENTORNO DE PRUEBAS · Datos ficticios**. El prebuild rechaza una compilación de esta rama sin el indicador o con un destino distinto. El cliente no se crea si la configuración del laboratorio es inválida y no habilita el modo demo como reemplazo.

El transporte del cliente rechaza cualquier otro origen y todas las rutas de Edge Functions. Por eso no se puede ejecutar desde este preview un cobro externo de Mercado Pago, enviar correo o invocar otras funciones Edge. Auth, SQL mediante PostgREST y Storage del proyecto de pruebas siguen disponibles.

Este bloqueo corresponde al cliente web. **No se reemplazaron las Edge Functions que ya existían en la rama** y no se certificaron sus endpoints para pruebas directas. Cualquier ensayo futuro de proveedores requiere preparar primero un entorno sandbox específico. No usar tokens ni cuentas reales.

La base quedó con cero trabajos cron, cero secretos en Vault, cero funciones SQL con llamadas salientes o referencias a la base productiva y cero triggers salientes. Se excluyeron el cron de reconciliación MP y la función/trigger de bienvenida que contenían una URL de producción.

El autodeploy de `staging/connect-lab` está deshabilitado en `vercel.json`. Cada nueva vista previa se publica deliberadamente con destino Preview, después de revisar sus variables. No se modificaron dominios ni protección SSO de producción.

## Actualización de la base

Se compararon los catálogos reales de producción y laboratorio. La actualización fue de estructura y funciones: no se importaron padrones, transacciones, asociaciones LILA ni semillas con números de socios reales.

La sincronización aplicó, en una transacción:

- 13 tablas y 15 columnas nuevas.
- 103 funciones nuevas o actualizadas. Las 103 definiciones coincidieron con sus hashes de origen al finalizar esta etapa.
- 71 restricciones, nueve índices adicionales y siete triggers.
- 132 políticas nuevas o modificadas, junto con los permisos correspondientes.

Las tablas nuevas quedaron con RLS. En la tabla pública `club_event_zones`, los clientes anon y authenticated recibieron sólo SELECT; no se trasladaron permisos de TRUNCATE, TRIGGER, REFERENCES o MAINTAIN. Se conservaron cuatro protecciones RLS del laboratorio que son más estrictas que el esquema de producción.

Se incorporó el catálogo no personal `member_tiers` vigente: 19 categorías. Esto permite cotizar con el catálogo real, sin utilizar importes inventados como sustituto de configuración faltante.

### Diferencia de código y base detectada: PR #214

El código integrado contiene `20261210203115_reincorporacion_cuota_uniforme_sin_recargo.sql`, pero esta migración no aparecía en el historial productivo consultado y las funciones productivas aún calculaban recargo en la actualización de reincorporación.

Se aplicó **sólo en el laboratorio**, después de sincronizar el esquema. Sus cuatro funciones modificadas y la función nueva `freeze_reinstatement_update` son una diferencia esperada frente al snapshot productivo. No confundir el merge del código con la aplicación de la migración en producción.

Este pendiente productivo está identificado; **esta tarea no publicó esa migración en la base real**.

### Estado MIGRATIONS_FAILED

Supabase conserva `MIGRATIONS_FAILED` del intento histórico de reconstrucción del 7 de diciembre, mientras que la instancia está `ACTIVE_HEALTHY`. Se actualizó y verificó el esquema manualmente; no se falseó el historial ni se cambió ese diagnóstico de la plataforma.

**No fusionar, resetear ni rebasar automáticamente esta rama Supabase hacia producción.** El laboratorio contiene estructura reconstruida, datos sintéticos y diferencias intencionales de aislamiento.

## Pruebas ejecutadas

| Prueba | Resultado |
|---|---|
| Guardias de cliente/build y pruebas existentes de entrada | 7 aprobadas |
| Build del laboratorio | Aprobado |
| Preview servido | READY; HTML y chunks revisados respondieron 200 |
| Destino del bundle | Ref de staging y clave pública correctas; sin ref productivo en el módulo de configuración |
| Reincorporación de octubre | Cuota sintética original de $60.000 cotiza a $70.000, mora $0 y ajuste $10.000 |
| Consulta de reincorporación | No modifica socio, libro, obligaciones ni auxiliar |
| Cobro mixto por RPC real | $77.000: $20.000 efectivo y $57.000 tarjeta sintética |
| Contabilidad del mixto | Un recibo, una imputación, un asiento; debe y haber por $77.000 |
| Reintento idéntico | Mismos IDs y snapshots; sin nuevos registros |
| Rollback | Completo; cero socios, cobros, auxiliares, planes o ejercicio temporal del ensayo |
| Permisos anónimos relevantes | Sin ejecución de cobro/reincorporación y sin TRUNCATE en zonas |

El cobro mixto probó una cuota ordinaria de $70.000 y su recargo habitual de $7.000 al 11 de diciembre. La regla especial de reincorporación se probó aparte y sin recargo. No hubo procesamiento bancario ni movimiento de dinero real.

El SQL usa un actor sintético existente y claims locales de transacción. Conserva los triggers y permisos internos de las RPC. Esto verifica lógica SQL y contable; **no equivale a probar una sesión Auth/PostgREST completa ni toda la RLS desde un navegador**.

La comprobación posterior dejó los mismos **16 socios ficticios, cinco perfiles y suma de saldos de $1.000** que había antes del ensayo. Las 145 tablas de aplicación, incluyendo el marcador del laboratorio, tienen RLS.

## Alcance pendiente

No se ejecutó una nueva operación completa de Colonia, reservas o pileta en este turno. Tampoco se ensayaron cobros reales de Mercado Pago, correos, otros proveedores o la sesión completa de interfaz. Las pruebas aprobadas no certifican toda la suite histórica de Connect.

Los controles de seguridad, rendimiento y salud de Supabase terminaron. Persisten avisos heredados, documentados en el JSON de evidencia:

- La vista `reservation_occupancy` conserva semántica SECURITY DEFINER. [Explicación del diagnóstico](https://supabase.com/docs/guides/database/database-linter?lint=0010_security_definer_view).
- Hay funciones SECURITY DEFINER ejecutables según sus permisos actuales, funciones sin search_path fijo, extensiones en public y políticas permisivas múltiples. Deben revisarse por contrato funcional; no se aplicaron revocaciones indiscriminadas.
- La protección de contraseñas filtradas permanece deshabilitada. [Documentación](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection).

El entorno mantiene únicamente datos ficticios y la vista previa está protegida. No se declara una auditoría de seguridad completa ni una certificación de producción.

## Cómo continuar

1. Registrar qué cambio concreto se probará y el SHA de main tomado como base.
2. Actualizar el código de `staging/connect-lab` conservando las guardias, el banner y sus variables específicas.
3. Comparar el esquema antes de aplicar SQL. No ejecutar a ciegas todo el historial: contiene reparaciones de datos y llamadas hardcodeadas a producción.
4. Crear sólo fixtures inventados e identificables. Evitar importar datos personales, pagos reales, números de tarjetas o credenciales productivas.
5. Ejecutar las pruebas dentro de transacciones reversibles cuando sea posible; verificar después ausencia de residuos y duplicados.
6. Publicar manualmente un Preview y comprobar el destino en el bundle compilado.
7. Registrar resultado, versión y fecha de uso. Evaluar continuidad al cerrar la tanda de pruebas; una rama activa sigue siendo facturable aunque no se use.

## Evidencia y SQL

- [Evidencia estructurada](evidence/connect-lab-20261211.json).
- [Marcador inicial](../scripts/staging/bootstrap-lab.sql): ya aplicado, no es un paso de cada prueba.
- [Sincronización de esquema](../scripts/staging/schema-sync-20261211.sql): ya aplicada; no es una migración de producción ni debe repetirse sin comparación.
- [Catálogo de tarifas](../scripts/staging/seed-tariff-catalog.sql).
- [Migración #214 limitada al laboratorio](../scripts/staging/apply-main-214.sql).
- [Smoke transaccional](../scripts/staging/smoke.sql): ejecutarlo completo en la misma conexión, con detención al primer error. Finaliza con ROLLBACK. Las secuencias PostgreSQL pueden consumir números aun al revertir; no resetearlas para ocultar huecos.

Los SQL llevan una guarda contra el marcador privado y el ref de staging. No se agregaron a `supabase/migrations`, por lo que no deben entrar en la publicación automática de producción.

