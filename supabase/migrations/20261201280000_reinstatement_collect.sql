-- Cobro y reincorporación de un inactivo.
-- No abre el cobro ordinario ni las reservas. La excepción vive solo en estas funciones.

create table if not exists public.inactive_reinstatement_acts (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members (id),
  idempotency_key text not null,
  household_ids uuid[] not null default '{}',
  agreement_id uuid,
  balance_at numeric(14, 2) not null default 0,
  next_due date,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (member_id, idempotency_key)
);

alter table public.inactive_reinstatement_acts enable row level security;
revoke all on public.inactive_reinstatement_acts from public, anon, authenticated;

create or replace function public.reject_nonoperational_member_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.members;
begin
  if new.member_id is null then
    return new;
  end if;
  select * into v_member from public.members where id = new.member_id;
  if not found or public.member_is_operational(v_member) then
    return new;
  end if;
  if tg_table_name = 'member_payments'
     and current_setting('app.reinstatement_collect', true) = new.member_id::text
     and coalesce(new.meta->>'circuit', '') = 'reincorporacion'
     and public.can_operate_inactive_reinstatement() then
    return new;
  end if;
  raise exception 'El socio está inactivo y no entra en los circuitos operativos.'
    using errcode = 'P0001';
end;
$$;

create or replace function public.reinstatement_cash_account(p_method text)
returns text
language sql
immutable
as $$
  select case lower(btrim(coalesce(p_method, '')))
    when 'efectivo' then 'Caja General'
    when 'transferencia' then 'Banco Macro'
    when 'mercadopago' then 'Mercado Pago'
    when 'debito' then 'Tarjetas a cobrar'
    when 'credito' then 'Tarjetas a cobrar'
    when 'pos' then 'Tarjetas a cobrar'
    else ''
  end;
$$;

create or replace function public.cobrar_reincorporacion(
  p_member_id uuid,
  p_amount numeric,
  p_method text,
  p_idempotency_key text,
  p_verified boolean default false,
  p_external_id text default null,
  p_external_status text default null,
  p_parts jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.members;
  v_method text := lower(btrim(coalesce(p_method, '')));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_amount numeric := round(coalesce(p_amount, 0), 2);
  v_balance numeric;
  v_payment public.member_payments;
  v_entry uuid;
  v_journal uuid;
  v_part jsonb;
  v_part_method text;
  v_part_amount numeric;
  v_sum numeric := 0;
  v_account text;
  v_account_id uuid;
  v_income uuid;
  v_order smallint := 0;
  v_receipt text;
  v_today date := public.club_today();
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para cobrar una reincorporación.' using errcode = '42501';
  end if;
  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.' using errcode = '22023';
  end if;
  if v_method not in ('efectivo', 'transferencia', 'debito', 'credito', 'pos', 'mercadopago', 'mixto') then
    raise exception 'Elegí un medio de pago habilitado.' using errcode = '22023';
  end if;

  select * into v_payment
  from public.member_payments
  where idempotency_key = 'reinc-cobro:' || v_key;
  if found then
    if v_payment.member_id is distinct from p_member_id
      or round(v_payment.amount, 2) is distinct from v_amount then
      raise exception 'Esa clave ya se usó en otro cobro.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'already_applied', true,
      'payment_id', v_payment.id,
      'receipt_number', v_payment.receipt_number,
      'journal_entry_id', v_payment.journal_entry_id,
      'amount', v_payment.amount,
      'reactivates', false
    );
  end if;

  select * into v_member from public.members where id = p_member_id for update;
  if not found then
    raise exception 'Socio inexistente.' using errcode = 'P0002';
  end if;
  if public.member_is_operational(v_member, v_today) then
    raise exception 'Un socio operativo se cobra por el circuito ordinario.' using errcode = '42501';
  end if;
  if v_member.tier ilike '%no_socio%' then
    raise exception 'Un no socio no genera cuota social.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.inactive_reinstatement_runs where member_id = p_member_id
  ) and not exists (
    select 1 from public.inactive_reinstatement_agreements a
    where a.member_id = p_member_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
  ) then
    raise exception 'Falta la regularización o un acuerdo vigente.' using errcode = '22023';
  end if;

  v_balance := round(public.member_dues_balance(p_member_id), 2);
  if v_amount <= 0 or v_amount > v_balance + 0.01 then
    raise exception 'El importe no puede superar el saldo social.' using errcode = '22023';
  end if;

  if v_method = 'transferencia' and not coalesce(p_verified, false) then
    raise exception 'La transferencia sigue pendiente de confirmación.' using errcode = '22023';
  end if;
  if v_method = 'mercadopago' then
    if lower(coalesce(p_external_status, '')) <> 'approved' then
      raise exception 'Mercado Pago no está aprobado.' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.mp_intents i
      where i.member_id = p_member_id
        and i.status = 'approved'
        and i.kind is distinct from 'subscription'
        and i.provider_payment_id = btrim(coalesce(p_external_id, ''))
        and round(i.amount, 2) = v_amount
    ) then
      raise exception 'No hay un Mercado Pago aprobado por ese importe.' using errcode = '22023';
    end if;
  end if;
  if v_method = 'mixto' then
    if jsonb_typeof(p_parts) is distinct from 'array' or jsonb_array_length(p_parts) = 0 then
      raise exception 'El pago mixto necesita el detalle de cada medio.' using errcode = '22023';
    end if;
    for v_part in select value from jsonb_array_elements(p_parts) loop
      v_part_method := lower(btrim(coalesce(v_part->>'method', '')));
      v_part_amount := round(coalesce((v_part->>'amount')::numeric, 0), 2);
      if public.reinstatement_cash_account(v_part_method) = '' or v_part_amount <= 0 then
        raise exception 'Hay un medio del pago mixto que no está habilitado.' using errcode = '22023';
      end if;
      if v_part_method = 'transferencia' and coalesce((v_part->>'verified')::boolean, false) is not true then
        raise exception 'La transferencia sigue pendiente de confirmación.' using errcode = '22023';
      end if;
      if v_part_method = 'mercadopago' and lower(coalesce(v_part->>'external_status', '')) <> 'approved' then
        raise exception 'Mercado Pago no está aprobado.' using errcode = '22023';
      end if;
      v_sum := round(v_sum + v_part_amount, 2);
    end loop;
    if v_sum is distinct from v_amount then
      raise exception 'El detalle mixto no suma el importe cobrado.' using errcode = '22023';
    end if;
  end if;

  v_receipt := 'RR-' || v_member.member_number || '-' || to_char(v_today, 'YYYYMMDD') || '-' || right(v_key, 4);
  perform set_config('app.reinstatement_collect', p_member_id::text, true);
  insert into public.member_payments (
    member_id, amount, paid_at, method, concept, period_label, receipt_number,
    recorded_by, idempotency_key, meta
  ) values (
    p_member_id, v_amount, v_today, v_method,
    'Reincorporación · cuota social',
    'Reincorporación',
    v_receipt,
    auth.uid(),
    'reinc-cobro:' || v_key,
    jsonb_build_object(
      'circuit', 'reincorporacion',
      'verified', coalesce(p_verified, false),
      'external_id', nullif(btrim(coalesce(p_external_id, '')), ''),
      'external_status', nullif(lower(btrim(coalesce(p_external_status, ''))), ''),
      'chargeScope', 'cuota_social',
      'parts', coalesce(p_parts, '[]'::jsonb),
      'payments_created', 1,
      'cash_income', true
    )
  ) returning * into v_payment;

  select id into v_entry
  from public.member_dues_entries
  where source = 'payment:' || v_payment.id::text;

  v_income := public.coa_id_by_name('Cuotas Sociales');
  if v_income is null then
    raise exception 'Falta la cuenta Cuotas Sociales.' using errcode = 'P0001';
  end if;
  insert into public.journal_entries (
    fiscal_period_id, entry_date, concept, reference, status,
    source_module, source_id, created_by
  ) values (
    (select id from public.fiscal_periods
      where not is_closed and v_today between starts_on and ends_on
      order by starts_on desc limit 1),
    v_today,
    'Cobro de reincorporación',
    v_receipt,
    'draft',
    'reincorporacion',
    v_payment.id,
    auth.uid()
  ) returning id into v_journal;

  if v_method = 'mixto' then
    for v_part in select value from jsonb_array_elements(p_parts) loop
      v_order := v_order + 1;
      v_account_id := public.coa_id_by_name(public.reinstatement_cash_account(v_part->>'method'));
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (v_journal, v_account_id, v_order, round((v_part->>'amount')::numeric, 2), 0, v_part->>'method');
    end loop;
  else
    v_account := public.reinstatement_cash_account(v_method);
    v_account_id := public.coa_id_by_name(v_account);
    v_order := 1;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
    values (v_journal, v_account_id, 1, v_amount, 0, v_account);
  end if;
  insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
  values (v_journal, v_income, v_order + 1, 0, v_amount, 'Cuotas Sociales');
  update public.journal_entries
  set status = 'posted', posted_at = now(), posted_by = auth.uid()
  where id = v_journal;
  update public.member_payments set journal_entry_id = v_journal where id = v_payment.id;
  update public.members
  set updated_at = now()
  where id = p_member_id
  returning outstanding_balance into v_balance;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'admin_reinstatement_payment', 'member', p_member_id,
    jsonb_build_object(
      'payment_id', v_payment.id,
      'journal_entry_id', v_journal,
      'amount', v_amount,
      'method', v_method,
      'receipt_number', v_receipt,
      'balance_after', v_balance,
      'reactivated', false
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'payment_id', v_payment.id,
    'journal_entry_id', v_journal,
    'entry_id', v_entry,
    'receipt_number', v_receipt,
    'amount', v_amount,
    'balance_after', v_balance,
    'reactivates', false,
    'payments_created', 1
  );
end;
$$;

create or replace function public.reincorporar_socio(
  p_member_id uuid,
  p_household_ids uuid[],
  p_idempotency_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_today date := public.club_today();
  v_act public.inactive_reinstatement_acts;
  v_id uuid;
  v_member public.members;
  v_balance numeric;
  v_agreement uuid;
  v_principal_agreement uuid;
  v_principal text;
  v_next date;
  v_month text;
  v_join date;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para reincorporar.' using errcode = '42501';
  end if;
  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.' using errcode = '22023';
  end if;
  if p_household_ids is null or cardinality(p_household_ids) = 0 or not (p_member_id = any (p_household_ids)) then
    raise exception 'La reincorporación tiene que incluir al socio elegido.' using errcode = '22023';
  end if;

  select * into v_act
  from public.inactive_reinstatement_acts
  where member_id = p_member_id and idempotency_key = v_key;
  if found then
    return jsonb_build_object(
      'already_applied', true,
      'next_due', v_act.next_due,
      'balance_at', v_act.balance_at,
      'household_ids', v_act.household_ids
    );
  end if;

  select coalesce(nullif(meta->>'familyPrincipalNumber', ''), member_number)
    into v_principal
  from public.members where id = p_member_id;
  foreach v_id in array p_household_ids loop
    select * into v_member from public.members where id = v_id for update;
    if not found then
      raise exception 'Hay un integrante que no existe.' using errcode = 'P0002';
    end if;
    if coalesce(nullif(v_member.meta->>'familyPrincipalNumber', ''), v_member.member_number) is distinct from v_principal
       and v_member.id is distinct from p_member_id then
      raise exception 'Ese integrante no pertenece a este grupo.' using errcode = '22023';
    end if;
    if public.member_is_operational(v_member, v_today) then
      continue;
    end if;
    if v_member.tier ilike '%no_socio%' then
      raise exception 'Un no socio no se reincorpora al circuito social.' using errcode = '22023';
    end if;
    v_balance := round(public.member_dues_balance(v_id), 2);
    select a.id into v_agreement
    from public.inactive_reinstatement_agreements a
    where a.member_id = v_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
    order by a.created_at desc
    limit 1;
    if v_id = p_member_id then
      v_principal_agreement := v_agreement;
    end if;
    if v_balance > 0.01 and v_agreement is null
       and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Queda saldo social sin un acuerdo que autorice la reincorporación.' using errcode = '22023';
    end if;
    if v_member.tier = 'grupo_familiar_familiar' and v_balance > 0.01 and v_agreement is null then
      raise exception 'El integrante tiene saldo propio sin un acuerdo.' using errcode = '22023';
    end if;
    if v_agreement is null and not exists (
      select 1 from public.inactive_reinstatement_runs where member_id = v_id
    ) and v_member.tier is distinct from 'grupo_familiar_familiar' then
      raise exception 'Falta la regularización o un acuerdo vigente.' using errcode = '22023';
    end if;

    v_month := to_char(v_today, 'YYYY-MM');
    if extract(day from v_today) > 10 or exists (
      select 1 from public.inactive_reinstatement_periods p
      where p.member_id = v_id and p.period = v_month
    ) then
      v_next := (date_trunc('month', v_today) + interval '1 month' + interval '9 days')::date;
    else
      v_next := (date_trunc('month', v_today) + interval '9 days')::date;
    end if;
    v_join := public.member_calendar_date(v_member.meta->>'fechaAltaRaw');

    update public.members
    set status = 'active',
        next_due_date = v_next,
        meta = (coalesce(meta, '{}'::jsonb) - 'bajaFecha') || jsonb_build_object(
          'reincorporatedOn', v_today,
          'reinstatementHistory', coalesce(meta->'reinstatementHistory', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
            'bajaFecha', meta->>'bajaFecha',
            'bajaMotivo', meta->>'bajaMotivo',
            'at', now(),
            'by', auth.uid()
          ))
        ),
        updated_at = now()
    where id = v_id;
    if v_join is not null and public.member_calendar_date((select meta->>'fechaAltaRaw' from public.members where id = v_id)) is distinct from v_join then
      raise exception 'La antigüedad no se puede reiniciar.' using errcode = 'P0001';
    end if;
  end loop;

  select round(public.member_dues_balance(p_member_id), 2) into v_balance;
  insert into public.inactive_reinstatement_acts (
    member_id, idempotency_key, household_ids, agreement_id, balance_at, next_due, created_by
  ) values (
    p_member_id, v_key, p_household_ids, v_principal_agreement, v_balance, v_next, auth.uid()
  ) returning * into v_act;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(), 'admin_reinstatement_activate', 'member', p_member_id,
    jsonb_build_object(
      'household_ids', p_household_ids,
      'balance_at', v_balance,
      'next_due', v_next,
      'payments_created', 0
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'next_due', v_next,
    'balance_at', v_balance,
    'household_ids', p_household_ids,
    'operational', public.member_is_operational((select m from public.members m where m.id = p_member_id), v_today),
    'payments_created', 0
  );
end;
$$;

revoke all on function public.cobrar_reincorporacion(uuid, numeric, text, text, boolean, text, text, jsonb) from public, anon;
revoke all on function public.reincorporar_socio(uuid, uuid[], text) from public, anon;
grant execute on function public.cobrar_reincorporacion(uuid, numeric, text, text, boolean, text, text, jsonb) to authenticated, service_role;
grant execute on function public.reincorporar_socio(uuid, uuid[], text) to authenticated, service_role;
