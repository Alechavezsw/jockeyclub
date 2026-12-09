-- Regla especial autorizada para actualización en reincorporación.
-- No altera el catálogo ni las funciones de cobranza ordinaria.
create table if not exists app_private.reinstatement_update_runs (
 id uuid primary key default gen_random_uuid(),
 request_id text not null unique,
 member_id uuid not null references public.members(id),
 quote jsonb not null,
 source_changes jsonb not null default '[]',
 entry_id uuid references public.member_dues_entries(id),
 created_by uuid not null,
 created_at timestamptz not null default now()
);
create table if not exists app_private.reinstatement_update_months (
 member_id uuid not null references public.members(id),
 period text not null check(period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
 run_id uuid not null references app_private.reinstatement_update_runs(id),
 capital_before numeric not null,
 surcharge_before numeric not null,
 capital_after numeric not null,
 surcharge_after numeric not null,
 ledger_capital_ids text[] not null default '{}',
 ledger_surcharge_ids text[] not null default '{}',
 primary key(member_id,period,run_id)
);
alter table app_private.reinstatement_update_runs enable row level security;
alter table app_private.reinstatement_update_months enable row level security;
revoke all on app_private.reinstatement_update_runs,app_private.reinstatement_update_months from public,anon,authenticated;

create or replace function app_private.reinstatement_update_ledger_kind(l public.fee_ledger_lines)
returns text language sql immutable set search_path='' as $$
 select case
 when l.line_date is null or l.line_date<=date '1900-01-10'
   or concat_ws(' ',l.type_label,l.description,l.source) ~* '(connect_admin_reconciliation|ajuste administrativo|saldo anterior|saldo histórico|apertura|acumulado)'
   or concat_ws(' ',l.type_label,l.description) ~* '(tenis|tennis|pileta|colonia|reserva|actividad|gimnasio|invitado|inscrip)' then null
 when concat_ws(' ',l.type_label,l.description) ~* 'recargo' then 'surcharge'
 when concat_ws(' ',l.type_label,l.description) ~* '(cuota[ _]+social|socio[ _(]+(familiar|individual)|cuota[ (]+(familiar|individual|amet)|^cuota cuota|^familiar |^individual |^amet )' then 'capital'
 else null end
$$;

create or replace function app_private.reinstatement_update_quote(p_member uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare m public.members; h public.inactive_debt_plan; candidate record; base record; late record; obligation record;
 history_row jsonb; rows jsonb:='[]'; source text; state text; note text; problems text[]:='{}'; chosen text[]:='{}';
 ym text; due date; cap numeric; surcharge numeric; new_cap numeric; new_surcharge numeric;
 original_sum numeric:=0; capital_total numeric:=0; surcharge_total numeric:=0; adjustment numeric:=0; remainder numeric;
 residual_surcharge numeric:=0; historical_month_surcharge numeric:=0; sealed boolean:=false; historical_ok boolean;
 historical_count integer; monthly_count integer:=0; partial boolean; protected boolean; evidence_paid numeric;
 book_count integer; opening numeric; credit_proof numeric:=0; eligible boolean;
begin
 select * into strict m from public.members where id=p_member;
 select * into h from public.inactive_debt_plan where member_id=m.id;
 select count(*),max(e.amount) filter(where e.kind='opening' and e.source='opening:'||m.id::text)
   into book_count,opening from public.member_dues_entries e where e.member_id=m.id;
 sealed:=h.member_id=m.id and h.klass not in ('D','E') and book_count=1 and opening=m.outstanding_balance
   and opening=round(h.original_capital+h.original_surcharge-coalesce(h.credits_applied,0),2)
   and not exists(select 1 from public.member_payments p where p.member_id=m.id and p.amount>0
     and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded'))
   and not exists(select 1 from public.inactive_reinstatement_runs r where r.member_id=m.id)
   and not exists(select 1 from app_private.reinstatement_cases c where c.member_id=m.id)
   and not exists(select 1 from unnest(coalesce(h.flags,'{}')) f where f not in ('accumulated','contradictory_category','surcharge_explained'))
   and not (m.meta ? 'lastInactiveRegularization');
 if coalesce(sealed,false) then credit_proof:=greatest(h.credits_applied,0); end if;
 select credit_proof+greatest(-coalesce(sum(e.amount),0),0) into credit_proof from public.member_dues_entries e
   where e.member_id=m.id and e.kind in ('credit','credito','regularizacion_administrativa')
     and coalesce(e.charge_scope,'cuota_social')='cuota_social' and nullif(e.source,'') is not null;
 if public.member_is_operational(m,public.club_today()) then problems:=array_append(problems,'El titular ya está activo: se conserva su cuenta.'); end if;
 if public.member_dues_balance(m.id) is distinct from m.outstanding_balance then problems:=array_append(problems,'El saldo de la ficha cambió respecto del libro.'); end if;

 for candidate in
   select distinct x.period from (
     select to_char(l.line_date,'YYYY-MM') period from public.fee_ledger_lines l
       where l.member_number=m.member_number and app_private.reinstatement_update_ledger_kind(l)='capital'
     union all select to_char(p.due_on,'YYYY-MM') from public.member_dues_periods p where p.member_id=m.id and p.due_on>date '1900-01-10'
     union all select x->>'period' from jsonb_array_elements(coalesce(h.periods,'[]'))x
       where x->>'lineKind' in ('monthly','partial') and x->>'period' ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
   ) x where x.period<='9999-12' and x.period<=to_char(public.club_today(),'YYYY-MM') order by x.period
 loop
   ym:=candidate.period; due:=(ym||'-10')::date;
   select count(*) n,coalesce(sum(greatest(l.pending,0)),0) pending,
     coalesce(sum(greatest(l.amount,0)),0) original,coalesce(sum(greatest(l.collected,0)),0) paid,
     coalesce(array_agg(l.id order by l.line_date,l.id),'{}') ids
     into base from public.fee_ledger_lines l where l.member_number=m.member_number
       and to_char(l.line_date,'YYYY-MM')=ym and app_private.reinstatement_update_ledger_kind(l)='capital';
   select count(*) n,coalesce(sum(greatest(l.pending,0)),0) pending,coalesce(sum(greatest(l.collected,0)),0) paid,
     coalesce(array_agg(l.id order by l.line_date,l.id),'{}') ids
     into late from public.fee_ledger_lines l where l.member_number=m.member_number
       and to_char(l.line_date,'YYYY-MM')=ym and app_private.reinstatement_update_ledger_kind(l)='surcharge';
   select count(*) n,coalesce(sum(p.capital),0) original,coalesce(sum(p.capital_open),0) pending,
     coalesce(array_agg(p.due_on order by p.due_on),'{}') dates into obligation
     from public.member_dues_periods p where p.member_id=m.id and to_char(p.due_on,'YYYY-MM')=ym;
   select count(distinct jsonb_build_object('capital',x->'capital','surcharge',x->'surcharge','lineKind',x->'lineKind'))
     into historical_count from jsonb_array_elements(coalesce(h.periods,'[]'))x
       where x->>'period'=ym and x->>'lineKind' in ('monthly','partial');
   select x into history_row from jsonb_array_elements(coalesce(h.periods,'[]'))x
     where x->>'period'=ym and x->>'lineKind' in ('monthly','partial') limit 1;
   historical_ok:=coalesce(sealed,false) and historical_count=1 and history_row->>'evidence'='deudas-mes'
     and ((coalesce((history_row->>'blocked')::boolean,false)=false and coalesce((history_row->>'complete')::boolean,true))
       or (public.member_calendar_date(m.meta->>'bajaFecha') is not null
         and due<=public.member_calendar_date(m.meta->>'bajaFecha')));
   if base.n=0 and obligation.n=0 and not coalesce(historical_ok,false) then continue; end if;
   if historical_count>1 and base.n=0 and obligation.n=0 then problems:=array_append(problems,'Hay antecedentes distintos para el mismo mes: '||ym); continue; end if;
   if base.n>1 and not exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id and u.period=ym) then
     problems:=array_append(problems,'Hay más de una fuente de cuota para el mismo mes: '||ym); end if;
   if base.n>0 and obligation.n>0 and abs(base.pending-obligation.pending)>0.009 then
     problems:=array_append(problems,'El auxiliar y la obligación no coinciden en '||ym); end if;
   source:=case when base.n>0 then 'ledger' when obligation.n>0 then 'period' else 'history' end;
   cap:=case when obligation.n>0 then obligation.pending when base.n>0 then base.pending else greatest(coalesce((history_row->>'capital')::numeric,0),0) end;
   surcharge:=case when late.n>0 then late.pending when source='history' then greatest(coalesce((history_row->>'surcharge')::numeric,0),0) else 0 end;
   if source='history' then historical_month_surcharge:=historical_month_surcharge+surcharge; end if;
   select coalesce(sum(i.capital+i.surcharge),0) into evidence_paid from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
     where i.member_id=m.id and to_char(i.due_on,'YYYY-MM')=ym and i.voided_at is null
       and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','rejected','cancelled','refunded');
   protected:=exists(select 1 from public.inactive_reinstatement_periods p where p.member_id=m.id and p.period=ym)
     or exists(select 1 from app_private.reinstatement_update_months p where p.member_id=m.id and p.period=ym)
     or public.member_social_month_fully_covered(m.id,ym);
   if source='history' and (protected or evidence_paid>0.009 or m.outstanding_balance<=0.009) then cap:=0; surcharge:=0; end if;
   partial:=base.paid>0.009 or late.paid>0.009 or (base.n>0 and base.pending<base.original-0.009)
     or (obligation.n>0 and obligation.pending<obligation.original-0.009) or evidence_paid>0.009 or protected
     or history_row->>'lineKind'='partial';
   if cap<=0.009 and surcharge<=0.009 then
     state:='settled'; new_cap:=0; new_surcharge:=0; note:='Mes saldado o regularizado: no se vuelve a abrir.';
   elsif coalesce(partial,false) or cap<=0.009 then
     state:='partial'; new_cap:=cap; new_surcharge:=surcharge; note:='Se conserva el remanente real; no se reemplaza por una cuota completa.';
   else
     state:='full'; new_cap:=70000; new_surcharge:=case when ym>='2026-10' and due<public.club_today() then 7000 else 0 end;
     note:=case when ym<'2026-10' then 'Cuota anterior a octubre de 2026: capital $70.000 sin recargo nuevo.'
       when due<public.club_today() then 'Capital $70.000 y recargo del mes $7.000; no se duplica el recargo registrado.'
       else 'Capital $70.000; el recargo empieza el día 11.' end;
     monthly_count:=monthly_count+1; chosen:=array_append(chosen,ym);
   end if;
   original_sum:=original_sum+cap+surcharge; capital_total:=capital_total+new_cap; surcharge_total:=surcharge_total+new_surcharge;
   adjustment:=adjustment+new_cap+new_surcharge-cap-surcharge;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status',state,'source',source,
     'originalCapital',cap,'originalSurcharge',surcharge,'originalTotal',cap+surcharge,
     'capital',new_cap,'surcharge',new_surcharge,'total',new_cap+new_surcharge,'adjustment',new_cap+new_surcharge-cap-surcharge,
     'reason',note,'ledgerCapitalIds',base.ids,'ledgerSurchargeIds',late.ids,'periodDueOns',obligation.dates));
 end loop;
 remainder:=round(m.outstanding_balance-original_sum,2);
 if remainder< -0.009 and credit_proof+0.009<abs(remainder) then
   problems:=array_append(problems,'Los meses superan el saldo sin un crédito de origen verificable. Se conserva el saldo y requiere conciliación.'); end if;
 if remainder>0.009 then
   residual_surcharge:=case when coalesce(sealed,false) then least(remainder,greatest(h.original_surcharge-historical_month_surcharge,0)) else 0 end;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',null,'dueOn',null,'status','unallocated','source','balance',
     'originalCapital',remainder-residual_surcharge,'originalSurcharge',residual_surcharge,'originalTotal',remainder,
     'capital',remainder-residual_surcharge,'surcharge',residual_surcharge,'total',remainder,'adjustment',0,
     'reason','Saldo acumulado, recargo histórico sin mes o conciliación que se conserva sin repartir entre cuotas.'));
 end if;
 eligible:=monthly_count>0 and cardinality(problems)=0;
 return jsonb_build_object('policy','reinstatement_70000_oct2026','available',eligible,'balanceAfter',round(m.outstanding_balance+adjustment,2),
   'adjustment',round(adjustment,2),'periods',chosen,'rows',rows,'capitalTotal',capital_total,'surchargeTotal',surcharge_total,
   'unallocatedBalance',greatest(remainder,0),'creditsPreserved',greatest(-remainder,0),
   'reason',case when cardinality(problems)>0 then problems[1] when monthly_count=0 then 'No hay meses impagos completos comprobados para actualizar.'
     else 'Actualización especial de reincorporación por meses comprobados; se aplica al confirmar.' end,
   'historyOpeningVerified',coalesce(sealed,false));
end $$;

do $integrate$
declare definition text; needle text; guard text;
begin
 definition:=pg_get_functiondef('public.reincorporar_socio(uuid,uuid[],text)'::regprocedure);
 if position('-- reinstatement_update_next_month_v1' in definition)=0 then
   needle:='if extract(day from v_today) > 10 or exists (';
   if position(needle in definition)=0 then raise exception 'Revisar mes de retorno antes de instalar la actualización.'; end if;
   guard:=$body$
-- reinstatement_update_next_month_v1
    if extract(day from v_today) > 10 or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=v_id and u.period=v_month) or exists (
$body$;
   execute replace(definition,needle,guard);
 end if;
end $integrate$;

-- Alinea las fuentes actualizadas luego de un descuento autorizado. El asiento
-- de descuento ya existe; no vuelve a tocar el saldo ni convierte el descuento en pago.
create or replace function app_private.align_reinstatement_update_periods(p_member uuid,p_request text)
returns void language plpgsql set search_path='' as $$
declare row record; pending numeric;
begin
 for row in select u.* from app_private.reinstatement_update_months u join app_private.reinstatement_update_runs r on r.id=u.run_id
   where r.member_id=p_member and r.request_id=p_request loop
   select coalesce(sum(greatest(l.pending,0)),0) into pending from public.fee_ledger_lines l where l.id=any(row.ledger_capital_ids);
   update public.member_dues_periods set capital_open=pending,late_base=least(late_base,pending)
     where member_id=p_member and to_char(due_on,'YYYY-MM')=row.period;
 end loop;
end $$;

-- El recargo actualizado sigue identificado por mes y fuente. No se captura
-- como residual sin fecha ni como capital sobre el que calcular otro 10%.
create or replace function app_private.capture_updated_reinstatement_debt(p_case uuid,m public.members,p_amount numeric)
returns void language plpgsql set search_path='' as $$
declare r app_private.reinstatement_update_runs; row record; line record; item_id uuid; left_amount numeric:=p_amount;
 cap numeric; late numeric; budget numeric; take numeric; ledger jsonb; periods jsonb; due date;
begin
 select u.* into strict r from app_private.reinstatement_update_runs u join app_private.reinstatement_cases c
   on c.request_id=u.request_id and c.member_id=u.member_id where c.id=p_case;
 for row in select * from app_private.reinstatement_update_months u where u.run_id=r.id order by u.period loop
   select coalesce(sum(greatest(l.pending,0)),0) into cap from public.fee_ledger_lines l where l.id=any(row.ledger_capital_ids);
   select coalesce(sum(greatest(l.pending,0)),0) into late from public.fee_ledger_lines l where l.id=any(row.ledger_surcharge_ids);
   if cap+late<=0.009 then continue; end if;
   if cap+late>left_amount+0.009 then raise exception 'Las fuentes actualizadas superan el saldo autorizado.' using errcode='40001'; end if;
   due:=(row.period||'-01')::date+case when public.member_is_amet_dues(m) then 17 else 9 end;
   ledger:='[]'; periods:='[]';
   for line in select l.id,l.pending from public.fee_ledger_lines l
     where l.id=any(row.ledger_capital_ids||row.ledger_surcharge_ids) and l.pending>0
     order by case when l.id=any(row.ledger_capital_ids) then 0 else 1 end,l.id loop
     ledger:=ledger||jsonb_build_array(jsonb_build_object('id',line.id,'amount',line.pending));
   end loop;
   for line in select due_on,capital_open from public.member_dues_periods where member_id=m.id
     and to_char(due_on,'YYYY-MM')=row.period and capital_open>0 order by due_on loop
     periods:=periods||jsonb_build_array(jsonb_build_object('dueOn',line.due_on,'amount',line.capital_open));
   end loop;
   insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending,ledger_sources,period_sources)
     values(p_case,due,cap+late,cap+late,ledger,periods) returning id into item_id;
   left_amount:=left_amount-cap-late;
 end loop;
 if left_amount>0.009 then
   ledger:='[]'; budget:=left_amount;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0
     and (l.line_date is null or l.line_date<=date '1900-01-10' or concat_ws(' ',l.type_label,l.description) ~* '(ajuste|recargo|saldo histórico)')
     and not exists(select 1 from app_private.reinstatement_update_months u where u.run_id=r.id
       and l.id=any(u.ledger_capital_ids||u.ledger_surcharge_ids))
     order by l.line_date nulls first,l.id loop
     exit when budget<=0.009; take:=least(budget,line.pending);
     ledger:=ledger||jsonb_build_array(jsonb_build_object('id',line.id,'amount',take)); budget:=budget-take;
   end loop;
   insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending,ledger_sources,period_sources)
     values(p_case,null,left_amount,left_amount,ledger,'[]');
 end if;
end $$;

-- Ajusta una fuente concreta. El importe histórico nunca se reemplaza: el
-- aumento es otra línea identificada; la reducción de pendiente no es un pago.
create or replace function app_private.reinstatement_update_sources(
 p_member uuid,p_run uuid,p_period text,p_kind text,p_ids text[],p_before numeric,p_after numeric,p_account text
) returns text[] language plpgsql set search_path='' as $$
declare m public.members; ids text[]:=coalesce(p_ids,'{}'); entry_id text; change numeric:=round(p_after-p_before,2);
 remaining numeric; take numeric; line record;
begin
 select * into strict m from public.members where id=p_member;
 if cardinality(ids)=0 and p_before>0.009 then
   entry_id:='rf-update:'||p_run::text||':'||p_period||':'||p_kind||':original';
   insert into public.fee_ledger_lines(id,account_id,member_number,member_name,line_date,date_label,type_label,description,amount,collected,pending,source)
   values(entry_id,p_account,m.member_number,m.full_name,(p_period||'-10')::date,p_period,
     case when p_kind='capital' then 'CUOTA SOCIAL' else 'RECARGO SOCIAL' end,
     'Antecedente mensual comprobado · reincorporación '||p_period,p_before,0,p_before,'connect_reinstatement_history_verified');
   ids:=array_append(ids,entry_id);
 end if;
 if change>0.009 then
   entry_id:='rf-update:'||p_run::text||':'||p_period||':'||p_kind||':delta';
   insert into public.fee_ledger_lines(id,account_id,member_number,member_name,line_date,date_label,type_label,description,amount,collected,pending,source)
   values(entry_id,p_account,m.member_number,m.full_name,(p_period||'-10')::date,p_period,
     case when p_kind='capital' then 'CUOTA SOCIAL · ACTUALIZACIÓN' else 'RECARGO SOCIAL · ACTUALIZACIÓN' end,
     'Diferencia autorizada de reincorporación · '||p_period,change,0,change,'connect_reinstatement_update_70000');
   ids:=array_append(ids,entry_id);
 elsif change< -0.009 then
   remaining:=-change;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(ids) and l.member_number=m.member_number
     order by l.line_date,l.id for update loop
     exit when remaining<=0.009; take:=least(remaining,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=round(pending-take,2) where id=line.id;
     remaining:=remaining-take;
   end loop;
   if remaining>0.009 then raise exception 'La reducción supera las fuentes comprobadas del mes.' using errcode='40001'; end if;
 end if;
 return ids;
end $$;

create or replace function app_private.apply_reinstatement_update(p_member uuid,p_request text,p_quote jsonb)
returns jsonb language plpgsql set search_path='' as $$
<<apply_update>>
declare m public.members; row jsonb; actual jsonb; run_id uuid:=gen_random_uuid(); book_id uuid; account text;
 cap_ids text[]; late_ids text[]; dates date[]; d date; delta numeric; before_sources jsonb; after_sources jsonb;
 credit numeric; take numeric; line record; source_month record; cap_open numeric;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then raise insufficient_privilege; end if;
 select * into strict m from public.members where id=p_member for update;
 if public.member_is_operational(m,public.club_today()) then raise exception 'La actualización sólo pertenece a una reincorporación pendiente.' using errcode='42501'; end if;
 actual:=app_private.reinstatement_update_quote(m.id);
 if actual is distinct from p_quote then raise exception 'La actualización cambió. Revisá nuevamente sus meses e importes.' using errcode='40001'; end if;
 if coalesce((actual->>'available')::boolean,false) is not true then raise exception '%',actual->>'reason' using errcode='22023'; end if;
 if exists(select 1 from app_private.reinstatement_update_runs r where r.request_id=p_request) then
   raise exception 'La actualización ya fue registrada por esa solicitud.' using errcode='23505'; end if;
 select jsonb_build_object('ledger',coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb),
   'periods',(select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on),'[]'::jsonb) from public.member_dues_periods p where p.member_id=m.id))
   into before_sources from public.fee_ledger_lines l where l.member_number=m.member_number;
 insert into app_private.reinstatement_update_runs(id,request_id,member_id,quote,created_by)
   values(run_id,p_request,m.id,actual,auth.uid());
 select l.account_id into account from public.fee_ledger_lines l where l.member_number=m.member_number
   and app_private.reinstatement_update_ledger_kind(l)='capital' order by l.line_date desc,l.id limit 1;
 account:=coalesce(account,case when m.tier='socio_individual' then 'fca-33' else 'fca-31' end);
 for row in select value from jsonb_array_elements(actual->'rows') where value->>'status' in ('full','partial') order by value->>'period' loop
   select coalesce(array_agg(value),'{}') into cap_ids from jsonb_array_elements_text(row->'ledgerCapitalIds');
   select coalesce(array_agg(value),'{}') into late_ids from jsonb_array_elements_text(row->'ledgerSurchargeIds');
   select coalesce(array_agg(value::date),'{}') into dates from jsonb_array_elements_text(row->'periodDueOns');
   cap_ids:=app_private.reinstatement_update_sources(m.id,run_id,row->>'period','capital',cap_ids,
     (row->>'originalCapital')::numeric,(row->>'capital')::numeric,account);
   late_ids:=app_private.reinstatement_update_sources(m.id,run_id,row->>'period','surcharge',late_ids,
     (row->>'originalSurcharge')::numeric,(row->>'surcharge')::numeric,account);
   if cardinality(dates)>1 then raise exception 'Hay más de una obligación para el mismo mes. Requiere conciliación.' using errcode='22023'; end if;
   d:=coalesce(dates[1],(row->>'dueOn')::date);
   if cardinality(dates)=0 then
     insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base)
       values(m.id,d,(row->>'capital')::numeric,(row->>'capital')::numeric,(row->>'capital')::numeric);
   elsif row->>'status'='full' then
     update public.member_dues_periods set capital=(row->>'capital')::numeric,
       capital_open=(row->>'capital')::numeric,late_base=(row->>'capital')::numeric where member_id=m.id and due_on=d;
   end if;
   insert into app_private.reinstatement_update_months(member_id,period,run_id,capital_before,surcharge_before,capital_after,surcharge_after,ledger_capital_ids,ledger_surcharge_ids)
     values(m.id,row->>'period',run_id,(row->>'originalCapital')::numeric,(row->>'originalSurcharge')::numeric,
       (row->>'capital')::numeric,(row->>'surcharge')::numeric,cap_ids,late_ids);
 end loop;
 -- Un crédito ya está en el libro: sólo se refleja su cobertura en las fuentes,
 -- sin otra entrada negativa ni otro descuento sobre el saldo.
 credit:=coalesce((actual->>'creditsPreserved')::numeric,0);
 for source_month in select * from app_private.reinstatement_update_months u where u.run_id=apply_update.run_id order by u.period loop
   exit when credit<=0.009;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(source_month.ledger_capital_ids)
     order by l.line_date,l.id for update loop
     exit when credit<=0.009; take:=least(credit,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=pending-take where id=line.id; credit:=credit-take;
   end loop;
   select coalesce(sum(greatest(l.pending,0)),0) into cap_open from public.fee_ledger_lines l where l.id=any(source_month.ledger_capital_ids);
   update public.member_dues_periods set capital_open=cap_open,late_base=least(late_base,cap_open)
     where member_id=m.id and to_char(due_on,'YYYY-MM')=source_month.period;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(source_month.ledger_surcharge_ids)
     order by l.line_date,l.id for update loop
     exit when credit<=0.009; take:=least(credit,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=pending-take where id=line.id; credit:=credit-take;
   end loop;
 end loop;
 delta:=(actual->>'adjustment')::numeric;
 if abs(delta)>0.009 then
   insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
     values(m.id,delta,'reinstatement_update','rf-update:'||md5(p_request),'cuota_social') returning id into book_id;
 end if;
 update public.members set meta=coalesce(meta,'{}')||jsonb_build_object('lastReinstatementDebtUpdate',jsonb_build_object(
   'requestId',p_request,'runId',run_id,'at',now(),'policy',actual->>'policy','periods',actual->'periods','adjustment',delta)),updated_at=now() where id=m.id;
 if public.member_dues_balance(m.id) is distinct from (actual->>'balanceAfter')::numeric then
   raise exception 'El saldo final no coincide con la actualización autorizada.' using errcode='40001'; end if;
 select jsonb_build_object('ledger',coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb),
   'periods',(select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on),'[]'::jsonb) from public.member_dues_periods p where p.member_id=m.id))
   into after_sources from public.fee_ledger_lines l where l.member_number=m.member_number;
 update app_private.reinstatement_update_runs set entry_id=book_id,source_changes=jsonb_build_object('before',before_sources,'after',after_sources) where id=run_id;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload) values(auth.uid(),'reinstatement_debt_updated','members',m.id,
   jsonb_build_object('requestId',p_request,'runId',run_id,'quote',actual,'entryId',book_id,'creditsAppliedAgain',0,'paymentsCreated',0));
 return actual||jsonb_build_object('runId',run_id,'entryId',book_id);
end $$;

-- Mismo cierre transaccional y permisos; se reemplaza sólo la actualización.
create or replace function app_private.reinstatement_snapshot(p_member_id uuid)
returns text language sql stable set search_path='' as $$
 select md5(jsonb_build_object(
   'member',to_jsonb(m),
   'household',(select jsonb_agg(to_jsonb(h) order by h.id) from public.members h
     where h.id=m.id or h.meta->>'familyPrincipalNumber'=m.member_number),
   'ledger',(select jsonb_agg(to_jsonb(l) order by l.id) from public.fee_ledger_lines l where l.member_number=m.member_number),
   'periods',(select jsonb_agg(to_jsonb(d) order by d.due_on) from public.member_dues_periods d where d.member_id=m.id),
   'book',(select jsonb_agg(to_jsonb(e) order by e.id) from public.member_dues_entries e where e.member_id=m.id),
   'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.member_payments p where p.member_id=m.id),
   'imputations',(select jsonb_agg(to_jsonb(i) order by i.id) from public.dues_imputations i where i.member_id=m.id),
   'updates',(select jsonb_agg(to_jsonb(u) order by u.id) from app_private.reinstatement_update_runs u where u.member_id=m.id),
   'updateMonths',(select jsonb_agg(to_jsonb(u) order by u.period,u.run_id) from app_private.reinstatement_update_months u where u.member_id=m.id),
   'cases',(select jsonb_agg(to_jsonb(c) order by c.id) from app_private.reinstatement_cases c where c.member_id=m.id),
   'history',(select to_jsonb(d) from public.inactive_debt_plan d where d.member_id=m.id),
   'runs',(select jsonb_agg(to_jsonb(r) order by r.id) from public.inactive_reinstatement_runs r where r.member_id=m.id),
   'legacyPlan',(select to_jsonb(p) from public.member_payment_plans p where p.member_id=m.id),
   'plan',app_private.reinstatement_plan_json(m.id),
   'tariffs',(select value from public.app_settings where key='member_tiers'),
   'day',public.club_today()
 )::text) from public.members m where m.id=p_member_id
$$;

create or replace function public.preparar_reincorporacion_familiar(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare requested public.members; m public.members; h public.members; hist public.inactive_debt_plan;
  roster jsonb:='[]'; problems text[]:='{}'; why text; update_quote jsonb; periods text[]:='{}';
  can_update boolean:=false; update_reason text:='No hay períodos completos verificados para actualizar automáticamente.';
  tariff numeric; current_plan jsonb; active boolean; only_activation boolean; can_without boolean;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict requested from public.members where id=p_member_id;
 select * into m from public.members where member_number=coalesce(nullif(requested.meta->>'familyPrincipalNumber',''),requested.member_number);
 if not found then raise exception 'No se encuentra el titular de este grupo. Revisá el vínculo familiar.' using errcode='22023'; end if;
 active:=public.member_is_operational(m,public.club_today()); only_activation:=active;
 current_plan:=app_private.reinstatement_plan_json(m.id);
 update_quote:=app_private.reinstatement_update_quote(m.id);
 for h in select * from public.members where id=m.id or meta->>'familyPrincipalNumber'=m.member_number order by (id=m.id) desc,member_number loop
   why:=app_private.reinstatement_block_reason(h,m.member_number);
   roster:=roster||jsonb_build_array(jsonb_build_object('id',h.id,'memberNumber',h.member_number,'name',h.full_name,
     'status',h.status,'tier',h.tier,'balance',h.outstanding_balance,'principal',h.id=m.id,
     'operational',public.member_is_operational(h,public.club_today()),
     'pendingBaja',coalesce(h.meta->'pendingBaja','false'::jsonb),
     'reactivatable',not public.member_is_operational(h,public.club_today()) or nullif(h.meta->>'bajaFecha','') is not null or coalesce(h.meta->'pendingBaja'='true'::jsonb,false),
     'eligible',why is null,'reason',why));
   if h.id=m.id and why is not null then problems:=array_append(problems,why); end if;
 end loop;
 can_without:=m.outstanding_balance<=0.009;
 if active then
   can_without:=can_without or (current_plan->>'status'='active' and coalesce((current_plan->>'overdueAmount')::numeric,0)<=0.009
     and m.outstanding_balance<=coalesce((current_plan->>'remainingFinanced')::numeric,0)+0.009);
   if not can_without then problems:=array_append(problems,'El titular activo tiene deuda exigible: regularizala en su ficha antes de reincorporar integrantes.'); end if;
   update_reason:='El titular ya está activo: se conserva su cuenta y solo vuelven los integrantes seleccionados.';
 else
   problems:=problems||app_private.reinstatement_financial_blockers(m);
   if current_plan->>'status'='active' then problems:=array_append(problems,'Existe un plan de reincorporación vigente. Debe revisarse antes de iniciar otro trámite.'); end if;
   if m.meta->'socialBillingExcluded'='true'::jsonb and not public.user_has_role('superadmin') then
     problems:=array_append(problems,'Superadministración debe cerrar la exclusión de cuota social para volver al circuito normal.'); end if;
   if coalesce((update_quote->>'available')::boolean,false) and coalesce((update_quote->>'creditsPreserved')::numeric,0)>0 then
     problems:=array_remove(problems,'Los períodos abiertos superan el saldo vigente; requiere conciliación.');
   end if;
 end if;
 return jsonb_build_object('requestedMemberId',requested.id,'member',jsonb_build_object('id',m.id,'memberNumber',m.member_number,
   'name',m.full_name,'status',m.status,'tier',m.tier,'balance',m.outstanding_balance,
   'operational',active,'pendingBaja',coalesce(m.meta->'pendingBaja','false'::jsonb),
   'reactivatable',not active or nullif(m.meta->>'bajaFecha','') is not null or coalesce(m.meta->'pendingBaja'='true'::jsonb,false)),
   'household',roster,'snapshot',app_private.reinstatement_snapshot(m.id),'balance',m.outstanding_balance,
   'update',update_quote,
   'canDiscount',not active and (public.user_has_role('superadmin') or public.current_role()::text='superadmin'),
   'blockers',to_jsonb(problems),'plan',current_plan,'activationOnly',only_activation,'canActivateWithoutPayment',can_without);
end $$;

create or replace function public.confirmar_reincorporacion_familiar(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.members; h public.members; hist public.inactive_debt_plan; prior app_private.reinstatement_requests;
 request_key text:=p_payload->>'requestId'; selected_id uuid:=(p_payload->>'memberId')::uuid;
 preview jsonb; ids uuid[]; why text; reason text:=btrim(coalesce(p_payload->>'reason',''));
 cut numeric; payment_amount numeric:=0; before_balance numeric; final_amount numeric; financed numeric;
 aux numeric; updating boolean:=coalesce((p_payload->>'updateDebt')::boolean,false); modes text:=p_payload->>'resolution';
 quote jsonb; periods text[]; agreement_id uuid; case_id uuid:=gen_random_uuid(); plan_id uuid; installment jsonb;
 previous_due date; due date; amount numeric; total numeric:=0; n integer:=0; result jsonb; payment_result jsonb;
 document text; activation_only boolean; any_inactive boolean:=false;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para reincorporar socios.' using errcode='42501'; end if;
 if jsonb_typeof(p_payload) is distinct from 'object' or coalesce(request_key,'') !~ '^[A-Za-z0-9._:-]{8,80}$' then
   raise exception 'Falta una solicitud válida.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('reincorporacion:'||request_key,0));
 select * into prior from app_private.reinstatement_requests where request_id=request_key;
 if found then
   if prior.operation<>'activate' or prior.member_id<>selected_id or prior.payload is distinct from p_payload or prior.actor_id<>auth.uid() then
     raise exception 'La solicitud ya se usó con otros datos.' using errcode='23505'; end if;
   return prior.result||jsonb_build_object('alreadyApplied',true);
 end if;
 if length(reason)<8 or modes not in ('pay','plan') or modes is null then
   raise exception 'Falta motivo o resolución del trámite.' using errcode='22023'; end if;
 if jsonb_typeof(p_payload->'householdIds') is distinct from 'array' then
   raise exception 'Elegí los integrantes que vuelven.' using errcode='22023'; end if;
 select array_agg(x::uuid order by x) into ids from jsonb_array_elements_text(p_payload->'householdIds')x;
 if cardinality(ids) is null or cardinality(ids)=0 or not(selected_id=any(ids))
    or cardinality(ids)<>(select count(distinct x) from unnest(ids)x) then
   raise exception 'Seleccioná el titular y cada integrante una sola vez.' using errcode='22023'; end if;
 -- Todas las operaciones del grupo adquieren los bloqueos en el mismo orden.
 perform 1 from public.members where id=any(ids) order by id for update;
 select * into strict m from public.members where id=selected_id for update;
 if coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then
   raise exception 'El trámite debe confirmarse en la ficha del titular.' using errcode='22023'; end if;
 perform 1 from public.fee_ledger_lines where member_number=m.member_number order by id for update;
 perform 1 from public.member_dues_periods where member_id=m.id order by due_on for update;
 perform 1 from public.inactive_debt_plan where member_id=m.id for update;
 if coalesce(p_payload->>'snapshot','')<>app_private.reinstatement_snapshot(m.id)
   or jsonb_typeof(p_payload->'expectedBalance') is distinct from 'number'
   or (p_payload->>'expectedBalance')::numeric is distinct from m.outstanding_balance then
   raise exception 'La ficha, el grupo o la deuda cambió. Volvé a actualizar la revisión.' using errcode='40001'; end if;
 preview:=public.preparar_reincorporacion_familiar(m.id);
 if not updating and coalesce((preview->'update'->>'available')::boolean,false)
   and coalesce((preview->'update'->>'creditsPreserved')::numeric,0)>0.009 then
   raise exception 'El crédito está en el saldo pero falta reflejarlo en las fuentes. Aplicá la actualización o conciliá el crédito antes de continuar.' using errcode='22023';
 end if;
 if jsonb_array_length(preview->'blockers')>0 then
   raise exception '%',preview->'blockers'->>0 using errcode='22023'; end if;
 foreach selected_id in array ids loop
   select * into h from public.members where id=selected_id;
   if not found then raise exception 'Un integrante ya no existe.' using errcode='40001'; end if;
   why:=app_private.reinstatement_block_reason(h,m.member_number);
   if why is not null then raise exception '%: %',h.full_name,why using errcode='22023'; end if;
   any_inactive:=any_inactive or not public.member_is_operational(h,public.club_today())
     or nullif(h.meta->>'bajaFecha','') is not null or coalesce(h.meta->'pendingBaja'='true'::jsonb,false);
 end loop;
 if not any_inactive then raise exception 'No hay integrantes pendientes seleccionados.' using errcode='22023'; end if;
 before_balance:=m.outstanding_balance;
 activation_only:=coalesce((preview->>'activationOnly')::boolean,false);
 cut:=app_private.reinstatement_money(coalesce(p_payload->'discount'->'amount','0'::jsonb),'descuento');
 if p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb then
   payment_amount:=app_private.reinstatement_money(p_payload->'payment'->'amount','pago'); end if;
 if activation_only then
   if not coalesce((preview->>'canActivateWithoutPayment')::boolean,false) or modes<>'pay' or updating or cut<>0
     or p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb
     or p_payload->'plan' is not null and p_payload->'plan'<>'null'::jsonb then
     raise exception 'El titular ya está activo: se conserva su cuenta y solo vuelven integrantes.' using errcode='22023'; end if;
   perform public.reincorporar_socio(m.id,ids,request_key);
 else
   -- Un intento social externo pendiente se resuelve antes de financiar; evita acreditaciones tardías duplicadas.
   perform 1 from public.mp_intents where member_id=m.id order by id for update;
   if exists(select 1 from public.mp_intents i where i.member_id=m.id and i.kind='dues'
     and coalesce(i.meta->>'chargeScope','cuota_social')='cuota_social'
     and i.status in ('pending','authorized','in_process','approved') and i.applied_at is null
     and i.id::text is distinct from p_payload->'payment'->>'mpIntentId'
     and not coalesce(p_payload->'payment'->>'method'='mercadopago'
       and i.provider_payment_id=btrim(p_payload->'payment'->>'reference'),false)) then
     raise exception 'Hay un pago Mercado Pago social pendiente de resolver antes de reincorporar.' using errcode='22023'; end if;
   if updating then
     if not coalesce((preview->'update'->>'available')::boolean,false) then
       raise exception '%',preview->'update'->>'reason' using errcode='22023'; end if;
     quote:=app_private.apply_reinstatement_update(m.id,request_key,preview->'update');
     select * into strict m from public.members where id=m.id;
   end if;
   if cut>0 then
     if not coalesce((preview->>'canDiscount')::boolean,false) or length(btrim(coalesce(p_payload->'discount'->>'reason','')))<8 then
       raise exception 'El descuento requiere superadministración y respaldo documental.' using errcode='42501'; end if;
     if cut>greatest(m.outstanding_balance,0) then raise exception 'El descuento supera la deuda.' using errcode='22023'; end if;
     select coalesce(round(sum(pending),2),0) into aux from public.fee_ledger_lines where member_number=m.member_number;
     perform public.regularizar_deuda_administrativa(m.id,-cut,m.outstanding_balance,aux,
       'Reincorporación: '||btrim(p_payload->'discount'->>'reason'),'rf-discount:'||md5(request_key));
     if updating then perform app_private.align_reinstatement_update_periods(m.id,request_key); end if;
     select * into strict m from public.members where id=m.id;
   end if;
   final_amount:=greatest(m.outstanding_balance,0);
   financed:=round(final_amount-payment_amount,2);
   if payment_amount>final_amount or (modes='pay' and payment_amount<>final_amount)
     or (payment_amount=0 and p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb) then
     raise exception 'El pago debe coincidir con la deuda final; un saldo cero se confirma sin pago.' using errcode='22023'; end if;
   if modes='plan' then
     if financed<=0 then raise exception 'El plan necesita deuda positiva pendiente.' using errcode='22023'; end if;
     if jsonb_typeof(p_payload->'plan'->'installments') is distinct from 'array'
       or jsonb_array_length(p_payload->'plan'->'installments') not between 1 and 24
       or length(btrim(coalesce(p_payload->'plan'->>'documentReference','')))<8
       or length(btrim(coalesce(p_payload->'plan'->>'conditions','')))<8 then
       raise exception 'El plan necesita de 1 a 24 cuotas y respaldo documental con sus condiciones.' using errcode='22023'; end if;
     for installment in select value from jsonb_array_elements(p_payload->'plan'->'installments') loop
       amount:=app_private.reinstatement_money(installment->'amount','cuota del plan');
       if coalesce(installment->>'dueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
         raise exception 'Vencimiento de plan inválido.' using errcode='22023'; end if;
       due:=(installment->>'dueOn')::date;
       if amount<=0 or due<public.club_today() or due is null or (previous_due is not null and due<=previous_due) then
         raise exception 'Las cuotas deben ser positivas, futuras o de hoy y tener vencimientos crecientes.' using errcode='22023'; end if;
       previous_due:=due; total:=round(total+amount,2);
     end loop;
     if total<>financed then raise exception 'El calendario no suma la deuda que queda por financiar.' using errcode='22023'; end if;
   elsif p_payload->'plan' is not null and p_payload->'plan'<>'null'::jsonb then
     raise exception 'El pago total no crea un plan.' using errcode='22023';
   end if;
   document:=case when modes='plan' then btrim(p_payload->'plan'->>'documentReference') else reason end;
   agreement_id:=public.register_inactive_reinstatement_agreement(m.id,'RF:'||request_key,'aprobado',final_amount,
     document,public.club_today(),case when modes='plan' then btrim(p_payload->'plan'->>'conditions') else reason end,'{}',m.member_number);
   update public.inactive_reinstatement_agreements set original_amount=before_balance,authorized_discount=cut,
     installments=case when modes='plan' then jsonb_array_length(p_payload->'plan'->'installments') else null end,
     valid_from=public.club_today(),valid_to=case when modes='plan' then previous_due else public.club_today() end,
     covered_concept='cuota_social' where id=agreement_id;
   insert into app_private.reinstatement_cases(id,member_id,request_id,agreement_id,balance_before,final_amount,discount,household_ids,created_by)
     values(case_id,m.id,request_key,agreement_id,before_balance,final_amount,cut,ids,auth.uid());
   if updating then
     perform app_private.capture_updated_reinstatement_debt(case_id,m,final_amount);
   else
     perform app_private.capture_reinstatement_debt(case_id,m,final_amount);
   end if;
   if payment_amount>0 then payment_result:=app_private.post_reinstatement_payment(m.id,p_payload->'payment',request_key,case_id); end if;
   if modes='plan' then
     insert into app_private.reinstatement_plans(case_id,member_id,agreement_id,original_amount)
       values(case_id,m.id,agreement_id,financed) returning id into plan_id;
     for installment in select value from jsonb_array_elements(p_payload->'plan'->'installments') loop
       n:=n+1; insert into app_private.reinstatement_installments(plan_id,number,due_on,amount)
       values(plan_id,n,(installment->>'dueOn')::date,(installment->>'amount')::numeric);
     end loop;
     update public.inactive_reinstatement_agreements set status='vigente' where id=agreement_id;
   end if;
   perform public.reincorporar_socio(m.id,ids,request_key);
   if modes='pay' then update public.inactive_reinstatement_agreements set status='cumplido' where id=agreement_id; end if;
 end if;
 foreach selected_id in array ids loop
   select * into strict h from public.members where id=selected_id;
   if public.member_is_operational(h,public.club_today()) and nullif(h.meta->>'bajaFecha','') is not null then
     update public.members set meta=(meta-'bajaFecha')||jsonb_build_object('reinstatementHistory',
       coalesce(meta->'reinstatementHistory','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
         'bajaFecha',meta->>'bajaFecha','bajaMotivo',meta->>'bajaMotivo','at',now(),'by',auth.uid(),'cancelledFutureBaja',true)))
       where id=selected_id;
   end if;
   update public.members set meta=(coalesce(meta,'{}')-array['reactivateCuotas','reactivateMonto','reactivateDiscount','reactivateDiscountDetail'])
      ||jsonb_build_object('pendingBaja',false,'reincorporationRequestId',request_key)
      ||case when meta->'socialBillingExcluded'='true'::jsonb then jsonb_build_object('socialBillingExcluded',false) else '{}'::jsonb end
     where id=selected_id and not (activation_only and selected_id=m.id and nullif(h.meta->>'bajaFecha','') is null
       and coalesce(h.meta->'pendingBaja','false'::jsonb)='false'::jsonb);
   select * into strict h from public.members where id=selected_id;
   if not public.member_is_operational(h,public.club_today()) then raise exception 'El grupo no quedó operativo; se canceló el trámite.'; end if;
 end loop;
 result:=jsonb_build_object('alreadyApplied',false,'memberId',m.id,'householdIds',ids,'balanceBefore',before_balance,
   'balanceAfter',public.member_dues_balance(m.id),'discount',cut,'payment',payment_result,
   'plan',case when plan_id is not null or activation_only then app_private.reinstatement_plan_json(m.id) else null end,'operational',true,'debtUpdate',case when updating then quote else null end);
 insert into app_private.reinstatement_requests(request_id,member_id,operation,payload,result,actor_id)
   values(request_key,m.id,'activate',p_payload,result,auth.uid());
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   values(auth.uid(),'family_reinstatement_complete','members',m.id,result||jsonb_build_object('requestId',request_key,'reason',reason));
 return result;
end $$;

revoke all on function app_private.reinstatement_update_ledger_kind(public.fee_ledger_lines),
 app_private.reinstatement_update_quote(uuid),app_private.reinstatement_update_sources(uuid,uuid,text,text,text[],numeric,numeric,text),
 app_private.apply_reinstatement_update(uuid,text,jsonb),app_private.align_reinstatement_update_periods(uuid,text),
 app_private.capture_updated_reinstatement_debt(uuid,public.members,numeric) from public,anon,authenticated;
revoke all on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb) from public,anon;
grant execute on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb) to authenticated;
notify pgrst,'reload schema';
