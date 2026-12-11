-- Conciliación administrativa explícita sin mensajes automáticos.
-- Conserva el aviso normal fuera del contexto de liquidación recurrente.
CREATE OR REPLACE FUNCTION public.mp_intent_notify_ops_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_msg_id uuid;
  v_ops_kind text;
  v_subject text;
  v_body text;
  v_name text;
  v_number text;
  v_money text;
  v_sender_key text;
begin
  if tg_op <> 'UPDATE' then
    return new;
  end if;
  if old.applied_at is not null or new.applied_at is null then
    return new;
  end if;
  -- Sólo el liquidador mensual de servicio puede solicitar conciliación
  -- silenciosa. El flag en metadata por sí solo no desactiva avisos.
  if new.kind = 'dues'
     and new.meta->>'channel' = 'subscription'
     and new.meta->>'subscriptionSettlementVersion' = '1'
     and new.meta->>'suppressPaymentNotifications' = 'true'
     and new.meta->'subscriptionNotificationPolicy'->>'source' = 'service_reconciliation'
     and coalesce(current_setting('jockey.mp_subscription_settlement', true), '') = new.id::text
     and coalesce(new.meta->>'from_subscription', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then
    return new;
  end if;
  if coalesce(nullif(btrim(new.meta->>'ops_payment_notice_id'), ''), '') <> '' then
    return new;
  end if;
  if lower(coalesce(new.kind, '')) not in ('dues', 'subscription', 'booking', 'reservation', 'pool') then
    return new;
  end if;

  v_number := coalesce(nullif(btrim(new.member_number), ''), '');
  select coalesce(nullif(btrim(full_name), ''), 'Socio')
    into v_name
  from public.members
  where id = new.member_id;
  v_name := coalesce(v_name, 'Socio');

  v_money := trim(to_char(round(coalesce(new.amount, 0), 2), 'FM999G999G999D00'));
  if v_money = '' then
    v_money := '0,00';
  end if;
  v_money := '$ ' || v_money;

  if lower(new.kind) in ('booking', 'reservation') then
    v_ops_kind := 'booking_payment';
    v_subject := 'Operación Mercado Pago · reserva acreditada';
  elsif lower(new.kind) = 'pool' then
    v_ops_kind := 'dues_payment';
    v_subject := 'Operación Mercado Pago · pileta acreditada';
  else
    v_ops_kind := 'dues_payment';
    v_subject := case when new.meta->>'chargeScope'='cuenta_pileta' then 'Operación Mercado Pago · cuenta y pileta acreditadas'
      when new.meta->>'chargeScope'='cuenta_colonia' then 'Operación Mercado Pago · cuenta y Colonia acreditadas'
      when new.meta->>'chargeScope'='abono_tenis'
      then 'Operación Mercado Pago · tenis acreditado' else 'Operación Mercado Pago · cuota acreditada' end;
  end if;

  v_body := v_name
    || case when v_number <> '' then ' (Nº ' || v_number || ')' else '' end
    || ' pagó por Mercado Pago.'
    || E'\nImporte: ' || v_money
    || E'\nComprobante: MP-' || substr(new.id::text, 1, 8)
    || case
         when coalesce(nullif(btrim(new.concept), ''), '') <> ''
           then E'\nConcepto: ' || left(btrim(new.concept), 200)
         else ''
       end
    || E'\nMercado Pago acredita solo: no hace falta imputar a mano.';

  v_sender_key := regexp_replace(v_number, '[^a-zA-Z0-9._-]', '', 'g');
  if v_sender_key = '' then
    v_sender_key := null;
  end if;

  insert into public.messages (
    sender_name,
    sender_key,
    recipient_key,
    subject,
    body,
    is_read,
    meta
  ) values (
    v_name,
    v_sender_key,
    'ops',
    v_subject,
    v_body,
    false,
    jsonb_build_object(
      'kind', v_ops_kind,
      'method', 'mercadopago',
      'paymentAuto', true,
      'paymentRequest', false,
      'mp_intent_id', new.id,
      'receiptNumber', 'MP-' || substr(new.id::text, 1, 8),
      'channel', coalesce(nullif(btrim(new.meta->>'channel'), ''), 'online')
    )
  )
  returning id into v_msg_id;

  if v_msg_id is not null then
    update public.mp_intents
    set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('ops_payment_notice_id', v_msg_id)
    where id = new.id;
  end if;

  return new;
end;
$function$
;

