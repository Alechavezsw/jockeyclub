-- Proyección de lectura compartida por el molinete, la entrada y el canon de pileta.
create index if not exists fee_ledger_member_month_gate_idx
  on public.fee_ledger_lines (member_number, line_date);

create function app_private.gate_social_periods(holder public.members)
returns table (due_on date, capital numeric)
language plpgsql stable security invoker set search_path = pg_catalog, public as $$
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
end $$;
revoke all on function app_private.gate_social_periods(public.members) from public, anon, authenticated;

create function public.gate_social_standing(p_number text)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  holder public.members;
begin
  if auth.uid() is null or (public.has_staff_access() or exists (
    select 1 from public.members m where m.profile_id=auth.uid()
      and (m.member_number=p_number or m.meta->>'familyPrincipalNumber'=p_number)
  )) is not true then raise insufficient_privilege; end if;
  select * into strict holder from public.members where member_number=p_number;
  return (select coalesce(jsonb_agg(jsonb_build_object('dueOn',p.due_on,'capital',p.capital) order by p.due_on),'[]'::jsonb)
    from app_private.gate_social_periods(holder) p);
end $$;
revoke all on function public.gate_social_standing(text) from public, anon;
grant execute on function public.gate_social_standing(text) to authenticated;

create or replace function app_private.pool_season_quote(p_payer uuid,p_numbers text[],p_items jsonb default '[]')
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare
  quote jsonb;
  holder public.members;
  settings jsonb;
begin
  quote := app_private.pool_season_beneficiaries(p_payer,p_numbers);
  select * into strict holder from public.members where id=p_payer;
  select value into settings from public.app_settings where key='pool';
  if coalesce((settings->>'seasonBlocksUnpaidDues')::boolean,true) and exists (
    select 1 from app_private.gate_social_periods(holder) p
    where p.due_on < public.club_today() and p.capital > coalesce((
      select sum((i->>'capital')::numeric) from jsonb_array_elements(p_items) i
      where i->>'scope'='cuota_social' and date_trunc('month',(i->>'dueOn')::date)=date_trunc('month',p.due_on)
    ),0)
  ) then raise exception 'Regularizá primero la cuota social vencida del titular.' using errcode='JC001'; end if;
  return quote;
end $$;
