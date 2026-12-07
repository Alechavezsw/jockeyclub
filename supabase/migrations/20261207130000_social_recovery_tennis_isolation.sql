-- Aislar tenis durante la recuperación: nunca consumir crédito social ni exigir acuerdo social por deuda deportiva comprobada.
-- El saldo de ficha sigue siendo el saldo neto existente; no se reescribe deuda histórica.
create or replace function app_private.recovery_tennis_only(m public.members,p_deltas jsonb)
returns boolean language sql stable set search_path = '' as $fn$
  select app_private.social_recovery_tracked(m.meta)
    and public.member_delta_is_add_on_only(p_deltas,m.member_number);
$fn$;

create or replace function app_private.recovery_social_credit(m public.members)
returns numeric language sql stable set search_path = '' as $fn$
  select greatest(0,-coalesce(m.outstanding_balance,0) +
    case when app_private.social_recovery_tracked(m.meta) then greatest(0,coalesce((
      select sum(e.amount) from public.member_dues_entries e
      where e.member_id=m.id and e.charge_scope='abono_tenis'),0)) else 0 end);
$fn$;

create or replace function app_private.recovery_requires_social_agreement(m public.members)
returns boolean language plpgsql stable set search_path = '' as $fn$
declare
  v_tennis numeric;
  v_pending numeric;
  v_scoped numeric;
  v_social numeric;
  v_periods numeric;
begin
  if coalesce(m.outstanding_balance,0)<=0.01 then return false; end if;
  if exists(select 1 from app_private.gate_social_periods(m) g where g.capital>0.009) then return true; end if;
  select coalesce(sum(amount) filter(where charge_scope='abono_tenis'),0),
         coalesce(sum(amount) filter(where charge_scope='cuota_social'),0)
  into v_scoped,v_social from public.member_dues_entries where member_id=m.id;
  if v_social>0.01 then return true; end if;
  if v_scoped>0.01 and v_scoped>=m.outstanding_balance-0.01 then return false; end if;
  select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0),coalesce(sum(pending),0)
  into v_tennis,v_pending from public.fee_ledger_lines where member_number=m.member_number and pending>0;
  select coalesce(sum(capital_open),0) into v_periods from public.member_dues_periods where member_id=m.id and capital_open>0;
  -- Compatibilidad con cargos anteriores al alcance explícito: solo prueba exacta de deuda deportiva.
  if v_tennis>0.01 and abs(v_tennis-v_pending)<=0.01
     and abs(v_tennis-m.outstanding_balance)<=0.01 and abs(v_tennis-v_periods)<=0.01 then
    return false;
  end if;
  return true;
end;
$fn$;
revoke all on function app_private.recovery_tennis_only(public.members,jsonb) from public,anon,authenticated;
revoke all on function app_private.recovery_social_credit(public.members) from public,anon,authenticated;
revoke all on function app_private.recovery_requires_social_agreement(public.members) from public,anon,authenticated;


do $patch$
declare v_definition text := pg_get_functiondef('public.recuperar_titular_migracion(uuid,text,text,text,numeric,timestamptz,text)'::regprocedure);
begin
  if position('recovery_tennis_agreement_v1' in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,$a$    if v_before.outstanding_balance>0.01 and not exists ($a$,'')))/length($a$    if v_before.outstanding_balance>0.01 and not exists ($a$)<>1 then raise exception 'Anclaje de recuperar_titular_migracion no coincide'; end if;
  v_definition:=replace(v_definition,$a$    if v_before.outstanding_balance>0.01 and not exists ($a$,$b$    -- recovery_tennis_agreement_v1
    if app_private.recovery_requires_social_agreement(v_before) and not exists ($b$);
  execute v_definition;
end;
$patch$;

do $patch$
declare v_definition text := pg_get_functiondef('public.apply_member_balance_deltas(jsonb)'::regprocedure);
begin
  if position('recovery_tennis_liquidation_v1' in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,$a$    where m.outstanding_balance < -0.01
      and coalesce(per->>'dueOn', '')$a$,'')))/length($a$    where m.outstanding_balance < -0.01
      and coalesce(per->>'dueOn', '')$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$    where m.outstanding_balance < -0.01
      and coalesce(per->>'dueOn', '')$a$,$b$    where app_private.recovery_social_credit(m) > 0.01
      and not app_private.recovery_tennis_only(m,p_deltas)
      and coalesce(per->>'dueOn', '')$b$);
  if (length(v_definition)-length(replace(v_definition,$a$  select m.id, greatest(0, -m.outstanding_balance)
  from public.members m
  where m.outstanding_balance < 0;$a$,'')))/length($a$  select m.id, greatest(0, -m.outstanding_balance)
  from public.members m
  where m.outstanding_balance < 0;$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$  select m.id, greatest(0, -m.outstanding_balance)
  from public.members m
  where m.outstanding_balance < 0;$a$,$b$  -- recovery_tennis_liquidation_v1
  select m.id, app_private.recovery_social_credit(m)
  from public.members m
  where app_private.recovery_social_credit(m)>0;$b$);
  if (length(v_definition)-length(replace(v_definition,$a$    insert into public.member_dues_entries (member_id, amount, kind, source)
    select$a$,'')))/length($a$    insert into public.member_dues_entries (member_id, amount, kind, source)
    select$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$    insert into public.member_dues_entries (member_id, amount, kind, source)
    select$a$,$b$    insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
    select$b$);
  if (length(v_definition)-length(replace(v_definition,$a$      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento')
    from parsed d$a$,'')))/length($a$      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento')
    from parsed d$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento')
    from parsed d$a$,$b$      'liquidacion:' || d.member_number || ':' || coalesce(d.due_on, 'sin-vencimiento'),
      case when app_private.recovery_tennis_only(m,p_deltas) then 'abono_tenis' else null end
    from parsed d$b$);
  if (length(v_definition)-length(replace(v_definition,$a$      p.capital
      - coalesce(pre.prepaid, 0)
      - least(p.capital, coalesce(cr.credit, 0))$a$,'')))/length($a$      p.capital
      - coalesce(pre.prepaid, 0)
      - least(p.capital, coalesce(cr.credit, 0))$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$      p.capital
      - coalesce(pre.prepaid, 0)
      - least(p.capital, coalesce(cr.credit, 0))$a$,$b$      case when app_private.recovery_tennis_only(m,p_deltas) then p.capital
      when app_private.social_recovery_tracked(m.meta) then p.capital - least(greatest(0,p.capital-p.tennis_capital),coalesce(pre.prepaid,0)+coalesce(cr.credit,0))
      else p.capital - coalesce(pre.prepaid,0) - least(p.capital,coalesce(cr.credit,0)) end$b$);
  if (length(v_definition)-length(replace(v_definition,$a$      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base
    from jsonb_array_elements$a$,'')))/length($a$      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base
    from jsonb_array_elements$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base
    from jsonb_array_elements$a$,$b$      round(coalesce((per->>'lateBase')::numeric, 0), 2) as late_base,
      greatest(0,least(round(coalesce((per->>'tennisCapital')::numeric,0),2),round(coalesce((per->>'capital')::numeric,0),2))) as tennis_capital
    from jsonb_array_elements$b$);
  if (length(v_definition)-length(replace(v_definition,$a$      where e->>'memberId' in (select member_number from _liq_inserted)
    ), '[]'::jsonb)$a$,'')))/length($a$      where e->>'memberId' in (select member_number from _liq_inserted)
    ), '[]'::jsonb)$a$)<>1 then raise exception 'Anclaje de apply_member_balance_deltas no coincide'; end if;
  v_definition:=replace(v_definition,$a$      where e->>'memberId' in (select member_number from _liq_inserted)
    ), '[]'::jsonb)$a$,$b$      where e->>'memberId' in (select member_number from _liq_inserted)
      and not exists(select 1 from public.members m2 where m2.member_number=e->>'memberId' and app_private.recovery_tennis_only(m2,p_deltas))
    ), '[]'::jsonb)$b$);
  execute v_definition;
end;
$patch$;

-- El cobro de tenis conserva sus validaciones de período y auxiliar, pero no usa el saldo neto social como tope.
do $patch$
declare v_definition text := pg_get_functiondef('app_private.caja_aplicar_conceptos(public.member_payments,jsonb,numeric)'::regprocedure);
begin
  if position('recovery_tennis_cash_v1' in v_definition)>0 then return; end if;
  if (length(v_definition)-length(replace(v_definition,$a$  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior) then$a$,'')))/length($a$  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior) then$a$)<>1 then raise exception 'Anclaje de caja_aplicar_conceptos no coincide'; end if;
  v_definition:=replace(v_definition,$a$  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior) then$a$,$b$  -- recovery_tennis_cash_v1: el saldo neto puede ser negativo por crédito social, sin cancelar deuda deportiva.
  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior)
    and not (social=0 and credito=0 and descuento=0 and app_private.social_recovery_tracked(socio.meta)
      and (select coalesce(sum(e.amount),0) from public.member_dues_entries e
        where e.member_id=socio.id and e.charge_scope='abono_tenis'
          and e.source is distinct from 'payment:'||p.id::text) >= tenis-0.01) then$b$);
  execute v_definition;
end;
$patch$;
