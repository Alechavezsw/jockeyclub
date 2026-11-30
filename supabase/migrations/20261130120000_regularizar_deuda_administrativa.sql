-- Regularización administrativa de deuda.
-- Baja el saldo de ficha y el pending del libro auxiliar en la misma transacción.
-- No inserta cobros, recibos ni movimientos de caja.
-- Solo un usuario autenticado con rol superadmin o contador. auth.uid() nulo no pasa.

create unique index if not exists member_dues_entries_source_idx
  on public.member_dues_entries (source)
  where source <> '';

create or replace function public.regularizar_deuda_administrativa(
  p_member_id uuid,
  p_amount numeric,
  p_expected_balance numeric,
  p_expected_auxiliary numeric,
  p_reason text,
  p_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_uid uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_key text := btrim(coalesce(p_idempotency_key, ''));
  v_amount numeric := round(p_amount, 2);
  v_source text;
  v_number text;
  v_meta jsonb;
  v_balance numeric;
  v_aux numeric;
  v_new_balance numeric;
  v_new_aux numeric;
  v_left numeric;
  v_take numeric;
  v_entry_id uuid;
  v_owner uuid;
  v_existing_amount numeric;
  v_line record;
  v_period record;
  v_item jsonb;
  v_cap numeric;
  v_periods jsonb := '[]'::jsonb;
  v_ledger jsonb := '[]'::jsonb;
  v_periods_audit jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Tenés que entrar con tu usuario para regularizar deuda.';
  end if;

  if not (
    public.user_has_role('superadmin')
    or public.user_has_role('accountant')
    or public.current_role() in ('superadmin', 'accountant')
  ) then
    raise exception 'Solo superadmin o contador pueden regularizar deuda.';
  end if;

  if char_length(v_reason) < 8 then
    raise exception 'Falta el motivo de la regularización (mínimo 8 caracteres).';
  end if;

  if v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'La clave de la operación no es válida.';
  end if;

  if p_amount is null or v_amount >= 0 then
    raise exception 'La regularización tiene que bajar deuda. No carga saldo ni genera un crédito.';
  end if;

  if p_expected_balance is null or p_expected_auxiliary is null then
    raise exception 'Falta el saldo anterior para controlar la operación.';
  end if;

  v_source := 'regularizacion:' || v_key;

  select m.member_number, coalesce(m.meta, '{}'::jsonb)
    into v_number, v_meta
  from public.members m
  where m.id = p_member_id
  for update;

  if not found then
    raise exception 'No está ese socio.';
  end if;

  if coalesce(v_number, '') = '' then
    raise exception 'El socio no tiene número de padrón.';
  end if;

  select e.id, e.member_id, e.amount
    into v_entry_id, v_owner, v_existing_amount
  from public.member_dues_entries e
  where e.source = v_source;

  if found then
    if v_owner is distinct from p_member_id then
      raise exception 'Esa clave ya se usó en otro socio.';
    end if;
    if round(v_existing_amount, 2) is distinct from v_amount then
      raise exception 'Esa clave ya se usó con otro importe.';
    end if;

    select m.outstanding_balance into v_new_balance
    from public.members m
    where m.id = p_member_id;

    select coalesce(round(sum(l.pending)::numeric, 2), 0)
      into v_new_aux
    from public.fee_ledger_lines l
    where l.member_number = v_number;

    return jsonb_build_object(
      'already_applied', true,
      'member_id', p_member_id,
      'outstanding_balance', v_new_balance,
      'auxiliary_balance', v_new_aux,
      'amount', v_amount,
      'entry_id', v_entry_id
    );
  end if;

  perform 1
  from public.fee_ledger_lines l
  where l.member_number = v_number
  for update;

  perform 1
  from public.member_dues_periods p
  where p.member_id = p_member_id
  for update;

  v_balance := round(public.member_dues_balance(p_member_id), 2);
  if v_balance is distinct from round(p_expected_balance, 2) then
    raise exception 'El saldo de la ficha cambió. Volvé a abrirla. Saldo actual: %', v_balance;
  end if;

  select coalesce(round(sum(l.pending)::numeric, 2), 0)
    into v_aux
  from public.fee_ledger_lines l
  where l.member_number = v_number;

  if v_aux is distinct from round(p_expected_auxiliary, 2) then
    raise exception 'El saldo del libro cambió. Volvé a abrir la ficha. Libro actual: %', v_aux;
  end if;

  if round(v_balance + v_amount, 2) < 0 then
    raise exception 'La regularización no puede dejar saldo a favor.';
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
  values (p_member_id, v_amount, 'regularizacion_administrativa', v_source, null)
  on conflict (source) where source <> '' do nothing
  returning id into v_entry_id;

  if v_entry_id is null then
    select e.id, e.member_id, e.amount
      into v_entry_id, v_owner, v_existing_amount
    from public.member_dues_entries e
    where e.source = v_source;

    if v_owner is distinct from p_member_id then
      raise exception 'Esa clave ya se usó en otro socio.';
    end if;
    if round(v_existing_amount, 2) is distinct from v_amount then
      raise exception 'Esa clave ya se usó con otro importe.';
    end if;

    select m.outstanding_balance into v_new_balance
    from public.members m where m.id = p_member_id;
    select coalesce(round(sum(l.pending)::numeric, 2), 0) into v_new_aux
    from public.fee_ledger_lines l where l.member_number = v_number;

    return jsonb_build_object(
      'already_applied', true,
      'member_id', p_member_id,
      'outstanding_balance', v_new_balance,
      'auxiliary_balance', v_new_aux,
      'amount', v_amount,
      'entry_id', v_entry_id
    );
  end if;

  v_left := abs(v_amount);
  for v_line in
    select l.id, l.pending
    from public.fee_ledger_lines l
    where l.member_number = v_number
      and l.pending > 0
    order by l.line_date nulls last, l.id
    for update
  loop
    exit when v_left <= 0.009;
    v_take := least(v_line.pending, v_left);
    update public.fee_ledger_lines
    set pending = round(pending - v_take, 2)
    where id = v_line.id;
    v_ledger := v_ledger || jsonb_build_array(jsonb_build_object(
      'id', v_line.id,
      'pending_before', v_line.pending,
      'pending_after', round(v_line.pending - v_take, 2)
    ));
    v_left := round(v_left - v_take, 2);
  end loop;

  v_left := abs(v_amount);
  for v_period in
    select p.due_on, p.capital_open, p.late_base
    from public.member_dues_periods p
    where p.member_id = p_member_id
      and p.capital_open > 0
    order by p.due_on
    for update
  loop
    exit when v_left <= 0.009;
    v_take := least(v_period.capital_open, v_left);
    update public.member_dues_periods
    set capital_open = round(capital_open - v_take, 2),
        late_base = round(greatest(0, coalesce(late_base, 0) - v_take), 2)
    where member_id = p_member_id
      and due_on = v_period.due_on;
    v_periods_audit := v_periods_audit || jsonb_build_array(jsonb_build_object(
      'due_on', v_period.due_on,
      'capital_open_before', v_period.capital_open,
      'capital_open_after', round(v_period.capital_open - v_take, 2)
    ));
    v_left := round(v_left - v_take, 2);
  end loop;

  if jsonb_typeof(v_meta -> 'duesOpenPeriods') = 'array' then
    v_left := abs(v_amount);
    for v_item in
      select value
      from jsonb_array_elements(v_meta -> 'duesOpenPeriods')
    loop
      if (v_item ? 'capital') or (v_item ? 'capitalOpen') then
        v_cap := coalesce((v_item ->> 'capitalOpen')::numeric, (v_item ->> 'capital')::numeric, 0);
        if v_left > 0.009 and v_cap > 0 then
          v_take := least(v_cap, v_left);
          v_cap := round(v_cap - v_take, 2);
          v_left := round(v_left - v_take, 2);
          v_item := v_item || jsonb_build_object('capital', v_cap, 'capitalOpen', v_cap);
        end if;
        if v_cap > 0.009 then
          v_periods := v_periods || jsonb_build_array(v_item);
        end if;
      else
        v_periods := v_periods || jsonb_build_array(v_item);
      end if;
    end loop;
    v_meta := v_meta || jsonb_build_object('duesOpenPeriods', v_periods);
  end if;

  v_new_balance := round(public.member_dues_balance(p_member_id), 2);
  v_meta := v_meta || jsonb_build_object(
    'unpaidCapital', v_new_balance,
    'lastAdminRegularization', jsonb_build_object(
      'at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'amount', v_amount,
      'reason', v_reason,
      'actor_id', v_uid,
      'idempotency_key', v_key,
      'payments_created', 0
    )
  );

  update public.members
  set meta = v_meta,
      updated_at = now()
  where id = p_member_id
  returning outstanding_balance into v_new_balance;

  select coalesce(round(sum(l.pending)::numeric, 2), 0)
    into v_new_aux
  from public.fee_ledger_lines l
  where l.member_number = v_number;

  insert into public.audit_logs (actor_id, action, entity, entity_id, payload)
  values (
    v_uid,
    'regularizacion_administrativa',
    'members',
    p_member_id,
    jsonb_build_object(
      'member_number', v_number,
      'amount', v_amount,
      'reason', v_reason,
      'idempotency_key', v_key,
      'source', v_source,
      'entry_id', v_entry_id,
      'old_outstanding_balance', v_balance,
      'new_outstanding_balance', v_new_balance,
      'old_auxiliary_balance', v_aux,
      'new_auxiliary_balance', v_new_aux,
      'ledger', v_ledger,
      'periods', v_periods_audit,
      'payments_created', 0,
      'cash_movements_created', 0,
      'actor_id', v_uid
    )
  );

  return jsonb_build_object(
    'already_applied', false,
    'member_id', p_member_id,
    'outstanding_balance', v_new_balance,
    'auxiliary_balance', v_new_aux,
    'amount', v_amount,
    'entry_id', v_entry_id
  );
end;
$fn$;

revoke all on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) from public;
revoke all on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) from anon;
grant execute on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) to authenticated;

comment on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) is
  'Regulariza deuda de un socio. Exige sesión, superadmin o contador, saldo anterior y clave única. No crea cobros ni caja.';
