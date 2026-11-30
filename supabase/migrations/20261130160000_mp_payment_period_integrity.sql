-- El cobro de Mercado Pago guardaba period_label con el mes de la fecha de pago.
-- La etiqueta sale de las imputaciones vigentes, en orden, sin repetir el mes.
-- paid_at sigue siendo el día en que entró el dinero.
-- Esta migración no recorre cobros viejos: no crea pagos, asientos, caja ni créditos.

create or replace function public.dues_due_label(p_due date)
returns text
language sql
immutable
as $$
  select case
    when p_due = date '1899-12-10' then 'Primera cuota social'
    when p_due is null or p_due <= date '1900-01-10' then 'Saldo anterior'
    else (
      array['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']
    )[extract(month from p_due)::int] || ' de ' || to_char(p_due, 'YYYY')
  end
$$;

create or replace function public.payment_period_label(p_payment_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_payment public.member_payments%rowtype;
  v_labels text[] := array[]::text[];
  v_row record;
  v_name text;
  v_mark text;
  v_scope text;
  v_concept text;
  v_paid date;
begin
  select * into v_payment
  from public.member_payments
  where id = p_payment_id;
  if not found then
    return null;
  end if;

  v_paid := coalesce(v_payment.paid_at, current_date);
  for v_row in
    select i.due_on,
           bool_or(coalesce(i.capital_open, 0) > 0.009) as partial,
           bool_or(
             coalesce(i.kind, '') = 'adelanto'
             or (
               i.due_on >= (date_trunc('month', v_paid) + interval '1 month')::date
               and coalesce(i.surcharge, 0) <= 0.009
               and coalesce(i.capital_open, 0) <= 0.009
             )
           ) as advance
    from public.dues_imputations i
    where i.payment_id = p_payment_id
      and i.voided_at is null
    group by i.due_on
    order by i.due_on
  loop
    v_name := public.dues_due_label(v_row.due_on);
    v_mark := case
      when v_row.partial then ' (parcial)'
      when v_row.advance then ' (adelanto)'
      else ''
    end;
    if not ((v_name || v_mark) = any (v_labels)) then
      v_labels := array_append(v_labels, v_name || v_mark);
    end if;
  end loop;

  if cardinality(v_labels) = 1 then
    return v_labels[1];
  elsif cardinality(v_labels) = 2 then
    return v_labels[1] || ' y ' || v_labels[2];
  elsif cardinality(v_labels) > 2 then
    return array_to_string(v_labels[1:cardinality(v_labels) - 1], ', ')
      || ' y ' || v_labels[cardinality(v_labels)];
  end if;

  v_scope := lower(btrim(coalesce(v_payment.meta->>'chargeScope', '')));
  v_concept := lower(coalesce(v_payment.concept, ''));
  if v_scope = 'abono_tenis' or v_concept like '%abono tenis%' then
    return 'Abono tenis';
  end if;
  if v_scope in ('reserva', 'booking') or v_concept ~ 'reserva|seña|salon|salón' then
    return 'Reserva';
  end if;
  if v_scope = 'pileta' or v_concept like '%pileta%' then
    return 'Canon pileta';
  end if;
  return null;
end;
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
begin
  select period_label, paid_at, amount, journal_entry_id, meta
    into v_old, v_paid, v_amount, v_journal, v_meta
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No está el cobro.';
  end if;

  if lower(coalesce(v_meta->>'status', '')) = 'void' then
    return jsonb_build_object(
      'payment_id', p_payment_id,
      'skipped', 'void',
      'period_label', v_old,
      'payments_created', 0,
      'journal_entries_created', 0,
      'cash_movements_created', 0
    );
  end if;

  v_new := public.payment_period_label(p_payment_id);
  update public.member_payments
  set period_label = v_new
  where id = p_payment_id
    and period_label is distinct from v_new;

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

create or replace function public.audit_fee_ledger_against_ficha(p_member_number text)
returns table (
  member_number text,
  outstanding_balance numeric,
  line_id text,
  line_date date,
  description text,
  pending numeric,
  finding text
)
language sql
stable
security definer
set search_path = public
as $$
  select m.member_number,
         m.outstanding_balance,
         l.id,
         l.line_date,
         l.description,
         l.pending,
         'El libro tiene pendiente y la ficha está en cero. No se genera deuda ni se toca la imputación.'
  from public.members m
  join public.fee_ledger_lines l on l.member_number = m.member_number
  where m.member_number = p_member_number
    and coalesce(l.pending, 0) > 0.009
    and coalesce(m.outstanding_balance, 0) <= 0.01
  order by l.line_date, l.id
$$;

revoke all on function public.dues_due_label(date) from public;
revoke all on function public.payment_period_label(uuid) from public;
revoke all on function public.sync_member_payment_period_label(uuid) from public;
revoke all on function public.audit_fee_ledger_against_ficha(text) from public;

do $grant$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.payment_period_label(uuid) from anon;
    revoke all on function public.sync_member_payment_period_label(uuid) from anon;
    revoke all on function public.audit_fee_ledger_against_ficha(text) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on function public.payment_period_label(uuid) from authenticated;
    revoke all on function public.sync_member_payment_period_label(uuid) from authenticated;
    revoke all on function public.audit_fee_ledger_against_ficha(text) from authenticated;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.payment_period_label(uuid) to service_role;
    grant execute on function public.sync_member_payment_period_label(uuid) to service_role;
    grant execute on function public.audit_fee_ledger_against_ficha(text) to service_role;
  end if;
end
$grant$;

do $patch$
declare
  src text;
begin
  src := pg_get_functiondef('public.apply_mp_approved_payment(uuid,text,text,numeric)'::regprocedure);
  if position('to_char(current_date, ''MM/YYYY'')' in src) > 0 then
    src := replace(src, 'to_char(current_date, ''MM/YYYY'')', 'null');
  end if;
  if position('sync_member_payment_period_label(v_payment)' in src) = 0 then
    if position('returning id into v_payment;' in src) = 0 then
      raise exception 'No está el alta del cobro de Mercado Pago para etiquetar los períodos.';
    end if;
    src := replace(
      src,
      'returning id into v_payment;',
      'returning id into v_payment;' || E'\n\n    perform public.sync_member_payment_period_label(v_payment);'
    );
  end if;
  if position('to_char(current_date, ''MM/YYYY'')' in src) > 0
     or position('sync_member_payment_period_label(v_payment)' in src) = 0 then
    raise exception 'El período del cobro de Mercado Pago sigue saliendo del mes corriente.';
  end if;
  execute src;
end
$patch$;
