-- Resumen de un día o un mes para IA Connect. Lee con los permisos de quien pregunta.

create or replace function public.desk_period_summary(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  result jsonb := jsonb_build_object('desde', p_from, 'hasta', p_to);
  piece jsonb;
begin
  if p_from is null or p_to is null or p_from > p_to or (p_to - p_from) > 62 then
    return jsonb_build_object('error', 'El resumen es de un día o de un mes.');
  end if;

  begin
    select jsonb_build_object(
      'cantidad', count(*)::int,
      'total', round(coalesce(sum(amount), 0), 2),
      'medios', coalesce((
        select jsonb_agg(jsonb_build_object(
          'medio', method,
          'cantidad', n,
          'total', total
        ) order by total desc)
        from (
          select coalesce(nullif(trim(method), ''), 'sin medio') as method,
                 count(*)::int as n,
                 round(coalesce(sum(amount), 0), 2) as total
          from public.member_payments
          where paid_at >= p_from and paid_at <= p_to
          group by 1
        ) s
      ), '[]'::jsonb)
    )
    into piece
    from public.member_payments
    where paid_at >= p_from and paid_at <= p_to;
    result := result || jsonb_build_object('cobros', piece);
  exception when others then
    result := result || jsonb_build_object('cobros', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object(
      'cantidad', count(*)::int,
      'total', round(coalesce(sum(amount), 0), 2)
    )
    into piece
    from public.other_incomes
    where income_date >= p_from and income_date <= p_to
      and coalesce(status, '') not in ('void', 'anulado', 'anulada', 'cancelled');
    result := result || jsonb_build_object('otrosIngresos', piece);
  exception when others then
    result := result || jsonb_build_object('otrosIngresos', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object('cantidad', count(*)::int) into piece
    from public.access_logs
    where logged_on >= p_from and logged_on <= p_to;
    result := result || jsonb_build_object('porteria', piece);
  exception when others then
    result := result || jsonb_build_object('porteria', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object(
      'cantidad', count(*)::int,
      'total', round(coalesce(sum(payment_amount), 0), 2)
    )
    into piece
    from public.pool_accesses
    where access_date >= p_from and access_date <= p_to;
    result := result || jsonb_build_object('pileta', piece);
  exception when others then
    result := result || jsonb_build_object('pileta', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object('cantidad', count(*)::int) into piece
    from public.reservations
    where reservation_date >= p_from and reservation_date <= p_to
      and status is distinct from 'cancelled';
    result := result || jsonb_build_object('reservas', piece);
  exception when others then
    result := result || jsonb_build_object('reservas', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object(
      'cantidad', count(*)::int,
      'total', round(coalesce(sum(amount), 0), 2)
    )
    into piece
    from public.colonia_payments
    where coalesce(confirmed_at::date, created_at::date) >= p_from
      and coalesce(confirmed_at::date, created_at::date) <= p_to
      and coalesce(status, '') not in ('void', 'anulado', 'anulada', 'cancelled', 'rejected');
    result := result || jsonb_build_object('colonia', piece);
  exception when others then
    result := result || jsonb_build_object('colonia', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object('cantidad', count(*)::int) into piece
    from public.messages
    where (created_at at time zone 'America/Argentina/San_Juan')::date >= p_from
      and (created_at at time zone 'America/Argentina/San_Juan')::date <= p_to;
    result := result || jsonb_build_object('mensajes', piece);
  exception when others then
    result := result || jsonb_build_object('mensajes', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object('cantidad', count(*)::int) into piece
    from public.claims
    where (created_at at time zone 'America/Argentina/San_Juan')::date >= p_from
      and (created_at at time zone 'America/Argentina/San_Juan')::date <= p_to;
    result := result || jsonb_build_object('reclamos', piece);
  exception when others then
    result := result || jsonb_build_object('reclamos', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select jsonb_build_object('cantidad', count(*)::int) into piece
    from public.guest_passes
    where pass_date >= p_from and pass_date <= p_to;
    result := result || jsonb_build_object('pases', piece);
  exception when others then
    result := result || jsonb_build_object('pases', jsonb_build_object('error', 'sin acceso'));
  end;

  begin
    select coalesce(jsonb_agg(jsonb_build_object(
      'estado', status,
      'cantidad', n,
      'total', total
    ) order by n desc), '[]'::jsonb)
    into piece
    from (
      select coalesce(nullif(trim(status), ''), 'sin estado') as status,
             count(*)::int as n,
             round(coalesce(sum(amount), 0), 2) as total
      from public.mp_intents
      where (created_at at time zone 'America/Argentina/San_Juan')::date >= p_from
        and (created_at at time zone 'America/Argentina/San_Juan')::date <= p_to
      group by 1
    ) s;
    result := result || jsonb_build_object('mercadoPago', piece);
  exception when others then
    result := result || jsonb_build_object('mercadoPago', jsonb_build_object('error', 'sin acceso'));
  end;

  return result;
end;
$$;

revoke all on function public.desk_period_summary(date, date) from public;
grant execute on function public.desk_period_summary(date, date) to authenticated;
