-- MP_COMBINED_ATOMIC_V1
-- Instalación transaccional del cobro conjunto MP, sin datos de socios.
-- El checkout conserva un gate que NO abre hasta tener función + trigger +
-- cuenta de tenis verificados. No aplicar sin pasar CI PostgreSQL aislado.

create or replace function public.mp_is_tennis_fee(p_label text)
returns boolean language sql immutable security invoker set search_path to pg_catalog
as $$ select upper(btrim(coalesce(p_label,''))) in
  ('CUOTA (ABONO TENIS)','ABONO TENIS','ABONO_TENIS','ABONO DE TENIS') $$;
revoke all on function public.mp_is_tennis_fee(text) from public,anon,authenticated;
grant execute on function public.mp_is_tennis_fee(text) to service_role;

-- El auxiliar identifica el abono. Los padrones anteriores pueden guardar el
-- capital deportivo dentro del período mensual, o sólo en el auxiliar.
create or replace function public.mp_tennis_checkout_quote(p_member_id uuid,p_items jsonb)
returns jsonb language plpgsql stable security invoker
set search_path to pg_catalog,public
as $tennis$
declare
  v_member public.members%rowtype;
  v_item jsonb;
  v_due date;
  v_capital numeric;
  v_tennis numeric;
  v_other numeric;
  v_scoped numeric;
  v_social numeric;
  v_period_count int;
  v_open numeric;
  v_period_due date;
  v_months jsonb := '[]'::jsonb;
begin
  if not public.mp_combined_reconciliation_ready() or coalesce(position('MP_TENNIS_ONLY_V1' in
      pg_get_functiondef(to_regprocedure('public.apply_mp_approved_payment(uuid,text,text,numeric)'))),0)=0
     or not exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
       where n.nspname='app_private' and p.proname='mp_combined_posting_quote'
         and position('v_tennis_only' in pg_get_functiondef(p.oid))>0)
     or position('MP_TENNIS_POSTING_V1' in
       pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure))=0 then
    raise exception 'La acreditación de tenis aún no está instalada.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 24 then
    raise exception 'Faltan los períodos de tenis.' using errcode='JC001';
  end if;
  select * into strict v_member from public.members where id=p_member_id;
  select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0),
         coalesce(sum(pending) filter(where not public.mp_is_tennis_fee(type_label)),0)
    into v_tennis,v_other from public.fee_ledger_lines
    where member_number=v_member.member_number and pending>0;
  select coalesce(sum(amount),0) into v_scoped from public.member_dues_entries
    where member_id=p_member_id and charge_scope='abono_tenis';
  if not (coalesce(v_member.outstanding_balance,0)=v_tennis+v_other
     or (v_tennis>0 and v_scoped>=v_tennis)) then
    raise exception 'Falta conciliar qué parte del saldo de la ficha corresponde a tenis.' using errcode='JC001';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) order by value->>'dueOn' loop
    v_due:=(v_item->>'dueOn')::date;
    v_capital:=(v_item->>'capital')::numeric;
    if v_item->>'scope' is distinct from 'abono_tenis' or v_due is null or v_capital is null
       or v_capital<=0 or v_capital<>round(v_capital,2) or coalesce((v_item->>'surcharge')::numeric,0)<>0
       or date_trunc('month',v_due)>date_trunc('month',public.club_today())
       or v_months @> jsonb_build_array(jsonb_build_object('month',to_char(v_due,'YYYY-MM'))) then
      raise exception 'El período o el importe de tenis no es válido.' using errcode='JC001';
    end if;
    select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0),
      coalesce(sum(pending) filter(where not public.mp_is_tennis_fee(type_label) and
        (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL' or type_label ilike '%AMET%'
         or type_label ilike '%FAMILIAR%' or type_label ilike '%INDIVIDUAL%')),0)
      into v_tennis,v_social from public.fee_ledger_lines
      where member_number=v_member.member_number and pending>0
        and line_date>=date_trunc('month',v_due) and line_date<date_trunc('month',v_due)+interval '1 month';
    if v_capital>v_tennis then
      raise exception 'Cambió el abono de tenis de %. Revisá el saldo del mes.',to_char(v_due,'MM/YYYY') using errcode='JC001';
    end if;
    select count(*),max(due_on),max(capital_open) into v_period_count,v_period_due,v_open
      from public.member_dues_periods where member_id=p_member_id
        and due_on>=date_trunc('month',v_due) and due_on<date_trunc('month',v_due)+interval '1 month';
    if v_period_count>1 or (v_period_count=1 and v_open not in (0,v_social,v_social+v_tennis)) then
      raise exception 'Falta verificar el capital deportivo del período %.',to_char(v_due,'MM/YYYY') using errcode='JC001';
    end if;
    v_months:=v_months||jsonb_build_array(jsonb_build_object(
      'month',to_char(v_due,'YYYY-MM'),'pending',v_tennis,'capital',v_capital,
      'includedDueOn',case when v_open=v_social+v_tennis then v_period_due end));
  end loop;
  return jsonb_build_object('months',v_months);
end;
$tennis$;
revoke all on function public.mp_tennis_checkout_quote(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.mp_tennis_checkout_quote(uuid,jsonb) to service_role;

create or replace function app_private.apply_mp_combined_charge(
  p_intent_id uuid,p_provider_payment_id text,p_paid_amount numeric
) returns jsonb
language plpgsql security invoker
set search_path to 'pg_catalog,public,app_private'
as $mp_combined$
declare
  v_intent public.mp_intents%rowtype;
  v_member public.members%rowtype;
  v_quote jsonb;
  v_tennis_only boolean;
  v_tennis_ledger jsonb;
  v_items jsonb;
  v_item jsonb;
  v_date date;
  v_scope text;
  v_amt numeric;
  v_surcharge numeric;
  v_social_capital numeric;
  v_social_total numeric;
  v_surcharge_total numeric;
  v_tennis_total numeric;
  v_credit numeric;
  v_discount numeric;
  v_cap_sum numeric := 0;
  v_soc_cap_sum numeric := 0;
  v_ten_cap_sum numeric := 0;
  v_sur_sum numeric := 0;
  v_month_cap numeric;
  v_month_social numeric;
  v_month_sur numeric;
  v_open numeric;
  v_after numeric;
  v_remaining_social numeric;
  v_ledger_row record;
  v_period public.member_dues_periods%rowtype;
  v_payable numeric;
  v_left numeric;
  v_take numeric;
  v_last_date date;
  v_payment_id uuid;
  v_entry_id uuid;
  v_fiscal uuid;
  v_account uuid;
  v_posting jsonb;
  v_posting_line jsonb;
  v_credit_income numeric := 0;
  v_debit_total numeric := 0;
  v_credit_total numeric := 0;
  v_row_num integer := 0;
  v_receipt_no text;
  v_prior uuid;
  v_remainder numeric;
begin
  -- El wrapper verifica el pago oficial; el helper vuelve a verificarlo.
  select * into v_intent from public.mp_intents where id=p_intent_id for update;
  if not found then raise exception 'La intención de Mercado Pago ya no existe.'; end if;
  if v_intent.applied_at is not null then
    return jsonb_build_object('ok',true,'already',true,'intent_id',p_intent_id);
  end if;
  v_tennis_only := coalesce(v_intent.meta->>'chargeScope','')='abono_tenis';
  if v_intent.kind is distinct from 'dues' or coalesce(v_intent.meta->>'chargeScope','') not in ('social_tenis','abono_tenis')
     or v_intent.meta->>'combinedQuoteValidated' is distinct from 'true'
     or upper(coalesce(v_intent.currency,''))<>'ARS'
     or p_provider_payment_id is null or btrim(p_provider_payment_id)=''
     or p_paid_amount is null or p_paid_amount<=0
     or abs(round(v_intent.amount-p_paid_amount,2))>0.009 then
    raise exception 'La operación conjunta no coincide con la acreditación de MP.';
  end if;
  if exists (select 1 from public.mp_intents x
    where x.id<>v_intent.id and x.provider_payment_id=p_provider_payment_id
      and x.applied_at is not null) then
    raise exception 'El pago de Mercado Pago ya corresponde a otra operación.';
  end if;
  select * into v_member from public.members where id=v_intent.member_id for update;
  if not found or v_member.status::text<>'active'
     or (not v_tennis_only and public.member_id_is_dues_exempt(v_member.id)) then
    raise exception 'La cuenta social no está operativa para acreditar el cobro.' using errcode='JC001';
  end if;
  v_quote := coalesce(v_intent.meta->'chargeBreakdown','{}'::jsonb);
  v_items := v_quote->'items';
  if jsonb_typeof(v_items) is distinct from 'array'
     or jsonb_array_length(v_items)<(case when v_tennis_only then 1 else 2 end) or jsonb_array_length(v_items)>24 then
    raise exception 'No existe un desglose firmado de los conceptos.';
  end if;
  v_discount := round(coalesce((v_intent.meta->>'discount')::numeric,0),2);
  if v_discount>0 and (
       v_intent.created_by is null
       or v_intent.meta #>> '{discountAuthorization,approvedBy}' is distinct from v_intent.created_by::text
       or v_intent.meta #>> '{discountAuthorization,memberId}' is distinct from v_intent.member_id::text
       or v_intent.meta #> '{discountAuthorization,amount}' is distinct from to_jsonb(v_discount)
     ) then
    raise exception 'Falta la autorización del descuento de Caja.' using errcode='JC001';
  end if;
  v_credit := round(coalesce((v_quote->>'creditApplied')::numeric,0),2);
  v_social_total := round(coalesce((v_quote->>'socialAmount')::numeric,0),2);
  v_social_capital := round(coalesce((v_quote->>'socialCapital')::numeric,0),2);
  v_surcharge_total := round(coalesce((v_quote->>'socialSurcharge')::numeric,0),2);
  v_tennis_total := round(coalesce((v_quote->>'tennisAmount')::numeric,0),2);
  if least(v_discount,v_credit,v_social_total,v_social_capital,v_tennis_total,v_surcharge_total)<0
     or (not v_tennis_only and v_social_capital<=0) or v_tennis_total<=0
     or (v_tennis_only and (v_quote->>'chargeScope' is distinct from 'abono_tenis'
        or v_social_total<>0 or v_social_capital<>0 or v_surcharge_total<>0 or v_credit<>0 or v_discount<>0))
     or abs(v_social_total-v_social_capital-v_surcharge_total)>0.01
     or abs(v_social_total+v_tennis_total-p_paid_amount-v_discount-v_credit)>0.01
     or abs(coalesce((v_intent.meta->>'socialAmount')::numeric,0)-v_social_total)>0.01
     or abs(coalesce((v_intent.meta->>'tennisAmount')::numeric,0)-v_tennis_total)>0.01
     or v_discount+v_credit>v_social_total+0.01 then
    raise exception 'Los importes aprobados no coinciden con cuota y tenis.';
  end if;
  -- El saldo a favor sólo se usa cuando está documentado en la propia cuenta.
  if v_credit>0.009 and
     v_credit > greatest(0,round(coalesce((
       select sum(capital_open) from public.member_dues_periods
       where member_id=v_member.id and capital_open>0
     ),0)-greatest(v_member.outstanding_balance,0),2))+0.01 then
    raise exception 'El crédito social ya fue usado o no está registrado.' using errcode='JC001';
  end if;
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_scope := coalesce(v_item->>'scope','');
    v_date := (v_item->>'dueOn')::date;
    v_amt := round((v_item->>'capital')::numeric,2);
    v_surcharge := round(coalesce((v_item->>'surcharge')::numeric,0),2);
    if v_scope not in ('cuota_social','abono_tenis')
       or v_date<=date '1900-01-10'
       or v_amt<=0 or v_surcharge<0
       or (v_scope='abono_tenis' and v_surcharge>0.009)
       or exists (
         select 1 from jsonb_array_elements(v_items) x
         where x.value->>'scope'=v_scope and x.value->>'dueOn'=v_item->>'dueOn'
         group by x.value->>'scope',x.value->>'dueOn' having count(*)>1
       ) then
      raise exception 'El período o el concepto del pago es inválido o duplicado.';
    end if;
    v_cap_sum := v_cap_sum+v_amt;
    if v_scope='cuota_social' then
      v_soc_cap_sum := v_soc_cap_sum+v_amt;
      v_sur_sum := v_sur_sum+v_surcharge;
    else
      v_ten_cap_sum := v_ten_cap_sum+v_amt;
    end if;
  end loop;
  if abs(v_soc_cap_sum-v_social_capital)>0.01
     or abs(v_ten_cap_sum-v_tennis_total)>0.01
     or abs(v_sur_sum-v_surcharge_total)>0.01 then
    raise exception 'El detalle mensual no coincide con el desglose confirmado.';
  end if;

  -- Bloqueo de períodos; no se generan cuotas nuevas ni se alteran acuerdos.
  for v_period in select p.* from public.member_dues_periods p
    where p.member_id=v_member.id
      and date_trunc('month',p.due_on) in (
        select date_trunc('month',(x.value->>'dueOn')::date) from jsonb_array_elements(v_items) x
      )
    order by p.due_on for update
  loop
    null;
  end loop;
  if v_tennis_only then
    perform id from public.fee_ledger_lines
      where member_number=v_member.member_number and pending>0 and date_trunc('month',line_date) in
        (select date_trunc('month',(x.value->>'dueOn')::date) from jsonb_array_elements(v_items) x)
      order by line_date,id for update;
    v_tennis_ledger:=public.mp_tennis_checkout_quote(v_member.id,v_items);
    if v_tennis_ledger is distinct from v_intent.meta->'tennisLedgerQuote' then
      raise exception 'El abono de tenis cambió desde la cotización.' using errcode='JC001';
    end if;
  else
    for v_date in
      select distinct (x.value->>'dueOn')::date from jsonb_array_elements(v_items) x
      order by 1
    loop
      select * into v_period from public.member_dues_periods
        where member_id=v_member.id and due_on=v_date for update;
      if not found then
        raise exception 'El período % no está liquidado; no duplicar un cobro.',v_date using errcode='JC001';
      end if;
      select round(coalesce(sum((x.value->>'capital')::numeric),0),2) into v_month_cap
      from jsonb_array_elements(v_items) x where (x.value->>'dueOn')::date=v_date;
      if v_period.capital_open+0.01<v_month_cap then
        raise exception 'La cuota del período % ya se modificó o fue cobrada.',v_date using errcode='JC001';
      end if;
    end loop;
  end if;

  -- Reservar el auxiliar de cada prestación bajo lock. El pago no se duplica.
  for v_item in select value from jsonb_array_elements(v_items)
    order by (value->>'dueOn')::date, value->>'scope'
  loop
    v_scope := v_item->>'scope';
    v_date := (v_item->>'dueOn')::date;
    v_left := round((v_item->>'capital')::numeric,2);
    for v_ledger_row in
      select id,pending from public.fee_ledger_lines
      where member_number=v_member.member_number
        and pending>0 and to_char(line_date,'YYYY-MM')=to_char(v_date,'YYYY-MM')
        and (
          (v_scope='abono_tenis' and case when v_tennis_only then public.mp_is_tennis_fee(type_label)
             else type_label ilike '%TENIS%' end)
          or (v_scope='cuota_social' and type_label not ilike '%TENIS%'
            and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL'
              or type_label ilike '%AMET%' or type_label ilike '%FAMILIAR%'
              or type_label ilike '%INDIVIDUAL%'))
        )
      order by line_date,id for update
    loop
      exit when v_left<=0.009;
      v_take := least(v_left,v_ledger_row.pending);
      update public.fee_ledger_lines
      set collected=round(collected+v_take,2),
          pending=round(pending-v_take,2),
          collected_at=public.club_today(),
          collected_at_label=to_char(public.club_today(),'DD/MM/YYYY')
      where id=v_ledger_row.id;
      v_left := round(v_left-v_take,2);
    end loop;
    if v_left>0 then
      raise exception 'La deuda de % cambió: registrar conciliación sin cobrar de nuevo.',v_scope using errcode='JC001';
    end if;
  end loop;

  select id into v_fiscal from public.fiscal_periods
    where not is_closed and public.club_today() between starts_on and ends_on
    order by starts_on desc limit 1;
  if v_fiscal is null then
    select id into v_fiscal from public.fiscal_periods
      where not is_closed order by starts_on desc limit 1;
  end if;
  if v_fiscal is null then raise exception 'No hay ejercicio contable abierto para el pago.'; end if;
  select id into v_prior from public.journal_entries
    where source_module='cuotas' and source_id=v_intent.id
      and voided_at is null limit 1 for update;
  if v_prior is not null then
    raise exception 'La operación ya tiene asiento. Revisar acreditación antes de reintentar.';
  end if;
  insert into public.journal_entries(
    fiscal_period_id,entry_date,concept,status,source_module,source_id
  ) values(
    v_fiscal, public.club_today(),
    coalesce(nullif(btrim(v_intent.concept),''),'Cuota social y tenis · Mercado Pago'),
    'draft','cuotas',v_intent.id
  ) returning id into v_entry_id;
  v_posting := app_private.mp_combined_posting_quote(
    v_quote,p_paid_amount,v_discount,v_credit
  );
  for v_posting_line in select value from jsonb_array_elements(v_posting) loop
    select id into v_account from public.chart_of_accounts
      where code=v_posting_line->>'code' and is_active and is_postable limit 1;
    if v_account is null then
      raise exception 'Falta la cuenta % en plan contable.',v_posting_line->>'code';
    end if;
    v_row_num:=v_row_num+1;
    v_amt:=round((v_posting_line->>'amount')::numeric,2);
    insert into public.journal_lines(
      journal_entry_id,account_id,line_order,debit,credit,memo
    ) values (
      v_entry_id,v_account,v_row_num,
      case when v_posting_line->>'type'='debit' then v_amt else 0 end,
      case when v_posting_line->>'type'='credit' then v_amt else 0 end,
      left((case when v_tennis_only then 'MP tenis · ' else 'MP conjunto · ' end)||(v_posting_line->>'code'),240)
    );
    if v_posting_line->>'type'='debit' then
      v_debit_total:=v_debit_total+v_amt;
    else v_credit_total:=v_credit_total+v_amt; end if;
  end loop;
  if abs(v_debit_total-v_credit_total)>0.01 then
    raise exception 'Asiento conjunto desbalanceado: % contra %.',
      v_debit_total,v_credit_total;
  end if;
  update public.journal_entries set status='posted',posted_at=now()
    where id=v_entry_id;
  -- Un único pago, con la distribución por concepto dentro del mismo meta.
  v_receipt_no := 'MP-'||substr(v_intent.id::text,1,8);
  perform set_config('jockey.internal_mp_combined','1',true);
  insert into public.member_payments(
    member_id,amount,paid_at,method,concept,period_label,
    receipt_number,journal_entry_id,meta,idempotency_key
  ) values(
    v_member.id,round(p_paid_amount,2),public.club_today(),'mercadopago',
    coalesce(nullif(btrim(v_intent.concept),''),'Cuota social y tenis · Mercado Pago'),
    case when v_tennis_only then (select string_agg(to_char((x->>'dueOn')::date,'MM/YYYY'),', ' order by x->>'dueOn')
      from jsonb_array_elements(v_items) x) else to_char(public.club_today(),'MM/YYYY') end,v_receipt_no,v_entry_id,
    jsonb_build_object(
      'mp_intent_id',v_intent.id,
      'provider_payment_id',p_provider_payment_id,
      'chargeScope',v_intent.meta->>'chargeScope',
      'chargeBreakdown',v_quote,
      'combinedQuoteValidated',true,
      'socialAmount',v_social_total,
      'socialCapital',v_social_capital,
      'socialSurcharge',v_surcharge_total,
      'tennisAmount',v_tennis_total,
      'creditApplied',v_credit,
      'discount',v_discount,
      'discountDetail',v_intent.meta->>'discountDetail',
      (case when v_tennis_only then 'addonPeriodDueOns' else 'periodDueOns' end),(
        select coalesce(jsonb_agg(to_char(d.due_on,'YYYY-MM-DD') order by d.due_on),'[]'::jsonb)
        from (select distinct (x.value->>'dueOn')::date due_on
              from jsonb_array_elements(v_items) x) d
      ),
      'status','paid'
    ),
    'cobro:mp-combined:'||v_intent.id::text
  ) returning id into v_payment_id;

  if v_tennis_only then
    -- El comprobante conserva cada mes en addonPeriodDueOns y chargeBreakdown.
    -- Sólo se rebaja un período mensual cuando su capital incluye el tenis.
    for v_item in select value from jsonb_array_elements(v_tennis_ledger->'months') loop
      if v_item->>'includedDueOn' is not null then
        update public.member_dues_periods set
          capital_open=capital_open-(v_item->>'capital')::numeric,
          late_base=least(late_base,capital_open-(v_item->>'capital')::numeric)
          where member_id=v_member.id and due_on=(v_item->>'includedDueOn')::date;
      end if;
    end loop;
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(v_member.id,-v_tennis_total,'payment','mp-tenis:'||v_intent.id::text,'abono_tenis');
    update public.members set updated_at=now() where id=v_member.id;
  else
    -- La imputación por (payment_id,due_on) es única; el detalle interno
    -- de capital social y tenis permanece identificado en chargeBreakdown.
    for v_date in select distinct (x.value->>'dueOn')::date
      from jsonb_array_elements(v_items) x order by 1
    loop
      select * into v_period from public.member_dues_periods
        where member_id=v_member.id and due_on=v_date for update;
      select round(sum((x.value->>'capital')::numeric),2),
             round(sum(case when x.value->>'scope'='cuota_social'
               then (x.value->>'capital')::numeric else 0 end),2),
             round(sum(coalesce((x.value->>'surcharge')::numeric,0)),2)
      into v_month_cap,v_month_social,v_month_sur
      from jsonb_array_elements(v_items) x
      where (x.value->>'dueOn')::date=v_date;
      v_after:=round(v_period.capital_open-v_month_cap,2);
      if v_after<0 then raise exception 'El período se cobró simultáneamente: %.',v_date using errcode='JC001'; end if;
      -- Insertar imputación antes del snapshot para que el metadata de capital
      -- quede finalmente calculado desde los períodos abiertos.
      insert into public.dues_imputations(
        payment_id,member_id,due_on,capital,surcharge,capital_open,
        surcharge_open,late_base_taken,kind
      ) values (
        v_payment_id,v_member.id,v_date,v_month_cap,v_month_sur,
        v_after,0,least(v_period.late_base,v_month_social),'cobro'
      );
      select round(coalesce(sum(pending),0),2) into v_remaining_social
      from public.fee_ledger_lines
      where member_number=v_member.member_number
        and pending>0 and to_char(line_date,'YYYY-MM')=to_char(v_date,'YYYY-MM')
        and type_label not ilike '%TENIS%'
        and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL'
          or type_label ilike '%AMET%' or type_label ilike '%FAMILIAR%'
          or type_label ilike '%INDIVIDUAL%');
      update public.member_dues_periods set capital_open=v_after,
        late_base=least(v_after,v_remaining_social)
        where member_id=v_member.id and due_on=v_date;
    end loop;
    -- Un ingreso real; dos aplicaciones de deuda y un crédito preexistente
    -- (cuando corresponde), sin convertir el recargo en capital histórico.
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values
      (v_member.id,-v_social_capital,'payment','mp-social:'||v_intent.id::text,'cuota_social'),
      (v_member.id,-v_tennis_total,'payment','mp-tenis:'||v_intent.id::text,'abono_tenis');
    if v_credit>0.009 then
      insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values(v_member.id,v_credit,'credit_applied',
        'mp-credit-use:'||v_intent.id::text,'cuota_social');
    end if;
    update public.members
    set updated_at=now(),
        next_due_date=case when not exists(
          select 1 from public.member_dues_periods p
          where p.member_id=v_member.id and p.capital_open>0.01
            and p.due_on<=public.club_today()+interval '1 month'
        ) then public.mp_next_dues_date(greatest(coalesce(next_due_date,public.club_today()),public.club_today()))
          else next_due_date end,
        meta=coalesce(meta,'{}'::jsonb)
          ||jsonb_build_object('lastPaymentDate',public.club_today()::text)
    where id=v_member.id;
    select outstanding_balance into v_remainder from public.members where id=v_member.id;
    if v_remainder < -0.01 then
      raise exception 'La imputación generó saldo a favor no autorizado (%).',v_remainder using errcode='JC001';
    end if;
  end if;
  update public.mp_intents
    set status='approved',
        provider_payment_id=p_provider_payment_id,
        applied_at=now(),updated_at=now(),
        meta=coalesce(meta,'{}'::jsonb)||jsonb_build_object(
          'journal_entry_id',v_entry_id,
          'member_payment_id',v_payment_id,
          'receipt_number',v_receipt_no,
          'combinedAtomicApplied',true)
    where id=v_intent.id and applied_at is null;
  if not found then
    raise exception 'Una acreditación simultánea ya confirmó esta operación.';
  end if;
  insert into public.audit_logs(action,entity_type,entity_id,payload)
  values('mp_combined_atomic_approved','mp_intents',v_intent.id,
    jsonb_build_object(
      'payment',v_payment_id,'journal',v_entry_id,
      'socialCapital',v_social_capital,'socialSurcharge',v_surcharge_total,
      'tennisCapital',v_tennis_total,'cash',p_paid_amount,
      'discount',v_discount,'creditApplied',v_credit,'member',v_member.member_number
    ));
  return jsonb_build_object(
    'ok',true,'applied',true,'intent_id',v_intent.id,
    'journal_entry_id',v_entry_id,'member_payment_id',v_payment_id
  );
end;
$mp_combined$;
revoke all on function app_private.apply_mp_combined_charge(uuid,text,numeric)
  from public,anon,authenticated;
grant execute on function app_private.apply_mp_combined_charge(uuid,text,numeric)
  to service_role;

-- El checkout nuevo exige también la retención de un aprobado en conciliación.
create or replace function public.mp_combined_reconciliation_ready()
returns boolean language sql stable security invoker set search_path to pg_catalog,public
as $ready$
  select public.mp_combined_checkout_ready()
    and coalesce(position('mp_combined_reconciliation_pending' in pg_get_functiondef(
      to_regprocedure('public.apply_mp_approved_payment(uuid,text,text,numeric)')))>0,false)
    and exists (select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='app_private' and p.proname='apply_mp_combined_charge'
        and position('discountAuthorization' in pg_get_functiondef(p.oid))>0);
$ready$;
revoke all on function public.mp_combined_reconciliation_ready() from public,anon,authenticated;
grant execute on function public.mp_combined_reconciliation_ready() to service_role;

do $patch$
declare v_apply text;v_trigger text;
begin
  v_apply:=pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  v_trigger:=pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure);
  if position('MP_TENNIS_ONLY_V1' in v_apply)>0
     and position('MP_TENNIS_POSTING_V1' in v_trigger)>0 then
    raise notice 'Acreditación MP conjunta ya instalada';
    return;
  end if;
  -- Producción anterior o instalación descartable de la primera versión del PR.
  if (md5(v_apply),md5(v_trigger)) not in (
    ('9242899ad359f6593d50df4b16ef5844','610dd0c59f7aa27bf055f8efef0244f5'),
    ('06e193447a6de30c4cab306b046ceb3c','853bf6a96f671e3ebaa1233e8beca52e'),
    ('a7c82977ee69d2595b158ffbde8c08a6','853bf6a96f671e3ebaa1233e8beca52e')
  ) then
    raise exception 'Versiones MP distintas a las verificadas; abortar';
  end if;
  execute $apply$CREATE OR REPLACE FUNCTION public.apply_mp_approved_payment(p_intent_id uuid, p_provider_payment_id text, p_status text, p_paid_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_intent public.mp_intents%rowtype;
  v_member public.members%rowtype;
  v_status text;
  v_amount numeric(14, 2);
  v_remaining numeric(14, 2);
  v_bank uuid;
  v_income uuid;
  v_period uuid;
  v_entry uuid;
  v_payment uuid;
  v_access uuid;
  v_reservation uuid;
  v_concept text;
  v_due date;
  v_is_facility boolean;
  v_source_module text;
  v_booking jsonb;
  v_facility text;
  v_date date;
  v_slot text;
  v_discount numeric(14, 2) := 0;
  v_cover numeric(14, 2);
  v_discount_account uuid;
begin
  v_status := lower(coalesce(nullif(btrim(p_status), ''), 'pending'));

  select * into v_intent
  from public.mp_intents
  where id = p_intent_id
  for update;

  if v_intent.id is null then
    raise exception 'No está el cobro de Mercado Pago.';
  end if;

  if v_intent.applied_at is not null then
    return jsonb_build_object('ok', true, 'already', true, 'intent_id', v_intent.id);
  end if;

  -- Un pago recibido en revisión conserva su identidad aunque lleguen avisos atrasados.
  if v_intent.meta->>'reconciliationState'='pending' then
    if v_status='approved' and round(p_paid_amount,2) is distinct from v_intent.amount then
      raise exception 'Importe acreditado no coincide con el cobro en conciliación.';
    end if;
    if v_status='approved' and v_intent.provider_payment_id is distinct from p_provider_payment_id then
      raise exception 'La intención ya tiene otro pago aprobado en conciliación.';
    end if;
    return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
  end if;

  if nullif(btrim(p_provider_payment_id), '') is not null then
    if exists (
      select 1 from public.mp_intents o
      where o.provider_payment_id = btrim(p_provider_payment_id)
        and o.id <> v_intent.id
        and (o.applied_at is not null or o.meta->>'reconciliationState'='pending')
    ) then
      return jsonb_build_object(
        'ok', true,
        'already', true,
        'reason', 'provider_payment_taken',
        'intent_id', v_intent.id
      );
    end if;
  end if;

  update public.mp_intents
  set status = case
        when v_status in ('approved', 'authorized', 'rejected', 'cancelled', 'in_process', 'pending')
          then v_status
        else status
      end,
      provider_payment_id = coalesce(nullif(p_provider_payment_id, ''), provider_payment_id),
      updated_at = now()
  where id = v_intent.id;

  if v_status <> 'approved' then
    return jsonb_build_object('ok', true, 'applied', false, 'status', v_status);
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and lower(coalesce(v_intent.concept, '') || ' ' || coalesce(v_intent.meta->>'chargeScope', ''))
         ~* '(abono[_ -]*tenis|(^|[^a-z])tenis([^a-z]|$))'
     and not (
       v_intent.kind='dues'
       and v_intent.meta->>'chargeScope' in ('social_tenis','abono_tenis')
       and v_intent.meta->>'combinedQuoteValidated'='true'
     ) then
    raise exception 'El cobro de tenis no se imputa como cuota social.';
  end if;

  if nullif(btrim(coalesce(v_intent.meta->>'from_subscription', '')), '') is not null then
    declare
      v_sub_member uuid;
      v_sub_pre text;
    begin
      select s.member_id, s.preapproval_id into v_sub_member, v_sub_pre
      from public.mp_intents s
      where s.id = (v_intent.meta->>'from_subscription')::uuid
        and s.kind = 'subscription';
      if v_sub_member is null
         or v_sub_member is distinct from v_intent.member_id
         or coalesce(v_intent.preapproval_id, '') <> coalesce(v_sub_pre, '') then
        raise exception 'El débito no corresponde al socio de la suscripción.';
      end if;
    end;
  end if;

  if upper(coalesce(btrim(v_intent.currency), '')) <> 'ARS' then
    raise exception 'Moneda de Mercado Pago inválida';
  end if;

  v_amount := round(coalesce(p_paid_amount, 0), 2);
  if v_amount <= 0 then
    raise exception 'Importe de Mercado Pago inválido.';
  end if;
  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;

  -- MP_COMBINED_ATOMIC_V1: el cargo aprobado se aplica íntegramente en un solo commit.
  -- No entra al imputador social genérico, que no distingue cuota y tenis.
  -- MP_TENNIS_ONLY_V1
  if v_intent.kind='dues'
     and coalesce(v_intent.meta->>'chargeScope','') in ('social_tenis','abono_tenis') then
    begin
      return app_private.apply_mp_combined_charge(v_intent.id,p_provider_payment_id,p_paid_amount);
    exception when sqlstate 'JC001' then
      -- El subbloque revierte hasta la última imputación antes de registrar el caso.
      update public.mp_intents
      set meta=meta || jsonb_build_object('reconciliationState','pending',
        'reconciliationReason',sqlerrm,'reconciliationAt',now())
      where id=v_intent.id;
      insert into public.audit_logs(action,entity_type,entity_id,payload)
      values ('mp_combined_reconciliation_pending','mp_intents',v_intent.id,
        jsonb_build_object('providerPaymentId',p_provider_payment_id,'amount',v_amount,
          'currency','ARS','member',v_intent.member_number,'reason',sqlerrm));
      return jsonb_build_object('ok',true,'applied',false,'reconciliationPending',true,'intent_id',v_intent.id);
    end;
  end if;

  if v_intent.kind = 'colonia' then
    return public.colonia_apply_mp_intent(v_intent.id);
  end if;

  v_discount := 0;
  if v_intent.kind in ('dues', 'subscription') then
    begin
      v_discount := round(coalesce(nullif(v_intent.meta->>'discount', ''), '0')::numeric, 2);
    exception when others then
      v_discount := 0;
    end;
    if v_discount < 0 then
      v_discount := 0;
    end if;
  end if;
  v_cover := round(v_amount + v_discount, 2);

  if v_intent.member_id is not null then
    select * into v_member from public.members where id = v_intent.member_id;
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and v_member.id is not null
     and public.member_is_dues_exempt(v_member) then
    update public.mp_intents
    set status = 'cancelled',
        updated_at = now(),
        meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('skipped', 'exempt')
    where id = v_intent.id;
    return jsonb_build_object('ok', true, 'applied', false, 'reason', 'exempt');
  end if;

  select id into v_bank
  from public.chart_of_accounts
  where is_active is true
    and (code = '1.1.08' or name = 'Mercado Pago' or code = '1.1.03' or name = 'Banco Macro')
  order by case
    when code = '1.1.08' or name = 'Mercado Pago' then 0
    when code = '1.1.03' or name = 'Banco Macro' then 1
    else 2
  end
  limit 1;

  v_is_facility := v_intent.kind in ('pool', 'booking', 'reservation');
  v_source_module := case
    when v_intent.kind = 'pool' then 'pileta'
    when v_intent.kind in ('booking', 'reservation') then 'reservas'
    else 'cuotas'
  end;

  if v_is_facility then
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.02' or name = 'Reservas e Instalaciones')
    order by case when code = '4.1.02' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(
      nullif(btrim(v_intent.concept), ''),
      case when v_intent.kind = 'pool' then 'Canon pileta · Mercado Pago' else 'Seña reserva · Mercado Pago' end
    ), 240);
  else
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.01' or name = 'Cuotas Sociales')
    order by case when code = '4.1.01' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(nullif(btrim(v_intent.concept), ''), 'Cuota social · Mercado Pago'), 240);
  end if;

  if v_bank is null or v_income is null then
    raise exception 'Faltan las cuentas Mercado Pago o de ingreso en el plan.';
  end if;

  select id into v_period
  from public.fiscal_periods
  where current_date between starts_on and ends_on
  order by starts_on desc
  limit 1;

  if v_period is null then
    select id into v_period
    from public.fiscal_periods
    order by starts_on desc
    limit 1;
  end if;

  if v_period is null then
    raise exception 'No hay ejercicio contable abierto.';
  end if;

  select id into v_entry
  from public.journal_entries
  where source_module = v_source_module
    and source_id = v_intent.id
  limit 1;

  if v_entry is null then
    insert into public.journal_entries (
      fiscal_period_id, entry_date, concept, status, source_module, source_id
    ) values (
      v_period,
      current_date,
      v_concept,
      'draft',
      v_source_module,
      v_intent.id
    )
    returning id into v_entry;

  if v_discount > 0 then
    select id into v_discount_account
    from public.chart_of_accounts
    where is_active is true and (code = '5.1.07' or name = 'Descuentos sobre cuotas')
    order by case when code = '5.1.07' then 0 else 1 end
    limit 1;
    if v_discount_account is null then
      raise exception 'Falta la cuenta Descuentos sobre cuotas.';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_discount_account, 2, v_discount, 0, left('Descuento · ' || coalesce(nullif(btrim(v_intent.meta->>'discountDetail'), ''), 'mostrador'), 240)),
      (v_entry, v_income, 3, 0, v_cover, v_concept);
  else
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_income, 2, 0, v_amount, v_concept);
  end if;

  update public.journal_entries
  set status = 'posted', posted_at = now()
  where id = v_entry;
  end if;

  if v_intent.kind = 'pool' then
    select id into v_access
    from public.pool_accesses
    where meta->>'mp_intent_id' = v_intent.id::text
    limit 1;

    if v_access is null then
      insert into public.pool_accesses (
        access_date, kind, member_id, member_number, member_name,
        guest_name, host_member_number, payment_amount, payment_method,
        payment_concept, status, source, journal_entry_id, meta
      ) values (
        current_date,
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then 'guest' else 'member' end,
        v_intent.member_id,
        v_intent.member_number,
        v_member.full_name,
        nullif(v_intent.meta->>'guestName', ''),
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then v_intent.member_number else null end,
        v_amount,
        'mercadopago',
        v_concept,
        'active',
        'mercadopago',
        v_entry,
        jsonb_build_object('mp_intent_id', v_intent.id)
      )
      returning id into v_access;
    end if;
  elsif v_intent.kind in ('booking', 'reservation') then
    v_booking := coalesce(v_intent.meta->'booking', '{}'::jsonb);
    if coalesce(v_booking->>'settleBalance', '') in ('true', 't', '1')
       and nullif(btrim(coalesce(v_booking->>'reservationId', '')), '') is not null then
      update public.reservations
      set notes = case
            when coalesce(notes, '') ~* 'Pago:[[:space:]]*total alquiler' then notes
            else left(trim(both from coalesce(notes, '') || E'\nPago: total alquiler'), 2000)
          end,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
            'chargedPrice', coalesce(
              nullif(meta->>'estimatedPrice', '')::numeric,
              round(coalesce(nullif(meta->>'depositAmount', '')::numeric, 0) + v_amount, 2)
            ),
            'paidInFull', true,
            'balancePaidAt', to_char(current_date, 'YYYY-MM-DD'),
            'balancePaymentMethod', 'mercadopago',
            'balanceMpIntentId', v_intent.id,
            'balanceAmount', v_amount
          ),
          updated_at = now()
      where id = (v_booking->>'reservationId')::uuid
      returning id into v_reservation;
    end if;
    v_facility := nullif(btrim(coalesce(v_booking->>'facilityId', '')), '');
    begin
      v_date := nullif(btrim(coalesce(v_booking->>'date', '')), '')::date;
    exception when others then
      v_date := null;
    end;
    v_slot := nullif(btrim(coalesce(v_booking->>'time', '')), '');

    select id into v_reservation
    from public.reservations
    where meta->>'mpIntentId' = v_intent.id::text
    limit 1;

    if v_reservation is null
       and coalesce(v_booking->>'settleBalance', '') not in ('true', 't', '1')
       and v_facility is not null
       and v_date is not null
       and v_slot is not null then
      begin
        insert into public.reservations (
          facility_id, member_id, member_number, member_name,
          reservation_date, time_slot, status, guests, notes, meta
        ) values (
          v_facility,
          v_intent.member_id,
          v_intent.member_number,
          coalesce(v_member.full_name, v_intent.member_number),
          v_date,
          v_slot,
          coalesce(nullif(btrim(v_booking->>'status'), ''), 'confirmed'),
          greatest(0, coalesce((v_booking->>'guests')::int, 0)),
          left(coalesce(v_booking->>'facilityName', '') || ' · seña MP', 240),
          jsonb_build_object(
            'mpIntentId', v_intent.id,
            'paymentMethod', 'mercadopago',
            'depositAmount', coalesce((v_booking->>'depositAmount')::numeric, v_amount),
            'estimatedPrice', nullif(v_booking->>'estimatedPrice', '')::numeric,
            'guestNames', nullif(v_booking->>'guestNames', ''),
            'endTime', nullif(v_booking->>'endTime', ''),
            'source', 'mercadopago_webhook'
          )
        )
        returning id into v_reservation;
      exception when unique_violation then
        select id into v_reservation
        from public.reservations
        where facility_id = v_facility
          and reservation_date = v_date
          and time_slot = v_slot
        limit 1;
        if v_reservation is not null then
          update public.reservations
          set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
            'mpIntentId', v_intent.id,
            'paymentMethod', 'mercadopago',
            'source', 'mercadopago_webhook'
          ),
          updated_at = now()
          where id = v_reservation;
        end if;
      end;
    end if;
  elsif v_intent.kind in ('dues', 'subscription') and v_member.id is not null then
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label,
      receipt_number, journal_entry_id, meta
    ) values (
      v_member.id,
      v_amount,
      current_date,
      'mercadopago',
      v_concept,
      to_char(current_date, 'MM/YYYY'),
      'MP-' || substr(v_intent.id::text, 1, 8),
      v_entry,
      jsonb_build_object(
        'mp_intent_id', v_intent.id,
        'chargeScope', nullif(btrim(coalesce(v_intent.meta->>'chargeScope', '')), ''),
        'provider_payment_id', p_provider_payment_id,
        'discount', case when v_discount > 0 then v_discount else null end,
        'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(v_intent.meta->>'discountDetail', '')), '') else null end,
        'schedule', case when jsonb_typeof(v_intent.meta->'schedule') = 'array' then v_intent.meta->'schedule' else null end
      )
    )
    returning id into v_payment;

    if v_discount > 0 then
      declare
        v_open numeric(14, 2);
        v_extra numeric(14, 2);
      begin
        v_open := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
        v_extra := least(v_open, v_discount);
        if v_extra > 0.009 then
          insert into public.member_dues_entries (member_id, amount, kind, source)
          values (v_member.id, round(-v_extra, 2), 'payment', 'discount:' || v_payment::text)
          on conflict (source) where source <> '' do nothing;
        end if;
      end;
    end if;

    v_remaining := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
    if v_remaining <= 0.01 then
      v_due := public.mp_next_dues_date(greatest(coalesce(v_member.next_due_date, current_date), current_date));
      update public.members
      set outstanding_balance = 0,
          overdue_since = null,
          next_due_date = v_due,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    else
      update public.members
      set outstanding_balance = v_remaining,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    end if;

    if v_intent.kind = 'subscription' then
      update public.members
      set payment_method = 'debito',
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('mpAdhesion', 'authorized')
      where id = v_member.id;
    end if;
  end if;

  update public.mp_intents
  set status = 'approved',
      applied_at = now(),
      updated_at = now(),
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'journal_entry_id', v_entry,
        'member_payment_id', v_payment,
        'pool_access_id', v_access,
        'reservation_id', v_reservation
      )
  where id = v_intent.id;

  return jsonb_build_object(
    'ok', true,
    'applied', true,
    'intent_id', v_intent.id,
    'journal_entry_id', v_entry,
    'reservation_id', v_reservation
  );
end;
$function$
$apply$;
  execute $trigger$CREATE OR REPLACE FUNCTION public.member_payment_posts_dues()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old numeric;
  v_delta numeric;
  v_key text;
  v_schedule jsonb;
  v_capital numeric;
  v_paid date;
  v_scope text;
  v_social numeric;
  v_skip_surcharge boolean := false;
  v_intent_id text;
begin
  if coalesce(new.amount, 0) <= 0 then
    return new;
  end if;
  if public.member_id_is_dues_exempt(new.member_id) then
    return new;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = new.member_id
  for update;

  if not found then
    return new;
  end if;

  v_key := coalesce(new.idempotency_key, new.meta->>'idempotencyKey', '');
  v_schedule := case
    when jsonb_typeof(new.meta->'schedule') = 'array' then new.meta->'schedule'
    else '[]'::jsonb
  end;
  v_paid := coalesce(new.paid_at, current_date);
  v_scope := lower(btrim(coalesce(new.meta->>'chargeScope', '')));
  -- MP_TENNIS_POSTING_V1
  if v_scope='social_tenis' or (v_scope='abono_tenis' and new.meta ? 'mp_intent_id') then
    -- Sólo la función de MP autorizada puede posponer la imputación automática.
    if coalesce(current_setting('jockey.internal_mp_combined',true),'')<>'1'
       or coalesce(new.meta->>'mp_intent_id','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not exists(
         select 1 from public.mp_intents m
         where m.id=(new.meta->>'mp_intent_id')::uuid
           and m.member_id=new.member_id and m.kind='dues'
           and m.meta->>'chargeScope'=v_scope
           and m.meta->>'combinedQuoteValidated'='true'
           and abs(m.amount-new.amount)<0.01
       ) then
       raise exception 'Un pago multiconcepto debe pasar por la acreditación atómica validada.';
    end if;
    return new;
  end if;
  v_intent_id := nullif(btrim(coalesce(new.meta->>'mp_intent_id', '')), '');
  if v_intent_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select exists (
      select 1
      from public.mp_intents charge
      join public.mp_intents adhesion
        on lower(adhesion.id::text) = lower(charge.meta->>'from_subscription')
      where charge.id = v_intent_id::uuid
        and charge.member_id = new.member_id
        and charge.kind = 'dues'
        and coalesce(charge.meta->>'channel', '') = 'subscription'
        and coalesce(charge.meta->>'chargeScope', '') = 'cuota_social'
        and adhesion.kind = 'subscription'
        and adhesion.member_id = new.member_id
        and adhesion.status in ('authorized', 'approved')
        and round(coalesce(charge.amount, 0), 2) = round(coalesce(new.amount, 0), 2)
    ) into v_skip_surcharge;
  end if;
  if v_scope = 'cuota_social' and coalesce(v_old, 0) > 0 then
    select round(coalesce(sum(amount), 0), 2) into v_social
    from public.member_dues_entries
    where member_id = new.member_id
      and coalesce(charge_scope, '') <> 'abono_tenis';
    v_old := least(v_old, greatest(coalesce(v_social, 0), 0));
  end if;
  if v_key not like 'cobro:%' then
    v_capital := public.impute_dues_account_payment(
      new.member_id,
      new.id,
      new.amount,
      v_schedule,
      v_paid,
      v_skip_surcharge
    );
  end if;

  if v_old > 0 then
    if v_capital is not null then
      v_delta := -least(v_old, v_capital);
    else
      v_delta := -least(v_old, new.amount);
    end if;
  else
    v_delta := 0;
  end if;

  if v_delta = 0 then
    return new;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
  values (
    new.member_id,
    round(v_delta, 2),
    'payment',
    'payment:' || new.id::text,
    case when v_scope in ('cuota_social', 'abono_tenis') then v_scope else null end
  )
  on conflict (source) where source <> '' do nothing;

  update public.members
  set updated_at = now()
  where id = new.member_id;

  return new;
end;
$function$
$trigger$;
  if position('MP_TENNIS_ONLY_V1' in pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure))=0
     or position('MP_TENNIS_POSTING_V1' in pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure))=0 then
    raise exception 'Postcondición SQL falló; revertir toda la transacción';
  end if;
end $patch$;


do $ops$
declare
  v_definition text:=pg_get_functiondef('public.mp_intent_notify_ops_payment()'::regprocedure);
  v_old text:=$old$v_subject := 'Operación Mercado Pago · cuota acreditada';$old$;
  v_new text:=$new$v_subject := case when new.meta->>'chargeScope'='abono_tenis'
      then 'Operación Mercado Pago · tenis acreditado' else 'Operación Mercado Pago · cuota acreditada' end;$new$;
begin
  if position(v_new in v_definition)>0 then return; end if;
  if position(v_old in v_definition)=0 then raise exception 'Revisar la versión del aviso de pago MP.'; end if;
  execute replace(v_definition,v_old,v_new);
end;
$ops$;
