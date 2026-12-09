-- Tablas vacías con columnas, tipos y restricciones de la instalación vigente.
-- Solo infraestructura sintética de prueba: sin filas, personas ni credenciales de producción.
-- Las funciones financieras y los triggers reales se cargan por separado.
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS app_private;
CREATE SEQUENCE public.journal_entries_entry_number_seq;
CREATE TYPE public."account_type" AS ENUM ('asset','liability','equity','income','expense');
CREATE TYPE public."entry_status" AS ENUM ('draft','posted','void');
CREATE TYPE public."member_status" AS ENUM ('active','suspended','inactive','pending');
CREATE TABLE "app_private"."caja_detalle_imputado" (
  "payment_id" uuid NOT NULL,
  "auxiliares" jsonb NOT NULL,
  "periodos" jsonb NOT NULL
);

CREATE TABLE "app_private"."gate_installment_clearances" (
  "member_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "payment_id" uuid NOT NULL,
  "max_capital" numeric NOT NULL,
  "reason" text NOT NULL
);

CREATE TABLE "public"."app_settings" (
  "key" text NOT NULL,
  "value" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_by" uuid
);

CREATE TABLE "public"."audit_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "actor_id" uuid,
  "action" text NOT NULL,
  "entity_type" text NOT NULL,
  "entity_id" uuid,
  "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."chart_of_accounts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "code" text NOT NULL,
  "name" text NOT NULL,
  "account_type" account_type NOT NULL,
  "parent_id" uuid,
  "level" smallint DEFAULT 1 NOT NULL,
  "is_postable" boolean DEFAULT true NOT NULL,
  "is_cash_account" boolean DEFAULT false NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "description" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."dues_imputations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "payment_id" uuid NOT NULL,
  "member_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "capital" numeric(14,2) DEFAULT 0 NOT NULL,
  "surcharge" numeric(14,2) DEFAULT 0 NOT NULL,
  "capital_open" numeric(14,2) DEFAULT 0 NOT NULL,
  "surcharge_open" numeric(14,2) DEFAULT 0 NOT NULL,
  "late_base_taken" numeric(14,2) DEFAULT 0 NOT NULL,
  "voided_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "kind" text DEFAULT 'cobro'::text NOT NULL
);

CREATE TABLE "public"."fee_ledger_lines" (
  "id" text NOT NULL,
  "account_id" text NOT NULL,
  "member_number" text DEFAULT ''::text NOT NULL,
  "member_name" text DEFAULT ''::text NOT NULL,
  "dni" text DEFAULT ''::text NOT NULL,
  "line_date" date,
  "date_label" text DEFAULT ''::text NOT NULL,
  "collected_at" date,
  "collected_at_label" text DEFAULT ''::text NOT NULL,
  "type_label" text DEFAULT ''::text NOT NULL,
  "description" text DEFAULT ''::text NOT NULL,
  "amount" numeric(16,2) DEFAULT 0 NOT NULL,
  "collected" numeric(16,2) DEFAULT 0 NOT NULL,
  "pending" numeric(16,2) DEFAULT 0 NOT NULL,
  "source" text DEFAULT 'manual'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."fiscal_periods" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "year" integer NOT NULL,
  "starts_on" date NOT NULL,
  "ends_on" date NOT NULL,
  "is_closed" boolean DEFAULT false NOT NULL,
  "closed_at" timestamp with time zone,
  "closed_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."inactive_debt_plan" (
  "member_id" uuid NOT NULL,
  "member_number" text NOT NULL,
  "klass" text NOT NULL,
  "month_count" integer DEFAULT 0 NOT NULL,
  "original_capital" numeric(14,2) DEFAULT 0 NOT NULL,
  "original_surcharge" numeric(14,2) DEFAULT 0 NOT NULL,
  "simulated_capital" numeric(14,2) DEFAULT 0 NOT NULL,
  "credits_applied" numeric(14,2) DEFAULT 0 NOT NULL,
  "simulated_total" numeric(14,2) DEFAULT 0 NOT NULL,
  "block_reason" text DEFAULT ''::text NOT NULL,
  "periods" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "built_at" timestamp with time zone DEFAULT now() NOT NULL,
  "blocked_amount" numeric(14,2) DEFAULT 0 NOT NULL,
  "flags" text[] DEFAULT '{}'::text[] NOT NULL,
  "modality" text DEFAULT 'revision'::text NOT NULL
);

CREATE TABLE "public"."inactive_reinstatement_acts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "household_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
  "agreement_id" uuid,
  "balance_at" numeric(14,2) DEFAULT 0 NOT NULL,
  "next_due" date,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."inactive_reinstatement_agreements" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "principal_number" text,
  "reference_code" text NOT NULL,
  "approved_on" date,
  "status" text DEFAULT 'pendiente'::text NOT NULL,
  "original_amount" numeric(14,2),
  "authorized_amount" numeric(14,2),
  "waived_surcharge" numeric(14,2) DEFAULT 0 NOT NULL,
  "authorized_discount" numeric(14,2) DEFAULT 0 NOT NULL,
  "installments" integer,
  "conditions" text DEFAULT ''::text NOT NULL,
  "valid_from" date,
  "valid_to" date,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "document_ref" text,
  "covered_periods" text[] DEFAULT '{}'::text[] NOT NULL,
  "covered_concept" text DEFAULT 'cuota_social'::text NOT NULL,
  "recorded_by" uuid
);

CREATE TABLE "public"."inactive_reinstatement_periods" (
  "member_id" uuid NOT NULL,
  "period" text NOT NULL,
  "run_id" uuid NOT NULL,
  "original_capital" numeric(14,2) NOT NULL,
  "updated_capital" numeric(14,2) NOT NULL
);

CREATE TABLE "public"."inactive_reinstatement_runs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "modality" text NOT NULL,
  "agreement_id" uuid,
  "periods" text[] DEFAULT '{}'::text[] NOT NULL,
  "original_capital" numeric(14,2) NOT NULL,
  "updated_capital" numeric(14,2) NOT NULL,
  "waived_surcharge" numeric(14,2) NOT NULL,
  "credits_applied" numeric(14,2) NOT NULL,
  "adjustment" numeric(14,2) NOT NULL,
  "balance_before" numeric(14,2) NOT NULL,
  "balance_after" numeric(14,2) NOT NULL,
  "residual" numeric(14,2) NOT NULL,
  "entry_id" uuid,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."journal_entries" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "entry_number" bigint DEFAULT nextval('journal_entries_entry_number_seq'::regclass) NOT NULL,
  "fiscal_period_id" uuid NOT NULL,
  "entry_date" date NOT NULL,
  "concept" text NOT NULL,
  "reference" text,
  "status" entry_status DEFAULT 'draft'::entry_status NOT NULL,
  "source_module" text,
  "source_id" uuid,
  "created_by" uuid,
  "posted_by" uuid,
  "posted_at" timestamp with time zone,
  "voided_by" uuid,
  "voided_at" timestamp with time zone,
  "void_reason" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."journal_lines" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "journal_entry_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "line_order" smallint DEFAULT 1 NOT NULL,
  "debit" numeric(14,2) DEFAULT 0 NOT NULL,
  "credit" numeric(14,2) DEFAULT 0 NOT NULL,
  "memo" text
);

CREATE TABLE "public"."member_dues_entries" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "amount" numeric(14,2) NOT NULL,
  "kind" text NOT NULL,
  "source" text DEFAULT ''::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "charge_scope" text
);

CREATE TABLE "public"."member_dues_frozen_agreements" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "original_amount" numeric(14,2) NOT NULL,
  "no_repricing" boolean DEFAULT true NOT NULL,
  "no_surcharge" boolean DEFAULT true NOT NULL,
  "authorized_by" uuid,
  "authorized_by_label" text NOT NULL,
  "authorized_at" timestamp with time zone DEFAULT now() NOT NULL,
  "note" text DEFAULT ''::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "revoked_at" timestamp with time zone,
  "revoked_by" uuid,
  "revoke_reason" text
);

CREATE TABLE "public"."member_dues_frozen_periods" (
  "agreement_id" uuid NOT NULL,
  "member_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "capital_authorized" numeric(14,2) NOT NULL
);

CREATE TABLE "public"."member_dues_periods" (
  "member_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "capital" numeric(14,2) NOT NULL,
  "capital_open" numeric(14,2) NOT NULL,
  "late_base" numeric(14,2) DEFAULT 0 NOT NULL
);

CREATE TABLE "public"."member_payment_plans" (
  "member_id" uuid NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "origin" text DEFAULT 'connect'::text NOT NULL,
  "note" text DEFAULT ''::text NOT NULL,
  "installments" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "public"."member_payments" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "amount" numeric(14,2) NOT NULL,
  "paid_at" date DEFAULT CURRENT_DATE NOT NULL,
  "method" text,
  "concept" text,
  "period_label" text,
  "receipt_number" text,
  "journal_entry_id" uuid,
  "recorded_by" uuid,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "idempotency_key" text
);

CREATE TABLE "public"."members" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "profile_id" uuid,
  "member_number" text NOT NULL,
  "card_number" text,
  "full_name" text NOT NULL,
  "phone" text,
  "email" text,
  "tier" text DEFAULT 'socio_individual'::text NOT NULL,
  "status" member_status DEFAULT 'active'::member_status NOT NULL,
  "outstanding_balance" numeric(14,2) DEFAULT 0 NOT NULL,
  "years_active" integer DEFAULT 0 NOT NULL,
  "joined_at" date DEFAULT CURRENT_DATE NOT NULL,
  "next_due_date" date,
  "overdue_since" date,
  "disciplines" text[] DEFAULT '{}'::text[] NOT NULL,
  "document_number" text,
  "address" text,
  "city" text DEFAULT 'Rivadavia'::text,
  "province" text DEFAULT 'San Juan'::text,
  "notes" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "phone_alt" text,
  "postal_code" text,
  "document_type" text,
  "birth_date" date,
  "gender" text,
  "marital_status" text,
  "nationality" text,
  "emergency_contact" text,
  "emergency_phone" text,
  "payment_method" text,
  "billing_name" text,
  "cuit_cuil" text,
  "tax_condition" text,
  "photo_url" text,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "credential_token" text DEFAULT encode(gen_random_bytes(16), 'hex'::text),
  "card_last4" text
);

CREATE TABLE "public"."mp_intents" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "kind" text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "member_id" uuid,
  "member_number" text,
  "amount" numeric(14,2) NOT NULL,
  "currency" text DEFAULT 'ARS'::text NOT NULL,
  "preference_id" text,
  "init_point" text,
  "sandbox_init_point" text,
  "preapproval_id" text,
  "provider_payment_id" text,
  "external_reference" text NOT NULL,
  "payer_email" text,
  "concept" text,
  "back_url" text,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "applied_at" timestamp with time zone,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."caja_detalle_imputado" ADD CONSTRAINT "caja_detalle_imputado_pkey" PRIMARY KEY (payment_id);
ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_max_capital_check" CHECK ((max_capital > (0)::numeric));
ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_pkey" PRIMARY KEY (member_id, due_on);
ALTER TABLE "public"."app_settings" ADD CONSTRAINT "app_settings_pkey" PRIMARY KEY (key);
ALTER TABLE "public"."audit_logs" ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."chart_of_accounts" ADD CONSTRAINT "chart_of_accounts_code_key" UNIQUE (code);
ALTER TABLE "public"."chart_of_accounts" ADD CONSTRAINT "chart_of_accounts_level_check" CHECK (((level >= 1) AND (level <= 5)));
ALTER TABLE "public"."chart_of_accounts" ADD CONSTRAINT "chart_of_accounts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_capital_check" CHECK ((capital >= (0)::numeric));
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_capital_open_check" CHECK ((capital_open >= (0)::numeric));
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_late_base_taken_check" CHECK ((late_base_taken >= (0)::numeric));
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_payment_id_due_on_key" UNIQUE (payment_id, due_on);
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_surcharge_check" CHECK ((surcharge >= (0)::numeric));
ALTER TABLE "public"."dues_imputations" ADD CONSTRAINT "dues_imputations_surcharge_open_check" CHECK ((surcharge_open >= (0)::numeric));
ALTER TABLE "public"."fee_ledger_lines" ADD CONSTRAINT "fee_ledger_lines_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_range" CHECK ((ends_on > starts_on));
ALTER TABLE "public"."fiscal_periods" ADD CONSTRAINT "fiscal_periods_year_name_key" UNIQUE (year, name);
ALTER TABLE "public"."inactive_debt_plan" ADD CONSTRAINT "inactive_debt_plan_modality" CHECK ((modality = ANY (ARRAY['ordinaria'::text, 'acuerdo'::text, 'revision'::text])));
ALTER TABLE "public"."inactive_debt_plan" ADD CONSTRAINT "inactive_debt_plan_pkey" PRIMARY KEY (member_id);
ALTER TABLE "public"."inactive_reinstatement_acts" ADD CONSTRAINT "inactive_reinstatement_acts_member_id_idempotency_key_key" UNIQUE (member_id, idempotency_key);
ALTER TABLE "public"."inactive_reinstatement_acts" ADD CONSTRAINT "inactive_reinstatement_acts_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."inactive_reinstatement_agreements" ADD CONSTRAINT "inactive_reinstatement_agreements_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."inactive_reinstatement_agreements" ADD CONSTRAINT "inactive_reinstatement_agreements_reference" UNIQUE (member_id, reference_code);
ALTER TABLE "public"."inactive_reinstatement_agreements" ADD CONSTRAINT "inactive_reinstatement_agreements_status" CHECK ((status = ANY (ARRAY['pendiente'::text, 'aprobado'::text, 'vigente'::text, 'cumplido'::text, 'incumplido'::text, 'revocado'::text, 'vencido'::text])));
ALTER TABLE "public"."inactive_reinstatement_periods" ADD CONSTRAINT "inactive_reinstatement_periods_pkey" PRIMARY KEY (member_id, period);
ALTER TABLE "public"."inactive_reinstatement_runs" ADD CONSTRAINT "inactive_reinstatement_runs_member_id_idempotency_key_key" UNIQUE (member_id, idempotency_key);
ALTER TABLE "public"."inactive_reinstatement_runs" ADD CONSTRAINT "inactive_reinstatement_runs_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."journal_entries" ADD CONSTRAINT "journal_entries_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."journal_lines" ADD CONSTRAINT "journal_lines_credit_check" CHECK ((credit >= (0)::numeric));
ALTER TABLE "public"."journal_lines" ADD CONSTRAINT "journal_lines_debit_check" CHECK ((debit >= (0)::numeric));
ALTER TABLE "public"."journal_lines" ADD CONSTRAINT "journal_lines_one_side" CHECK ((((debit > (0)::numeric) AND (credit = (0)::numeric)) OR ((credit > (0)::numeric) AND (debit = (0)::numeric))));
ALTER TABLE "public"."journal_lines" ADD CONSTRAINT "journal_lines_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."member_dues_entries" ADD CONSTRAINT "member_dues_entries_charge_scope_chk" CHECK (((charge_scope IS NULL) OR (charge_scope = ANY (ARRAY['cuota_social'::text, 'abono_tenis'::text, 'reserva'::text, 'otro'::text]))));
ALTER TABLE "public"."member_dues_entries" ADD CONSTRAINT "member_dues_entries_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."member_dues_frozen_agreements" ADD CONSTRAINT "member_dues_frozen_agreements_original_amount_check" CHECK ((original_amount >= (0)::numeric));
ALTER TABLE "public"."member_dues_frozen_agreements" ADD CONSTRAINT "member_dues_frozen_agreements_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."member_dues_frozen_agreements" ADD CONSTRAINT "member_dues_frozen_agreements_status_check" CHECK ((status = ANY (ARRAY['active'::text, 'revoked'::text, 'settled'::text])));
ALTER TABLE "public"."member_dues_frozen_periods" ADD CONSTRAINT "member_dues_frozen_periods_capital_authorized_check" CHECK ((capital_authorized > (0)::numeric));
ALTER TABLE "public"."member_dues_frozen_periods" ADD CONSTRAINT "member_dues_frozen_periods_pkey" PRIMARY KEY (agreement_id, due_on);
ALTER TABLE "public"."member_dues_periods" ADD CONSTRAINT "member_dues_periods_capital_check" CHECK ((capital >= (0)::numeric));
ALTER TABLE "public"."member_dues_periods" ADD CONSTRAINT "member_dues_periods_capital_open_check" CHECK ((capital_open >= (0)::numeric));
ALTER TABLE "public"."member_dues_periods" ADD CONSTRAINT "member_dues_periods_late_base_check" CHECK ((late_base >= (0)::numeric));
ALTER TABLE "public"."member_dues_periods" ADD CONSTRAINT "member_dues_periods_pkey" PRIMARY KEY (member_id, due_on);
ALTER TABLE "public"."member_payment_plans" ADD CONSTRAINT "member_payment_plans_origin_check" CHECK ((origin = ANY (ARRAY['connect'::text, 'previo'::text])));
ALTER TABLE "public"."member_payment_plans" ADD CONSTRAINT "member_payment_plans_pkey" PRIMARY KEY (member_id);
ALTER TABLE "public"."member_payment_plans" ADD CONSTRAINT "member_payment_plans_status_check" CHECK ((status = ANY (ARRAY['active'::text, 'closed'::text])));
ALTER TABLE "public"."member_payments" ADD CONSTRAINT "member_payments_amount_check" CHECK ((amount >= (0)::numeric));
ALTER TABLE "public"."member_payments" ADD CONSTRAINT "member_payments_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."members" ADD CONSTRAINT "members_card_number_key" UNIQUE (card_number);
ALTER TABLE "public"."members" ADD CONSTRAINT "members_member_number_key" UNIQUE (member_number);
ALTER TABLE "public"."members" ADD CONSTRAINT "members_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."members" ADD CONSTRAINT "members_profile_id_key" UNIQUE (profile_id);
ALTER TABLE "public"."mp_intents" ADD CONSTRAINT "mp_intents_amount_check" CHECK ((amount >= (0)::numeric));
ALTER TABLE "public"."mp_intents" ADD CONSTRAINT "mp_intents_external_reference_key" UNIQUE (external_reference);
ALTER TABLE "public"."mp_intents" ADD CONSTRAINT "mp_intents_kind_check" CHECK ((kind = ANY (ARRAY['dues'::text, 'pool'::text, 'subscription'::text, 'booking'::text, 'reservation'::text])));
ALTER TABLE "public"."mp_intents" ADD CONSTRAINT "mp_intents_pkey" PRIMARY KEY (id);
ALTER TABLE "public"."mp_intents" ADD CONSTRAINT "mp_intents_status_check" CHECK ((status = ANY (ARRAY['pending'::text, 'in_process'::text, 'approved'::text, 'authorized'::text, 'rejected'::text, 'cancelled'::text])));

CREATE UNIQUE INDEX member_dues_entries_source_test_idx ON public.member_dues_entries(source) WHERE source <> '';
CREATE UNIQUE INDEX member_payments_idempotency_test_idx ON public.member_payments(idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('test.auth_role',true),''),'authenticated')
$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN current_setting('test.role',true)='anon' THEN NULL::uuid
    ELSE coalesce(nullif(current_setting('test.uid',true),''),'11111111-1111-4111-8111-000000000999')::uuid END
$$;
CREATE FUNCTION public.club_today() RETURNS date LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('test.today',true),'')::date, date '2026-12-09')
$$;
CREATE FUNCTION public.current_role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('test.role',true),''),'superadmin')
$$;
CREATE FUNCTION public.user_has_role(p_role text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT public.current_role()=p_role
$$;
CREATE FUNCTION public.has_capability(cap text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT public.current_role() IN ('superadmin','admin')
    OR (public.current_role()='cashier' AND cap='payments.collect')
    OR (public.current_role()='accountant' AND cap IN ('payments.collect','payments.void'))
    OR cap=ANY(string_to_array(coalesce(current_setting('test.capabilities',true),''),','))
$$;
CREATE FUNCTION public.has_staff_access() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT public.current_role() IN ('superadmin','admin','cashier','accountant','admin_employee','gate_operator')
$$;
CREATE FUNCTION public.member_is_dues_exempt(m public.members) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT m.tier LIKE 'grupo_familiar_%' OR m.tier IN ('vitalicio','socio_vitalicio','fundador','comision')
$$;
CREATE FUNCTION public.member_id_is_dues_exempt(m uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT public.member_is_dues_exempt(x) FROM public.members x WHERE x.id=m),false)
$$;
CREATE FUNCTION public.member_is_amet_dues(m public.members) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(m.tier LIKE '%amet%',false)
$$;
CREATE FUNCTION public.coa_id_by_name(p_name text) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT id FROM public.chart_of_accounts WHERE name=p_name AND is_active ORDER BY id LIMIT 1
$$;
-- Casos externos a este circuito no se introducen en estas pruebas; no hay
-- períodos perdonados, acuerdos congelados ni adelantos prefabricados.
CREATE FUNCTION public.member_social_month_fully_covered(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.cobro_admin_clear_rows(jsonb) RETURNS TABLE(clear_key text,due_on date,through_due date,period_due_ons date[],amount numeric)
  LANGUAGE sql STABLE AS $$ SELECT NULL::text,NULL::date,NULL::date,NULL::date[],NULL::numeric WHERE false $$;
CREATE FUNCTION public.cobro_clear_covers_due(date,date,date,date[]) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.cobro_due_already_paid(uuid,date) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.cobro_due_has_payment_evidence(uuid,date) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.cobro_reject_settled_tennis(uuid,date,numeric,numeric) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE FUNCTION public.cobro_reject_frozen_manipulation(uuid,text[],jsonb,numeric) RETURNS void LANGUAGE plpgsql AS $$ BEGIN RETURN; END $$;
CREATE FUNCTION public.cobro_due_uncovered_capital(m uuid,d date,b jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('uncovered',coalesce((SELECT capital_open FROM public.member_dues_periods WHERE member_id=m AND due_on=d),0),'budget',b)
$$;
CREATE FUNCTION public.cobro_apply_social_advance(uuid,uuid,numeric,jsonb,date) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT $3 $$;
CREATE FUNCTION public.cobro_next_due_after_advance(uuid,date) RETURNS date LANGUAGE sql STABLE AS $$ SELECT $2 $$;
CREATE FUNCTION app_private.social_recovery_period_blocked(meta jsonb,due date) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce(meta->'socialBillingExcluded'='true'::jsonb,false)
    OR (coalesce(meta->>'socialBillingResumeFrom','') ~ '^[0-9]{4}-[0-9]{2}$' AND to_char(due,'YYYY-MM') < meta->>'socialBillingResumeFrom')
$$;
CREATE FUNCTION app_private.caja_revertir_conceptos(uuid,public.members,text) RETURNS void LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'No se cargaron cobros del circuito Caja en este fixture.'; END
$$;

