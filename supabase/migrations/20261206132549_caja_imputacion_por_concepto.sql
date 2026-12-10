-- Un cobro de mostrador usa los meses de cada concepto, aun cuando sean distintos.
-- Se ejecuta exclusivamente desde registrar_cobro, dentro de su transacción y lock del titular.
create table app_private.caja_detalle_imputado (
  payment_id uuid primary key references public.member_payments(id),
  auxiliares jsonb not null, periodos jsonb not null
);
alter table app_private.caja_detalle_imputado enable row level security;
revoke all on app_private.caja_detalle_imputado from public,anon,authenticated;

create function app_private.caja_aplicar_conceptos(p public.member_payments, form jsonb, saldo_anterior numeric)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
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
  if social-suma_mora+tenis-credito>greatest(0,saldo_anterior) then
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
end $$;
revoke all on function app_private.caja_aplicar_conceptos(public.member_payments,jsonb,numeric) from public,anon,authenticated;

do $migration$
declare
  def text:=pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure);
  guard text:='  perform public.cobro_assert_due_ons_collectable(p_member_id, v_due_ons, p_periodos, p_importe);';
  ingreso text:='  if v_old > 0 and not exists (';
begin
  if strpos(def,guard)=0 or strpos(def,ingreso)=0 or strpos(def,'addonPeriodDueOns')=0 then
    raise exception 'Revisar la versión de Caja antes de integrar.'; end if;
  def:=replace(def,'  v_old := coalesce(v_member.outstanding_balance, 0);',$meta$
  if lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    v_meta:=(v_meta-'periodDueOns'-'periodAdjustments')||jsonb_build_object('addonPeriodDueOns',v_due_ons);
  end if;
  v_old := coalesce(v_member.outstanding_balance, 0);$meta$);
  def:=replace(def,guard,$guard$  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,(p_periodos->>'socialAmount')::numeric);
  elsif lower(coalesce(p_periodos->>'chargeScope','')) not in ('abono_tenis','addon','tenis') then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,p_importe);
  end if;$guard$);
  execute replace(def,ingreso,$branch$  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 or lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    return app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
  end if;

$branch$||ingreso);
end $migration$;

-- La misma transacción publica el asiento del mostrador. POS conserva la autorización
-- del cupón y su asiento en registrar_cobro_pos.
create function app_private.caja_asiento_conceptos(p public.member_payments, form jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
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
end $$;
revoke all on function app_private.caja_asiento_conceptos(public.member_payments,jsonb) from public,anon,authenticated;

do $migration$
declare
  d text:=pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure);
  pos text:=pg_get_functiondef('public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb)'::regprocedure);
  objetivo text:='    return app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);';
  llamada text:='  v_cobro := public.registrar_cobro(p_member_id, p_importe, v_periodos, p_idempotency_key);';
  ancla text:='  -- Contabilización del mismo pago en dos haberes';
begin
  if strpos(d,objetivo)=0 or strpos(pos,ancla)=0 or strpos(pos,llamada)=0 then raise exception 'Revisar la versión de cobranza.'; end if;
  execute replace(d,objetivo,$cobro$    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    return v_meta||jsonb_build_object('journal',app_private.caja_asiento_conceptos(v_payment,p_periodos));$cobro$);
  pos:=replace(pos,llamada,'  perform set_config(''jockey.caja_pos_autorizado'',''1'',true);'||chr(10)||llamada||
    chr(10)||'  perform set_config(''jockey.caja_pos_autorizado'',''0'',true);');
  execute replace(pos,ancla,$credito$  if coalesce((v_periodos->>'tennisAmount')::numeric,0)>0 and coalesce((v_periodos->>'creditApplied')::numeric,0)>0 then
    select jsonb_agg(case when l->>'account'='Cuotas Sociales' and l->>'type'='credit'
      then jsonb_set(l,'{amount}',to_jsonb((l->>'amount')::numeric+(v_periodos->>'creditApplied')::numeric)) else l end order by i)
      into v_lines from jsonb_array_elements(v_lines) with ordinality e(l,i);
    v_lines:=v_lines||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',(v_periodos->>'creditApplied')::numeric);
  end if;
$credito$||ancla);
end $migration$;

-- Revertir las mismas líneas que pagó este recibo, con el mismo desglose.
create function app_private.caja_revertir_conceptos(p_pago uuid,p_socio public.members,p_motivo text)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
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
end $$;
revoke all on function app_private.caja_revertir_conceptos(uuid,public.members,text) from public,anon,authenticated;

do $migration$
declare
  d text:=pg_get_functiondef('public.revert_dues_payment(uuid,text)'::regprocedure);
  primero text:='  update public.member_dues_periods p';
  ultimo text:='  update public.dues_imputations';
  normal text:=$n$  if found then
    insert into public.member_dues_entries$n$;
begin
  if strpos(d,primero)=0 or strpos(d,ultimo)<=strpos(d,primero) or strpos(d,normal)=0 then raise exception 'Revisar la anulación de cobros.'; end if;
  d:=replace(d,primero,$branch$  if exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    perform app_private.caja_revertir_conceptos(p_payment_id,v_member,v_reason);
  else
$branch$||primero);
  d:=replace(d,ultimo,E'  end if;\n'||ultimo);
  execute replace(d,normal,$branch$  if found and not exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    insert into public.member_dues_entries$branch$);
end $migration$;
