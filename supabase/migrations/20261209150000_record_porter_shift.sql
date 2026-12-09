-- Una rendición por turno con efectivo y Mercado Pago en el mismo asiento.
create function public.record_porter_shift(request_id uuid, turn_day date, porter_id uuid, book text, detail text, breakdown jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  income public.other_incomes;
  journal jsonb;
  entry public.journal_entries;
  saved_lines jsonb;
  receipt_lines jsonb := '[]';
  actor uuid := auth.uid();
  porter text;
  receiver text;
  fiscal uuid;
  cfg jsonb;
  line jsonb;
  amounts jsonb := '{"efectivo":0,"mercadopago":0}';
  entries jsonb := '[]';
  seen text[] := '{}';
  cat text;
  method text;
  qty numeric;
  price numeric;
  fee numeric;
  subtotal numeric;
  total numeric := 0;
  account uuid;
  label text;
  request jsonb := jsonb_build_array(turn_day,porter_id,book,detail,breakdown);
begin
  if actor is null or not coalesce(public.has_accounting_access(),false) then
    raise exception 'Sin permiso para registrar rendiciones.';
  end if;
  if request_id is null or turn_day is null or nullif(trim(book),'') is null
    or jsonb_typeof(breakdown) is distinct from 'array' or jsonb_array_length(breakdown) not between 1 and 8 then
    raise exception 'Revisá los datos del turno.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(request_id::text,0));
  select * into income from public.other_incomes where id=request_id;
  if found then
    if income.meta->'request' is distinct from request or income.meta->>'receivedById' is distinct from actor::text then
      raise exception 'La referencia corresponde a otra rendición.';
    end if;
    select jsonb_build_object('entry',to_jsonb(j),'lines',(select jsonb_agg(to_jsonb(l) order by line_order)
      from public.journal_lines l where l.journal_entry_id=j.id)) into strict journal
      from public.journal_entries j where j.id=(income.meta->>'journalEntryId')::uuid;
    return jsonb_build_object('income',to_jsonb(income),'journal',journal);
  end if;
  select coalesce(nullif(full_name,''),concat_ws(' ',first_name,last_name)) into strict porter from public.profiles p
    where p.id=porter_id and p.is_active is not false and (p.role='gate_operator' or exists
      (select 1 from public.profile_roles r where r.profile_id=p.id and r.role_key='gate_operator' and r.revoked_at is null));
  select coalesce(nullif(full_name,''),concat_ws(' ',first_name,last_name)) into strict receiver from public.profiles where id=actor;
  select value into cfg from public.app_settings where key='pool';
  select id into strict fiscal from public.fiscal_periods where turn_day between starts_on and ends_on and not is_closed;
  for line in select value from jsonb_array_elements(breakdown) loop
    cat:=line->>'category'; method:=line->>'method'; qty:=(line->>'quantity')::numeric; price:=(line->>'unitPrice')::numeric;
    if cat is null or cat not in ('guestWith','guestWithout','parking','other') or method is null or method not in ('efectivo','mercadopago')
      or (cat||method)=any(seen) or qty is null or qty<=0 or qty<>trunc(qty)
      or price is null or price<0 or price<>round(price,2) then raise exception 'Detalle de turno inválido.'; end if;
    seen:=array_append(seen,cat||method);
    if cat in ('guestWith','guestWithout') then
      fee:=case when cat='guestWith' then greatest(0,coalesce(nullif((cfg->>'guestWithPoolFee')::numeric,8000),
        nullif((cfg->>'guestDayFee')::numeric,8000),40000))
        else coalesce((cfg->>'guestWithoutPoolFee')::numeric,20000) end;
      if price<>fee then raise exception 'Cambió la tarifa por entrada. Actualizá el formulario.'; end if;
    elsif qty<>1 or (cat='other' and nullif(trim(detail),'') is null) then raise exception 'Revisá el importe y detalle.'; end if;
    subtotal:=round(qty*price,2);
    if subtotal is distinct from (line->>'amount')::numeric then raise exception 'Importe inconsistente.'; end if;
    label:=case cat when 'guestWith' then 'Invitados con pileta' when 'guestWithout' then 'Invitados sin pileta'
      when 'parking' then 'Estacionamiento' else 'Otro ingreso' end;
    receipt_lines:=receipt_lines||jsonb_build_object('category',cat,'method',method,'quantity',qty,
      'unitPrice',price,'amount',subtotal,'description',label||' · '||case method when 'efectivo' then 'Efectivo' else 'Mercado Pago' end);
    amounts:=jsonb_set(amounts,array[method],to_jsonb((amounts->>method)::numeric+subtotal)); total:=total+subtotal;
  end loop;
  if total<=0 then raise exception 'El total debe ser mayor que cero.'; end if;
  foreach method in array array['efectivo','mercadopago'] loop
    subtotal:=(amounts->>method)::numeric;
    if subtotal>0 then
      select id into strict account from public.chart_of_accounts where is_active and is_postable and code=case method when 'efectivo' then '1.1.01' else '1.1.08' end;
      entries:=entries||jsonb_build_object('accountId',account,'debit',subtotal,'credit',0);
    end if;
  end loop;
  select id into strict account from public.chart_of_accounts where code='4.1.03' and is_active and is_postable;
  entries:=entries||jsonb_build_object('accountId',account,'debit',0,'credit',total);
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,reference,status,source_module,source_id,created_by)
  values(fiscal,turn_day,'Rendición portería — rindió '||porter,book,'draft','otros_ingresos',request_id,actor)
  returning * into entry;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit)
  select entry.id,(item->>'accountId')::uuid,position,(item->>'debit')::numeric,(item->>'credit')::numeric
  from jsonb_array_elements(entries) with ordinality as lines(item,position);
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor
  where id=entry.id returning * into strict entry;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into saved_lines from public.journal_lines l where l.journal_entry_id=entry.id;
  journal:=jsonb_build_object('entry',to_jsonb(entry),'lines',saved_lines);
  method:=case when (amounts->>'efectivo')::numeric=0 then 'mercadopago' when (amounts->>'mercadopago')::numeric=0 then 'efectivo' else 'mixto' end;
  label:=case method when 'efectivo' then 'Efectivo' when 'mercadopago' then 'Mercado Pago' else 'Efectivo y Mercado Pago' end;
  insert into public.other_incomes(id,income_date,payer_name,concept,income_group,payment_method,amount,notes,meta)
  values(request_id,turn_day,porter,'Rendición de turno de portería','porteria',method,total,detail,jsonb_build_object(
    'paymentMethodLabel',label,'renderedBy',porter,'renderedById',porter_id,'receivedBy',receiver,'receivedById',actor,
    'bookNumber',book,'request',request,'shift',jsonb_build_object('lines',receipt_lines,'totals',amounts,'amount',total),
    'journalEntryId',journal#>>'{entry,id}')) returning * into income;
  return jsonb_build_object('income',to_jsonb(income),'journal',journal);
end $$;
revoke all on function public.record_porter_shift(uuid,date,uuid,text,text,jsonb) from public,anon;
grant execute on function public.record_porter_shift(uuid,date,uuid,text,text,jsonb) to authenticated;
