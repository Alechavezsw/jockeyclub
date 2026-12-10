-- Rendimiento con muchos usuarios del panel a la vez.
-- Las reglas de acceso llamaban a has_staff_access(), has_accounting_access(), etc.
-- una vez POR FILA (cada llamada ~8-10 ms: 3.000 mensajes = 30 s por consulta).
-- Envueltas en (select …) Postgres las calcula una sola vez por consulta.
-- Mismo criterio de acceso: no cambia quién ve ni quién escribe qué.
-- Validado en producción (10/12/2026, solo lectura): 189 expresiones x 9 perfiles
-- (superadmin, admin, admin_employee, accountant, cashier, gate_operator,
-- pool_operator, socio, anónimo), 0 diferencias.
--
-- Cada ALTER POLICY espera como máximo 2 s el lock de la tabla y reintenta,
-- para no encolar las consultas del panel detrás de la migración.

create or replace function pg_temp.wrap_policy_helpers(p_tables text[], p_exclude boolean default false)
returns integer
language plpgsql
as $fn$
declare
  pat constant text := '(?<!SELECT )(\m(?:has_staff_access|has_accounting_access|has_admin_access|is_cashier_desk|can_read_member_cards|has_club_snapshot_access)\(\)|"current_role"\(\)|\m(?:has_capability|user_has_role)\(''[a-z_.]+''::text\))';
  r record;
  nq text;
  nc text;
  stmt text;
  tries int;
  n int := 0;
begin
  for r in
    select tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and ((not p_exclude and tablename = any (p_tables)) or (p_exclude and tablename <> all (p_tables)))
    order by array_position(p_tables, tablename::text), tablename, policyname
  loop
    nq := regexp_replace(r.qual, pat, '( SELECT \1)', 'g');
    nc := regexp_replace(r.with_check, pat, '( SELECT \1)', 'g');
    continue when nq is not distinct from r.qual and nc is not distinct from r.with_check;
    stmt := format('alter policy %I on public.%I', r.policyname, r.tablename)
      || case when nq is not null then format(' using (%s)', nq) else '' end
      || case when nc is not null then format(' with check (%s)', nc) else '' end;
    tries := 0;
    loop
      begin
        perform set_config('lock_timeout', '2s', true);
        execute stmt;
        exit;
      exception when lock_not_available then
        tries := tries + 1;
        if tries >= 15 then raise; end if;
        -- Desde el 3er intento: cancela sólo LECTURAS del panel (PostgREST) que
        -- tienen tomada la tabla. Nunca escrituras ni RPC (cobros). El panel las
        -- vuelve a pedir en su próximo refresco.
        if tries >= 3 then
          begin
            perform pg_cancel_backend(l.pid)
            from pg_locks l
            join pg_stat_activity a on a.pid = l.pid
            where l.relation = format('public.%I', r.tablename)::regclass
              and l.granted
              and l.mode = 'AccessShareLock'
              and l.pid <> pg_backend_pid()
              and a.state = 'active'
              and a.query ~ '^WITH pgrst_source AS \( SELECT "public"\.'
              and not exists (
                -- Ni una escritura: sin bloqueos de escritura sobre tablas y sin
                -- número de transacción asignado (se asigna al primer cambio).
                select 1 from pg_locks w
                where w.pid = l.pid
                  and (w.locktype = 'transactionid'
                    or (w.locktype = 'relation'
                      and w.mode in ('RowExclusiveLock', 'ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock')))
              );
          exception when insufficient_privilege then null;
          end;
        end if;
        perform pg_sleep(0.3);
      end;
    end loop;
    n := n + 1;
  end loop;

  -- Nada sin envolver en las tablas tratadas: si quedó algo, se revierte todo.
  if exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and ((not p_exclude and tablename = any (p_tables)) or (p_exclude and tablename <> all (p_tables)))
      and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ pat
  ) then
    raise exception 'Quedaron reglas sin envolver';
  end if;
  return n;
end;
$fn$;

-- Tanda 1: mensajes (la consulta que hoy satura la base).
do $$ begin perform pg_temp.wrap_policy_helpers(array['messages']); end $$;

create index if not exists messages_sender_created_idx on public.messages (sender_key, created_at desc);
create index if not exists messages_recipient_created_idx on public.messages (recipient_key, created_at desc);
