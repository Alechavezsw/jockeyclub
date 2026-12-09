-- Crédito de Caja con evidencia persistida y tarifa exigible por concepto.
-- No modifica cargos históricos, crea cobros ni regulariza saldos existentes.
-- El saldo a favor no se deduce de diferencias entre libro, auxiliar y tarifa.

create or replace function app_private.caja_social_fee(l public.fee_ledger_lines)
returns boolean language sql immutable set search_path=pg_catalog,public as $fn$
  select coalesce(l.type_label,'') ~* '(cuota social|socio|amet|individual|familiar)'
    and not public.mp_is_tennis_fee(l.type_label)
    and coalesce(l.type_label,'') !~* '(recargo|inter[eé]s|inscrip|ajuste)'
    and concat_ws(' ',l.type_label,l.description,l.source)
      !~* '(saldo acumulado|saldo anterior|sin imputar|reclasific|contraajuste|sin ingreso|connect_admin_reconciliation)'
$fn$;

create or replace function app_private.caja_current_social_tariff(m public.members)
returns numeric language plpgsql stable set search_path=pg_catalog,public as $fn$
declare n integer; amount numeric;
begin
  select count(*),max((t->>'monthlyDues')::numeric) into n,amount
  from public.app_settings s cross join lateral jsonb_array_elements(s.value) t
  where s.key='member_tiers' and t->>'id'=m.tier
    and coalesce((t->>'isActive')::boolean,true);
  if n<>1 or amount is null or amount<=0 or amount<>round(amount,2) then
    raise exception 'La categoría no tiene una tarifa social vigente única. Revisá el catálogo.';
  end if;
  return amount;
end $fn$;

-- Sólo devuelve un remanente con prueba privada de la operación que lo originó.
-- La proyección editable de members.meta nunca es la fuente del importe exigible.
create or replace function app_private.caja_tariff_remainder(mid uuid, due date)
returns jsonb language sql stable set search_path=pg_catalog,public as $fn$
  select x->'tariffRemainder'
  from app_private.caja_detalle_imputado d
  join public.member_payments p on p.id=d.payment_id and p.member_id=mid
  cross join lateral jsonb_array_elements(d.periodos) x
  join public.member_dues_periods dp on dp.member_id=mid and dp.due_on=due
  where x->>'source'='caja_tarifa_vigente_v1' and (x->>'fecha')::date=due
    and coalesce(p.meta->>'status','paid') not in ('void','cancelled')
    and coalesce(p.meta->>'voidedAt','')=''
    and dp.capital=(x#>>'{after,capital}')::numeric
    and dp.capital_open=(x#>>'{after,capitalOpen}')::numeric
    and dp.late_base=(x#>>'{after,lateBase}')::numeric
    and (x#>>'{tariffRemainder,capitalOpen}')::numeric>0
    and exists(select 1 from public.dues_imputations i where i.payment_id=p.id
      and i.due_on=due and i.voided_at is null and i.capital_open=dp.capital_open)
    and (x#>>'{tariffRemainder,historicalCapitalOpen}')::numeric=(
      select coalesce(sum(greatest(f.pending,0)),0) from public.fee_ledger_lines f
      join public.members m on m.id=mid and m.member_number=f.member_number
      where app_private.caja_social_fee(f) and date_trunc('month',f.line_date)=date_trunc('month',due))
  order by p.created_at desc,p.id desc limit 1
$fn$;

create or replace function app_private.caja_social_period_quote(mid uuid, due date)
returns jsonb language plpgsql stable set search_path=pg_catalog,public as $fn$
declare m public.members; dp public.member_dues_periods; r jsonb;
  historical numeric; original numeric; collected numeric; tennis numeric; tennis_collected numeric;
  n integer; open_social numeric; late numeric; full_unpaid boolean:=false; included boolean;
begin
  select * into strict m from public.members where id=mid;
  select * into dp from public.member_dues_periods where member_id=mid and due_on=due;
  if not found or dp.capital_open<=0 then return null; end if;
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.amount),0),
    coalesce(sum(f.collected),0),count(*) into historical,original,collected,n
  from public.fee_ledger_lines f where f.member_number=m.member_number
    and date_trunc('month',f.line_date)=date_trunc('month',due) and app_private.caja_social_fee(f);
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.collected),0) into tennis,tennis_collected from public.fee_ledger_lines f
  where f.member_number=m.member_number and date_trunc('month',f.line_date)=date_trunc('month',due)
    and public.mp_is_tennis_fee(f.type_label);
  r:=app_private.caja_tariff_remainder(mid,due);
  if r is not null then
    return r||jsonb_build_object('historicalCapital',historical,'capital',(r->>'capitalOpen')::numeric,
      'tennisIncluded',(r->>'tennisCapitalOpen')::numeric>0,'repriced',false,'verifiedRemainder',true);
  end if;
  if n=0 then
    -- Un período explícito puede existir sin auxiliar importado. No reconstruir
    -- desde un saldo global ni confundir un período deportivo con uno social.
    if tennis>0 then return null; end if;
    historical:=dp.capital_open; original:=dp.capital;
  end if;
  included:=tennis>0 and dp.capital_open=historical+tennis;
  if dp.capital_open<>historical and not included then return null; end if;
  if historical<=0 then return null; end if;
  open_social:=historical; late:=least(dp.late_base,historical);
  full_unpaid:=n>0 and historical=original and collected=0
    -- Pagar tenis antes no convierte la cuota social íntegra en un parcial.
    -- El importe ya cerrado del período debe corresponder al auxiliar deportivo.
    and (dp.capital_open=dp.capital or dp.capital-dp.capital_open=tennis_collected)
    and not exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=mid and i.due_on=due and i.voided_at is null and i.capital>0.009
        and coalesce(p.meta->>'status','paid') not in ('void','cancelled'))
    and not exists(select 1 from public.cobro_admin_clear_rows(m.meta) c
      where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons))
    and not public.cobro_due_is_frozen(mid,due)
    and not exists(select 1 from public.inactive_reinstatement_periods z
      where z.member_id=mid and z.period=to_char(due,'YYYY-MM'));
  if full_unpaid then
    open_social:=app_private.caja_current_social_tariff(m);
    late:=case when dp.late_base>0 then open_social else 0 end;
  end if;
  return jsonb_build_object('dueOn',due,'capital',open_social,'lateBase',late,
    'historicalCapital',historical,'tennisCapitalOpen',case when included then tennis else 0 end,
    'tennisIncluded',included,'repriced',open_social<>historical,'verifiedRemainder',false);
end $fn$;

create or replace function app_private.caja_credit_proof(m public.members, requested numeric)
returns jsonb language plpgsql stable set search_path=pg_catalog,public as $fn$
declare explicit_credit numeric:=greatest(coalesce(nullif(m.meta->>'creditBalance','')::numeric,0),0);
  negative_credit numeric:=greatest(-m.outstanding_balance,0); explicit_used numeric;
begin
  if requested is null or requested<0 or requested<>round(requested,2)
    or requested>round(explicit_credit+negative_credit,2) then
    raise exception 'El saldo a favor aplicado ya no está disponible.';
  end if;
  explicit_used:=least(requested,explicit_credit);
  return jsonb_build_object('version',1,'explicitBefore',explicit_credit,'explicitApplied',explicit_used,
    'explicitAfter',explicit_credit-explicit_used,'negativeBefore',negative_credit,
    'negativeApplied',requested-explicit_used);
end $fn$;

create or replace function app_private.caja_collection_request(mid uuid, amount numeric, form jsonb)
returns jsonb language sql immutable set search_path=pg_catalog,public as $fn$
  select jsonb_build_object('memberId',mid,'amount',round(amount,2),'financial',
    coalesce((select jsonb_object_agg(key,value) from jsonb_each(form)
      where key=any(array['method','paidAt','dueOns','schedule','quota','surcharge','discount','discountDetail',
        'creditApplied','chargeScope','socialAmount','tennisAmount','tennisPeriodDueOns','paymentSplits',
        'bankId','paymentPlanId','financingPercent','financingFixed','financingBase','surchargeAmount',
        'voucherAmount','receiptParse','adelanto'])),'{}'::jsonb))
$fn$;

create or replace function app_private.caja_financial_state(mid uuid)
returns jsonb language sql stable set search_path=pg_catalog,public as $fn$
  select jsonb_build_object('creditBalance',greatest(coalesce(nullif(m.meta->>'creditBalance','')::numeric,0),0),
    'duesOpenPeriods',coalesce((select jsonb_agg(jsonb_build_object('dueOn',d.due_on,'capital',d.capital,
      'capitalOpen',d.capital_open,'lateBase',d.late_base) order by d.due_on)
      from public.member_dues_periods d where d.member_id=mid and d.capital_open>0.009),'[]'::jsonb),
    'unpaidCapital',(select coalesce(sum(greatest(d.capital_open,0)),0) from public.member_dues_periods d where d.member_id=mid),
    'duesTariffRemainders',coalesce((select jsonb_agg(r order by d.due_on)
      from public.member_dues_periods d cross join lateral app_private.caja_tariff_remainder(mid,d.due_on) r
      where d.member_id=mid and d.capital_open>0.009 and r is not null),'[]'::jsonb),
    'feeLedgerLines',coalesce((select jsonb_agg(to_jsonb(f) order by f.line_date,f.id)
      from public.fee_ledger_lines f where f.member_number=m.member_number),'[]'::jsonb))
  from public.members m where m.id=mid
$fn$;

create or replace function app_private.caja_refresh_financial_state(mid uuid)
returns jsonb language plpgsql set search_path=pg_catalog,public as $fn$
declare state jsonb;
begin
  state:=app_private.caja_financial_state(mid);
  update public.members set meta=coalesce(meta,'{}'::jsonb)||(state-'feeLedgerLines'),updated_at=now() where id=mid;
  return state;
end $fn$;

create or replace function app_private.caja_collection_reply(p public.member_payments, replay boolean)
returns jsonb language sql stable set search_path=pg_catalog,public as $fn$
  select jsonb_build_object('payment',to_jsonb(p),'outstandingBalance',m.outstanding_balance,
    'nextDueDate',m.next_due_date,'financialState',app_private.caja_financial_state(m.id),'idempotent',replay,
    'imputations',coalesce((select jsonb_agg(jsonb_build_object('dueOn',i.due_on,'capital',i.capital,
      'surcharge',i.surcharge,'capitalOpen',i.capital_open,'surchargeOpen',i.surcharge_open) order by i.due_on)
      from public.dues_imputations i where i.payment_id=p.id and i.voided_at is null),'[]'::jsonb),
    'journal',(select jsonb_build_object('entry',to_jsonb(e),'lines',coalesce((select jsonb_agg(to_jsonb(l)
      order by l.line_order) from public.journal_lines l where l.journal_entry_id=e.id),'[]'::jsonb),'idempotent',replay)
      from public.journal_entries e where e.source_module='cuotas' and e.source_id=p.id and e.voided_at is null limit 1))
  from public.members m where m.id=p.member_id
$fn$;

create or replace function app_private.caja_asiento_conceptos(p public.member_payments, form jsonb)
returns jsonb language plpgsql set search_path=pg_catalog,public as $fn$
declare partes jsonb; medio jsonb; lineas jsonb:='[]'; suma numeric:=0; importe numeric; cuenta text;
  credito numeric:=coalesce((p.meta->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((p.meta->>'discount')::numeric,0);
  social numeric:=coalesce((p.meta#>>'{chargeBreakdown,socialAmount}')::numeric,0);
  tenis numeric:=coalesce((p.meta#>>'{chargeBreakdown,tennisAmount}')::numeric,0);
  permiso text:=coalesce(current_setting('jockey.internal_cuotas_journal',true),''); asiento jsonb;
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
    if importe is null or importe<0 or importe<>round(importe,2)
      or (importe=0 and (p.amount<>0 or credito<=0)) then raise exception 'Importe inválido del medio de pago.'; end if;
    if importe=0 then continue; end if;
    cuenta:=public.pos_resolve_journal_account(medio->>'method',medio->>'bankId');
    lineas:=lineas||jsonb_build_object('account',cuenta,'type','debit','amount',importe); suma:=suma+importe;
  end loop;
  if suma<>p.amount or social+tenis<>suma+credito+descuento then
    raise exception 'Los medios no coinciden con el importe recibido y la deuda imputada.'; end if;
  if credito>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',credito); end if;
  if descuento>0 then lineas:=lineas||jsonb_build_object('account','Descuentos sobre cuotas','type','debit','amount',descuento); end if;
  if social>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales','type','credit','amount',social); end if;
  if tenis>0 then lineas:=lineas||jsonb_build_object('account','Abonos de Tenis','type','credit','amount',tenis); end if;
  perform set_config('jockey.internal_cuotas_journal','1',true);
  asiento:=public.post_cuotas_journal_for_payment(p.id,jsonb_build_object('lines',lineas,'date',p.paid_at,'concept',p.concept));
  perform set_config('jockey.internal_cuotas_journal',permiso,true);
  update public.member_payments set journal_entry_id=(asiento#>>'{entry,id}')::uuid where id=p.id;
  return asiento;
end $fn$;

create or replace function app_private.caja_aplicar_conceptos(p public.member_payments, form jsonb, saldo_anterior numeric)
returns jsonb language plpgsql set search_path=pg_catalog,public as $fn$
declare socio public.members; periodo public.member_dues_periods; linea record; seleccion jsonb; alcance text;
  fecha date; mes date; q jsonb; prior jsonb; before_state jsonb; after_state jsonb; x jsonb;
  capital_social numeric; pendiente_tenis numeric; disponible numeric; historico numeric;
  capital_aplicado numeric; mora numeric; mora_abierta numeric; incluido boolean;
  queda numeric; cubrir numeric; tomado numeric; historical_taken numeric; base_restante numeric;
  tenis numeric:=coalesce(nullif(form->>'tennisAmount','')::numeric,
    case when lower(coalesce(form->>'chargeScope','')) in ('abono_tenis','tenis','addon')
      then p.amount+coalesce((form->>'discount')::numeric,0) else 0 end);
  credito numeric:=coalesce((form->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((form->>'discount')::numeric,0);
  social numeric; suma_mora numeric:=0; social_capital numeric:=0; historical_social numeric:=0;
  historical_tennis numeric:=0; items jsonb:='[]'; ajuste numeric; auxiliares jsonb:='[]'; periodos jsonb:='[]';
  proof jsonb; future_credit boolean:=false; future_before jsonb; result jsonb;
begin
  select * into strict socio from public.members where id=p.member_id for update;
  social:=coalesce(nullif(form->>'socialAmount','')::numeric,p.amount+credito+descuento-tenis);
  if social<0 or tenis<0 or social+tenis<=0 or credito<0 or descuento<0
    or credito>social or (social>0 and credito+descuento>social)
    or social+tenis<>p.amount+credito+descuento then raise exception 'Desglose de Caja inválido.'; end if;
  -- registrar_cobro selló la evidencia ANTES de que el trigger del recibo moviera el libro.
  proof:=p.meta->'creditConsumption';
  if proof is null or (proof->>'explicitApplied')::numeric+(proof->>'negativeApplied')::numeric<>credito then
    raise exception 'Falta la evidencia canónica del saldo a favor.'; end if;

  -- Reutilizar únicamente el anticipo futuro existente: debe cubrir meses explícitos
  -- completos y nunca crea una obligación a partir de un saldo negativo heredado.
  future_credit:=credito>0 and tenis=0 and not exists(select 1 from public.member_dues_periods d
    where d.member_id=socio.id and to_char(d.due_on,'YYYY-MM') in
      (select left(v,7) from jsonb_array_elements_text(form->'dueOns') v));
  if future_credit then
    if not exists(select 1 from jsonb_array_elements(form->'schedule') s)
      or public.pos_normalize_due_ons(form) is distinct from (
        select jsonb_agg(to_jsonb(left(s->>'dueOn',10)) order by left(s->>'dueOn',10))
          from jsonb_array_elements(form->'schedule') s)
      or exists(select 1 from jsonb_array_elements(form->'schedule') s
        where (s->>'dueOn')::date<=date_trunc('month',public.club_today())+interval '1 month'-interval '1 day'
          or (s->>'capital')::numeric<>app_private.caja_current_social_tariff(socio)
          or coalesce((s->>'lateBase')::numeric,0)<>0)
      or (select coalesce(sum((s->>'capital')::numeric),0) from jsonb_array_elements(form->'schedule') s)<>social then
      raise exception 'El crédito requiere meses futuros completos y una tarifa vigente verificable.';
    end if;
    queda:=public.cobro_apply_social_advance(socio.id,p.id,social,form->'schedule',p.paid_at);
    if queda<>0 then raise exception 'No se pudo aplicar el crédito a los períodos solicitados.'; end if;
    for periodo in select d.* from public.member_dues_periods d join public.dues_imputations i
      on i.member_id=d.member_id and i.due_on=d.due_on where i.payment_id=p.id loop
      periodos:=periodos||jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',periodo.due_on,
        'before',null,'after',jsonb_build_object('capital',periodo.capital,'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base));
      items:=items||jsonb_build_object('scope','cuota_social','dueOn',periodo.due_on,'capital',periodo.capital,'surcharge',0,'historicalCapital',0);
    end loop;
    social_capital:=social;
  else
    if (proof->>'negativeApplied')::numeric>0 then
      raise exception 'El saldo negativo requiere un anticipo válido; no cancela por sí solo períodos históricos.';
    end if;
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
        begin
          select * into strict periodo from public.member_dues_periods where member_id=socio.id
            and due_on>=mes and due_on<mes+interval '1 month' for update;
        exception when no_data_found then
          if alcance='cuota_social' then raise exception 'No hay un período social liquidado para %.',mes; end if;
          periodo:=null;
        end;
        perform id from public.fee_ledger_lines where member_number=socio.member_number
          and line_date>=mes and line_date<mes+interval '1 month' order by id for update;
        before_state:=case when periodo.due_on is not null then jsonb_build_object('capital',periodo.capital,
          'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base) else null end;
        q:=app_private.caja_social_period_quote(socio.id,periodo.due_on);
        select coalesce(sum(greatest(pending,0)),0) into pendiente_tenis from public.fee_ledger_lines f
          where member_number=socio.member_number and line_date>=mes and line_date<mes+interval '1 month'
            and public.mp_is_tennis_fee(type_label);
        incluido:=coalesce((q->>'tennisIncluded')::boolean,false);
        if alcance='cuota_social' then
          if q is null then raise exception 'El capital del período % requiere conciliación.',mes; end if;
          if fecha<>periodo.due_on then raise exception 'El vencimiento social cambió.'; end if;
          disponible:=(q->>'capital')::numeric; historico:=(q->>'historicalCapital')::numeric;
          capital_social:=disponible;
          if (q->>'repriced')::boolean then
            update public.member_dues_periods set capital=capital+disponible-historico,
              capital_open=capital_open+disponible-historico,late_base=(q->>'lateBase')::numeric
              where member_id=socio.id and due_on=periodo.due_on returning * into periodo;
          end if;
          mora_abierta:=case when not public.dues_method_skips_surcharge(p.method) and public.club_today()>periodo.due_on
            then public.cobro_period_surcharge_open(socio.id,periodo.due_on,(q->>'lateBase')::numeric,disponible,public.club_today()) else 0 end;
        else
          disponible:=pendiente_tenis; historico:=pendiente_tenis; mora_abierta:=0;
          -- Tras imputar social dentro de esta misma operación la prueba privada
          -- aún no se insertó. El último detalle local prueba qué parte era tenis.
          if q is null and periodo.due_on is not null then
            select e into prior from jsonb_array_elements(periodos) e
              where (e->>'fecha')::date=periodo.due_on order by 1 desc limit 1;
            incluido:=coalesce((prior#>>'{tariffRemainder,tennisCapitalOpen}')::numeric,0)=pendiente_tenis and pendiente_tenis>0;
            if not incluido and periodo.capital_open not in (0,pendiente_tenis) then
              raise exception 'El capital del período % requiere conciliación.',mes; end if;
            incluido:=incluido or periodo.capital_open=pendiente_tenis;
          end if;
        end if;
        if disponible<=0 then raise exception 'El mes % ya no tiene saldo de %.',mes,alcance; end if;
        capital_aplicado:=least(disponible,queda); mora:=least(queda-capital_aplicado,mora_abierta);
        historical_taken:=case when capital_aplicado=disponible then historico else least(historico,capital_aplicado) end;
        cubrir:=historical_taken;
        for linea in select * from public.fee_ledger_lines f where member_number=socio.member_number
          and line_date>=mes and line_date<mes+interval '1 month' and pending>0
          and case when alcance='abono_tenis' then public.mp_is_tennis_fee(type_label) else app_private.caja_social_fee(f) end
          order by line_date,id loop
          exit when cubrir=0; tomado:=least(cubrir,linea.pending);
          update public.fee_ledger_lines set pending=pending-tomado,collected=collected+tomado,
            collected_at=p.paid_at,collected_at_label=to_char(p.paid_at,'DD/MM/YYYY') where id=linea.id;
          auxiliares:=auxiliares||jsonb_build_object('id',linea.id,'capital',tomado,'pending',linea.pending-tomado,
            'collectedBefore',linea.collected,'collectedAtBefore',linea.collected_at,'collectedAtLabelBefore',linea.collected_at_label);
          cubrir:=cubrir-tomado;
        end loop;
        if alcance='cuota_social' then
          social_capital:=social_capital+capital_aplicado; historical_social:=historical_social+historical_taken;
          base_restante:=round((q->>'lateBase')::numeric*(disponible-capital_aplicado)/disponible,2);
          insert into public.dues_imputations(payment_id,member_id,due_on,capital,surcharge,capital_open,surcharge_open,late_base_taken,kind)
            values(p.id,socio.id,fecha,capital_aplicado,mora,periodo.capital_open-capital_aplicado,
              case when not public.dues_method_skips_surcharge(p.method) and public.club_today()>fecha
                then public.cobro_period_surcharge_open(socio.id,fecha,base_restante,disponible-capital_aplicado,public.club_today())
                else 0 end,periodo.late_base-base_restante,'cobro');
        else
          historical_tennis:=historical_tennis+historical_taken; base_restante:=periodo.late_base;
        end if;
        if alcance='cuota_social' or incluido then
          update public.member_dues_periods set capital_open=capital_open-capital_aplicado,late_base=base_restante
            where member_id=socio.id and due_on=periodo.due_on returning * into periodo;
          prior:=case when alcance='cuota_social' then jsonb_build_object('source','caja_tarifa_vigente_v1',
            'sourcePaymentId',p.id,'dueOn',periodo.due_on,'capitalOpen',disponible-capital_aplicado,
            'historicalCapitalOpen',historico-historical_taken,'lateBase',base_restante,
            'periodCapitalOpen',periodo.capital_open,'tennisCapitalOpen',case when incluido then pendiente_tenis else 0 end)
            else coalesce(prior->'tariffRemainder',q) end;
          periodos:=periodos||jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',periodo.due_on,
            'before',before_state,'after',jsonb_build_object('capital',periodo.capital,'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base),
            'tariffRemainder',prior);
        end if;
        items:=items||jsonb_build_object('scope',alcance,'dueOn',fecha,'capital',capital_aplicado,'surcharge',mora,'historicalCapital',historical_taken);
        queda:=queda-capital_aplicado-mora; suma_mora:=suma_mora+mora;
      end loop;
      if queda<>0 then raise exception 'El saldo seleccionado de % cambió.',alcance; end if;
    end loop;
  end if;

  if nullif(form->>'quota','') is not null and (form->>'quota')::numeric<>social_capital+tenis then
    raise exception 'La cuota enviada no coincide con el capital bruto imputado.'; end if;
  if nullif(form->>'surcharge','') is not null and (form->>'surcharge')::numeric<>suma_mora then
    raise exception 'La mora enviada no coincide con la mora bruta imputada.'; end if;
  if historical_social+historical_tennis>greatest(0,saldo_anterior)
    and not (social=0 and credito=0 and descuento=0 and app_private.social_recovery_tracked(socio.meta)
      and (select coalesce(sum(e.amount),0) from public.member_dues_entries e where e.member_id=socio.id
        and e.charge_scope='abono_tenis' and e.source is distinct from 'payment:'||p.id::text)>=tenis-0.01) then
    raise exception 'El saldo de la ficha cambió. Revisá la imputación antes de cobrar.'; end if;
  select -amount into ajuste from public.member_dues_entries where member_id=socio.id and source='payment:'||p.id;
  if coalesce(ajuste,0)<>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    select socio.id,ajuste,'payment_adjust','desglose:'||p.id,charge_scope from public.member_dues_entries where source='payment:'||p.id; end if;
  if historical_tennis>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,-historical_tennis,'payment','tenis:'||p.id,'abono_tenis'); end if;
  if historical_social>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,-historical_social,'payment','social:'||p.id,'cuota_social'); end if;
  if (proof->>'negativeApplied')::numeric>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,(proof->>'negativeApplied')::numeric,'credit_applied','credito:'||p.id,'cuota_social'); end if;
  -- El mes futuro no estaba cargado al libro. El efectivo se imputa al mes y al
  -- asiento; no se transforma además en un segundo saldo a favor en el libro.

  -- Consolidar una sola foto antes/después por mes. La imputación muestra el
  -- remanente TOTAL real; la proyección distingue social del tenis aún abierto.
  select coalesce(jsonb_agg(z order by z->>'fecha'),'[]') into periodos from (
    select jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',a.due,
      'before',(array_agg(e->'before' order by ord))[1],
      'after',jsonb_build_object('capital',d.capital,'capitalOpen',d.capital_open,'lateBase',d.late_base),
      'tariffRemainder',(array_agg(e->'tariffRemainder' order by ord) filter(where e->'tariffRemainder' is not null
        and e->'tariffRemainder'<>'null'))[1]) z
    from jsonb_array_elements(periodos) with ordinality t(e,ord)
    cross join lateral (select (e->>'fecha')::date due) a
    join public.member_dues_periods d on d.member_id=socio.id and d.due_on=a.due
    group by a.due,d.capital,d.capital_open,d.late_base
  ) consolidated;
  result:='[]';
  for x in select value from jsonb_array_elements(periodos) loop
    prior:=x->'tariffRemainder';
    if prior is not null and prior<>'null' then
      select coalesce(sum(greatest(pending,0)),0) into pendiente_tenis from public.fee_ledger_lines f
        where f.member_number=socio.member_number and date_trunc('month',f.line_date)=date_trunc('month',(x->>'fecha')::date)
          and public.mp_is_tennis_fee(f.type_label);
      pendiente_tenis:=least(pendiente_tenis,(x#>>'{after,capitalOpen}')::numeric-(prior->>'capitalOpen')::numeric);
      prior:=prior||jsonb_build_object('source','caja_tarifa_vigente_v1','sourcePaymentId',p.id,
        'periodCapitalOpen',(x#>>'{after,capitalOpen}')::numeric,'tennisCapitalOpen',greatest(pendiente_tenis,0));
      x:=jsonb_set(x,'{tariffRemainder}',prior);
      if (prior->>'capitalOpen')::numeric>0 then
        -- Un pago deportivo puede reducir el período compartido. Documentar su
        -- nuevo resto sin imputar capital ni mora social ni marcar esa cuota paga.
        insert into public.dues_imputations(payment_id,member_id,due_on,capital,surcharge,capital_open,surcharge_open,late_base_taken,kind)
          values(p.id,socio.id,(x->>'fecha')::date,0,0,(x#>>'{after,capitalOpen}')::numeric,0,0,'caja_snapshot')
          on conflict(payment_id,due_on) do nothing;
      end if;
    end if;
    update public.dues_imputations set capital_open=(x#>>'{after,capitalOpen}')::numeric
      where payment_id=p.id and due_on=(x->>'fecha')::date;
    result:=result||x;
  end loop;
  insert into app_private.caja_detalle_imputado(payment_id,auxiliares,periodos) values(p.id,auxiliares,result);
  update public.members set meta=meta||jsonb_build_object('creditBalance',(proof->>'explicitAfter')::numeric)
      ||case when social>0 then jsonb_build_object('lastPaymentDate',p.paid_at) else '{}'::jsonb end,
    next_due_date=case when social>0 and not exists(select 1 from public.member_dues_periods d where d.member_id=socio.id and d.capital_open>0)
      then greatest(next_due_date,public.mp_next_dues_date((select max((i->>'dueOn')::date) from jsonb_array_elements(items) i
        where i->>'scope'='cuota_social'))) else next_due_date end,updated_at=now()
    where id=socio.id returning * into socio;
  update public.member_payments set meta=meta||jsonb_build_object('quota',social_capital+tenis,'surcharge',suma_mora,
    'balanceRemaining',socio.outstanding_balance,'chargeBreakdown',jsonb_build_object('items',items,'socialAmount',social,'tennisAmount',tenis))
    where id=p.id returning * into p;
  perform app_private.caja_refresh_financial_state(socio.id);
  return app_private.caja_collection_reply(p,false);
exception when too_many_rows then raise exception 'Hay más de un vencimiento en el mes elegido.';
end $fn$;

create or replace function app_private.caja_use_canonical_path(mid uuid, form jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,public as $fn$
declare d text; q jsonb;
begin
  if coalesce((form->>'creditApplied')::numeric,0)>0
    or coalesce((form->>'tennisAmount')::numeric,0)>0
    or lower(coalesce(form->>'chargeScope','')) in ('abono_tenis','addon','tenis') then return true; end if;
  for d in select value from jsonb_array_elements_text(coalesce(form->'dueOns','[]')) loop
    q:=app_private.caja_social_period_quote(mid,d::date);
    if coalesce((q->>'repriced')::boolean,false) or coalesce((q->>'verifiedRemainder')::boolean,false) then return true; end if;
  end loop;
  return false;
end $fn$;

create or replace function app_private.caja_prior_due_payment_evidence(mid uuid,due date,current_payment uuid)
returns boolean language sql stable set search_path=pg_catalog,public as $fn$
  select exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
    where i.member_id=mid and i.due_on=due and i.voided_at is null and coalesce(i.capital,0)>0.01
      and p.id<>current_payment and coalesce(p.meta->>'status','paid') not in ('void','cancelled'))
  or exists(select 1 from public.member_payments p where p.member_id=mid and p.id<>current_payment
    and coalesce(p.meta->>'status','paid') not in ('void','cancelled')
    and (p.meta->'periodDueOns' @> to_jsonb(array[to_char(due,'YYYY-MM-DD')]) or exists(
      select 1 from jsonb_array_elements(coalesce(p.meta->'periodDueOns','[]')) e
      where left(coalesce(e->>'dueOn',e->>'date',trim(both '"' from e::text)),10)=to_char(due,'YYYY-MM-DD'))))
$fn$;

-- Parche acotado sobre la RPC instalada: conservar los controles y las rutas
-- de recuperación/convenios/otros alcances que ya están en producción.
do $patch$
declare body text; old text; replacement text;
begin
  body:=pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure);
  if position('CAJA_CREDITO_TARIFA_V1' in body)>0 then raise exception 'El parche de Caja ya estaba aplicado.'; end if;
  old:='  v_discount numeric := 0;';
  if position(old in body)=0 then raise exception 'Cambió la declaración de registrar_cobro.'; end if;
  body:=replace(body,old,old||E'\n  -- CAJA_CREDITO_TARIFA_V1\n  v_credit numeric;\n  v_credit_proof jsonb;\n  v_canonical boolean;');
  old:=E'  if found then\n    select coalesce(jsonb_agg(jsonb_build_object(';
  replacement:=$r$  if found then
    if v_payment.member_id is distinct from p_member_id or v_payment.amount<>round(p_importe,2)
      or coalesce(v_payment.meta->>'status','paid') in ('void','cancelled')
      or coalesce(v_payment.meta->>'voidedAt','')<>'' then
      raise exception 'La clave del cobro ya corresponde a otra operación o a un cobro anulado.';
    end if;
    if v_payment.meta ? 'collectionRequest' then
      if v_payment.meta->'collectionRequest' is distinct from app_private.caja_collection_request(p_member_id,p_importe,p_periodos) then
        raise exception 'El reintento cambió los datos financieros del cobro.';
      end if;
      return app_private.caja_collection_reply(v_payment,true);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object($r$;
  if position(old in body)=0 then raise exception 'Cambió la idempotencia de registrar_cobro.'; end if;
  body:=replace(body,old,replacement);
  old:=E'  v_old := coalesce(v_member.outstanding_balance, 0);';
  replacement:=old||$r$
  v_credit:=coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0);
  v_credit_proof:=app_private.caja_credit_proof(v_member,v_credit);
  v_canonical:=app_private.caja_use_canonical_path(p_member_id,p_periodos);
  if v_canonical then
    v_meta:=v_meta||jsonb_build_object('creditConsumption',v_credit_proof,
      'collectionRequest',app_private.caja_collection_request(p_member_id,p_importe,p_periodos));
  end if;
$r$;
  if position(old in body)=0 then raise exception 'Cambió la captura de saldo de registrar_cobro.'; end if;
  body:=replace(body,old,replacement);
  old:=$a$  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 or lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    return v_meta||jsonb_build_object('journal',app_private.caja_asiento_conceptos(v_payment,p_periodos));
  end if;$a$;
  replacement:=$r$  if v_canonical then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    select * into strict v_payment from public.member_payments where id=v_payment.id;
    perform app_private.caja_asiento_conceptos(v_payment,p_periodos);
    select * into strict v_payment from public.member_payments where id=v_payment.id;
    return app_private.caja_collection_reply(v_payment,false);
  end if;$r$;
  if position(old in body)=0 then raise exception 'Cambió la ruta de conceptos de registrar_cobro.'; end if;
  body:=replace(body,old,replacement);
  -- La clave es global. La excepción puede venir de otro miembro que terminó
  -- mientras esperábamos el índice único: nunca devolver su cobro como propio.
  old:=E'    if not found then\n      raise;\n    end if;';
  replacement:=old||$r$
    if v_payment.member_id is distinct from p_member_id or v_payment.amount<>round(p_importe,2)
      or (v_payment.meta ? 'collectionRequest' and v_payment.meta->'collectionRequest'
        is distinct from app_private.caja_collection_request(p_member_id,p_importe,p_periodos)) then
      raise exception 'La clave del cobro ya corresponde a otra operación.';
    end if;
    if v_payment.meta ? 'collectionRequest' then return app_private.caja_collection_reply(v_payment,true); end if;
$r$;
  if position(old in body)=0 then raise exception 'Cambió la colisión de clave de registrar_cobro.'; end if;
  execute replace(body,old,replacement);

  body:=pg_get_functiondef('public.cobro_assert_due_ons_collectable(uuid,jsonb,jsonb,numeric)'::regprocedure);
  old:=E'      v_clear_budget := coalesce(v_unc->\'budget\', v_clear_budget);';
  replacement:=old||$r$
      -- CAJA_CREDITO_TARIFA_V1: un mes completo documentado puede cotizar a
      -- tarifa actual. Los clears, meses pagados y parciales siguen protegidos.
      declare quote jsonb;
      begin
        quote:=app_private.caja_social_period_quote(p_member_id,v_due);
        if coalesce((quote->>'repriced')::boolean,false) and v_uncovered=v_open then
          v_uncovered:=(quote->>'capital')::numeric+coalesce((quote->>'tennisCapitalOpen')::numeric,0);
        end if;
      end;
$r$;
  if position(old in body)=0 then raise exception 'Cambió el control de capital exigible.'; end if;
  execute replace(body,old,replacement);

  body:=pg_get_functiondef('public.cobro_reject_settled_tennis(uuid,date,numeric,numeric)'::regprocedure);
  old:='  v_asked := case';
  replacement:=$r$  -- La diferencia de tarifa social no es un segundo abono de tenis.
  -- Sólo ampliar el cupo social si la cotización tiene evidencia mensual privada.
  declare quote jsonb;
  begin
    quote:=app_private.caja_social_period_quote(p_member_id,p_due);
    if coalesce((quote->>'repriced')::boolean,false) or coalesce((quote->>'verifiedRemainder')::boolean,false) then
      v_room:=greatest(v_room,(quote->>'capital')::numeric);
    end if;
  end;
$r$||old;
  if position(old in body)=0 then raise exception 'Cambió el control del abono de tenis saldado.'; end if;
  execute replace(body,old,replacement);

  body:=pg_get_functiondef('public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb)'::regprocedure);
  old:='v_credit := case when v_other_capital > 0 then';
  if position(old in body)=0 then raise exception 'Cambió el neteo POS.'; end if;
  body:=replace(body,old,'v_credit := case when v_other_capital > 0 or v_existing_meta ? ''creditConsumption'' then');
  old:=$a$if coalesce((v_periodos->>'tennisAmount')::numeric,0)>0 and coalesce((v_periodos->>'creditApplied')::numeric,0)>0 then$a$;
  if position(old in body)=0 then raise exception 'Cambió la contabilización POS del crédito.'; end if;
  body:=replace(body,old,'if v_credit>0 then');
  body:=replace(body,$a$(l->>'amount')::numeric+(v_periodos->>'creditApplied')::numeric$a$,
    $a$(l->>'amount')::numeric+v_credit$a$);
  body:=replace(body,$a$'type','debit','amount',(v_periodos->>'creditApplied')::numeric$a$,
    $a$'type','debit','amount',v_credit$a$);
  execute body;

  body:=pg_get_functiondef('public.cobro_apply_social_advance(uuid,uuid,numeric,jsonb,date)'::regprocedure);
  old:='if public.cobro_due_has_payment_evidence(p_member_id, v_due) then';
  replacement:='if app_private.caja_prior_due_payment_evidence(p_member_id,v_due,p_payment_id) then';
  if position(old in body)=0 then raise exception 'Cambió el control de evidencia del anticipo.'; end if;
  -- El recibo recién insertado no prueba que ese mismo anticipo ya estuviera
  -- pagado. Las imputaciones y recibos ANTERIORES mantienen la guarda original.
  execute replace(body,old,replacement);
end $patch$;

-- La anulación usa la misma prueba privada y restaura sólo lo que ese cobro
-- consumió. Conserva otros créditos creados después y exige períodos intactos.
do $patch$
declare body text; old text; replacement text;
begin
  body:=pg_get_functiondef('app_private.caja_revertir_conceptos(uuid,public.members,text)'::regprocedure);
  old:=$a$    update public.member_dues_periods set capital_open=capital_open+(x->>'capital')::numeric,late_base=late_base+(x->>'base')::numeric
      where member_id=p_socio.id and due_on=(x->>'fecha')::date and capital_open=(x->>'restante')::numeric and late_base=(x->>'baseRestante')::numeric;
    if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;$a$;
  replacement:=$r$    if x->>'source'='caja_tarifa_vigente_v1' then
      if x->'before' is null or x->'before'='null'::jsonb then
        delete from public.member_dues_periods where member_id=p_socio.id and due_on=(x->>'fecha')::date
          and capital=(x#>>'{after,capital}')::numeric and capital_open=(x#>>'{after,capitalOpen}')::numeric
          and late_base=(x#>>'{after,lateBase}')::numeric;
        if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
        update public.members set meta=jsonb_set(meta,'{prepaidSocialDueOns}',coalesce((
          select jsonb_agg(d) from jsonb_array_elements(coalesce(meta->'prepaidSocialDueOns','[]')) d
          where trim(both '"' from d::text)<>x->>'fecha'),'[]')) where id=p_socio.id;
      else
        update public.member_dues_periods set capital=(x#>>'{before,capital}')::numeric,
          capital_open=(x#>>'{before,capitalOpen}')::numeric,late_base=(x#>>'{before,lateBase}')::numeric
          where member_id=p_socio.id and due_on=(x->>'fecha')::date
            and capital=(x#>>'{after,capital}')::numeric and capital_open=(x#>>'{after,capitalOpen}')::numeric
            and late_base=(x#>>'{after,lateBase}')::numeric;
        if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
      end if;
    else
$r$||old||E'\n    end if;';
  if position(old in body)=0 then raise exception 'Cambió la reversión de períodos de Caja.'; end if;
  body:=replace(body,old,replacement);
  old:='  select * into strict origen from public.journal_entries';
  replacement:=$r$  update public.members set meta=jsonb_set(meta,'{creditBalance}',to_jsonb(
    greatest(coalesce(nullif(meta->>'creditBalance','')::numeric,0),0)+coalesce((
      select (p.meta#>>'{creditConsumption,explicitApplied}')::numeric from public.member_payments p where p.id=p_pago),0)))
    where id=p_socio.id and exists(select 1 from public.member_payments p where p.id=p_pago and p.meta ? 'creditConsumption');
$r$||old;
  if position(old in body)=0 then raise exception 'Cambió la reversión del asiento de Caja.'; end if;
  execute replace(body,old,replacement);

  body:=pg_get_functiondef('public.revert_dues_payment(uuid,text)'::regprocedure);
  old:='  return coalesce(v_balance, 0);';
  replacement:=$r$  if v_meta ? 'creditConsumption' then
    perform app_private.caja_refresh_financial_state(v_member_id);
  end if;
$r$||old;
  if position(old in body)=0 then raise exception 'Cambió el cierre de la anulación.'; end if;
  execute replace(body,old,replacement);

  body:=pg_get_functiondef('public.solicitar_anulacion_cobros(uuid[],text)'::regprocedure);
  old:=$a$return jsonb_build_object('status','voided','balances',saldos);$a$;
  replacement:=$r$return jsonb_build_object('status','voided','balances',saldos,'operations',(
    select jsonb_object_agg(p.id::text,jsonb_build_object(
      'outstandingBalance',m.outstanding_balance,'nextDueDate',m.next_due_date,
      'lastPaymentDate',m.meta->>'lastPaymentDate',
      'financialState',case when p.meta ? 'creditConsumption' then app_private.caja_financial_state(m.id) else null end,
      'journal',(select jsonb_build_object('entry',to_jsonb(e),'lines',coalesce((select jsonb_agg(to_jsonb(l)
        order by l.line_order) from public.journal_lines l where l.journal_entry_id=e.id),'[]'::jsonb))
        from public.journal_entries e where e.source_module='anulacion_cuotas' and e.source_id=p.id
          and e.status='posted' and e.voided_at is null limit 1)))
    from public.member_payments p join public.members m on m.id=p.member_id where p.id=any(p_payment_ids)));
$r$;
  if position(old in body)=0 then raise exception 'Cambió la respuesta de solicitud de anulación.'; end if;
  execute replace(body,old,replacement);
end $patch$;

revoke all on function app_private.caja_social_fee(public.fee_ledger_lines),
  app_private.caja_current_social_tariff(public.members),app_private.caja_tariff_remainder(uuid,date),
  app_private.caja_social_period_quote(uuid,date),app_private.caja_credit_proof(public.members,numeric),
  app_private.caja_collection_request(uuid,numeric,jsonb),app_private.caja_financial_state(uuid),
  app_private.caja_refresh_financial_state(uuid),app_private.caja_collection_reply(public.member_payments,boolean),
  app_private.caja_prior_due_payment_evidence(uuid,date,uuid),
  app_private.caja_use_canonical_path(uuid,jsonb),app_private.caja_asiento_conceptos(public.member_payments,jsonb),
  app_private.caja_aplicar_conceptos(public.member_payments,jsonb,numeric)
  from public,anon,authenticated;
