-- Borrar un mes que figura mal, aunque ese mes todavía no empezó.
-- Crear una cuota de un mes futuro sigue prohibido.

create or replace function public.ajustar_cuota_periodo(
  p_member_id uuid,
  p_due_on date,
  p_action text,
  p_capital numeric,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_action text := lower(btrim(coalesce(p_action, '')));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_due date;
  v_today date := public.club_today();
  v_member record;
  v_open numeric;
  v_capital numeric;
  v_existed boolean;
  v_imputed numeric := 0;
  v_paid_evidence boolean := false;
  v_row public.dues_period_adjustments;
  v_name text;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not public.dues_adjustment_is_admin() then
    raise exception 'Solo un administrador puede corregir la cuota.';
  end if;
  if p_member_id is null or p_due_on is null then
    raise exception 'Falta el socio o el mes.';
  end if;
  if v_action not in ('set', 'remove') then
    raise exception 'Acción de ajuste inválida.';
  end if;
  if length(v_reason) < 8 then
    raise exception 'Escribí el motivo del ajuste (mínimo 8 caracteres).';
  end if;

  -- El período se identifica por su mes; vence el día 10.
  v_due := make_date(extract(year from p_due_on)::int, extract(month from p_due_on)::int, 10);
  if v_action = 'set' and date_trunc('month', v_due) > date_trunc('month', v_today) then
    raise exception 'No se crea una cuota de un mes que no empezó.';
  end if;

  select id, member_number, coalesce(tier::text, '') as tier
    into v_member
  from public.members
  where id = p_member_id;
  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  if v_action = 'set' then
    v_capital := round(coalesce(p_capital, 0), 2);
    if v_capital <= 0.009 then
      raise exception 'El capital del mes tiene que ser mayor que cero.';
    end if;
    if v_capital > 10000000 then
      raise exception 'El capital del mes es demasiado alto.';
    end if;
  else
    v_capital := null;
  end if;

  select capital_open
    into v_open
  from public.member_dues_periods
  where member_id = p_member_id and due_on = v_due
  for update;
  v_existed := found;

  select coalesce(sum(coalesce(i.capital, 0)), 0)
    into v_imputed
  from public.dues_imputations i
  join public.member_payments p on p.id = i.payment_id
  where i.member_id = p_member_id
    and i.due_on = v_due
    and i.voided_at is null
    and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled');

  select exists (
    select 1
    from public.member_payments p
    where p.member_id = p_member_id
      and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled')
      and (
        p.meta->'periodDueOns' @> to_jsonb(array[to_char(v_due, 'YYYY-MM-DD')])
      )
  ) into v_paid_evidence;
  v_paid_evidence := v_paid_evidence or v_imputed > 0.009;

  -- Un mes pago o regularizado no se vuelve a abrir.
  if v_action = 'set' and v_paid_evidence and coalesce(v_open, 0) <= 0.009 then
    raise exception 'Ese mes ya está pago y no se vuelve a abrir.';
  end if;

  -- El ajuste anterior del mismo mes queda reemplazado (no se borra).
  v_name := public.dues_adjustment_actor_name();
  update public.dues_period_adjustments
  set voided_at = now(),
      voided_by = auth.uid(),
      voided_by_name = v_name,
      void_reason = 'Reemplazado por un ajuste nuevo'
  where member_id = p_member_id
    and due_on = v_due
    and voided_at is null;

  insert into public.dues_period_adjustments (
    member_id, member_number, due_on, action, capital,
    previous_capital_open, previous_row_existed, reason,
    created_by, created_by_name
  ) values (
    p_member_id, v_member.member_number, v_due, v_action, v_capital,
    case when v_existed then round(coalesce(v_open, 0), 2) else null end,
    v_existed, v_reason,
    auth.uid(), v_name
  )
  returning * into v_row;

  if v_action = 'set' then
    if v_existed then
      update public.member_dues_periods
      set capital_open = v_capital,
          capital = round(greatest(capital, v_imputed + v_capital), 2),
          late_base = v_capital
      where member_id = p_member_id and due_on = v_due;
    else
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due, round(v_imputed + v_capital, 2), v_capital, v_capital);
    end if;
  elsif v_existed then
    update public.member_dues_periods
    set capital_open = 0,
        late_base = 0
    where member_id = p_member_id and due_on = v_due;
  end if;

  begin
    insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (
      auth.uid(),
      'dues_period_adjust',
      'members',
      p_member_id,
      jsonb_build_object(
        'adjustmentId', v_row.id,
        'memberNumber', v_member.member_number,
        'dueOn', to_char(v_due, 'YYYY-MM-DD'),
        'action', v_action,
        'capital', v_capital,
        'previousCapitalOpen', v_row.previous_capital_open,
        'reason', v_reason,
        'by', v_name
      )
    );
  exception when others then
    null; -- el registro propio ya guarda la auditoría
  end;

  return to_jsonb(v_row);
end;
$$;

revoke all on function public.ajustar_cuota_periodo(uuid, date, text, numeric, text) from public, anon;
grant execute on function public.ajustar_cuota_periodo(uuid, date, text, numeric, text) to authenticated, service_role;
