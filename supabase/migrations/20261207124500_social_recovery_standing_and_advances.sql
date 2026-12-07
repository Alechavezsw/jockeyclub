-- Ajuste limitado a socios recuperados: no modifica datos al instalarse.
create or replace function app_private.social_recovery_tracked(p_meta jsonb)
returns boolean language sql immutable set search_path = '' as $function$
  select coalesce(p_meta->'socialBillingExcluded'='true'::jsonb,false)
    or coalesce(p_meta ? 'socialBillingResumeFrom',false);
$function$;
create or replace function app_private.social_recovery_period_blocked(p_meta jsonb,p_due date)
returns boolean language sql stable set search_path = '' as $function$
  select coalesce(p_meta->'socialBillingExcluded'='true'::jsonb,false)
    or (coalesce(p_meta ? 'socialBillingResumeFrom',false) and (
      p_due is null or coalesce(p_meta->>'socialBillingResumeFrom','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      or to_char(p_due,'YYYY-MM') < p_meta->>'socialBillingResumeFrom'));
$function$;
revoke all on function app_private.social_recovery_tracked(jsonb) from public,anon,authenticated;
revoke all on function app_private.social_recovery_period_blocked(jsonb,date) from public,anon,authenticated;

-- Valida antes de emitir una NUEVA preferencia MP. No interviene en webhooks ni dinero acreditado.
create or replace function public.assert_social_recovery_checkout(p_member_id uuid,p_items jsonb,p_subscription boolean default false)
returns void language plpgsql stable security definer set search_path = '' as $function$
declare
  m public.members;
  item jsonb;
  d date;
begin
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select * into strict m from public.members where id=p_member_id;
  if not app_private.social_recovery_tracked(m.meta) then return; end if;
  if p_subscription and app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
    raise exception 'La cuota social todavía está en recuperación.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then
    if app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
      raise exception 'Seleccioná obligaciones sociales registradas, no un nuevo adelanto.';
    end if;
    return;
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if coalesce(item->>'scope','cuota_social') <> 'cuota_social' then continue; end if;
    d := (item->>'dueOn')::date;
    if app_private.social_recovery_period_blocked(m.meta,d)
      and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=d and g.capital>0.009) then
      raise exception 'El período seleccionado no está habilitado para nueva cuota social.';
    end if;
  end loop;
end;
$function$;
revoke all on function public.assert_social_recovery_checkout(uuid,jsonb,boolean) from public,anon,authenticated;
grant execute on function public.assert_social_recovery_checkout(uuid,jsonb,boolean) to service_role;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.member_social_standing(uuid)'::regprocedure);
  v_anchor text := $anchor$  if public.member_is_amet_dues(v_member) then
    v_day := 18;
  end if;$anchor$;
  v_replacement text := $replacement$  if public.member_is_amet_dues(v_member) then
    v_day := 18;
  end if;

  -- recovery_standing_v1: solo obligaciones existentes; nunca inferir un mes excluido.
  if app_private.social_recovery_tracked(v_member.meta) then
    select min(g.due_on), count(*) filter (where g.due_on < v_today)::int
      into v_cursor, v_months
    from app_private.gate_social_periods(v_member) g
    where v_member.outstanding_balance > 0.009 and g.capital > 0.009
      and not exists (
        select 1 from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id=fp.agreement_id
        where fp.member_id=v_member.id and fp.due_on=g.due_on and fa.status='active'
      );
    if v_cursor is null and coalesce(v_member.meta->'socialBillingExcluded','false'::jsonb) <> 'true'::jsonb
       and coalesce(v_member.meta->>'socialBillingResumeFrom','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       and left(v_member.meta->>'socialBillingResumeFrom',4) <> '0000' then
      v_cursor := greatest(date_trunc('month',v_today)::date,(v_member.meta->>'socialBillingResumeFrom'||'-01')::date) + (v_day-1);
      if v_cursor < v_today then
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
      end if;
      while v_guard < 36 and public.member_social_month_fully_covered(p_member_id,to_char(v_cursor,'YYYY-MM')) loop
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
        v_guard := v_guard+1;
      end loop;
    end if;
    return jsonb_build_object('nextDue',v_cursor,'overdueSince',case when v_cursor<v_today then v_cursor end,
      'monthsBehind',coalesce(v_months,0),'hold',false);
  end if;$replacement$;
begin
  if position($marker$recovery_standing_v1$marker$ in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide el anclaje de public.member_social_standing(uuid); revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.cobro_apply_social_advance(uuid,uuid,numeric,jsonb,date)'::regprocedure);
  v_anchor text := $anchor$    v_due := v_due_text::date;
    if date_trunc('month', v_due) <= date_trunc('month', coalesce(p_paid, current_date)) then
      continue;
    end if;$anchor$;
  v_replacement text := $replacement$    v_due := v_due_text::date;
    if date_trunc('month', v_due) <= date_trunc('month', coalesce(p_paid, current_date)) then
      continue;
    end if;
    -- recovery_advance_v1: no crear períodos; conservar efectivo restante para el circuito existente.
    if exists(select 1 from public.members m where m.id=p_member_id
      and app_private.social_recovery_period_blocked(m.meta,v_due)) then
      continue;
    end if;$replacement$;
begin
  if position($marker$recovery_advance_v1$marker$ in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide el anclaje de public.cobro_apply_social_advance(uuid,uuid,numeric,jsonb,date); revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.cobro_assert_due_ons_collectable(uuid,jsonb,jsonb,numeric)'::regprocedure);
  v_anchor text := $anchor$    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);$anchor$;
  v_replacement text := $replacement$    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);
    -- recovery_collection_v1: permite deuda registrada; no un mes nuevo durante recuperación.
    if app_private.social_recovery_period_blocked(v_meta,v_due) and v_open <= 0.009
      and not exists(select 1 from public.members m cross join lateral app_private.gate_social_periods(m) g
        where m.id=p_member_id and g.due_on=v_due and g.capital>0.009) then
      raise exception 'Ese período no está habilitado para generar cuota social. Seleccioná deuda existente o pago a cuenta.';
    end if;$replacement$;
begin
  if position($marker$recovery_collection_v1$marker$ in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide el anclaje de public.cobro_assert_due_ons_collectable(uuid,jsonb,jsonb,numeric); revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure);
  v_anchor text := $anchor$    if v_advance_due > public.cobro_current_month_due(v_today) then
      v_advance_due := null;$anchor$;
  v_replacement text := $replacement$    -- recovery_unallocated_v1: usar la ruta existente de crédito libre, no asignar un mes excluido.
    if v_advance_due > public.cobro_current_month_due(v_today)
       or app_private.social_recovery_period_blocked(v_member.meta,v_advance_due) then
      v_advance_due := null;$replacement$;
begin
  if position($marker$recovery_unallocated_v1$marker$ in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide el anclaje de public.registrar_cobro(uuid,numeric,jsonb,text); revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.impute_dues_account_payment(uuid,uuid,numeric,jsonb,date,boolean)'::regprocedure);
  v_anchor text := $anchor$      v_due := v_due_text::date;
      if date_trunc('month', v_due) > date_trunc('month', coalesce(p_paid, current_date)) then
        continue;
      end if;$anchor$;
  v_replacement text := $replacement$      v_due := v_due_text::date;
      if date_trunc('month', v_due) > date_trunc('month', coalesce(p_paid, current_date)) then
        continue;
      end if;
      -- recovery_imputation_v1: el dinero aprobado sigue su circuito, sin inventar meses excluidos.
      if exists(select 1 from public.members m where m.id=p_member_id and app_private.social_recovery_period_blocked(m.meta,v_due)
        and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=v_due and g.capital>0.009)) then
        continue;
      end if;$replacement$;
begin
  if position($marker$recovery_imputation_v1$marker$ in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide el anclaje de public.impute_dues_account_payment(uuid,uuid,numeric,jsonb,date,boolean); revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;
