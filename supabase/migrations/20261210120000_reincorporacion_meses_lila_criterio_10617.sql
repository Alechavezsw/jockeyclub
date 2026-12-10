-- Reincorporación de socios migrados de LILA: la actualización de deuda toma
-- todos los meses del detalle «Deudas mes a mes» (criterio autorizado con el 10617):
--   * cada mes adeudado hasta la baja vale la cuota de reincorporación vigente
--     ($70.000; desde octubre de 2026, $7.000 de recargo si ya venció);
--   * un mes que LILA acumuló cuenta como un mes, no como varias cuotas;
--   * los meses posteriores a la fecha de baja no se cobran;
--   * los recargos históricos de LILA no se suman;
--   * el saldo a favor sin imputar de LILA se descuenta una sola vez;
--   * un pago parcial de LILA conserva su remanente real.
-- Quedan afuera las marcas non_social y after_baja (saldo con otros cargos).
-- Sólo aplica a cuentas que siguen exactamente como se migraron (una única
-- apertura igual al saldo, sin pagos, cuotas, fuentes pendientes ni trámites
-- registrados después en Connect; por eso ningún mes puede estar cubierto por un
-- pago y no hace falta consultarlo mes a mes). Cualquier otra cuenta sigue con la
-- cotización anterior sin cambios.

create or replace function app_private.reinstatement_lila_rebuild_quote(p_member uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare m public.members; h public.inactive_debt_plan; book_count integer; opening numeric; baja date; today date;
 diff numeric; credit numeric; dropped_surcharge numeric; item jsonb; ym text; due date; cap numeric;
 rows jsonb:='[]'; chosen text[]:='{}'; capital_total numeric:=0; surcharge_total numeric:=0; original_sum numeric:=0;
 new_cap numeric; new_surcharge numeric; state text; note text; last_index integer; idx integer:=0; problems text[]:='{}';
 history_capital numeric; history_count integer; distinct_count integer;
begin
 select * into strict m from public.members where id=p_member;
 select * into h from public.inactive_debt_plan where member_id=m.id;
 if not found or h.klass in ('D','E') or coalesce(h.flags,'{}') && array['non_social','after_baja'] then return null; end if;
 today:=public.club_today();
 if m.outstanding_balance<=0.009 or public.member_is_operational(m,today) then return null; end if;

 -- La cuenta sigue tal cual se migró: nada registrado después en Connect.
 select count(*),max(e.amount) filter(where e.kind='opening' and e.source='opening:'||m.id::text)
   into book_count,opening from public.member_dues_entries e where e.member_id=m.id;
 if book_count<>1 or opening is distinct from m.outstanding_balance
   or public.member_dues_balance(m.id) is distinct from m.outstanding_balance then return null; end if;
 if exists(select 1 from public.member_payments p where p.member_id=m.id)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id)
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0.009)
   or exists(select 1 from public.dues_imputations i where i.member_id=m.id)
   or exists(select 1 from public.inactive_reinstatement_runs r where r.member_id=m.id)
   or exists(select 1 from public.inactive_reinstatement_periods r where r.member_id=m.id)
   or exists(select 1 from app_private.reinstatement_cases c where c.member_id=m.id)
   or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id)
   or m.meta ? 'lastInactiveRegularization' or m.meta ? 'historicalDuesReconstruction' then return null; end if;

 -- El detalle mensual de LILA explica todo el capital, un renglón por mes.
 select count(*),count(distinct x->>'period'),coalesce(sum((x->>'capital')::numeric),0)
   into history_count,distinct_count,history_capital from jsonb_array_elements(coalesce(h.periods,'[]'))x;
 if history_count=0 or distinct_count<>history_count or abs(history_capital-h.original_capital)>0.009
   or exists(select 1 from jsonb_array_elements(h.periods)x where x->>'evidence' is distinct from 'deudas-mes'
     or coalesce(x->>'lineKind','') not in ('monthly','partial','accumulated')
     or coalesce(x->>'period','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or x->>'period'>to_char(today,'YYYY-MM')
     or coalesce((x->>'capital')::numeric,0)<=0) then return null; end if;

 -- Saldo menor que LILA = saldo a favor sin imputar (se descuenta una vez).
 -- Saldo mayor que LILA = hay otro cargo: no se reconstruye.
 diff:=round(h.original_capital+h.original_surcharge-coalesce(h.credits_applied,0)-m.outstanding_balance,2);
 if diff< -0.009 then return null; end if;
 credit:=round(coalesce(h.credits_applied,0)+diff,2);
 dropped_surcharge:=round(m.outstanding_balance+credit-h.original_capital,2);
 if dropped_surcharge< -0.009 then return null; end if;

 baja:=public.member_calendar_date(m.meta->>'bajaFecha');
 for item in select value from jsonb_array_elements(h.periods) order by value->>'period' loop
   ym:=item->>'period'; due:=(ym||'-10')::date; cap:=(item->>'capital')::numeric; idx:=idx+1;
   if baja is not null and due>baja then
     state:='excluded'; new_cap:=0; new_surcharge:=0;
     note:='Posterior a la baja del '||to_char(baja,'DD/MM/YYYY')||': no se cobra.';
   elsif item->>'lineKind'='partial' then
     state:='partial'; new_cap:=cap; new_surcharge:=0; note:='LILA registra un pago parcial: se conserva el remanente real.';
   else
     state:='full'; new_cap:=70000; new_surcharge:=case when ym>='2026-10' and due<today then 7000 else 0 end;
     note:=case when item->>'lineKind'='accumulated' then 'LILA acumuló este importe en el mes; se toma como una sola cuota de $70.000.'
       when ym<'2026-10' then 'Cuota anterior a octubre de 2026: capital $70.000 sin recargo nuevo.'
       when due<today then 'Capital $70.000 y recargo del mes $7.000.'
       else 'Capital $70.000; el recargo empieza el día 11.' end;
     chosen:=array_append(chosen,ym);
   end if;
   if state in ('full','partial') then last_index:=idx-1; end if;
   capital_total:=capital_total+new_cap; surcharge_total:=surcharge_total+new_surcharge; original_sum:=original_sum+cap;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status',state,'source','history',
     'originalCapital',cap,'originalSurcharge',0,'originalTotal',cap,
     'capital',new_cap,'surcharge',new_surcharge,'total',new_cap+new_surcharge,'adjustment',new_cap+new_surcharge-cap,
     'reason',note,'ledgerCapitalIds','[]'::jsonb,'ledgerSurchargeIds','[]'::jsonb,'periodDueOns','[]'::jsonb));
 end loop;
 if cardinality(chosen)=0 then return null; end if;

 -- Los recargos de LILA se muestran en el último mes cobrable y no se suman.
 if dropped_surcharge>0.009 then
   item:=rows->last_index;
   rows:=jsonb_set(rows,array[last_index::text],item||jsonb_build_object('originalSurcharge',dropped_surcharge,
     'originalTotal',(item->>'originalCapital')::numeric+dropped_surcharge,
     'adjustment',(item->>'total')::numeric-(item->>'originalCapital')::numeric-dropped_surcharge,
     'reason',(item->>'reason')||' Incluye $ '||replace(replace(replace(to_char(dropped_surcharge,'FM999,999,990.00'),',','#'),'.',','),'#','.')
       ||' de recargos históricos de LILA, que no se suman.'));
   original_sum:=original_sum+dropped_surcharge;
 end if;
 if credit>capital_total+surcharge_total+0.009 then
   problems:=array_append(problems,'El saldo a favor de LILA supera la deuda reconstruida; requiere conciliación.'); end if;

 return jsonb_build_object('policy','reinstatement_70000_oct2026_lila','available',cardinality(problems)=0,
   'balanceAfter',round(capital_total+surcharge_total-credit,2),'adjustment',round(capital_total+surcharge_total-original_sum,2),
   'periods',chosen,'rows',rows,'capitalTotal',capital_total,'surchargeTotal',surcharge_total,
   'unallocatedBalance',0,'creditsPreserved',credit,
   'reason',case when cardinality(problems)>0 then problems[1]
     else 'Actualización de reincorporación con los meses de LILA: cuota vigente por mes hasta la baja, sin recargos históricos'
       ||case when credit>0 then ' y con el saldo a favor descontado una vez.' else '.' end end,
   'historyOpeningVerified',true);
end $$;
revoke all on function app_private.reinstatement_lila_rebuild_quote(uuid) from public,anon,authenticated;

-- La cotización general consulta primero la reconstrucción LILA. Si no aplica
-- (devuelve null), sigue exactamente igual que antes.
do $integrate$
declare definition text; needle text;
begin
 definition:=pg_get_functiondef('app_private.reinstatement_update_quote(uuid)'::regprocedure);
 if position('-- reinstatement_lila_rebuild_v1' in definition)=0 then
   needle:='select * into h from public.inactive_debt_plan where member_id=m.id;';
   if position(needle in definition)=0 then raise exception 'Revisar la cotización antes de instalar la reconstrucción LILA.'; end if;
   execute replace(definition,needle,needle||$body$
 -- reinstatement_lila_rebuild_v1
 declare rebuilt jsonb := app_private.reinstatement_lila_rebuild_quote(m.id);
 begin
   if rebuilt is not null then return rebuilt; end if;
 end;$body$);
 end if;
end $integrate$;
