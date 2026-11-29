-- Cobertura mensual canónica de la cuota social.
-- No inserta pagos, imputaciones, créditos ni asientos.
-- La sincronización solo escribe next_due_date y overdue_since.

create or replace function public.member_social_month_fully_covered(
  p_member_id uuid,
  p_period_ym text
)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_member public.members%rowtype;
  v_free text;
  v_cov text;
  v_limit text;
begin
  if p_member_id is null or p_period_ym !~ '^\d{4}-\d{2}$' then
    return false;
  end if;

  select * into v_member from public.members where id = p_member_id;
  if not found then
    return false;
  end if;

  if public.member_is_dues_exempt(v_member) then
    return true;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(coalesce(v_member.meta->'feeLedgerAdminPartialReconcile', '[]'::jsonb)) r
    where left(coalesce(r->>'period', ''), 7) = p_period_ym
  ) then
    return false;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(coalesce(v_member.meta->'feeLedgerAdminReconcile', '[]'::jsonb)) r
    where left(coalesce(r->>'period', ''), 7) = p_period_ym
      and coalesce(r->>'status', 'regularizado') is distinct from 'parcial'
  ) then
    return true;
  end if;

  v_free := left(coalesce(v_member.meta->>'duesFreeThrough', ''), 7);
  v_cov := left(coalesce(v_member.meta->>'duesCoveredThrough', ''), 7);
  if v_free ~ '^\d{4}-\d{2}$' and v_cov ~ '^\d{4}-\d{2}$' then
    v_limit := least(v_free, v_cov);
  else
    v_limit := case
      when v_free ~ '^\d{4}-\d{2}$' then v_free
      when v_cov ~ '^\d{4}-\d{2}$' then v_cov
      else ''
    end;
  end if;
  if v_limit ~ '^\d{4}-\d{2}$' and p_period_ym <= v_limit then
    return true;
  end if;

  if exists (
    select 1
    from jsonb_array_elements_text(coalesce(v_member.meta->'prepaidSocialDueOns', '[]'::jsonb)) d
    where left(d, 7) = p_period_ym
  ) then
    return true;
  end if;

  if exists (
    select 1
    from public.member_dues_periods p
    where p.member_id = p_member_id
      and to_char(p.due_on, 'YYYY-MM') = p_period_ym
      and p.due_on > date '1900-01-10'
      and coalesce(p.capital, 0) > 0.009
  ) and not exists (
    select 1
    from public.member_dues_periods p
    where p.member_id = p_member_id
      and to_char(p.due_on, 'YYYY-MM') = p_period_ym
      and p.due_on > date '1900-01-10'
      and coalesce(p.capital_open, 0) > 0.009
  ) then
    return true;
  end if;

  return false;
end;
$$;

revoke all on function public.member_social_month_fully_covered(uuid, text) from public, anon, authenticated;
grant execute on function public.member_social_month_fully_covered(uuid, text) to service_role;

create or replace function public.member_period_is_covered(
  p_member_id uuid,
  p_period_ym text
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.member_social_month_fully_covered(p_member_id, p_period_ym);
$$;

revoke all on function public.member_period_is_covered(uuid, text) from public;
grant execute on function public.member_period_is_covered(uuid, text) to authenticated, service_role;

create or replace function public.member_social_standing(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.member_social_standing(uuid) from public, anon, authenticated;
grant execute on function public.member_social_standing(uuid) to service_role;

create or replace function public.sync_own_dues_standing()
returns jsonb
language plpgsql
security definer
set search_path = public
set time zone 'America/Argentina/Buenos_Aires'
as $$
declare
  m public.members%rowtype;
  v_stand jsonb;
  v_next date;
  v_overdue date;
  v_months int := 0;
  v_surcharge numeric := 0;
  v_outstanding numeric := 0;
  v_day int := 10;
  v_last date;
begin
  if auth.uid() is null then
    return null;
  end if;

  select * into m
  from public.members
  where profile_id = auth.uid()
  limit 1;

  if not found then
    return null;
  end if;

  v_outstanding := coalesce(m.outstanding_balance, 0);
  if public.member_is_amet_dues(m) then
    v_day := 18;
  end if;

  select max(p.paid_at)::date into v_last
  from public.member_payments p
  where p.member_id = m.id
    and coalesce(p.meta->>'status', '') not in ('void', 'anulled', 'cancelled');

  if public.member_is_dues_exempt(m) then
    return jsonb_build_object(
      'outstanding', 0,
      'monthsBehind', 0,
      'nextDue', null,
      'overdueSince', null,
      'lastPaymentDate', m.meta->>'lastPaymentDate',
      'monthly', 0,
      'surcharge', 0,
      'payable', 0,
      'dueDay', v_day
    );
  end if;

  v_stand := public.member_social_standing(m.id);
  if coalesce((v_stand->>'hold')::boolean, false) then
    return jsonb_build_object(
      'outstanding', v_outstanding,
      'monthsBehind', 0,
      'nextDue', m.next_due_date,
      'overdueSince', m.overdue_since,
      'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
      'monthly', 0,
      'surcharge', 0,
      'payable', v_outstanding,
      'dueDay', v_day
    );
  end if;

  v_next := (v_stand->>'nextDue')::date;
  v_overdue := nullif(v_stand->>'overdueSince', '')::date;
  v_months := coalesce((v_stand->>'monthsBehind')::int, 0);

  if not public.member_is_amet_dues(m) and v_months > 0 then
    select coalesce(sum(round(p.late_base * 0.10, 2)), 0)
      into v_surcharge
    from public.member_dues_periods p
    where p.member_id = m.id
      and p.capital_open > 0.009
      and p.due_on > date '1900-01-10'
      and p.due_on < public.club_today()
      and not exists (
        select 1
        from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
        where fp.member_id = m.id
          and fp.due_on = p.due_on
          and fa.status = 'active'
      );
  end if;

  update public.members
  set next_due_date = v_next,
      overdue_since = v_overdue,
      updated_at = now()
  where id = m.id
    and (
      next_due_date is distinct from v_next
      or overdue_since is distinct from v_overdue
    );

  return jsonb_build_object(
    'outstanding', v_outstanding,
    'monthsBehind', v_months,
    'nextDue', v_next,
    'overdueSince', v_overdue,
    'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
    'monthly', 0,
    'surcharge', coalesce(v_surcharge, 0),
    'payable', round(v_outstanding + coalesce(v_surcharge, 0), 2),
    'dueDay', v_day
  );
end;
$$;

revoke all on function public.sync_own_dues_standing() from public, anon;
grant execute on function public.sync_own_dues_standing() to authenticated;

create or replace function public.cobro_next_due_after_advance(
  p_member_id uuid,
  p_due date
)
returns date
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_due date := p_due;
  v_day int := 10;
  v_guard int := 0;
begin
  if p_member_id is null or p_due is null then
    return p_due;
  end if;
  v_day := extract(day from p_due)::int;
  if v_day < 1 or v_day > 28 then
    v_day := 10;
  end if;
  while v_due is not null
    and v_guard < 24
    and public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM'))
  loop
    v_due := (date_trunc('month', v_due) + interval '1 month')::date + (v_day - 1);
    v_guard := v_guard + 1;
  end loop;
  return v_due;
end;
$$;

revoke all on function public.cobro_next_due_after_advance(uuid, date) from public;
grant execute on function public.cobro_next_due_after_advance(uuid, date) to service_role;

do $$
declare
  v_sql text;
  v_old text := $old$if public.cobro_due_has_payment_evidence(p_member_id, v_due) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;$old$;
  v_new text := $new$if public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM')) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;$new$;
begin
  v_sql := replace(
    pg_get_functiondef('public.cobro_assert_due_ons_collectable(uuid, jsonb, jsonb, numeric)'::regprocedure),
    E'\r\n',
    E'\n'
  );
  if position('member_social_month_fully_covered' in v_sql) = 0 then
    if position(v_old in v_sql) = 0 then
      raise exception 'No se encontró el control de período ya pago.';
    end if;
    v_sql := replace(v_sql, v_old, v_new);
    execute v_sql;
  end if;
end;
$$;

-- Marcas autorizadas. No crea movimientos de dinero.
update public.members
set meta = jsonb_set(
      jsonb_set(coalesce(meta, '{}'::jsonb), '{duesFreeThrough}', '"2027-01"', true),
      '{duesCoveredThrough}',
      '"2027-01"',
      true
    ),
    updated_at = now()
where member_number = '9624'
  and (
    coalesce(meta->>'duesFreeThrough', '') is distinct from '2027-01'
    or coalesce(meta->>'duesCoveredThrough', '') is distinct from '2027-01'
  );

update public.members m
set next_due_date = ((public.member_social_standing(m.id)->>'nextDue')::date),
    overdue_since = nullif(public.member_social_standing(m.id)->>'overdueSince', '')::date,
    updated_at = now()
where m.member_number in ('101046', '9624', '10018', '111681')
  and (
    m.next_due_date is distinct from ((public.member_social_standing(m.id)->>'nextDue')::date)
    or m.overdue_since is distinct from nullif(public.member_social_standing(m.id)->>'overdueSince', '')::date
  );
