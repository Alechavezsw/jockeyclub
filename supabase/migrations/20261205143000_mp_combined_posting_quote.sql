-- Preparación del asiento MP multiconcepto (solo cálculo; no registra pagos).
-- Un único débito del dinero real y haberes separados de cuota social y tenis.
-- El liquidador de MP debe resolver los códigos contra el plan de cuentas y
-- publicar este desglose en la MISMA transacción que el member_payment.
create or replace function app_private.mp_combined_posting_quote(
  p_breakdown jsonb,
  p_paid numeric,
  p_discount numeric default 0,
  p_credit numeric default 0
) returns jsonb
language plpgsql stable security invoker set search_path to 'pg_catalog,public'
as $function$
declare
  v_tennis_only boolean := coalesce(p_breakdown->>'chargeScope','')='abono_tenis';
  v_items jsonb;
  v_item jsonb;
  v_social numeric(14,2) := 0;
  v_tennis numeric(14,2) := 0;
  v_from_items_social numeric(14,2) := 0;
  v_from_items_tennis numeric(14,2) := 0;
  v_cash numeric(14,2);
  v_discount numeric(14,2);
  v_credit numeric(14,2);
  v_rows jsonb := '[]'::jsonb;
begin
  v_items := p_breakdown->'items';
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) < (case when v_tennis_only then 1 else 2 end)
    or jsonb_array_length(v_items) > 24 then
    raise exception 'Desglose de cuota y tenis inválido.';
  end if;
  v_cash := round(coalesce(p_paid,0),2);
  v_discount := round(coalesce(p_discount,0),2);
  v_credit := round(coalesce(p_credit,0),2);
  v_social := round(coalesce((p_breakdown->>'socialAmount')::numeric,0),2);
  v_tennis := round(coalesce((p_breakdown->>'tennisAmount')::numeric,0),2);
  if v_cash <= 0 or v_discount < 0 or v_credit < 0
    or (v_tennis_only and v_social<>0) or (not v_tennis_only and v_social<=0) or v_tennis<=0
    or v_discount + v_credit > v_social
    or v_cash + v_discount + v_credit <> v_social + v_tennis then
    raise exception 'El total de MP no coincide con cuota, tenis y bonificaciones.';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_items) item
    group by item->>'scope',item->>'dueOn' having count(*)>1
  ) then raise exception 'Concepto de período duplicado.'; end if;
  for v_item in select value from jsonb_array_elements(v_items) loop
    if v_item->>'scope' not in ('cuota_social','abono_tenis')
       or coalesce((v_item->>'capital')::numeric,0) <= 0
       or coalesce((v_item->>'surcharge')::numeric,0) < 0
       or (v_item->>'scope'='abono_tenis'
           and coalesce((v_item->>'surcharge')::numeric,0)>0) then
      raise exception 'Concepto, capital o mora inválida.';
    end if;
    if v_item->>'scope'='cuota_social' then
      v_from_items_social := v_from_items_social
        + round((v_item->>'capital')::numeric,2)
        + round(coalesce((v_item->>'surcharge')::numeric,0),2);
    else
      v_from_items_tennis := v_from_items_tennis
        + round((v_item->>'capital')::numeric,2);
    end if;
  end loop;
  if abs(v_from_items_social - v_social)>0.01
     or abs(v_from_items_tennis - v_tennis)>0.01 then
    raise exception 'El desglose del asiento difiere de los períodos.';
  end if;

  v_rows := jsonb_build_array(
    jsonb_build_object('code','1.1.08','type','debit','amount',v_cash)
  );
  if v_discount > 0 then
    v_rows := v_rows || jsonb_build_array(
      jsonb_build_object('code','5.1.07','type','debit','amount',v_discount)
    );
  end if;
  if v_credit > 0 then
    v_rows := v_rows || jsonb_build_array(
      jsonb_build_object('code','2.1.08','type','debit','amount',v_credit)
    );
  end if;
  if v_social>0 then
    v_rows := v_rows || jsonb_build_array(jsonb_build_object('code','4.1.01','type','credit','amount',v_social));
  end if;
  v_rows := v_rows || jsonb_build_array(
    jsonb_build_object('code','4.1.07','type','credit','amount',v_tennis)
  );
  return v_rows;
end;
$function$;
revoke all on function app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)
  from public, anon, authenticated;
grant execute on function app_private.mp_combined_posting_quote(jsonb,numeric,numeric,numeric)
  to service_role;

-- Gate de despliegue: ni la UI ni mp-create generan un QR conjunto si el
-- imputador, el trigger y la cuenta de tenis no están instalados juntos.
create or replace function public.mp_combined_checkout_ready()
returns boolean
language sql stable security invoker set search_path to 'pg_catalog,public'
as $ready$
  select
    exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='apply_mp_approved_payment'
        and position('MP_COMBINED_ATOMIC_V1' in pg_get_functiondef(p.oid))>0
    )
    and exists (
      select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and p.proname='member_payment_posts_dues'
        and position('jockey.internal_mp_combined' in pg_get_functiondef(p.oid))>0
    )
    and exists (
      select 1 from public.chart_of_accounts
      where code='4.1.07' and name='Abonos de Tenis'
        and is_active and is_postable
    );
$ready$;
revoke all on function public.mp_combined_checkout_ready() from public, anon, authenticated;
grant execute on function public.mp_combined_checkout_ready() to service_role;
