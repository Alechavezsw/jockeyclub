-- Snapshot de funciones reales instaladas, 09/12/2026. Sólo fixtures locales.

CREATE OR REPLACE FUNCTION public.keep_member_dues_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Exentos: saldo = deuda en entries (abono tenis). Sin entries → 0.
  new.outstanding_balance := public.member_dues_balance(new.id);
  return new;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.member_payment_posts_dues()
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
  if v_scope in ('social_tenis','cuenta_colonia','cuenta_pileta') or (v_scope='abono_tenis' and new.meta ? 'mp_intent_id') then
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

  -- reinstatement_balance_floor_v1
  if app_private.reinstatement_remaining(new.member_id)>0.009 and not coalesce(
    current_setting('app.reinstatement_payment_case',true)=new.meta->>'reinstatementCaseId'
    and exists(select 1 from app_private.reinstatement_cases c where c.id::text=new.meta->>'reinstatementCaseId' and c.member_id=new.member_id),false) then
    v_old:=greatest(0,v_old-app_private.reinstatement_remaining(new.member_id));
    if v_scope in ('','cuota_social') then
      v_schedule:=app_private.reinstatement_social_schedule(new,v_schedule);
    end if;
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


;
CREATE OR REPLACE FUNCTION public.cobro_due_is_frozen(p_member_id uuid, p_due date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.member_dues_frozen_agreements a
    join public.member_dues_frozen_periods p on p.agreement_id = a.id
    where a.member_id = p_member_id
      and a.status = 'active'
      and a.no_surcharge
      and p.due_on = p_due
  );
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_current_month_due(p_today date)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select (date_trunc('month', coalesce(p_today, current_date)))::date + 9;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_next_due_after_advance(p_member_id uuid, p_due date)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_due date := p_due;
  v_day int := 10;
  v_guard int := 0;
begin
  if p_member_id is null or p_due is null then
    return p_due;
  end if;
  v_day := extract(day from p_due)::int;
  if v_day < 1 or v_day > 28 then
    v_day := 10;
  end if;
  while v_due is not null
    and v_guard < 24
    and public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM'))
  loop
    v_due := (date_trunc('month', v_due) + interval '1 month')::date + (v_day - 1);
    v_guard := v_guard + 1;
  end loop;
  return v_due;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_period_surcharge_open(p_member_id uuid, p_due date, p_late_base numeric, p_capital_open numeric, p_today date)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select case
    when public.cobro_due_is_frozen(p_member_id, p_due) then 0
    when exists (
      select 1 from public.inactive_reinstatement_periods r
      where r.member_id = p_member_id
        and r.period = to_char(p_due, 'YYYY-MM')
    ) then 0
    when p_today > p_due and p_due > date '1900-01-10' then round(
      coalesce(
        nullif(p_late_base, 0),
        case when p_due >= date '2026-10-10' then p_capital_open else 0 end
      ) * 0.10,
      2
    )
    else 0
  end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_periodos_pos_meta(p_periodos jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when p_periodos is null or jsonb_typeof(p_periodos) <> 'object' then '{}'::jsonb
    else jsonb_strip_nulls(jsonb_build_object(
      'voucherAmount', nullif(p_periodos->>'voucherAmount', '')::numeric,
      'cardFinancing', case
        when jsonb_typeof(p_periodos->'cardFinancing') = 'object' then p_periodos->'cardFinancing'
        else null
      end,
      'receiptParse', case
        when jsonb_typeof(p_periodos->'receiptParse') = 'object' then p_periodos->'receiptParse'
        else null
      end,
      'journalAccount', nullif(btrim(coalesce(p_periodos->>'journalAccount', '')), ''),
      'paymentPlanSnapshot', case
        when jsonb_typeof(p_periodos->'paymentPlanSnapshot') = 'object' then p_periodos->'paymentPlanSnapshot'
        else null
      end
    ))
  end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_schedule_tariff_capital(p_schedule jsonb)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select round(coalesce(sum((value->>'capital')::numeric), 0), 2)
  from jsonb_array_elements(case
    when jsonb_typeof(coalesce(p_schedule, '[]'::jsonb)) = 'array' then p_schedule
    else '[]'::jsonb
  end) as t(value)
  where coalesce((value->>'capital')::numeric, 0) > 0;
$function$


;
CREATE OR REPLACE FUNCTION public.dues_method_skips_surcharge(p_method text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  with n as (
    select lower(regexp_replace(
      translate(btrim(coalesce(p_method, '')),
        'ÁÉÍÓÚÜÑáéíóúüñ_-',
        'AEIOUUNaeiouun  '),
      '\s+', ' ', 'g'
    )) as m
  )
  select case
    when m = '' then false
    when m in ('debito', 'debito automatico', 'galicia') then true
    when m like '%debito automatico%'
      or m like '%debito galicia%'
      or m like '%debito bancario%' then true
    else false
  end
  from n;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_schedule_or_months(p_schedule jsonb, p_due_ons jsonb, p_quota numeric, p_surcharge numeric, p_today date, p_importe numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_real int;
  v_dates text[] := '{}';
  v_due text;
  v_item jsonb;
  v_n int;
  v_cap numeric;
  v_interest numeric := 0;
  v_out jsonb := '[]'::jsonb;
begin
  select count(*) into v_real
  from jsonb_array_elements(coalesce(p_schedule, '[]'::jsonb)) e
  where left(coalesce(e.value->>'dueOn', ''), 10) > '1900-01-10';
  if v_real > 0 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;

  if coalesce(p_quota, 0) <= 0 or coalesce(p_surcharge, 0) < 0 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;

  for v_item in
    select value from jsonb_array_elements(coalesce(p_due_ons, '[]'::jsonb))
  loop
    v_due := left(coalesce(
      v_item->>'dueOn',
      v_item->>'date',
      trim(both '"' from v_item::text)
    ), 10);
    if v_due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       and v_due > '1900-01-10'
       and not v_due = any (v_dates) then
      v_dates := array_append(v_dates, v_due);
    end if;
  end loop;

  v_n := cardinality(v_dates);
  if v_n < 1 or v_n > 18 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;

  v_cap := round(p_quota / v_n, 2);
  if abs(round(v_cap * v_n, 2) - round(p_quota, 2)) > 0.01 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;

  select coalesce(sum(round(v_cap * 0.10, 2)), 0) into v_interest
  from unnest(v_dates) d
  where p_today > d::date;

  if abs(v_interest - round(coalesce(p_surcharge, 0), 2)) > 0.01 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;
  if abs(round(coalesce(p_importe, 0), 2) - round(p_quota + coalesce(p_surcharge, 0), 2)) > 0.01 then
    return coalesce(p_schedule, '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'dueOn', d,
    'capital', v_cap,
    'lateBase', case
      when p_today > d::date and coalesce(p_surcharge, 0) > 0 then v_cap
      else 0
    end
  ) order by d), '[]'::jsonb)
  into v_out
  from unnest(v_dates) d;

  return v_out;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_expand_periods_from_schedule(p_member_id uuid, p_schedule jsonb, p_months text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_due text;
  v_cap numeric;
  v_late numeric;
begin
  if p_member_id is null then
    return;
  end if;
  if jsonb_typeof(coalesce(p_schedule, '[]'::jsonb)) <> 'array' then
    return;
  end if;

  for v_item in
    select value
    from jsonb_array_elements(coalesce(p_schedule, '[]'::jsonb))
    order by value->>'dueOn'
  loop
    v_due := left(coalesce(v_item->>'dueOn', ''), 10);
    if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
      continue;
    end if;
    if p_months is not null
       and cardinality(p_months) > 0
       and to_char(v_due::date, 'YYYY-MM') <> all (p_months) then
      continue;
    end if;
    v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
    if v_cap <= 0 then
      continue;
    end if;
    v_late := round(coalesce((v_item->>'lateBase')::numeric, v_cap), 2);
    insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
    values (p_member_id, v_due::date, v_cap, v_cap, greatest(v_late, 0))
    on conflict (member_id, due_on) do update
    set capital = greatest(public.member_dues_periods.capital, excluded.capital),
        capital_open = greatest(public.member_dues_periods.capital_open, excluded.capital_open),
        late_base = greatest(public.member_dues_periods.late_base, excluded.late_base);
  end loop;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.mp_is_tennis_fee(p_label text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$ select upper(btrim(coalesce(p_label,''))) in
  ('CUOTA (ABONO TENIS)','ABONO TENIS','ABONO_TENIS','ABONO DE TENIS') $function$


;
CREATE OR REPLACE FUNCTION app_private.caja_aplicar_conceptos(p member_payments, form jsonb, saldo_anterior numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  socio public.members;
  periodo public.member_dues_periods;
  linea record;
  seleccion jsonb;
  alcance text;
  fecha date;
  mes date;
  capital_social numeric;
  pendiente_tenis numeric;
  disponible numeric;
  capital_aplicado numeric;
  mora numeric;
  mora_abierta numeric;
  incluido boolean;
  queda numeric;
  cubrir numeric;
  tomado numeric;
  social numeric:=coalesce((form->>'socialAmount')::numeric,0);
  tenis numeric:=coalesce((form->>'tennisAmount')::numeric,p.amount+coalesce((form->>'discount')::numeric,0));
  credito numeric:=coalesce((form->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((form->>'discount')::numeric,0);
  suma_mora numeric:=0;
  items jsonb:='[]';
  imputaciones jsonb:='[]';
  ajuste numeric;
  auxiliares jsonb:='[]';
  periodos jsonb:='[]';
  base_restante numeric;
begin
  select * into strict socio from public.members where id=p.member_id for update;
  if social<0 or tenis<=0 or credito<0 or descuento<0 or credito>social or (social>0 and credito+descuento>social)
     or social+tenis<>p.amount+credito+descuento then raise exception 'Desglose de Caja inválido.'; end if;
  if credito>greatest(0,(select coalesce(sum(capital_open),0) from public.member_dues_periods
       where member_id=socio.id)-greatest(saldo_anterior,0)) then
    raise exception 'El saldo a favor aplicado ya no está disponible.'; end if;
  foreach alcance in array array['cuota_social','abono_tenis'] loop
    queda:=case when alcance='cuota_social' then social else tenis end;
    if queda=0 then continue; end if;
    seleccion:=case when alcance='cuota_social' or social=0 then form->'dueOns' else form->'tennisPeriodDueOns' end;
    if jsonb_typeof(seleccion) is distinct from 'array' or jsonb_array_length(seleccion) not between 1 and 60 then
      raise exception 'Elegí los meses de cada concepto.'; end if;
    if exists(select 1 from jsonb_array_elements_text(seleccion) d group by left(d,7) having count(*)>1) then
      raise exception 'Hay un mes repetido en el mismo concepto.'; end if;
    for fecha in select d::date from jsonb_array_elements_text(seleccion) d order by 1 loop
      exit when queda=0;
      mes:=date_trunc('month',fecha)::date;
      if mes<=date '1900-01-10' or mes>date_trunc('month',public.club_today()) then
        raise exception 'El cobro requiere un mes liquidado.'; end if;
      -- No combinar dos vencimientos distintos del mismo concepto y mes.
      begin
        select * into strict periodo from public.member_dues_periods where member_id=socio.id
        and due_on>=mes and due_on<mes+interval '1 month' for update;
      exception when no_data_found then
        if alcance='cuota_social' then raise exception 'No hay un período social liquidado para %.',mes; end if;
        periodo:=null;
      end;
      perform id from public.fee_ledger_lines where member_number=socio.member_number
        and line_date>=mes and line_date<mes+interval '1 month' order by id for update;
      select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0),
        coalesce(sum(pending) filter(where type_label ~* '(cuota social|socio|amet|individual|familiar)'
          and type_label !~* '(tenis|tennis|recargo|inter[eé]s|inscrip|ajuste)'),0)
        into pendiente_tenis,capital_social from public.fee_ledger_lines where member_number=socio.member_number
        and pending>0 and line_date>=mes and line_date<mes+interval '1 month';
      incluido:=pendiente_tenis>0 and periodo.capital_open=capital_social+pendiente_tenis;
      if periodo.capital_open<>capital_social and not incluido and not (alcance='abono_tenis' and periodo.capital_open=0) then
        raise exception 'El capital del período % requiere conciliación.',mes; end if;
      disponible:=case when alcance='cuota_social' then capital_social else pendiente_tenis end;
      if disponible<=0 then raise exception 'El mes % ya no tiene saldo de %.',mes,alcance; end if;
      mora_abierta:=case when alcance='cuota_social' and not public.dues_method_skips_surcharge(p.method)
        and public.club_today()>periodo.due_on then public.cobro_period_surcharge_open(socio.id,periodo.due_on,
          least(periodo.late_base,capital_social),capital_social,public.club_today()) else 0 end;
      capital_aplicado:=least(disponible,queda);
      mora:=least(queda-capital_aplicado,mora_abierta);
      cubrir:=capital_aplicado;
      for linea in select id,pending from public.fee_ledger_lines where member_number=socio.member_number
        and line_date>=mes and line_date<mes+interval '1 month' and pending>0 and
        (case when alcance='abono_tenis' then public.mp_is_tennis_fee(type_label)
          else type_label ~* '(cuota social|socio|amet|individual|familiar)' and type_label !~* '(tenis|tennis|recargo|inter[eé]s|inscrip|ajuste)' end)
        order by line_date,id loop
        exit when cubrir=0;
        tomado:=least(cubrir,linea.pending);
        update public.fee_ledger_lines set pending=pending-tomado,collected=collected+tomado,
          collected_at=p.paid_at,collected_at_label=to_char(p.paid_at,'DD/MM/YYYY') where id=linea.id;
        auxiliares:=auxiliares||jsonb_build_object('id',linea.id,'capital',tomado,'pending',linea.pending-tomado);
        cubrir:=cubrir-tomado;
      end loop;
      if alcance='cuota_social' then
        if fecha<>periodo.due_on then raise exception 'El vencimiento social cambió.'; end if;
        insert into public.dues_imputations(payment_id,member_id,due_on,capital,surcharge,capital_open,surcharge_open,late_base_taken,kind)
          values(p.id,socio.id,fecha,capital_aplicado,mora,disponible-capital_aplicado,greatest(0,mora_abierta-mora),least(capital_aplicado,periodo.late_base),'cobro');
        imputaciones:=imputaciones||jsonb_build_object('dueOn',fecha,'capital',capital_aplicado,'surcharge',mora,'capitalOpen',disponible-capital_aplicado,'surchargeOpen',greatest(0,mora_abierta-mora));
      end if;
      if alcance='cuota_social' or incluido then
        base_restante:=least(periodo.capital_open-capital_aplicado,greatest(0,periodo.late_base-case when alcance='cuota_social' then capital_aplicado else 0 end));
        periodos:=periodos||jsonb_build_object('fecha',periodo.due_on,'capital',capital_aplicado,'restante',periodo.capital_open-capital_aplicado,'base',periodo.late_base-base_restante,'baseRestante',base_restante);
        update public.member_dues_periods set capital_open=capital_open-capital_aplicado,late_base=base_restante
          where member_id=socio.id and due_on=periodo.due_on;
      end if;
      items:=items||jsonb_build_object('scope',alcance,'dueOn',fecha,'capital',capital_aplicado,'surcharge',mora);
      queda:=queda-capital_aplicado-mora;
      suma_mora:=suma_mora+mora;
    end loop;
    if queda<>0 then raise exception 'El saldo seleccionado de % cambió.',alcance; end if;
  end loop;
  -- recovery_tennis_cash_v1: el saldo neto puede ser negativo por crédito social, sin cancelar deuda deportiva.
  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior)
    and not (social=0 and credito=0 and descuento=0 and app_private.social_recovery_tracked(socio.meta)
      and (select coalesce(sum(e.amount),0) from public.member_dues_entries e
        where e.member_id=socio.id and e.charge_scope='abono_tenis'
          and e.source is distinct from 'payment:'||p.id::text) >= tenis-0.01) then
    raise exception 'El saldo de la ficha cambió. Revisá la imputación antes de cobrar.';
  end if;
  -- El trigger del recibo ya pudo descontar parte del total. Compensar exactamente
  -- ese movimiento antes de registrar los dos conceptos, sin tocar otros asientos.
  select -amount into ajuste from public.member_dues_entries where member_id=socio.id and source='payment:'||p.id;
  if coalesce(ajuste,0)<>0 then
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      select socio.id,ajuste,'payment_adjust','desglose:'||p.id,charge_scope from public.member_dues_entries where source='payment:'||p.id;
  end if;
  insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,-tenis,'payment','tenis:'||p.id,'abono_tenis');
  if social>0 then
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values(socio.id,-(social-suma_mora),'payment','social:'||p.id,'cuota_social');
  end if;
  if credito>0 then
    insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values(socio.id,credito,'credit_applied','credito:'||p.id,'cuota_social');
  end if;
  insert into app_private.caja_detalle_imputado values(p.id,auxiliares,periodos);
  update public.members set updated_at=now(),meta=case when social>0 then meta||jsonb_build_object('lastPaymentDate',p.paid_at) else meta end,
    next_due_date=case when social>0 and not exists(select 1 from public.member_dues_periods d where d.member_id=socio.id and d.capital_open>0)
      then greatest(next_due_date,public.mp_next_dues_date((select max((x->>'dueOn')::date) from jsonb_array_elements(items) x where x->>'scope'='cuota_social')))
      else next_due_date end where id=socio.id returning * into socio;
  update public.member_payments set meta=meta||jsonb_build_object('quota',social+tenis-suma_mora,'surcharge',suma_mora,
    'balanceRemaining',greatest(socio.outstanding_balance,0),'chargeBreakdown',jsonb_build_object('items',items,'socialAmount',social,'tennisAmount',tenis))
    where id=p.id returning * into p;
  return jsonb_build_object('payment',to_jsonb(p),'outstandingBalance',socio.outstanding_balance,'nextDueDate',socio.next_due_date,
    'imputations',imputaciones,'idempotent',false);
exception when too_many_rows then raise exception 'Hay más de un vencimiento en el mes elegido.';
end $function$


;
CREATE OR REPLACE FUNCTION public.coa_id_by_name(p_name text)
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  select id
  from public.chart_of_accounts
  where is_active
    and lower(name) = lower(btrim(p_name))
  order by level desc
  limit 1;
$function$


;
CREATE OR REPLACE FUNCTION public.pos_resolve_journal_account(p_method text, p_bank_id text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_method text := lower(nullif(btrim(coalesce(p_method, '')), ''));
  v_bank text := lower(nullif(btrim(coalesce(p_bank_id, '')), ''));
  v_name text;
begin
  if v_method in ('tarjeta', 'pos', 'pago pos', 'card') then
    v_name := 'Tarjetas a cobrar';
  elsif v_method in ('efectivo', 'a_cuenta', 'caja') then
    v_name := 'Caja General';
  elsif v_method = 'mercadopago' then
    v_name := 'Mercado Pago';
  elsif v_method in ('transferencia', 'debito') then
    if v_bank in ('mercadopago', 'mp') then
      v_name := 'Mercado Pago';
    else
      v_name := 'Banco Macro';
    end if;
  else
    raise exception 'Medio de cobro no autorizado para asiento POS: %', coalesce(p_method, '?');
  end if;

  if public.coa_id_by_name(v_name) is null then
    raise exception 'Cuenta contable autorizada inexistente en el plan: %', v_name;
  end if;
  return v_name;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.post_cuotas_journal_for_payment(p_payment_id uuid, p_entry jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing uuid;
  v_id uuid;
  v_entry public.journal_entries%rowtype;
  v_payment public.member_payments%rowtype;
  v_lines jsonb;
  v_line jsonb;
  v_order int := 0;
  v_debit numeric := 0;
  v_credit numeric := 0;
  v_account uuid;
  v_amt numeric;
begin
  if coalesce(current_setting('jockey.internal_cuotas_journal', true), '') is distinct from '1' then
    raise exception 'Operación contable reservada al cobro POS atómico.';
  end if;
  if p_payment_id is null then
    raise exception 'Falta el id del cobro para el asiento.';
  end if;

  select * into v_payment
  from public.member_payments
  where id = p_payment_id
  for share;
  if not found then
    raise exception 'El cobro % no existe; no se publica asiento.', p_payment_id;
  end if;
  if coalesce(v_payment.meta->>'status', '') in ('void', 'voided')
     or nullif(v_payment.meta->>'voidedAt', '') is not null then
    raise exception 'El cobro % está anulado; no se publica asiento.', p_payment_id;
  end if;

  select id into v_existing
  from public.journal_entries
  where source_module = 'cuotas'
    and source_id = p_payment_id
    and voided_at is null
  limit 1;
  if v_existing is not null then
    select * into v_entry from public.journal_entries where id = v_existing;
    select coalesce(jsonb_agg(to_jsonb(l) order by l.line_order), '[]'::jsonb)
      into v_lines
    from public.journal_lines l
    where l.journal_entry_id = v_existing;
    return jsonb_build_object('entry', to_jsonb(v_entry), 'lines', v_lines, 'idempotent', true);
  end if;

  insert into public.journal_entries (
    fiscal_period_id, entry_date, concept, reference, status,
    source_module, source_id, created_by
  ) values (
    coalesce(nullif(p_entry->>'fiscalPeriodId', '')::uuid,
      (select id from public.fiscal_periods where not is_closed order by starts_on desc nulls last limit 1)),
    coalesce(nullif(p_entry->>'date', '')::date, public.club_today()),
    coalesce(nullif(p_entry->>'concept', ''), nullif(p_entry->>'description', ''), 'Cobro cuota social'),
    nullif(p_entry->>'reference', ''),
    'draft',
    'cuotas',
    p_payment_id,
    coalesce(auth.uid(), v_payment.recorded_by)
  )
  returning id into v_id;

  for v_line in
    select value from jsonb_array_elements(coalesce(p_entry->'lines', '[]'::jsonb))
  loop
    v_order := v_order + 1;
    v_account := coalesce(
      nullif(v_line->>'accountId', '')::uuid,
      public.coa_id_by_name(coalesce(v_line->>'account', v_line->>'accountName', ''))
    );
    if v_account is null then
      raise exception 'Cuenta contable desconocida: %', coalesce(v_line->>'account', v_line->>'accountId', '?');
    end if;
    if coalesce(v_line->>'type', '') = 'debit' or coalesce(nullif(v_line->>'debit', '')::numeric, 0) > 0 then
      v_amt := round(coalesce(nullif(v_line->>'amount', '')::numeric, nullif(v_line->>'debit', '')::numeric, 0), 2);
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (v_id, v_account, v_order, v_amt, 0, nullif(v_line->>'memo', ''));
      v_debit := v_debit + v_amt;
    else
      v_amt := round(coalesce(nullif(v_line->>'amount', '')::numeric, nullif(v_line->>'credit', '')::numeric, 0), 2);
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (v_id, v_account, v_order, 0, v_amt, nullif(v_line->>'memo', ''));
      v_credit := v_credit + v_amt;
    end if;
  end loop;

  if v_order = 0 then
    raise exception 'Asiento sin líneas; no se publica.';
  end if;
  if abs(v_debit - v_credit) > 0.009 then
    raise exception 'Asiento desbalanceado: debe % ≠ haber %', v_debit, v_credit;
  end if;

  update public.journal_entries
  set status = 'posted',
      posted_at = now(),
      posted_by = coalesce(auth.uid(), v_payment.recorded_by)
  where id = v_id;

  select * into v_entry from public.journal_entries where id = v_id;
  select coalesce(jsonb_agg(to_jsonb(l) order by l.line_order), '[]'::jsonb)
    into v_lines
  from public.journal_lines l
  where l.journal_entry_id = v_id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    coalesce(auth.uid(), v_payment.recorded_by),
    'create',
    'journal_entries',
    v_id,
    jsonb_build_object(
      'source', 'cuotas',
      'paymentId', p_payment_id,
      'memberId', v_payment.member_id,
      'amount', v_payment.amount,
      'internal', true,
      'postedAt', now()
    )
  );

  return jsonb_build_object('entry', to_jsonb(v_entry), 'lines', v_lines, 'idempotent', false);
exception
  when unique_violation then
    select id into v_existing
    from public.journal_entries
    where source_module = 'cuotas' and source_id = p_payment_id and voided_at is null
    limit 1;
    if v_existing is null then raise; end if;
    select * into v_entry from public.journal_entries where id = v_existing;
    select coalesce(jsonb_agg(to_jsonb(l) order by l.line_order), '[]'::jsonb)
      into v_lines
    from public.journal_lines l
    where l.journal_entry_id = v_existing;
    return jsonb_build_object('entry', to_jsonb(v_entry), 'lines', v_lines, 'idempotent', true);
end;
$function$


;
CREATE OR REPLACE FUNCTION app_private.caja_asiento_conceptos(p member_payments, form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  partes jsonb;
  medio jsonb;
  lineas jsonb:='[]';
  suma numeric:=0;
  importe numeric;
  cuenta text;
  credito numeric:=coalesce((form->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((form->>'discount')::numeric,0);
  social numeric:=coalesce((form->>'socialAmount')::numeric,0);
  permiso text:=coalesce(current_setting('jockey.internal_cuotas_journal',true),'');
  asiento jsonb;
begin
  partes:=case when p.method='mixto' then form->'paymentSplits'
    else jsonb_build_array(jsonb_build_object('method',p.method,'amount',p.amount,'bankId',form->>'bankId')) end;
  if jsonb_typeof(partes) is distinct from 'array' then raise exception 'Faltan los medios de pago.'; end if;
  if exists(select 1 from jsonb_array_elements(partes) m where m->>'method' in ('tarjeta','pos')) then
    if current_setting('jockey.caja_pos_autorizado',true) is distinct from '1' then
      raise exception 'El cobro con tarjeta debe registrarse por la operación POS con cupón.'; end if;
    return null;
  end if;
  for medio in select value from jsonb_array_elements(partes) loop
    importe:=(medio->>'amount')::numeric;
    if importe is null or importe<=0 or importe<>round(importe,2) then raise exception 'Importe inválido del medio de pago.'; end if;
    cuenta:=public.pos_resolve_journal_account(medio->>'method',medio->>'bankId');
    lineas:=lineas||jsonb_build_object('account',cuenta,'type','debit','amount',importe);
    suma:=suma+importe;
  end loop;
  if suma<>p.amount then raise exception 'Los medios no coinciden con el importe recibido.'; end if;
  if credito>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',credito); end if;
  if descuento>0 then lineas:=lineas||jsonb_build_object('account','Descuentos sobre cuotas','type','debit','amount',descuento); end if;
  if social>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales','type','credit','amount',social); end if;
  lineas:=lineas||jsonb_build_object('account','Abonos de Tenis','type','credit','amount',coalesce((form->>'tennisAmount')::numeric,p.amount+coalesce((form->>'discount')::numeric,0)));
  perform set_config('jockey.internal_cuotas_journal','1',true);
  asiento:=public.post_cuotas_journal_for_payment(p.id,jsonb_build_object('lines',lineas,'date',p.paid_at,'concept',p.concept));
  perform set_config('jockey.internal_cuotas_journal',permiso,true);
  update public.member_payments set journal_entry_id=(asiento#>>'{entry,id}')::uuid where id=p.id;
  return asiento;
end $function$


;
CREATE OR REPLACE FUNCTION public.authorize_pos_card_financing(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plans jsonb;
  v_plan jsonb;
  v_plan_id text;
  v_base numeric;
  v_surcharge numeric;
  v_installments int;
  v_mode text;
  v_percent numeric;
  v_fixed numeric;
  v_financing numeric := 0;
  v_voucher numeric;
  v_receipt numeric;
  v_allow_override boolean;
  v_client jsonb;
  v_day date;
  v_valid_from date;
  v_valid_to date;
  v_active boolean;
  v_applied_percent numeric := null;
  v_applied_fixed numeric := null;
  v_declared numeric;
  v_parsed numeric;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para autorizar financiación POS.';
  end if;

  v_plans := public.payment_plans_catalog();
  v_plan_id := nullif(btrim(coalesce(p_payload->>'paymentPlanId', p_payload->>'planId', '')), '');
  if v_plan_id is null then
    raise exception 'Falta el plan POS autorizado.';
  end if;

  select value into v_plan
  from jsonb_array_elements(v_plans) as t(value)
  where lower(coalesce(value->>'id', '')) = lower(v_plan_id)
  limit 1;

  if v_plan is null then
    raise exception 'Plan POS «%» inexistente o no cargado en el catálogo.', v_plan_id;
  end if;

  v_active := coalesce((v_plan->>'active')::boolean, true);
  v_day := coalesce(nullif(left(coalesce(p_payload->>'dayISO', ''), 10), '')::date, public.club_today());
  begin
    v_valid_from := nullif(left(coalesce(v_plan->>'validFrom', ''), 10), '')::date;
    v_valid_to := nullif(left(coalesce(v_plan->>'validTo', ''), 10), '')::date;
  exception when others then
    v_valid_from := null;
    v_valid_to := null;
  end;
  if v_active is distinct from true
     or (v_valid_from is not null and v_day < v_valid_from)
     or (v_valid_to is not null and v_day > v_valid_to) then
    raise exception 'El plan POS «%» no está vigente.', coalesce(v_plan->>'label', v_plan_id);
  end if;

  v_base := round(coalesce(nullif(p_payload->>'financingBase', '')::numeric,
                           nullif(p_payload->>'socialAmount', '')::numeric, 0), 2);
  v_surcharge := round(coalesce(nullif(p_payload->>'surchargeAmount', '')::numeric, 0), 2);
  if v_base < 0 or v_surcharge < 0 then
    raise exception 'Base o mora inválidas para financiación POS.';
  end if;

  v_installments := greatest(1, coalesce(nullif(v_plan->>'installments', '')::int, 1));
  v_mode := case
    when coalesce(v_plan->>'financingMode', '') = 'club_keeps' then 'club_keeps'
    else 'issuer_keeps'
  end;
  v_allow_override := coalesce((v_plan->>'allowOperatorOverride')::boolean, false);

  v_client := case when jsonb_typeof(p_payload->'clientCardFinancing') = 'object'
    then p_payload->'clientCardFinancing' else null end;
  if v_client is not null
     and nullif(v_client->>'mode', '') is not null
     and v_client->>'mode' is distinct from v_mode then
    raise exception 'La modalidad de financiación del plan no puede cambiarse desde caja.';
  end if;

  if v_installments <= 1 then
    v_financing := 0;
  else
    if v_allow_override
       and nullif(p_payload->>'fixedAmount', '') is not null then
      v_fixed := round((p_payload->>'fixedAmount')::numeric, 2);
      if v_fixed < 0 then raise exception 'El importe fijo de financiación no puede ser negativo.'; end if;
      v_applied_fixed := v_fixed;
      v_financing := v_fixed;
    elsif v_allow_override
          and nullif(p_payload->>'percent', '') is not null then
      v_percent := round((p_payload->>'percent')::numeric, 2);
      if v_percent < 0 then raise exception 'El porcentaje de financiación no puede ser negativo.'; end if;
      if v_percent > 100 then raise exception 'El porcentaje de financiación no puede superar 100 %%.'; end if;
      v_applied_percent := v_percent;
      v_financing := round(v_base * v_percent / 100.0, 2);
    elsif nullif(v_plan->>'financingFixed', '') is not null then
      v_applied_fixed := round((v_plan->>'financingFixed')::numeric, 2);
      v_financing := greatest(0, v_applied_fixed);
    elsif nullif(v_plan->>'financingPercent', '') is not null then
      v_applied_percent := round((v_plan->>'financingPercent')::numeric, 2);
      v_financing := round(v_base * v_applied_percent / 100.0, 2);
    else
      v_financing := 0;
    end if;
  end if;

  v_voucher := round(v_base + v_financing + v_surcharge, 2);

  v_declared := nullif(p_payload->>'receiptVoucher', '')::numeric;
  if v_declared is null then
    v_declared := nullif(p_payload->>'voucherAmount', '')::numeric;
  end if;
  v_parsed := nullif(p_payload->'receiptParse'->>'amount', '')::numeric;

  if v_declared is not null and v_parsed is not null
     and abs(v_declared - v_parsed) > 0.01 then
    raise exception
      'El cupón declarado (%) no coincide con el monto del comprobante (%).',
      to_char(v_declared, 'FM999999990.00'),
      to_char(v_parsed, 'FM999999990.00');
  end if;
  if v_declared is not null and abs(v_declared - v_voucher) > 0.01 then
    raise exception
      'El cupón declarado (%) no coincide con el total calculado del plan (%). Resolvé la diferencia antes de acreditar.',
      to_char(v_declared, 'FM999999990.00'),
      to_char(v_voucher, 'FM999999990.00');
  end if;
  if v_parsed is not null and abs(v_parsed - v_voucher) > 0.01 then
    raise exception
      'El cupón del comprobante (%) no coincide con el total calculado del plan (%). Resolvé la diferencia antes de acreditar.',
      to_char(v_parsed, 'FM999999990.00'),
      to_char(v_voucher, 'FM999999990.00');
  end if;
  v_receipt := coalesce(v_parsed, v_declared);

  if v_client is not null then
    if abs(coalesce(nullif(v_client->>'financingAmount', '')::numeric, -1) - v_financing) > 0.01
       or abs(coalesce(nullif(v_client->>'voucherTotal', '')::numeric, -1) - v_voucher) > 0.01 then
      raise exception 'Los importes de financiación enviados no coinciden con el plan autorizado.';
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'mode', v_mode,
    'percent', v_applied_percent,
    'fixedAmount', v_applied_fixed,
    'baseAmount', v_base,
    'financingBase', v_base,
    'surchargeAmount', v_surcharge,
    'financingAmount', v_financing,
    'voucherTotal', v_voucher,
    'installments', v_installments,
    'planId', v_plan->>'id',
    'planLabel', v_plan->>'label',
    'cardBrand', v_plan->>'cardBrand',
    'acquirer', coalesce(v_plan->>'acquirer', v_plan->>'cardBrand'),
    'authReference', nullif(btrim(coalesce(
      p_payload->>'authReference',
      p_payload->'receiptParse'->>'reference',
      ''
    )), ''),
    'receiptVoucher', v_receipt,
    'voucherRoundingAdjustment', round(coalesce(v_receipt, v_voucher) - v_voucher, 2),
    'authorizedByServer', true,
    'authorizedAt', to_jsonb(now()),
    'paymentPlanSnapshot', jsonb_build_object(
      'id', v_plan->>'id',
      'label', v_plan->>'label',
      'cardBrand', v_plan->>'cardBrand',
      'installments', v_installments,
      'acquirer', coalesce(v_plan->>'acquirer', v_plan->>'cardBrand'),
      'financingMode', v_mode,
      'financingPercent', v_applied_percent,
      'financingFixed', v_applied_fixed
    )
  ));
end;
$function$


;
CREATE OR REPLACE FUNCTION public.assert_pos_idempotent_snapshot(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_pay jsonb := coalesce(p_payment, '{}'::jsonb);
  v_meta jsonb := case
    when jsonb_typeof(v_pay->'meta') = 'object' then v_pay->'meta'
    else '{}'::jsonb
  end;
  v_fin jsonb := case when jsonb_typeof(v_meta->'cardFinancing') = 'object'
    then v_meta->'cardFinancing' else '{}'::jsonb end;
  v_req jsonb := coalesce(p_periodos, '{}'::jsonb);
  v_method text := lower(nullif(btrim(coalesce(v_req->>'method', v_pay->>'method', '')), ''));
  v_stored_plan text;
  v_req_plan text;
  v_stored_pct numeric;
  v_req_pct numeric;
  v_stored_fin numeric;
  v_req_fin numeric;
  v_stored_mode text;
  v_req_mode text;
  v_stored_voucher numeric;
  v_req_voucher numeric;
  v_stored_ref text;
  v_req_ref text;
  v_stored_periods jsonb;
  v_req_periods jsonb;
  v_stored_splits jsonb;
  v_req_splits jsonb;
  v_s jsonb;
  v_r jsonb;
  v_i int;
  v_n int;
begin
  if abs(round(coalesce(nullif(v_pay->>'amount', '')::numeric, 0), 2) - round(p_importe, 2)) > 0.01 then
    raise exception 'Conflicto de idempotencia: el importe no coincide con el cobro original.';
  end if;
  if nullif(v_pay->>'member_id', '')::uuid is distinct from p_member_id then
    raise exception 'Conflicto de idempotencia: el socio no coincide con el cobro original.';
  end if;
  if lower(coalesce(v_pay->>'method', '')) is distinct from v_method then
    raise exception 'Conflicto de idempotencia: el medio no coincide con el cobro original.';
  end if;

  -- POS_DISCOUNT_IDEMPOTENCY_V1
  if round(coalesce(nullif(v_meta->>'discount', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'discount', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el descuento no coincide con el cobro original.';
  end if;
  if round(coalesce(nullif(v_meta->>'creditApplied', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'creditApplied', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el crédito no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'quota', '') is not null and nullif(v_meta->>'quota', '') is not null
     and abs((v_req->>'quota')::numeric - (v_meta->>'quota')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: el capital no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surcharge', '') is not null and nullif(v_meta->>'surcharge', '') is not null
     and abs((v_req->>'surcharge')::numeric - (v_meta->>'surcharge')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'financingBase', '') is not null
     and coalesce(nullif(v_fin->>'financingBase', ''), nullif(v_meta->>'financingBase', '')) is not null
     and abs((v_req->>'financingBase')::numeric -
       coalesce(nullif(v_fin->>'financingBase', '')::numeric, nullif(v_meta->>'financingBase', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la base financiable no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surchargeAmount', '') is not null
     and coalesce(nullif(v_fin->>'surchargeAmount', ''), nullif(v_meta->>'surchargeAmount', '')) is not null
     and abs((v_req->>'surchargeAmount')::numeric -
       coalesce(nullif(v_fin->>'surchargeAmount', '')::numeric, nullif(v_meta->>'surchargeAmount', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora del cupón no coincide con el cobro original.';
  end if;

  -- B18: dueOns (cobroPeriods) ≡ periodDueOns persistidos.
  v_stored_periods := public.pos_normalize_due_ons(v_meta);
  v_req_periods := public.pos_normalize_due_ons(v_req);
  if v_stored_periods is distinct from v_req_periods then
    raise exception 'Conflicto de idempotencia: los períodos no coinciden con el cobro original.';
  end if;

  if v_method in ('tarjeta', 'pos') then
    v_stored_plan := lower(coalesce(
      nullif(v_meta->>'paymentPlanId', ''),
      nullif(v_fin->>'planId', ''),
      nullif(v_meta->'paymentPlanSnapshot'->>'id', ''),
      ''
    ));
    v_req_plan := lower(coalesce(nullif(v_req->>'paymentPlanId', ''), ''));
    if v_req_plan is distinct from v_stored_plan then
      raise exception 'Conflicto de idempotencia: el plan POS no coincide con el cobro original.';
    end if;

    v_stored_pct := coalesce(
      nullif(v_fin->>'percent', '')::numeric,
      nullif(v_fin->>'appliedPercent', '')::numeric,
      nullif(v_meta->'paymentPlanSnapshot'->>'financingPercent', '')::numeric
    );
    v_req_pct := coalesce(
      nullif(v_req->>'financingPercent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'percent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'appliedPercent', '')::numeric
    );
    -- Si el cliente omite el %, igual exige igualdad con lo persistido cuando hay tasa guardada:
    -- un reintento que cambie el interés vía otro canal se detecta por plan/importe financiero.
    if v_req_pct is not null and v_stored_pct is not null
       and abs(v_req_pct - v_stored_pct) > 0.0001 then
      raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
    end if;
    if v_req_pct is null and v_stored_pct is not null
       and nullif(v_req->>'paymentPlanId', '') is not null then
      -- Reintento sin cardFinancing pero con financingPercent omitido: contrastar plan snapshot.
      if abs(coalesce(nullif(v_req->>'financingPercent', '')::numeric, v_stored_pct) - v_stored_pct) > 0.0001 then
        raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
      end if;
    end if;

    v_stored_fin := coalesce(nullif(v_fin->>'financingAmount', '')::numeric, -1);
    v_req_fin := coalesce(
      nullif(v_req->'cardFinancing'->>'financingAmount', '')::numeric,
      nullif(v_req->>'financingFixed', '')::numeric
    );
    if v_req_fin is not null and v_stored_fin >= 0
       and abs(v_req_fin - v_stored_fin) > 0.01 then
      raise exception 'Conflicto de idempotencia: la financiación no coincide con el cobro original.';
    end if;

    v_stored_mode := coalesce(nullif(v_fin->>'mode', ''), nullif(v_meta->'paymentPlanSnapshot'->>'financingMode', ''), '');
    v_req_mode := coalesce(
      nullif(v_req->'cardFinancing'->>'mode', ''),
      nullif(v_req->>'financingMode', ''),
      v_stored_mode
    );
    if v_stored_mode <> '' and v_req_mode is distinct from v_stored_mode then
      raise exception 'Conflicto de idempotencia: la modalidad POS no coincide con el cobro original.';
    end if;

    v_stored_voucher := coalesce(
      nullif(v_meta->>'voucherAmount', '')::numeric,
      nullif(v_fin->>'voucherTotal', '')::numeric,
      nullif(v_fin->>'receiptVoucher', '')::numeric
    );
    v_req_voucher := coalesce(
      nullif(v_req->>'voucherAmount', '')::numeric,
      nullif(v_req->'receiptParse'->>'amount', '')::numeric,
      nullif(v_req->'cardFinancing'->>'voucherTotal', '')::numeric
    );
    if v_req_voucher is not null and v_stored_voucher is not null
       and abs(v_req_voucher - v_stored_voucher) > 0.01 then
      raise exception 'Conflicto de idempotencia: el cupón no coincide con el cobro original.';
    end if;

    v_stored_ref := lower(coalesce(
      nullif(btrim(coalesce(v_fin->>'authReference', '')), ''),
      nullif(btrim(coalesce(v_meta->'receiptParse'->>'reference', '')), ''),
      ''
    ));
    v_req_ref := lower(coalesce(
      nullif(btrim(coalesce(v_req->'receiptParse'->>'reference', '')), ''),
      nullif(btrim(coalesce(v_req->>'authReference', '')), ''),
      ''
    ));
    if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
      raise exception 'Conflicto de idempotencia: la referencia del comprobante no coincide.';
    end if;
  end if;

  if v_method = 'mixto' then
    v_stored_splits := case
      when jsonb_typeof(v_meta->'paymentSplits') = 'array' then v_meta->'paymentSplits'
      else '[]'::jsonb
    end;
    v_req_splits := case
      when jsonb_typeof(v_req->'paymentSplits') = 'array' then v_req->'paymentSplits'
      else '[]'::jsonb
    end;
    if jsonb_array_length(v_stored_splits) is distinct from jsonb_array_length(v_req_splits) then
      raise exception 'Conflicto de idempotencia: los tramos del mixto no coinciden.';
    end if;
    v_n := coalesce(jsonb_array_length(v_stored_splits), 0);
    for v_i in 0 .. greatest(v_n - 1, 0) loop
      exit when v_n = 0;
      v_s := v_stored_splits->v_i;
      v_r := v_req_splits->v_i;
      if lower(coalesce(v_s->>'method', '')) is distinct from lower(coalesce(v_r->>'method', '')) then
        raise exception 'Conflicto de idempotencia: el medio del tramo % no coincide.', v_i + 1;
      end if;
      if abs(coalesce(nullif(v_s->>'amount', '')::numeric, 0)
            - coalesce(nullif(v_r->>'amount', '')::numeric, 0)) > 0.01 then
        raise exception 'Conflicto de idempotencia: el importe del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'capitalAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'capitalAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'capitalAmount')::numeric - (v_r->>'capitalAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'surchargeAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'surchargeAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'surchargeAmount')::numeric - (v_r->>'surchargeAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      -- Si el original tiene capital/mora y el reintento los omite → conflicto.
      if (nullif(v_s->>'capitalAmount', '') is not null or nullif(v_s->>'surchargeAmount', '') is not null)
         and (nullif(v_r->>'capitalAmount', '') is null and nullif(v_r->>'surchargeAmount', '') is null) then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if lower(coalesce(v_s->>'method', '')) in ('tarjeta', 'pos') then
        if lower(coalesce(nullif(v_s->>'paymentPlanId', ''), nullif(v_s->'cardFinancing'->>'planId', ''), ''))
           is distinct from
           lower(coalesce(nullif(v_r->>'paymentPlanId', ''), nullif(v_r->'cardFinancing'->>'planId', ''), ''))
        then
          raise exception 'Conflicto de idempotencia: el plan POS del tramo % no coincide.', v_i + 1;
        end if;
        if coalesce(nullif(v_s->'cardFinancing'->>'mode', ''), '') <> ''
           and coalesce(nullif(v_r->'cardFinancing'->>'mode', ''), v_s->'cardFinancing'->>'mode')
             is distinct from (v_s->'cardFinancing'->>'mode') then
          raise exception 'Conflicto de idempotencia: la modalidad del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_pct := coalesce(
          nullif(v_s->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_s->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        v_req_pct := coalesce(
          nullif(v_r->>'financingPercent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        if v_req_pct is not null and v_stored_pct is not null
           and abs(v_req_pct - v_stored_pct) > 0.0001 then
          raise exception 'Conflicto de idempotencia: el interés del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_fin := coalesce(nullif(v_s->'cardFinancing'->>'financingAmount', '')::numeric, -1);
        v_req_fin := nullif(v_r->'cardFinancing'->>'financingAmount', '')::numeric;
        if v_req_fin is not null and v_stored_fin >= 0
           and abs(v_req_fin - v_stored_fin) > 0.01 then
          raise exception 'Conflicto de idempotencia: la financiación del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_voucher := coalesce(
          nullif(v_s->>'voucherAmount', '')::numeric,
          nullif(v_s->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        v_req_voucher := coalesce(
          nullif(v_r->>'voucherAmount', '')::numeric,
          nullif(v_r->'receiptParse'->>'amount', '')::numeric,
          nullif(v_r->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        if v_req_voucher is not null and v_stored_voucher is not null
           and abs(v_req_voucher - v_stored_voucher) > 0.01 then
          raise exception 'Conflicto de idempotencia: el cupón del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_ref := lower(coalesce(
          nullif(btrim(coalesce(v_s->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_s->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        v_req_ref := lower(coalesce(
          nullif(btrim(coalesce(v_r->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_r->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
          raise exception 'Conflicto de idempotencia: la referencia del tramo % no coincide.', v_i + 1;
        end if;
      end if;
    end loop;
  end if;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.registrar_cobro(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_member public.members%rowtype;
  v_payment public.member_payments%rowtype;
  v_period public.member_dues_periods%rowtype;
  v_due_ons jsonb := '[]'::jsonb;
  v_months text[] := '{}';
  v_item jsonb;
  v_due text;
  v_quota numeric;
  v_surcharge numeric;
  v_old numeric;
  v_now numeric;
  v_left numeric;
  v_new numeric;
  v_cover numeric;
  v_line record;
  v_take numeric;
  v_paid date;
  v_next_due date;
  v_open_due date;
  v_method text;
  v_concept text;
  v_receipt text;
  v_meta jsonb;
  v_cash numeric;
  v_cap numeric;
  v_late numeric;
  v_surcharge_open numeric;
  v_total numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_next_surcharge numeric;
  v_capital_paid numeric := 0;
  v_surcharge_paid numeric := 0;
  v_should numeric;
  v_imputations jsonb := '[]'::jsonb;
  v_adelanto boolean := false;
  v_payable numeric := 0;
  v_open_capital numeric := 0;
  v_surcharge_due numeric := 0;
  v_advance_due date;
  v_last_due date;
  v_today date;
  v_paid_reason text;
  v_baked numeric := 0;
  v_schedule_surcharge numeric := 0;
  v_sched_due text;
  v_sched_late numeric;
  v_discount numeric := 0;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para registrar el cobro.';
  end if;
  if p_member_id is null then
    raise exception 'Falta el socio.';
  end if;
  if p_importe is null or p_importe < 0 then
    raise exception 'Importe de cobro inválido.';
  end if;
  if coalesce(btrim(p_idempotency_key), '') = '' then
    raise exception 'Falta la clave del cobro.';
  end if;
  if coalesce(p_periodos->>'waiveSurcharge', '') in ('true', 't', '1')
     or coalesce(nullif(p_periodos->>'waivedSurcharge', '')::numeric, 0) > 0 then
    raise exception 'El recargo no se perdona al cobrar.';
  end if;

  select * into v_member
  from public.members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  if jsonb_typeof(p_periodos) = 'array' then
    v_due_ons := p_periodos;
  elsif jsonb_typeof(p_periodos) = 'object' then
    v_due_ons := coalesce(p_periodos->'dueOns', p_periodos->'periods', '[]'::jsonb);
  end if;
  if jsonb_typeof(v_due_ons) <> 'array' then
    v_due_ons := '[]'::jsonb;
  end if;

  for v_item in select value from jsonb_array_elements(v_due_ons)
  loop
    v_due := left(coalesce(v_item->>'dueOn', v_item->>'date', trim(both '"' from v_item::text)), 10);
    if v_due ~ '^\d{4}-\d{2}-\d{2}$' then
      v_months := array_append(v_months, left(v_due, 7));
    end if;
  end loop;

  select * into v_payment
  from public.member_payments
  where meta->>'idempotencyKey' = p_idempotency_key
  limit 1;

  if found then
    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end if;

  -- Cuota social y tenis se cobran juntos con dos destinos contables.
  -- Otros servicios siguen en sus módulos hasta habilitar el pago agrupador.
  if jsonb_typeof(p_periodos)='object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones',
       'actividad','actividades','otros','otro') then
      raise exception 'Este servicio necesita su imputación de origen, no un cobro social.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount','')::numeric,0)>0.009
       and coalesce(nullif(p_periodos->>'tennisAmount','')::numeric,0)>0.009 then
      if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) not in
         ('all','social_tenis') then
        raise exception 'Un cobro conjunto requiere identificar ambos conceptos.';
      end if;
      if jsonb_typeof(p_periodos->'tennisPeriodDueOns') is distinct from 'array'
         or jsonb_array_length(p_periodos->'tennisPeriodDueOns')=0 then
        raise exception 'Falta desglosar los meses de tenis del cobro único.';
      end if;
      if abs(round(
        (p_periodos->>'socialAmount')::numeric
        + (p_periodos->>'tennisAmount')::numeric
        - p_importe
        - coalesce(nullif(p_periodos->>'discount','')::numeric,0)
        - coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0)
      ,2))>0.01 then
        raise exception 'El total del cobro debe coincidir con social y tenis.';
      end if;
    elsif jsonb_typeof(p_periodos->'tennisPeriodDueOns')='array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns')>0
       and lower(btrim(coalesce(p_periodos->>'chargeScope','social'))) not in
          ('abono_tenis','addon','tenis') then
      raise exception 'La cuota social y tenis requieren un desglose conjunto.';
    end if;
  end if;

  v_today := public.club_today();
  begin
    if coalesce(p_periodos->>'paidAt', '') ~ 'T' then
      v_paid := (timezone(
        'America/Argentina/Buenos_Aires',
        (p_periodos->>'paidAt')::timestamptz
      ))::date;
    else
      v_paid := nullif(left(coalesce(p_periodos->>'paidAt', ''), 10), '')::date;
    end if;
  exception when others then
    v_paid := null;
  end;
  v_paid := coalesce(v_paid, v_today);
  if v_paid > v_today then
    raise exception 'La fecha de cobro no puede ser futura.';
  end if;
  if v_paid < v_today then
    if not (
      public.user_has_role('superadmin')
      or public.user_has_role('accountant')
    ) then
      raise exception 'Solo superadmin o contador pueden antedatar el cobro.';
    end if;
    v_paid_reason := btrim(coalesce(
      p_periodos->>'paidAtReason',
      p_periodos->>'backdateReason',
      ''
    ));
    if char_length(v_paid_reason) < 8 then
      raise exception 'Falta el motivo del cobro antedatado (mínimo 8 caracteres).';
    end if;
  end if;
  v_method := nullif(btrim(coalesce(p_periodos->>'method', '')), '');
  v_concept := nullif(btrim(coalesce(p_periodos->>'concept', '')), '');
  v_receipt := nullif(btrim(coalesce(p_periodos->>'receiptNumber', '')), '');
  v_quota := nullif(p_periodos->>'quota', '')::numeric;
  v_surcharge := coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0);
  -- descuento de mostrador: monto, con detalle. No reescribe la cuota.
  v_discount := round(coalesce(nullif(p_periodos->>'discount', '')::numeric, 0), 2);
  if v_discount < 0 then
    raise exception 'El descuento no puede ser negativo.';
  end if;
  if v_discount > 0 and char_length(btrim(coalesce(p_periodos->>'discountDetail', ''))) < 3 then
    raise exception 'Falta el detalle del descuento.';
  end if;
  if nullif(p_periodos->>'nextDueDate', '') ~ '^\d{4}-\d{2}-\d{2}$' then
    v_next_due := (p_periodos->>'nextDueDate')::date;
  end if;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'idempotencyKey', p_idempotency_key,
    'periodDueOns', v_due_ons,
    'balanceBefore', nullif(p_periodos->>'balanceBefore', '')::numeric,
    'balanceRemaining', nullif(p_periodos->>'balanceRemaining', '')::numeric,
    'creditLeftover', nullif(p_periodos->>'creditLeftover', '')::numeric,
    'methodLabel', nullif(btrim(coalesce(p_periodos->>'methodLabel', '')), ''),
    'nextDueBefore', nullif(p_periodos->>'nextDueBefore', ''),
    'lastPaymentBefore', nullif(p_periodos->>'lastPaymentBefore', ''),
    'paidAt', p_periodos->>'paidAt',
    'time', p_periodos->>'time',
    'quota', v_quota,
    'surcharge', v_surcharge,
    'waiveSurcharge', p_periodos->>'waiveSurcharge',
    'waivedSurcharge', nullif(p_periodos->>'waivedSurcharge', '')::numeric,
    'creditApplied', nullif(p_periodos->>'creditApplied', '')::numeric,
    'bank', p_periodos->>'bankName',
    'bankId', p_periodos->>'bankId',
    'receiptName', p_periodos->>'receiptName',
    'receiptPath', p_periodos->>'receiptPath',
    'receiptBucket', p_periodos->>'receiptBucket',
    'receiptMime', p_periodos->>'receiptMime',
    'receiptSize', nullif(p_periodos->>'receiptSize', '')::numeric,
    'paymentPlanId', p_periodos->>'paymentPlanId',
    'paymentPlanLabel', p_periodos->>'paymentPlanLabel',
    'paymentSplits', p_periodos->'paymentSplits',
    'paidAtReason', nullif(v_paid_reason, ''),
    'paidAtServerDate', to_char(v_today, 'YYYY-MM-DD'),
    'discount', case when v_discount > 0 then v_discount else null end,
    'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(p_periodos->>'discountDetail', '')), '') else null end,
    'importSource', nullif(btrim(coalesce(p_periodos->>'importSource', '')), '')
  ));
  v_meta := coalesce(v_meta, '{}'::jsonb) || public.cobro_periodos_pos_meta(p_periodos)
    || jsonb_strip_nulls(jsonb_build_object(
      'chargeScope', nullif(p_periodos->>'chargeScope', ''),
      'socialAmount', nullif(p_periodos->>'socialAmount','')::numeric,
      'tennisAmount', nullif(p_periodos->>'tennisAmount','')::numeric,
      'addonPeriodDueOns', p_periodos->'tennisPeriodDueOns'
    ));


  if lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    v_meta:=(v_meta-'periodDueOns'-'periodAdjustments')||jsonb_build_object('addonPeriodDueOns',v_due_ons);
  end if;
  v_old := coalesce(v_member.outstanding_balance, 0);

  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,(p_periodos->>'socialAmount')::numeric);
  elsif lower(coalesce(p_periodos->>'chargeScope','')) not in ('abono_tenis','addon','tenis') then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,p_importe);
  end if;

  select coalesce(sum(capital_open), 0),
         coalesce(sum(
           case
             when v_today > due_on and due_on > date '1900-01-10'
               then public.cobro_period_surcharge_open(member_id, due_on, late_base, capital_open, v_today)
             else 0
           end
         ), 0)
    into v_open_capital, v_surcharge_due
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0;


  v_baked := 0; -- No se permite cancelar deuda a partir de una diferencia calculada por el frontend
  if v_baked < 0 then
    v_baked := 0;
  end if;
  v_schedule_surcharge := 0;
  if not exists (
    select 1 from public.member_dues_periods
    where member_id = p_member_id and capital_open > 0
  ) then
    for v_item in
      select value
      from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb))
    loop
      v_sched_due := left(coalesce(v_item->>'dueOn', ''), 10);
      v_sched_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_sched_due ~ '^\d{4}-\d{2}-\d{2}$'
         and v_sched_due::date > date '1900-01-10'
         and v_today > v_sched_due::date
         and (v_sched_late > 0 or (v_sched_due >= '2026-10-10' and coalesce((v_item->>'capital')::numeric, 0) > 0)) then
        if v_sched_late <= 0 then
          v_sched_late := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        end if;
        v_schedule_surcharge := round(
          v_schedule_surcharge + round(v_sched_late * 0.10, 2),
          2
        );
      end if;
    end loop;
  end if;

  if public.dues_method_skips_surcharge(v_method)
     or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then
    v_surcharge_due := 0;
    v_schedule_surcharge := 0;
    v_surcharge := 0;
  end if;

  v_payable := round(
    greatest(v_old, public.cobro_schedule_tariff_capital(coalesce(p_periodos->'schedule', '[]'::jsonb)), 0)
    + greatest(
      v_surcharge_due,
      v_schedule_surcharge,
      coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0)
    ),
    2
  );

  if round(p_importe, 2) > v_payable + 0.01 then
    v_adelanto := true;
  end if;

  begin
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label, receipt_number, recorded_by, meta
    ) values (
      p_member_id, round(p_importe, 2), v_paid, v_method,
      coalesce(v_concept, 'Cuota social'),
      nullif(array_to_string(v_months, ', '), ''),
      v_receipt, auth.uid(), v_meta
    )
    returning * into v_payment;
  exception
    when unique_violation then
    select * into v_payment
    from public.member_payments
    where meta->>'idempotencyKey' = p_idempotency_key
    limit 1;
    if not found then
      raise;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end;

  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 or lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    return v_meta||jsonb_build_object('journal',app_private.caja_asiento_conceptos(v_payment,p_periodos));
  end if;

  if v_old > 0 and not exists (
    select 1 from public.member_dues_periods where member_id = p_member_id
  ) then
    v_left := v_old;
    if coalesce(v_baked, 0) <= 0.01
       and coalesce(v_quota, 0) > 0
       and v_old > coalesce(v_quota, 0)
       and round(v_old - v_quota, 2) <= round(coalesce(v_surcharge, 0), 2) + 0.01
       and public.cobro_schedule_or_months(
         coalesce(p_periodos->'schedule', '[]'::jsonb),
         v_due_ons, v_quota, v_surcharge, v_today, p_importe
       ) is distinct from coalesce(p_periodos->'schedule', '[]'::jsonb) then
      v_baked := round(v_old - v_quota, 2);
    end if;
    for v_item in
      select value
      from jsonb_array_elements(public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ))
      order by value->>'dueOn'
    loop
      exit when v_left <= 0;
      v_due := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
        continue;
      end if;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_late <= 0 and v_today > v_due::date and coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then
        v_late := v_cap;
      end if;
      v_take := least(v_cap, v_left);
      if v_cap > 0 then
        v_late := round(v_late * v_take / v_cap, 2);
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due::date, v_take, v_take, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital,
          late_base = public.member_dues_periods.late_base + excluded.late_base;
      v_left := round(v_left - v_take, 2);
    end loop;
    if v_left > 0 and abs(v_left - v_baked) > 0.01 then
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, date '1900-01-10', v_left, v_left, 0)
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital;
    end if;
  end if;

  v_cash := round(p_importe + v_discount, 2);
  if v_old > 0 then
    declare
      v_declared text;
      v_open_n int;
      v_from date;
      v_open numeric;
    begin
      if jsonb_typeof(v_due_ons) = 'array' and jsonb_array_length(v_due_ons) = 1 then
        v_declared := left(coalesce(
          v_due_ons->0->>'dueOn',
          v_due_ons->0->>'date',
          trim(both '"' from (v_due_ons->0)::text)
        ), 10);
        if v_declared ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           and v_declared::date >= v_today then
          select count(*) into v_open_n
          from public.member_dues_periods
          where member_id = p_member_id and capital_open > 0;
          if v_open_n = 1 then
            select due_on, capital_open into v_from, v_open
            from public.member_dues_periods
            where member_id = p_member_id and capital_open > 0;
            if v_from < v_declared::date
               and abs(v_open - round(p_importe + v_discount, 2)) <= 0.01
               and not exists (
                 select 1 from public.member_dues_periods
                 where member_id = p_member_id and due_on = v_declared::date
               ) then
              update public.member_dues_periods
              set due_on = v_declared::date,
                  late_base = 0
              where member_id = p_member_id and due_on = v_from;
            end if;
          end if;
        end if;
      end if;
    end;

    -- cobro_filter_marked_months
    if cardinality(v_months) > 0 then
      for v_item in
        select value
        from jsonb_array_elements(public.cobro_schedule_or_months(
          coalesce(p_periodos->'schedule', '[]'::jsonb),
          v_due_ons, v_quota, v_surcharge, v_today, p_importe
        ))
        order by value->>'dueOn'
      loop
        v_due := left(coalesce(v_item->>'dueOn', ''), 10);
        if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
          continue;
        end if;
        if to_char(v_due::date, 'YYYY-MM') <> all (v_months) then
          continue;
        end if;
        v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        if v_cap <= 0 then
          continue;
        end if;
        v_late := round(coalesce((v_item->>'lateBase')::numeric, 0), 2);
        insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
        values (p_member_id, v_due::date, v_cap, v_cap, greatest(v_late, 0))
        on conflict (member_id, due_on) do update
        set capital = greatest(public.member_dues_periods.capital, excluded.capital),
            capital_open = greatest(public.member_dues_periods.capital_open, excluded.capital_open),
            late_base = greatest(public.member_dues_periods.late_base, excluded.late_base);
      end loop;
    end if;

    perform public.cobro_expand_periods_from_schedule(
      p_member_id,
      public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ),
      case when cardinality(v_months) > 0 then v_months else null end
    );

    for v_period in
      select * from public.member_dues_periods
      where member_id = p_member_id and capital_open > 0
        and (
          cardinality(v_months) = 0
          or due_on <= date '1900-01-10'
          or to_char(due_on, 'YYYY-MM') = any (v_months)
        )
      order by due_on
      for update
    loop
      exit when v_cash <= 0;
      v_surcharge_open := case
        when public.dues_method_skips_surcharge(v_method)
          or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then 0
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then public.cobro_period_surcharge_open(p_member_id, v_period.due_on, v_period.late_base, v_period.capital_open, v_today) /* Desde octubre la cuota abierta también lleva 10 */
        else 0
      end;
      if v_period.capital_open <= 0 and v_surcharge_open <= 0 then
        continue;
      end if;
      -- Primero entra la cuota. El 10 % solo si sobra plata.
      v_capital_take := least(v_cash, v_period.capital_open);
      v_surcharge_take := least(
        greatest(0, round(v_cash - v_capital_take, 2)),
        v_surcharge_open
      );
      v_take := round(v_capital_take + v_surcharge_take, 2);
      if v_take <= 0 then
        continue;
      end if;
      v_next_capital := greatest(0, round(v_period.capital_open - v_capital_take, 2));
      if v_period.capital_open > 0 then
        v_next_late := round(v_period.late_base * v_next_capital / v_period.capital_open, 2);
      else
        v_next_late := 0;
      end if;
      v_next_surcharge := case
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then round(v_next_late * 0.10, 2)
        else 0
      end;
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken
      ) values (
        v_payment.id, p_member_id, v_period.due_on,
        v_capital_take, v_surcharge_take,
        v_next_capital, v_next_surcharge,
        greatest(0, round(v_period.late_base - v_next_late, 2))
      );
      update public.member_dues_periods
      set capital_open = v_next_capital, late_base = v_next_late
      where member_id = p_member_id and due_on = v_period.due_on;
      v_capital_paid := round(v_capital_paid + v_capital_take, 2);
      v_surcharge_paid := round(v_surcharge_paid + v_surcharge_take, 2);
      v_cash := round(v_cash - v_take, 2);
    end loop;
  end if;

  v_cover := round(v_capital_paid + v_surcharge_paid, 2);
  if v_cover <= 0 then
    v_cover := round(coalesce(v_quota, 0) + coalesce(v_surcharge, 0), 2);
  end if;
  if v_cover <= 0 then
    v_cover := round(p_importe, 2);
  end if;

  if cardinality(v_months) > 0 then
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric,0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric,0) > 0.009 then
      -- Una operación, dos conceptos. El cargo social y su mora no incluyen tenis.
      -- El auxiliar social refleja capital, no la mora cobrada.
      v_cover := round(greatest(0,
        (p_periodos->>'socialAmount')::numeric - v_surcharge_paid),2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL')
          and type_label not ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
      v_cover := round((p_periodos->>'tennisAmount')::numeric,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    elsif lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
      -- Solo tenis: se aplica únicamente al auxiliar deportivo.
      v_cover := round(p_importe,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    else
      -- Compatibilidad: cobros de un solo concepto existentes mantienen su circuito.
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    end if;
  end if;

  select outstanding_balance into v_now from public.members where id = p_member_id;
  if v_old > 0 then
    v_should := round(v_old - v_capital_paid, 2);
    if v_baked > 0.01 and v_capital_paid + 0.01 >= round(v_old - v_baked, 2) then
      v_should := round(v_should - least(v_baked, greatest(v_should, 0)), 2);
    end if;
    v_should := greatest(0, v_should);
  else
    v_should := coalesce(v_now, 0);
  end if;

  if round(coalesce(v_should, 0) - coalesce(v_now, 0), 2) <> 0 then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (
      p_member_id,
      round(v_should - coalesce(v_now, 0), 2),
      'payment_adjust',
      'impute:' || p_idempotency_key
    );
  end if;


  if round(v_cash, 2) > 0.01 then
    for v_item in
      select jsonb_build_object('id', id, 'capital', capital, 'surcharge', surcharge)
      from public.dues_imputations
      where payment_id = v_payment.id
        and voided_at is null
        and due_on > date '1900-01-10'
        and due_on < v_today and not public.cobro_due_is_frozen(p_member_id, due_on)
      order by due_on
    loop
      exit when v_cash <= 0.01;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0) * 0.10, 2)
        - round(coalesce((v_item->>'surcharge')::numeric, 0), 2);
      if v_cap > 0.01 then
        v_take := least(v_cash, v_cap);
        update public.dues_imputations
        set surcharge = round(surcharge + v_take, 2)
        where id = (v_item->>'id')::uuid;
        v_surcharge_paid := round(v_surcharge_paid + v_take, 2);
        v_cash := round(v_cash - v_take, 2);
      end if;
    end loop;
  end if;

  -- Un descuento administrativo no es efectivo ni puede generar saldo a favor.
  if v_discount > 0 then
    v_cash := least(v_cash, greatest(0, round(p_importe - v_capital_paid - greatest(0, v_surcharge_paid - v_discount), 2)));
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id,
    v_payment.id,
    v_cash,
    coalesce(p_periodos->'schedule', '[]'::jsonb),
    v_paid
  );

  if round(v_cash, 2) > 0.01 then

    v_adelanto := true;
    select max(due_on) into v_last_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10';
    if v_last_due is null then
      if extract(day from v_paid) <= 10 then
        v_advance_due := (date_trunc('month', v_paid))::date + 9;
      else
        v_advance_due := (date_trunc('month', v_paid) + interval '1 month')::date + 9;
      end if;
    else
      v_advance_due := (date_trunc('month', v_last_due) + interval '1 month')::date + 9;
    end if;
    -- recovery_unallocated_v1: usar la ruta existente de crédito libre, no asignar un mes excluido.
    if v_advance_due > public.cobro_current_month_due(v_today)
       or app_private.social_recovery_period_blocked(v_member.meta,v_advance_due) then
      v_advance_due := null;
    else
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken, kind
      ) values (
        v_payment.id, p_member_id, v_advance_due,
        round(v_cash, 2), 0, 0, 0, 0, 'adelanto'
      );
    end if;
    -- Si se imputó el anticipo a un período, no registrar un segundo crédito libre.
    if v_advance_due is null then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      values (p_member_id, round(-v_cash, 2), 'adelanto', 'adelanto:' || v_payment.id::text);
    end if;
    update public.member_payments
    set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
      'adelanto', true,
      'advanceDueOn', v_advance_due
    )
    where id = v_payment.id;
    v_cash := 0;
  end if;

  select min(due_on) into v_open_due
  from public.member_dues_periods
  where member_id = p_member_id and capital_open > 0 and due_on > date '1900-01-10';

  update public.member_payments
  set period_label = coalesce(
        case when cardinality(v_months) > 0 then (
          select string_agg(to_char((m || '-01')::date, 'MM/YYYY'), ', ' order by m)
          from unnest(v_months) as m
        ) else null end,
        (
          select string_agg(
            case when i.due_on <= date '1900-01-10' then 'Saldo anterior' else to_char(i.due_on, 'MM/YYYY') end,
            ', ' order by i.due_on)
          from public.dues_imputations i
          where i.payment_id = v_payment.id and i.voided_at is null
            and coalesce(i.kind, 'cobro') is distinct from 'adelanto'
        ),
        period_label
      ),
      meta = meta || jsonb_build_object('quota', v_capital_paid, 'surcharge', v_surcharge_paid)
  where id = v_payment.id
  returning * into v_payment;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, case when v_advance_due is not null and v_advance_due <= public.cobro_current_month_due(v_today) then v_advance_due else null end, v_next_due, next_due_date)),
      overdue_since = case when coalesce(v_should, 0) <= 0 then null else overdue_since end,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', to_char(v_paid, 'YYYY-MM-DD')) || case when v_baked > 0.01 and coalesce(v_should, 0) <= 0.01 then jsonb_build_object('unpaidCapital', 0, 'unpaidSurcharges', 0, 'unpaidInterest', 0, 'unallocatedBalance', 0) else '{}'::jsonb end || case when v_open_due is null then jsonb_build_object('duesOpenPeriods', '[]'::jsonb, 'unpaidCapital', 0) else '{}'::jsonb end
  where id = p_member_id
  returning outstanding_balance into v_new;

  select coalesce(jsonb_agg(jsonb_build_object(
    'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
    'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
  ) order by i.due_on), '[]'::jsonb)
    into v_imputations
  from public.dues_imputations i
  where i.payment_id = v_payment.id and i.voided_at is null;

  return jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'outstandingBalance', v_new,
    'nextDueDate', public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, v_next_due, v_member.next_due_date)),
    'imputations', v_imputations,
    'idempotent', false
  );
end;
$function$


;
CREATE OR REPLACE FUNCTION public.registrar_cobro_pos(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text, p_journal jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_periodos jsonb := coalesce(p_periodos, '{}'::jsonb);
  v_method text;
  v_auth jsonb;
  v_cobro jsonb;
  v_payment_id uuid;
  v_payment public.member_payments%rowtype;
  v_journal jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_cash numeric;
  v_discount numeric;
  v_financing numeric := 0;
  v_mode text := 'issuer_keeps';
  v_card_account text;
  v_resolved_account text;
  v_is_pos boolean := false;
  v_split jsonb;
  v_splits jsonb;
  v_auth_splits jsonb := '[]'::jsonb;
  v_imp_capital numeric := 0;
  v_imp_surcharge numeric := 0;
  v_claimed_base numeric;
  v_claimed_surcharge numeric;
  v_split_sum numeric := 0;
  v_pos_capital numeric := 0;
  v_split_cap_sum numeric := 0;
  v_split_sur_sum numeric := 0;
  v_split_cap numeric;
  v_split_sur numeric;
  v_split_amt numeric;
  v_client_account text;
  v_existing_meta jsonb;
  -- POS_NET_DISCOUNT_V1
  v_pos_base numeric;
  v_pos_surcharge numeric;
  v_credit numeric;
  v_other_capital numeric;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para cobrar POS.';
  end if;

  v_method := lower(nullif(btrim(coalesce(v_periodos->>'method', '')), ''));
  v_is_pos := v_method in ('tarjeta', 'pos')
    or (
      v_method = 'mixto'
      and exists (
        select 1
        from jsonb_array_elements(coalesce(v_periodos->'paymentSplits', '[]'::jsonb)) s
        where lower(coalesce(s->>'method', '')) in ('tarjeta', 'pos')
      )
    );

  if not v_is_pos then
    raise exception 'registrar_cobro_pos solo admite cobros POS / mixtos con POS.';
  end if;

  if jsonb_typeof(p_journal->'lines') = 'array'
     and jsonb_array_length(p_journal->'lines') > 0 then
    raise exception 'Las líneas del asiento no se aceptan desde el cliente.';
  end if;

  v_periodos := v_periodos - 'cardFinancing' - 'paymentPlanSnapshot';

  -- B15: resolver cuenta POS simple y rechazar journalAccount arbitrario.
  if v_method in ('tarjeta', 'pos') then
    v_card_account := public.pos_resolve_journal_account(v_method, v_periodos->>'bankId');
    v_client_account := nullif(btrim(coalesce(v_periodos->>'journalAccount', '')), '');
    if v_client_account is not null
       and lower(v_client_account) is distinct from lower(v_card_account) then
      raise exception
        'La cuenta contable «%» no está autorizada para POS. Debe ser «%».',
        v_client_account, v_card_account;
    end if;
  end if;

  if v_method = 'mixto' then
    v_splits := coalesce(v_periodos->'paymentSplits', '[]'::jsonb);
    select coalesce(sum((s->>'amount')::numeric), 0)
      into v_split_sum
    from jsonb_array_elements(v_splits) s;
    if abs(round(v_split_sum, 2) - round(p_importe, 2)) > 0.01 then
      raise exception 'Los tramos del pago mixto (%) no coinciden con el cobro (%).',
        to_char(v_split_sum, 'FM999999990.00'),
        to_char(p_importe, 'FM999999990.00');
    end if;
    -- B15: validar cuentas por tramo antes de acreditar.
    for v_split in select value from jsonb_array_elements(v_splits)
    loop
      v_resolved_account := public.pos_resolve_journal_account(
        v_split->>'method',
        v_split->>'bankId'
      );
      v_client_account := nullif(btrim(coalesce(v_split->>'journalAccount', '')), '');
      if v_client_account is not null
         and lower(v_client_account) is distinct from lower(v_resolved_account) then
        raise exception
          'La cuenta «%» no está autorizada para el medio %. Debe ser «%».',
          v_client_account, v_split->>'method', v_resolved_account;
      end if;
    end loop;
  end if;

  -- 1) Cobro + imputaciones.
  perform set_config('jockey.caja_pos_autorizado','1',true);
  v_cobro := public.registrar_cobro(p_member_id, p_importe, v_periodos, p_idempotency_key);
  perform set_config('jockey.caja_pos_autorizado','0',true);
  v_payment_id := (v_cobro->'payment'->>'id')::uuid;
  if v_payment_id is null then
    raise exception 'El cobro POS no devolvió id de pago.';
  end if;

  select * into v_payment from public.member_payments where id = v_payment_id;
  v_existing_meta := coalesce(v_payment.meta, '{}'::jsonb);

  -- B17: idempotencia inmutable — no reescribir snapshot ni asiento.
  if coalesce((v_cobro->>'idempotent')::boolean, false) then
    perform public.assert_pos_idempotent_snapshot(
      to_jsonb(v_payment),
      p_importe,
      p_member_id,
      (coalesce(p_periodos, '{}'::jsonb) || coalesce(v_periodos, '{}'::jsonb))
        || jsonb_build_object('method', v_method)
    );

    select jsonb_build_object(
      'entry', to_jsonb(e),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(l) order by l.line_order)
        from public.journal_lines l where l.journal_entry_id = e.id
      ), '[]'::jsonb),
      'idempotent', true
    )
      into v_journal
    from public.journal_entries e
    where e.source_module = 'cuotas'
      and e.source_id = v_payment_id
      and e.voided_at is null
    limit 1;

    -- B18: reintento idempotente exige asiento original; sin él no hay éxito.
    if v_journal is null or nullif(v_journal->'entry'->>'id', '') is null then
      raise exception
        'Integridad POS: el cobro idempotente no tiene asiento contable original.';
    end if;

    return v_cobro || jsonb_build_object(
      'journal', v_journal,
      'cardFinancing', v_existing_meta->'cardFinancing',
      'authorized', true,
      'idempotent', true
    );
  end if;

  -- 2) Imputación bruta preservada; sólo el cupón usa capital y mora netos.
  select coalesce(sum(capital), 0), coalesce(sum(surcharge), 0)
    into v_imp_capital, v_imp_surcharge
  from public.dues_imputations
  where payment_id = v_payment_id and voided_at is null;

  -- Caja guarda tenis en su auxiliar y el desglose canónico del mismo pago.
  -- No volver a sumar tenis cuando el pago no tiene imputaciones sociales.
  v_other_capital := round(coalesce(
    nullif(v_existing_meta->'chargeBreakdown'->>'tennisAmount', '')::numeric, 0), 2);
  if v_imp_capital <= 0 and v_imp_surcharge <= 0 then
    v_imp_capital := round(coalesce(nullif(v_existing_meta->>'quota', '')::numeric, p_importe), 2);
    v_imp_surcharge := round(coalesce(nullif(v_existing_meta->>'surcharge', '')::numeric, 0), 2);
  elsif v_other_capital > 0 then
    v_imp_capital := round(v_imp_capital + v_other_capital, 2);
  end if;

  v_discount := round(coalesce(nullif(v_existing_meta->>'discount', '')::numeric, 0), 2);
  -- El circuito combinado aplica este crédito sobre el capital bruto. El cobro
  -- social ya devuelve su imputación efectiva: no descontar el crédito dos veces.
  v_credit := case when v_other_capital > 0 then
    round(coalesce(nullif(v_existing_meta->>'creditApplied', '')::numeric, 0), 2) else 0 end;
  if v_discount < 0 or v_credit < 0
     or v_discount + v_credit > v_imp_capital + v_imp_surcharge then
    raise exception 'El descuento y el crédito no pueden superar la deuda imputada.';
  end if;
  -- Un descuento cancela deuda pero no es dinero financiado por la tarjeta.
  -- Reduce primero el capital del cupón y, si lo supera, la mora del cupón.
  v_pos_base := greatest(0, round(v_imp_capital - v_discount - v_credit, 2));
  v_pos_surcharge := greatest(0, round(v_imp_surcharge
    - greatest(0, v_discount + v_credit - v_imp_capital), 2));
  if abs(round(p_importe, 2) - v_pos_base - v_pos_surcharge) > 0.01 then
    raise exception 'El importe POS debe coincidir con la deuda imputada menos el descuento y el crédito.';
  end if;

  if nullif(p_periodos->>'quota', '') is not null
     and abs(round((p_periodos->>'quota')::numeric, 2) - v_imp_capital) > 0.01 then
    raise exception 'La cuota enviada no coincide con el capital bruto imputado.';
  end if;
  if nullif(p_periodos->>'surcharge', '') is not null
     and abs(round((p_periodos->>'surcharge')::numeric, 2) - v_imp_surcharge) > 0.01 then
    raise exception 'La mora enviada no coincide con la mora bruta imputada.';
  end if;
  if nullif(p_periodos->>'financingBase', '') is not null
     and abs(round((p_periodos->>'financingBase')::numeric, 2) - v_pos_base) > 0.01 then
    raise exception 'La base financiable enviada no coincide con el capital neto después del descuento.';
  end if;
  if nullif(p_periodos->>'surchargeAmount', '') is not null
     and abs(round((p_periodos->>'surchargeAmount')::numeric, 2) - v_pos_surcharge) > 0.01 then
    raise exception 'La mora del cupón no coincide con la mora neta después del descuento.';
  end if;

  -- 3) Autorizar plan(es).
  if v_method in ('tarjeta', 'pos') then
    v_auth := public.authorize_pos_card_financing(jsonb_build_object(
      'paymentPlanId', v_periodos->>'paymentPlanId',
      'financingBase', v_pos_base,
      'surchargeAmount', v_pos_surcharge,
      'percent', v_periodos->>'financingPercent',
      'fixedAmount', v_periodos->>'financingFixed',
      'receiptVoucher', v_periodos->>'voucherAmount',
      'receiptParse', v_periodos->'receiptParse',
      'clientCardFinancing', p_periodos->'cardFinancing',
      'authReference', v_periodos->'receiptParse'->>'reference'
    ));
    v_financing := coalesce((v_auth->>'financingAmount')::numeric, 0);
    v_mode := coalesce(v_auth->>'mode', 'issuer_keeps');
    v_periodos := v_periodos || jsonb_build_object(
      'cardFinancing', v_auth,
      'voucherAmount', coalesce(v_auth->>'receiptVoucher', v_auth->>'voucherTotal'),
      'paymentPlanSnapshot', v_auth->'paymentPlanSnapshot',
      'paymentPlanLabel', coalesce(v_periodos->>'paymentPlanLabel', v_auth->>'planLabel'),
      'journalAccount', v_card_account
    );
  else
    -- B16: mixto + mora exige asignación explícita capital/mora por tramo.
    v_splits := coalesce(v_periodos->'paymentSplits', '[]'::jsonb);
    if v_pos_surcharge > 0.009 or exists (
      select 1 from jsonb_array_elements(v_splits) s
      where nullif(s->>'capitalAmount', '') is not null or nullif(s->>'surchargeAmount', '') is not null
    ) then
      for v_split in select value from jsonb_array_elements(v_splits)
      loop
        if nullif(v_split->>'capitalAmount', '') is null
           or nullif(v_split->>'surchargeAmount', '') is null then
          raise exception
            'Pago mixto con mora y POS: cada tramo debe declarar capitalAmount y surchargeAmount. No se financia mora por defecto.';
        end if;
        v_split_cap := round((v_split->>'capitalAmount')::numeric, 2);
        v_split_sur := round((v_split->>'surchargeAmount')::numeric, 2);
        v_split_amt := round(coalesce(nullif(v_split->>'amount', '')::numeric, 0), 2);
        if v_split_cap < 0 or v_split_sur < 0 or v_split_amt <= 0 then
          raise exception 'El capital y la mora de cada tramo deben ser no negativos y el importe positivo.';
        end if;
        if abs(v_split_cap + v_split_sur - v_split_amt) > 0.01 then
          raise exception
            'En el tramo %, capital (%) + mora (%) debe igualar el importe (%).',
            coalesce(v_split->>'method', '?'),
            to_char(v_split_cap, 'FM999999990.00'),
            to_char(v_split_sur, 'FM999999990.00'),
            to_char(v_split_amt, 'FM999999990.00');
        end if;
        v_split_cap_sum := v_split_cap_sum + v_split_cap;
        v_split_sur_sum := v_split_sur_sum + v_split_sur;
      end loop;
      if abs(v_split_cap_sum - v_pos_base) > 0.01
         or abs(v_split_sur_sum - v_pos_surcharge) > 0.01 then
        raise exception
          'La asignación capital/mora de los tramos no cierra con la liquidación (capital %/%, mora %/%).',
          to_char(v_split_cap_sum, 'FM999999990.00'), to_char(v_pos_base, 'FM999999990.00'),
          to_char(v_split_sur_sum, 'FM999999990.00'), to_char(v_pos_surcharge, 'FM999999990.00');
      end if;
    end if;

    for v_split in select value from jsonb_array_elements(v_splits)
    loop
      v_resolved_account := public.pos_resolve_journal_account(
        v_split->>'method',
        v_split->>'bankId'
      );
      if lower(coalesce(v_split->>'method', '')) in ('tarjeta', 'pos') then
        if v_pos_surcharge > 0.009 then
          v_pos_capital := round((v_split->>'capitalAmount')::numeric, 2);
          v_split_sur := round(coalesce(nullif(v_split->>'surchargeAmount', '')::numeric, 0), 2);
        else
          v_pos_capital := round(coalesce(nullif(v_split->>'amount', '')::numeric, 0), 2);
          v_split_sur := 0;
        end if;
        -- Interés solo sobre capital; mora del tramo entra al cupón sin financiarse.
        v_auth := public.authorize_pos_card_financing(jsonb_build_object(
          'paymentPlanId', v_split->>'paymentPlanId',
          'financingBase', v_pos_capital,
          'surchargeAmount', v_split_sur,
          'percent', v_split->>'financingPercent',
          'fixedAmount', v_split->>'financingFixed',
          'receiptVoucher', coalesce(v_split->>'voucherAmount', v_split->'receiptParse'->>'amount'),
          'receiptParse', v_split->'receiptParse',
          'clientCardFinancing', v_split->'cardFinancing'
        ));
        v_split := v_split || jsonb_build_object(
          'cardFinancing', v_auth,
          'voucherAmount', coalesce(v_auth->>'receiptVoucher', v_auth->>'voucherTotal'),
          'paymentPlanSnapshot', v_auth->'paymentPlanSnapshot',
          'journalAccount', v_resolved_account,
          'financingBase', v_pos_capital,
          'capitalAmount', coalesce(nullif(v_split->>'capitalAmount', '')::numeric, v_pos_capital),
          'surchargeAmount', v_split_sur
        );
        if coalesce((v_auth->>'mode'), '') = 'club_keeps' then
          v_financing := v_financing + coalesce((v_auth->>'financingAmount')::numeric, 0);
          v_mode := 'club_keeps';
        end if;
      else
        v_split := v_split || jsonb_build_object('journalAccount', v_resolved_account);
      end if;
      v_auth_splits := v_auth_splits || jsonb_build_array(v_split);
    end loop;
    v_periodos := v_periodos || jsonb_build_object('paymentSplits', v_auth_splits);
  end if;

  update public.member_payments
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'cardFinancing', v_periodos->'cardFinancing',
    'voucherAmount', nullif(v_periodos->>'voucherAmount', '')::numeric,
    'paymentPlanSnapshot', v_periodos->'paymentPlanSnapshot',
    'paymentPlanId', v_periodos->>'paymentPlanId',
    'paymentSplits', v_periodos->'paymentSplits',
    'journalAccount', coalesce(v_periodos->>'journalAccount', v_card_account),
    'authorizedByServer', true,
    'financingBase', v_pos_base,
    'surchargeAmount', v_pos_surcharge
  ))
  where id = v_payment_id;

  -- 4) Asiento con cuentas resueltas en servidor (B15).
  v_cash := round(p_importe, 2);
  v_discount := round(coalesce(nullif(v_periodos->>'discount', '')::numeric, 0), 2);
  if v_card_account is null then
    v_card_account := public.pos_resolve_journal_account('tarjeta', null);
  end if;

  if v_method = 'mixto' then
    v_lines := '[]'::jsonb;
    for v_split in select value from jsonb_array_elements(coalesce(v_periodos->'paymentSplits', '[]'::jsonb))
    loop
      v_resolved_account := coalesce(
        nullif(v_split->>'journalAccount', ''),
        public.pos_resolve_journal_account(v_split->>'method', v_split->>'bankId')
      );
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', v_resolved_account,
        'type', 'debit',
        'amount', round(coalesce(nullif(v_split->>'amount', '')::numeric, 0)
          + case
              when lower(coalesce(v_split->>'method', '')) in ('tarjeta', 'pos')
                   and coalesce(v_split->'cardFinancing'->>'mode', '') = 'club_keeps'
              then coalesce((v_split->'cardFinancing'->>'financingAmount')::numeric, 0)
              else 0
            end, 2)
      ));
    end loop;
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)
    ));
    if v_mode = 'club_keeps' and v_financing > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Ingresos por financiación tarjetas', 'type', 'credit', 'amount', v_financing
      ));
    end if;
  elsif v_mode = 'club_keeps' and v_financing > 0.009 then
    v_lines := jsonb_build_array(
      jsonb_build_object('account', v_card_account, 'type', 'debit', 'amount', round(v_cash + v_financing, 2))
    );
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)),
      jsonb_build_object('account', 'Ingresos por financiación tarjetas', 'type', 'credit', 'amount', v_financing)
    );
  else
    v_lines := jsonb_build_array(
      jsonb_build_object('account', v_card_account, 'type', 'debit', 'amount', v_cash)
    );
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)
    ));
  end if;

  if coalesce((v_periodos->>'tennisAmount')::numeric,0)>0 and coalesce((v_periodos->>'creditApplied')::numeric,0)>0 then
    select jsonb_agg(case when l->>'account'='Cuotas Sociales' and l->>'type'='credit'
      then jsonb_set(l,'{amount}',to_jsonb((l->>'amount')::numeric+(v_periodos->>'creditApplied')::numeric)) else l end order by i)
      into v_lines from jsonb_array_elements(v_lines) with ordinality e(l,i);
    v_lines:=v_lines||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',(v_periodos->>'creditApplied')::numeric);
  end if;
  -- Contabilización del mismo pago en dos haberes (solo una entrada bancaria).
  if coalesce(nullif(v_periodos->>'socialAmount','')::numeric,0) > 0.009
     and coalesce(nullif(v_periodos->>'tennisAmount','')::numeric,0) > 0.009 then
    if not exists (
      select 1 from jsonb_array_elements(v_lines) j
      where j->>'account'='Cuotas Sociales' and j->>'type'='credit'
        and coalesce((j->>'amount')::numeric,0) >=
            coalesce((v_periodos->>'tennisAmount')::numeric,0)
    ) then
      raise exception 'No se pudo separar el asiento de cuota social y tenis.';
    end if;
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales'
                  and j.value->>'type'='credit'
           then jsonb_set(j.value,'{amount}',
             to_jsonb(round((j.value->>'amount')::numeric -
               (v_periodos->>'tennisAmount')::numeric,2)))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account','Abonos de Tenis','type','credit',
                         'amount',round((v_periodos->>'tennisAmount')::numeric,2)));
  elsif lower(coalesce(v_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
    -- Tenis por sí solo usa el mismo ingreso y su cuenta propia.
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales' and j.value->>'type'='credit'
           then jsonb_set(j.value,'{account}',to_jsonb('Abonos de Tenis'::text))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
  end if;

  perform set_config('jockey.internal_cuotas_journal', '1', true);

  v_journal := public.post_cuotas_journal_for_payment(
    v_payment_id,
    jsonb_strip_nulls(jsonb_build_object(
      'lines', v_lines,
      'concept', coalesce(p_journal->>'concept', p_journal->>'description', v_periodos->>'concept', 'Cobro cuota social'),
      'date', coalesce(p_journal->>'date', left(coalesce(v_periodos->>'paidAt', ''), 10)),
      'fiscalPeriodId', p_journal->>'fiscalPeriodId',
      'reference', p_journal->>'reference',
      'sourceModule', 'cuotas',
      'sourceId', v_payment_id
    ))
  );

  v_cobro := v_cobro || jsonb_build_object(
    'payment', to_jsonb((select p from public.member_payments p where p.id = v_payment_id))
  );

  return v_cobro || jsonb_build_object(
    'journal', v_journal,
    'cardFinancing', v_periodos->'cardFinancing',
    'authorized', true,
    'idempotent', false
  );
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_admin_clear_rows(p_meta jsonb)
 RETURNS TABLE(clear_key text, amount numeric, due_on date, through_due date, period_due_ons text[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with raw as (
    select m.meta->'adminOperationalClear' as item
    from (select p_meta as meta) m
    where m.meta ? 'adminOperationalClear'
      and jsonb_typeof(m.meta->'adminOperationalClear') = 'object'
    union all
    select value
    from jsonb_array_elements(coalesce(p_meta->'adminOperationalClears', '[]'::jsonb)) value
    where jsonb_typeof(value) = 'object'
  ),
  parsed as (
    select
      coalesce(
        nullif(btrim(item->>'id'), ''),
        nullif(btrim(item->>'clearId'), ''),
        md5(item::text)
      ) as clear_key,
      round(coalesce(nullif(item->>'amount', '')::numeric, nullif(item->>'maxAmount', '')::numeric, 0), 2) as amount,
      nullif(left(coalesce(item->>'dueOn', item->>'due_on', ''), 10), '')::date as due_on,
      nullif(left(coalesce(item->>'throughDueOn', item->>'through', ''), 10), '')::date as through_due,
      coalesce(
        (
          select array_agg(distinct left(x, 10))
          from (
            select jsonb_array_elements_text(coalesce(item->'periodDueOns', '[]'::jsonb)) as x
          ) s
          where left(x, 10) ~ '^\d{4}-\d{2}-\d{2}$'
        ),
        '{}'::text[]
      ) as period_due_ons
    from raw
  )
  select clear_key, amount, due_on, through_due, period_due_ons
  from parsed
  where amount > 0.01
    and (due_on is not null or through_due is not null or cardinality(period_due_ons) > 0);
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_clear_covers_due(p_due date, p_clear_due date, p_through date, p_period_due_ons text[])
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select
    p_due is not null
    and p_due > date '1900-01-10'
    and (
      (p_clear_due is not null and p_clear_due = p_due)
      or (p_through is not null and p_due <= p_through)
      or (p_period_due_ons is not null and to_char(p_due, 'YYYY-MM-DD') = any (p_period_due_ons))
    );
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_due_has_payment_evidence(p_member_id uuid, p_due date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.dues_imputations i
    join public.member_payments p on p.id = i.payment_id
    where i.member_id = p_member_id
      and i.due_on = p_due
      and i.voided_at is null
      and coalesce(i.capital, 0) > 0.01
      and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled')
  )
  or exists (
    select 1
    from public.member_payments p
    where p.member_id = p_member_id
      and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled')
      and (
        p.meta->'periodDueOns' @> to_jsonb(array[to_char(p_due, 'YYYY-MM-DD')])
        or exists (
          select 1
          from jsonb_array_elements(coalesce(p.meta->'periodDueOns', '[]'::jsonb)) e
          where left(coalesce(e->>'dueOn', e->>'date', trim(both '"' from e::text)), 10)
            = to_char(p_due, 'YYYY-MM-DD')
        )
      )
  );
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_due_already_paid(p_member_id uuid, p_due date)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    public.cobro_due_has_payment_evidence(p_member_id, p_due)
    and not exists (
      select 1
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and dp.due_on = p_due
        and coalesce(dp.capital_open, 0) > 0.01
    );
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_due_uncovered_capital(p_member_id uuid, p_due date, p_clear_budget jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_open numeric := 0;
  v_meta jsonb;
  v_row record;
  v_left numeric;
  v_take numeric;
  v_rem numeric;
  v_budget jsonb := coalesce(p_clear_budget, '{}'::jsonb);
  v_found boolean := false;
begin
  if p_member_id is null or p_due is null or p_due <= date '1900-01-10' then
    return jsonb_build_object('uncovered', 0, 'budget', v_budget);
  end if;

  select coalesce(capital_open, 0)
    into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and due_on = p_due;
  v_found := found;

  if not v_found then
    return jsonb_build_object('uncovered', 0, 'budget', v_budget);
  end if;
  v_open := round(greatest(v_open, 0), 2);
  if v_open <= 0.01 then
    return jsonb_build_object('uncovered', 0, 'budget', v_budget);
  end if;

  select coalesce(meta, '{}'::jsonb) into v_meta
  from public.members
  where id = p_member_id;

  v_rem := v_open;
  for v_row in
    select *
    from public.cobro_admin_clear_rows(v_meta)
    order by clear_key
  loop
    exit when v_rem <= 0.01;
    if not public.cobro_clear_covers_due(p_due, v_row.due_on, v_row.through_due, v_row.period_due_ons) then
      continue;
    end if;
    v_left := round(coalesce(nullif(v_budget->>v_row.clear_key, '')::numeric, v_row.amount), 2);
    if v_left <= 0.01 then
      continue;
    end if;
    v_take := least(v_rem, v_left);
    v_rem := round(v_rem - v_take, 2);
    v_budget := jsonb_set(
      v_budget,
      array[v_row.clear_key],
      to_jsonb(round(v_left - v_take, 2)),
      true
    );
  end loop;

  return jsonb_build_object(
    'uncovered', round(greatest(v_rem, 0), 2),
    'budget', v_budget
  );
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_reject_settled_tennis(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_number text;
  v_count int := 0;
  v_pending numeric := 0;
  v_other numeric := 0;
  v_open numeric := 0;
  v_room numeric := 0;
  v_asked numeric := 0;
  v_tennis numeric := 0;
begin
  if p_member_id is null or p_due is null then
    return;
  end if;

  select member_number into v_number
  from public.members
  where id = p_member_id;
  if v_number is null then
    return;
  end if;

  select count(*)::int, round(coalesce(sum(pending), 0), 2)
    into v_count, v_pending
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and type_label ilike '%abono tenis%';

  if coalesce(v_count, 0) = 0 then
    return;
  end if;

  select round(coalesce(sum(pending), 0), 2)
    into v_other
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and coalesce(type_label, '') not ilike '%abono tenis%';

  select round(coalesce(capital_open, capital, 0), 2)
    into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and due_on = p_due
  limit 1;

  v_room := greatest(
    coalesce(v_other, 0),
    greatest(0, coalesce(v_open, 0) - coalesce(v_pending, 0))
  );
  v_asked := case
    when round(coalesce(p_capital, 0), 2) > 0.01 then round(p_capital, 2)
    else round(coalesce(p_importe, 0), 2)
  end;
  v_tennis := round(greatest(0, v_asked - v_room), 2);

  if coalesce(v_pending, 0) <= 0.01 and v_tennis > 0.01 then
    raise exception 'Ese abono de tenis ya está regularizado y no se puede volver a cobrar.';
  end if;

  if v_tennis > coalesce(v_pending, 0) + 0.01 then
    raise exception 'El abono de tenis pedido (%) supera el remanente (%).', v_tennis, v_pending;
  end if;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_reject_frozen_manipulation(p_member_id uuid, p_seen text[], p_periodos jsonb, p_importe numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_due text;
  v_open numeric;
  v_sched_cap numeric;
  v_sched_sur numeric;
  v_frozen numeric := 0;
  v_normal numeric := 0;
  v_any boolean := false;
begin
  if p_member_id is null or p_seen is null or cardinality(p_seen) = 0 then
    return;
  end if;
  if not exists (
    select 1 from unnest(p_seen) as due(due)
    where public.cobro_due_is_frozen(p_member_id, due::date)
  ) then
    return;
  end if;
  foreach v_due in array p_seen loop
    select round(coalesce(capital_open, 0), 2) into v_open
    from public.member_dues_periods
    where member_id = p_member_id and due_on = v_due::date;
    v_open := coalesce(v_open, 0);
    select round(coalesce(sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2)), 0), 2),
           round(coalesce(sum(round(coalesce(nullif(s.value->>'surcharge', '')::numeric, 0), 2)), 0), 2)
      into v_sched_cap, v_sched_sur
    from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
    where left(coalesce(s.value->>'dueOn', ''), 10) = v_due;
    if public.cobro_due_is_frozen(p_member_id, v_due::date) then
      v_any := true;
      if coalesce(v_sched_sur, 0) > 0.01 then
        raise exception 'El período % del acuerdo histórico no admite recargo.', v_due;
      end if;
      if coalesce(v_sched_cap, 0) > v_open + 0.01 then
        raise exception 'El capital pedido (%) supera el importe autorizado (%) del acuerdo histórico.', v_sched_cap, v_open;
      end if;
      v_frozen := round(v_frozen + case when coalesce(v_sched_cap, 0) > 0.01 then least(v_sched_cap, v_open) else v_open end, 2);
    else
      v_normal := round(v_normal + case when coalesce(v_sched_cap, 0) > 0.01 then v_sched_cap else v_open end, 2);
    end if;
  end loop;
  if v_any and v_normal <= 0.01 and coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0.01 then
    raise exception 'El acuerdo histórico no admite recargo.';
  end if;
  if v_any and p_importe is not null and round(p_importe, 2) > round(v_normal * 1.10 + v_frozen, 2) + 0.01 then
    raise exception 'El importe supera el capital autorizado. Los períodos del acuerdo histórico no llevan recargo ni actualización.';
  end if;
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_assert_due_ons_collectable(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb DEFAULT '{}'::jsonb, p_importe numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_open numeric;
  v_uncovered numeric;
  v_sched_cap numeric;
  v_clear_budget jsonb := '{}'::jsonb;
  v_unc jsonb;
  v_meta jsonb;
  v_has_open_row boolean;
  v_other_open int;
  v_sum_uncovered numeric := 0;
  v_sum_sched numeric := 0;
  v_sum_advance numeric := 0;
  v_adelanto boolean := false;
  v_clear_covers boolean;
  v_effective jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_imputed numeric;
  v_allow_unallocated boolean := false;
  v_uncovered_open int := 0;
begin

  -- reinstatement_collection_guard_v1
  if coalesce(p_periodos->>'chargeScope','cuota_social') <> 'abono_tenis' then
    perform app_private.assert_reinstatement_collection(p_member_id,p_due_ons);
  end if;
  if p_member_id is null then
    return;
  end if;

  -- Nunca confiar en concept/concepto/chargeScope del cliente para saltear controles.
  -- Solo modos explícitos de servidor (método / paymentMode / kind) habilitan cobro
  -- sin períodos cuando no hay deuda exigible abierta.
  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  v_allow_unallocated :=
    lower(coalesce(p_periodos->>'method', p_periodos->>'medio', '')) in ('a_cuenta', 'on_account')
    or lower(coalesce(p_periodos->>'paymentMode', '')) in (
      'a_cuenta', 'on_account', 'unallocated', 'unallocated_credit'
    )
    or lower(coalesce(p_periodos->>'kind', '')) in (
      'pago_a_cuenta', 'a_cuenta', 'on_account'
    );

  select coalesce(meta, '{}'::jsonb) into v_meta
  from public.members
  where id = p_member_id;

  -- Períodos efectivos: dueOns → schedule → filas abiertas con capital_open > 0.
  if jsonb_typeof(p_due_ons) = 'array' and jsonb_array_length(p_due_ons) > 0 then
    v_effective := p_due_ons;
  elsif jsonb_typeof(coalesce(p_periodos->'schedule', 'null'::jsonb)) = 'array'
        and jsonb_array_length(p_periodos->'schedule') > 0 then
    select coalesce(jsonb_agg(to_jsonb(left(coalesce(s.value->>'dueOn', ''), 10))), '[]'::jsonb)
      into v_effective
    from jsonb_array_elements(p_periodos->'schedule') s
    where length(left(coalesce(s.value->>'dueOn', ''), 10)) = 10;
  else
    select coalesce(
      jsonb_agg(to_jsonb(to_char(dp.due_on, 'YYYY-MM-DD')) order by dp.due_on),
      '[]'::jsonb
    )
      into v_effective
    from public.member_dues_periods dp
    where dp.member_id = p_member_id
      and coalesce(dp.capital_open, 0) > 0.01
      and dp.due_on > date '1900-01-10';
  end if;

  if jsonb_typeof(v_effective) is distinct from 'array'
     or jsonb_array_length(v_effective) = 0 then
    if v_adelanto then
      raise exception
        'Anticipo ambiguo: indique dueOns o schedule del período a adelantar.';
    end if;

    if round(coalesce(p_importe, 0), 2) > 0.01 then
      if not v_allow_unallocated then
        raise exception
          'Cobro ambiguo: indique dueOns o schedule. El concepto no autoriza omitir períodos.';
      end if;
      -- Pago a cuenta sin períodos: solo si no hay capital exigible abierto.
      select count(*)::int
        into v_uncovered_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and coalesce(dp.capital_open, 0) > 0.01
        and dp.due_on > date '1900-01-10'
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;
      if coalesce(v_uncovered_open, 0) > 0 then
        raise exception
          'Hay deuda exigible abierta; indique dueOns o schedule para imputar el cobro.';
      end if;
    end if;
    return;
  end if;

  for v_item in select value from jsonb_array_elements(v_effective)
  loop
    begin
      v_due_text := left(coalesce(
        v_item->>'dueOn',
        v_item->>'date',
        trim(both '"' from v_item::text)
      ), 10);
      v_due := v_due_text::date;
    exception when others then
      raise exception 'Período de cobro inválido.';
    end;

    if v_due <= date '1900-01-10' then
      continue;
    end if;
    if v_due_text = any (v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_due_text);

    select coalesce(capital_open, 0)
      into v_open
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on = v_due;
    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);
    -- recovery_collection_v1: permite deuda registrada; no un mes nuevo durante recuperación.
    if app_private.social_recovery_period_blocked(v_meta,v_due) and v_open <= 0.009
      and not exists(select 1 from public.members m cross join lateral app_private.gate_social_periods(m) g
        where m.id=p_member_id and g.due_on=v_due and g.capital>0.009) then
      raise exception 'Ese período no está habilitado para generar cuota social. Seleccioná deuda existente o pago a cuenta.';
    end if;

    -- Totalmente saldado (evidencia + sin remanente): rechazar.
    if v_open > 0.009
       and lower(coalesce(p_periodos->>'chargeScope','social')) not in ('abono_tenis','tenis','addon')
       and public.member_social_month_fully_covered(p_member_id,to_char(v_due,'YYYY-MM')) then
      raise exception 'La cuota social de ese mes ya está cubierta.';
    end if;
    if public.cobro_due_already_paid(p_member_id, v_due) then
      raise exception
        'Ese período ya está pago y no se puede volver a cobrar.';
    end if;
    perform public.cobro_reject_settled_tennis(
      p_member_id,
      v_due,
      coalesce((
        select round(coalesce(sum(coalesce(nullif(s.value->>'capital', '')::numeric, 0)), 0), 2)
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0),
      p_importe
    );

    -- Clear admin que cubre el due aunque no haya fila abierta.
    select exists (
      select 1
      from public.cobro_admin_clear_rows(v_meta) c
      where public.cobro_clear_covers_due(v_due, c.due_on, c.through_due, c.period_due_ons)
    ) into v_clear_covers;

    if v_has_open_row then
      if v_open <= 0.01 then
        raise exception
          'Ese período ya está pago o cerrado y no se puede volver a cobrar.';
      end if;

      v_unc := public.cobro_due_uncovered_capital(p_member_id, v_due, v_clear_budget);
      v_uncovered := round(coalesce((v_unc->>'uncovered')::numeric, 0), 2);
      v_clear_budget := coalesce(v_unc->'budget', v_clear_budget);
      if v_uncovered <= 0.01 then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;

      -- Capital ya imputado: el schedule no puede pedir más que remanente (ni la cuota entera).
      select round(coalesce(sum(coalesce(i.capital, 0)), 0), 2)
        into v_imputed
      from public.dues_imputations i
      join public.member_payments p on p.id = i.payment_id
      where i.member_id = p_member_id
        and i.due_on = v_due
        and i.voided_at is null
        and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled');

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);

      if v_sched_cap > v_uncovered + 0.01 then
        raise exception
          'El capital pedido (%) supera el exigible (%) del período.',
          v_sched_cap, v_uncovered;
      end if;
      -- Defensa extra: si piden capital >= (open + ya imputado) = cuota completa tras parcial → no.
      if v_imputed > 0.01
         and v_sched_cap > 0.01
         and v_sched_cap > v_open + 0.01 then
        raise exception
          'El capital pedido (%) supera el remanente abierto (%) del período.',
          v_sched_cap, v_open;
      end if;

      v_sum_uncovered := round(v_sum_uncovered + v_uncovered, 2);
      if v_sched_cap > 0.01 then
        v_sum_sched := round(v_sum_sched + v_sched_cap, 2);
      else
        v_sum_sched := round(v_sum_sched + v_uncovered, 2);
      end if;
    else
      -- Sin fila abierta: solo adelanto de mes nuevo (no clear, no pago, no sustituir).
      if v_clear_covers then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;
      if public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM')) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;

      select count(*)::int
        into v_other_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and dp.capital_open > 0.01
        and dp.due_on > date '1900-01-10'
        and dp.due_on is distinct from v_due
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);
      if date_trunc('month', v_due) > date_trunc('month', (timezone('America/Argentina/San_Juan', now()))::date) then
        if v_sched_cap <= 0.01 then
          raise exception 'Adelanto de cuota social: indique el capital del mes.';
        end if;
        v_sum_advance := round(v_sum_advance + v_sched_cap, 2);
      elsif exists (
        select 1
        from public.member_dues_periods dp
        where dp.member_id = p_member_id
          and dp.capital_open > 0.01
          and dp.due_on > date '1900-01-10'
          and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
      ) then
        if not exists (
          select 1
          from unnest(v_seen) s
          where left(s, 7) = to_char(v_due, 'YYYY-MM')
            and s is distinct from v_due_text
        ) then
          v_sum_uncovered := round(v_sum_uncovered + coalesce((
            select sum(round(dp.capital_open, 2))
            from public.member_dues_periods dp
            where dp.member_id = p_member_id
              and dp.capital_open > 0.01
              and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
          ), 0), 2);
        end if;
      elsif coalesce(v_other_open, 0) > 0 and not v_adelanto then
        raise exception
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';
      elsif coalesce(v_other_open, 0) > 0 and v_adelanto then
        raise exception
          'Hay deuda exigible abierta; no se registra adelanto de otro período.';
      end if;
    end if;
  end loop;

  perform public.cobro_reject_frozen_manipulation(p_member_id, v_seen, p_periodos, p_importe);
  -- Tope de importe: no cobrar más que el capital exigible (+10 % mora máx.).
  if (v_sum_uncovered > 0.01 or v_sum_advance > 0.01) and p_importe is not null then
    declare
      v_allowed numeric;
    begin
      v_allowed := case
        when v_sum_sched > 0.01 then least(v_sum_sched, v_sum_uncovered)
        else v_sum_uncovered
      end;
      v_allowed := round(v_allowed * 1.10, 2) + v_sum_advance;
      if round(p_importe, 2) > v_allowed + 0.01 then
        raise exception
          'El importe supera el capital exigible de los períodos solicitados.';
      end if;
    end;
  end if;
end;
$function$


;
CREATE OR REPLACE FUNCTION app_private.caja_revertir_conceptos(p_pago uuid, p_socio members, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  detalle app_private.caja_detalle_imputado;
  x jsonb;
  origen public.journal_entries;
  reverso uuid;
  ejercicio uuid;
begin
  select * into strict detalle from app_private.caja_detalle_imputado where payment_id=p_pago;
  for x in select value from jsonb_array_elements(detalle.auxiliares) loop
    update public.fee_ledger_lines set collected=collected-(x->>'capital')::numeric,pending=pending+(x->>'capital')::numeric,
      collected_at=case when collected=(x->>'capital')::numeric then null else collected_at end,
      collected_at_label=case when collected=(x->>'capital')::numeric then null else collected_at_label end
      where member_number=p_socio.member_number and id::text=x->>'id' and pending=(x->>'pending')::numeric
        and collected>=(x->>'capital')::numeric;
    if not found then raise exception 'El auxiliar cambió después del cobro. Revisá la anulación.'; end if;
  end loop;
  for x in select value from jsonb_array_elements(detalle.periodos) with ordinality e(value,i) order by i desc loop
    update public.member_dues_periods set capital_open=capital_open+(x->>'capital')::numeric,late_base=late_base+(x->>'base')::numeric
      where member_id=p_socio.id and due_on=(x->>'fecha')::date and capital_open=(x->>'restante')::numeric and late_base=(x->>'baseRestante')::numeric;
    if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
  end loop;
  insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    select member_id,-amount,'void','void-'||source,charge_scope from public.member_dues_entries
    where member_id=p_socio.id and source in ('payment:'||p_pago,'desglose:'||p_pago,'social:'||p_pago,'tenis:'||p_pago,'credito:'||p_pago);
  select * into strict origen from public.journal_entries where source_module='cuotas' and source_id=p_pago and status='posted' and voided_at is null for update;
  select id into strict ejercicio from public.fiscal_periods where not is_closed and public.club_today() between starts_on and ends_on order by starts_on desc limit 1;
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id)
    values(ejercicio,public.club_today(),left('Anulación · '||p_motivo||' · '||origen.concept,240),'draft','anulacion_cuotas',p_pago) returning id into reverso;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    select reverso,account_id,line_order,credit,debit,memo from public.journal_lines where journal_entry_id=origen.id order by line_order;
  update public.journal_entries set status='posted',posted_at=now() where id=reverso;
end $function$


;
CREATE OR REPLACE FUNCTION public.revert_dues_payment(p_payment_id uuid, p_reason text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_entry public.member_dues_entries%rowtype;
  v_balance numeric;
  v_key text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_meta jsonb;
  v_member_id uuid;
  v_member public.members%rowtype;
  v_next date;
  v_last text;
  v_open_capital numeric := 0;
  v_imp record;
  v_left numeric;
  v_take numeric;
  v_line record;
  v_month text;
  v_member_number text;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (
    public.has_capability('payments.void')
    or public.has_capability('members.write')
    or public.user_has_role('tesorero')
  ) then
    raise exception 'Sin permiso para anular el cobro.';
  end if;
  if char_length(v_reason) < 8 then
    raise exception 'Falta el motivo de la anulación (mínimo 8 caracteres).';
  end if;

  select meta, member_id into v_meta, v_member_id
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No se encontró el cobro.';
  end if;
  if coalesce(v_meta->>'status', '') = 'void' or coalesce(v_meta->>'voidedAt', '') <> '' then
    raise exception 'Ese cobro ya está anulado.';
  end if;

  select * into v_member
  from public.members
  where id = v_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio del cobro.';
  end if;

  v_member_number := coalesce(v_member.member_number::text, '');

  if exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    perform app_private.caja_revertir_conceptos(p_payment_id,v_member,v_reason);
  else
  update public.member_dues_periods p
  set capital_open = round(p.capital_open + i.capital, 2),
      late_base = round(p.late_base + i.late_base_taken, 2)
  from public.dues_imputations i
  where i.payment_id = p_payment_id
    and i.voided_at is null
    and p.member_id = i.member_id
    and p.due_on = i.due_on;

  for v_imp in
    select due_on,
           round(coalesce(capital, 0) + coalesce(surcharge, 0), 2) as cover
    from public.dues_imputations
    where payment_id = p_payment_id
      and voided_at is null
      and due_on > date '1900-01-10'
    order by due_on
  loop
    v_left := greatest(v_imp.cover, 0);
    v_month := to_char(v_imp.due_on, 'YYYY-MM');
    if v_left <= 0.009 or v_member_number = '' then
      continue;
    end if;
    for v_line in
      select id, collected, pending
      from public.fee_ledger_lines
      where member_number = v_member_number
        and collected > 0.009
        and to_char(line_date, 'YYYY-MM') = v_month
      order by line_date desc, id desc
      for update
    loop
      exit when v_left <= 0.009;
      v_take := least(v_line.collected, v_left);
      update public.fee_ledger_lines
      set collected = round(collected - v_take, 2),
          pending = round(pending + v_take, 2),
          collected_at = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at
          end,
          collected_at_label = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at_label
          end
      where id = v_line.id;
      v_left := round(v_left - v_take, 2);
    end loop;
  end loop;

  end if;
  update public.dues_imputations
  set voided_at = now()
  where payment_id = p_payment_id
    and voided_at is null;

  update public.member_payments
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
    'status', 'void',
    'voidReason', v_reason,
    'voidedAt', now(),
    'voidedBy', auth.uid()
  )
  where id = p_payment_id;

  select * into v_entry
  from public.member_dues_entries
  where source = 'payment:' || p_payment_id::text;

  if found and not exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (v_entry.member_id, round(-v_entry.amount, 2), 'void', 'void:' || p_payment_id::text)
    on conflict (source) where source <> '' do nothing;

    select meta->>'idempotencyKey' into v_key
    from public.member_payments
    where id = p_payment_id;

    if coalesce(v_key, '') <> '' and exists (
      select 1 from public.member_dues_entries
      where source = 'impute:' || v_key
    ) and not exists (
      select 1 from public.member_dues_entries
      where source = 'void-impute:' || p_payment_id::text
    ) then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      select member_id, round(-amount, 2), 'void', 'void-impute:' || p_payment_id::text
      from public.member_dues_entries
      where source = 'impute:' || v_key;
    end if;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source)
  select member_id, round(-amount, 2), 'void', 'void-adelanto:' || p_payment_id::text
  from public.member_dues_entries
  where source = 'adelanto:' || p_payment_id::text
  on conflict (source) where source <> '' do nothing;

  select outstanding_balance into v_balance
  from public.members
  where id = v_member_id;

  select coalesce(sum(capital_open), 0)
    into v_open_capital
  from public.member_dues_periods
  where member_id = v_member_id
    and capital_open > 0.009;

  begin
    if coalesce(nullif(v_meta->>'nextDueBefore', ''), '') ~ '^\d{4}-\d{2}-\d{2}$' then
      v_next := (v_meta->>'nextDueBefore')::date;
    end if;
  exception when others then
    v_next := null;
  end;

  if v_next is null then
    select min(due_on) into v_next
    from public.member_dues_periods
    where member_id = v_member_id
      and capital_open > 0.009
      and due_on > date '1900-01-10';
  end if;

  -- reinstatement_void_anchor_v1: el origen reabierto no reemplaza el mes social actual.
  if exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then
    v_next:=v_member.next_due_date;
  end if;

  v_last := nullif(btrim(coalesce(v_meta->>'lastPaymentBefore', '')), '');
  if v_last is null or v_last = '' then
    select to_char(
      (timezone('America/Argentina/Buenos_Aires', p.paid_at))::date,
      'YYYY-MM-DD'
    )
      into v_last
    from public.member_payments p
    where p.member_id = v_member_id
      and p.id <> p_payment_id
      and coalesce(p.meta->>'status', '') <> 'void'
      and coalesce(p.meta->>'voidedAt', '') = ''
    order by p.paid_at desc nulls last
    limit 1;
  end if;

  update public.members
  set next_due_date = v_next,
      overdue_since = case
        when exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then v_member.overdue_since
        when coalesce(v_balance, 0) <= 0.01 then null
        when v_next is not null and v_next < public.club_today() then v_next
        else overdue_since
      end,
      meta = (coalesce(meta, '{}'::jsonb) - 'lastPaymentDate')
        || case
          when v_last is null then '{}'::jsonb
          else jsonb_build_object('lastPaymentDate', v_last)
        end
        || jsonb_build_object(
          'unpaidCapital', round(greatest(v_open_capital, 0), 2)
        ),
      updated_at = now()
  where id = v_member_id
  returning outstanding_balance into v_balance;

  return coalesce(v_balance, 0);
end;
$function$


;
CREATE OR REPLACE FUNCTION public.cobro_apply_social_advance(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_cap numeric;
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin
  if p_member_id is null or p_payment_id is null or v_cash <= 0.009 then
    return v_cash;
  end if;

  for v_item in
    select value
    from jsonb_array_elements(v_schedule)
    order by left(coalesce(value->>'dueOn', ''), 10)
  loop
    exit when v_cash <= 0.009;
    v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
    if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
      continue;
    end if;
    if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      continue;
    end if;
    v_due := v_due_text::date;
    if date_trunc('month', v_due) <= date_trunc('month', coalesce(p_paid, current_date)) then
      continue;
    end if;
    -- recovery_advance_v1: no crear períodos; conservar efectivo restante para el circuito existente.
    if exists(select 1 from public.members m where m.id=p_member_id
      and app_private.social_recovery_period_blocked(m.meta,v_due)) then
      continue;
    end if;
    v_cap := round((v_item->>'capital')::numeric, 2);
    if v_cap <= 0.009 or v_cash + 0.01 < v_cap then
      continue;
    end if;
    if exists (
      select 1
      from public.member_dues_periods
      where member_id = p_member_id
        and due_on = v_due
        and capital_open > 0.009
    ) then
      continue;
    end if;
    if public.cobro_due_has_payment_evidence(p_member_id, v_due) then
      continue;
    end if;

    insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
    values (p_member_id, v_due, v_cap, 0, 0)
    on conflict (member_id, due_on) do update
      set capital = excluded.capital,
          capital_open = 0,
          late_base = 0
      where public.member_dues_periods.capital_open <= 0;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id, p_member_id, v_due, v_cap, 0, 0, 0, 0, 'payment'
    );

    update public.members
    set meta = jsonb_set(
      coalesce(meta, '{}'::jsonb),
      '{prepaidSocialDueOns}',
      (
        select coalesce(jsonb_agg(to_jsonb(d) order by d), '[]'::jsonb)
        from (
          select distinct left(value, 10) as d
          from jsonb_array_elements_text(coalesce(meta->'prepaidSocialDueOns', '[]'::jsonb))
          where left(value, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          union
          select v_due_text
        ) q
      ),
      true
    )
    where id = p_member_id;

    v_cash := round(v_cash - v_cap, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_cash;
end;
$function$

;
CREATE OR REPLACE FUNCTION app_private.social_month_payment_evidence(holder members, month_start date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
end $function$


;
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
$function$


;
CREATE OR REPLACE FUNCTION public.solicitar_anulacion_cobros(p_payment_ids uuid[], p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  pago public.member_payments%rowtype;
  intencion uuid;
  motivo text := btrim(p_reason);
  solicitante uuid := auth.uid();
  revisiones integer := 0;
  bloqueados integer := 0;
  saldos jsonb := '{}'::jsonb;
  recibo uuid;
begin
  if solicitante is null or (public.has_capability('payments.void') or public.has_capability('members.write')
      or public.user_has_role('tesorero')) is not true then
    raise exception 'Sin permiso para solicitar la anulación.' using errcode='42501';
  end if;
  if motivo is null or length(motivo)<8 then raise exception 'Indicá un motivo de al menos 8 caracteres.'; end if;
  if coalesce(cardinality(p_payment_ids),0)=0 or cardinality(p_payment_ids)<>(select count(distinct id) from unnest(p_payment_ids) id)
    then raise exception 'Seleccioná comprobantes válidos sin repetir.'; end if;
  for pago in select p.* from public.member_payments p where p.id=any(p_payment_ids) order by p.id for update loop
    bloqueados:=bloqueados+1;
    if pago.meta->>'status'='void' or nullif(pago.meta->>'voidedAt','') is not null then
      raise exception 'Ese cobro ya está anulado.';
    end if;
    intencion:=app_private.acreditacion_mp_del_recibo(pago);
    if intencion is not null then
      insert into public.mp_dues_void_reviews(payment_id,intent_id,member_number,provider_payment_id,amount,reason,requested_by)
        select pago.id,i.id,m.member_number,i.provider_payment_id,pago.amount,motivo,solicitante
        from public.mp_intents i join public.members m on m.id=i.member_id where i.id=intencion
        on conflict (payment_id) do nothing;
      revisiones:=revisiones+1;
    end if;
  end loop;
  if bloqueados<>cardinality(p_payment_ids) then raise exception 'No se encontró uno de los comprobantes.'; end if;
  if revisiones>0 then
    return jsonb_build_object('status','pending_review','count',revisiones);
  end if;
  foreach recibo in array p_payment_ids loop
    saldos:=saldos || jsonb_build_object(recibo::text,public.revert_dues_payment(recibo,motivo));
  end loop;
  return jsonb_build_object('status','voided','balances',saldos);
end $function$


;

create or replace function public.pos_normalize_due_ons(p_src jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v_raw jsonb;
  v_item jsonb;
  v_due text;
  v_list text[] := '{}';
begin
  if p_src is null then
    return '[]'::jsonb;
  end if;
  if jsonb_typeof(p_src) = 'array' then
    v_raw := p_src;
  elsif jsonb_typeof(p_src) = 'object' then
    v_raw := coalesce(
      case when jsonb_typeof(p_src->'dueOns') = 'array' then p_src->'dueOns' end,
      case when jsonb_typeof(p_src->'periodDueOns') = 'array' then p_src->'periodDueOns' end,
      case when jsonb_typeof(p_src->'periods') = 'array' then p_src->'periods' end,
      '[]'::jsonb
    );
  else
    return '[]'::jsonb;
  end if;

  for v_item in select value from jsonb_array_elements(v_raw)
  loop
    if jsonb_typeof(v_item) = 'string' then
      v_due := left(trim(both '"' from v_item::text), 10);
    elsif jsonb_typeof(v_item) = 'object' then
      v_due := left(coalesce(nullif(btrim(v_item->>'dueOn'), ''), nullif(btrim(v_item->>'date'), ''), ''), 10);
    else
      v_due := null;
    end if;
    if v_due ~ '^\d{4}-\d{2}-\d{2}$' and not (v_due = any (v_list)) then
      v_list := array_append(v_list, v_due);
    end if;
  end loop;

  return coalesce(
    (select jsonb_agg(to_jsonb(d) order by d) from unnest(v_list) as d),
    '[]'::jsonb
  );
end;
$$;
