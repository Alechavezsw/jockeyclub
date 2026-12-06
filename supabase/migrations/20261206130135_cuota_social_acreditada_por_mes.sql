-- Evidencia de cobro por mes calendario, independiente del día de vencimiento AMET.
-- Sólo lectura: los importes del auxiliar y las decisiones originales se conservan.
create or replace function app_private.social_month_payment_evidence(holder public.members, month_start date)
returns boolean language plpgsql stable security invoker set search_path = pg_catalog, public as $$
declare
  month_end date := (month_start + interval '1 month')::date;
  open_cap numeric;
  billed numeric;
  social_billed numeric;
  social_collected numeric;
  social_pending numeric;
  tennis_pending numeric;
  settled_imputation boolean;
  has_imputation boolean;
begin
  if month_start is null or month_start <= date '1900-01-10' then return false; end if;
  select coalesce(sum(p.capital_open),0), coalesce(sum(p.capital),0)
    into open_cap, billed from public.member_dues_periods p
    where p.member_id=holder.id and p.due_on >= month_start and p.due_on < month_end;

  -- Un acuerdo o una corrección de capital exigible prevalece sobre evidencia histórica.
  if exists (select 1 from public.dues_period_adjustments a
    where a.member_id=holder.id and a.due_on >= month_start and a.due_on < month_end
      and a.action='set' and a.capital > 0.009 and a.voided_at is null
      and cardinality(a.applied_payment_ids)=0)
    or exists (select 1 from public.member_dues_frozen_periods f
      join public.member_dues_frozen_agreements a on a.id=f.agreement_id and a.status='active'
      where f.member_id=holder.id and f.due_on >= month_start and f.due_on < month_end
        and open_cap > 0.009)
  then return false; end if;

  -- Sólo la última imputación social vigente de cada vencimiento describe su remanente.
  select count(*)>0, bool_and(last_payment.capital_open <= 0.009)
    into has_imputation, settled_imputation
  from (
    select distinct on (i.due_on) i.capital_open
    from public.dues_imputations i
    join public.member_payments p on p.id=i.payment_id and p.member_id=i.member_id
    where i.member_id=holder.id and i.due_on >= month_start and i.due_on < month_end
      and i.capital>0.009 and i.voided_at is null and p.amount>0
      and nullif(p.meta->>'voidedAt','') is null
      and lower(coalesce(p.meta->>'status','paid')) in ('paid','approved','confirmed','')
      and (lower(p.meta->>'chargeScope') in ('social','cuota_social','cuota')
        or (lower(coalesce(p.meta->>'chargeScope','')) in ('','mixto','all','social_tenis') and p.concept ~* '(cuota social|socio familiar|socio individual)'))
    order by i.due_on, i.created_at desc, i.id desc
  ) last_payment;
  if open_cap <= 0.009 and has_imputation then return coalesce(settled_imputation,false); end if;

  select sum(amount) filter (where social), sum(collected) filter (where social),
    sum(greatest(0,pending)) filter (where social),
    coalesce(sum(greatest(0,pending)) filter (where tennis),0)
  into social_billed,social_collected,social_pending,tennis_pending
  from (
    select l.amount,l.collected,l.pending,
      l.type_label ~* '^(cuota social|cuota [(]socio (individual|familiar))'
        and l.type_label !~* '(recargo|interes|tenis|tennis|inscrip|ajuste)' as social,
      l.type_label ~* 'abono[ _]+(tenis|tennis)' as tennis
    from public.fee_ledger_lines l where l.member_number=holder.member_number
      and l.line_date >= month_start and l.line_date < month_end
  ) lines;
  if coalesce(social_billed,0)<=0 or coalesce(social_collected,0)<social_billed-0.009
    or social_pending>0.009 then return false; end if;
  if open_cap>0.009 and (open_cap>tennis_pending+0.009
    or billed+0.009<social_billed+open_cap) then return false; end if;
  if has_imputation then return true; end if;

  -- Importaciones sin imputación: exigir además un recibo social del mismo socio y mes.
  return exists (
    select 1 from public.member_payments p
    where p.member_id=holder.id and p.amount>0
      and nullif(p.meta->>'voidedAt','') is null
      and lower(coalesce(p.meta->>'status','paid')) in ('paid','approved','confirmed','')
      and (lower(p.meta->>'chargeScope') in ('social','cuota_social','cuota')
        or (lower(coalesce(p.meta->>'chargeScope','')) in ('','mixto','all','social_tenis') and p.concept ~* '(cuota social|socio familiar|socio individual)'))
      and p.period_label in (to_char(month_start,'YYYY-MM'),to_char(month_start,'MM/YYYY'))
      and not exists (select 1 from public.dues_imputations i where i.payment_id=p.id)
  );
end $$;
revoke all on function app_private.social_month_payment_evidence(public.members,date) from public, anon, authenticated;

-- Conservar todas las reglas administrativas y sus precedencias en la función canónica.
do $migration$
declare
  definition text;
  updated text;
begin
  definition := pg_get_functiondef('public.member_social_month_fully_covered(uuid,text)'::regprocedure);
  updated := regexp_replace(definition, '  return false;([[:space:]]*end;[[:space:]]*\$function\$)',
    '  return case when p_period_ym ~ ''^[0-9]{4}-(0[1-9]|1[0-2])$'' and left(p_period_ym,4) <> ''0000''
    then app_private.social_month_payment_evidence(v_member, (p_period_ym || ''-01'')::date) else false end;\1');
  if updated=definition then raise exception 'No se encontró el fin del cálculo de cobertura social'; end if;
  execute updated;
end $migration$;

-- No retroceder una fecha ya reconocida en una ficha saldada con un cobro posterior
-- al vencimiento histórico. Una fecha guardada nunca salda capital abierto.
do $migration$
declare
  definition text := pg_get_functiondef('public.member_social_standing(uuid)'::regprocedure);
  anchor text := '  if v_cursor < v_today then';
  protection text := $body$  if v_member.outstanding_balance <= 0 and v_member.next_due_date > v_cursor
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
$body$;
begin
  if strpos(definition,anchor)=0 then raise exception 'No se encontró el cálculo de mora social'; end if;
  execute replace(definition,anchor,protection || anchor);
end $migration$;

-- Fuente común para las pantallas del titular y de Caja. Sólo devuelve fechas.
create or replace function public.settled_social_due_dates(p_member_id uuid)
returns setof date language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare
  holder public.members;
  due_day integer;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  select * into holder from public.members where id=p_member_id;
  if not found then return; end if;
  if (holder.profile_id=auth.uid() or public.has_staff_access() or exists (
    select 1 from public.members me where me.profile_id=auth.uid()
      and me.meta->>'familyPrincipalNumber'=holder.member_number
  )) is not true then raise insufficient_privilege; end if;
  due_day := case when public.member_is_amet_dues(holder) then 18 else 10 end;
  return query
    with months as (
      select date_trunc('month',p.due_on)::date as start from public.member_dues_periods p where p.member_id=holder.id
      union select date_trunc('month',i.due_on)::date from public.dues_imputations i where i.member_id=holder.id and i.voided_at is null
      union select date_trunc('month',l.line_date)::date from public.fee_ledger_lines l where l.member_number=holder.member_number
    ) select start + (due_day-1) from months where start > date '1900-01-10'
      and public.member_social_month_fully_covered(holder.id,to_char(start,'YYYY-MM')) order by start;
end $$;
revoke all on function public.settled_social_due_dates(uuid) from public,anon;
grant execute on function public.settled_social_due_dates(uuid) to authenticated;

-- Revalidar la cuota pedida incluso si la fila combinada sigue abierta por tenis.
do $migration$
declare
  definition text := pg_get_functiondef('public.cobro_assert_due_ons_collectable(uuid,jsonb,jsonb,numeric)'::regprocedure);
  anchor text := '    if public.cobro_due_already_paid(p_member_id, v_due) then';
  guard text := $body$    if v_open > 0.009
       and lower(coalesce(p_periodos->>'chargeScope','social')) not in ('abono_tenis','tenis','addon')
       and public.member_social_month_fully_covered(p_member_id,to_char(v_due,'YYYY-MM')) then
      raise exception 'La cuota social de ese mes ya está cubierta.';
    end if;
$body$;
begin
  if strpos(definition,anchor)=0 then raise exception 'No se encontró la validación de Caja'; end if;
  execute replace(definition,anchor,guard || anchor);
end $migration$;
