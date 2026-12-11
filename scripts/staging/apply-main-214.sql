begin;
do $guard$ begin if not exists(select 1 from app_private.connect_lab_environment where project_ref='rkvjhezmkluimwoazpzo') then raise exception 'Only Connect lab is authorized'; end if; end $guard$;
-- Política autorizada: reincorporación a $70.000 por mes completo, sin mora.
-- Sólo cambia el trámite confirmado; no reabre pagos ni modifica otros activos.
do $migration$
declare def text; target text; change record;
begin
 foreach target in array array['app_private.reinstatement_update_quote(uuid)',
   'app_private.reinstatement_lila_rebuild_quote(uuid)',
   'app_private.reinstatement_manual_update_quote(uuid,jsonb)'] loop
   def:=pg_get_functiondef(target::regprocedure);
   if position('reinstatement_uniform_70000_v1' in def)>0 then continue; end if;
   if target like '%manual_update%' then
     if position('late:=case when' in def)=0 then raise exception 'Revisar cotización manual'; end if;
     def:=replace(def,'cap not in (40000,70000)','cap <> 70000');
     def:=replace(def,'La cuota debe ser de $40.000 o $70.000','La cuota de reincorporación debe ser de $70.000');
     def:=replace(def,'late:=case when ym>=''2026-10'' and due<today then round(cap*0.10,2) else 0 end;',
       'late:=0; -- reinstatement_uniform_70000_v1');
   else
     if position('new_surcharge:=case when' in def)=0 then raise exception 'Revisar cotización automática'; end if;
     def:=regexp_replace(def,'new_surcharge:=case when ym>=''2026-10'' and due<(public.club_today\(\)|today) then 7000 else 0 end;',
       'new_surcharge:=0; -- reinstatement_uniform_70000_v1');
     def:=replace(def,'new_cap:=cap; new_surcharge:=surcharge;', 'new_cap:=cap; new_surcharge:=0;');
     def:=replace(def,'Capital $70.000 y recargo del mes $7.000; no se duplica el recargo registrado.', 'Cuota de reincorporación: $70.000 sin recargo.');
     def:=replace(def,'Capital $70.000 y recargo del mes $7.000.', 'Cuota de reincorporación: $70.000 sin recargo.');
     def:=replace(def,'Capital $70.000; el recargo empieza el día 11.', 'Cuota de reincorporación: $70.000 sin recargo.');
   end if;
   if position('reinstatement_uniform_70000_v1' in def)=0 then raise exception 'No se reconoció %',target; end if;
   execute def;
 end loop;

 def:=pg_get_functiondef('public.confirmar_reincorporacion_familiar(jsonb)'::regprocedure);
 if position('reinstatement_uniform_confirmation_v1' in def)>0 then return; end if;
 for change in select * from (values
   ($old$if jsonb_array_length(preview->'blockers')>0 then$old$,
    $new$-- reinstatement_uniform_confirmation_v1
 if not coalesce((preview->>'activationOnly')::boolean,false)
   and coalesce((preview->'update'->>'available')::boolean,false) and not updating then
   raise exception 'Aplicá la actualización de reincorporación a $70.000 sin recargo.' using errcode='22023';
 end if;
 if jsonb_array_length(preview->'blockers')>0 then$new$),
   ($old$if activation_only or updating or cut<>0 or before_balance<=0$old$,
    $new$if activation_only or cut<>0 or before_balance<=0$new$),
   ($old$if not updating or modes not in ('pay','plan') then$old$,
    $new$if not updating or modes not in ('pay','plan','administrative') then$new$),
   ($old$Las cuotas agregadas requieren aplicar la actualización y pagar o financiar.$old$,
    $new$Las cuotas agregadas requieren aplicar la actualización de reincorporación.$new$),
   ($old$ foreach selected_id in array ids loop
   select * into strict h$old$,
    $new$ -- El saldo que queda pendiente conserva el monto acordado al volver a Caja.
 if modes='administrative' and updating then
   perform app_private.freeze_reinstatement_update(m.id,request_key);
 end if;
 foreach selected_id in array ids loop
   select * into strict h$new$)
 ) as changes(original,replacement) loop
   if cardinality(string_to_array(def,change.original))<>2 then
     raise exception 'Revisar confirmación: %',left(change.original,100);
   end if;
   def:=replace(def,change.original,change.replacement);
 end loop;
 execute def;
end $migration$;

-- Usa la protección existente por socio y período: no afecta cuotas futuras.
create or replace function app_private.freeze_reinstatement_update(p_member uuid,p_request text)
returns void language plpgsql set search_path='' as $fn$
declare agreement uuid; total numeric;
begin
 if auth.uid() is null or not public.can_operate_inactive_reinstatement() then
   raise insufficient_privilege;
 end if;
 select sum(p.capital_open) into total from public.member_dues_periods p
 join app_private.reinstatement_update_months u on u.member_id=p.member_id and u.period=to_char(p.due_on,'YYYY-MM')
 join app_private.reinstatement_update_runs r on r.id=u.run_id and r.request_id=p_request
 where p.member_id=p_member and p.capital_open>0.009;
 if coalesce(total,0)<=0.009 then return; end if;
 insert into public.member_dues_frozen_agreements(member_id,original_amount,authorized_by,authorized_by_label,note)
 values(p_member,total,auth.uid(),'Administración','Reincorporación $70.000 sin recargo: '||p_request)
 returning id into agreement;
 insert into public.member_dues_frozen_periods(agreement_id,member_id,due_on,capital_authorized)
 select agreement,p.member_id,p.due_on,p.capital_open from public.member_dues_periods p
 join app_private.reinstatement_update_months u on u.member_id=p.member_id and u.period=to_char(p.due_on,'YYYY-MM')
 join app_private.reinstatement_update_runs r on r.id=u.run_id and r.request_id=p_request
 where p.member_id=p_member and p.capital_open>0.009;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
 values(auth.uid(),'reinstatement_amount_preserved','members',p_member,
   jsonb_build_object('requestId',p_request,'agreementId',agreement,'amount',total,'noSurcharge',true));
end $fn$;
revoke all on function app_private.freeze_reinstatement_update(uuid,text) from public,anon,authenticated;
notify pgrst,'reload schema';

commit;
