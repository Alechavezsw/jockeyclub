-- Rectificación de cuotas: consulta pura, vista previa y confirmación atómica.
-- No contiene socios, importes ni correcciones de producción.
-- El saldo registrado y la cotización de Caja conservan significados distintos.
begin;

create table if not exists app_private.member_dues_corrections (
  id uuid primary key default gen_random_uuid(),
  request_id text not null unique,
  member_id uuid not null references public.members(id),
  request jsonb not null,
  before_state jsonb not null,
  after_state jsonb not null,
  result jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
revoke all on app_private.member_dues_corrections from public, anon, authenticated;

create table if not exists app_private.member_plan_imputation_effects (
  imputation_id uuid primary key,
  member_id uuid not null,
  due_on date not null,
  amount numeric(14,2) not null default 0
);
revoke all on app_private.member_plan_imputation_effects from public, anon, authenticated;

create or replace function app_private.can_correct_member_dues()
returns boolean language sql stable set search_path='' as $$
  select auth.uid() is not null and (
    public.current_role()::text in ('admin','superadmin','accountant')
    or public.user_has_role('admin') or public.user_has_role('superadmin') or public.user_has_role('accountant'));
$$;
create or replace function app_private.can_correct_member_balance()
returns boolean language sql stable set search_path='' as $$
  select auth.uid() is not null and (
    public.current_role()::text in ('superadmin','accountant')
    or public.user_has_role('superadmin') or public.user_has_role('accountant'));
$$;

-- Motor compartido: Caja y la proyección de una corrección usan la misma regla.
-- Los datos del libro se reciben como valores; consultar no requiere escribir
-- obligaciones temporales ni ejecutar un cobro con rollback.
create or replace function app_private.caja_social_period_quote_values(
  m public.members, due date, period_capital numeric, period_open numeric, period_late numeric,
  historical numeric, original numeric, collected numeric, line_count integer,
  tennis numeric, tennis_collected numeric, remainder jsonb,
  payment_evidence boolean, admin_clear boolean, frozen boolean, inactive boolean
) returns jsonb language plpgsql stable set search_path=pg_catalog,public as $$
declare open_social numeric; late numeric; included boolean; full_unpaid boolean;
begin
  if period_open is null or period_open<=0 then return null; end if;
  if remainder is not null then
    return remainder||jsonb_build_object('historicalCapital',historical,'capital',(remainder->>'capitalOpen')::numeric,
      'tennisIncluded',(remainder->>'tennisCapitalOpen')::numeric>0,'repriced',false,'verifiedRemainder',true);
  end if;
  if line_count=0 then
    if tennis>0 then return null; end if;
    historical:=period_open; original:=period_capital;
  end if;
  included:=tennis>0 and period_open=historical+tennis;
  if period_open<>historical and not included then return null; end if;
  if historical<=0 then return null; end if;
  open_social:=historical; late:=least(period_late,historical);
  full_unpaid:=line_count>0 and historical=original and collected=0
    and (period_open=period_capital or period_capital-period_open=tennis_collected)
    and not payment_evidence and not admin_clear and not frozen and not inactive;
  if full_unpaid then
    open_social:=app_private.caja_current_social_tariff(m);
    late:=case when period_late>0 then open_social else 0 end;
  end if;
  return jsonb_build_object('dueOn',due,'capital',open_social,'lateBase',late,
    'historicalCapital',historical,'tennisCapitalOpen',case when included then tennis else 0 end,
    'tennisIncluded',included,'repriced',open_social<>historical,'verifiedRemainder',false);
end $$;

create or replace function app_private.dues_correction_quote(state jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare m public.members; p jsonb; l jsonb; q jsonb; remainder jsonb; prior_period jsonb;
  rows jsonb:='[]'; schedule jsonb:='[]'; dues jsonb:='[]';
  due date; historical numeric; original numeric; collected numeric; tennis numeric; tennis_collected numeric;
  n integer; fixed boolean; evidence boolean; inactive boolean; surcharge numeric; capital_sum numeric:=0; surcharge_sum numeric:=0;
begin
  m:=jsonb_populate_record(null::public.members,state->'member');
  for p in select value from jsonb_array_elements(state->'periods') order by value->>'dueOn' loop
    due:=(p->>'dueOn')::date;
    if due<=date '1900-01-10' or (p->>'capitalOpen')::numeric<=0.009 or coalesce((p->>'covered')::boolean,false) then continue; end if;
    historical:=0; original:=0; collected:=0; tennis:=0; tennis_collected:=0; n:=0;
    for l in select value from jsonb_array_elements(state#>'{_sources,feeLedgerLines}') loop
      if left(coalesce(l->>'line_date',''),7)<>to_char(due,'YYYY-MM') then continue; end if;
      if app_private.caja_social_fee(jsonb_populate_record(null::public.fee_ledger_lines,l)) then
        n:=n+1; historical:=historical+greatest(coalesce((l->>'pending')::numeric,0),0);
        original:=original+coalesce((l->>'amount')::numeric,0); collected:=collected+coalesce((l->>'collected')::numeric,0);
      elsif public.mp_is_tennis_fee(l->>'type_label') then
        tennis:=tennis+greatest(coalesce((l->>'pending')::numeric,0),0);
        tennis_collected:=tennis_collected+coalesce((l->>'collected')::numeric,0);
      end if;
    end loop;
    fixed:=coalesce((p->>'amountMode')='fixed',false);
    evidence:=exists(select 1 from jsonb_array_elements(state#>'{_sources,imputations}') i
      join jsonb_array_elements(state#>'{_sources,payments}') pay on pay->>'id'=i->>'payment_id'
      where i->>'due_on'=due::text and nullif(i->>'voided_at','') is null and (i->>'capital')::numeric>0.009
        and coalesce(pay#>>'{meta,status}','paid') not in ('void','cancelled'));
    inactive:=exists(select 1 from public.inactive_reinstatement_periods z where z.member_id=m.id and z.period=to_char(due,'YYYY-MM'));
    remainder:=app_private.caja_tariff_remainder(m.id,due);
    select value into prior_period from jsonb_array_elements(state#>'{_sources,periods}') where value->>'due_on'=due::text;
    if prior_period is null or (prior_period->>'capital')::numeric<>(p->>'capital')::numeric
      or (prior_period->>'capital_open')::numeric<>(p->>'capitalOpen')::numeric
      or (prior_period->>'late_base')::numeric<>(p->>'lateBase')::numeric
      or (remainder is not null and historical<>coalesce((remainder->>'historicalCapitalOpen')::numeric,-1)) then remainder:=null; end if;
    q:=app_private.caja_social_period_quote_values(m,due,(p->>'capital')::numeric,(p->>'capitalOpen')::numeric,
      (p->>'lateBase')::numeric,historical,original,collected,n,tennis,tennis_collected,
      remainder,
      evidence,exists(select 1 from public.cobro_admin_clear_rows(m.meta) c
        where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons)),fixed,inactive);
    if q is null then
      -- Un período exclusivamente deportivo se conserva y no se cotiza como cuota.
      if historical<=0 and tennis>0 then continue; end if;
      raise exception 'El mes % no coincide entre obligación y auxiliar. Revisá su desglose.',to_char(due,'YYYY-MM') using errcode='22023';
    end if;
    surcharge:=app_private.caja_period_surcharge_values(due,(q->>'lateBase')::numeric,(q->>'capital')::numeric,
      public.club_today(),fixed,inactive);
    capital_sum:=capital_sum+(q->>'capital')::numeric; surcharge_sum:=surcharge_sum+surcharge;
    rows:=rows||jsonb_build_array(q||jsonb_build_object('surcharge',surcharge,'total',(q->>'capital')::numeric+surcharge,
      'frozenHistorical',fixed));
    dues:=dues||to_jsonb(due);
    schedule:=schedule||jsonb_build_array(jsonb_build_object('dueOn',due,'capital',(q->>'capital')::numeric,
      'lateBase',case when fixed then 0 else (q->>'lateBase')::numeric end,'surcharge',surcharge,'frozenHistorical',fixed));
  end loop;
  return jsonb_build_object('paidAt',public.club_today(),'method','efectivo','periods',rows,'dueOns',dues,
    'schedule',schedule,'capital',capital_sum,'surcharge',surcharge_sum,'total',capital_sum+surcharge_sum);
end $$;

-- Cada nueva línea se acompaña con su contrapartida de auditoría cuando
-- corresponde. Nunca se incrementa collected para simular un pago.
create or replace function app_private.dues_correction_line(
  m jsonb, key text, due date, amount numeric, pending numeric, kind text, reason text, account text
) returns jsonb language sql immutable set search_path='' as $$
  select jsonb_build_object('id','preview:'||key,'account_id',account,
    'member_number',m->>'member_number','member_name',coalesce(m->>'full_name',''),
    'dni',coalesce(m->>'document_number',''),'line_date',due,'date_label',coalesce(to_char(due,'MM/YYYY'),''),
    'type_label',case when kind='social' then 'Cuota social' when kind='contra' then 'Contraajuste administrativo'
      else 'Ajuste administrativo de cuenta sin mes' end,
    'description',case when kind='social' then 'Cuota social documentada por rectificación administrativa'
      when kind='balance' then 'Saldo administrativo documentado; detalle en auditoría'
      else 'Contrapartida administrativa; detalle en auditoría' end,
    'amount',amount,'pending',pending,'collected',0,
    'source',case when kind='contra' then 'dues_correction_contraajuste' else 'dues_correction' end);
$$;

create or replace function app_private.dues_correction_due(mid uuid,value text)
returns date language plpgsql stable set search_path='' as $$
declare m public.members; due date; stored date; n integer;
begin
  if coalesce(value,'') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
    raise exception 'Cada cuota necesita un mes válido.' using errcode='22023'; end if;
  due:=value::date;
  select count(*),min(d.due_on) into n,stored from public.member_dues_periods d
    where d.member_id=mid and date_trunc('month',d.due_on)=date_trunc('month',due);
  if n>1 then raise exception 'El mes tiene más de una obligación. Revisá el desglose antes de corregirlo.' using errcode='22023'; end if;
  if n=1 then return stored; end if;
  select * into strict m from public.members where id=mid;
  return make_date(extract(year from due)::integer,extract(month from due)::integer,
    case when public.member_is_amet_dues(m) then 18 else 10 end);
end $$;

create or replace function app_private.project_member_dues_correction(mid uuid,changes jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare before_state jsonb; projected jsonb; sources jsonb; m public.members; reason text; actions jsonb;
  p jsonb; old_period jsonb; new_period jsonb; periods jsonb; lines jsonb; l jsonb; changed_lines jsonb;
  old_plan jsonb; new_plan jsonb; plan_action text; item jsonb; old_item jsonb; items jsonb:='[]'; due date;
  seen text[]:='{}'; fixed_changed boolean:=false; had_frozen boolean; amount_mode text;
  cap numeric; old_open numeric; historical numeric; ledger_cap numeric; verified_remainder jsonb;
  tennis numeric; paid numeric; paid_evidence boolean;
  delta_social numeric:=0; transferred numeric:=0; balance_delta numeric:=0; aux_delta numeric; residual numeric;
  remaining numeric; take numeric; old_balance numeric; target numeric; account text; serial integer:=0;
  source_ids text[]:='{}'; covered jsonb; quote jsonb; blockers jsonb:='[]'; warnings jsonb:='[]';
  payable numeric; already_paid numeric; entry jsonb; canonical jsonb; action text; unallocated jsonb;
begin
  if not coalesce(app_private.can_correct_member_dues(),false) then raise insufficient_privilege using message='Sin permiso para corregir cuotas.'; end if;
  if jsonb_typeof(changes) is distinct from 'object' then raise exception 'Falta el detalle de la corrección.' using errcode='22023'; end if;
  if coalesce(changes->>'version','1')<>'1' then raise exception 'Versión de corrección no compatible.' using errcode='22023'; end if;
  before_state:=app_private.member_dues_correction_state(mid); sources:=before_state->'_sources';
  m:=jsonb_populate_record(null::public.members,before_state->'member');
  reason:=btrim(coalesce(changes->>'reason',''));
  if length(reason) not between 8 and 1000 then raise exception 'Escribí el motivo y respaldo de la corrección (8 a 1000 caracteres).' using errcode='22023'; end if;
  if coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then
    raise exception 'La cuota social se corrige en la ficha del titular; no se mueve la deuda del integrante.' using errcode='22023'; end if;
  if public.member_is_dues_exempt(m) then raise exception 'La cuenta está exenta de cuota social. Revisá su concepto antes de corregirla.' using errcode='22023'; end if;
  if exists(select 1 from app_private.reinstatement_plans r where r.member_id=mid and r.status='active') then
    raise exception 'Hay una reincorporación activa. La corrección debe respetar ese trámite y sus cuotas.' using errcode='22023'; end if;
  actions:=coalesce(changes->'periods','[]'); covered:=coalesce(changes->'coveredDueOns','[]');
  if jsonb_typeof(actions)<>'array' or jsonb_array_length(actions)>120 or jsonb_typeof(covered)<>'array'
    or jsonb_array_length(covered)>120 or jsonb_typeof(coalesce(changes->'unallocatedTransfers','[]'))<>'array' then
    raise exception 'El detalle de meses o fuentes no es válido.' using errcode='22023'; end if;
  select coalesce(jsonb_agg(a||jsonb_build_object('dueOn',app_private.dues_correction_due(mid,a->>'dueOn'))),'[]')
    into actions from jsonb_array_elements(actions) a;
  select coalesce(jsonb_agg(to_jsonb(app_private.dues_correction_due(mid,trim(both '"' from a::text)))),'[]')
    into covered from jsonb_array_elements(covered) a;
  old_plan:=nullif(before_state->'paymentPlan','null'); new_plan:=old_plan;
  plan_action:=coalesce(changes#>>'{paymentPlan,action}','keep');
  if plan_action not in ('keep','replace','close') then raise exception 'Acción de plan inválida.' using errcode='22023'; end if;
  if plan_action='replace' then
    new_plan:=changes#>'{paymentPlan,value}';
    if jsonb_typeof(new_plan) is distinct from 'object' or jsonb_typeof(new_plan->'installments') is distinct from 'array'
      or jsonb_array_length(new_plan->'installments')>120
      or coalesce(new_plan->>'origin','connect') not in ('connect','previo') then
      raise exception 'El plan necesita un detalle válido de cuotas.' using errcode='22023'; end if;
    for item in select value from jsonb_array_elements(new_plan->'installments') order by value->>'dueOn' loop
      select value into old_item from jsonb_array_elements(coalesce(old_plan->'installments','[]')) where value->>'dueOn'=item->>'dueOn';
      if old_item is not null and not coalesce((old_item->>'linkedToDues')::boolean,true) then
        if coalesce((item->>'linkedToDues')::boolean,true)
          or item->'capital' is distinct from old_item->'capital'
          or item->'surcharge' is distinct from old_item->'surcharge'
          or item->'payable' is distinct from old_item->'payable'
          or item->'paid' is distinct from old_item->'paid' then
          raise exception 'Una cuota no vinculada conserva su concepto, importe e historial.' using errcode='22023'; end if;
        item:=old_item;
      end if;
      if coalesce((item->>'linkedToDues')::boolean,true) then due:=app_private.dues_correction_due(mid,item->>'dueOn');
      else
        if coalesce(item->>'dueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then raise exception 'El plan necesita fechas válidas.' using errcode='22023'; end if;
        due:=(item->>'dueOn')::date;
      end if;
      item:=item||jsonb_build_object('dueOn',due);
      if due::text=any(seen) then raise exception 'El plan repite un mes.' using errcode='22023'; end if;
      seen:=array_append(seen,due::text);
      if jsonb_typeof(item->'capital') is distinct from 'number'
        or (item ? 'payable' and jsonb_typeof(item->'payable') is distinct from 'number')
        or (item ? 'paid' and jsonb_typeof(item->'paid') is distinct from 'number')
        or (item ? 'surcharge' and jsonb_typeof(item->'surcharge') is distinct from 'number') then
        raise exception 'Los importes del plan deben ser números finitos.' using errcode='22023'; end if;
      cap:=coalesce((item->>'capital')::numeric,0); payable:=coalesce((item->>'payable')::numeric,cap+coalesce((item->>'surcharge')::numeric,0));
      paid:=coalesce((item->>'paid')::numeric,0);
      if cap<0 or cap>10000000 or cap<>round(cap,2) or payable<=0 or payable>10000000
        or payable<>round(payable,2) or paid<0 or paid<>round(paid,2) or paid>payable
        or payable<>cap+coalesce((item->>'surcharge')::numeric,0) then raise exception 'El importe de una cuota del plan no es válido.' using errcode='22023'; end if;
      select value into old_item from jsonb_array_elements(coalesce(old_plan->'installments','[]')) where value->>'dueOn'=due::text;
      if old_item is not null then
        if paid<>coalesce((old_item->>'paid')::numeric,0) then raise exception 'Lo ya pagado del plan se conserva y no se edita.' using errcode='22023'; end if;
        if coalesce((old_item->>'paid')::numeric,0)>0 and (
          cap<>coalesce((old_item->>'capital')::numeric,0) or payable<>coalesce((old_item->>'payable')::numeric,0)
          or coalesce((item->>'linkedToDues')::boolean,true)<>coalesce((old_item->>'linkedToDues')::boolean,true)) then
          raise exception 'Una cuota del plan con pagos conserva su importe, vínculo e historial.' using errcode='22023'; end if;
      elsif paid>0 then raise exception 'Un plan nuevo no puede inventar pagos anteriores.' using errcode='22023'; end if;
      if coalesce((item->>'linkedToDues')::boolean,true) and payable-paid>0.009
        and date_trunc('month',due)<=date_trunc('month',public.club_today()) then
        if coalesce((item->>'surcharge')::numeric,0)<>0 then raise exception 'Cargá la cuota vinculada por su importe final, sin un recargo adicional.' using errcode='22023'; end if;
        if not exists(select 1 from jsonb_array_elements(actions) a where a->>'dueOn'=due::text) then
          actions:=actions||jsonb_build_array(jsonb_build_object('dueOn',due,'action','set','capital',payable-paid,'amountMode','fixed'));
        end if;
      end if;
      items:=items||jsonb_build_array(item||jsonb_build_object('capital',cap,'payable',payable,'paid',paid,
        'surcharge',coalesce((item->>'surcharge')::numeric,0),'linkedToDues',coalesce((item->>'linkedToDues')::boolean,true)));
    end loop;
    for item in select value from jsonb_array_elements(coalesce(old_plan->'installments','[]')) loop
      if (coalesce((item->>'paid')::numeric,0)>0 or not coalesce((item->>'linkedToDues')::boolean,true))
        and not exists(select 1 from jsonb_array_elements(items) i where i->>'dueOn'=item->>'dueOn') then items:=items||jsonb_build_array(item); end if;
    end loop;
    new_plan:=jsonb_build_object('member_id',mid,'status',coalesce(new_plan->>'status','active'),
      'origin',coalesce(new_plan->>'origin','connect'),'note',coalesce(new_plan->>'note',''),'installments',items);
    if new_plan->>'status' not in ('active','closed') then raise exception 'Estado de plan inválido.' using errcode='22023'; end if;
  elsif plan_action='close' and old_plan is not null then new_plan:=old_plan||jsonb_build_object('status','closed'); end if;

  -- Marcar cubierto es una decisión administrativa documentada, nunca un cobro.
  for item in select value from jsonb_array_elements(covered) loop
    if jsonb_typeof(item)<>'string' or trim(both '"' from item::text) !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
      raise exception 'Cada exclusión necesita un mes válido.' using errcode='22023'; end if;
    if exists(select 1 from jsonb_array_elements(actions) a where a->>'dueOn'=trim(both '"' from item::text) and a->>'action'='set') then
      raise exception 'Un mes no puede estar cubierto y adeudado en la misma corrección.' using errcode='22023'; end if;
    if not exists(select 1 from jsonb_array_elements(actions) a where a->>'dueOn'=trim(both '"' from item::text)) then
      actions:=actions||jsonb_build_array(jsonb_build_object('dueOn',trim(both '"' from item::text),'action','remove'));
    end if;
  end loop;
  old_balance:=(before_state->>'balance')::numeric; target:=old_balance;
  if changes ? 'targetBalance' and changes->'targetBalance'<>'null' then
    if not coalesce(app_private.can_correct_member_balance(),false) then raise insufficient_privilege using message='Solo contador o superadmin pueden modificar el saldo registrado.'; end if;
    if jsonb_typeof(changes->'targetBalance') is distinct from 'number' then raise exception 'El saldo autorizado debe ser un número finito.' using errcode='22023'; end if;
    target:=(changes->>'targetBalance')::numeric;
    if target<>round(target,2) or abs(target)>1000000000 then raise exception 'Saldo autorizado inválido.' using errcode='22023'; end if;
  end if;
  balance_delta:=target-old_balance;
  periods:=before_state->'periods'; lines:=sources->'feeLedgerLines'; seen:='{}';
  had_frozen:=nullif(before_state->'frozenAgreement','null') is not null;
  select x->>'account_id' into account from jsonb_array_elements(lines) x
    where app_private.caja_social_fee(jsonb_populate_record(null::public.fee_ledger_lines,x)) and nullif(x->>'account_id','') is not null limit 1;
  if account is null then select id into account from public.fee_ledger_accounts
    where is_active and (case when m.tier='socio_familiar' then name ilike '%FAMILIAR%' else name ilike '%INDIVIDUAL%' end)
    order by id limit 1; end if;
  for p in select value from jsonb_array_elements(actions) order by value->>'dueOn' loop
    if jsonb_typeof(p) is distinct from 'object' or p->>'action' is null then
      raise exception 'Cada período necesita una acción explícita: set o remove.' using errcode='22023'; end if;
    if coalesce(p->>'dueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then raise exception 'Indicá cada mes con un vencimiento válido.' using errcode='22023'; end if;
    due:=(p->>'dueOn')::date; action:=p->>'action'; amount_mode:=coalesce(p->>'amountMode','tariff');
    if due<=date '1900-01-10' or due::text=any(seen) or action not in ('set','remove') or amount_mode not in ('fixed','tariff') then
      raise exception 'Hay un mes repetido o una acción inválida.' using errcode='22023'; end if;
    seen:=array_append(seen,due::text);
    if action='set' and date_trunc('month',due)>date_trunc('month',public.club_today()) then
      raise exception 'No se crea una cuota de un mes que no empezó.' using errcode='22023'; end if;
    if action='set' and jsonb_typeof(p->'capital') is distinct from 'number' then raise exception 'El capital debe ser un número finito.' using errcode='22023'; end if;
    cap:=case when action='set' then (p->>'capital')::numeric else 0 end;
    if cap is null or cap<0 or cap>10000000 or cap<>round(cap,2) or (action='set' and cap<=0.009) then
      raise exception 'Capital de mes inválido.' using errcode='22023'; end if;
    select value into old_period from jsonb_array_elements(periods) where value->>'dueOn'=due::text;
    old_open:=coalesce((old_period->>'capitalOpen')::numeric,0);
    if action='set' and (public.member_social_month_fully_covered(mid,to_char(due,'YYYY-MM'))
      or (public.cobro_due_has_payment_evidence(mid,due) and old_open<=0.009)) then
      raise exception 'El mes % ya está pago o cubierto y no se vuelve a abrir.',to_char(due,'YYYY-MM') using errcode='22023'; end if;
    select coalesce(sum((x->>'pending')::numeric),0) into tennis from jsonb_array_elements(lines) x
      where left(coalesce(x->>'line_date',''),7)=to_char(due,'YYYY-MM') and public.mp_is_tennis_fee(x->>'type_label');
    if tennis>0.009 then
      raise exception 'El mes % contiene deuda deportiva. Conservá su desglose antes de rectificar cuota social.',to_char(due,'YYYY-MM') using errcode='22023'; end if;
    select coalesce(sum(greatest((x->>'pending')::numeric,0)),0) into historical from jsonb_array_elements(lines) x
      where left(coalesce(x->>'line_date',''),7)=to_char(due,'YYYY-MM')
        and app_private.caja_social_fee(jsonb_populate_record(null::public.fee_ledger_lines,x));
    verified_remainder:=app_private.caja_tariff_remainder(mid,due);
    if historical>0.009 and old_period is not null and abs(historical-old_open)>0.009
      and (verified_remainder is null or (verified_remainder->>'capitalOpen')::numeric<>old_open
        or (verified_remainder->>'historicalCapitalOpen')::numeric<>historical) then
      raise exception 'El mes % ya difiere entre auxiliar y obligación; identificá primero la fuente correcta.',to_char(due,'YYYY-MM') using errcode='22023'; end if;
    -- Un remanente exigible ya documentado puede diferir del capital histórico.
    -- Conservar el mismo remanente no vuelve a cargar esa diferencia en el libro.
    ledger_cap:=case when verified_remainder is not null and cap=old_open then historical else cap end;
    if account is null and ledger_cap>historical then raise exception 'Falta la cuenta del auxiliar de cuota social.' using errcode='22023'; end if;
    if (coalesce(old_period->>'amountMode','tariff')='fixed' and (cap<>old_open or action='remove' or amount_mode<>'fixed'))
      or (had_frozen and amount_mode='fixed' and coalesce(old_period->>'amountMode','tariff')<>'fixed') then fixed_changed:=true; end if;
    delta_social:=delta_social+ledger_cap-historical;
    remaining:=greatest(historical-ledger_cap,0); changed_lines:='[]';
    for l in select value from jsonb_array_elements(lines) order by value->>'id' loop
      if remaining>0.009 and left(coalesce(l->>'line_date',''),7)=to_char(due,'YYYY-MM')
        and app_private.caja_social_fee(jsonb_populate_record(null::public.fee_ledger_lines,l)) then
        take:=least(remaining,greatest(coalesce((l->>'pending')::numeric,0),0)); remaining:=remaining-take;
        l:=l||jsonb_build_object('pending',(l->>'pending')::numeric-take);
      end if;
      changed_lines:=changed_lines||jsonb_build_array(l);
    end loop;
    lines:=changed_lines;
    if ledger_cap>historical then serial:=serial+1; lines:=lines||jsonb_build_array(app_private.dues_correction_line(to_jsonb(m),serial::text,due,ledger_cap-historical,ledger_cap-historical,'social',reason,account));
    elsif ledger_cap<historical then serial:=serial+1; lines:=lines||jsonb_build_array(app_private.dues_correction_line(to_jsonb(m),serial::text,due,ledger_cap-historical,0,'contra',reason,account)); end if;
    select coalesce(sum((i->>'capital')::numeric),0) into paid from jsonb_array_elements(sources->'imputations') i
      join jsonb_array_elements(sources->'payments') pay on pay->>'id'=i->>'payment_id'
      where i->>'due_on'=due::text and nullif(i->>'voided_at','') is null and coalesce(pay#>>'{meta,status}','paid') not in ('void','cancelled');
    new_period:=jsonb_build_object('dueOn',due,'capital',greatest(coalesce((old_period->>'capital')::numeric,0),paid+cap),
      'capitalOpen',cap,'lateBase',case when action='remove' then 0 else cap end,
      'amountMode',amount_mode,'covered',action='remove','changed',true);
    select coalesce(jsonb_agg(v order by v->>'dueOn'),'[]') into periods from jsonb_array_elements(periods) v where v->>'dueOn'<>due::text;
    periods:=periods||jsonb_build_array(new_period);
  end loop;
  if fixed_changed and not coalesce((changes->>'replaceFrozen')::boolean,false) then
    raise exception 'La corrección modifica un acuerdo vigente. Revisá y autorizá su reemplazo en la vista previa.' using errcode='22023'; end if;
  if new_plan is not null and new_plan->>'status'='active' then
    for item in select value from jsonb_array_elements(new_plan->'installments') where coalesce((value->>'linkedToDues')::boolean,true) loop
      if date_trunc('month',(item->>'dueOn')::date)>date_trunc('month',public.club_today()) then continue; end if;
      payable:=(item->>'payable')::numeric-coalesce((item->>'paid')::numeric,0);
      if payable<=0.009 then continue; end if;
      select value into p from jsonb_array_elements(periods) where value->>'dueOn'=item->>'dueOn';
      if p is null or (p->>'capitalOpen')::numeric<>payable or p->>'amountMode'<>'fixed' then
        raise exception 'La cuota % del plan debe coincidir con su obligación e importe final. Corregí el plan en el mismo trámite.',item->>'dueOn' using errcode='22023'; end if;
    end loop;
  end if;
  for item in select value from jsonb_array_elements(coalesce(changes->'unallocatedTransfers','[]')) loop
    if nullif(item->>'lineId','') is null or (item->>'lineId')=any(source_ids) then raise exception 'La fuente sin mes está repetida o vacía.' using errcode='22023'; end if;
    if jsonb_typeof(item->'amount') is distinct from 'number' then raise exception 'El traslado debe ser un número finito.' using errcode='22023'; end if;
    source_ids:=array_append(source_ids,item->>'lineId'); take:=(item->>'amount')::numeric;
    select value into l from jsonb_array_elements(lines) where value->>'id'=item->>'lineId';
    if l is null or not app_private.dues_correction_unallocated(jsonb_populate_record(null::public.fee_ledger_lines,l))
      or take is null or take<=0 or take<>round(take,2) or take>coalesce((l->>'pending')::numeric,0) then
      raise exception 'El traslado supera el saldo sin mes disponible o la fuente no corresponde a cuota social.' using errcode='22023'; end if;
    transferred:=transferred+take;
    select jsonb_agg(case when v->>'id'=item->>'lineId' then v||jsonb_build_object('pending',(v->>'pending')::numeric-take) else v end order by v->>'id')
      into lines from jsonb_array_elements(lines) v;
    serial:=serial+1; lines:=lines||jsonb_build_array(app_private.dues_correction_line(to_jsonb(m),serial::text,null,-take,0,'contra',reason,l->>'account_id'));
  end loop;
  remaining:=transferred;
  for p in select value from jsonb_array_elements(periods) where (value->>'dueOn')::date<=date '1900-01-10'
    order by value->>'dueOn' loop
    take:=least(remaining,greatest((p->>'capitalOpen')::numeric,0)); remaining:=remaining-take;
    if take>0 then
      select jsonb_agg(case when v->>'dueOn'=p->>'dueOn' then v||jsonb_build_object(
        'capitalOpen',(v->>'capitalOpen')::numeric-take,'lateBase',least((v->>'lateBase')::numeric,(v->>'capitalOpen')::numeric-take),
        'changed',true) else v end order by v->>'dueOn') into periods from jsonb_array_elements(periods) v;
    end if;
  end loop;
  if delta_social>0.009 and delta_social-transferred>greatest(balance_delta,0)+0.009 then
    raise exception 'Identificá cuánto de los nuevos meses ya estaba incluido en saldo sin mes, o autorizá el cargo nuevo. No se duplica deuda.' using errcode='22023'; end if;
  residual:=balance_delta-(delta_social-transferred);
  if abs(residual)>0.009 then
    if account is null then raise exception 'Falta la cuenta de auxiliar para conservar el ajuste administrativo.' using errcode='22023'; end if;
    serial:=serial+1; lines:=lines||jsonb_build_array(app_private.dues_correction_line(to_jsonb(m),serial::text,null,residual,residual,'balance',reason,account));
    warnings:=warnings||jsonb_build_array(jsonb_build_object('code','unallocated_adjustment','amount',residual,
      'message','La diferencia autorizada queda en la cuenta administrativa sin mes; no integra Caja ni recibe recargo.'));
  end if;
  select coalesce(jsonb_agg(v order by v->>'dueOn'),'[]') into periods from jsonb_array_elements(periods) v;
  select coalesce(jsonb_agg(to_jsonb(due_on) order by due_on),'[]') into covered from (
    select distinct value->>'dueOn' due_on from jsonb_array_elements(periods) where coalesce((value->>'covered')::boolean,false)
    union select jsonb_array_elements_text(before_state->'coveredDueOns')
  ) q;
  select coalesce(sum((v->>'pending')::numeric),0)-(before_state->>'auxiliaryBalance')::numeric into aux_delta from jsonb_array_elements(lines) v;
  projected:=before_state||jsonb_build_object('member',(before_state->'member')||jsonb_build_object('outstanding_balance',target),
    'balance',target,'periods',periods,'coveredDueOns',covered,'auxiliaryBalance',(before_state->>'auxiliaryBalance')::numeric+aux_delta,
    'paymentPlan',new_plan,'_sources',sources||jsonb_build_object('feeLedgerLines',lines));
  select coalesce(jsonb_agg(v order by v->>'id'),'[]') into unallocated from jsonb_array_elements(lines) v
    where app_private.dues_correction_unallocated(jsonb_populate_record(null::public.fee_ledger_lines,v)) and (v->>'pending')::numeric>0.009;
  projected:=projected||jsonb_build_object('unallocatedLines',unallocated,'unallocatedTotal',coalesce((select sum((v->>'pending')::numeric)
    from jsonb_array_elements(lines) v where app_private.dues_correction_unallocated(jsonb_populate_record(null::public.fee_ledger_lines,v))),0));
  quote:=app_private.dues_correction_quote(projected);
  canonical:=changes||jsonb_build_object('version',1,'reason',reason,'periods',actions,
    'coveredDueOns',coalesce(changes->'coveredDueOns','[]'),'paymentPlan',jsonb_build_object('action',plan_action,'value',new_plan));
  return jsonb_build_object('memberId',mid,'revision',md5(jsonb_build_object('sourceRevision',before_state->>'revision',
    'changes',canonical,'quote',quote)::text),'sourceRevision',before_state->>'revision','canApply',true,'blockers',blockers,'warnings',warnings,
    'before',before_state-'_sources','after',projected-'_sources','changes',canonical,'collectionQuote',quote,
    'effects',jsonb_build_object('balanceDelta',balance_delta,'auxiliaryDelta',aux_delta,'unallocatedTransferred',transferred,'paymentsChanged',0),
    '_before',before_state,'_after',projected,'_replaceFrozen',fixed_changed or (not had_frozen and exists(select 1 from jsonb_array_elements(periods) x where x->>'amountMode'='fixed' and (x->>'capitalOpen')::numeric>0)));
end $$;

create or replace function public.preview_member_dues_correction(p_member_id uuid,p_changes jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  return app_private.project_member_dues_correction(p_member_id,p_changes)-'_before'-'_after'-'_replaceFrozen';
end $$;

create or replace function app_private.caja_social_period_quote(mid uuid,due date)
returns jsonb language plpgsql stable set search_path=pg_catalog,public as $$
declare m public.members; dp public.member_dues_periods; historical numeric; original numeric;
  collected numeric; n integer; tennis numeric; tennis_collected numeric;
begin
  select * into strict m from public.members where id=mid;
  select * into dp from public.member_dues_periods where member_id=mid and due_on=due;
  if not found or dp.capital_open<=0 then return null; end if;
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.amount),0),coalesce(sum(f.collected),0),count(*)
    into historical,original,collected,n from public.fee_ledger_lines f
    where f.member_number=m.member_number and date_trunc('month',f.line_date)=date_trunc('month',due)
      and app_private.caja_social_fee(f);
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.collected),0) into tennis,tennis_collected
    from public.fee_ledger_lines f where f.member_number=m.member_number
      and date_trunc('month',f.line_date)=date_trunc('month',due) and public.mp_is_tennis_fee(f.type_label);
  return app_private.caja_social_period_quote_values(m,due,dp.capital,dp.capital_open,dp.late_base,
    historical,original,collected,n,tennis,tennis_collected,app_private.caja_tariff_remainder(mid,due),
    exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=mid and i.due_on=due and i.voided_at is null and i.capital>0.009
        and coalesce(p.meta->>'status','paid') not in ('void','cancelled')),
    exists(select 1 from public.cobro_admin_clear_rows(m.meta) c
      where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons)),
    public.cobro_due_is_frozen(mid,due),
    exists(select 1 from public.inactive_reinstatement_periods z where z.member_id=mid and z.period=to_char(due,'YYYY-MM')));
end $$;

create or replace function app_private.caja_period_surcharge_values(
  due date, late_base numeric, capital_open numeric, today date, frozen boolean, inactive boolean
) returns numeric language sql immutable set search_path='' as $$
  select case when frozen or inactive then 0
    when today>due and due>date '1900-01-10' then round(coalesce(nullif(late_base,0),
      case when due>=date '2026-10-10' then capital_open else 0 end)*0.10,2)
    else 0 end;
$$;
create or replace function public.cobro_period_surcharge_open(
  p_member_id uuid,p_due date,p_late_base numeric,p_capital_open numeric,p_today date
) returns numeric language sql stable security definer set search_path='' as $$
  select app_private.caja_period_surcharge_values(p_due,p_late_base,p_capital_open,p_today,
    public.cobro_due_is_frozen(p_member_id,p_due),
    exists(select 1 from public.inactive_reinstatement_periods r
      where r.member_id=p_member_id and r.period=to_char(p_due,'YYYY-MM')));
$$;

create or replace function app_private.dues_correction_unallocated(l public.fee_ledger_lines)
returns boolean language sql immutable set search_path='' as $$
  select ((l.line_date is null or l.line_date<=date '1900-01-10')
      or (coalesce(l.source,'') ~* 'connect_admin_reconciliation' and coalesce(l.source,'') !~* 'imputed'))
    and concat_ws(' ',l.type_label,l.description,l.source) ~* '(saldo|apertura|ajuste administrativo|connect_admin_reconciliation)'
    and concat_ws(' ',l.type_label,l.description,l.source) !~* '(tenis|pileta|colonia|reserva|inscrip|recargo|inter[eé]s|contraajuste|reclasific)';
$$;

create or replace function app_private.member_dues_correction_state(mid uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare m public.members; raw jsonb; periods jsonb; covered jsonb; unallocated jsonb; frozen jsonb;
  aux numeric; unallocated_total numeric;
begin
  select * into strict m from public.members where id=mid;
  select coalesce(jsonb_agg(jsonb_build_object('dueOn',d.due_on,'capital',d.capital,
    'capitalOpen',d.capital_open,'lateBase',d.late_base,
    'amountMode',case when public.cobro_due_is_frozen(mid,d.due_on) then 'fixed' else 'tariff' end,
    'covered',public.member_social_month_fully_covered(mid,to_char(d.due_on,'YYYY-MM')))
    order by d.due_on),'[]') into periods from public.member_dues_periods d where d.member_id=mid;
  select coalesce(jsonb_agg(to_jsonb(due) order by due),'[]') into covered from (
    select distinct d.due_on due from public.member_dues_periods d where d.member_id=mid
      and d.due_on>date '1900-01-10' and public.member_social_month_fully_covered(mid,to_char(d.due_on,'YYYY-MM'))
    union select distinct i.due_on from public.dues_imputations i where i.member_id=mid
      and i.voided_at is null and public.member_social_month_fully_covered(mid,to_char(i.due_on,'YYYY-MM'))
  ) q;
  select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'),coalesce(sum(l.pending),0)
    into unallocated,unallocated_total from public.fee_ledger_lines l
    where l.member_number=m.member_number and app_private.dues_correction_unallocated(l) and l.pending>0.009;
  select coalesce(sum(l.pending),0) into unallocated_total from public.fee_ledger_lines l
    where l.member_number=m.member_number and app_private.dues_correction_unallocated(l);
  select coalesce(sum(l.pending),0) into aux from public.fee_ledger_lines l where l.member_number=m.member_number;
  select to_jsonb(a) into frozen from public.member_dues_frozen_agreement_balances a
    where a.member_id=mid and a.status='active';
  raw:=jsonb_build_object('member',to_jsonb(m),
    'entries',coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.member_dues_entries e where e.member_id=mid),'[]'),
    'feeLedgerLines',coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from public.fee_ledger_lines l where l.member_number=m.member_number),'[]'),
    'periods',coalesce((select jsonb_agg(to_jsonb(d) order by d.due_on) from public.member_dues_periods d where d.member_id=mid),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.member_payments p where p.member_id=mid),'[]'),
    'imputations',coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.dues_imputations i where i.member_id=mid),'[]'),
    'journals',coalesce((select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_entries j
      where j.source_id in (select p.id from public.member_payments p where p.member_id=mid)),'[]'),
    'journalLines',coalesce((select jsonb_agg(to_jsonb(l) order by l.id) from public.journal_lines l join public.journal_entries j on j.id=l.journal_entry_id
      where j.source_id in (select p.id from public.member_payments p where p.member_id=mid)),'[]'),
    'paymentPlan',(select to_jsonb(p) from public.member_payment_plans p where p.member_id=mid),
    'agreements',coalesce((select jsonb_agg(to_jsonb(a) order by a.id) from public.member_dues_frozen_agreements a where a.member_id=mid),'[]'),
    'frozenPeriods',coalesce((select jsonb_agg(to_jsonb(p) order by p.agreement_id,p.due_on) from public.member_dues_frozen_periods p where p.member_id=mid),'[]'),
    'adjustments',coalesce((select jsonb_agg(to_jsonb(a) order by a.id) from public.dues_period_adjustments a where a.member_id=mid),'[]'),
    'reinstatement',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from app_private.reinstatement_plans p where p.member_id=mid),'[]'),
    'catalog',(select value from public.app_settings where key='member_tiers'),
    'today',public.club_today());
  return jsonb_build_object('memberId',mid,'memberNumber',m.member_number,'member',to_jsonb(m),
    'dueDay',case when public.member_is_amet_dues(m) then 18 else 10 end,
    'revision',md5(raw::text),'balance',public.member_dues_balance(mid),'auxiliaryBalance',aux,
    'unallocatedTotal',unallocated_total,'unallocatedLines',unallocated,'periods',periods,'coveredDueOns',covered,
    'paymentPlan',raw->'paymentPlan','frozenAgreement',frozen,
    'permissions',jsonb_build_object('canCorrect',app_private.can_correct_member_dues(),'canSetBalance',app_private.can_correct_member_balance()),
    '_sources',raw);
end $$;

create or replace function public.get_member_dues_correction_state(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(app_private.can_correct_member_dues(),false) then raise insufficient_privilege using message='Sin permiso para corregir cuotas.'; end if;
  return app_private.member_dues_correction_state(p_member_id)-'_sources';
end $$;

create or replace function public.apply_member_dues_correction(
  p_member_id uuid,p_changes jsonb,p_expected_revision text,p_request_id text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.members; prior app_private.member_dues_corrections; preview jsonb; before_state jsonb; after_state jsonb;
  projected jsonb; l jsonb; old_line jsonb; p jsonb; old_period jsonb; plan_value jsonb; item record; raw jsonb;
  correction_id uuid:=gen_random_uuid(); result jsonb; quote jsonb; agreement_periods jsonb;
  delta numeric; due date; actor text; v_meta jsonb; new_line_id text; operation_reason text;
begin
  if not coalesce(app_private.can_correct_member_dues(),false) then raise insufficient_privilege using message='Sin permiso para corregir cuotas.'; end if;
  if coalesce(p_request_id,'') !~ '^[A-Za-z0-9._:-]{8,120}$' then raise exception 'La clave de la corrección no es válida.' using errcode='22023'; end if;
  select * into strict m from public.members where id=p_member_id for update;
  perform pg_advisory_xact_lock(hashtextextended('dues-correction:'||p_member_id::text,0));
  select * into prior from app_private.member_dues_corrections where request_id=p_request_id;
  if found then
    if prior.member_id<>p_member_id or prior.request is distinct from p_changes then
      raise exception 'Esa clave ya se utilizó para otra corrección.' using errcode='22023'; end if;
    after_state:=app_private.member_dues_correction_state(p_member_id);
    return prior.result||jsonb_build_object('idempotent',true,'state',after_state-'_sources',
      'collectionQuote',app_private.dues_correction_quote(after_state));
  end if;
  -- Mismo orden que Caja: primero ficha y después sus fuentes. Los triggers de
  -- fuentes existentes también bloquean la ficha durante importaciones/liquidación.
  perform 1 from public.member_dues_entries where member_id=p_member_id order by id for update;
  perform 1 from public.member_payments where member_id=p_member_id order by id for update;
  perform 1 from public.member_dues_periods where member_id=p_member_id order by due_on for update;
  perform 1 from public.dues_imputations where member_id=p_member_id order by id for update;
  perform 1 from public.fee_ledger_lines where member_number=m.member_number order by id for update;
  perform 1 from public.member_payment_plans where member_id=p_member_id for update;
  perform 1 from public.member_dues_frozen_agreements where member_id=p_member_id order by id for update;
  perform 1 from public.member_dues_frozen_periods where member_id=p_member_id order by agreement_id,due_on for update;
  perform 1 from public.dues_period_adjustments where member_id=p_member_id order by id for update;
  before_state:=app_private.member_dues_correction_state(p_member_id);
  preview:=app_private.project_member_dues_correction(p_member_id,p_changes);
  if nullif(p_expected_revision,'') is null or p_expected_revision is distinct from preview->>'revision' then
    raise exception 'La cuenta cambió desde la vista previa. Volvé a consultar antes de confirmar.' using errcode='40001'; end if;
  projected:=preview->'_after'; operation_reason:=preview#>>'{changes,reason}';
  actor:=public.dues_adjustment_actor_name();
  for l in select value from jsonb_array_elements(projected#>'{_sources,feeLedgerLines}') loop
    if left(l->>'id',8)='preview:' then
      new_line_id:='dues-correction:'||correction_id::text||':'||substring(l->>'id' from 9);
      insert into public.fee_ledger_lines(id,account_id,member_number,member_name,dni,line_date,date_label,
        type_label,description,amount,collected,pending,source)
      values(new_line_id,l->>'account_id',m.member_number,coalesce(l->>'member_name',''),coalesce(l->>'dni',''),
        nullif(l->>'line_date','')::date,coalesce(l->>'date_label',''),l->>'type_label',l->>'description',
        (l->>'amount')::numeric,0,(l->>'pending')::numeric,l->>'source');
    else
      select value into old_line from jsonb_array_elements(before_state#>'{_sources,feeLedgerLines}') where value->>'id'=l->>'id';
      if old_line->'pending' is distinct from l->'pending' then
        update public.fee_ledger_lines set pending=(l->>'pending')::numeric where id=l->>'id';
      end if;
    end if;
  end loop;
  for item in select x->>'account_id' account_id,sum((x->>'amount')::numeric) amount
    from jsonb_array_elements(projected#>'{_sources,feeLedgerLines}') x where left(x->>'id',8)='preview:'
    group by x->>'account_id' order by x->>'account_id' loop
    update public.fee_ledger_accounts set balance=balance+item.amount where id=item.account_id;
  end loop;
  v_meta:=coalesce(m.meta,'{}');
  for p in select value from jsonb_array_elements(projected->'periods') where coalesce((value->>'changed')::boolean,false) loop
    due:=(p->>'dueOn')::date;
    if due<=date '1900-01-10' then
      update public.member_dues_periods set capital_open=(p->>'capitalOpen')::numeric,late_base=(p->>'lateBase')::numeric
        where member_id=p_member_id and due_on=due;
      continue;
    end if;
    select value into old_period from jsonb_array_elements(before_state->'periods') where value->>'dueOn'=due::text;
    update public.dues_period_adjustments set voided_at=now(),voided_by=auth.uid(),voided_by_name=actor,
      void_reason='Reemplazado por rectificación integral '||correction_id::text
      where member_id=p_member_id and due_on=due and voided_at is null;
    insert into public.dues_period_adjustments(member_id,member_number,due_on,action,capital,
      previous_capital_open,previous_row_existed,reason,created_by,created_by_name)
    values(p_member_id,m.member_number,due,case when (p->>'capitalOpen')::numeric>0 then 'set' else 'remove' end,
      case when (p->>'capitalOpen')::numeric>0 then (p->>'capitalOpen')::numeric else null end,
      (old_period->>'capitalOpen')::numeric,old_period is not null,operation_reason,auth.uid(),actor);
    insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base)
    values(p_member_id,due,(p->>'capital')::numeric,(p->>'capitalOpen')::numeric,(p->>'lateBase')::numeric)
    on conflict(member_id,due_on) do update set capital=excluded.capital,capital_open=excluded.capital_open,late_base=excluded.late_base;
    if coalesce((p->>'covered')::boolean,false) then
      v_meta:=jsonb_set(v_meta,'{feeLedgerAdminReconcile}',coalesce(v_meta->'feeLedgerAdminReconcile','[]')||jsonb_build_array(
        jsonb_build_object('period',to_char(due,'YYYY-MM'),'dueOn',due,'status','regularizado',
          'amount',coalesce((old_period->>'capitalOpen')::numeric,0),'reason',operation_reason,
          'authorizedBy',auth.uid(),'authorizedAt',now(),'correctionId',correction_id)));
    end if;
  end loop;
  delta:=(preview#>>'{effects,balanceDelta}')::numeric;
  if delta<>0 then
    if not coalesce(app_private.can_correct_member_balance(),false) then raise insufficient_privilege; end if;
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values(p_member_id,delta,'rectificacion_administrativa','dues-correction:'||correction_id::text,null);
  end if;
  if coalesce((preview->>'_replaceFrozen')::boolean,false) then
    update public.member_dues_frozen_agreements set status='revoked',revoked_at=now(),revoked_by=auth.uid(),
      revoke_reason=operation_reason where member_id=p_member_id and status='active';
    select coalesce(jsonb_agg(jsonb_build_object('dueOn',x->>'dueOn','capital',(x->>'capitalOpen')::numeric)
      order by x->>'dueOn'),'[]') into agreement_periods from jsonb_array_elements(projected->'periods') x
      where x->>'amountMode'='fixed' and (x->>'capitalOpen')::numeric>0.009 and not coalesce((x->>'covered')::boolean,false);
    if jsonb_array_length(agreement_periods)>0 then
      perform public.authorize_frozen_dues_agreement(p_member_id,agreement_periods,operation_reason);
    end if;
  end if;
  if coalesce(preview#>>'{changes,paymentPlan,action}','keep')<>'keep' then
    plan_value:=nullif(projected->'paymentPlan','null');
    if plan_value is not null then
      insert into public.member_payment_plans(member_id,status,origin,note,installments)
      values(p_member_id,plan_value->>'status',plan_value->>'origin',coalesce(plan_value->>'note',''),plan_value->'installments')
      on conflict(member_id) do update set status=excluded.status,origin=excluded.origin,note=excluded.note,
        installments=excluded.installments,updated_at=now();
    end if;
  end if;
  update public.members set meta=public.members.meta||jsonb_build_object(
      'feeLedgerAdminReconcile',coalesce(v_meta->'feeLedgerAdminReconcile','[]'),
      'frozenDuesAgreement',(select to_jsonb(a) from public.member_dues_frozen_agreement_balances a
        where a.member_id=p_member_id and a.status='active'),
      'duesPaymentPlan',(select to_jsonb(pp) from public.member_payment_plans pp where pp.member_id=p_member_id),
      'lastDuesCorrection',jsonb_build_object(
      'id',correction_id,'reason',operation_reason,'actorId',auth.uid(),'at',now())),
    next_due_date=coalesce((select min(d.due_on) from public.member_dues_periods d
      where d.member_id=p_member_id and d.capital_open>0.009 and d.due_on>date '1900-01-10'),next_due_date),
    updated_at=now() where id=p_member_id;
  perform app_private.caja_refresh_financial_state(p_member_id);
  after_state:=app_private.member_dues_correction_state(p_member_id);
  quote:=app_private.dues_correction_quote(after_state);
  if quote is distinct from preview->'collectionQuote' then
    raise exception 'La cotización final de Caja no coincide con la vista previa. Se revirtió la corrección completa.' using errcode='40001'; end if;
  if (after_state->>'balance')::numeric<>(projected->>'balance')::numeric
    or (after_state->>'auxiliaryBalance')::numeric<>(projected->>'auxiliaryBalance')::numeric
    or after_state#>'{_sources,payments}' is distinct from before_state#>'{_sources,payments}'
    or after_state#>'{_sources,imputations}' is distinct from before_state#>'{_sources,imputations}'
    or after_state#>'{_sources,journals}' is distinct from before_state#>'{_sources,journals}'
    or after_state#>'{_sources,journalLines}' is distinct from before_state#>'{_sources,journalLines}' then
    raise exception 'No se pudo conservar la cuenta y su historial. Se revirtió la corrección completa.' using errcode='40001'; end if;
  result:=jsonb_build_object('applied',true,'idempotent',false,'correctionId',correction_id,
    'state',after_state-'_sources','collectionQuote',quote,'effects',preview->'effects');
  insert into app_private.member_dues_corrections(id,request_id,member_id,request,before_state,after_state,result,created_by)
    values(correction_id,p_request_id,p_member_id,p_changes,before_state,after_state,result,auth.uid());
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
    values(auth.uid(),'member_dues_correction','members',p_member_id,jsonb_build_object('correctionId',correction_id,
      'reason',operation_reason,'before',preview->'before','after',after_state-'_sources','effects',preview->'effects'));
  return result;
end $$;

-- La imputación financiera actualiza el plan en la misma transacción del cobro.
-- El registro por imputación evita incrementar paid dos veces por retries,
-- updates de capital_open o distintos medios del mismo pago.
create or replace function app_private.sync_member_plan_imputation()
returns trigger language plpgsql security definer set search_path='' as $$
declare v_imputation_id uuid:=case when tg_op='DELETE' then old.id else new.id end; i public.dues_imputations;
  payment public.member_payments; plan public.member_payment_plans; old_effect numeric; effect numeric:=0;
  previous_effect numeric:=0; change numeric; v_installments jsonb:='[]'; item jsonb; applied numeric:=0;
  mid uuid:=case when tg_op='DELETE' then old.member_id else new.member_id end; due date:=case when tg_op='DELETE' then old.due_on else new.due_on end;
begin
  perform 1 from public.members where public.members.id=mid for update;
  select * into plan from public.member_payment_plans where member_id=mid for update;
  if not found then return null; end if;
  select * into i from public.dues_imputations where public.dues_imputations.id=v_imputation_id;
  if found and i.voided_at is null then
    select * into payment from public.member_payments where public.member_payments.id=i.payment_id;
    if found and nullif(payment.meta->>'voidedAt','') is null
      and coalesce(payment.meta->>'status','paid') not in ('void','voided','cancelled','rejected','refunded') then
      if jsonb_typeof(payment.meta#>'{chargeBreakdown,items}')='array' then
        select coalesce(sum(coalesce((x->>'capital')::numeric,0)+coalesce((x->>'surcharge')::numeric,0)),0)
          into effect from jsonb_array_elements(payment.meta#>'{chargeBreakdown,items}') x
          where x->>'scope'='cuota_social' and x->>'dueOn'=due::text;
      elsif lower(coalesce(payment.meta->>'chargeScope','social')) not in ('abono_tenis','addon','tenis') then
        effect:=greatest(coalesce(i.capital,0)+coalesce(i.surcharge,0),0);
      end if;
    end if;
  end if;
  select amount into old_effect from app_private.member_plan_imputation_effects where imputation_id=v_imputation_id;
  if not found then
    if tg_op<>'INSERT' and old.voided_at is null then
      previous_effect:=greatest(coalesce(old.capital,0)+coalesce(old.surcharge,0),0);
    end if;
    old_effect:=previous_effect;
  end if;
  change:=effect-old_effect;
  for item in select value from jsonb_array_elements(plan.installments) loop
    if item->>'dueOn'=due::text and coalesce((item->>'linkedToDues')::boolean,true) then
      item:=jsonb_set(item,'{paid}',to_jsonb(round(least((item->>'payable')::numeric,
        greatest(0,coalesce((item->>'paid')::numeric,0)+change)),2)));
      applied:=1;
    end if;
    v_installments:=v_installments||jsonb_build_array(item);
  end loop;
  if applied>0 then
    update public.member_payment_plans set installments=v_installments,
      status=case when exists(select 1 from jsonb_array_elements(v_installments) x
        where (x->>'payable')::numeric>coalesce((x->>'paid')::numeric,0)+0.009) then 'active' else 'closed' end,
      updated_at=now() where member_id=mid;
    insert into app_private.member_plan_imputation_effects(imputation_id,member_id,due_on,amount) values(v_imputation_id,mid,due,effect)
      on conflict(imputation_id) do update set amount=excluded.amount;
    update public.members set meta=meta||jsonb_build_object('duesPaymentPlan',
      (select to_jsonb(p) from public.member_payment_plans p where p.member_id=mid)),updated_at=now()
      where public.members.id=mid;
  end if;
  return null;
end $$;
drop trigger if exists sync_member_plan_imputation on public.dues_imputations;
create constraint trigger sync_member_plan_imputation after insert or update or delete on public.dues_imputations
  deferrable initially deferred for each row execute function app_private.sync_member_plan_imputation();
revoke insert,update,delete on public.member_payment_plans from authenticated;

-- Guardar notas/datos personales no es una autorización para sobrescribir
-- decisiones financieras con el meta completo de una ficha antigua.
create or replace function app_private.preserve_member_dues_meta(current_meta jsonb,incoming jsonb)
returns jsonb language plpgsql immutable set search_path='' as $$
declare result jsonb:=coalesce(incoming,'{}'); key text;
begin
  for key in select distinct x from (
    select jsonb_object_keys(coalesce(current_meta,'{}')) x union select jsonb_object_keys(coalesce(incoming,'{}'))
  ) keys where x ~ '^(dues|unpaidCapital$|unpaidSurcharges$|unpaidInterest$|unallocatedBalance$|creditBalance$|prepaidSocialDueOns$|feeLedger|frozenDues|adminOperational|authorized|lastDuesCorrection$|reinstatement|socialRecovery|socialBilling|lilaReactivate|lilaCorte|lastPaymentDate$)' loop
    result:=result-key;
    if current_meta ? key then result:=result||jsonb_build_object(key,current_meta->key); end if;
  end loop;
  return result;
end $$;
do $patch_profile$
declare definition text; anchor text:='  v_new := v_old;';
begin
  definition:=pg_get_functiondef('public.guardar_meta_socio(uuid,jsonb)'::regprocedure);
  if position('preserve_member_dues_meta' in definition)=0 then
    if cardinality(string_to_array(definition,anchor))<>2 then raise exception 'Revisar guardar_meta_socio antes de proteger sus decisiones financieras.'; end if;
    definition:=replace(definition,anchor,'  p_meta := app_private.preserve_member_dues_meta(v_old.meta,p_meta);'||E'\n'||anchor);
    execute definition;
  end if;
end $patch_profile$;

-- Las firmas anteriores siguen disponibles. Sus ediciones mensuales pasan por
-- el contrato completo; si falta una fuente o hay un acuerdo afectado, requieren
-- el editor con vista previa en vez de dejar una corrección a medias.
create or replace function public.ajustar_cuota_periodo(
  p_member_id uuid,p_due_on date,p_action text,p_capital numeric,p_reason text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare draft jsonb; state jsonb; applied jsonb; result jsonb; due date;
begin
  if auth.uid() is null or not public.dues_adjustment_is_admin() then raise insufficient_privilege using message='Solo un administrador puede corregir la cuota.'; end if;
  due:=app_private.dues_correction_due(p_member_id,p_due_on::text);
  draft:=jsonb_build_object('version',1,'reason',p_reason,'periods',jsonb_build_array(
    jsonb_build_object('dueOn',due,'action',p_action,'capital',p_capital,'amountMode','tariff')));
  state:=public.preview_member_dues_correction(p_member_id,draft);
  applied:=public.apply_member_dues_correction(p_member_id,draft,state->>'revision','legacy-period:'||gen_random_uuid()::text);
  select to_jsonb(a) into result from public.dues_period_adjustments a
    where a.member_id=p_member_id and a.due_on=due and a.voided_at is null;
  return result||jsonb_build_object('correctionId',applied->>'correctionId');
end $$;

create or replace function public.anular_ajuste_cuota_periodo(p_adjustment_id uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare adjustment public.dues_period_adjustments; draft jsonb; state jsonb; applied jsonb;
begin
  if auth.uid() is null or not public.dues_adjustment_is_admin() then raise insufficient_privilege using message='Solo un administrador puede anular un ajuste de cuota.'; end if;
  select * into strict adjustment from public.dues_period_adjustments where id=p_adjustment_id;
  perform 1 from public.members where id=adjustment.member_id for update;
  select * into strict adjustment from public.dues_period_adjustments where id=p_adjustment_id for update;
  if adjustment.voided_at is not null then raise exception 'Ese ajuste ya está anulado.'; end if;
  if cardinality(adjustment.applied_payment_ids)>0 then raise exception 'Ese ajuste ya se cobró. Anulá el cobro primero.'; end if;
  draft:=jsonb_build_object('version',1,'reason',p_reason,'periods',jsonb_build_array(jsonb_build_object(
    'dueOn',adjustment.due_on,'action',case when coalesce(adjustment.previous_capital_open,0)>0 then 'set' else 'remove' end,
    'capital',adjustment.previous_capital_open,'amountMode','tariff')));
  state:=public.preview_member_dues_correction(adjustment.member_id,draft);
  applied:=public.apply_member_dues_correction(adjustment.member_id,draft,state->>'revision','legacy-period-void:'||p_adjustment_id::text);
  select * into strict adjustment from public.dues_period_adjustments where id=p_adjustment_id;
  return to_jsonb(adjustment)||jsonb_build_object('correctionId',applied->>'correctionId');
end $$;

-- Conservar las guardas y la semántica histórica de alta/regularización.
-- Sólo el alta positiva usa su ruta específica; los ajustes manuales de saldo
-- reciben también auxiliar, huella, auditoría y validación de Caja.
do $legacy$
declare definition text;
begin
  if to_regprocedure('app_private.legacy_post_member_dues_delta(uuid,numeric,text,text,text)') is null then
    definition:=pg_get_functiondef('public.post_member_dues_delta(uuid,numeric,text,text,text)'::regprocedure);
    if position('legacy_post_member_dues_delta' in definition)>0 then raise exception 'Falta el origen del ajuste legacy.'; end if;
    execute replace(definition,'public.post_member_dues_delta(', 'app_private.legacy_post_member_dues_delta(');
  end if;
  if to_regprocedure('app_private.legacy_regularizar_deuda_administrativa(uuid,numeric,numeric,numeric,text,text)') is null then
    definition:=pg_get_functiondef('public.regularizar_deuda_administrativa(uuid,numeric,numeric,numeric,text,text)'::regprocedure);
    if position('legacy_regularizar_deuda_administrativa' in definition)>0 then raise exception 'Falta el origen de regularización legacy.'; end if;
    -- La función vigente ya usa entity_type. La migración original de noviembre
    -- tenía este único nombre de columna incorrecto; admitir también un alta
    -- desde cero sin cambiar el esquema de auditoría ni su contrato.
    definition:=replace(definition,
      'insert into public.audit_logs (actor_id, action, entity, entity_id, payload)',
      'insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)');
    execute replace(definition,'public.regularizar_deuda_administrativa(', 'app_private.legacy_regularizar_deuda_administrativa(');
  end if;
end $legacy$;

create or replace function public.post_member_dues_delta(
  p_member_id uuid,p_amount numeric,p_kind text default 'ajuste',p_source text default '',p_reason text default null
) returns numeric language plpgsql security definer set search_path='' as $$
declare state jsonb; draft jsonb; result jsonb; v_request text; prior app_private.member_dues_corrections; existing public.member_dues_entries;
begin
  if auth.uid() is null then raise insufficient_privilege using message='Tenés que estar logueado.'; end if;
  if coalesce(p_amount,0)=0 or p_kind='alta' or p_kind in ('surcharge_credit','waive') or coalesce(p_source,'') like 'surcharge-off:%' then
    return app_private.legacy_post_member_dues_delta(p_member_id,p_amount,p_kind,p_source,p_reason);
  end if;
  if not coalesce(app_private.can_correct_member_balance(),false) then raise insufficient_privilege using message='Solo superadmin o contador pueden ajustar el saldo.'; end if;
  perform 1 from public.members where id=p_member_id for update;
  v_request:='legacy-delta:'||case when nullif(p_source,'') is null then gen_random_uuid()::text else md5(p_source) end;
  select * into prior from app_private.member_dues_corrections where request_id=v_request;
  if found then
    if prior.member_id<>p_member_id or prior.request->'legacy' is distinct from jsonb_build_object(
      'amount',p_amount,'kind',p_kind,'source',p_source,'reason',p_reason) then raise exception 'Esa fuente ya se usó con otro ajuste.'; end if;
    return public.member_dues_balance(p_member_id);
  end if;
  if nullif(p_source,'') is not null then
    select * into existing from public.member_dues_entries where source=p_source;
    if found then
      if existing.member_id<>p_member_id or existing.amount<>round(p_amount,2) then raise exception 'Esa fuente ya se usó con otro ajuste.'; end if;
      return public.member_dues_balance(p_member_id);
    end if;
  end if;
  state:=public.get_member_dues_correction_state(p_member_id);
  draft:=jsonb_build_object('version',1,'reason',p_reason,'periods','[]'::jsonb,
    'targetBalance',(state->>'balance')::numeric+round(p_amount,2),
    'legacy',jsonb_build_object('amount',p_amount,'kind',p_kind,'source',p_source,'reason',p_reason));
  state:=public.preview_member_dues_correction(p_member_id,draft);
  result:=public.apply_member_dues_correction(p_member_id,draft,state->>'revision',v_request);
  return (result#>>'{state,balance}')::numeric;
end $$;

create or replace function public.regularizar_deuda_administrativa(
  p_member_id uuid,p_amount numeric,p_expected_balance numeric,p_expected_auxiliary numeric,p_reason text,p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare before_state jsonb; after_state jsonb; result jsonb; quote jsonb; correction_id uuid:=gen_random_uuid(); request text;
begin
  if not coalesce(app_private.can_correct_member_balance(),false) then raise insufficient_privilege using message='Solo superadmin o contador pueden regularizar deuda.'; end if;
  perform 1 from public.members where id=p_member_id for update;
  before_state:=app_private.member_dues_correction_state(p_member_id);
  result:=app_private.legacy_regularizar_deuda_administrativa(p_member_id,p_amount,p_expected_balance,p_expected_auxiliary,p_reason,p_idempotency_key);
  after_state:=app_private.member_dues_correction_state(p_member_id);
  quote:=app_private.dues_correction_quote(after_state);
  if before_state#>'{_sources,payments}' is distinct from after_state#>'{_sources,payments}'
    or before_state#>'{_sources,imputations}' is distinct from after_state#>'{_sources,imputations}' then
    raise exception 'La regularización no puede modificar pagos ni imputaciones.'; end if;
  if not coalesce((result->>'already_applied')::boolean,false) then
    request:='legacy-regularization:'||p_idempotency_key;
    insert into app_private.member_dues_corrections(id,request_id,member_id,request,before_state,after_state,result,created_by)
    values(correction_id,request,p_member_id,jsonb_build_object('legacy','regularizar_deuda_administrativa','amount',p_amount,
      'expectedBalance',p_expected_balance,'expectedAuxiliary',p_expected_auxiliary,'reason',p_reason),
      before_state,after_state,result,auth.uid());
  end if;
  return result||jsonb_build_object('state',after_state-'_sources','collectionQuote',quote);
end $$;

revoke all on function public.get_member_dues_correction_state(uuid),
  public.preview_member_dues_correction(uuid,jsonb),public.apply_member_dues_correction(uuid,jsonb,text,text) from public,anon;
grant execute on function public.get_member_dues_correction_state(uuid),
  public.preview_member_dues_correction(uuid,jsonb),public.apply_member_dues_correction(uuid,jsonb,text,text) to authenticated;
do $permissions$
declare f record;
begin
  for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='app_private' and p.proname=any(array[
      'can_correct_member_dues','can_correct_member_balance','caja_social_period_quote_values','caja_period_surcharge_values',
      'dues_correction_quote','dues_correction_line','dues_correction_due','project_member_dues_correction',
      'dues_correction_unallocated','member_dues_correction_state','sync_member_plan_imputation',
      'preserve_member_dues_meta','legacy_post_member_dues_delta','legacy_regularizar_deuda_administrativa'])
  loop execute format('revoke all on function %s from public,anon,authenticated',f.signature); end loop;
end $permissions$;

notify pgrst, 'reload schema';
commit;
