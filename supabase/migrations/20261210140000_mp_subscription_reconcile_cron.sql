-- Reconciliación diaria del débito automático de Mercado Pago.
-- Mercado Pago puede no avisar (eventos de suscripción apagados o un aviso perdido):
-- una vez por día, mp-webhook consulta cada adhesión abierta y trae sus débitos.
-- Usa el token de dues_cron_config, como auto-fee-liquidation; no el service_role.
-- 15:30 UTC = 12:30 en Argentina.

select cron.unschedule(jobid)
from cron.job
where jobname = 'mp-subscription-reconcile';

select cron.schedule(
  'mp-subscription-reconcile',
  '30 15 * * *',
  $$
    select net.http_post(
      url := 'https://papdsxgcvyncdxdvbdaa.supabase.co/functions/v1/mp-webhook',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select token from public.dues_cron_config where id = 1)
      ),
      body := jsonb_build_object('repair', true, 'subscriptions', true),
      timeout_milliseconds := 120000
    );
  $$
);
