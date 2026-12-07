-- Definiciones SQL del circuito vigente, sin filas ni datos de socios; fixture aislado 2026-12-07.
CREATE OR REPLACE FUNCTION app_private.gate_social_periods(holder members)
 RETURNS TABLE(due_on date, capital numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  obligation record;
  clearance record;
  budget jsonb := '{}';
  available numeric;
  applied numeric;
begin
  if public.member_id_is_dues_exempt(holder.id) then return; end if;
  for obligation in
  with lines as (
    select date_trunc('month', line_date)::date as month, greatest(0,pending) as pending, greatest(0,amount,pending) as billed,
      case when upper(trim(type_label))='CUOTA' then upper(trim(description)) else upper(trim(type_label)) end ~ '^(CUOTA([ _]+SOCIAL|[ (]+(SOCIO[ _(]+(FAMILIAR|INDIVIDUAL)|AMET|FAMILIAR|INDIVIDUAL))|SOCIO[ _(]+(FAMILIAR|INDIVIDUAL)|AMET([ (]|$)|FAMILIAR$|INDIVIDUAL$)'
        and concat_ws(' ',type_label,description) !~* '(tenis|tennis|pileta|colonia|reserva|actividad|invitado|inscrip|recargo)' as social,
      type_label ~* '(tenis|tennis)' as tennis
    from public.fee_ledger_lines
    where member_number = holder.member_number and line_date > date '1900-01-10'
  ), fees as (
    select month, bool_or(social) as has_social,
      coalesce(sum(pending) filter (where social),0) as social,
      coalesce(sum(pending) filter (where tennis),0) as tennis,
      coalesce(sum(billed) filter (where social or tennis),0) as billed,
      coalesce(sum(pending) filter (where not social),0) as other
    from lines group by month
  ), periods as (
    select date_trunc('month',p.due_on)::date as month, sum(p.capital_open) as opened, sum(p.capital) as original, min(p.due_on) as recorded_due,
      -- Una liquidación puede incluir tenis. Solo la base social documentada o el
      -- acuerdo social vigente identifican capital cuando falta la línea auxiliar.
      sum(greatest(0, p.capital_open - greatest(0, p.capital -
        greatest(coalesce(p.late_base,0), coalesce(frozen.capital_authorized,0))))) as social
    from public.member_dues_periods p
    left join lateral (
      select max(f.capital_authorized) as capital_authorized
      from public.member_dues_frozen_periods f
      join public.member_dues_frozen_agreements a on a.id=f.agreement_id and a.status='active'
      where f.member_id=p.member_id and f.due_on=p.due_on
    ) frozen on true
    where p.member_id=holder.id and p.due_on > date '1900-01-10'
    group by date_trunc('month',p.due_on)::date
  ), amounts as (
    select month, periods.recorded_due,
      case when fees.has_social then least(fees.social,
        case when periods.opened is null then greatest(0,holder.outstanding_balance)
        when periods.original >= fees.billed then greatest(0,periods.opened-fees.tennis)
        else periods.opened end)
      when periods.opened is not null then least(periods.social,greatest(0,periods.opened-coalesce(fees.other,0)))
      else 0 end as capital
    from fees full join periods using (month)
  )
  select month + case when public.member_is_amet_dues(holder) then 17 else 9 end as deadline,
    amounts.recorded_due, amounts.capital
  from amounts
  where amounts.capital > 0.009
    and not public.member_social_month_fully_covered(holder.id,to_char(month,'YYYY-MM'))
  order by month
  loop
    due_on := obligation.deadline;
    capital := obligation.capital;
    if holder.meta ?| array['adminOperationalClear','adminOperationalClears'] then
      for clearance in select * from public.cobro_admin_clear_rows(holder.meta) order by clear_key loop
        if public.cobro_clear_covers_due(coalesce(obligation.recorded_due,due_on),
             clearance.due_on,clearance.through_due,clearance.period_due_ons) then
          available := coalesce((budget->>clearance.clear_key)::numeric,clearance.amount);
          applied := least(available,capital);
          budget := jsonb_set(budget,array[clearance.clear_key],to_jsonb(available-applied));
          capital := capital-applied;
        end if;
      end loop;
    end if;
    if capital > 0.009 then return next; end if;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.cobro_apply_social_advance(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_cap numeric;
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin
  if p_member_id is null or p_payment_id is null or v_cash <= 0.009 then
    return v_cash;
  end if;

  for v_item in
    select value
    from jsonb_array_elements(v_schedule)
    order by left(coalesce(value->>'dueOn', ''), 10)
  loop
    exit when v_cash <= 0.009;
    v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
    if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
      continue;
    end if;
    if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      continue;
    end if;
    v_due := v_due_text::date;
    if date_trunc('month', v_due) <= date_trunc('month', coalesce(p_paid, current_date)) then
      continue;
    end if;
    v_cap := round((v_item->>'capital')::numeric, 2);
    if v_cap <= 0.009 or v_cash + 0.01 < v_cap then
      continue;
    end if;
    if exists (
      select 1
      from public.member_dues_periods
      where member_id = p_member_id
        and due_on = v_due
        and capital_open > 0.009
    ) then
      continue;
    end if;
    if public.cobro_due_has_payment_evidence(p_member_id, v_due) then
      continue;
    end if;

    insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
    values (p_member_id, v_due, v_cap, 0, 0)
    on conflict (member_id, due_on) do update
      set capital = excluded.capital,
          capital_open = 0,
          late_base = 0
      where public.member_dues_periods.capital_open <= 0;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id, p_member_id, v_due, v_cap, 0, 0, 0, 0, 'payment'
    );

    update public.members
    set meta = jsonb_set(
      coalesce(meta, '{}'::jsonb),
      '{prepaidSocialDueOns}',
      (
        select coalesce(jsonb_agg(to_jsonb(d) order by d), '[]'::jsonb)
        from (
          select distinct left(value, 10) as d
          from jsonb_array_elements_text(coalesce(meta->'prepaidSocialDueOns', '[]'::jsonb))
          where left(value, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          union
          select v_due_text
        ) q
      ),
      true
    )
    where id = p_member_id;

    v_cash := round(v_cash - v_cap, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_cash;
end;
$function$;

CREATE OR REPLACE FUNCTION public.cobro_assert_due_ons_collectable(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb DEFAULT '{}'::jsonb, p_importe numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_open numeric;
  v_uncovered numeric;
  v_sched_cap numeric;
  v_clear_budget jsonb := '{}'::jsonb;
  v_unc jsonb;
  v_meta jsonb;
  v_has_open_row boolean;
  v_other_open int;
  v_sum_uncovered numeric := 0;
  v_sum_sched numeric := 0;
  v_sum_advance numeric := 0;
  v_adelanto boolean := false;
  v_clear_covers boolean;
  v_effective jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_imputed numeric;
  v_allow_unallocated boolean := false;
  v_uncovered_open int := 0;
begin
  if p_member_id is null then
    return;
  end if;

  -- Nunca confiar en concept/concepto/chargeScope del cliente para saltear controles.
  -- Solo modos explícitos de servidor (método / paymentMode / kind) habilitan cobro
  -- sin períodos cuando no hay deuda exigible abierta.
  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  v_allow_unallocated :=
    lower(coalesce(p_periodos->>'method', p_periodos->>'medio', '')) in ('a_cuenta', 'on_account')
    or lower(coalesce(p_periodos->>'paymentMode', '')) in (
      'a_cuenta', 'on_account', 'unallocated', 'unallocated_credit'
    )
    or lower(coalesce(p_periodos->>'kind', '')) in (
      'pago_a_cuenta', 'a_cuenta', 'on_account'
    );

  select coalesce(meta, '{}'::jsonb) into v_meta
  from public.members
  where id = p_member_id;

  -- Períodos efectivos: dueOns → schedule → filas abiertas con capital_open > 0.
  if jsonb_typeof(p_due_ons) = 'array' and jsonb_array_length(p_due_ons) > 0 then
    v_effective := p_due_ons;
  elsif jsonb_typeof(coalesce(p_periodos->'schedule', 'null'::jsonb)) = 'array'
        and jsonb_array_length(p_periodos->'schedule') > 0 then
    select coalesce(jsonb_agg(to_jsonb(left(coalesce(s.value->>'dueOn', ''), 10))), '[]'::jsonb)
      into v_effective
    from jsonb_array_elements(p_periodos->'schedule') s
    where length(left(coalesce(s.value->>'dueOn', ''), 10)) = 10;
  else
    select coalesce(
      jsonb_agg(to_jsonb(to_char(dp.due_on, 'YYYY-MM-DD')) order by dp.due_on),
      '[]'::jsonb
    )
      into v_effective
    from public.member_dues_periods dp
    where dp.member_id = p_member_id
      and coalesce(dp.capital_open, 0) > 0.01
      and dp.due_on > date '1900-01-10';
  end if;

  if jsonb_typeof(v_effective) is distinct from 'array'
     or jsonb_array_length(v_effective) = 0 then
    if v_adelanto then
      raise exception
        'Anticipo ambiguo: indique dueOns o schedule del período a adelantar.';
    end if;

    if round(coalesce(p_importe, 0), 2) > 0.01 then
      if not v_allow_unallocated then
        raise exception
          'Cobro ambiguo: indique dueOns o schedule. El concepto no autoriza omitir períodos.';
      end if;
      -- Pago a cuenta sin períodos: solo si no hay capital exigible abierto.
      select count(*)::int
        into v_uncovered_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and coalesce(dp.capital_open, 0) > 0.01
        and dp.due_on > date '1900-01-10'
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;
      if coalesce(v_uncovered_open, 0) > 0 then
        raise exception
          'Hay deuda exigible abierta; indique dueOns o schedule para imputar el cobro.';
      end if;
    end if;
    return;
  end if;

  for v_item in select value from jsonb_array_elements(v_effective)
  loop
    begin
      v_due_text := left(coalesce(
        v_item->>'dueOn',
        v_item->>'date',
        trim(both '"' from v_item::text)
      ), 10);
      v_due := v_due_text::date;
    exception when others then
      raise exception 'Período de cobro inválido.';
    end;

    if v_due <= date '1900-01-10' then
      continue;
    end if;
    if v_due_text = any (v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_due_text);

    select coalesce(capital_open, 0)
      into v_open
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on = v_due;
    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);

    -- Totalmente saldado (evidencia + sin remanente): rechazar.
    if v_open > 0.009
       and lower(coalesce(p_periodos->>'chargeScope','social')) not in ('abono_tenis','tenis','addon')
       and public.member_social_month_fully_covered(p_member_id,to_char(v_due,'YYYY-MM')) then
      raise exception 'La cuota social de ese mes ya está cubierta.';
    end if;
    if public.cobro_due_already_paid(p_member_id, v_due) then
      raise exception
        'Ese período ya está pago y no se puede volver a cobrar.';
    end if;
    perform public.cobro_reject_settled_tennis(
      p_member_id,
      v_due,
      coalesce((
        select round(coalesce(sum(coalesce(nullif(s.value->>'capital', '')::numeric, 0)), 0), 2)
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0),
      p_importe
    );

    -- Clear admin que cubre el due aunque no haya fila abierta.
    select exists (
      select 1
      from public.cobro_admin_clear_rows(v_meta) c
      where public.cobro_clear_covers_due(v_due, c.due_on, c.through_due, c.period_due_ons)
    ) into v_clear_covers;

    if v_has_open_row then
      if v_open <= 0.01 then
        raise exception
          'Ese período ya está pago o cerrado y no se puede volver a cobrar.';
      end if;

      v_unc := public.cobro_due_uncovered_capital(p_member_id, v_due, v_clear_budget);
      v_uncovered := round(coalesce((v_unc->>'uncovered')::numeric, 0), 2);
      v_clear_budget := coalesce(v_unc->'budget', v_clear_budget);
      if v_uncovered <= 0.01 then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;

      -- Capital ya imputado: el schedule no puede pedir más que remanente (ni la cuota entera).
      select round(coalesce(sum(coalesce(i.capital, 0)), 0), 2)
        into v_imputed
      from public.dues_imputations i
      join public.member_payments p on p.id = i.payment_id
      where i.member_id = p_member_id
        and i.due_on = v_due
        and i.voided_at is null
        and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled');

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);

      if v_sched_cap > v_uncovered + 0.01 then
        raise exception
          'El capital pedido (%) supera el exigible (%) del período.',
          v_sched_cap, v_uncovered;
      end if;
      -- Defensa extra: si piden capital >= (open + ya imputado) = cuota completa tras parcial → no.
      if v_imputed > 0.01
         and v_sched_cap > 0.01
         and v_sched_cap > v_open + 0.01 then
        raise exception
          'El capital pedido (%) supera el remanente abierto (%) del período.',
          v_sched_cap, v_open;
      end if;

      v_sum_uncovered := round(v_sum_uncovered + v_uncovered, 2);
      if v_sched_cap > 0.01 then
        v_sum_sched := round(v_sum_sched + v_sched_cap, 2);
      else
        v_sum_sched := round(v_sum_sched + v_uncovered, 2);
      end if;
    else
      -- Sin fila abierta: solo adelanto de mes nuevo (no clear, no pago, no sustituir).
      if v_clear_covers then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;
      if public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM')) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;

      select count(*)::int
        into v_other_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and dp.capital_open > 0.01
        and dp.due_on > date '1900-01-10'
        and dp.due_on is distinct from v_due
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);
      if date_trunc('month', v_due) > date_trunc('month', (timezone('America/Argentina/San_Juan', now()))::date) then
        if v_sched_cap <= 0.01 then
          raise exception 'Adelanto de cuota social: indique el capital del mes.';
        end if;
        v_sum_advance := round(v_sum_advance + v_sched_cap, 2);
      elsif exists (
        select 1
        from public.member_dues_periods dp
        where dp.member_id = p_member_id
          and dp.capital_open > 0.01
          and dp.due_on > date '1900-01-10'
          and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
      ) then
        if not exists (
          select 1
          from unnest(v_seen) s
          where left(s, 7) = to_char(v_due, 'YYYY-MM')
            and s is distinct from v_due_text
        ) then
          v_sum_uncovered := round(v_sum_uncovered + coalesce((
            select sum(round(dp.capital_open, 2))
            from public.member_dues_periods dp
            where dp.member_id = p_member_id
              and dp.capital_open > 0.01
              and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
          ), 0), 2);
        end if;
      elsif coalesce(v_other_open, 0) > 0 and not v_adelanto then
        raise exception
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';
      elsif coalesce(v_other_open, 0) > 0 and v_adelanto then
        raise exception
          'Hay deuda exigible abierta; no se registra adelanto de otro período.';
      end if;
    end if;
  end loop;

  perform public.cobro_reject_frozen_manipulation(p_member_id, v_seen, p_periodos, p_importe);
  -- Tope de importe: no cobrar más que el capital exigible (+10 % mora máx.).
  if (v_sum_uncovered > 0.01 or v_sum_advance > 0.01) and p_importe is not null then
    declare
      v_allowed numeric;
    begin
      v_allowed := case
        when v_sum_sched > 0.01 then least(v_sum_sched, v_sum_uncovered)
        else v_sum_uncovered
      end;
      v_allowed := round(v_allowed * 1.10, 2) + v_sum_advance;
      if round(p_importe, 2) > v_allowed + 0.01 then
        raise exception
          'El importe supera el capital exigible de los períodos solicitados.';
      end if;
    end;
  end if;
end;
$function$;

CREATE OR REPLACE FUNCTION public.impute_dues_account_payment(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date, p_skip_surcharge boolean DEFAULT false)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_old numeric;
  v_left numeric;
  v_sched numeric := 0;
  v_open numeric := 0;
  v_item jsonb;
  v_due_text text;
  v_due date;
  v_cap numeric;
  v_late numeric;
  v_period public.member_dues_periods%rowtype;
  v_capital_open numeric;
  v_late_base numeric;
  v_surcharge_open numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_applied numeric := 0;
  v_skip_surcharge boolean := coalesce(p_skip_surcharge, false);
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin
  if p_member_id is null or p_payment_id is null or v_cash <= 0 then
    return null;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = p_member_id
  for update;
  if not found then
    return null;
  end if;
  if exists (
    select 1 from public.dues_imputations
    where payment_id = p_payment_id and voided_at is null
  ) then
    return 0;
  end if;
  v_old := round(coalesce(v_old, 0), 2);

  select coalesce(sum(capital_open), 0) into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0
    and due_on > date '1900-01-10';

  if v_open > 0.009 then
    if v_old > 0.009 and abs(v_open - v_old) > 0.01 then
      return null;
    end if;
  else
    select coalesce(sum(round((value->>'capital')::numeric, 2)), 0) into v_sched
    from jsonb_array_elements(v_schedule)
    where left(coalesce(value->>'dueOn', ''), 10) > '1900-01-10'
      and coalesce(value->>'capital', '') ~ '^[0-9]+(\.[0-9]+)?$';
    if v_old > 0.009 and v_sched + 0.01 < v_old then
      return null;
    end if;

    v_left := greatest(v_old, 0);
    for v_item in
      select value
      from jsonb_array_elements(v_schedule)
      order by left(coalesce(value->>'dueOn', ''), 10)
    loop
      exit when v_left <= 0.009;
      v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
        continue;
      end if;
      if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
        continue;
      end if;
      v_due := v_due_text::date;
      if date_trunc('month', v_due) > date_trunc('month', coalesce(p_paid, current_date)) then
        continue;
      end if;
      v_cap := least(round((v_item->>'capital')::numeric, 2), v_left);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := v_cap;
      if coalesce(v_item->>'lateBase', '') ~ '^[0-9]+(\.[0-9]+)?$' then
        v_late := least(v_cap, round((v_item->>'lateBase')::numeric, 2));
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due, v_cap, v_cap, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
        set capital = public.member_dues_periods.capital + excluded.capital,
            capital_open = public.member_dues_periods.capital_open + excluded.capital,
            late_base = public.member_dues_periods.late_base + excluded.late_base
        where public.member_dues_periods.capital_open <= 0;
      v_left := round(v_left - v_cap, 2);
    end loop;
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id, p_payment_id, v_cash, v_schedule, p_paid
  );

  for v_period in
    select *
    from public.member_dues_periods
    where member_id = p_member_id
      and capital_open > 0
      and due_on > date '1900-01-10'
    order by due_on
    for update
  loop
    exit when v_cash <= 0.009;
    v_capital_open := round(v_period.capital_open, 2);
    v_late_base := round(coalesce(
      nullif(v_period.late_base, 0),
      case when v_period.due_on >= date '2026-10-10' then v_capital_open else 0 end
    ), 2);
    v_surcharge_open := case
      when v_skip_surcharge then 0
      when p_paid > v_period.due_on then round(v_late_base * 0.10, 2)
      else 0
    end;
    v_capital_take := least(v_cash, v_capital_open);
    v_surcharge_take := least(greatest(0, round(v_cash - v_capital_take, 2)), greatest(v_surcharge_open, 0));
    if v_capital_take <= 0 and v_surcharge_take <= 0 then
      continue;
    end if;
    v_next_capital := greatest(0, round(v_capital_open - v_capital_take, 2));
    v_next_late := case
      when v_capital_open > 0 then round(v_late_base * v_next_capital / v_capital_open, 2)
      else 0
    end;
    update public.member_dues_periods
    set capital_open = v_next_capital,
        late_base = greatest(0, v_next_late)
    where member_id = p_member_id
      and due_on = v_period.due_on;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id,
      p_member_id,
      v_period.due_on,
      v_capital_take,
      v_surcharge_take,
      v_next_capital,
      case
        when v_skip_surcharge then 0
        when p_paid > v_period.due_on then round(greatest(v_next_late, 0) * 0.10, 2)
        else 0
      end,
      greatest(0, round(v_late_base - v_next_late, 2)),
      'payment'
    );
    v_cash := round(v_cash - v_capital_take - v_surcharge_take, 2);
    v_applied := round(v_applied + v_capital_take, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_applied;
end;
$function$;

CREATE OR REPLACE FUNCTION public.member_social_standing(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members%rowtype;
  v_today date := public.club_today();
  v_day int := 10;
  v_anchor date;
  v_cursor date;
  v_guard int := 0;
  v_months int := 0;
  v_free text;
  v_cov text;
begin
  if p_member_id is null then
    return null;
  end if;

  select * into v_member from public.members where id = p_member_id;
  if not found then
    return null;
  end if;

  if public.member_is_dues_exempt(v_member) or v_member.status is distinct from 'active' then
    return jsonb_build_object(
      'nextDue', case when v_member.status is distinct from 'active' then v_member.next_due_date else null end,
      'overdueSince', null,
      'monthsBehind', 0,
      'hold', v_member.status is distinct from 'active'
    );
  end if;

  if public.member_is_amet_dues(v_member) then
    v_day := 18;
  end if;

  select least(p.min_due, a.min_due)
    into v_anchor
  from (
    select min(due_on) as min_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10'
  ) p
  cross join (
    select min(make_date(
      left(r->>'period', 4)::int,
      right(left(r->>'period', 7), 2)::int,
      v_day
    )) as min_due
    from jsonb_array_elements(coalesce(v_member.meta->'feeLedgerAdminReconcile', '[]'::jsonb)) r
    where coalesce(r->>'period', '') ~ '^\d{4}-\d{2}'
  ) a;

  if v_anchor is null then
    v_anchor := make_date(
      extract(year from v_today)::int,
      extract(month from v_today)::int,
      v_day
    );
  end if;

  v_cursor := v_anchor;
  while v_guard < 36 loop
    exit when not public.member_social_month_fully_covered(
      p_member_id,
      to_char(v_cursor, 'YYYY-MM')
    );
    v_cursor := (date_trunc('month', v_cursor) + interval '1 month')::date + (v_day - 1);
    v_guard := v_guard + 1;
  end loop;

  v_free := left(coalesce(v_member.meta->>'duesFreeThrough', ''), 7);
  v_cov := left(coalesce(v_member.meta->>'duesCoveredThrough', ''), 7);
  if v_free ~ '^\d{4}-\d{2}$'
     and v_cov ~ '^\d{4}-\d{2}$'
     and v_free is distinct from v_cov
     and v_member.next_due_date is not null
     and v_member.next_due_date > v_cursor
     and to_char(v_cursor, 'YYYY-MM') > least(v_free, v_cov)
     and to_char(v_cursor, 'YYYY-MM') <= greatest(v_free, v_cov)
  then
    v_cursor := v_member.next_due_date;
  end if;

  if v_member.outstanding_balance <= 0 and v_member.next_due_date > v_cursor
    and not exists (select 1 from public.member_dues_periods p where p.member_id=v_member.id
      and p.capital_open>0.009)
    and exists (select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=v_member.id and p.member_id=i.member_id and i.voided_at is null and i.capital>0
        and i.due_on >= date_trunc('month',least(v_cursor,v_today))::date and i.due_on < v_member.next_due_date
        and nullif(p.meta->>'voidedAt','') is null
      and lower(coalesce(p.meta->>'status','paid')) in ('paid','approved','confirmed','')
        and public.member_social_month_fully_covered(v_member.id,to_char(i.due_on,'YYYY-MM'))
    ) then
    v_cursor := v_member.next_due_date;
  end if;
  if v_cursor < v_today then
    v_months := (
      select count(*)::int
      from public.member_dues_periods p
      where p.member_id = p_member_id
        and p.due_on > date '1900-01-10'
        and p.due_on < v_today
        and coalesce(p.capital_open, 0) > 0.009
        and not exists (
          select 1
          from public.member_dues_frozen_periods fp
          join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
          where fp.member_id = p_member_id
            and fp.due_on = p.due_on
            and fa.status = 'active'
        )
    );
  end if;

  return jsonb_build_object(
    'nextDue', v_cursor,
    'overdueSince', case when v_cursor < v_today then v_cursor else null end,
    'monthsBehind', coalesce(v_months, 0),
    'hold', false
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.registrar_cobro(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_member public.members%rowtype;
  v_payment public.member_payments%rowtype;
  v_period public.member_dues_periods%rowtype;
  v_due_ons jsonb := '[]'::jsonb;
  v_months text[] := '{}';
  v_item jsonb;
  v_due text;
  v_quota numeric;
  v_surcharge numeric;
  v_old numeric;
  v_now numeric;
  v_left numeric;
  v_new numeric;
  v_cover numeric;
  v_line record;
  v_take numeric;
  v_paid date;
  v_next_due date;
  v_open_due date;
  v_method text;
  v_concept text;
  v_receipt text;
  v_meta jsonb;
  v_cash numeric;
  v_cap numeric;
  v_late numeric;
  v_surcharge_open numeric;
  v_total numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_next_surcharge numeric;
  v_capital_paid numeric := 0;
  v_surcharge_paid numeric := 0;
  v_should numeric;
  v_imputations jsonb := '[]'::jsonb;
  v_adelanto boolean := false;
  v_payable numeric := 0;
  v_open_capital numeric := 0;
  v_surcharge_due numeric := 0;
  v_advance_due date;
  v_last_due date;
  v_today date;
  v_paid_reason text;
  v_baked numeric := 0;
  v_schedule_surcharge numeric := 0;
  v_sched_due text;
  v_sched_late numeric;
  v_discount numeric := 0;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para registrar el cobro.';
  end if;
  if p_member_id is null then
    raise exception 'Falta el socio.';
  end if;
  if p_importe is null or p_importe < 0 then
    raise exception 'Importe de cobro inválido.';
  end if;
  if coalesce(btrim(p_idempotency_key), '') = '' then
    raise exception 'Falta la clave del cobro.';
  end if;
  if coalesce(p_periodos->>'waiveSurcharge', '') in ('true', 't', '1')
     or coalesce(nullif(p_periodos->>'waivedSurcharge', '')::numeric, 0) > 0 then
    raise exception 'El recargo no se perdona al cobrar.';
  end if;

  select * into v_member
  from public.members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  if jsonb_typeof(p_periodos) = 'array' then
    v_due_ons := p_periodos;
  elsif jsonb_typeof(p_periodos) = 'object' then
    v_due_ons := coalesce(p_periodos->'dueOns', p_periodos->'periods', '[]'::jsonb);
  end if;
  if jsonb_typeof(v_due_ons) <> 'array' then
    v_due_ons := '[]'::jsonb;
  end if;

  for v_item in select value from jsonb_array_elements(v_due_ons)
  loop
    v_due := left(coalesce(v_item->>'dueOn', v_item->>'date', trim(both '"' from v_item::text)), 10);
    if v_due ~ '^\d{4}-\d{2}-\d{2}$' then
      v_months := array_append(v_months, left(v_due, 7));
    end if;
  end loop;

  select * into v_payment
  from public.member_payments
  where meta->>'idempotencyKey' = p_idempotency_key
  limit 1;

  if found then
    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end if;

  -- Cuota social y tenis se cobran juntos con dos destinos contables.
  -- Otros servicios siguen en sus módulos hasta habilitar el pago agrupador.
  if jsonb_typeof(p_periodos)='object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones',
       'actividad','actividades','otros','otro') then
      raise exception 'Este servicio necesita su imputación de origen, no un cobro social.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount','')::numeric,0)>0.009
       and coalesce(nullif(p_periodos->>'tennisAmount','')::numeric,0)>0.009 then
      if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) not in
         ('all','social_tenis') then
        raise exception 'Un cobro conjunto requiere identificar ambos conceptos.';
      end if;
      if jsonb_typeof(p_periodos->'tennisPeriodDueOns') is distinct from 'array'
         or jsonb_array_length(p_periodos->'tennisPeriodDueOns')=0 then
        raise exception 'Falta desglosar los meses de tenis del cobro único.';
      end if;
      if abs(round(
        (p_periodos->>'socialAmount')::numeric
        + (p_periodos->>'tennisAmount')::numeric
        - p_importe
        - coalesce(nullif(p_periodos->>'discount','')::numeric,0)
        - coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0)
      ,2))>0.01 then
        raise exception 'El total del cobro debe coincidir con social y tenis.';
      end if;
    elsif jsonb_typeof(p_periodos->'tennisPeriodDueOns')='array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns')>0
       and lower(btrim(coalesce(p_periodos->>'chargeScope','social'))) not in
          ('abono_tenis','addon','tenis') then
      raise exception 'La cuota social y tenis requieren un desglose conjunto.';
    end if;
  end if;

  v_today := public.club_today();
  begin
    if coalesce(p_periodos->>'paidAt', '') ~ 'T' then
      v_paid := (timezone(
        'America/Argentina/Buenos_Aires',
        (p_periodos->>'paidAt')::timestamptz
      ))::date;
    else
      v_paid := nullif(left(coalesce(p_periodos->>'paidAt', ''), 10), '')::date;
    end if;
  exception when others then
    v_paid := null;
  end;
  v_paid := coalesce(v_paid, v_today);
  if v_paid > v_today then
    raise exception 'La fecha de cobro no puede ser futura.';
  end if;
  if v_paid < v_today then
    if not (
      public.user_has_role('superadmin')
      or public.user_has_role('accountant')
    ) then
      raise exception 'Solo superadmin o contador pueden antedatar el cobro.';
    end if;
    v_paid_reason := btrim(coalesce(
      p_periodos->>'paidAtReason',
      p_periodos->>'backdateReason',
      ''
    ));
    if char_length(v_paid_reason) < 8 then
      raise exception 'Falta el motivo del cobro antedatado (mínimo 8 caracteres).';
    end if;
  end if;
  v_method := nullif(btrim(coalesce(p_periodos->>'method', '')), '');
  v_concept := nullif(btrim(coalesce(p_periodos->>'concept', '')), '');
  v_receipt := nullif(btrim(coalesce(p_periodos->>'receiptNumber', '')), '');
  v_quota := nullif(p_periodos->>'quota', '')::numeric;
  v_surcharge := coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0);
  -- descuento de mostrador: monto, con detalle. No reescribe la cuota.
  v_discount := round(coalesce(nullif(p_periodos->>'discount', '')::numeric, 0), 2);
  if v_discount < 0 then
    raise exception 'El descuento no puede ser negativo.';
  end if;
  if v_discount > 0 and char_length(btrim(coalesce(p_periodos->>'discountDetail', ''))) < 3 then
    raise exception 'Falta el detalle del descuento.';
  end if;
  if nullif(p_periodos->>'nextDueDate', '') ~ '^\d{4}-\d{2}-\d{2}$' then
    v_next_due := (p_periodos->>'nextDueDate')::date;
  end if;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'idempotencyKey', p_idempotency_key,
    'periodDueOns', v_due_ons,
    'balanceBefore', nullif(p_periodos->>'balanceBefore', '')::numeric,
    'balanceRemaining', nullif(p_periodos->>'balanceRemaining', '')::numeric,
    'creditLeftover', nullif(p_periodos->>'creditLeftover', '')::numeric,
    'methodLabel', nullif(btrim(coalesce(p_periodos->>'methodLabel', '')), ''),
    'nextDueBefore', nullif(p_periodos->>'nextDueBefore', ''),
    'lastPaymentBefore', nullif(p_periodos->>'lastPaymentBefore', ''),
    'paidAt', p_periodos->>'paidAt',
    'time', p_periodos->>'time',
    'quota', v_quota,
    'surcharge', v_surcharge,
    'waiveSurcharge', p_periodos->>'waiveSurcharge',
    'waivedSurcharge', nullif(p_periodos->>'waivedSurcharge', '')::numeric,
    'creditApplied', nullif(p_periodos->>'creditApplied', '')::numeric,
    'bank', p_periodos->>'bankName',
    'bankId', p_periodos->>'bankId',
    'receiptName', p_periodos->>'receiptName',
    'receiptPath', p_periodos->>'receiptPath',
    'receiptBucket', p_periodos->>'receiptBucket',
    'receiptMime', p_periodos->>'receiptMime',
    'receiptSize', nullif(p_periodos->>'receiptSize', '')::numeric,
    'paymentPlanId', p_periodos->>'paymentPlanId',
    'paymentPlanLabel', p_periodos->>'paymentPlanLabel',
    'paymentSplits', p_periodos->'paymentSplits',
    'paidAtReason', nullif(v_paid_reason, ''),
    'paidAtServerDate', to_char(v_today, 'YYYY-MM-DD'),
    'discount', case when v_discount > 0 then v_discount else null end,
    'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(p_periodos->>'discountDetail', '')), '') else null end,
    'importSource', nullif(btrim(coalesce(p_periodos->>'importSource', '')), '')
  ));
  v_meta := coalesce(v_meta, '{}'::jsonb) || public.cobro_periodos_pos_meta(p_periodos)
    || jsonb_strip_nulls(jsonb_build_object(
      'chargeScope', nullif(p_periodos->>'chargeScope', ''),
      'socialAmount', nullif(p_periodos->>'socialAmount','')::numeric,
      'tennisAmount', nullif(p_periodos->>'tennisAmount','')::numeric,
      'addonPeriodDueOns', p_periodos->'tennisPeriodDueOns'
    ));


  if lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    v_meta:=(v_meta-'periodDueOns'-'periodAdjustments')||jsonb_build_object('addonPeriodDueOns',v_due_ons);
  end if;
  v_old := coalesce(v_member.outstanding_balance, 0);

  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,(p_periodos->>'socialAmount')::numeric);
  elsif lower(coalesce(p_periodos->>'chargeScope','')) not in ('abono_tenis','addon','tenis') then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,p_importe);
  end if;

  select coalesce(sum(capital_open), 0),
         coalesce(sum(
           case
             when v_today > due_on and due_on > date '1900-01-10'
               then public.cobro_period_surcharge_open(member_id, due_on, late_base, capital_open, v_today)
             else 0
           end
         ), 0)
    into v_open_capital, v_surcharge_due
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0;

  
  v_baked := 0; -- No se permite cancelar deuda a partir de una diferencia calculada por el frontend
  if v_baked < 0 then
    v_baked := 0;
  end if;
  v_schedule_surcharge := 0;
  if not exists (
    select 1 from public.member_dues_periods
    where member_id = p_member_id and capital_open > 0
  ) then
    for v_item in
      select value
      from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb))
    loop
      v_sched_due := left(coalesce(v_item->>'dueOn', ''), 10);
      v_sched_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_sched_due ~ '^\d{4}-\d{2}-\d{2}$'
         and v_sched_due::date > date '1900-01-10'
         and v_today > v_sched_due::date
         and (v_sched_late > 0 or (v_sched_due >= '2026-10-10' and coalesce((v_item->>'capital')::numeric, 0) > 0)) then
        if v_sched_late <= 0 then
          v_sched_late := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        end if;
        v_schedule_surcharge := round(
          v_schedule_surcharge + round(v_sched_late * 0.10, 2),
          2
        );
      end if;
    end loop;
  end if;

  if public.dues_method_skips_surcharge(v_method)
     or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then
    v_surcharge_due := 0;
    v_schedule_surcharge := 0;
    v_surcharge := 0;
  end if;

  v_payable := round(
    greatest(v_old, public.cobro_schedule_tariff_capital(coalesce(p_periodos->'schedule', '[]'::jsonb)), 0)
    + greatest(
      v_surcharge_due,
      v_schedule_surcharge,
      coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0)
    ),
    2
  );

  if round(p_importe, 2) > v_payable + 0.01 then
    v_adelanto := true;
  end if;

  begin
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label, receipt_number, recorded_by, meta
    ) values (
      p_member_id, round(p_importe, 2), v_paid, v_method,
      coalesce(v_concept, 'Cuota social'),
      nullif(array_to_string(v_months, ', '), ''),
      v_receipt, auth.uid(), v_meta
    )
    returning * into v_payment;
  exception
    when unique_violation then
    select * into v_payment
    from public.member_payments
    where meta->>'idempotencyKey' = p_idempotency_key
    limit 1;
    if not found then
      raise;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end;

  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 or lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    return v_meta||jsonb_build_object('journal',app_private.caja_asiento_conceptos(v_payment,p_periodos));
  end if;

  if v_old > 0 and not exists (
    select 1 from public.member_dues_periods where member_id = p_member_id
  ) then
    v_left := v_old;
    if coalesce(v_baked, 0) <= 0.01
       and coalesce(v_quota, 0) > 0
       and v_old > coalesce(v_quota, 0)
       and round(v_old - v_quota, 2) <= round(coalesce(v_surcharge, 0), 2) + 0.01
       and public.cobro_schedule_or_months(
         coalesce(p_periodos->'schedule', '[]'::jsonb),
         v_due_ons, v_quota, v_surcharge, v_today, p_importe
       ) is distinct from coalesce(p_periodos->'schedule', '[]'::jsonb) then
      v_baked := round(v_old - v_quota, 2);
    end if;
    for v_item in
      select value
      from jsonb_array_elements(public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ))
      order by value->>'dueOn'
    loop
      exit when v_left <= 0;
      v_due := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
        continue;
      end if;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_late <= 0 and v_today > v_due::date and coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then
        v_late := v_cap;
      end if;
      v_take := least(v_cap, v_left);
      if v_cap > 0 then
        v_late := round(v_late * v_take / v_cap, 2);
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due::date, v_take, v_take, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital,
          late_base = public.member_dues_periods.late_base + excluded.late_base;
      v_left := round(v_left - v_take, 2);
    end loop;
    if v_left > 0 and abs(v_left - v_baked) > 0.01 then
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, date '1900-01-10', v_left, v_left, 0)
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital;
    end if;
  end if;

  v_cash := round(p_importe + v_discount, 2);
  if v_old > 0 then
    declare
      v_declared text;
      v_open_n int;
      v_from date;
      v_open numeric;
    begin
      if jsonb_typeof(v_due_ons) = 'array' and jsonb_array_length(v_due_ons) = 1 then
        v_declared := left(coalesce(
          v_due_ons->0->>'dueOn',
          v_due_ons->0->>'date',
          trim(both '"' from (v_due_ons->0)::text)
        ), 10);
        if v_declared ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           and v_declared::date >= v_today then
          select count(*) into v_open_n
          from public.member_dues_periods
          where member_id = p_member_id and capital_open > 0;
          if v_open_n = 1 then
            select due_on, capital_open into v_from, v_open
            from public.member_dues_periods
            where member_id = p_member_id and capital_open > 0;
            if v_from < v_declared::date
               and abs(v_open - round(p_importe + v_discount, 2)) <= 0.01
               and not exists (
                 select 1 from public.member_dues_periods
                 where member_id = p_member_id and due_on = v_declared::date
               ) then
              update public.member_dues_periods
              set due_on = v_declared::date,
                  late_base = 0
              where member_id = p_member_id and due_on = v_from;
            end if;
          end if;
        end if;
      end if;
    end;

    -- cobro_filter_marked_months
    if cardinality(v_months) > 0 then
      for v_item in
        select value
        from jsonb_array_elements(public.cobro_schedule_or_months(
          coalesce(p_periodos->'schedule', '[]'::jsonb),
          v_due_ons, v_quota, v_surcharge, v_today, p_importe
        ))
        order by value->>'dueOn'
      loop
        v_due := left(coalesce(v_item->>'dueOn', ''), 10);
        if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
          continue;
        end if;
        if to_char(v_due::date, 'YYYY-MM') <> all (v_months) then
          continue;
        end if;
        v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        if v_cap <= 0 then
          continue;
        end if;
        v_late := round(coalesce((v_item->>'lateBase')::numeric, 0), 2);
        insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
        values (p_member_id, v_due::date, v_cap, v_cap, greatest(v_late, 0))
        on conflict (member_id, due_on) do update
        set capital = greatest(public.member_dues_periods.capital, excluded.capital),
            capital_open = greatest(public.member_dues_periods.capital_open, excluded.capital_open),
            late_base = greatest(public.member_dues_periods.late_base, excluded.late_base);
      end loop;
    end if;

    perform public.cobro_expand_periods_from_schedule(
      p_member_id,
      public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ),
      case when cardinality(v_months) > 0 then v_months else null end
    );

    for v_period in
      select * from public.member_dues_periods
      where member_id = p_member_id and capital_open > 0
        and (
          cardinality(v_months) = 0
          or due_on <= date '1900-01-10'
          or to_char(due_on, 'YYYY-MM') = any (v_months)
        )
      order by due_on
      for update
    loop
      exit when v_cash <= 0;
      v_surcharge_open := case
        when public.dues_method_skips_surcharge(v_method)
          or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then 0
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then public.cobro_period_surcharge_open(p_member_id, v_period.due_on, v_period.late_base, v_period.capital_open, v_today) /* Desde octubre la cuota abierta también lleva 10 */
        else 0
      end;
      if v_period.capital_open <= 0 and v_surcharge_open <= 0 then
        continue;
      end if;
      -- Primero entra la cuota. El 10 % solo si sobra plata.
      v_capital_take := least(v_cash, v_period.capital_open);
      v_surcharge_take := least(
        greatest(0, round(v_cash - v_capital_take, 2)),
        v_surcharge_open
      );
      v_take := round(v_capital_take + v_surcharge_take, 2);
      if v_take <= 0 then
        continue;
      end if;
      v_next_capital := greatest(0, round(v_period.capital_open - v_capital_take, 2));
      if v_period.capital_open > 0 then
        v_next_late := round(v_period.late_base * v_next_capital / v_period.capital_open, 2);
      else
        v_next_late := 0;
      end if;
      v_next_surcharge := case
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then round(v_next_late * 0.10, 2)
        else 0
      end;
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken
      ) values (
        v_payment.id, p_member_id, v_period.due_on,
        v_capital_take, v_surcharge_take,
        v_next_capital, v_next_surcharge,
        greatest(0, round(v_period.late_base - v_next_late, 2))
      );
      update public.member_dues_periods
      set capital_open = v_next_capital, late_base = v_next_late
      where member_id = p_member_id and due_on = v_period.due_on;
      v_capital_paid := round(v_capital_paid + v_capital_take, 2);
      v_surcharge_paid := round(v_surcharge_paid + v_surcharge_take, 2);
      v_cash := round(v_cash - v_take, 2);
    end loop;
  end if;

  v_cover := round(v_capital_paid + v_surcharge_paid, 2);
  if v_cover <= 0 then
    v_cover := round(coalesce(v_quota, 0) + coalesce(v_surcharge, 0), 2);
  end if;
  if v_cover <= 0 then
    v_cover := round(p_importe, 2);
  end if;

  if cardinality(v_months) > 0 then
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric,0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric,0) > 0.009 then
      -- Una operación, dos conceptos. El cargo social y su mora no incluyen tenis.
      -- El auxiliar social refleja capital, no la mora cobrada.
      v_cover := round(greatest(0,
        (p_periodos->>'socialAmount')::numeric - v_surcharge_paid),2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL')
          and type_label not ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
      v_cover := round((p_periodos->>'tennisAmount')::numeric,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    elsif lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
      -- Solo tenis: se aplica únicamente al auxiliar deportivo.
      v_cover := round(p_importe,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    else
      -- Compatibilidad: cobros de un solo concepto existentes mantienen su circuito.
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    end if;
  end if;

  select outstanding_balance into v_now from public.members where id = p_member_id;
  if v_old > 0 then
    v_should := round(v_old - v_capital_paid, 2);
    if v_baked > 0.01 and v_capital_paid + 0.01 >= round(v_old - v_baked, 2) then
      v_should := round(v_should - least(v_baked, greatest(v_should, 0)), 2);
    end if;
    v_should := greatest(0, v_should);
  else
    v_should := coalesce(v_now, 0);
  end if;

  if round(coalesce(v_should, 0) - coalesce(v_now, 0), 2) <> 0 then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (
      p_member_id,
      round(v_should - coalesce(v_now, 0), 2),
      'payment_adjust',
      'impute:' || p_idempotency_key
    );
  end if;


  if round(v_cash, 2) > 0.01 then
    for v_item in
      select jsonb_build_object('id', id, 'capital', capital, 'surcharge', surcharge)
      from public.dues_imputations
      where payment_id = v_payment.id
        and voided_at is null
        and due_on > date '1900-01-10'
        and due_on < v_today and not public.cobro_due_is_frozen(p_member_id, due_on)
      order by due_on
    loop
      exit when v_cash <= 0.01;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0) * 0.10, 2)
        - round(coalesce((v_item->>'surcharge')::numeric, 0), 2);
      if v_cap > 0.01 then
        v_take := least(v_cash, v_cap);
        update public.dues_imputations
        set surcharge = round(surcharge + v_take, 2)
        where id = (v_item->>'id')::uuid;
        v_surcharge_paid := round(v_surcharge_paid + v_take, 2);
        v_cash := round(v_cash - v_take, 2);
      end if;
    end loop;
  end if;

  -- Un descuento administrativo no es efectivo ni puede generar saldo a favor.
  if v_discount > 0 then
    v_cash := least(v_cash, greatest(0, round(p_importe - v_capital_paid - greatest(0, v_surcharge_paid - v_discount), 2)));
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id,
    v_payment.id,
    v_cash,
    coalesce(p_periodos->'schedule', '[]'::jsonb),
    v_paid
  );

  if round(v_cash, 2) > 0.01 then

    v_adelanto := true;
    select max(due_on) into v_last_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10';
    if v_last_due is null then
      if extract(day from v_paid) <= 10 then
        v_advance_due := (date_trunc('month', v_paid))::date + 9;
      else
        v_advance_due := (date_trunc('month', v_paid) + interval '1 month')::date + 9;
      end if;
    else
      v_advance_due := (date_trunc('month', v_last_due) + interval '1 month')::date + 9;
    end if;
    if v_advance_due > public.cobro_current_month_due(v_today) then
      v_advance_due := null;
    else
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken, kind
      ) values (
        v_payment.id, p_member_id, v_advance_due,
        round(v_cash, 2), 0, 0, 0, 0, 'adelanto'
      );
    end if;
    -- Si se imputó el anticipo a un período, no registrar un segundo crédito libre.
    if v_advance_due is null then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      values (p_member_id, round(-v_cash, 2), 'adelanto', 'adelanto:' || v_payment.id::text);
    end if;
    update public.member_payments
    set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
      'adelanto', true,
      'advanceDueOn', v_advance_due
    )
    where id = v_payment.id;
    v_cash := 0;
  end if;

  select min(due_on) into v_open_due
  from public.member_dues_periods
  where member_id = p_member_id and capital_open > 0 and due_on > date '1900-01-10';

  update public.member_payments
  set period_label = coalesce(
        case when cardinality(v_months) > 0 then (
          select string_agg(to_char((m || '-01')::date, 'MM/YYYY'), ', ' order by m)
          from unnest(v_months) as m
        ) else null end,
        (
          select string_agg(
            case when i.due_on <= date '1900-01-10' then 'Saldo anterior' else to_char(i.due_on, 'MM/YYYY') end,
            ', ' order by i.due_on)
          from public.dues_imputations i
          where i.payment_id = v_payment.id and i.voided_at is null
            and coalesce(i.kind, 'cobro') is distinct from 'adelanto'
        ),
        period_label
      ),
      meta = meta || jsonb_build_object('quota', v_capital_paid, 'surcharge', v_surcharge_paid)
  where id = v_payment.id
  returning * into v_payment;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, case when v_advance_due is not null and v_advance_due <= public.cobro_current_month_due(v_today) then v_advance_due else null end, v_next_due, next_due_date)),
      overdue_since = case when coalesce(v_should, 0) <= 0 then null else overdue_since end,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', to_char(v_paid, 'YYYY-MM-DD')) || case when v_baked > 0.01 and coalesce(v_should, 0) <= 0.01 then jsonb_build_object('unpaidCapital', 0, 'unpaidSurcharges', 0, 'unpaidInterest', 0, 'unallocatedBalance', 0) else '{}'::jsonb end || case when v_open_due is null then jsonb_build_object('duesOpenPeriods', '[]'::jsonb, 'unpaidCapital', 0) else '{}'::jsonb end
  where id = p_member_id
  returning outstanding_balance into v_new;

  select coalesce(jsonb_agg(jsonb_build_object(
    'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
    'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
  ) order by i.due_on), '[]'::jsonb)
    into v_imputations
  from public.dues_imputations i
  where i.payment_id = v_payment.id and i.voided_at is null;

  return jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'outstandingBalance', v_new,
    'nextDueDate', public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, v_next_due, v_member.next_due_date)),
    'imputations', v_imputations,
    'idempotent', false
  );
end;
$function$;

-- Ruta real de acreditación anterior al parche, sin datos.
CREATE OR REPLACE FUNCTION public.apply_mp_approved_payment(p_intent_id uuid, p_provider_payment_id text, p_status text, p_paid_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_intent public.mp_intents%rowtype;
  v_member public.members%rowtype;
  v_status text;
  v_amount numeric(14, 2);
  v_remaining numeric(14, 2);
  v_bank uuid;
  v_income uuid;
  v_period uuid;
  v_entry uuid;
  v_payment uuid;
  v_access uuid;
  v_reservation uuid;
  v_concept text;
  v_due date;
  v_is_facility boolean;
  v_source_module text;
  v_booking jsonb;
  v_facility text;
  v_date date;
  v_slot text;
  v_discount numeric(14, 2) := 0;
  v_cover numeric(14, 2);
  v_discount_account uuid;
begin
  v_status := lower(coalesce(nullif(btrim(p_status), ''), 'pending'));

  select * into v_intent
  from public.mp_intents
  where id = p_intent_id
  for update;

  if v_intent.id is null then
    raise exception 'No está el cobro de Mercado Pago.';
  end if;

  if v_intent.applied_at is not null then
    return jsonb_build_object('ok', true, 'already', true, 'intent_id', v_intent.id);
  end if;

  -- Un pago recibido en revisión conserva su identidad aunque lleguen avisos atrasados.
  if v_intent.meta->>'reconciliationState'='pending' then
    if v_status='approved' and round(p_paid_amount,2) is distinct from v_intent.amount then
      raise exception 'Importe acreditado no coincide con el cobro en conciliación.';
    end if;
    if v_status='approved' and v_intent.provider_payment_id is distinct from p_provider_payment_id then
      raise exception 'La intención ya tiene otro pago aprobado en conciliación.';
    end if;
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
  end if;

  if nullif(btrim(p_provider_payment_id), '') is not null then
    if exists (
      select 1 from public.mp_intents o
      where o.provider_payment_id = btrim(p_provider_payment_id)
        and o.id <> v_intent.id
        and (o.applied_at is not null or o.meta->>'reconciliationState'='pending')
    ) then
      return jsonb_build_object(
        'ok', true,
        'already', true,
        'reason', 'provider_payment_taken',
        'intent_id', v_intent.id
      );
    end if;
  end if;

  update public.mp_intents
  set status = case
        when v_status in ('approved', 'authorized', 'rejected', 'cancelled', 'in_process', 'pending')
          then v_status
        else status
      end,
      provider_payment_id = coalesce(nullif(p_provider_payment_id, ''), provider_payment_id),
      updated_at = now()
  where id = v_intent.id;

  if v_status <> 'approved' then
    return jsonb_build_object('ok', true, 'applied', false, 'status', v_status);
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and lower(coalesce(v_intent.concept, '') || ' ' || coalesce(v_intent.meta->>'chargeScope', ''))
         ~* '(abono[_ -]*tenis|(^|[^a-z])tenis([^a-z]|$))'
     and not (
       v_intent.kind='dues'
       and v_intent.meta->>'chargeScope' in ('social_tenis','abono_tenis','cuenta_colonia','cuenta_pileta')
       and v_intent.meta->>'combinedQuoteValidated'='true'
     ) then
    raise exception 'El cobro de tenis no se imputa como cuota social.';
  end if;

  if nullif(btrim(coalesce(v_intent.meta->>'from_subscription', '')), '') is not null then
    declare
      v_sub_member uuid;
      v_sub_pre text;
    begin
      select s.member_id, s.preapproval_id into v_sub_member, v_sub_pre
      from public.mp_intents s
      where s.id = (v_intent.meta->>'from_subscription')::uuid
        and s.kind = 'subscription';
      if v_sub_member is null
         or v_sub_member is distinct from v_intent.member_id
         or coalesce(v_intent.preapproval_id, '') <> coalesce(v_sub_pre, '') then
        raise exception 'El débito no corresponde al socio de la suscripción.';
      end if;
    end;
  end if;

  if upper(coalesce(btrim(v_intent.currency), '')) <> 'ARS' then
    raise exception 'Moneda de Mercado Pago inválida';
  end if;

  v_amount := round(coalesce(p_paid_amount, 0), 2);
  if v_amount <= 0 then
    raise exception 'Importe de Mercado Pago inválido.';
  end if;
  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;

  if v_intent.kind='pool' and (v_intent.meta ? 'poolQuote' or
    (nullif(btrim(v_intent.meta->>'guestName'),'') is null and v_intent.concept ilike '%temporada%')) then
    perform id from public.members where id=v_intent.member_id for update;
    begin
      if not (v_intent.meta ? 'poolQuote') then
        raise exception 'QR de temporada anterior al desglose por beneficiario. Verificá el destino del pago.' using errcode='JC001';
      end if;
      if public.mp_pool_checkout_quote(v_intent.member_id,array(select jsonb_array_elements_text(v_intent.meta->'poolNumbers')))
          is distinct from v_intent.meta->'poolQuote' or (v_intent.meta#>>'{poolQuote,amount}')::numeric is distinct from v_amount then
        raise exception 'Cambió el derecho de pileta desde la emisión.' using errcode='JC001';
      end if;
    exception when sqlstate 'JC001' then
      update public.mp_intents set meta=meta||jsonb_build_object('reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values('mp_pool_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;
  -- MP_COMBINED_ATOMIC_V1: el cargo aprobado se aplica íntegramente en un solo commit.
  -- No entra al imputador social genérico, que no distingue cuota y tenis.
  -- MP_TENNIS_ONLY_V1
  if v_intent.kind='dues'
     and coalesce(v_intent.meta->>'chargeScope','') in ('social_tenis','abono_tenis','cuenta_colonia','cuenta_pileta') then
    begin
      return app_private.apply_mp_combined_charge(v_intent.id,p_provider_payment_id,p_paid_amount);
    exception when sqlstate 'JC001' then
      -- El subbloque revierte hasta la última imputación antes de registrar el caso.
      update public.mp_intents
      set meta=meta || jsonb_build_object('reconciliationState','pending',
        'reconciliationReason',sqlerrm,'reconciliationAt',now())
      where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload)
      values ('mp_combined_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,
          'currency','ARS','member',v_intent.member_number,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;

  if v_intent.kind = 'colonia' then
    return public.colonia_apply_mp_intent(v_intent.id);
  end if;

  if v_intent.kind in ('booking','reservation') then
    begin
      v_reservation:=app_private.mp_apply_reservation(v_intent,v_amount);
    exception when sqlstate 'JC001' then
      update public.mp_intents set meta=coalesce(meta,'{}'::jsonb)||jsonb_build_object(
        'reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values('mp_reservation_reconciliation_pending',
        'mp_intents',v_intent.id,jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;
  v_discount := 0;
  if v_intent.kind in ('dues', 'subscription') then
    begin
      v_discount := round(coalesce(nullif(v_intent.meta->>'discount', ''), '0')::numeric, 2);
    exception when others then
      v_discount := 0;
    end;
    if v_discount < 0 then
      v_discount := 0;
    end if;
  end if;
  v_cover := round(v_amount + v_discount, 2);

  if v_intent.member_id is not null then
    select * into v_member from public.members where id = v_intent.member_id;
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and v_member.id is not null
     and public.member_is_dues_exempt(v_member) then
    update public.mp_intents
    set status = 'cancelled',
        updated_at = now(),
        meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('skipped', 'exempt')
    where id = v_intent.id;
    return jsonb_build_object('ok', true, 'applied', false, 'reason', 'exempt');
  end if;

  select id into v_bank
  from public.chart_of_accounts
  where is_active is true
    and (code = '1.1.08' or name = 'Mercado Pago' or code = '1.1.03' or name = 'Banco Macro')
  order by case
    when code = '1.1.08' or name = 'Mercado Pago' then 0
    when code = '1.1.03' or name = 'Banco Macro' then 1
    else 2
  end
  limit 1;

  v_is_facility := v_intent.kind in ('pool', 'booking', 'reservation');
  v_source_module := case
    when v_intent.kind = 'pool' then 'pileta'
    when v_intent.kind in ('booking', 'reservation') then 'reservas'
    else 'cuotas'
  end;

  if v_is_facility then
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.02' or name = 'Reservas e Instalaciones')
    order by case when code = '4.1.02' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(
      nullif(btrim(v_intent.concept), ''),
      case when v_intent.kind = 'pool' then 'Canon pileta · Mercado Pago' else 'Seña reserva · Mercado Pago' end
    ), 240);
  else
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.01' or name = 'Cuotas Sociales')
    order by case when code = '4.1.01' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(nullif(btrim(v_intent.concept), ''), 'Cuota social · Mercado Pago'), 240);
  end if;

  if v_bank is null or v_income is null then
    raise exception 'Faltan las cuentas Mercado Pago o de ingreso en el plan.';
  end if;

  select id into v_period
  from public.fiscal_periods
  where current_date between starts_on and ends_on
  order by starts_on desc
  limit 1;

  if v_period is null then
    select id into v_period
    from public.fiscal_periods
    order by starts_on desc
    limit 1;
  end if;

  if v_period is null then
    raise exception 'No hay ejercicio contable abierto.';
  end if;

  select id into v_entry
  from public.journal_entries
  where source_module = v_source_module
    and source_id = v_intent.id
  limit 1;

  if v_entry is null then
    insert into public.journal_entries (
      fiscal_period_id, entry_date, concept, status, source_module, source_id
    ) values (
      v_period,
      current_date,
      v_concept,
      'draft',
      v_source_module,
      v_intent.id
    )
    returning id into v_entry;

  if v_discount > 0 then
    select id into v_discount_account
    from public.chart_of_accounts
    where is_active is true and (code = '5.1.07' or name = 'Descuentos sobre cuotas')
    order by case when code = '5.1.07' then 0 else 1 end
    limit 1;
    if v_discount_account is null then
      raise exception 'Falta la cuenta Descuentos sobre cuotas.';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_discount_account, 2, v_discount, 0, left('Descuento · ' || coalesce(nullif(btrim(v_intent.meta->>'discountDetail'), ''), 'mostrador'), 240)),
      (v_entry, v_income, 3, 0, v_cover, v_concept);
  else
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_income, 2, 0, v_amount, v_concept);
  end if;

  update public.journal_entries
  set status = 'posted', posted_at = now()
  where id = v_entry;
  end if;

  if v_intent.kind='pool' and v_intent.meta ? 'poolQuote' then
    v_access:=app_private.mp_record_pool_passes(v_intent,v_entry);
  elsif v_intent.kind = 'pool' then
    select id into v_access
    from public.pool_accesses
    where meta->>'mp_intent_id' = v_intent.id::text
    limit 1;

    if v_access is null then
      insert into public.pool_accesses (
        access_date, kind, member_id, member_number, member_name,
        guest_name, host_member_number, payment_amount, payment_method,
        payment_concept, status, source, journal_entry_id, meta
      ) values (
        current_date,
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then 'guest' else 'member' end,
        v_intent.member_id,
        v_intent.member_number,
        v_member.full_name,
        nullif(v_intent.meta->>'guestName', ''),
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then v_intent.member_number else null end,
        v_amount,
        'mercadopago',
        v_concept,
        'active',
        'mercadopago',
        v_entry,
        jsonb_build_object('mp_intent_id', v_intent.id)
      )
      returning id into v_access;
    end if;
  elsif v_intent.kind in ('dues', 'subscription') and v_member.id is not null then
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label,
      receipt_number, journal_entry_id, meta
    ) values (
      v_member.id,
      v_amount,
      current_date,
      'mercadopago',
      v_concept,
      to_char(current_date, 'MM/YYYY'),
      'MP-' || substr(v_intent.id::text, 1, 8),
      v_entry,
      jsonb_build_object(
        'mp_intent_id', v_intent.id,
        'chargeScope', nullif(btrim(coalesce(v_intent.meta->>'chargeScope', '')), ''),
        'provider_payment_id', p_provider_payment_id,
        'discount', case when v_discount > 0 then v_discount else null end,
        'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(v_intent.meta->>'discountDetail', '')), '') else null end,
        'schedule', case when jsonb_typeof(v_intent.meta->'schedule') = 'array' then v_intent.meta->'schedule' else null end
      )
    )
    returning id into v_payment;

    if v_discount > 0 then
      declare
        v_open numeric(14, 2);
        v_extra numeric(14, 2);
      begin
        v_open := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
        v_extra := least(v_open, v_discount);
        if v_extra > 0.009 then
          insert into public.member_dues_entries (member_id, amount, kind, source)
          values (v_member.id, round(-v_extra, 2), 'payment', 'discount:' || v_payment::text)
          on conflict (source) where source <> '' do nothing;
        end if;
      end;
    end if;

    v_remaining := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
    if v_remaining <= 0.01 then
      v_due := public.mp_next_dues_date(greatest(coalesce(v_member.next_due_date, current_date), current_date));
      update public.members
      set outstanding_balance = 0,
          overdue_since = null,
          next_due_date = v_due,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    else
      update public.members
      set outstanding_balance = v_remaining,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    end if;

    if v_intent.kind = 'subscription' then
      update public.members
      set payment_method = 'debito',
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('mpAdhesion', 'authorized')
      where id = v_member.id;
    end if;
  end if;

  update public.mp_intents
  set status = 'approved',
      applied_at = now(),
      updated_at = now(),
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'journal_entry_id', v_entry,
        'member_payment_id', v_payment,
        'pool_access_id', v_access,
        'reservation_id', v_reservation
      )
  where id = v_intent.id;

  return jsonb_build_object(
    'ok', true,
    'applied', true,
    'intent_id', v_intent.id,
    'journal_entry_id', v_entry,
    'reservation_id', v_reservation
  );
end;
$function$;
