-- El período abonado sale de las imputaciones vigentes.
-- paid_at sigue siendo el día en que entró el dinero.
-- Esta migración no recorre cobros viejos y no llama a la corrección histórica.

create or replace function public.dues_due_label(p_due date)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_due = date '1899-12-10' then 'Primera cuota social'
    when p_due is null or p_due <= date '1900-01-10' then 'Saldo anterior'
    else (
      array['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
    )[extract(month from p_due)::int] || ' de ' || to_char(p_due, 'YYYY')
  end
$$;

create or replace function public.period_label_is_historical(p_label text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(btrim(p_label), '') ~ '^[0-9]{2}/[0-9]{4}(,\s*[0-9]{2}/[0-9]{4})*$'
      or coalesce(btrim(p_label), '') ~ '^[0-9]{4}-[0-9]{2}$'
      or coalesce(btrim(p_label), '') ~* '(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre) de [0-9]{4}'
      or btrim(coalesce(p_label, '')) in (
        'Primera cuota social', 'Saldo anterior', 'Abono tenis', 'Colonia', 'Canon pileta', 'Reserva'
      )
$$;

create or replace function public.payment_period_facts(p_payment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payment public.member_payments%rowtype;
  v_paid date;
  v_periods jsonb := '[]'::jsonb;
  v_names text[] := array[]::text[];
  v_row record;
  v_status text;
  v_scope text;
  v_concept text;
  v_service text;
  v_mark text;
  v_label text;
begin
  select * into v_payment
  from public.member_payments
  where id = p_payment_id;
  if not found then
    return null;
  end if;

  v_paid := v_payment.paid_at;

  for v_row in
    select date_trunc('month', i.due_on)::date as month_on,
           min(i.due_on) as due_on,
           round(sum(coalesce(i.capital, 0)), 2) as capital,
           round(sum(coalesce(i.surcharge, 0)), 2) as surcharge,
           round(max(coalesce(i.capital_open, 0)), 2) as capital_open,
           round(max(coalesce(i.surcharge_open, 0)), 2) as surcharge_open,
           bool_or(coalesce(i.kind, '') = 'adelanto') as kind_advance,
           count(*)::int as imputations
    from public.dues_imputations i
    where i.payment_id = p_payment_id
      and i.voided_at is null
      and i.due_on is not null
    group by date_trunc('month', i.due_on)
    order by 1
  loop
    v_status := case
      when v_row.capital_open > 0.009 then 'parcial'
      when v_row.surcharge_open > 0.009 then 'mora_pendiente'
      when v_row.kind_advance
        or (
          v_paid is not null
          and v_row.month_on >= (date_trunc('month', v_paid) + interval '1 month')::date
          and v_row.surcharge <= 0.009
          and v_row.capital_open <= 0.009
        ) then 'adelanto'
      else 'completo'
    end;
    v_mark := case v_status
      when 'parcial' then ' (parcial)'
      when 'mora_pendiente' then ' (mora pendiente)'
      when 'adelanto' then ' (adelanto)'
      else ''
    end;
    v_names := array_append(v_names, public.dues_due_label(v_row.due_on) || v_mark);
    v_periods := v_periods || jsonb_build_array(jsonb_build_object(
      'year', extract(year from v_row.month_on)::int,
      'month', extract(month from v_row.month_on)::int,
      'dueOn', v_row.due_on,
      'capital', v_row.capital,
      'surcharge', v_row.surcharge,
      'capitalOpen', v_row.capital_open,
      'surchargeOpen', v_row.surcharge_open,
      'imputations', v_row.imputations,
      'status', v_status
    ));
  end loop;

  v_scope := lower(btrim(coalesce(v_payment.meta->>'chargeScope', '')));
  v_concept := lower(coalesce(v_payment.concept, ''));
  v_service := case
    when v_scope in ('abono_tenis', 'tenis') or v_concept like '%abono tenis%' then 'tenis'
    when v_scope = 'colonia' or v_concept like '%colonia%' then 'colonia'
    when v_scope = 'pileta' or v_concept like '%pileta%' then 'pileta'
    when v_scope in ('reserva', 'booking', 'reservation') or v_concept ~ 'reserva|seña|salon|salón' then 'reserva'
    when jsonb_array_length(v_periods) > 0 then 'cuota_social'
    else null
  end;

  if jsonb_array_length(v_periods) = 0 then
    v_label := case v_service
      when 'tenis' then 'Abono tenis'
      when 'colonia' then 'Colonia'
      when 'pileta' then 'Canon pileta'
      when 'reserva' then 'Reserva'
      else null
    end;
  elsif cardinality(v_names) = 1 then
    v_label := v_names[1];
  elsif cardinality(v_names) = 2 then
    v_label := v_names[1] || ' y ' || v_names[2];
  else
    v_label := array_to_string(v_names[1:cardinality(v_names) - 1], ', ')
      || ' y ' || v_names[cardinality(v_names)];
  end if;

  return jsonb_build_object(
    'paymentId', p_payment_id,
    'paidAt', v_paid,
    'scope', v_service,
    'periods', v_periods,
    'label', v_label
  );
end;
$$;

create or replace function public.payment_period_label(p_payment_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select public.payment_period_facts(p_payment_id)->>'label'
$$;

create or replace function public.sync_member_payment_period_label(p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old text;
  v_new text;
  v_paid date;
  v_amount numeric;
  v_journal uuid;
  v_meta jsonb;
  v_facts jsonb;
begin
  select period_label, paid_at, amount, journal_entry_id, meta
    into v_old, v_paid, v_amount, v_journal, v_meta
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No está el cobro.';
  end if;

  if lower(coalesce(v_meta->>'status', '')) in ('void', 'anulled', 'cancelled') then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'skipped', 'void',
      'period_label', v_old,
      'payments_created', 0,
      'journal_entries_created', 0,
      'cash_movements_created', 0
    );
  end if;

  if v_old is not null then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'skipped', 'etiqueta_presente',
      'period_label', v_old,
      'payments_created', 0,
      'journal_entries_created', 0,
      'cash_movements_created', 0
    );
  end if;

  v_facts := public.payment_period_facts(p_payment_id);
  v_new := nullif(btrim(coalesce(v_facts->>'label', '')), '');
  if v_new is null then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'skipped', 'sin_imputaciones',
      'period_label', null,
      'payments_created', 0,
      'journal_entries_created', 0,
      'cash_movements_created', 0
    );
  end if;

  update public.member_payments
  set period_label = v_new,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'coveredPeriods', coalesce(v_facts->'periods', '[]'::jsonb),
        'periodScope', v_facts->>'scope'
      )
  where id = p_payment_id;

  if (select paid_at from public.member_payments where id = p_payment_id) is distinct from v_paid
     or (select amount from public.member_payments where id = p_payment_id) is distinct from v_amount
     or (select journal_entry_id from public.member_payments where id = p_payment_id) is distinct from v_journal then
    raise exception 'La etiqueta no puede mover la fecha, el importe ni el asiento.';
  end if;

  return jsonb_build_object(
    'payment_id', p_payment_id,
    'old_period_label', v_old,
    'new_period_label', v_new,
    'payments_created', 0,
    'journal_entries_created', 0,
    'cash_movements_created', 0
  );
end;
$$;

create or replace function public.registrar_correccion_etiqueta_periodo(
  p_payment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_old text;
  v_new text;
  v_paid date;
  v_amount numeric;
  v_journal uuid;
  v_meta jsonb;
  v_facts jsonb;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  if v_actor is null then
    raise exception 'La corrección exige un actor autorizado.';
  end if;
  if not (
    public.user_has_role('superadmin')
    or public.user_has_role('accountant')
  ) then
    raise exception 'Solo un superadmin o contador puede corregir la etiqueta.';
  end if;
  if char_length(v_reason) < 12 then
    raise exception 'La corrección exige un motivo.';
  end if;
  if not exists (select 1 from public.profiles where id = v_actor) then
    raise exception 'El actor no tiene ficha de usuario.';
  end if;

  select period_label, paid_at, amount, journal_entry_id, meta
    into v_old, v_paid, v_amount, v_journal, v_meta
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No está el cobro.';
  end if;
  if lower(coalesce(v_meta->>'status', '')) in ('void', 'anulled', 'cancelled') then
    raise exception 'Un cobro anulado no cambia de etiqueta.';
  end if;

  v_facts := public.payment_period_facts(p_payment_id);
  v_new := nullif(btrim(coalesce(v_facts->>'label', '')), '');
  if v_new is null then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'skipped', case
        when v_old is not null then 'etiqueta_historica'
        else 'sin_imputaciones'
      end,
      'period_label', v_old,
      'amount', v_amount,
      'journal_entry_id', v_journal
    );
  end if;
  if v_new is not distinct from v_old then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'unchanged', true,
      'period_label', v_old,
      'amount', v_amount,
      'journal_entry_id', v_journal
    );
  end if;

  update public.member_payments
  set period_label = v_new,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'coveredPeriods', coalesce(v_facts->'periods', '[]'::jsonb),
        'periodScope', v_facts->>'scope'
      )
  where id = p_payment_id;

  if (select paid_at from public.member_payments where id = p_payment_id) is distinct from v_paid
     or (select amount from public.member_payments where id = p_payment_id) is distinct from v_amount
     or (select journal_entry_id from public.member_payments where id = p_payment_id) is distinct from v_journal then
    raise exception 'La etiqueta no puede mover la fecha, el importe ni el asiento.';
  end if;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    v_actor,
    'correccion_etiqueta_periodo',
    'member_payments',
    p_payment_id,
    jsonb_build_object(
      'reason', v_reason,
      'old_period_label', v_old,
      'new_period_label', v_new,
      'amount', v_amount,
      'journal_entry_id', v_journal,
      'paid_at', v_paid
    )
  );

  return jsonb_build_object(
    'payment_id', p_payment_id,
    'old_period_label', v_old,
    'new_period_label', v_new,
    'amount', v_amount,
    'journal_entry_id', v_journal,
    'actor_id', v_actor
  );
end;
$$;

drop function if exists public.audit_fee_ledger_against_ficha(text);

create or replace function public.audit_fee_ledger_against_ficha(p_member_number text)
returns table (
  member_number text,
  category text,
  amount numeric,
  detail text,
  is_error boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with target as (
    select m.id,
           m.member_number::text as member_number,
           round(coalesce(m.outstanding_balance, 0), 2) as outstanding_balance
    from public.members m
    where m.member_number::text = p_member_number
  ),
  lines as (
    select t.member_number,
           l.id,
           l.line_date,
           round(coalesce(l.pending, 0), 2) as pending,
           lower(coalesce(l.source, '') || ' ' || coalesce(l.type_label, '') || ' ' || coalesce(l.description, '')) as blob
    from target t
    join public.fee_ledger_lines l on l.member_number = t.member_number
    where coalesce(l.pending, 0) > 0.009
  ),
  classified as (
    select l.member_number,
           l.id,
           l.line_date,
           l.pending,
           case
             when l.blob like '%tenis%' then 'tenis'
             when l.blob like '%colonia%' then 'colonia'
             when l.blob like '%pileta%' then 'pileta'
             when l.blob like '%reserva%' then 'reserva'
             when l.blob like '%amet%' then 'convenio_amet'
             else 'social'
           end as bucket
    from lines l
  ),
  social_book as (
    select member_number, round(coalesce(sum(pending), 0), 2) as pending
    from classified
    where bucket = 'social'
    group by member_number
  )
  select t.member_number,
         'saldo_a_favor'::text,
         t.outstanding_balance,
         'Saldo a favor. No es un error.'::text,
         false
  from target t
  where t.outstanding_balance < -0.009
  union all
  select t.member_number,
         'regularizacion_administrativa',
         round(e.amount, 2),
         coalesce(e.source, 'regularizacion'),
         false
  from target t
  join public.member_dues_entries e on e.member_id = t.id
  where e.kind = 'regularizacion_administrativa'
  union all
  select t.member_number,
         'adelanto',
         round(coalesce(i.capital, 0), 2),
         public.dues_due_label(i.due_on),
         false
  from target t
  join public.member_payments mp on mp.member_id = t.id
  join public.dues_imputations i on i.payment_id = mp.id
  where i.voided_at is null
    and coalesce(mp.meta->>'status', '') not in ('void', 'anulled', 'cancelled')
    and (
      coalesce(i.kind, '') = 'adelanto'
      or (
        mp.paid_at is not null
        and date_trunc('month', i.due_on) >= date_trunc('month', mp.paid_at) + interval '1 month'
        and coalesce(i.surcharge, 0) <= 0.009
        and coalesce(i.capital_open, 0) <= 0.009
      )
    )
  union all
  select c.member_number,
         case
           when c.bucket <> 'social' then c.bucket
           when t.outstanding_balance > 0.009
                and abs(t.outstanding_balance - coalesce(s.pending, 0)) <= 0.009
             then 'deuda_social'
           else 'diferencia_financiera'
         end,
         c.pending,
         case
           when c.bucket = 'social' then format(
             '%s · ficha %s · libro %s',
             coalesce(to_char(c.line_date, 'YYYY-MM'), c.id),
             to_char(t.outstanding_balance, 'FM999999990.00'),
             to_char(coalesce(s.pending, 0), 'FM999999990.00')
           )
           else coalesce(to_char(c.line_date, 'YYYY-MM'), c.id)
         end,
         case
           when c.bucket <> 'social' then false
           when t.outstanding_balance > 0.009
                and abs(t.outstanding_balance - coalesce(s.pending, 0)) <= 0.009
             then false
           else true
         end
  from classified c
  join target t on t.member_number = c.member_number
  left join social_book s on s.member_number = c.member_number
  union all
  select t.member_number,
         'diferencia_financiera',
         t.outstanding_balance,
         format(
           'ficha %s · libro social %s',
           to_char(t.outstanding_balance, 'FM999999990.00'),
           to_char(coalesce(s.pending, 0), 'FM999999990.00')
         ),
         true
  from target t
  left join social_book s on s.member_number = t.member_number
  where t.outstanding_balance > 0.009
    and coalesce(s.pending, 0) <= 0.009
  order by 1, 2
$$;

CREATE OR REPLACE FUNCTION public.apply_mp_approved_payment(p_intent_id uuid, p_provider_payment_id text, p_status text, p_paid_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_intent public.mp_intents%rowtype;
  v_member public.members%rowtype;
  v_status text;
  v_amount numeric(14, 2);
  v_remaining numeric(14, 2);
  v_bank uuid;
  v_income uuid;
  v_period uuid;
  v_entry uuid;
  v_payment uuid;
  v_access uuid;
  v_reservation uuid;
  v_concept text;
  v_due date;
  v_is_facility boolean;
  v_source_module text;
  v_booking jsonb;
  v_facility text;
  v_date date;
  v_slot text;
  v_discount numeric(14, 2) := 0;
  v_cover numeric(14, 2);
  v_discount_account uuid;
begin
  v_status := lower(coalesce(nullif(btrim(p_status), ''), 'pending'));

  select * into v_intent
  from public.mp_intents
  where id = p_intent_id
  for update;

  if v_intent.id is null then
    raise exception 'No está el cobro de Mercado Pago.';
  end if;

  if v_intent.applied_at is not null then
    return jsonb_build_object('ok', true, 'already', true, 'intent_id', v_intent.id);
  end if;

  if nullif(btrim(p_provider_payment_id), '') is not null then
    if exists (
      select 1 from public.mp_intents o
      where o.provider_payment_id = btrim(p_provider_payment_id)
        and o.id <> v_intent.id
        and o.applied_at is not null
    ) then
      return jsonb_build_object(
        'ok', true,
        'already', true,
        'reason', 'provider_payment_taken',
        'intent_id', v_intent.id
      );
    end if;
  end if;

  update public.mp_intents
  set status = case
        when v_status in ('approved', 'authorized', 'rejected', 'cancelled', 'in_process', 'pending')
          then v_status
        else status
      end,
      provider_payment_id = coalesce(nullif(p_provider_payment_id, ''), provider_payment_id),
      updated_at = now()
  where id = v_intent.id;

  if v_status <> 'approved' then
    return jsonb_build_object('ok', true, 'applied', false, 'status', v_status);
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and lower(coalesce(v_intent.concept, '') || ' ' || coalesce(v_intent.meta->>'chargeScope', ''))
         ~* '(abono[_ -]*tenis|(^|[^a-z])tenis([^a-z]|$))' then
    raise exception 'El cobro de tenis no se imputa como cuota social.';
  end if;

  if nullif(btrim(coalesce(v_intent.meta->>'from_subscription', '')), '') is not null then
    declare
      v_sub_member uuid;
      v_sub_pre text;
    begin
      select s.member_id, s.preapproval_id into v_sub_member, v_sub_pre
      from public.mp_intents s
      where s.id = (v_intent.meta->>'from_subscription')::uuid
        and s.kind = 'subscription';
      if v_sub_member is null
         or v_sub_member is distinct from v_intent.member_id
         or coalesce(v_intent.preapproval_id, '') <> coalesce(v_sub_pre, '') then
        raise exception 'El débito no corresponde al socio de la suscripción.';
      end if;
    end;
  end if;

  if upper(coalesce(btrim(v_intent.currency), '')) <> 'ARS' then
    raise exception 'Moneda de Mercado Pago inválida';
  end if;

  v_amount := round(coalesce(p_paid_amount, 0), 2);
  if v_amount <= 0 then
    raise exception 'Importe de Mercado Pago inválido.';
  end if;
  if abs(v_amount - round(v_intent.amount, 2)) > 0.009 then
    raise exception 'Importe acreditado no coincide con el cobro (centavos).';
  end if;

  if v_intent.kind = 'colonia' then
    return public.colonia_apply_mp_intent(v_intent.id);
  end if;

  v_discount := 0;
  if v_intent.kind in ('dues', 'subscription') then
    begin
      v_discount := round(coalesce(nullif(v_intent.meta->>'discount', ''), '0')::numeric, 2);
    exception when others then
      v_discount := 0;
    end;
    if v_discount < 0 then
      v_discount := 0;
    end if;
  end if;
  v_cover := round(v_amount + v_discount, 2);

  if v_intent.member_id is not null then
    select * into v_member from public.members where id = v_intent.member_id;
  end if;

  if v_intent.kind in ('dues', 'subscription')
     and v_member.id is not null
     and public.member_is_dues_exempt(v_member) then
    update public.mp_intents
    set status = 'cancelled',
        updated_at = now(),
        meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('skipped', 'exempt')
    where id = v_intent.id;
    return jsonb_build_object('ok', true, 'applied', false, 'reason', 'exempt');
  end if;

  select id into v_bank
  from public.chart_of_accounts
  where is_active is true
    and (code = '1.1.08' or name = 'Mercado Pago' or code = '1.1.03' or name = 'Banco Macro')
  order by case
    when code = '1.1.08' or name = 'Mercado Pago' then 0
    when code = '1.1.03' or name = 'Banco Macro' then 1
    else 2
  end
  limit 1;

  v_is_facility := v_intent.kind in ('pool', 'booking', 'reservation');
  v_source_module := case
    when v_intent.kind = 'pool' then 'pileta'
    when v_intent.kind in ('booking', 'reservation') then 'reservas'
    else 'cuotas'
  end;

  if v_is_facility then
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.02' or name = 'Reservas e Instalaciones')
    order by case when code = '4.1.02' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(
      nullif(btrim(v_intent.concept), ''),
      case when v_intent.kind = 'pool' then 'Canon pileta · Mercado Pago' else 'Seña reserva · Mercado Pago' end
    ), 240);
  else
    select id into v_income
    from public.chart_of_accounts
    where is_active is true and (code = '4.1.01' or name = 'Cuotas Sociales')
    order by case when code = '4.1.01' then 0 else 1 end
    limit 1;
    v_concept := left(coalesce(nullif(btrim(v_intent.concept), ''), 'Cuota social · Mercado Pago'), 240);
  end if;

  if v_bank is null or v_income is null then
    raise exception 'Faltan las cuentas Mercado Pago o de ingreso en el plan.';
  end if;

  select id into v_period
  from public.fiscal_periods
  where current_date between starts_on and ends_on
  order by starts_on desc
  limit 1;

  if v_period is null then
    select id into v_period
    from public.fiscal_periods
    order by starts_on desc
    limit 1;
  end if;

  if v_period is null then
    raise exception 'No hay ejercicio contable abierto.';
  end if;

  select id into v_entry
  from public.journal_entries
  where source_module = v_source_module
    and source_id = v_intent.id
  limit 1;

  if v_entry is null then
    insert into public.journal_entries (
      fiscal_period_id, entry_date, concept, status, source_module, source_id
    ) values (
      v_period,
      current_date,
      v_concept,
      'draft',
      v_source_module,
      v_intent.id
    )
    returning id into v_entry;

  if v_discount > 0 then
    select id into v_discount_account
    from public.chart_of_accounts
    where is_active is true and (code = '5.1.07' or name = 'Descuentos sobre cuotas')
    order by case when code = '5.1.07' then 0 else 1 end
    limit 1;
    if v_discount_account is null then
      raise exception 'Falta la cuenta Descuentos sobre cuotas.';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_discount_account, 2, v_discount, 0, left('Descuento · ' || coalesce(nullif(btrim(v_intent.meta->>'discountDetail'), ''), 'mostrador'), 240)),
      (v_entry, v_income, 3, 0, v_cover, v_concept);
  else
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values
      (v_entry, v_bank, 1, v_amount, 0, 'Mercado Pago'),
      (v_entry, v_income, 2, 0, v_amount, v_concept);
  end if;

  update public.journal_entries
  set status = 'posted', posted_at = now()
  where id = v_entry;
  end if;

  if v_intent.kind = 'pool' then
    select id into v_access
    from public.pool_accesses
    where meta->>'mp_intent_id' = v_intent.id::text
    limit 1;

    if v_access is null then
      insert into public.pool_accesses (
        access_date, kind, member_id, member_number, member_name,
        guest_name, host_member_number, payment_amount, payment_method,
        payment_concept, status, source, journal_entry_id, meta
      ) values (
        current_date,
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then 'guest' else 'member' end,
        v_intent.member_id,
        v_intent.member_number,
        v_member.full_name,
        nullif(v_intent.meta->>'guestName', ''),
        case when coalesce(v_intent.meta->>'guestName', '') <> '' then v_intent.member_number else null end,
        v_amount,
        'mercadopago',
        v_concept,
        'active',
        'mercadopago',
        v_entry,
        jsonb_build_object('mp_intent_id', v_intent.id)
      )
      returning id into v_access;
    end if;
  elsif v_intent.kind in ('booking', 'reservation') then
    v_booking := coalesce(v_intent.meta->'booking', '{}'::jsonb);
    if coalesce(v_booking->>'settleBalance', '') in ('true', 't', '1')
       and nullif(btrim(coalesce(v_booking->>'reservationId', '')), '') is not null then
      update public.reservations
      set notes = case
            when coalesce(notes, '') ~* 'Pago:[[:space:]]*total alquiler' then notes
            else left(trim(both from coalesce(notes, '') || E'\nPago: total alquiler'), 2000)
          end,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
            'chargedPrice', coalesce(
              nullif(meta->>'estimatedPrice', '')::numeric,
              round(coalesce(nullif(meta->>'depositAmount', '')::numeric, 0) + v_amount, 2)
            ),
            'paidInFull', true,
            'balancePaidAt', to_char(current_date, 'YYYY-MM-DD'),
            'balancePaymentMethod', 'mercadopago',
            'balanceMpIntentId', v_intent.id,
            'balanceAmount', v_amount
          ),
          updated_at = now()
      where id = (v_booking->>'reservationId')::uuid
      returning id into v_reservation;
    end if;
    v_facility := nullif(btrim(coalesce(v_booking->>'facilityId', '')), '');
    begin
      v_date := nullif(btrim(coalesce(v_booking->>'date', '')), '')::date;
    exception when others then
      v_date := null;
    end;
    v_slot := nullif(btrim(coalesce(v_booking->>'time', '')), '');

    select id into v_reservation
    from public.reservations
    where meta->>'mpIntentId' = v_intent.id::text
    limit 1;

    if v_reservation is null
       and coalesce(v_booking->>'settleBalance', '') not in ('true', 't', '1')
       and v_facility is not null
       and v_date is not null
       and v_slot is not null then
      begin
        insert into public.reservations (
          facility_id, member_id, member_number, member_name,
          reservation_date, time_slot, status, guests, notes, meta
        ) values (
          v_facility,
          v_intent.member_id,
          v_intent.member_number,
          coalesce(v_member.full_name, v_intent.member_number),
          v_date,
          v_slot,
          coalesce(nullif(btrim(v_booking->>'status'), ''), 'confirmed'),
          greatest(0, coalesce((v_booking->>'guests')::int, 0)),
          left(coalesce(v_booking->>'facilityName', '') || ' · seña MP', 240),
          jsonb_build_object(
            'mpIntentId', v_intent.id,
            'paymentMethod', 'mercadopago',
            'depositAmount', coalesce((v_booking->>'depositAmount')::numeric, v_amount),
            'estimatedPrice', nullif(v_booking->>'estimatedPrice', '')::numeric,
            'guestNames', nullif(v_booking->>'guestNames', ''),
            'endTime', nullif(v_booking->>'endTime', ''),
            'source', 'mercadopago_webhook'
          )
        )
        returning id into v_reservation;
      exception when unique_violation then
        select id into v_reservation
        from public.reservations
        where facility_id = v_facility
          and reservation_date = v_date
          and time_slot = v_slot
        limit 1;
        if v_reservation is not null then
          update public.reservations
          set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
            'mpIntentId', v_intent.id,
            'paymentMethod', 'mercadopago',
            'source', 'mercadopago_webhook'
          ),
          updated_at = now()
          where id = v_reservation;
        end if;
      end;
    end if;
  elsif v_intent.kind in ('dues', 'subscription') and v_member.id is not null then
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label,
      receipt_number, journal_entry_id, meta
    ) values (
      v_member.id,
      v_amount,
      current_date,
      'mercadopago',
      v_concept,
      null,
      'MP-' || substr(v_intent.id::text, 1, 8),
      v_entry,
      jsonb_build_object(
        'mp_intent_id', v_intent.id,
        'chargeScope', nullif(btrim(coalesce(v_intent.meta->>'chargeScope', '')), ''),
        'provider_payment_id', p_provider_payment_id,
        'discount', case when v_discount > 0 then v_discount else null end,
        'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(v_intent.meta->>'discountDetail', '')), '') else null end,
        'schedule', case when jsonb_typeof(v_intent.meta->'schedule') = 'array' then v_intent.meta->'schedule' else null end
      )
    )
    returning id into v_payment;

    perform public.sync_member_payment_period_label(v_payment);

    if v_discount > 0 then
      declare
        v_open numeric(14, 2);
        v_extra numeric(14, 2);
      begin
        v_open := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
        v_extra := least(v_open, v_discount);
        if v_extra > 0.009 then
          insert into public.member_dues_entries (member_id, amount, kind, source)
          values (v_member.id, round(-v_extra, 2), 'payment', 'discount:' || v_payment::text)
          on conflict (source) where source <> '' do nothing;
        end if;
      end;
    end if;

    v_remaining := greatest(0, round(coalesce(public.member_dues_balance(v_member.id), 0), 2));
    if v_remaining <= 0.01 then
      v_due := public.mp_next_dues_date(greatest(coalesce(v_member.next_due_date, current_date), current_date));
      update public.members
      set outstanding_balance = 0,
          overdue_since = null,
          next_due_date = v_due,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    else
      update public.members
      set outstanding_balance = v_remaining,
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', current_date::text)
      where id = v_member.id;
    end if;

    if v_intent.kind = 'subscription' then
      update public.members
      set payment_method = 'debito',
          meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('mpAdhesion', 'authorized')
      where id = v_member.id;
    end if;
  end if;

  update public.mp_intents
  set status = 'approved',
      applied_at = now(),
      updated_at = now(),
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
        'journal_entry_id', v_entry,
        'member_payment_id', v_payment,
        'pool_access_id', v_access,
        'reservation_id', v_reservation
      )
  where id = v_intent.id;

  return jsonb_build_object(
    'ok', true,
    'applied', true,
    'intent_id', v_intent.id,
    'journal_entry_id', v_entry,
    'reservation_id', v_reservation
  );
end;
$function$;


revoke all on function public.dues_due_label(date) from public;
revoke all on function public.period_label_is_historical(text) from public;
revoke all on function public.payment_period_facts(uuid) from public;
revoke all on function public.payment_period_label(uuid) from public;
revoke all on function public.sync_member_payment_period_label(uuid) from public;
revoke all on function public.registrar_correccion_etiqueta_periodo(uuid, text) from public;
revoke all on function public.audit_fee_ledger_against_ficha(text) from public;
revoke all on function public.apply_mp_approved_payment(uuid, text, text, numeric) from public;

do $grant$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.payment_period_facts(uuid) from anon;
    revoke all on function public.payment_period_label(uuid) from anon;
    revoke all on function public.sync_member_payment_period_label(uuid) from anon;
    revoke all on function public.registrar_correccion_etiqueta_periodo(uuid, text) from anon;
    revoke all on function public.audit_fee_ledger_against_ficha(text) from anon;
    revoke all on function public.apply_mp_approved_payment(uuid, text, text, numeric) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.payment_period_facts(uuid) from authenticated;
    revoke all on function public.payment_period_label(uuid) from authenticated;
    revoke all on function public.sync_member_payment_period_label(uuid) from authenticated;
    revoke all on function public.audit_fee_ledger_against_ficha(text) from authenticated;
    revoke all on function public.apply_mp_approved_payment(uuid, text, text, numeric) from authenticated;
    grant execute on function public.registrar_correccion_etiqueta_periodo(uuid, text) to authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.payment_period_facts(uuid) to service_role;
    grant execute on function public.payment_period_label(uuid) to service_role;
    grant execute on function public.sync_member_payment_period_label(uuid) to service_role;
    grant execute on function public.registrar_correccion_etiqueta_periodo(uuid, text) to service_role;
    grant execute on function public.audit_fee_ledger_against_ficha(text) to service_role;
    grant execute on function public.apply_mp_approved_payment(uuid, text, text, numeric) to service_role;
  end if;
end
$grant$;
