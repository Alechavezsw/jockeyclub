-- Cobertura y vencimiento: funciones reales verificadas el 11/12/2026, sin datos.
CREATE OR REPLACE FUNCTION public.member_social_month_fully_covered(p_member_id uuid, p_period_ym text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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

  return case when p_period_ym ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and left(p_period_ym,4) <> '0000'
    then app_private.social_month_payment_evidence(v_member, (p_period_ym || '-01')::date) else false end;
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


  -- reinstatement_standing_v1: una obligación financiada no es un mes nuevo.
  if exists(select 1 from app_private.reinstatement_cases c where c.member_id=v_member.id) then
    if app_private.reinstatement_unresolved_hold(v_member.id) then
      return jsonb_build_object('nextDue',null,'overdueSince',null,'monthsBehind',0,'hold',true);
    end if;
    select min(g.due_on),count(*) filter(where g.due_on<v_today)::int into v_cursor,v_months
      from app_private.gate_admission_periods(v_member) g where g.capital>0.009;
    if v_cursor is null then
      v_cursor:=v_member.next_due_date;
      if v_cursor is null or v_cursor<v_today then
        v_cursor:=(date_trunc('month',v_today)+interval '1 month')::date+(v_day-1);
      end if;
    end if;
    return jsonb_build_object('nextDue',v_cursor,'overdueSince',case when v_months>0 then v_cursor end,
      'monthsBehind',coalesce(v_months,0),'hold',false);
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

