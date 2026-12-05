-- Funciones reales de Connect copiadas el 05/12/2026 para ejecutar regresión
-- exclusivamente con PostgreSQL sintético; no contiene información de socios.
-- Estas copias son snapshots de funciones; revisar hashes contra Supabase antes de despliegue.
CREATE OR REPLACE FUNCTION public.sync_dues_open_snapshot()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member uuid;
  v_rows jsonb;
  v_capital numeric;
begin
  v_member := coalesce(new.member_id, old.member_id);
  if v_member is null then
    return coalesce(new, old);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', to_char(due_on, 'YYYY-MM-DD'),
      'capital', capital_open,
      'lateBase', late_base
    ) order by due_on), '[]'::jsonb),
    coalesce(sum(capital_open), 0)
  into v_rows, v_capital
  from public.member_dues_periods
  where member_id = v_member
    and capital_open > 0
    and due_on > date '1900-01-10';

  update public.members
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
    'duesOpenPeriods', v_rows,
    'unpaidCapital', round(v_capital, 2)
  )
  where id = v_member;

  return coalesce(new, old);
end;
$function$;

CREATE OR REPLACE FUNCTION public.sync_lila_parts_after_imputations()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_bal numeric;
  v_stock numeric;
  v_meta jsonb;
  v_cap numeric;
  v_sur numeric;
begin
  if new.voided_at is not null then
    return new;
  end if;
  if coalesce(new.kind, 'cuota') = 'adelanto' then
    return new;
  end if;

  v_cap := round(coalesce(new.capital, 0), 2);
  v_sur := round(coalesce(new.surcharge, 0), 2);
  if v_cap = 0 and v_sur = 0 then
    return new;
  end if;

  select outstanding_balance, coalesce(meta, '{}'::jsonb)
    into v_bal, v_meta
  from public.members
  where id = new.member_id
  for update;

  if not found then
    return new;
  end if;

  v_stock := greatest(0, coalesce((v_meta->>'unpaidSurcharges')::numeric, 0));

  if coalesce(v_bal, 0) <= 0 then
    v_meta := v_meta || jsonb_build_object(
      'unpaidCapital', 0,
      'unpaidSurcharges', 0,
      'unpaidInterest', 0,
      'unallocatedBalance', 0
    );
  else
    v_meta := v_meta || jsonb_build_object(
      'unpaidCapital',
      greatest(0, round(
        coalesce((v_meta->>'unpaidCapital')::numeric, v_bal, 0) - v_cap
      , 2)),
      'unpaidSurcharges',
      greatest(0, round(v_stock - least(v_stock, v_sur), 2))
    );
  end if;

  update public.members
  set meta = v_meta,
      updated_at = now()
  where id = new.member_id;

  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION app_private.sync_member_dates_from_receipt()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_period date;
  v_next date;
  v_balance numeric;
  v_open numeric;
  v_due numeric;
  v_member_number text;
BEGIN
  IF NEW.member_id IS NULL OR coalesce(NEW.amount,0) <= 0 THEN RETURN NEW; END IF;
  IF lower(coalesce(NEW.meta->>'status','')) IN ('void','rejected','cancelled','refunded') THEN RETURN NEW; END IF;
  IF NEW.concept ILIKE '%tenis%' OR NEW.concept ILIKE '%abono deportivo%' OR NEW.concept ILIKE '%reserva%' OR NEW.concept ILIKE '%pileta%'
     OR coalesce(NEW.meta->>'discountDetail','') ILIKE '%tenis%' THEN RETURN NEW; END IF;
  IF NOT (NEW.concept ILIKE '%cuota%' OR NEW.concept ILIKE '%socio familiar%'
       OR NEW.concept ILIKE '%socio individual%' OR NEW.meta->>'importKind'='Cuotas') THEN RETURN NEW; END IF;

  -- Los descuentos deben validarse en el flujo de cobro original; nunca aquí.
  IF coalesce(NEW.meta->>'discount','') ~ '^[0-9]+([.][0-9]+)?$'
     AND (NEW.meta->>'discount')::numeric > 0 THEN RETURN NEW; END IF;

  IF NEW.period_label ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' THEN
    v_period := make_date(split_part(NEW.period_label,'-',1)::int,split_part(NEW.period_label,'-',2)::int,1);
  ELSIF NEW.period_label ~ '^(0[1-9]|1[0-2])/[0-9]{4}$' THEN
    v_period := make_date(split_part(NEW.period_label,'/',2)::int,split_part(NEW.period_label,'/',1)::int,1);
  ELSE RETURN NEW; END IF;

  SELECT member_number INTO v_member_number FROM public.members WHERE id=NEW.member_id AND status='active';
  IF v_member_number IS NULL THEN RETURN NEW; END IF;

  SELECT greatest(
    coalesce((SELECT max(d.capital) FROM public.member_dues_periods d
              WHERE d.member_id=NEW.member_id AND date_trunc('month',d.due_on)=v_period),0),
    coalesce((SELECT max(l.amount) FROM public.fee_ledger_lines l
              WHERE l.member_number=v_member_number AND l.account_id IN ('fca-31','fca-33','fca-socio_familiar_amet','fca-socio_individual_amet')
                AND date_trunc('month',l.line_date)=v_period),0)
  ) INTO v_due;

  -- Sin una cuota/documento base para el período no se deduce cobertura.
  IF v_due < 0.01 OR NEW.amount + 0.01 < v_due THEN RETURN NEW; END IF;

  SELECT public.member_dues_balance(NEW.member_id) INTO v_balance;
  SELECT coalesce(sum(capital_open),0) INTO v_open
  FROM public.member_dues_periods WHERE member_id=NEW.member_id;
  IF coalesce(v_balance,0) > 0.01 OR coalesce(v_open,0) > 0.01 THEN RETURN NEW; END IF;

  v_next := (v_period + interval '1 month' + interval '9 days')::date;
  UPDATE public.members m
  SET next_due_date=greatest(coalesce(m.next_due_date,v_next),v_next),overdue_since=NULL
  WHERE m.id=NEW.member_id AND m.status='active' AND m.outstanding_balance <= 0.01
  AND (m.next_due_date IS NULL OR m.next_due_date < v_next OR m.overdue_since IS NOT NULL);

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.keep_member_dues_balance()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  -- Exentos: saldo = deuda en entries (abono tenis). Sin entries → 0.
  new.outstanding_balance := public.member_dues_balance(new.id);
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.assert_journal_balanced()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare v_debit numeric(14,2); v_credit numeric(14,2); v_status public.entry_status;
begin
  select status into v_status from public.journal_entries where id = coalesce(new.journal_entry_id, old.journal_entry_id);
  select coalesce(sum(debit),0), coalesce(sum(credit),0) into v_debit, v_credit
  from public.journal_lines where journal_entry_id = coalesce(new.journal_entry_id, old.journal_entry_id);
  if v_status = 'posted' and v_debit <> v_credit then
    raise exception 'Asiento desbalanceado: debe % != haber %', v_debit, v_credit;
  end if;
  if v_status = 'posted' and v_debit = 0 then
    raise exception 'Asiento publicado sin importes';
  end if;
  return coalesce(new, old);
end; $function$;

create trigger trg_sync_dues_open_snapshot
  after insert or delete or update on public.member_dues_periods
  for each row execute function public.sync_dues_open_snapshot();
create trigger trg_sync_lila_parts_after_imputations
  after insert on public.dues_imputations
  for each row execute function public.sync_lila_parts_after_imputations();
create trigger trg_zz_sync_member_due_dates_from_receipt
  after insert on public.member_payments
  for each row execute function app_private.sync_member_dates_from_receipt();
create trigger journal_lines_balance_trg
  after insert or delete or update on public.journal_lines
  for each row execute function public.assert_journal_balanced();

CREATE OR REPLACE FUNCTION public.assert_entry_balanced_on_post()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare v_debit numeric(14,2); v_credit numeric(14,2); v_closed boolean;
begin
  if new.status = 'posted' and old.status is distinct from 'posted' then
    select coalesce(sum(debit),0), coalesce(sum(credit),0) into v_debit, v_credit
    from public.journal_lines where journal_entry_id = new.id;
    if v_debit = 0 or v_debit <> v_credit then
      raise exception 'No se puede publicar un asiento desbalanceado (debe %, haber %)', v_debit, v_credit;
    end if;
    select is_closed into v_closed from public.fiscal_periods where id = new.fiscal_period_id;
    if v_closed then raise exception 'El período fiscal está cerrado'; end if;
    new.posted_at := coalesce(new.posted_at, now());
  end if;
  if old.status = 'posted' and new.status = 'draft' then
    raise exception 'Un asiento publicado no puede volver a borrador; anúlelo (void)';
  end if;
  return new;
end; $function$;

create trigger journal_entries_post_trg
  before update on public.journal_entries
  for each row execute function public.assert_entry_balanced_on_post();
