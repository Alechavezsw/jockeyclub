-- Agregar cuotas en el borrador de reincorporación: el servidor cotiza y
-- aplica en la misma transacción existente. Nunca se registra un pago al cotizar.
create or replace function app_private.reinstatement_manual_update_quote(p_member uuid,p_additions jsonb)
returns jsonb language plpgsql stable set search_path='' as $fn$
declare
 m public.members; q jsonb; r jsonb; a jsonb; rows jsonb:='[]'; new_rows jsonb:='[]';
 canonical jsonb:='[]'; seen text[]:='{}'; periods jsonb; ym text; due date;
 cap numeric; included numeric; late numeric; reason text; baja date; today date:=public.club_today();
 capital_sum numeric:=0; late_sum numeric:=0; included_sum numeric:=0; available_capital numeric:=0;
 delta numeric; unallocated numeric; used numeric; remaining numeric;
begin
 if jsonb_typeof(p_additions) is distinct from 'array' or jsonb_array_length(p_additions)>60 then
   raise exception 'Elegí hasta 60 cuotas adicionales por trámite.' using errcode='22023'; end if;
 q:=app_private.reinstatement_update_quote(p_member);
 if jsonb_array_length(p_additions)=0 then return q; end if;
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise insufficient_privilege; end if;
 select * into strict m from public.members where id=p_member;
 if public.member_is_operational(m,today) or m.tier not in ('socio_individual','socio_familiar')
   or public.member_is_dues_exempt(m) or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then
   raise exception 'Las cuotas manuales se agregan sólo a la cuenta titular individual o familiar en reincorporación.' using errcode='22023'; end if;
 if public.member_dues_balance(m.id) is distinct from m.outstanding_balance or m.outstanding_balance<0
   or (not coalesce((q->>'available')::boolean,false) and q->>'reason' is distinct from 'No hay meses impagos completos comprobados para actualizar.') then
   raise exception 'La actualización original requiere revisión antes de agregar meses.' using errcode='22023'; end if;
 baja:=public.member_calendar_date(m.meta->>'bajaFecha');
 select coalesce(sum((x->>'originalCapital')::numeric),0) into available_capital
   from jsonb_array_elements(coalesce(q->'rows','[]'))x where x->>'status'='unallocated';
 for a in select value from jsonb_array_elements(p_additions) order by value->>'period' loop
   ym:=a->>'period'; reason:=btrim(coalesce(a->>'reason',''));
   if jsonb_typeof(a) is distinct from 'object' or coalesce(ym,'') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or ym<'1901-01' or ym>to_char(today,'YYYY-MM') or length(reason) not between 8 and 1000
     or jsonb_typeof(a->'capital') is distinct from 'number' or jsonb_typeof(a->'included') is distinct from 'number' then
     raise exception 'Indicá mes transcurrido, tarifa y respaldo de cada cuota agregada.' using errcode='22023'; end if;
   due:=(ym||'-10')::date;
   cap:=(a->>'capital')::numeric; included:=(a->>'included')::numeric;
   if cap not in (40000,70000) or included<0 or included>cap or included<>round(included,2) then
     raise exception 'La cuota debe ser de $40.000 o $70.000; el importe ya incluido debe ser válido.' using errcode='22023'; end if;
   -- Se puede incluir el mes del regreso, pero no los meses intermedios de baja.
   if baja is not null and due>baja and ym<>to_char(today,'YYYY-MM') then
     raise exception 'El mes % es posterior a la baja y anterior al regreso.',ym using errcode='22023'; end if;
   if ym=any(seen)
     or exists(select 1 from jsonb_array_elements(coalesce(q->'rows','[]')) x where x->>'period'=ym)
     or exists(select 1 from public.member_dues_periods d where d.member_id=m.id and to_char(d.due_on,'YYYY-MM')=ym)
     or exists(select 1 from public.dues_period_adjustments d where d.member_id=m.id and d.voided_at is null and to_char(d.due_on,'YYYY-MM')=ym)
     or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and to_char(l.line_date,'YYYY-MM')=ym
       and app_private.reinstatement_update_ledger_kind(l) is not null)
     or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id and u.period=ym)
     or exists(select 1 from public.inactive_reinstatement_periods u where u.member_id=m.id and u.period=ym)
     or public.member_social_month_fully_covered(m.id,ym)
     or public.cobro_due_already_paid(m.id,due)
     or public.cobro_due_has_payment_evidence(m.id,due)
     or exists(select 1 from public.cobro_admin_clear_rows(m.meta) c where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons))
     or exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
       where i.member_id=m.id and to_char(i.due_on,'YYYY-MM')=ym and i.voided_at is null
         and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded'))
     or exists(select 1 from public.member_payments p
       cross join lateral jsonb_array_elements(case when jsonb_typeof(p.meta->'periodDueOns')='array' then p.meta->'periodDueOns' else '[]'::jsonb end) x
       where p.member_id=m.id and nullif(p.meta->>'voidedAt','') is null
         and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded')
         and left(coalesce(x->>'dueOn',x->>'date',trim(both '"' from x::text)),7)=ym) then
     raise exception 'El mes % ya tiene registro, pago o regularización. No se agrega otra cuota.',ym using errcode='22023'; end if;
   -- Un antecedente mensual bloqueado/ambiguo no se transforma en otra deuda
   -- sin que el operador identifique qué parte ya estaba incluida en el saldo.
   if exists(select 1 from public.inactive_debt_plan h cross join lateral jsonb_array_elements(coalesce(h.periods,'[]')) x
       where h.member_id=m.id and x->>'period'=ym) and included<=0 then
     raise exception 'El mes % ya aparece en el antecedente. Identificá su importe incluido en el saldo antes de agregarlo.',ym using errcode='22023'; end if;
   included_sum:=included_sum+included;
   if included_sum>available_capital then
     raise exception 'El importe ya incluido supera el capital sin período disponible.' using errcode='22023'; end if;
   late:=case when ym>='2026-10' and due<today then round(cap*0.10,2) else 0 end;
   seen:=array_append(seen,ym); capital_sum:=capital_sum+cap; late_sum:=late_sum+late;
   canonical:=canonical||jsonb_build_array(jsonb_build_object('period',ym,'capital',cap,'included',included,'reason',reason));
   new_rows:=new_rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status','full','source','manual',
     'originalCapital',included,'originalSurcharge',0,'originalTotal',included,
     'capital',cap,'surcharge',late,'total',cap+late,'adjustment',cap+late-included,
     'reason','Cuota agregada por Administración. '||reason,'ledgerCapitalIds','[]'::jsonb,
     'ledgerSurchargeIds','[]'::jsonb,'periodDueOns','[]'::jsonb));
 end loop;
 remaining:=included_sum;
 for r in select value from jsonb_array_elements(coalesce(q->'rows','[]')) loop
   if r->>'status'='unallocated' then
     used:=least(remaining,(r->>'originalCapital')::numeric); remaining:=remaining-used;
     r:=r||jsonb_build_object('originalCapital',(r->>'originalCapital')::numeric-used,
       'originalTotal',(r->>'originalTotal')::numeric-used,'capital',(r->>'capital')::numeric-used,
       'total',(r->>'total')::numeric-used);
     if (r->>'total')::numeric<=0.009 then continue; end if;
   end if;
   rows:=rows||jsonb_build_array(r);
 end loop;
 select coalesce(jsonb_agg(x order by x->>'period' nulls last),'[]') into rows
   from jsonb_array_elements(rows||new_rows)x;
 select coalesce(jsonb_agg(to_jsonb(p) order by p),'[]') into periods
   from (select distinct x as p from jsonb_array_elements_text(coalesce(q->'periods','[]'))x union select unnest(seen))v;
 delta:=capital_sum+late_sum-included_sum;
 unallocated:=(q->>'unallocatedBalance')::numeric-included_sum;
 q:=q||jsonb_build_object('available',true,'rows',rows,'periods',periods,'manualAdditions',canonical,
   'manualIncluded',included_sum,'capitalTotal',(q->>'capitalTotal')::numeric+capital_sum,
   'surchargeTotal',(q->>'surchargeTotal')::numeric+late_sum,
   'unallocatedBalance',unallocated,'adjustment',(q->>'adjustment')::numeric+delta,
   'balanceAfter',(q->>'balanceAfter')::numeric+delta,
   'reason','Actualización por meses comprobados y cuotas adicionales respaldadas. Sólo se aplica al confirmar.');
 return q||jsonb_build_object('manualQuoteHash',md5(q::text));
end $fn$;

-- Trasladar exclusivamente capital sin mes ya reconocido; no es un pago ni
-- una condonación. El run existente conserva las fuentes anteriores y nuevas.
create or replace function app_private.reinstatement_move_manual_opening(p_member uuid,p_amount numeric)
returns void language plpgsql set search_path='' as $fn$
declare m public.members; l record; remaining numeric:=p_amount; take numeric;
begin
 if remaining<=0.009 then return; end if;
 select * into strict m from public.members where id=p_member;
 for l in select f.id,f.pending from public.fee_ledger_lines f where f.member_number=m.member_number
   and (f.line_date is null or f.line_date<=date '1900-01-10') and f.pending>0.009
   and concat_ws(' ',f.type_label,f.description,f.source) ~* '(connect_admin_reconciliation|ajuste administrativo|saldo anterior|saldo histórico|apertura)'
   and concat_ws(' ',f.type_label,f.description) !~* '(tenis|pileta|colonia|reserva|inscrip|recargo|inter[eé]s|contraajuste|reclasific|sin ingreso)'
   order by f.id for update loop
   exit when remaining<=0.009;
   take:=least(remaining,l.pending); remaining:=remaining-take;
   update public.fee_ledger_lines set pending=pending-take where id=l.id;
 end loop;
 -- El saldo puede existir sólo en el asiento de apertura, sin auxiliar.
 -- Si también tiene un período centinela, reducir su remanente sin crear pago.
 remaining:=p_amount;
 for l in select d.due_on,d.capital_open from public.member_dues_periods d where d.member_id=m.id
   and d.due_on<=date '1900-01-10' and d.capital_open>0.009 order by d.due_on for update loop
   exit when remaining<=0.009;
   take:=least(remaining,l.capital_open); remaining:=remaining-take;
   update public.member_dues_periods set capital_open=capital_open-take,late_base=least(late_base,capital_open-take)
     where member_id=m.id and due_on=l.due_on;
 end loop;
end $fn$;

-- Misma consulta autorizada y mismo snapshot; ningún efecto en las cuentas.
create or replace function public.cotizar_cuotas_reincorporacion(p_member_id uuid,p_additions jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $fn$
declare p jsonb;
begin
 p:=public.preparar_reincorporacion_familiar(p_member_id);
 if jsonb_array_length(coalesce(p->'blockers','[]'))>0 or coalesce((p->>'activationOnly')::boolean,false)
   or coalesce((p->>'needsFamilyReview')::boolean,false) then
   raise exception 'Revisá primero la cuenta del titular y su grupo.' using errcode='22023'; end if;
 return p||jsonb_build_object('update',app_private.reinstatement_manual_update_quote((p->'member'->>'id')::uuid,p_additions));
end $fn$;

-- La cotización adicional debe coincidir de nuevo dentro del cierre atómico.
-- No cambia el contrato de los trámites sin cuotas manuales.
do $patch$
declare def text; needle text;
begin
 def:=pg_get_functiondef('app_private.apply_reinstatement_update(uuid,text,jsonb)'::regprocedure);
 if position('reinstatement_manual_update_quote' in def)=0 then
   needle:='actual:=app_private.reinstatement_update_quote(m.id);';
   if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar cotización al aplicar.'; end if;
   def:=replace(def,needle,'actual:=app_private.reinstatement_manual_update_quote(m.id,coalesce(p_quote->''manualAdditions'',''[]''));');
   needle:='values(run_id,p_request,m.id,actual,auth.uid());';
   if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar inicio de auditoría.'; end if;
   def:=replace(def,needle,needle||E'\n if coalesce((actual->>''manualIncluded'')::numeric,0)>0 then\n   perform app_private.reinstatement_move_manual_opening(m.id,(actual->>''manualIncluded'')::numeric);\n end if;');
   needle:='if cardinality(dates)>1 then';
   if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar fuentes del mes.'; end if;
   def:=replace(def,needle,$body$
   if row->>'source'='manual' then
     update public.fee_ledger_lines set source='connect_reinstatement_manual_month',
       description=left(row->>'reason',1000) where id=any(cap_ids||late_ids);
   end if;
   $body$||needle);
   execute def;
 end if;
 def:=pg_get_functiondef('public.confirmar_reincorporacion_familiar(jsonb)'::regprocedure);
 if position('reinstatement_manual_update_quote' in def)=0 then
   needle:='preview:=public.preparar_reincorporacion_familiar(m.id);';
   if cardinality(string_to_array(def,needle))<>2 then raise exception 'Revisar cotización del cierre.'; end if;
   def:=replace(def,needle,needle||$body$
 if p_payload ? 'manualAdditions' then
   if jsonb_typeof(p_payload->'manualAdditions') is distinct from 'array' then
     raise exception 'Revisá las cuotas adicionales.' using errcode='22023'; end if;
   if jsonb_array_length(p_payload->'manualAdditions')>0 then
     if not updating or modes not in ('pay','plan') then
       raise exception 'Las cuotas agregadas requieren aplicar la actualización y pagar o financiar.' using errcode='22023'; end if;
     quote:=app_private.reinstatement_manual_update_quote(m.id,p_payload->'manualAdditions');
     if quote->>'manualQuoteHash' is distinct from p_payload->>'manualQuoteHash' then
       raise exception 'La cotización de las cuotas agregadas cambió. Volvé a consultar.' using errcode='40001'; end if;
     preview:=preview||jsonb_build_object('update',quote);
   end if;
 end if;
$body$);
   execute def;
 end if;
end $patch$;
revoke all on function app_private.reinstatement_manual_update_quote(uuid,jsonb),
 app_private.reinstatement_move_manual_opening(uuid,numeric) from public,anon,authenticated;
revoke all on function public.cotizar_cuotas_reincorporacion(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.cotizar_cuotas_reincorporacion(uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
