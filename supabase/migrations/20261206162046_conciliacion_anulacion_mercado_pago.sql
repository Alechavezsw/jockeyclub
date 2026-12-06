-- Un pedido de anulación interna no devuelve el dinero de una acreditación de MP.
create table public.mp_dues_void_reviews (
  payment_id uuid primary key references public.member_payments(id),
  intent_id uuid not null unique references public.mp_intents(id),
  member_number text not null,
  provider_payment_id text,
  amount numeric not null,
  reason text not null,
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table public.mp_dues_void_reviews enable row level security;
revoke all on public.mp_dues_void_reviews from public, anon, authenticated;
grant select on public.mp_dues_void_reviews to authenticated;
create policy consultar_anulaciones_mp on public.mp_dues_void_reviews for select to authenticated
  using ((select app_private.puede_consultar_conciliacion()));
create index mp_dues_void_reviews_pendientes on public.mp_dues_void_reviews(requested_at, payment_id)
  where resolved_at is null;

create function app_private.acreditacion_mp_del_recibo(p public.member_payments)
returns uuid language sql stable security invoker set search_path = '' as $$
  select (select i.id from public.mp_intents i
    where i.member_id=p.member_id and i.kind='dues' and i.applied_at is not null and (
      i.meta->>'member_payment_id'=p.id::text or i.id::text=p.meta->>'mp_intent_id'
      or i.provider_payment_id=nullif(p.meta->>'provider_payment_id','')
    ))
$$;
revoke all on function app_private.acreditacion_mp_del_recibo(public.member_payments) from public,anon,authenticated;

-- También protege clientes anteriores que llaman directamente a revert_dues_payment:
-- el rechazo revierte todas las escrituras anteriores de esa misma transacción.
create function app_private.proteger_recibo_mp_acreditado()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if app_private.acreditacion_mp_del_recibo(old) is not null then
    raise exception 'Mercado Pago ya acreditó este cobro. Actualizá Connect y solicitá la revisión de la devolución en Conciliación.';
  end if;
  return new;
end $$;
revoke all on function app_private.proteger_recibo_mp_acreditado() from public,anon,authenticated;
create trigger proteger_anulacion_mp before update of meta on public.member_payments
  for each row when (
    (lower(coalesce(new.meta->>'status','')) in ('void','anulado','cancelled','refunded')
      or nullif(new.meta->>'voidedAt','') is not null)
    and (new.meta->>'status' is distinct from old.meta->>'status' or new.meta->>'voidedAt' is distinct from old.meta->>'voidedAt')
  ) execute function app_private.proteger_recibo_mp_acreditado();

create function public.solicitar_anulacion_cobros(p_payment_ids uuid[], p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
end $$;
revoke all on function public.solicitar_anulacion_cobros(uuid[],text) from public,anon,authenticated;
grant execute on function public.solicitar_anulacion_cobros(uuid[],text) to authenticated;
