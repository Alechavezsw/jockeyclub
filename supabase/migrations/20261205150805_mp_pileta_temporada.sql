-- Un pase identifica al beneficiario y la temporada. Pagar el derecho no registra asistencia.
create function app_private.pool_season_quote(p_payer uuid, p_numbers text[], p_items jsonb default '[]')
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare
  holder public.members;
  person public.members;
  day date := public.club_today();
  season_year int := extract(year from day)::int - case when extract(month from day)<=3 then 1 else 0 end;
  -- Los anticipos posteriores al cierre de marzo corresponden a la temporada siguiente.
  first_day date := make_date(season_year,4,1);
  last_day date := make_date(season_year+1,3,31);
  settings jsonb;
  fee numeric;
  cap int;
  free_age int;
  number_of_passes int := cardinality(p_numbers);
  paid_numbers text[];
  people jsonb := '[]';
  household text;
  overdue date;
begin
  select * into strict holder from public.members where id=p_payer;
  household := public.colonia_household_key(holder.id);
  if household is null or household<>ltrim(holder.member_number,'0') or not public.member_is_operational(holder) then
    raise exception 'Seleccioná la cuenta del titular operativo del grupo.' using errcode='JC001';
  end if;
  if number_of_passes is null or number_of_passes=0 or number_of_passes<>(select count(distinct n) from unnest(p_numbers) n) then
    raise exception 'Elegí los beneficiarios del derecho a pileta una sola vez.' using errcode='JC001';
  end if;
  select value into settings from public.app_settings where key='pool';
  -- El antiguo precio diario de 5.000 se migró al canon de temporada (mergePoolSettings).
  fee := coalesce((settings->>'memberSeasonFee')::numeric,nullif((settings->>'memberDayFee')::numeric,5000),90000);
  cap := greatest(0,coalesce((settings->>'maxPayingPerHousehold')::int,4));
  free_age := greatest(0,coalesce((settings->>'freeUnderAgeYears')::int,4));
  if fee<=0 or fee<>round(fee,2) or public.member_household_has_commission(holder)
     or exists(select 1 from public.members m where lower(m.meta->>'commissionHousehold') in ('true','t','1')
       and public.colonia_household_key(m.id)=household) then
    raise exception 'El hogar no tiene un canon de pileta cobrable.' using errcode='JC001';
  end if;
  if coalesce((settings->>'seasonBlocksUnpaidDues')::boolean,true) and not public.member_id_is_dues_exempt(holder.id) then
    -- Toda cuota vencida debe estar cubierta por esta misma operación.
    select min(p.due_on) into overdue from public.member_dues_periods p
      left join lateral (
        select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0) tennis,
          coalesce(sum(pending) filter(where not public.mp_is_tennis_fee(type_label)),0) other
        from public.fee_ledger_lines
        where member_number=holder.member_number and pending>0 and line_date>=date_trunc('month',p.due_on)
          and line_date<date_trunc('month',p.due_on)+interval '1 month'
      ) ledger on true
      where p.member_id=holder.id and p.due_on>date '1900-01-10' and p.capital_open>0 and p.due_on<day
        and coalesce((select sum((i->>'capital')::numeric) from jsonb_array_elements(p_items) i
          where i->>'scope'='cuota_social' and (i->>'dueOn')::date=p.due_on),0)
          < case when p.capital_open=ledger.tennis+ledger.other then ledger.other else p.capital_open end;
    if overdue is not null or (holder.outstanding_balance>0 and (holder.next_due_date is null or holder.next_due_date<day)
      and not exists(select 1 from public.member_dues_periods p where p.member_id=holder.id and p.due_on>date '1900-01-10' and p.capital_open>0)) then
      raise exception 'Regularizá primero la cuota social vencida del titular.' using errcode='JC001';
    end if;
  end if;
  select array_agg(distinct a.member_number) into paid_numbers from public.pool_accesses a
    join public.members m on m.member_number=a.member_number
    where public.colonia_household_key(m.id)=household
      and a.kind='member' and a.status='active' and a.access_date between first_day and last_day
      and (a.meta->>'paymentScope'='season' or a.payment_concept ilike '%temporada%' or a.payment_amount>=fee);
  if cap>0 and number_of_passes+coalesce(cardinality(paid_numbers),0)>cap then
    raise exception 'La selección supera los lugares pagos disponibles del grupo.' using errcode='JC001';
  end if;
  for person in select * from public.members where member_number=any(p_numbers) order by member_number loop
    if public.colonia_household_key(person.id) is distinct from household or not public.member_is_operational(person)
      or person.member_number=any(coalesce(paid_numbers,array[]::text[]))
      or lower(coalesce(person.meta->>'poolCanonExempt','')) in ('true','t','1')
      or extract(year from age(day,person.birth_date))<free_age
      or lower(coalesce(person.meta->>'commissionHousehold','')) in ('true','t','1') then
      raise exception 'Un beneficiario ya tiene pase, está exento o no está habilitado en este hogar.' using errcode='JC001';
    end if;
    people := people || jsonb_build_object('id',person.id,'number',person.member_number,'name',person.full_name,'amount',fee);
  end loop;
  if jsonb_array_length(people)<>number_of_passes then raise exception 'Revisá los beneficiarios elegidos.' using errcode='JC001'; end if;
  if exists(select 1 from public.mp_intents i where i.member_id=p_payer and i.status='approved' and i.applied_at is null
    and i.meta->>'reconciliationState'='pending' and i.meta#>>'{poolQuote,endsOn}'=last_day::text
    and exists(select 1 from jsonb_array_elements(i.meta#>'{poolQuote,people}') b where b->>'number'=any(p_numbers))) then
    raise exception 'Hay un pago de pileta aprobado en conciliación para esta selección.' using errcode='JC001';
  end if;
  return jsonb_build_object('payer',holder.id,'startsOn',make_date(season_year,12,1),'endsOn',last_day,
    'people',people,'amount',fee*number_of_passes);
end $$;
revoke all on function app_private.pool_season_quote(uuid,text[],jsonb) from public,anon,authenticated;

create function public.mp_pool_checkout_quote(p_member uuid,p_numbers text[],p_items jsonb default '[]')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if (select count(*) from public.chart_of_accounts where code in ('1.1.08','4.1.02') and is_active and is_postable)<>2 then
    raise exception 'Revisá las cuentas de Mercado Pago y pileta en el plan contable.';
  end if;
  return app_private.pool_season_quote(p_member,p_numbers,p_items);
end $$;
revoke all on function public.mp_pool_checkout_quote(uuid,text[],jsonb) from public,anon,authenticated;
grant execute on function public.mp_pool_checkout_quote(uuid,text[],jsonb) to service_role;

create function app_private.mp_record_pool_passes(mp public.mp_intents,entry_id uuid)
returns uuid language plpgsql security invoker set search_path=pg_catalog,public as $$
declare person jsonb; access_id uuid;
begin
  for person in select value from jsonb_array_elements(mp.meta#>'{poolQuote,people}') loop
    insert into public.pool_accesses(access_date,kind,member_id,member_number,member_name,payment_amount,payment_method,
      payment_concept,status,source,journal_entry_id,meta)
    values(public.club_today(),'member',(person->>'id')::uuid,person->>'number',person->>'name',(person->>'amount')::numeric,
      'mercadopago','Derecho a pileta temporada','active','mercadopago',entry_id,
      jsonb_build_object('mp_intent_id',mp.id,'paymentScope','season','entered',false,'payerId',mp.member_id,
        'seasonEndsOn',mp.meta#>>'{poolQuote,endsOn}')) returning id into access_id;
  end loop;
  return access_id;
end $$;
revoke all on function app_private.mp_record_pool_passes(public.mp_intents,uuid) from public,anon,authenticated;

-- Cuota y tenis tienen la misma fuente de períodos cualquiera sea el servicio adicional.
create function app_private.mp_account_period_quote(p_member uuid,p_items jsonb,p_day date)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  sports jsonb; tennis_items jsonb; item jsonb; due date; ledger jsonb;
  periods jsonb:='[]'; account public.member_dues_periods; member_no text;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 24
    then raise exception 'Seleccioná períodos vigentes de cuota o tenis.' using errcode='JC001'; end if;
  select member_number into strict member_no from public.members where id=p_member;
  select jsonb_agg(x order by x->>'dueOn') into tennis_items from jsonb_array_elements(p_items) x where x->>'scope'='abono_tenis';
  if tennis_items is not null then sports:=public.mp_tennis_checkout_quote(p_member,tennis_items); end if;
  for item in select value from jsonb_array_elements(p_items) order by value->>'dueOn',value->>'scope' loop
    due:=(item->>'dueOn')::date;
    if due is null or date_trunc('month',due)>date_trunc('month',p_day) or item->>'scope' not in ('cuota_social','abono_tenis')
      then raise exception 'El período o concepto no es exigible.' using errcode='JC001'; end if;
    select jsonb_agg(jsonb_build_object('id',id,'pending',pending) order by id) into ledger from public.fee_ledger_lines
      where member_number=member_no and pending>0 and line_date>=date_trunc('month',due) and line_date<date_trunc('month',due)+interval '1 month'
      and case when item->>'scope'='abono_tenis' then public.mp_is_tennis_fee(type_label)
        else type_label not ilike '%TENIS%' and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL'
          or type_label ilike '%AMET%' or type_label ilike '%FAMILIAR%' or type_label ilike '%INDIVIDUAL%') end;
    if (select sum((x->>'pending')::numeric) from jsonb_array_elements(ledger) x) is distinct from (item->>'capital')::numeric
      then raise exception 'El capital del período cambió.' using errcode='JC001'; end if;
    if item->>'scope'='cuota_social' then
      select * into account from public.member_dues_periods where member_id=p_member and due_on=due;
      if not found or account.capital_open<(item->>'capital')::numeric or public.member_id_is_dues_exempt(p_member)
        or public.cobro_period_surcharge_open(p_member,due,(item->>'capital')::numeric,(item->>'capital')::numeric,p_day)
          is distinct from (item->>'surcharge')::numeric then
        raise exception 'La cuota o su recargo cambió.' using errcode='JC001'; end if;
    end if;
    periods:=periods||jsonb_build_object('scope',item->>'scope','dueOn',due,'ledger',ledger,
      'periodCapital',case when item->>'scope'='cuota_social' then account.capital_open end);
  end loop;
  return jsonb_build_object('periods',periods,'tennis',sports);
end $$;
revoke all on function app_private.mp_account_period_quote(uuid,jsonb,date) from public,anon,authenticated;

create function public.mp_pool_account_quote(p_member uuid,p_numbers text[],p_items jsonb)
returns jsonb language sql volatile security definer set search_path=pg_catalog,public as $$
  select app_private.mp_account_period_quote(p_member,p_items,public.club_today()) ||
    jsonb_build_object('pool',public.mp_pool_checkout_quote(p_member,p_numbers,p_items))
$$;
revoke all on function public.mp_pool_account_quote(uuid,text[],jsonb) from public,anon,authenticated;
grant execute on function public.mp_pool_account_quote(uuid,text[],jsonb) to service_role;

-- El socio puede consultar su propio derecho desde su cuenta.
create function public.my_pool_season_quote(p_items jsonb default '[]')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare holder public.members;
begin
  select * into holder from public.members where profile_id=auth.uid();
  if not found then raise exception 'Vinculá tu ficha de socio para consultar el pase de temporada.'; end if;
  return public.mp_pool_checkout_quote(holder.id,array[holder.member_number],p_items);
end $$;
revoke all on function public.my_pool_season_quote(jsonb) from public,anon;
grant execute on function public.my_pool_season_quote(jsonb) to authenticated;

create function pg_temp.pool_edit(def text,anchor text,replacement text) returns text language plpgsql as $$
begin
  if position(anchor in def)=0 then raise exception 'Definición de cobros inesperada cerca de %',left(anchor,100); end if;
  return replace(def,anchor,replacement);
end $$;
do $migration$
declare def text; a int; b int;
begin
  def:=pg_get_functiondef('public.mp_cuenta_colonia_quote(uuid,uuid,text,jsonb,date)'::regprocedure);
  a:=strpos(def,'  if jsonb_typeof(p_items)'); b:=strpos(def,'end $function$');
  if a=0 or b<=a then raise exception 'Falta el control de períodos de Colonia.'; end if;
  execute substr(def,1,a-1)||$new$  return app_private.mp_account_period_quote(p_member,p_items,p_day)
    ||jsonb_build_object('colonia',colony,'student',student);
$new$||substr(def,b);

  def:=pg_get_functiondef('app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)'::regprocedure);
  def:=pg_temp.pool_edit(def,$a$='cuenta_colonia';$a$,$b$ in ('cuenta_colonia','cuenta_pileta');$b$);
  def:=pg_temp.pool_edit(def,$a$(p_breakdown->>'coloniaAmount')::numeric$a$,$b$(p_breakdown->>(case when p_breakdown->>'chargeScope'='cuenta_pileta' then 'poolAmount' else 'coloniaAmount' end))::numeric$b$);
  execute pg_temp.pool_edit(def,$a$'code','4.1.06'$a$,$b$'code',case when p_breakdown->>'chargeScope'='cuenta_pileta' then '4.1.02' else '4.1.06' end$b$);

  def:=pg_get_functiondef('app_private.apply_mp_combined_charge(uuid,text,numeric)'::regprocedure);
  def:=pg_temp.pool_edit(def,$a$='cuenta_colonia';$a$,$b$ in ('cuenta_pileta','cuenta_colonia');$b$);
  def:=pg_temp.pool_edit(def,$a$'abono_tenis','cuenta_colonia')$a$,$b$'abono_tenis','cuenta_colonia','cuenta_pileta')$b$);
  def:=pg_temp.pool_edit(def,'    select array_agg(value::uuid order by value::uuid) into enrollment_ids',$b$    if v_intent.meta->>'chargeScope'='cuenta_pileta' then
      perform p.due_on from public.member_dues_periods p where p.member_id=v_member.id order by due_on for update;
      perform l.id from public.fee_ledger_lines l where l.member_number=v_member.member_number and l.pending>0 order by line_date,id for update;
      proof:=public.mp_pool_account_quote(v_member.id,array(select jsonb_array_elements_text(v_intent.meta->'poolNumbers')),v_items);
      if proof is distinct from v_intent.meta->'poolAccountProof' or proof->'pool' is distinct from v_intent.meta->'poolQuote' then
        raise exception 'Cambió el pase de pileta o la cuenta del titular.' using errcode='JC001';
      end if;
      col_amount:=(proof#>>'{pool,amount}')::numeric;
      if col_amount is distinct from (v_quote->>'poolAmount')::numeric then raise exception 'El importe de pileta cambió.' using errcode='JC001'; end if;
    else
    select array_agg(value::uuid order by value::uuid) into enrollment_ids$b$);
  def:=pg_temp.pool_edit(def,'    -- Un abono que sólo vive','    end if;'||chr(10)||'    -- Un abono que sólo vive');
  def:=pg_temp.pool_edit(def,'if mixed then perform app_private.mp_record_colonia_share',$b$if v_intent.meta->>'chargeScope'='cuenta_pileta' then perform app_private.mp_record_pool_passes(v_intent,v_entry_id);
  elsif mixed then perform app_private.mp_record_colonia_share$b$);
  def:=pg_temp.pool_edit(def,$a$jsonb_build_object('coloniaAmount',col_amount,'coloniaQuote',proof->'colonia','coloniaStudent',proof->>'student',
      'periodDueOns'$a$,$b$(case when v_intent.meta->>'chargeScope'='cuenta_pileta' then jsonb_build_object('poolQuote',proof->'pool')
      else jsonb_build_object('coloniaAmount',col_amount,'coloniaQuote',proof->'colonia','coloniaStudent',proof->>'student') end)
      || jsonb_build_object('periodDueOns'$b$);
  execute def;

  if to_regprocedure('public.mp_intent_notify_ops_payment()') is not null then
    def:=pg_get_functiondef('public.mp_intent_notify_ops_payment()'::regprocedure);
    execute pg_temp.pool_edit(def,$a$v_subject := case when new.meta->>'chargeScope'='cuenta_colonia'$a$,
      $b$v_subject := case when new.meta->>'chargeScope'='cuenta_pileta' then 'Operación Mercado Pago · cuenta y pileta acreditadas'
      when new.meta->>'chargeScope'='cuenta_colonia'$b$);
  end if;

  def:=pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure);
  execute pg_temp.pool_edit(def,$a$in ('social_tenis','cuenta_colonia')$a$,$b$in ('social_tenis','cuenta_colonia','cuenta_pileta')$b$);

  def:=pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  def:=pg_temp.pool_edit(def,$a$'abono_tenis','cuenta_colonia')$a$,$b$'abono_tenis','cuenta_colonia','cuenta_pileta')$b$);
  def:=pg_temp.pool_edit(def,'  -- MP_COMBINED_ATOMIC_V1',$b$  if v_intent.kind='pool' and (v_intent.meta ? 'poolQuote' or
    (nullif(btrim(v_intent.meta->>'guestName'),'') is null and v_intent.concept ilike '%temporada%')) then
    perform id from public.members where id=v_intent.member_id for update;
    begin
      if not (v_intent.meta ? 'poolQuote') then
        raise exception 'QR de temporada anterior al desglose por beneficiario. Verificá el destino del pago.' using errcode='JC001';
      end if;
      if public.mp_pool_checkout_quote(v_intent.member_id,array(select jsonb_array_elements_text(v_intent.meta->'poolNumbers')))
          is distinct from v_intent.meta->'poolQuote' or (v_intent.meta#>>'{poolQuote,amount}')::numeric is distinct from v_amount then
        raise exception 'Cambió el derecho de pileta desde la emisión.' using errcode='JC001';
      end if;
    exception when sqlstate 'JC001' then
      update public.mp_intents set meta=meta||jsonb_build_object('reconciliationState','pending','reconciliationReason',sqlerrm,'reconciliationAt',now()) where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload) values('mp_pool_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;
  -- MP_COMBINED_ATOMIC_V1$b$);
  execute pg_temp.pool_edit(def,$a$  if v_intent.kind = 'pool' then
    select id into v_access$a$,$b$  if v_intent.kind='pool' and v_intent.meta ? 'poolQuote' then
    v_access:=app_private.mp_record_pool_passes(v_intent,v_entry);
  elsif v_intent.kind = 'pool' then
    select id into v_access$b$);

  def:=pg_get_functiondef('public.mp_colonia_desk_ticket(uuid,uuid,text)'::regprocedure);
  execute pg_temp.pool_edit(def,$a$kind='dues' and meta->>'channel'='onsite'
    and meta->>'chargeScope'='cuenta_colonia'$a$,$b$meta->>'channel'='onsite' and ((kind='dues' and meta->>'chargeScope' in ('cuenta_colonia','cuenta_pileta'))
    or (kind='pool' and meta ? 'poolQuote'))$b$);
  def:=pg_get_functiondef('public.colonia_store_family_qr(uuid,text,text)'::regprocedure);
  execute pg_temp.pool_edit(def,$a$kind='dues' and meta->>'channel'='onsite' and meta->>'chargeScope'='cuenta_colonia'$a$,$b$meta->>'channel'='onsite' and ((kind='dues' and meta->>'chargeScope' in ('cuenta_colonia','cuenta_pileta'))
      or (kind='pool' and meta ? 'poolQuote'))$b$);
end $migration$;
drop function pg_temp.pool_edit(text,text,text);
