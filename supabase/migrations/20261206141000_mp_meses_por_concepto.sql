-- Los abonos que sólo existen en el auxiliar no descuentan capital social.
create function app_private.mp_periodos_social_tenis(socio uuid, numero text, items jsonb)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,public as $$
declare
  resultado jsonb;
  item jsonb;
  mes date;
  deportivo numeric;
  social numeric;
  vencimiento date;
  abierto numeric;
  cantidad int;
begin
  select coalesce(jsonb_agg(x),'[]') into resultado from jsonb_array_elements(items) x where x->>'scope'='cuota_social';
  for item in select x from jsonb_array_elements(items) x where x->>'scope'='abono_tenis' order by x->>'dueOn' loop
    mes:=date_trunc('month',(item->>'dueOn')::date);
    perform id from public.fee_ledger_lines where member_number=numero and line_date>=mes
      and line_date<mes+interval '1 month' and pending>0 order by line_date,id for update;
    select coalesce(sum(pending) filter(where public.mp_is_tennis_fee(type_label)),0),
      coalesce(sum(pending) filter(where not public.mp_is_tennis_fee(type_label) and
        (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL' or type_label ilike '%AMET%'
         or type_label ilike '%FAMILIAR%' or type_label ilike '%INDIVIDUAL%')),0)
      into deportivo,social from public.fee_ledger_lines where member_number=numero and pending>0
      and line_date>=mes and line_date<mes+interval '1 month';
    select count(*),max(due_on),max(capital_open) into cantidad,vencimiento,abierto from public.member_dues_periods
      where member_id=socio and due_on>=mes and due_on<mes+interval '1 month';
    if deportivo<(item->>'capital')::numeric or cantidad>1 or (cantidad=1 and abierto not in (0,social,social+deportivo)) then
      raise exception 'La deuda de tenis cambió o falta conciliar el mes %.',mes using errcode='JC001'; end if;
    if abierto=social+deportivo then
      resultado:=resultado||jsonb_build_array(item||jsonb_build_object('dueOn',vencimiento));
    end if;
  end loop;
  return resultado;
end $$;
revoke all on function app_private.mp_periodos_social_tenis(uuid,text,jsonb) from public,anon,authenticated;

do $migration$
declare
  d text:=pg_get_functiondef('app_private.apply_mp_combined_charge(uuid,text,numeric)'::regprocedure);
  antes text:='  if v_tennis_only then'||chr(10)||'    perform id from public.fee_ledger_lines';
  insertar text:='      insert into public.dues_imputations(';
  fin text:='      select round(coalesce(sum(pending),0),2) into v_remaining_social';
  periodos text:='from jsonb_array_elements(v_items) x) d';
  recibo text:='else ''{}''::jsonb end,'||chr(10)||'    ''cobro:mp-combined:''';
begin
  if strpos(d,antes)=0 or strpos(d,insertar)=0 or strpos(d,fin)=0 or strpos(d,periodos)=0 or strpos(d,recibo)=0 then
    raise exception 'Revisar la versión del cobro MP por concepto.'; end if;
  d:=replace(d,antes,$src$  if not mixed and not v_tennis_only then
    period_items:=app_private.mp_periodos_social_tenis(v_member.id,v_member.member_number,v_items);
  end if;
$src$||antes);
  d:=replace(d,periodos,$src$from jsonb_array_elements(v_items) x where x.value->>'scope'=
                case when v_tennis_only then 'abono_tenis' else 'cuota_social' end) d$src$);
  d:=replace(d,recibo,$src$else jsonb_build_object('addonPeriodDueOns',
      (select coalesce(jsonb_agg(x->>'dueOn' order by x->>'dueOn'),'[]') from jsonb_array_elements(v_items) x where x->>'scope'='abono_tenis')) end,
    'cobro:mp-combined:'$src$);
  d:=replace(d,insertar,'      if v_month_social>0 then'||chr(10)||insertar);
  d:=replace(d,fin,'      end if;'||chr(10)||fin);
  execute d;
end $migration$;
