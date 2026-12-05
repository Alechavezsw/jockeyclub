-- Caja puede identificar el pago recibido incluso si posteriormente se revocó al responsable.
create function public.colonia_cash_reconciliation(p_enrollment uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if auth.uid() is null or not coalesce(public.colonia_has_cap('colonia.collect') or public.colonia_has_cap('colonia.operate'),false) then
    raise exception 'Sin permiso para consultar la conciliación de Caja.';
  end if;
  return (select jsonb_build_object('id',m.id,'amount',m.amount,'providerPaymentId',m.provider_payment_id)
    from public.mp_intents m where m.status='approved' and m.applied_at is null and m.meta->>'reconciliationState'='pending'
      and (m.id=app_private.colonia_family_hold(p_enrollment) or
        (m.kind='colonia' and m.meta->>'enrollmentId'=p_enrollment::text))
    order by m.id limit 1);
end $$;
revoke all on function public.colonia_cash_reconciliation(uuid) from public,anon;
grant execute on function public.colonia_cash_reconciliation(uuid) to authenticated;
