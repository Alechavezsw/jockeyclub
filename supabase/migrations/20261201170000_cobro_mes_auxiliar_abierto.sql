-- Un mes del auxiliar que no tenía período abierto hacía caer el cobro entero
-- («Ese período no es cobrable en este momento»). Se abre ese mes, dentro del
-- saldo que todavía no está en un período, y el mismo mes con otro día
-- (AMET el 18, el recibo el 10) deja de frenar la fila.

insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
select g.member_id,
       g.due_on,
       g.pending,
       g.pending,
       case
         when g.due_on < (timezone('America/Argentina/San_Juan', now()))::date then g.pending
         else 0
       end
from (
  select member_id,
         due_on,
         pending,
         unexplained,
         sum(pending) over (partition by member_id order by due_on) as running
  from (
    select m.id as member_id,
           (to_char(f.line_date, 'YYYY-MM') || '-10')::date as due_on,
           round(sum(f.pending), 2) as pending,
           greatest(0, round(m.outstanding_balance - coalesce(o.open_capital, 0), 2)) as unexplained
    from public.fee_ledger_lines f
    join public.members m on m.member_number = f.member_number
    join (
      select member_id, coalesce(sum(capital_open), 0) as open_capital
      from public.member_dues_periods
      where capital_open > 0.01
        and due_on > date '1900-01-10'
      group by member_id
    ) o on o.member_id = m.id
    where f.pending > 0.01
      and f.type_label ilike 'Cuota%'
      and f.type_label not ilike '%tenis%'
      and f.line_date < date '2027-01-01'
      and not exists (
        select 1
        from public.member_dues_periods p
        where p.member_id = m.id
          and p.capital_open > 0.01
          and to_char(p.due_on, 'YYYY-MM') = to_char(f.line_date, 'YYYY-MM')
      )
    group by m.id, to_char(f.line_date, 'YYYY-MM'), m.outstanding_balance, o.open_capital
  ) raw
) g
where g.running <= g.unexplained + 0.01
on conflict (member_id, due_on) do nothing;

do $$
declare
  v_def text;
  v_next text;
  v_old text := $old$
      elsif coalesce(v_other_open, 0) > 0 and not v_adelanto then
        raise exception
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';$old$;
  v_new text := $new$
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
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';$new$;
begin
  v_def := pg_get_functiondef('public.cobro_assert_due_ons_collectable(uuid, jsonb, jsonb, numeric)'::regprocedure);
  if position('date_trunc(''month'', dp.due_on) = date_trunc(''month'', v_due)' in v_def) > 0 then
    return;
  end if;
  v_next := replace(v_def, v_old, v_new);
  if v_next = v_def then
    raise exception 'No se encontró el freno del cobro.';
  end if;
  execute v_next;
end $$;
