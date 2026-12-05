# Caja y liquidación — protecciones de cobro y saldos a favor (05/12/2026)

## Alcance de esta rama

Se versionan **dos correcciones de funciones SQL ya instaladas y verificadas en el proyecto Supabase** y se elimina del payload frontend el cálculo inferido `bakedSurcharge`.

**No se migran datos personales ni se incluyen scripts masivos de regularización de socios.** Los ajustes históricos de cuotas y recibos son operaciones administrativas separadas, auditadas en base de datos. Esta rama tampoco genera pagos, asientos, cuotas ni modifica saldos existentes.

## Archivos

- `supabase/migrations/20261205090000_guard_baked_surcharge.sql`: `registrar_cobro` ignora el recargo supuesto enviado por el cliente. La mora legítima se determina por período del lado servidor.
- `supabase/migrations/20261205091000_liquidacion_credito_y_saldo.sql`: `apply_member_balance_deltas` copia al resumen `unpaidCapital` solamente el capital abierto real y bloquea la liquidación de dos o más meses del **mismo socio con saldo a favor** dentro del mismo lote.
- `src/domain/members/memberPayments.js`: `cobroPeriods` ya no envía `bakedSurcharge` derivado de `saldo ficha − meses del recibo`.
- `src/domain/members/memberPayments.test.js`: regresión que rechaza esa propiedad y comprueba que la mora del período sigue separada.

## Versiones verificadas en producción

| Función | Hash previo MD5 | Hash aplicado MD5 |
|---|---|---|
| `public.registrar_cobro` | `f3161b8166228284cbaf0e9f109fa840` | `5f33dc06ed095fbd92037c82b1e0ccb2` |
| `public.apply_member_balance_deltas` | `4faa18c6f2fa270281313498b13a7cbb` | `3ac019da06b1ea0e0bc878b3477dc767` |

Las migraciones son idempotentes **solo** si la base tiene el hash previo exacto o ya tiene el hash aplicado. Ante otra versión, **fallan sin sustituirla**. No deshabilitan RLS, triggers, privilegios ni controles financieros.

Consulta de verificación solo lectura:

```sql
select n.nspname as schema_name, p.proname as function_name,
       md5(pg_get_functiondef(p.oid)) as definition_md5
from pg_proc p
join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public'
  and p.proname in ('registrar_cobro','apply_member_balance_deltas')
order by p.proname;
```

## Comportamiento requerido y escenarios de regresión

1. Cuota social con períodos abiertos: cobrar capital y el 10 % que corresponda al mes, sin transformar diferencias históricas de ficha en recargo.
2. Saldo a favor de $40.000, cuota individual de $40.000: al liquidar enero corresponde saldo a cobrar $0 y crédito restante $0; **no es un nuevo ingreso de Caja**.
3. Saldo a favor de $70.000, cuota individual de $40.000: enero $0 a cobrar y quedan $30.000; siguiente cuota de $40.000 requeriría $10.000. Respetar tarifas vigentes reales.
4. Saldo a favor de $44.000 con enero ya cubierto, cuota familiar de febrero $70.000: el primer mes a liquidar es febrero, $26.000 exigibles.
5. En lotes con varios socios, cada crédito se aplica **solo** a su propio titular. Si se incluyen varios meses para el mismo titular con crédito, **rechazar atómicamente** la operación y dividirla en meses individuales.
6. Los anticipos legítimos trazados por `dues_imputations` no deben duplicarse, ni desaparecer; abono de tenis y cuota social deben mantener scopes separados.
7. Pago parcial, transferencia, débito, crédito POS y medio mixto: total del recibo, monto imputado, asiento y deuda pendiente deben coincidir; no inventar un nuevo cobro.

## Estado y advertencias

- Las dos funciones SQL están ya aplicadas en Supabase, pero **no se debe correr la migración otra vez como una corrección de datos**: ya no modifica registros.
- Frontend modificado **solo en esta rama**; no hay despliegue de web por este PR.
- No se han ejecutado pruebas integrales de Caja, POS y liquidación en staging a partir de este PR. Ejecutar Vitest/CI y pruebas manuales antes de merge.
- El rechazo de lote multimesual con crédito es una medida de seguridad: no implementa por sí solo un prorrateo automático y exige liquidar esos meses secuencialmente.
- Hay diferencias históricas entre auxiliar y ficha que requieren conciliación sustentada, no cancelación automática. Los saldos a favor confirmados se deben preservar.

## Publicación y reversión

1. Guardar esquema y definiciones de funciones en staging; ejecutar las dos migraciones y verificar hashes.
2. Ejecutar `npm test` y probar flujos de Caja y liquidación anteriores. Revisar la importación de `memberPayments.js` y el modal de cobro.
3. Abrir el PR para revisión. Publicar primero backend compatible, luego frontend. No hacer merge/despliegue automático sin comprobar staging.
4. Ante fallo, **no borrar pagos ni reimputar recibos**. Recuperar funciones desde definiciones de respaldo revisadas, con transacción y auditoría de despliegue; revertir frontend por commit. Un revert de Git por sí solo **no revierte** la función ya instalada en Supabase.

Todos los ejemplos monetarios de esta nota son escenarios de prueba, no acciones sobre cuentas reales.
