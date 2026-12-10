-- Temporada 2026/27: noviembre es inscripción y anticipo, primera cuota diciembre.
-- La fecha real del cobro, sus importes, asientos y referencias nunca se modifican.
-- Una diferencia efectivamente cobrada se conserva como anticipo documentado.

-- Permitir únicamente el remanente de un pago CONFIRMADO cuyo anticipo está
-- respaldado por una rectificación de auditoría de esta migración. Los excesos
-- nuevos o sin respaldo siguen bloqueados. Cuando se genera el mes siguiente,
-- la imputación FIFO consume el anticipo en las cuotas sin cobrarlo otra vez.
do $patch$
declare def text; old text; replacement text;
begin
 def:=pg_get_functiondef('app_private.colonia_open_items(uuid,date,uuid)'::regprocedure);
 if position('colonia_november_advance' in def)>0 then return; end if;
 old:=$old$    if remainder>0 then raise exception 'Colonia requiere conciliar un pago anterior con sus cargos.' using errcode='JC001'; end if;$old$;
 replacement:=$new$    if remainder>0 and not (
      pay.status='confirmed' and exists(
        select 1 from public.colonia_audit_logs a
        where a.action='colonia_november_advance' and a.entity_type='colonia_payments' and a.entity_id=pay.id
          and a.payload->>'enrollmentId'=p_enrollment::text
          and (a.payload->>'amount')::numeric>=remainder
      )
    ) then raise exception 'Colonia requiere conciliar un pago anterior con sus cargos.' using errcode='JC001'; end if;$new$;
 if cardinality(string_to_array(def,old))<>2 then raise exception 'Revisar versión del submayor de Colonia.'; end if;
 execute replace(def,old,replacement);
end $patch$;

do $repair$
declare e record; nov public.colonia_charges; dic public.colonia_charges; p public.colonia_payments;
 original numeric; paid numeric; excess numeric; n int;
begin
 for e in
   select distinct ce.id from public.colonia_enrollments ce join public.colonia_seasons s on s.id=ce.season_id
   join public.colonia_charges c on c.enrollment_id=ce.id
   where s.code='2026-2027' and c.status='posted' and c.concept='colonia_cuota'
     and public.colonia_charge_month(c.note,c.created_at)='2026-11'
   order by ce.id
 loop
   perform 1 from public.colonia_enrollments where id=e.id for update;
   select count(*) into n from public.colonia_charges c where c.enrollment_id=e.id and c.status='posted'
     and c.concept='colonia_cuota' and public.colonia_charge_month(c.note,c.created_at)='2026-11';
   if n<>1 then raise exception 'Revisar cuotas de noviembre de Colonia: %',e.id; end if;
   select * into strict nov from public.colonia_charges c where c.enrollment_id=e.id and c.status='posted'
     and c.concept='colonia_cuota' and public.colonia_charge_month(c.note,c.created_at)='2026-11' for update;
   if app_private.colonia_family_hold(e.id) is not null
      or exists(select 1 from public.colonia_payments p0 where p0.enrollment_id=e.id and
        (p0.status='pending' or (p0.status='confirmed' and
          (p0.meta ? 'familyOperationId' or p0.meta ? 'accountReceiptId' or p0.meta ? 'mp_intent_id'
            or p0.meta ? 'coloniaTransferQuote' or coalesce((p0.meta->>'interestAmount')::numeric,0)>0))))
      or exists(select 1 from public.mp_intents i where i.kind='colonia' and i.applied_at is null
        and i.status not in ('cancelled','rejected','expired') and i.meta->>'enrollmentId'=e.id::text)
   then raise exception 'Colonia: pago con destino reservado requiere conciliación antes de corregir %.',e.id; end if;
   select count(*) into n from public.colonia_charges c where c.enrollment_id=e.id and c.status='posted'
     and c.concept='colonia_cuota' and public.colonia_charge_month(c.note,c.created_at)='2026-12';
   if n>1 then raise exception 'Revisar diciembre duplicado de Colonia: %',e.id; end if;
   if n=0 then
     update public.colonia_charges set note='Cuota 2026-12 · primera mensualidad; fecha de alta conservada' where id=nov.id;
     insert into public.colonia_audit_logs(action,entity_type,entity_id,payload)
     values('colonia_november_period_corrected','colonia_charges',nov.id,
       jsonb_build_object('enrollmentId',e.id,'oldNote',nov.note,'oldPeriod','2026-11','newPeriod','2026-12','amount',nov.amount));
   else
     select * into strict dic from public.colonia_charges c where c.enrollment_id=e.id and c.status='posted'
       and c.concept='colonia_cuota' and public.colonia_charge_month(c.note,c.created_at)='2026-12' for update;
     if nov.amount<>dic.amount then raise exception 'Colonia: tarifas distintas, revisar %.',e.id; end if;
     select coalesce(sum(amount),0) into original from public.colonia_charges where enrollment_id=e.id and status='posted';
     select coalesce(sum(amount),0) into paid from public.colonia_payments where enrollment_id=e.id and status='confirmed';
     if paid>original then raise exception 'Colonia: crédito anterior requiere revisión %.',e.id; end if;
     excess:=greatest(0,paid-(original-nov.amount));
     update public.colonia_charges set status='void',voided_at=now(),
       void_reason='Rectificación: primera mensualidad diciembre 2026; cargo de noviembre duplicado'
       where id=nov.id;
     insert into public.colonia_audit_logs(action,entity_type,entity_id,payload)
     values('colonia_november_duplicate_voided','colonia_charges',nov.id,
       jsonb_build_object('enrollmentId',e.id,'amount',nov.amount,'oldNote',nov.note,'keptChargeId',dic.id,'advance',excess));
     if excess>0 then
       select * into strict p from public.colonia_payments where enrollment_id=e.id and status='confirmed'
         order by created_at desc,id desc limit 1 for update;
       -- Se regulariza el caso verificado: el último cobro completo es el excedente.
       -- No se reasignan automáticamente pagos mixtos, parciales o ya conciliados.
       if p.amount<>excess or p.journal_entry_id is null
          or not exists(select 1 from public.journal_entries j where j.id=p.journal_entry_id and j.status::text='posted')
          or (p.meta->'appliesTo' is not null and not (p.meta->'appliesTo' ? 'colonia_cuota'))
          or p.meta ? 'coloniaAdvanceCorrection'
       then raise exception 'Colonia: anticipo no identificable con seguridad %.',e.id; end if;
       insert into public.colonia_audit_logs(action,entity_type,entity_id,payload)
       values('colonia_november_advance','colonia_payments',p.id,
         jsonb_build_object('enrollmentId',e.id,'amount',excess,'voidedChargeId',nov.id,'originalTargets',p.meta->'appliesTo','journalEntryId',p.journal_entry_id,
           'reason','Cobro confirmado de mensualidad duplicada; anticipo exclusivo de Colonia'));
       update public.colonia_payments set meta=coalesce(meta,'{}'::jsonb)||
         jsonb_build_object('appliesTo',jsonb_build_array('colonia_cuota'),'coloniaAdvanceCorrection',jsonb_build_object(
           'amount',excess,'reason','Primera mensualidad diciembre 2026; saldo a favor de próximas cuotas'))
         where id=p.id;
     end if;
   end if;
   -- También comprueba que los pagos anteriores conservan una imputación válida.
   perform app_private.colonia_open_items(e.id,public.club_today());
   perform app_private.colonia_confirm_paid_admin(e.id);
 end loop;
end $repair$;

-- El alta de familia y el alta de mostrador insertan 'Plan cuota' sin mes.
-- Etiquetar la primera mensualidad incluso cuando se crea antes de diciembre.
-- El bloqueo opera en el backend, también para clientes viejos.
create or replace function app_private.colonia_billing_period_guard()
returns trigger language plpgsql set search_path=pg_catalog,public as $$
declare period text; tagged text;
begin
 if new.status<>'posted' or new.concept<>'colonia_cuota' then return new; end if;
 if not exists(select 1 from public.colonia_seasons s where s.id=new.season_id and s.code='2026-2027') then return new; end if;
 tagged:=substring(coalesce(new.note,'') from '(20[0-9]{2}-[0-9]{2})');
 if tagged is not null and tagged<'2026-12' then
   raise exception 'La primera cuota de Colonia es diciembre de 2026. Noviembre no es una cuota.' using errcode='22023';
 end if;
 period:=greatest('2026-12',public.colonia_charge_month(new.note,new.created_at));
 if tagged is null then new.note:='Cuota '||period||case when coalesce(btrim(new.note),'')<>'' then ' · '||new.note else '' end; end if;
 perform 1 from public.colonia_enrollments where id=new.enrollment_id for update;
 if exists(select 1 from public.colonia_charges c where c.enrollment_id=new.enrollment_id
   and c.status='posted' and c.concept='colonia_cuota' and c.id is distinct from new.id
   and public.colonia_charge_month(c.note,c.created_at)=period) then
   raise exception 'La cuota de ese mes ya está en la cuenta.' using errcode='23505';
 end if;
 return new;
end $$;
revoke all on function app_private.colonia_billing_period_guard() from public,anon,authenticated;
drop trigger if exists colonia_billing_period_guard on public.colonia_charges;
create trigger colonia_billing_period_guard before insert or update of status,note,concept,enrollment_id,season_id
on public.colonia_charges for each row execute function app_private.colonia_billing_period_guard();
notify pgrst,'reload schema';
