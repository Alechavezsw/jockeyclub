-- Un pase identifica al beneficiario y la temporada. Pagar el derecho no registra asistencia.
create function app_private.pool_season_beneficiaries(p_payer uuid, p_numbers text[])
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
  select array_agg(distinct m.member_number) into paid_numbers from public.pool_accesses a
    join public.members m on m.member_number=a.member_number or (a.member_number is null and m.id=a.member_id)
    where public.colonia_household_key(m.id)=household
      and a.kind='member' and a.status='active' and a.access_date between first_day and last_day
      and (a.meta->>'paymentScope'='season' or a.payment_concept ilike '%temporada%' or a.payment_amount>=fee);
  if p_numbers && coalesce(paid_numbers,array[]::text[]) then
    raise exception 'Uno de los beneficiarios ya tiene pase de temporada. Revisá el grupo antes de cobrar.' using errcode='JC001';
  end if;
  if cap>0 and number_of_passes+coalesce(cardinality(paid_numbers),0)>cap then
    raise exception 'La selección supera los lugares pagos disponibles del grupo.' using errcode='JC001';
  end if;
  for person in select * from public.members where member_number=any(p_numbers) order by member_number loop
    if public.colonia_household_key(person.id) is distinct from household or not public.member_is_operational(person)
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
revoke all on function app_private.pool_season_beneficiaries(uuid,text[]) from public,anon,authenticated;

-- El portal conserva su comprobación de las cuotas que cubre la misma operación.
-- En Caja se evalúa la regularización administrativa antes de confirmar el canon.
create or replace function app_private.pool_season_quote(p_payer uuid,p_numbers text[],p_items jsonb default '[]')
returns jsonb language plpgsql volatile security invoker set search_path=pg_catalog,public as $$
declare
  quote jsonb;
  holder public.members;
  day date := public.club_today();
  settings jsonb;
  overdue date;
begin
  quote := app_private.pool_season_beneficiaries(p_payer,p_numbers);
  select * into strict holder from public.members where id=p_payer;
  select value into settings from public.app_settings where key='pool';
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
  return quote;
end $$;

create table app_private.pool_counter_sales (
  request_id uuid primary key,
  actor_id uuid not null,
  sale_request jsonb not null,
  receipt jsonb not null
);
revoke all on app_private.pool_counter_sales from public,anon,authenticated;

create function public.record_pool_season_sale(
  p_request_id uuid, p_payer uuid, p_numbers text[], p_total numeric,
  p_tenders jsonb, p_season_end date, p_reviewed_balance numeric
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  sale_request jsonb;
  previous app_private.pool_counter_sales;
  current_balance numeric;
  quote jsonb;
  person jsonb;
  tender jsonb;
  tenders jsonb := '[]';
  amount numeric;
  total numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  method text;
  account_code text;
  target_account uuid;
  period_id uuid;
  income_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement public.cash_movements;
  access_row public.pool_accesses;
  passes jsonb := '[]';
  lines jsonb;
  receipt jsonb;
  description text;
  line_no int := 0;
  tender_index int := 0;
  tender_left numeric := 0;
  person_left numeric;
  share numeric;
  shares jsonb;
  paid_cash boolean;
begin
  if actor is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para cobrar pileta.';
  end if;
  if p_request_id is null or p_payer is null or p_season_end is null then
    raise exception 'Falta identificar la operación, la temporada o el titular.';
  end if;
  sale_request := jsonb_build_object('payer',p_payer,'seasonEnd',p_season_end,'total',p_total,'tenders',p_tenders,
    'reviewedBalance',p_reviewed_balance,'numbers',array(select n from unnest(p_numbers) n order by n));
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into previous from app_private.pool_counter_sales where request_id=p_request_id;
  if found then
    if previous.actor_id<>actor or previous.sale_request is distinct from sale_request then
      raise exception 'Este comprobante corresponde a otra operación.';
    end if;
    return previous.receipt;
  end if;
  -- El webhook bloquea la misma cuenta antes de acreditar. Se vuelve a cotizar bajo el bloqueo.
  select coalesce(outstanding_balance,0) into strict current_balance from public.members where id=p_payer for update;
  if p_reviewed_balance is distinct from current_balance then
    raise exception 'Cambió el saldo de cuota del titular. Actualizá la ficha antes de cobrar.' using errcode='JC002';
  end if;
  if current_balance > 0 then
    quote := app_private.pool_season_quote(p_payer,p_numbers,'[]');
  else
    -- Un saldo administrativo cancelado no se reabre por períodos auxiliares viejos.
    quote := app_private.pool_season_beneficiaries(p_payer,p_numbers);
  end if;
  if (quote->>'amount')::numeric is distinct from p_total or (quote->>'endsOn')::date<>p_season_end then
    raise exception 'Cambió la temporada o el importe del grupo. Volvé a revisar el cobro.' using errcode='JC001';
  end if;
  if exists(select 1 from public.mp_intents i where i.member_id=p_payer and i.status='approved' and i.applied_at is null
    and i.meta#>>'{poolQuote,endsOn}'=p_season_end::text and exists (
      select 1 from jsonb_array_elements(i.meta#>'{poolQuote,people}') b where b->>'number'=any(p_numbers))) then
    raise exception 'Mercado Pago ya aprobó el pago de un beneficiario. Revisá su acreditación antes de cobrar.' using errcode='JC001';
  end if;
  if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders)=0 then
    raise exception 'Indicá el medio de pago.';
  end if;

  select id into period_id from public.fiscal_periods where day between starts_on and ends_on and not is_closed
    order by starts_on desc limit 1 for share;
  if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
  select id into income_id from public.chart_of_accounts where code='4.1.02' and is_active and is_postable;
  if income_id is null then raise exception 'Falta la cuenta contable de pileta.'; end if;
  select left('Derecho a pileta temporada · ' || string_agg(b->>'name',', ' order by b->>'number'),240)
    into description from jsonb_array_elements(quote->'people') b;
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id,created_by)
    values(period_id,day,description,'draft','pileta',p_request_id,actor) returning * into journal;
  for tender in select value from jsonb_array_elements(p_tenders) loop
    method := tender->>'method';
    amount := (tender->>'amount')::numeric;
    if jsonb_typeof(tender->'amount') is distinct from 'number' or amount<=0 or amount<>round(amount,2) then
      raise exception 'Importe inválido en un medio de pago.';
    end if;
    total := total + amount;
    extra := 0;
    if method='efectivo' then
      account_code := '1.1.01';
      cash_total := cash_total + amount;
    elsif method='tarjeta' then
      account_code := '1.1.09';
      if nullif(tender->>'planId','') is not null then
        pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId',tender->>'planId','dayISO',day,
          'financingBase',amount,'clientCardFinancing',tender->'cardFinancing',
          'percent',tender#>'{cardFinancing,percent}','fixedAmount',tender#>'{cardFinancing,fixedAmount}'));
        if (pos->>'financingAmount')::numeric>0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
          raise exception 'Confirmá el importe del cupón con financiación.';
        end if;
        if pos->>'mode'='club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
        tender := tender || jsonb_build_object('cardFinancing',pos,'paymentPlanLabel',pos->>'planLabel');
      elsif jsonb_typeof(tender->'cardFinancing')='object' then
        raise exception 'Falta el plan del cupón.';
      end if;
    elsif method in ('debito','transferencia') and tender->>'bankId' in ('macro','mercadopago') then
      account_code := case when tender->>'bankId'='macro' then '1.1.03' else '1.1.08' end;
    else
      raise exception 'Revisá el medio de pago y la cuenta de destino.';
    end if;
    financing := financing + extra;
    select id into strict target_account from public.chart_of_accounts where code=account_code and is_active and is_postable;
    line_no := line_no+1;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no,amount+extra,0,method);
    tenders := tenders || jsonb_build_array(tender);
  end loop;
  if total<>p_total then raise exception 'Los medios de pago no suman el importe del grupo.'; end if;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    values(journal.id,income_id,line_no+1,0,total,'Derecho a pileta');
  if financing>0 then
    select id into strict target_account from public.chart_of_accounts where code='4.1.05' and is_active and is_postable;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no+2,0,financing,'Financiación POS');
  end if;
  if cash_total>0 then
    select s.id into session_id from public.cash_sessions s join public.cash_registers r on r.id=s.cash_register_id
      join public.chart_of_accounts a on a.id=r.account_id
      where s.status='open' and r.is_active and a.code='1.1.01' order by s.opened_at desc,s.id limit 1 for update of s;
    if session_id is null then raise exception 'Abrí la caja del día antes de cobrar.'; end if;
    insert into public.cash_movements(cash_session_id,movement_type,amount,concept,related_account_id,member_id,created_by,journal_entry_id)
      values(session_id,'income',cash_total,description,income_id,p_payer,actor,journal.id) returning * into movement;
  end if;
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor where id=journal.id returning * into journal;

  -- Cada pase conserva sólo la parte del efectivo, transferencia o cupón que le corresponde.
  for person in select value from jsonb_array_elements(quote->'people') loop
    shares := '[]';
    person_left := (person->>'amount')::numeric;
    paid_cash := false;
    while person_left>0 loop
      if tender_left=0 then
        tender := tenders->tender_index;
        tender_index := tender_index+1;
        tender_left := (tender->>'amount')::numeric;
      end if;
      share := least(person_left,tender_left);
      shares := shares || jsonb_build_object('method',tender->>'method','amount',share,'bankId',tender->>'bankId');
      paid_cash := paid_cash or tender->>'method'='efectivo';
      person_left := person_left-share;
      tender_left := tender_left-share;
    end loop;
    method := case when jsonb_array_length(shares)>1 then 'mixto' else shares#>>'{0,method}' end;
    insert into public.pool_accesses(access_date,kind,member_id,member_number,member_name,payment_amount,payment_method,
      payment_concept,status,source,enabled_by,journal_entry_id,cash_movement_id,meta)
    values(day,'member',(person->>'id')::uuid,person->>'number',person->>'name',(person->>'amount')::numeric,method,
      'Derecho a pileta temporada','active','mostrador',actor::text,journal.id,case when paid_cash then movement.id end,
      jsonb_build_object('paymentScope','season','entered',false,'payerId',p_payer,'paymentSplits',shares,'seasonEndsOn',p_season_end))
      returning * into access_row;
    passes := passes || to_jsonb(access_row);
  end loop;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into lines from public.journal_lines l where l.journal_entry_id=journal.id;
  receipt := jsonb_build_object('passes',passes,'journal',to_jsonb(journal),'lines',lines,'tenders',tenders,
    'movement',case when movement.id is not null then to_jsonb(movement) end);
  insert into app_private.pool_counter_sales values(p_request_id,actor,sale_request,receipt);
  return receipt;
end $$;
revoke all on function public.record_pool_season_sale(uuid,uuid,text[],numeric,jsonb,date,numeric) from public,anon;
grant execute on function public.record_pool_season_sale(uuid,uuid,text[],numeric,jsonb,date,numeric) to authenticated;
