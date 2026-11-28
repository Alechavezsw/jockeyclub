-- Parte la plata del período: cuota, el 10 %, tenis y reservas.

create or replace function public.desk_period_plata(p_from date, p_to date)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with rows as (
    select
      amount,
      case
        when coalesce(meta->>'surcharge', '') ~ '^-?[0-9]+(\.[0-9]+)?$'
          then (meta->>'surcharge')::numeric
        else 0
      end as recargo,
      case
        when concept ilike '%abono tenis%' or coalesce(meta->>'chargeScope', '') = 'abono_tenis' then 'tenis'
        when concept ilike '%reserva%' or concept ilike '%alquiler%'
          or concept ilike '%seña%' or concept ilike '%sena%' then 'reserva'
        when concept ilike 'recargo:%' then 'recargo'
        else 'cuota'
      end as rubro
    from public.member_payments
    where paid_at >= p_from and paid_at <= p_to
  )
  select jsonb_build_object(
    'cuota', jsonb_build_object(
      'cantidad', count(*) filter (where rubro = 'cuota')::int,
      'total', round(coalesce(sum(amount) filter (where rubro in ('cuota', 'recargo')), 0), 2),
      'recargo', round(coalesce(sum(recargo) filter (where rubro = 'cuota'), 0) + coalesce(sum(amount) filter (where rubro = 'recargo'), 0), 2)
    ),
    'tenis', jsonb_build_object(
      'cantidad', count(*) filter (where rubro = 'tenis')::int,
      'total', round(coalesce(sum(amount) filter (where rubro = 'tenis'), 0), 2)
    ),
    'reserva', jsonb_build_object(
      'cantidad', count(*) filter (where rubro = 'reserva')::int,
      'total', round(coalesce(sum(amount) filter (where rubro = 'reserva'), 0), 2)
    )
  )
  from rows;
$$;

revoke all on function public.desk_period_plata(date, date) from public;
grant execute on function public.desk_period_plata(date, date) to authenticated;
