-- Un cobro de cuota + abono de tenis no es un cobro solo de tenis.
-- Diciembre de Mariana 12542: $ 40.000 de cuota y $ 12.000 de tenis, total $ 52.000.
-- El control comparaba los $ 52.000 contra el remanente de tenis y frenaba el comprobante.

create or replace function public.cobro_reject_settled_tennis(
  p_member_id uuid,
  p_due date,
  p_capital numeric,
  p_importe numeric
) returns void
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_number text;
  v_count int := 0;
  v_pending numeric := 0;
  v_other numeric := 0;
  v_open numeric := 0;
  v_room numeric := 0;
  v_asked numeric := 0;
  v_tennis numeric := 0;
begin
  if p_member_id is null or p_due is null then
    return;
  end if;

  select member_number into v_number
  from public.members
  where id = p_member_id;
  if v_number is null then
    return;
  end if;

  select count(*)::int, round(coalesce(sum(pending), 0), 2)
    into v_count, v_pending
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and type_label ilike '%abono tenis%';

  if coalesce(v_count, 0) = 0 then
    return;
  end if;

  select round(coalesce(sum(pending), 0), 2)
    into v_other
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and coalesce(type_label, '') not ilike '%abono tenis%';

  select round(coalesce(capital_open, capital, 0), 2)
    into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and due_on = p_due
  limit 1;

  v_room := greatest(
    coalesce(v_other, 0),
    greatest(0, coalesce(v_open, 0) - coalesce(v_pending, 0))
  );
  v_asked := case
    when round(coalesce(p_capital, 0), 2) > 0.01 then round(p_capital, 2)
    else round(coalesce(p_importe, 0), 2)
  end;
  v_tennis := round(greatest(0, v_asked - v_room), 2);

  if coalesce(v_pending, 0) <= 0.01 and v_tennis > 0.01 then
    raise exception 'Ese abono de tenis ya está regularizado y no se puede volver a cobrar.';
  end if;

  if v_tennis > coalesce(v_pending, 0) + 0.01 then
    raise exception 'El abono de tenis pedido (%) supera el remanente (%).', v_tennis, v_pending;
  end if;
end;
$$;
