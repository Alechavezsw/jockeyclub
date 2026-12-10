-- Colonia: confirmar administrativamente sólo cuando la cuenta está cubierta.
-- No crea cobros, cargos ni asientos. Respeta observaciones y estados de revisión.
create or replace function app_private.colonia_confirm_paid_admin(p_id uuid)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  e public.colonia_enrollments;
  charged numeric;
  paid numeric;
begin
  select * into e from public.colonia_enrollments where id=p_id for update;
  if not found or e.source is distinct from 'admin' or e.status not in ('pendiente','pendiente_pago')
    or nullif(btrim(coalesce(e.observations,'')),'') is not null then return false; end if;
  select coalesce(sum(amount),0) into charged from public.colonia_charges where enrollment_id=p_id and status='posted';
  select coalesce(sum(amount),0) into paid from public.colonia_payments where enrollment_id=p_id and status='confirmed';
  if charged<=0 or round(charged-paid,2)<>0 then return false; end if;
  if exists(select 1 from public.colonia_payments p left join public.journal_entries j on j.id=p.journal_entry_id
    where p.enrollment_id=p_id and (p.status='pending' or (p.status='confirmed' and (j.id is null or j.status::text is distinct from 'posted'))))
    then return false; end if;
  if coalesce(jsonb_array_length(app_private.colonia_open_items(p_id,public.club_today())), -1)<>0 then return false; end if;
  return public.colonia_sync_enrollment_status(p_id)='confirmada';
end $$;
revoke all on function app_private.colonia_confirm_paid_admin(uuid) from public,anon,authenticated;

-- El disparador diferido ya existente conserva el circuito de pendiente_pago.
-- Una inscripción de mostrador pendiente también puede quedar pagada al acreditar.
create or replace function app_private.colonia_after_confirmed_payment()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_op='UPDATE' and old.status='confirmed' then return null; end if;
  if exists(select 1 from public.colonia_enrollments where id=new.enrollment_id and status='pendiente_pago')
    and exists(select 1 from public.colonia_charges where enrollment_id=new.enrollment_id and status='posted' and amount>0) then
    perform public.colonia_sync_enrollment_status(new.enrollment_id);
  else
    perform app_private.colonia_confirm_paid_admin(new.enrollment_id);
  end if;
  return null;
end $$;
revoke all on function app_private.colonia_after_confirmed_payment() from public,anon,authenticated;

-- Reconciliar únicamente casos completos, con asiento y sin observaciones.
do $backfill$
declare r record;
begin
  for r in select id from public.colonia_enrollments
    where source='admin' and status in ('pendiente','pendiente_pago') and coalesce(btrim(observations),'')='' order by id
  loop
    begin
      perform app_private.colonia_confirm_paid_admin(r.id);
    exception when others then
      raise warning 'Colonia: revisar inscripción % (%). No se modificó.',r.id,sqlerrm;
    end;
  end loop;
end $backfill$;
notify pgrst,'reload schema';
