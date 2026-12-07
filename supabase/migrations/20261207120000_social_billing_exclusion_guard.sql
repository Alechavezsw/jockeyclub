-- Protección de titulares activos que conservan deuda histórica sin nuevas cuotas sociales.
-- No modifica socios, saldos ni períodos existentes. No es member_is_dues_exempt.
do $migration$
declare
  v_definition text;
  v_anchor text := $anchor$    raise exception 'Sin permiso para imputar cuotas';
  end if;$anchor$;
  v_guard text := $guard$

  -- social_billing_exclusion_guard
  if exists (
    select 1
    from jsonb_array_elements(coalesce(p_deltas, '[]'::jsonb)) e
    join public.members m on m.member_number = e->>'memberId'
    where coalesce((e->>'amount')::numeric, 0) > 0
      and not public.member_delta_is_add_on_only(p_deltas, m.member_number)
      and (
        m.meta->'socialBillingExcluded' = 'true'::jsonb
        or (m.meta ? 'socialBillingResumeFrom' and (
          coalesce(m.meta->>'socialBillingResumeFrom', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
          or not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end) per)
          or exists (
            select 1 from jsonb_array_elements(case when jsonb_typeof(e->'periods') = 'array' then e->'periods' else '[]'::jsonb end) per
            where coalesce(per->>'dueOn', '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$'
              or left(per->>'dueOn', 7) < m.meta->>'socialBillingResumeFrom'
          )
        ))
      )
  ) then
    raise exception 'El lote incluye cuota social de un titular excluido. Actualice el padrón y vuelva a generar.';
  end if;
$guard$;
begin
  select pg_get_functiondef('public.apply_member_balance_deltas(jsonb)'::regprocedure)
    into v_definition;
  if position('social_billing_exclusion_guard' in v_definition) > 0 then
    return;
  end if;
  if position(v_anchor in v_definition) = 0 then
    raise exception 'No se encontró el anclaje esperado de apply_member_balance_deltas';
  end if;
  execute replace(v_definition, v_anchor, v_anchor || v_guard);
end;
$migration$;

-- La marca es administrativa. Un guardado normal no puede perderla por omisión.
create or replace function app_private.guard_social_billing_exclusion()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $function$
declare
  v_old jsonb := 'false'::jsonb;
  v_new jsonb;
  v_previous_resume jsonb;
  v_resume text;
begin
  if tg_op = 'UPDATE' then
    v_old := coalesce(old.meta->'socialBillingExcluded', 'false'::jsonb);
    v_previous_resume := old.meta->'socialBillingResumeFrom';
    if old.meta ? 'socialBillingExcluded'
      and not (coalesce(new.meta, '{}'::jsonb) ? 'socialBillingExcluded') then
      new.meta := coalesce(new.meta, '{}'::jsonb) ||
        jsonb_build_object('socialBillingExcluded', v_old);
    end if;
  end if;
  v_new := coalesce(new.meta->'socialBillingExcluded', 'false'::jsonb);
  if v_new not in ('true'::jsonb, 'false'::jsonb) then
    raise exception 'socialBillingExcluded debe ser booleano';
  end if;
  if v_new is distinct from v_old and not (
    (auth.uid() is not null and (
      public.user_has_role('superadmin') or public.current_role() = 'superadmin'
    ))
    or (auth.uid() is null and (
      coalesce(auth.role(), '') = 'service_role'
      or session_user in ('postgres', 'supabase_admin')
    ))
  ) then
    raise exception 'Solo un superadministrador puede cambiar la exclusión de cuota social.'
      using errcode = '42501';
  end if;
  -- Una transición autorizada abre el circuito desde el mes siguiente.
  if v_old = 'true'::jsonb and v_new = 'false'::jsonb then
    v_resume := to_char(date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires') + interval '1 month', 'YYYY-MM');
    if coalesce(v_previous_resume #>> '{}', '') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      v_resume := greatest(v_resume, v_previous_resume #>> '{}');
    end if;
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('socialBillingResumeFrom', v_resume);
  elsif v_previous_resume is not null then
    if new.meta ? 'socialBillingResumeFrom' and new.meta->'socialBillingResumeFrom' is distinct from v_previous_resume then
      raise exception 'No se puede alterar el período de retorno social.';
    end if;
    new.meta := coalesce(new.meta, '{}'::jsonb) || jsonb_build_object('socialBillingResumeFrom', v_previous_resume);
  elsif new.meta ? 'socialBillingResumeFrom' then
    raise exception 'El período de retorno social se establece al cerrar la recuperación.';
  end if;
  return new;
end;
$function$;
revoke execute on function app_private.guard_social_billing_exclusion() from public, anon, authenticated;
drop trigger if exists trg_guard_social_billing_exclusion on public.members;
create trigger trg_guard_social_billing_exclusion
before insert or update of meta on public.members
for each row execute function app_private.guard_social_billing_exclusion();
