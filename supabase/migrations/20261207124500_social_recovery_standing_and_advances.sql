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

-- Dinero ya acreditado: se registra la revisión sin cancelar ni inventar cuotas.
-- Sólo para una intención social incompatible con el estado de recuperación.
create or replace function app_private.social_recovery_approved_conflict(p_meta jsonb,p_kind text,p_intent_meta jsonb,p_member_id uuid)
returns boolean language plpgsql stable set search_path = '' as $function$
declare
  items jsonb;
  item jsonb;
  d date;
  scope text := coalesce(p_intent_meta->>'chargeScope','');
  m public.members;
begin
  if p_kind not in ('dues','subscription') or not app_private.social_recovery_tracked(p_meta) then return false; end if;
  if scope='abono_tenis' then return false; end if;
  if scope in ('cuenta_colonia','cuenta_pileta','social_tenis') then
    items := p_intent_meta#>'{chargeBreakdown,items}';
    if jsonb_typeof(items)='array' then
      select coalesce(jsonb_agg(x),'[]'::jsonb) into items
      from jsonb_array_elements(items) x where x->>'scope'='cuota_social';
      if jsonb_array_length(items)=0 and scope in ('cuenta_colonia','cuenta_pileta')
         and coalesce(p_intent_meta->>'socialAmount','0') ~ '^[0-9]+(\.[0-9]+)?$'
         and coalesce(p_intent_meta->>'socialAmount','0')::numeric<=0.009 then return false; end if;
    end if;
  else
    items := p_intent_meta->'schedule';
  end if;
  if p_kind='subscription' and app_private.social_recovery_period_blocked(p_meta,public.club_today()) then return true; end if;
  if jsonb_typeof(items) is distinct from 'array' or jsonb_array_length(items)=0 then
    return app_private.social_recovery_period_blocked(p_meta,public.club_today());
  end if;
  select * into strict m from public.members where id=p_member_id;
  for item in select value from jsonb_array_elements(items) loop
    begin
      d := (item->>'dueOn')::date;
    exception when others then
      return true;
    end;
    if d is null then return true; end if;
    if app_private.social_recovery_period_blocked(p_meta,d)
       and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=d and g.capital>0.009) then
      return true;
    end if;
  end loop;
  return false;
end;
$function$;
revoke all on function app_private.social_recovery_approved_conflict(jsonb,text,jsonb,uuid) from public,anon,authenticated;

do $patch$
declare
  v_definition text := pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  v_anchor text := $anchor$  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;$anchor$;
  v_replacement text := $replacement$  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;

  -- recovery_mp_approved_v1: preservar la acreditación y derivar a conciliación.
  if v_intent.kind in ('dues','subscription') and v_intent.member_id is not null then
    select * into v_member from public.members where id=v_intent.member_id for update;
    if found and app_private.social_recovery_approved_conflict(v_member.meta,v_intent.kind,v_intent.meta,v_member.id) then
      update public.mp_intents set meta=coalesce(meta,'{}'::jsonb)||jsonb_build_object(
        'reconciliationState','pending','reconciliationReason','Período social en recuperación; verificar destino de pago acreditado',
        'socialRecoveryConflict',true,'reconciliationAt',now())
      where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload)
      values('mp_social_recovery_reconciliation_pending','mp_intents',v_intent.id,jsonb_build_object(
        'providerPaymentId',p_provider_payment_id,'amount',v_amount,'member',v_intent.member_number,'currency','ARS'));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end if;
  end if;$replacement$;
begin
  if position('recovery_mp_approved_v1' in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,v_anchor,'')))/length(v_anchor) <> 1 then
    raise exception 'No coincide apply_mp_approved_payment; revisar la versión antes de publicar.';
  end if;
  execute replace(v_definition,v_anchor,v_replacement);
end;
$patch$;
