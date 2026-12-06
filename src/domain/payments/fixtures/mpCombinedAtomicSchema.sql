
-- Esquema descartable para pruebas del cobro MP multiconcepto.
do $$begin create role anon nologin; exception when duplicate_object then null;end$$;
do $$begin create role authenticated nologin; exception when duplicate_object then null;end$$;
do $$begin create role service_role nologin; exception when duplicate_object then null;end$$;
create schema app_private;
grant usage on schema app_private to service_role;
create type public.entry_status as enum('draft','posted','void');
create table public.chart_of_accounts(
  id uuid primary key default gen_random_uuid(),code text unique not null,name text unique not null,
  account_type text not null default 'income',parent_id uuid,level smallint not null default 3,
  is_postable boolean default true,is_cash_account boolean default false,
  is_active boolean default true,description text,
  created_at timestamptz not null default now(),updated_at timestamptz not null default now()
);
insert into public.chart_of_accounts(code,name)
values ('1.1.08','Mercado Pago'),('2.1.08','Cuotas Sociales Cobradas por Adelantado'),
  ('4.1.01','Cuotas Sociales'),('5.1.07','Descuentos sobre cuotas');
create table public.fiscal_periods (
  id uuid primary key default gen_random_uuid(),
  starts_on date not null,ends_on date not null,is_closed boolean default false
);
insert into public.fiscal_periods(starts_on,ends_on) values ('2026-01-01','2026-12-31');
create table public.members(
  id uuid primary key,member_number text not null unique,status text not null default 'active',
  outstanding_balance numeric not null default 0,next_due_date date,
  overdue_since date,meta jsonb not null default '{}'::jsonb,updated_at timestamptz default now()
);
create table public.mp_intents(
  id uuid primary key,member_id uuid not null,member_number text,created_by uuid,kind text,
  status text,amount numeric,concept text,currency text,provider_payment_id text,
  applied_at timestamptz,meta jsonb not null default '{}'::jsonb,
  created_at timestamptz default now(),updated_at timestamptz default now()
);
create unique index mp_intents_provider_payment_uidx
  on public.mp_intents(provider_payment_id) where provider_payment_id is not null;
create table public.member_payments(
  id uuid primary key default gen_random_uuid(),member_id uuid not null,
  amount numeric not null,paid_at date not null,method text,concept text,
  period_label text,receipt_number text,journal_entry_id uuid,
  recorded_by uuid,meta jsonb not null default '{}'::jsonb,
  idempotency_key text,created_at timestamptz not null default now()
);
create table public.member_dues_entries (
  id uuid primary key default gen_random_uuid(),member_id uuid,amount numeric,
  kind text,source text,charge_scope text,created_at timestamptz default now()
);
create unique index mde_source_uidx on public.member_dues_entries(source) where source<>'';
create table public.member_dues_periods(
  member_id uuid,due_on date,capital numeric,capital_open numeric,late_base numeric,
  primary key(member_id,due_on)
);
create table public.dues_imputations(
  id uuid primary key default gen_random_uuid(),payment_id uuid,member_id uuid,
  due_on date,capital numeric,surcharge numeric,capital_open numeric,
  surcharge_open numeric,late_base_taken numeric,kind text,voided_at timestamptz,
  unique(payment_id,due_on)
);
create table public.fee_ledger_lines(
  id text primary key,member_number text,line_date date,type_label text,
  amount numeric,account_id text,pending numeric,collected numeric default 0,collected_at date,collected_at_label text
);
create table public.journal_entries(
  id uuid primary key default gen_random_uuid(),fiscal_period_id uuid,
  entry_date date,concept text,status public.entry_status,source_module text,
  source_id uuid,voided_at timestamptz,posted_at timestamptz
);
create table public.journal_lines(
  id uuid primary key default gen_random_uuid(),journal_entry_id uuid,
  account_id uuid,line_order int,debit numeric,credit numeric,memo text
);
create table public.audit_logs(
  id uuid primary key default gen_random_uuid(),action text,entity_type text,
  entity_id uuid,payload jsonb not null default '{}'::jsonb
);
create function public.club_today() returns date language sql stable
  as $fn$select '2026-12-05'::date$fn$;
create function public.mp_next_dues_date(d date) returns date language sql stable
  as $fn$select (date_trunc('month',d) + interval '1 month' + interval '9 days')::date$fn$;
create function public.member_id_is_dues_exempt(mid uuid) returns boolean
  language sql stable as $fn$select coalesce((select (meta->>'syntheticDuesExempt')::boolean
    from public.members where id=mid),false)$fn$;
create function public.member_dues_balance(mid uuid) returns numeric language sql stable
  as $fn$select coalesce(sum(amount),0) from public.member_dues_entries where member_id=mid$fn$;
-- Se adjunta el trigger real de keep_member_dues_balance desde mpProductionTriggers.sql.
