-- Invitados: un cobro, todos sus medios y el acceso se confirman juntos.
-- No habilita invitados ni modifica las tarifas administrativas existentes.
create function app_private.pool_assert_receipt_current(p_receipt jsonb)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if not exists(select 1 from public.journal_entries j where j.id=(p_receipt#>>'{journal,id}')::uuid
    and j.status='posted' and j.voided_at is null) then
    raise exception 'El comprobante de pileta está anulado o no está vigente.' using errcode='JC003';
  end if;
  if exists(select 1 from jsonb_array_elements(p_receipt->'passes') p
    left join public.pool_accesses a on a.id=(p->>'id')::uuid
    where a.id is null or a.status<>'active' or a.revoked_at is not null) then
    raise exception 'La operación contiene un pase revocado o no vigente. Consultá Administración.' using errcode='JC003';
  end if;
end $$;
revoke all on function app_private.pool_assert_receipt_current(jsonb) from public,anon,authenticated;

create function public.pool_guest_sale_tariff(p_with_pool boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare settings jsonb; fee numeric;
begin
  if auth.uid() is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para consultar tarifas de pileta.' using errcode='42501';
  end if;
  select value into settings from public.app_settings where key='pool';
  if coalesce((settings->>'guestEnabled')::boolean,false) is not true
    or coalesce((settings->>'guestTariffApproved')::boolean,false) is not true then
    return jsonb_build_object('enabled',false,'reason','El cobro de invitados está deshabilitado o su tarifa no está aprobada.');
  end if;
  fee := case when p_with_pool then coalesce(nullif(settings->>'guestWithPoolFee','')::numeric,
    nullif(settings->>'guestDayFee','')::numeric) else nullif(settings->>'guestWithoutPoolFee','')::numeric end;
  if p_with_pool is null or fee is null or fee<=0 or fee<>round(fee,2) then
    return jsonb_build_object('enabled',false,'reason','Falta una tarifa aprobada para este tipo de invitado.');
  end if;
  return jsonb_build_object('enabled',true,'amount',fee,'withPool',p_with_pool);
end $$;
revoke all on function public.pool_guest_sale_tariff(boolean) from public,anon;
grant execute on function public.pool_guest_sale_tariff(boolean) to authenticated;

create function public.record_pool_guest_sale(
  p_request_id uuid, p_host uuid, p_guest_name text, p_with_pool boolean,
  p_total numeric, p_tenders jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  host public.members;
  settings jsonb;
  guest text := regexp_replace(btrim(coalesce(p_guest_name,'')), '\s+', ' ', 'g');
  fee numeric;
  guest_limit integer;
  sale_request jsonb;
  previous app_private.pool_counter_sales;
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
  lines jsonb;
  receipt jsonb;
  description text;
  line_no integer := 0;
begin
  if actor is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para cobrar pileta.' using errcode='42501';
  end if;
  if p_request_id is null or p_host is null or p_with_pool is null or length(guest) not between 1 and 80 then
    raise exception 'Identificá la operación, el anfitrión y el nombre completo del invitado.' using errcode='JC001';
  end if;
  sale_request := jsonb_build_object('kind','guest','host',p_host,'guestName',guest,
    'withPool',p_with_pool,'total',p_total,'tenders',p_tenders);
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into previous from app_private.pool_counter_sales where request_id=p_request_id;
  if found then
    if previous.actor_id<>actor or previous.sale_request is distinct from sale_request then
      raise exception 'Este comprobante corresponde a otra operación.' using errcode='JC001';
    end if;
    perform app_private.pool_assert_receipt_current(previous.receipt);
    return previous.receipt;
  end if;

  -- El tipo de acceso es fijo en esta RPC; nunca se deduce del concepto enviado.
  select * into host from public.members where id=p_host for update;
  if not found or not public.member_is_operational(host) then
    raise exception 'El anfitrión debe tener una ficha operativa.' using errcode='JC001';
  end if;
  select value into settings from public.app_settings where key='pool' for share;
  if coalesce((settings->>'guestEnabled')::boolean,false) is not true
     or coalesce((settings->>'guestTariffApproved')::boolean,false) is not true then
    raise exception 'El cobro de invitados está deshabilitado o su tarifa no está aprobada.' using errcode='JC001';
  end if;
  fee := case when p_with_pool then coalesce(nullif(settings->>'guestWithPoolFee','')::numeric,
      nullif(settings->>'guestDayFee','')::numeric)
    else nullif(settings->>'guestWithoutPoolFee','')::numeric end;
  if fee is null or fee<=0 or fee<>round(fee,2) then
    raise exception 'Falta una tarifa aprobada para este tipo de invitado.' using errcode='JC001';
  end if;
  if p_total is distinct from fee then
    raise exception 'Cambió la tarifa del invitado. Revisá el importe antes de cobrar.' using errcode='JC001';
  end if;
  if not exists(select 1 from public.pool_accesses a where a.access_date=day and a.kind='member'
    and a.status='active' and (a.member_id=host.id or a.member_number=host.member_number)
    and case when a.meta ? 'entered' then a.meta->>'entered'='true'
      else not (a.payment_amount>0 and a.payment_concept ilike '%temporada%' and a.medical_expires_at is null) end) then
    raise exception 'Registrá primero el ingreso de hoy del anfitrión.' using errcode='JC001';
  end if;
  guest_limit := greatest(0,coalesce((settings->>'maxGuestsPerMember')::integer,3));
  if (select count(*) from public.pool_accesses a where a.access_date=day and a.kind='guest'
      and a.status='active' and a.host_member_number=host.member_number
      and coalesce(a.meta->>'paymentScope','')<>'chequera')>=guest_limit then
    raise exception 'El anfitrión alcanzó el máximo de invitados de hoy.' using errcode='JC001';
  end if;
  if exists(select 1 from public.pool_accesses a where a.access_date=day and a.kind='guest'
    and a.status='active' and a.host_member_number=host.member_number
    and lower(regexp_replace(btrim(a.guest_name),'\s+',' ','g'))=lower(guest)
    and coalesce(a.meta->>'paymentScope','')<>'chequera') then
    raise exception 'Ese invitado ya tiene un ingreso de hoy. Consultá el comprobante.' using errcode='JC001';
  end if;
  if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders)=0 then
    raise exception 'Indicá los medios de pago.' using errcode='JC001';
  end if;
  select id into period_id from public.fiscal_periods where day between starts_on and ends_on and not is_closed
    order by starts_on desc limit 1 for share;
  if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
  -- Las entradas sin pileta usan la cuenta de Portería ya vigente en record_porter_shift.
  select id into income_id from public.chart_of_accounts
    where code=case when p_with_pool then '4.1.02' else '4.1.03' end and is_active and is_postable;
  if income_id is null then raise exception 'Falta la cuenta contable de pileta o Portería.'; end if;
  description := left('Invitado ' || case when p_with_pool then 'con pileta' else 'sin pileta' end ||
    ' · ' || guest || ' · anfitrión ' || host.full_name,240);
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id,created_by)
    values(period_id,day,description,'draft','pileta',p_request_id,actor) returning * into journal;
  for tender in select value from jsonb_array_elements(p_tenders) loop
    method := tender->>'method';
    if method<>'tarjeta' and tender ? 'cardFinancing' then
      raise exception 'La financiación sólo corresponde a un medio de tarjeta.';
    end if;
    amount := (tender->>'amount')::numeric;
    if jsonb_typeof(tender->'amount') is distinct from 'number' or amount<=0 or amount<>round(amount,2) then
      raise exception 'Importe inválido en un medio de pago.';
    end if;
    total := total+amount;
    extra := 0;
    if method='efectivo' then
      account_code := '1.1.01'; cash_total := cash_total+amount;
    elsif method='tarjeta' then
      account_code := '1.1.09';
      if nullif(tender->>'planId','') is not null then
        pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId',tender->>'planId','dayISO',day,
          'financingBase',amount,'clientCardFinancing',tender->'cardFinancing',
          'receiptVoucher',tender#>'{cardFinancing,receiptVoucher}',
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
    financing := financing+extra;
    select id into strict target_account from public.chart_of_accounts where code=account_code and is_active and is_postable;
    line_no := line_no+1;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no,amount+extra,0,method);
    tender := jsonb_strip_nulls(jsonb_build_object('method',method,'amount',amount,
      'bankId',case when method in ('debito','transferencia') then tender->>'bankId' end,
      'planId',case when method='tarjeta' then nullif(tender->>'planId','') end,
      'cardFinancing',case when method='tarjeta' and nullif(tender->>'planId','') is not null then tender->'cardFinancing' end,
      'paymentPlanLabel',case when method='tarjeta' then tender->>'paymentPlanLabel' end));
    tenders := tenders || jsonb_build_array(tender);
  end loop;
  if total<>fee then raise exception 'Los medios de pago no suman el importe del invitado.'; end if;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    values(journal.id,income_id,line_no+1,0,total,case when p_with_pool then 'Derecho a pileta invitado' else 'Entrada invitado sin pileta' end);
  if financing>0 then
    select id into strict target_account from public.chart_of_accounts where code='4.1.05' and is_active and is_postable;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no+2,0,financing,'Financiación POS');
  end if;
  if cash_total>0 then
    select s.id into session_id from public.cash_sessions s join public.cash_registers r on r.id=s.cash_register_id
      join public.chart_of_accounts a on a.id=r.account_id where s.status='open' and r.is_active and a.code='1.1.01'
      order by s.opened_at desc,s.id limit 1 for update of s;
    if session_id is null then raise exception 'Abrí la caja del día antes de cobrar.'; end if;
    insert into public.cash_movements(cash_session_id,movement_type,amount,concept,related_account_id,member_id,created_by,journal_entry_id)
      values(session_id,'income',cash_total,description,income_id,host.id,actor,journal.id) returning * into movement;
  end if;
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor where id=journal.id returning * into journal;
  method := case when jsonb_array_length(tenders)>1 then 'mixto' else tenders#>>'{0,method}' end;
  insert into public.pool_accesses(access_date,kind,member_id,member_number,member_name,guest_name,host_member_number,
    payment_amount,payment_method,payment_concept,status,source,enabled_by,journal_entry_id,cash_movement_id,meta)
    values(day,'guest',host.id,host.member_number,host.full_name,guest,host.member_number,
      fee,method,description,'active','mostrador',actor::text,journal.id,movement.id,
      jsonb_build_object('paymentScope','guest','entered',true,'withPool',p_with_pool,
        'payerId',host.id,'requestId',p_request_id,'paymentSplits',tenders)) returning * into access_row;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into lines from public.journal_lines l where l.journal_entry_id=journal.id;
  receipt := jsonb_build_object('passes',jsonb_build_array(to_jsonb(access_row)),'journal',to_jsonb(journal),'lines',lines,
    'tenders',tenders,'movement',case when movement.id is not null then to_jsonb(movement) end,
    'payer',jsonb_build_object('id',host.id,'member_number',host.member_number,'full_name',host.full_name));
  insert into app_private.pool_counter_sales values(p_request_id,actor,sale_request,receipt);
  return receipt;
end $$;
revoke all on function public.record_pool_guest_sale(uuid,uuid,text,boolean,numeric,jsonb) from public,anon;
grant execute on function public.record_pool_guest_sale(uuid,uuid,text,boolean,numeric,jsonb) to authenticated;

-- Un boleto de un familiar referencia la operación completa, no su porción individual.
create function public.pool_sale_receipt(p_journal_id uuid default null,p_request_id uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  source_request uuid;
  sale app_private.pool_counter_sales;
  payer jsonb;
  current_journal public.journal_entries;
begin
  if auth.uid() is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para consultar comprobantes de pileta.' using errcode='42501';
  end if;
  if p_journal_id is null and p_request_id is null then raise exception 'Indicá el comprobante de pileta.'; end if;
  if p_journal_id is not null then
    select * into current_journal from public.journal_entries where id=p_journal_id and source_module='pileta';
    if not found then raise exception 'No se encontró el asiento de pileta.'; end if;
    source_request := current_journal.source_id;
    if p_request_id is not null and p_request_id is distinct from source_request then
      raise exception 'El asiento no corresponde a ese comprobante de pileta.';
    end if;
  end if;
  select * into sale from app_private.pool_counter_sales where request_id=coalesce(p_request_id,source_request);
  if not found then
    if current_journal.id is null then raise exception 'No se encontró el comprobante de pileta.'; end if;
    if current_journal.status<>'posted' or current_journal.voided_at is not null then
      raise exception 'El comprobante de pileta está anulado o no está vigente.' using errcode='JC003';
    end if;
    if exists(select 1 from public.pool_accesses where journal_entry_id=current_journal.id
      and (status<>'active' or revoked_at is not null)) then
      raise exception 'La operación contiene un pase revocado. Consultá Administración.' using errcode='JC003';
    end if;
    return jsonb_build_object('legacy',true);
  end if;
  if p_journal_id is not null and sale.receipt#>>'{journal,id}'<>p_journal_id::text then
    raise exception 'El asiento no coincide con el comprobante guardado.';
  end if;
  perform app_private.pool_assert_receipt_current(sale.receipt);
  payer := sale.receipt->'payer';
  if payer is null then
    select jsonb_build_object('id',m.id,'member_number',m.member_number,'full_name',m.full_name) into payer
      from public.members m where m.id=(sale.sale_request->>'payer')::uuid;
  end if;
  return sale.receipt || jsonb_build_object('payer',payer);
end $$;
revoke all on function public.pool_sale_receipt(uuid,uuid) from public,anon;
grant execute on function public.pool_sale_receipt(uuid,uuid) to authenticated;

-- Un reintento de temporada tampoco debe reactivar un snapshot posteriormente revocado.
do $$
declare definition text := pg_get_functiondef('public.record_pool_season_sale(uuid,uuid,text[],numeric,jsonb,date,numeric)'::regprocedure);
begin
  if position('    return previous.receipt;' in definition)=0
    or position('    method := tender->>''method'';' in definition)=0
    or position($old$          'percent',tender#>'{cardFinancing,percent}',$old$ in definition)=0
    or position('    tenders := tenders || jsonb_build_array(tender);' in definition)=0 then
    raise exception 'Revisar el contrato de la venta de temporada.';
  end if;
  definition := replace(definition,'    return previous.receipt;',
    '    perform app_private.pool_assert_receipt_current(previous.receipt);' || chr(10) || '    return previous.receipt;');
  definition := replace(definition,$old$    method := tender->>'method';$old$,$new$    method := tender->>'method';
    if method<>'tarjeta' and tender ? 'cardFinancing' then
      raise exception 'La financiación sólo corresponde a un medio de tarjeta.';
    end if;$new$);
  definition := replace(definition,$old$          'percent',tender#>'{cardFinancing,percent}',$old$,
    $new$          'receiptVoucher',tender#>'{cardFinancing,receiptVoucher}',
          'percent',tender#>'{cardFinancing,percent}',$new$);
  definition := replace(definition,'    tenders := tenders || jsonb_build_array(tender);',$new$
    tender := jsonb_strip_nulls(jsonb_build_object('method',method,'amount',amount,
      'bankId',case when method in ('debito','transferencia') then tender->>'bankId' end,
      'planId',case when method='tarjeta' then nullif(tender->>'planId','') end,
      'cardFinancing',case when method='tarjeta' and nullif(tender->>'planId','') is not null then tender->'cardFinancing' end,
      'paymentPlanLabel',case when method='tarjeta' then tender->>'paymentPlanLabel' end));
    tenders := tenders || jsonb_build_array(tender);$new$);
  execute definition;
end $$;

-- El circuito conectado usa las ventas atómicas. Una pestaña vieja debe actualizarse.
revoke all on function public.record_pool_canon(numeric,text,uuid,date,text,text) from public,anon,authenticated;
revoke all on function public.record_pool_canon_impl(numeric,text,uuid,date,text,text) from public,anon,authenticated;

notify pgrst, 'reload schema';
