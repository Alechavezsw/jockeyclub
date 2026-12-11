-- Atomic Connect laboratory schema synchronization; reviewed synthetic environment only.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL search_path = public, extensions, pg_catalog;
DO $connect_lab_guard$
BEGIN
  IF to_regclass('app_private.connect_lab_environment') IS NULL THEN
    RAISE EXCEPTION 'Laboratory marker missing; refusing schema update';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app_private.connect_lab_environment
    WHERE project_ref = 'rkvjhezmkluimwoazpzo'
  ) OR EXISTS (
    SELECT 1 FROM app_private.connect_lab_environment
    WHERE project_ref IS DISTINCT FROM 'rkvjhezmkluimwoazpzo'
  ) THEN
    RAISE EXCEPTION 'Laboratory project marker does not match rkvjhezmkluimwoazpzo';
  END IF;
END
$connect_lab_guard$;
SET LOCAL check_function_bodies = off;

-- 010_structure.sql
CREATE TABLE "public"."club_event_zones" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "event_id" uuid NOT NULL,
  "code" smallint NOT NULL,
  "name" text NOT NULL,
  "color" text NOT NULL,
  "capacity" integer NOT NULL,
  "price" numeric(14,2) DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "tables_count" integer DEFAULT 0 NOT NULL,
  "seats_per_table" integer
);
ALTER TABLE "public"."club_event_zones" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "public"."club_event_zones" FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE "public"."event_registrations" ADD COLUMN "zone_id" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "attendees" jsonb DEFAULT '[]'::jsonb NOT NULL;

ALTER TABLE "public"."event_registrations" ADD COLUMN "payment_method" text;

ALTER TABLE "public"."event_registrations" ADD COLUMN "status" text DEFAULT 'active'::text NOT NULL;

ALTER TABLE "public"."event_registrations" ADD COLUMN "revoked_at" timestamp with time zone;

ALTER TABLE "public"."event_registrations" ADD COLUMN "revoked_by" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "revoke_reason" text;

ALTER TABLE "public"."event_registrations" ADD COLUMN "request_id" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "registered_by" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "reversal_entry_id" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "ticket_code" text;

ALTER TABLE "public"."event_registrations" ADD COLUMN "checked_in_at" timestamp with time zone;

ALTER TABLE "public"."event_registrations" ADD COLUMN "checked_in_by" uuid;

ALTER TABLE "public"."event_registrations" ADD COLUMN "payment_splits" jsonb DEFAULT '[]'::jsonb NOT NULL;

ALTER TABLE "public"."event_registrations" ADD COLUMN "table_seats" jsonb DEFAULT '[]'::jsonb NOT NULL;

CREATE TABLE "app_private"."family_link_suggestions" (
  "member_number" text NOT NULL,
  "principal_number" text NOT NULL,
  "method" text NOT NULL,
  "source" text DEFAULT 'lila-corte-2026-11-04'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."family_link_suggestions" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."family_link_suggestions" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."gate_installment_clearances" (
  "member_id" uuid NOT NULL,
  "due_on" date NOT NULL,
  "payment_id" uuid NOT NULL,
  "max_capital" numeric NOT NULL,
  "reason" text NOT NULL
);
ALTER TABLE "app_private"."gate_installment_clearances" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."gate_installment_clearances" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_allocations" (
  "payment_id" uuid NOT NULL,
  "item_id" uuid NOT NULL,
  "installment_id" uuid,
  "amount" numeric NOT NULL,
  "ledger_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "period_changes" jsonb DEFAULT '[]'::jsonb NOT NULL
);
ALTER TABLE "app_private"."reinstatement_allocations" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_allocations" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_cases" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "member_id" uuid NOT NULL,
  "request_id" text NOT NULL,
  "agreement_id" uuid,
  "balance_before" numeric NOT NULL,
  "final_amount" numeric NOT NULL,
  "discount" numeric NOT NULL,
  "household_ids" uuid[] NOT NULL,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."reinstatement_cases" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_cases" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_debt_items" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "case_id" uuid NOT NULL,
  "due_on" date,
  "amount" numeric NOT NULL,
  "pending" numeric NOT NULL,
  "ledger_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "period_sources" jsonb DEFAULT '[]'::jsonb NOT NULL
);
ALTER TABLE "app_private"."reinstatement_debt_items" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_debt_items" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_external_receipts" (
  "method" text NOT NULL,
  "reference" text NOT NULL,
  "payment_id" uuid NOT NULL
);
ALTER TABLE "app_private"."reinstatement_external_receipts" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_external_receipts" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_installments" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "plan_id" uuid NOT NULL,
  "number" integer NOT NULL,
  "due_on" date NOT NULL,
  "amount" numeric NOT NULL,
  "paid" numeric DEFAULT 0 NOT NULL
);
ALTER TABLE "app_private"."reinstatement_installments" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_installments" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_plans" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "case_id" uuid NOT NULL,
  "member_id" uuid NOT NULL,
  "agreement_id" uuid NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "original_amount" numeric NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."reinstatement_plans" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_plans" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_requests" (
  "request_id" text NOT NULL,
  "member_id" uuid NOT NULL,
  "operation" text NOT NULL,
  "payload" jsonb NOT NULL,
  "result" jsonb NOT NULL,
  "actor_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."reinstatement_requests" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_requests" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_update_months" (
  "member_id" uuid NOT NULL,
  "period" text NOT NULL,
  "run_id" uuid NOT NULL,
  "capital_before" numeric NOT NULL,
  "surcharge_before" numeric NOT NULL,
  "capital_after" numeric NOT NULL,
  "surcharge_after" numeric NOT NULL,
  "ledger_capital_ids" text[] DEFAULT '{}'::text[] NOT NULL,
  "ledger_surcharge_ids" text[] DEFAULT '{}'::text[] NOT NULL
);
ALTER TABLE "app_private"."reinstatement_update_months" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_update_months" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_update_runs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "request_id" text NOT NULL,
  "member_id" uuid NOT NULL,
  "quote" jsonb NOT NULL,
  "source_changes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "entry_id" uuid,
  "created_by" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."reinstatement_update_runs" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_update_runs" FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE "app_private"."reinstatement_voids" (
  "payment_id" uuid NOT NULL,
  "dues_entry_id" uuid NOT NULL,
  "journal_entry_id" uuid NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_private"."reinstatement_voids" ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_voids" FROM PUBLIC, anon, authenticated, service_role;

-- 020_functions_01.sql
CREATE OR REPLACE FUNCTION app_private.align_reinstatement_update_periods(p_member uuid, p_request text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare row record; pending numeric;
begin
 for row in select u.* from app_private.reinstatement_update_months u join app_private.reinstatement_update_runs r on r.id=u.run_id
   where r.member_id=p_member and r.request_id=p_request loop
   select coalesce(sum(greatest(l.pending,0)),0) into pending from public.fee_ledger_lines l where l.id=any(row.ledger_capital_ids);
   update public.member_dues_periods set capital_open=pending,late_base=least(late_base,pending)
     where member_id=p_member and to_char(due_on,'YYYY-MM')=row.period;
 end loop;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."align_reinstatement_update_periods"(p_member uuid, p_request text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.allocate_reinstatement_payment(p_case uuid, p_payment uuid, p_amount numeric, p_installment uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare m public.members; item record; line record; take numeric; rest numeric:=p_amount; line_rest numeric; line_take numeric;
 ledger_changes jsonb; period_changes jsonb; original jsonb; available numeric;
begin
 select * into strict m from public.members where id=(select member_id from app_private.reinstatement_cases where id=p_case) for update;
 for item in select * from app_private.reinstatement_debt_items where case_id=p_case and pending>0 order by due_on nulls first,id for update loop
   exit when rest<=0.009;
   take:=least(rest,item.pending);
   update app_private.reinstatement_debt_items set pending=round(pending-take,2) where id=item.id;
   ledger_changes:='[]'; period_changes:='[]';
   line_rest:=take;
   for original in select value from jsonb_array_elements(item.ledger_sources) loop
     exit when line_rest<=0.009;
     select (original->>'amount')::numeric-coalesce(sum((x->>'amount')::numeric),0) into available
       from app_private.reinstatement_allocations a cross join lateral jsonb_array_elements(a.ledger_changes)x
       where a.item_id=item.id and x->>'id'=original->>'id'
         and not exists(select 1 from app_private.reinstatement_voids v where v.payment_id=a.payment_id);
     if available<=0.009 then continue; end if;
     select l.id,l.pending,l.collected into line from public.fee_ledger_lines l
       where l.id=original->>'id' and l.member_number=m.member_number for update;
     if not found or line.pending<available-0.009 then
       raise exception 'Cambió una fuente del convenio. Conciliá el auxiliar antes de cobrar el plan.' using errcode='40001'; end if;
     line_take:=least(line_rest,available);
     update public.fee_ledger_lines set pending=round(pending-line_take,2),collected=round(coalesce(collected,0)+line_take,2) where id=line.id;
     ledger_changes:=ledger_changes||jsonb_build_array(jsonb_build_object('id',line.id,'amount',line_take));
     line_rest:=round(line_rest-line_take,2);
   end loop;
   if item.due_on is not null then
     line_rest:=take;
     for original in select value from jsonb_array_elements(item.period_sources) loop
       exit when line_rest<=0.009;
       select (original->>'amount')::numeric-coalesce(sum((x->>'amount')::numeric),0) into available
         from app_private.reinstatement_allocations a cross join lateral jsonb_array_elements(a.period_changes)x
         where a.item_id=item.id and x->>'dueOn'=original->>'dueOn'
           and not exists(select 1 from app_private.reinstatement_voids v where v.payment_id=a.payment_id);
       if available<=0.009 then continue; end if;
       select due_on,capital_open,late_base into line from public.member_dues_periods where member_id=m.id
         and due_on=(original->>'dueOn')::date for update;
       if not found or line.capital_open<available-0.009 then
         raise exception 'Cambió una obligación del convenio. Conciliá el período antes de cobrar el plan.' using errcode='40001'; end if;
       line_take:=least(line_rest,available);
       update public.member_dues_periods set capital_open=round(capital_open-line_take,2),
         late_base=round(greatest(0,coalesce(late_base,0)-line_take),2) where member_id=m.id and due_on=line.due_on;
       period_changes:=period_changes||jsonb_build_array(jsonb_build_object('dueOn',line.due_on,'amount',line_take,
         'lateBase',least(greatest(coalesce(line.late_base,0),0),line_take)));
       line_rest:=round(line_rest-line_take,2);
     end loop;
   end if;
   insert into app_private.reinstatement_allocations(payment_id,item_id,installment_id,amount,ledger_changes,period_changes)
     values(p_payment,item.id,p_installment,take,ledger_changes,period_changes);
   rest:=round(rest-take,2);
 end loop;
 if rest>0.009 then raise exception 'El pago supera la deuda original pendiente del trámite.' using errcode='22023'; end if;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."allocate_reinstatement_payment"(p_case uuid, p_payment uuid, p_amount numeric, p_installment uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.apply_reinstatement_category_corrections(p_principal uuid, p_ids uuid[], p_request text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare holder public.members; member public.members; correction jsonb; corrections jsonb:='[]'; why text; book numeric;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para corregir categorías de reincorporación.' using errcode='42501'; end if;
 select * into strict holder from public.members where id=p_principal for update;
 if p_ids is null or not(p_principal=any(p_ids)) then
   raise exception 'La corrección debe incluir al titular validado.' using errcode='22023'; end if;
 for member in select * from public.members where id=any(p_ids) order by id for update loop
   why:=app_private.reinstatement_block_reason(member,holder.member_number);
   if why is not null then raise exception '%: %',member.full_name,why using errcode='22023'; end if;
   correction:=app_private.reinstatement_category_correction(member,holder.member_number);
   if correction is null then continue; end if;
   book:=public.member_dues_balance(member.id);
   update public.members set tier=correction->>'toTier' where id=member.id;
   if public.member_dues_balance(member.id) is distinct from book
     or (select outstanding_balance from public.members where id=member.id) is distinct from book then
     raise exception 'La corrección de categoría no puede modificar la deuda.' using errcode='22023'; end if;
   correction:=correction||jsonb_build_object('memberId',member.id,'memberNumber',member.member_number);
   corrections:=corrections||jsonb_build_array(correction);
   insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
     values(auth.uid(),'reinstatement_family_category_corrected','members',member.id,
       correction||jsonb_build_object('requestId',p_request,'principalMemberId',p_principal,
         'quotaCategories',member.meta->'cuotaCategories','familyPrincipalNumber',member.meta->>'familyPrincipalNumber',
         'balancePreserved',book));
 end loop;
 return corrections;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."apply_reinstatement_category_corrections"(p_principal uuid, p_ids uuid[], p_request text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.apply_reinstatement_update(p_member uuid, p_request text, p_quote jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
<<apply_update>>
declare m public.members; row jsonb; actual jsonb; run_id uuid:=gen_random_uuid(); book_id uuid; account text;
 cap_ids text[]; late_ids text[]; dates date[]; d date; delta numeric; before_sources jsonb; after_sources jsonb;
 credit numeric; take numeric; line record; source_month record; cap_open numeric;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then raise insufficient_privilege; end if;
 select * into strict m from public.members where id=p_member for update;
 if public.member_is_operational(m,public.club_today()) then raise exception 'La actualización sólo pertenece a una reincorporación pendiente.' using errcode='42501'; end if;
 actual:=app_private.reinstatement_manual_update_quote(m.id,coalesce(p_quote->'manualAdditions','[]'));
 if actual is distinct from p_quote then raise exception 'La actualización cambió. Revisá nuevamente sus meses e importes.' using errcode='40001'; end if;
 if coalesce((actual->>'available')::boolean,false) is not true then raise exception '%',actual->>'reason' using errcode='22023'; end if;
 if exists(select 1 from app_private.reinstatement_update_runs r where r.request_id=p_request) then
   raise exception 'La actualización ya fue registrada por esa solicitud.' using errcode='23505'; end if;
 select jsonb_build_object('ledger',coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb),
   'periods',(select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on),'[]'::jsonb) from public.member_dues_periods p where p.member_id=m.id))
   into before_sources from public.fee_ledger_lines l where l.member_number=m.member_number;
 insert into app_private.reinstatement_update_runs(id,request_id,member_id,quote,created_by)
   values(run_id,p_request,m.id,actual,auth.uid());
 if coalesce((actual->>'manualIncluded')::numeric,0)>0 then
   perform app_private.reinstatement_move_manual_opening(m.id,(actual->>'manualIncluded')::numeric);
 end if;
 select l.account_id into account from public.fee_ledger_lines l where l.member_number=m.member_number
   and app_private.reinstatement_update_ledger_kind(l)='capital' order by l.line_date desc,l.id limit 1;
 account:=coalesce(account,case when m.tier='socio_individual' then 'fca-33' else 'fca-31' end);
 for row in select value from jsonb_array_elements(actual->'rows') where value->>'status' in ('full','partial') order by value->>'period' loop
   select coalesce(array_agg(value),'{}') into cap_ids from jsonb_array_elements_text(row->'ledgerCapitalIds');
   select coalesce(array_agg(value),'{}') into late_ids from jsonb_array_elements_text(row->'ledgerSurchargeIds');
   select coalesce(array_agg(value::date),'{}') into dates from jsonb_array_elements_text(row->'periodDueOns');
   cap_ids:=app_private.reinstatement_update_sources(m.id,run_id,row->>'period','capital',cap_ids,
     (row->>'originalCapital')::numeric,(row->>'capital')::numeric,account);
   late_ids:=app_private.reinstatement_update_sources(m.id,run_id,row->>'period','surcharge',late_ids,
     (row->>'originalSurcharge')::numeric,(row->>'surcharge')::numeric,account);
   
   if row->>'source'='manual' then
     update public.fee_ledger_lines set source='connect_reinstatement_manual_month',
       description=left(row->>'reason',1000) where id=any(cap_ids||late_ids);
   end if;
   if cardinality(dates)>1 then raise exception 'Hay más de una obligación para el mismo mes. Requiere conciliación.' using errcode='22023'; end if;
   d:=coalesce(dates[1],(row->>'dueOn')::date);
   if cardinality(dates)=0 then
     insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base)
       values(m.id,d,(row->>'capital')::numeric,(row->>'capital')::numeric,(row->>'capital')::numeric);
   elsif row->>'status'='full' then
     update public.member_dues_periods set capital=(row->>'capital')::numeric,
       capital_open=(row->>'capital')::numeric,late_base=(row->>'capital')::numeric where member_id=m.id and due_on=d;
   end if;
   insert into app_private.reinstatement_update_months(member_id,period,run_id,capital_before,surcharge_before,capital_after,surcharge_after,ledger_capital_ids,ledger_surcharge_ids)
     values(m.id,row->>'period',run_id,(row->>'originalCapital')::numeric,(row->>'originalSurcharge')::numeric,
       (row->>'capital')::numeric,(row->>'surcharge')::numeric,cap_ids,late_ids);
 end loop;
 -- Un crédito ya está en el libro: sólo se refleja su cobertura en las fuentes,
 -- sin otra entrada negativa ni otro descuento sobre el saldo.
 credit:=coalesce((actual->>'creditsPreserved')::numeric,0);
 for source_month in select * from app_private.reinstatement_update_months u where u.run_id=apply_update.run_id order by u.period loop
   exit when credit<=0.009;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(source_month.ledger_capital_ids)
     order by l.line_date,l.id for update loop
     exit when credit<=0.009; take:=least(credit,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=pending-take where id=line.id; credit:=credit-take;
   end loop;
   select coalesce(sum(greatest(l.pending,0)),0) into cap_open from public.fee_ledger_lines l where l.id=any(source_month.ledger_capital_ids);
   update public.member_dues_periods set capital_open=cap_open,late_base=least(late_base,cap_open)
     where member_id=m.id and to_char(due_on,'YYYY-MM')=source_month.period;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(source_month.ledger_surcharge_ids)
     order by l.line_date,l.id for update loop
     exit when credit<=0.009; take:=least(credit,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=pending-take where id=line.id; credit:=credit-take;
   end loop;
 end loop;
 delta:=(actual->>'adjustment')::numeric;
 if abs(delta)>0.009 then
   insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
     values(m.id,delta,'reinstatement_update','rf-update:'||md5(p_request),'cuota_social') returning id into book_id;
 end if;
 update public.members set meta=coalesce(meta,'{}')||jsonb_build_object('lastReinstatementDebtUpdate',jsonb_build_object(
   'requestId',p_request,'runId',run_id,'at',now(),'policy',actual->>'policy','periods',actual->'periods','adjustment',delta)),updated_at=now() where id=m.id;
 if public.member_dues_balance(m.id) is distinct from (actual->>'balanceAfter')::numeric then
   raise exception 'El saldo final no coincide con la actualización autorizada.' using errcode='40001'; end if;
 select jsonb_build_object('ledger',coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb),
   'periods',(select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on),'[]'::jsonb) from public.member_dues_periods p where p.member_id=m.id))
   into after_sources from public.fee_ledger_lines l where l.member_number=m.member_number;
 update app_private.reinstatement_update_runs set entry_id=book_id,source_changes=jsonb_build_object('before',before_sources,'after',after_sources) where id=run_id;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload) values(auth.uid(),'reinstatement_debt_updated','members',m.id,
   jsonb_build_object('requestId',p_request,'runId',run_id,'quote',actual,'entryId',book_id,'creditsAppliedAgain',0,'paymentsCreated',0));
 return actual||jsonb_build_object('runId',run_id,'entryId',book_id);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."apply_reinstatement_update"(p_member uuid, p_request text, p_quote jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.assert_reinstatement_collection(p_member_id uuid, p_rows jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare row jsonb; due_text text;
begin
 if not exists(select 1 from app_private.reinstatement_plans p join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
   where p.member_id=p_member_id and p.status='active' and a.status in ('aprobado','vigente')) then return; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)=0 then
   raise exception 'Esta ficha tiene un plan de reincorporación. Elegí una cuota social nueva o cobrá una cuota del plan.' using errcode='22023'; end if;
 for row in select value from jsonb_array_elements(p_rows) loop
   if jsonb_typeof(row)='object' and coalesce(row->>'scope',row->>'chargeScope','cuota_social') in ('abono_tenis','tenis','cuenta_colonia','cuenta_pileta') then continue; end if;
   due_text:=case when jsonb_typeof(row)='string' then row#>>'{}' else coalesce(row->>'dueOn',row->>'due_on') end;
   if coalesce(due_text,'') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
     raise exception 'Falta el período de la cuota social nueva.' using errcode='22023'; end if;
   if exists(select 1 from app_private.reinstatement_debt_items d join app_private.reinstatement_plans p on p.case_id=d.case_id
     join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
     where p.member_id=p_member_id and p.status='active' and a.status in ('aprobado','vigente') and d.pending>0.009 and left(d.due_on::text,7)=left(due_text,7)) then
     raise exception 'Ese período ya está financiado. Se cobra desde la cuota del plan de reincorporación.' using errcode='22023'; end if;
 end loop;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."assert_reinstatement_collection"(p_member_id uuid, p_rows jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_aplicar_conceptos(p member_payments, form jsonb, saldo_anterior numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare socio public.members; periodo public.member_dues_periods; linea record; seleccion jsonb; alcance text;
  fecha date; mes date; q jsonb; prior jsonb; before_state jsonb; after_state jsonb; x jsonb;
  capital_social numeric; pendiente_tenis numeric; disponible numeric; historico numeric;
  capital_aplicado numeric; mora numeric; mora_abierta numeric; incluido boolean;
  queda numeric; cubrir numeric; tomado numeric; historical_taken numeric; base_restante numeric;
  tenis numeric:=coalesce(nullif(form->>'tennisAmount','')::numeric,
    case when lower(coalesce(form->>'chargeScope','')) in ('abono_tenis','tenis','addon')
      then p.amount+coalesce((form->>'discount')::numeric,0) else 0 end);
  credito numeric:=coalesce((form->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((form->>'discount')::numeric,0);
  social numeric; suma_mora numeric:=0; social_capital numeric:=0; historical_social numeric:=0;
  historical_tennis numeric:=0; items jsonb:='[]'; ajuste numeric; auxiliares jsonb:='[]'; periodos jsonb:='[]';
  proof jsonb; future_credit boolean:=false; future_before jsonb; result jsonb;
begin
  select * into strict socio from public.members where id=p.member_id for update;
  social:=coalesce(nullif(form->>'socialAmount','')::numeric,p.amount+credito+descuento-tenis);
  if social<0 or tenis<0 or social+tenis<=0 or credito<0 or descuento<0
    or credito>social or (social>0 and credito+descuento>social)
    or social+tenis<>p.amount+credito+descuento then raise exception 'Desglose de Caja inválido.'; end if;
  -- registrar_cobro selló la evidencia ANTES de que el trigger del recibo moviera el libro.
  proof:=p.meta->'creditConsumption';
  if proof is null or (proof->>'explicitApplied')::numeric+(proof->>'negativeApplied')::numeric<>credito then
    raise exception 'Falta la evidencia canónica del saldo a favor.'; end if;

  -- Reutilizar únicamente el anticipo futuro existente: debe cubrir meses explícitos
  -- completos y nunca crea una obligación a partir de un saldo negativo heredado.
  future_credit:=credito>0 and tenis=0 and not exists(select 1 from public.member_dues_periods d
    where d.member_id=socio.id and to_char(d.due_on,'YYYY-MM') in
      (select left(v,7) from jsonb_array_elements_text(form->'dueOns') v));
  if future_credit then
    if not exists(select 1 from jsonb_array_elements(form->'schedule') s)
      or public.pos_normalize_due_ons(form) is distinct from (
        select jsonb_agg(to_jsonb(left(s->>'dueOn',10)) order by left(s->>'dueOn',10))
          from jsonb_array_elements(form->'schedule') s)
      or exists(select 1 from jsonb_array_elements(form->'schedule') s
        where (s->>'dueOn')::date<=date_trunc('month',public.club_today())+interval '1 month'-interval '1 day'
          or (s->>'capital')::numeric<>app_private.caja_current_social_tariff(socio)
          or coalesce((s->>'lateBase')::numeric,0)<>0)
      or (select coalesce(sum((s->>'capital')::numeric),0) from jsonb_array_elements(form->'schedule') s)<>social then
      raise exception 'El crédito requiere meses futuros completos y una tarifa vigente verificable.';
    end if;
    queda:=public.cobro_apply_social_advance(socio.id,p.id,social,form->'schedule',p.paid_at);
    if queda<>0 then raise exception 'No se pudo aplicar el crédito a los períodos solicitados.'; end if;
    for periodo in select d.* from public.member_dues_periods d join public.dues_imputations i
      on i.member_id=d.member_id and i.due_on=d.due_on where i.payment_id=p.id loop
      periodos:=periodos||jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',periodo.due_on,
        'before',null,'after',jsonb_build_object('capital',periodo.capital,'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base));
      items:=items||jsonb_build_object('scope','cuota_social','dueOn',periodo.due_on,'capital',periodo.capital,'surcharge',0,'historicalCapital',0);
    end loop;
    social_capital:=social;
  else
    if (proof->>'negativeApplied')::numeric>0 then
      raise exception 'El saldo negativo requiere un anticipo válido; no cancela por sí solo períodos históricos.';
    end if;
    foreach alcance in array array['cuota_social','abono_tenis'] loop
      queda:=case when alcance='cuota_social' then social else tenis end;
      if queda=0 then continue; end if;
      seleccion:=case when alcance='cuota_social' or social=0 then form->'dueOns' else form->'tennisPeriodDueOns' end;
      if jsonb_typeof(seleccion) is distinct from 'array' or jsonb_array_length(seleccion) not between 1 and 60 then
        raise exception 'Elegí los meses de cada concepto.'; end if;
      if exists(select 1 from jsonb_array_elements_text(seleccion) d group by left(d,7) having count(*)>1) then
        raise exception 'Hay un mes repetido en el mismo concepto.'; end if;
      for fecha in select d::date from jsonb_array_elements_text(seleccion) d order by 1 loop
        exit when queda=0;
        mes:=date_trunc('month',fecha)::date;
        if mes<=date '1900-01-10' or mes>date_trunc('month',public.club_today()) then
          raise exception 'El cobro requiere un mes liquidado.'; end if;
        begin
          select * into strict periodo from public.member_dues_periods where member_id=socio.id
            and due_on>=mes and due_on<mes+interval '1 month' for update;
        exception when no_data_found then
          if alcance='cuota_social' then raise exception 'No hay un período social liquidado para %.',mes; end if;
          periodo:=null;
        end;
        perform id from public.fee_ledger_lines where member_number=socio.member_number
          and line_date>=mes and line_date<mes+interval '1 month' order by id for update;
        before_state:=case when periodo.due_on is not null then jsonb_build_object('capital',periodo.capital,
          'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base) else null end;
        q:=app_private.caja_social_period_quote(socio.id,periodo.due_on);
        select coalesce(sum(greatest(pending,0)),0) into pendiente_tenis from public.fee_ledger_lines f
          where member_number=socio.member_number and line_date>=mes and line_date<mes+interval '1 month'
            and public.mp_is_tennis_fee(type_label);
        incluido:=coalesce((q->>'tennisIncluded')::boolean,false);
        if alcance='cuota_social' then
          if q is null then raise exception 'El capital del período % requiere conciliación.',mes; end if;
          if fecha<>periodo.due_on then raise exception 'El vencimiento social cambió.'; end if;
          disponible:=(q->>'capital')::numeric; historico:=(q->>'historicalCapital')::numeric;
          capital_social:=disponible;
          if (q->>'repriced')::boolean then
            update public.member_dues_periods set capital=capital+disponible-historico,
              capital_open=capital_open+disponible-historico,late_base=(q->>'lateBase')::numeric
              where member_id=socio.id and due_on=periodo.due_on returning * into periodo;
          end if;
          mora_abierta:=case when not public.dues_method_skips_surcharge(p.method) and public.club_today()>periodo.due_on
            then public.cobro_period_surcharge_open(socio.id,periodo.due_on,(q->>'lateBase')::numeric,disponible,public.club_today()) else 0 end;
        else
          disponible:=pendiente_tenis; historico:=pendiente_tenis; mora_abierta:=0;
          -- Tras imputar social dentro de esta misma operación la prueba privada
          -- aún no se insertó. El último detalle local prueba qué parte era tenis.
          if q is null and periodo.due_on is not null then
            select e into prior from jsonb_array_elements(periodos) e
              where (e->>'fecha')::date=periodo.due_on order by 1 desc limit 1;
            incluido:=coalesce((prior#>>'{tariffRemainder,tennisCapitalOpen}')::numeric,0)=pendiente_tenis and pendiente_tenis>0;
            if not incluido and periodo.capital_open not in (0,pendiente_tenis) then
              raise exception 'El capital del período % requiere conciliación.',mes; end if;
            incluido:=incluido or periodo.capital_open=pendiente_tenis;
          end if;
        end if;
        if disponible<=0 then raise exception 'El mes % ya no tiene saldo de %.',mes,alcance; end if;
        capital_aplicado:=least(disponible,queda); mora:=least(queda-capital_aplicado,mora_abierta);
        historical_taken:=case when capital_aplicado=disponible then historico else least(historico,capital_aplicado) end;
        cubrir:=historical_taken;
        for linea in select * from public.fee_ledger_lines f where member_number=socio.member_number
          and line_date>=mes and line_date<mes+interval '1 month' and pending>0
          and case when alcance='abono_tenis' then public.mp_is_tennis_fee(type_label) else app_private.caja_social_fee(f) end
          order by line_date,id loop
          exit when cubrir=0; tomado:=least(cubrir,linea.pending);
          update public.fee_ledger_lines set pending=pending-tomado,collected=collected+tomado,
            collected_at=p.paid_at,collected_at_label=to_char(p.paid_at,'DD/MM/YYYY') where id=linea.id;
          auxiliares:=auxiliares||jsonb_build_object('id',linea.id,'capital',tomado,'pending',linea.pending-tomado,
            'collectedBefore',linea.collected,'collectedAtBefore',linea.collected_at,'collectedAtLabelBefore',linea.collected_at_label);
          cubrir:=cubrir-tomado;
        end loop;
        if alcance='cuota_social' then
          social_capital:=social_capital+capital_aplicado; historical_social:=historical_social+historical_taken;
          base_restante:=round((q->>'lateBase')::numeric*(disponible-capital_aplicado)/disponible,2);
          insert into public.dues_imputations(payment_id,member_id,due_on,capital,surcharge,capital_open,surcharge_open,late_base_taken,kind)
            values(p.id,socio.id,fecha,capital_aplicado,mora,periodo.capital_open-capital_aplicado,
              case when not public.dues_method_skips_surcharge(p.method) and public.club_today()>fecha
                then public.cobro_period_surcharge_open(socio.id,fecha,base_restante,disponible-capital_aplicado,public.club_today())
                else 0 end,periodo.late_base-base_restante,'cobro');
        else
          historical_tennis:=historical_tennis+historical_taken; base_restante:=periodo.late_base;
        end if;
        if alcance='cuota_social' or incluido then
          update public.member_dues_periods set capital_open=capital_open-capital_aplicado,late_base=base_restante
            where member_id=socio.id and due_on=periodo.due_on returning * into periodo;
          prior:=case when alcance='cuota_social' then jsonb_build_object('source','caja_tarifa_vigente_v1',
            'sourcePaymentId',p.id,'dueOn',periodo.due_on,'capitalOpen',disponible-capital_aplicado,
            'historicalCapitalOpen',historico-historical_taken,'lateBase',base_restante,
            'periodCapitalOpen',periodo.capital_open,'tennisCapitalOpen',case when incluido then pendiente_tenis else 0 end)
            else coalesce(prior->'tariffRemainder',q) end;
          periodos:=periodos||jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',periodo.due_on,
            'before',before_state,'after',jsonb_build_object('capital',periodo.capital,'capitalOpen',periodo.capital_open,'lateBase',periodo.late_base),
            'tariffRemainder',prior);
        end if;
        items:=items||jsonb_build_object('scope',alcance,'dueOn',fecha,'capital',capital_aplicado,'surcharge',mora,'historicalCapital',historical_taken);
        queda:=queda-capital_aplicado-mora; suma_mora:=suma_mora+mora;
      end loop;
      if queda<>0 then raise exception 'El saldo seleccionado de % cambió.',alcance; end if;
    end loop;
  end if;

  if nullif(form->>'quota','') is not null and (form->>'quota')::numeric<>social_capital+tenis then
    raise exception 'La cuota enviada no coincide con el capital bruto imputado.'; end if;
  if nullif(form->>'surcharge','') is not null and (form->>'surcharge')::numeric<>suma_mora then
    raise exception 'La mora enviada no coincide con la mora bruta imputada.'; end if;
  if historical_social+historical_tennis>greatest(0,saldo_anterior)
    and not (social=0 and credito=0 and descuento=0 and app_private.social_recovery_tracked(socio.meta)
      and (select coalesce(sum(e.amount),0) from public.member_dues_entries e where e.member_id=socio.id
        and e.charge_scope='abono_tenis' and e.source is distinct from 'payment:'||p.id::text)>=tenis-0.01) then
    raise exception 'El saldo de la ficha cambió. Revisá la imputación antes de cobrar.'; end if;
  select -amount into ajuste from public.member_dues_entries where member_id=socio.id and source='payment:'||p.id;
  if coalesce(ajuste,0)<>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    select socio.id,ajuste,'payment_adjust','desglose:'||p.id,charge_scope from public.member_dues_entries where source='payment:'||p.id; end if;
  if historical_tennis>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,-historical_tennis,'payment','tenis:'||p.id,'abono_tenis'); end if;
  if historical_social>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,-historical_social,'payment','social:'||p.id,'cuota_social'); end if;
  if (proof->>'negativeApplied')::numeric>0 then insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values(socio.id,(proof->>'negativeApplied')::numeric,'credit_applied','credito:'||p.id,'cuota_social'); end if;
  -- El mes futuro no estaba cargado al libro. El efectivo se imputa al mes y al
  -- asiento; no se transforma además en un segundo saldo a favor en el libro.

  -- Consolidar una sola foto antes/después por mes. La imputación muestra el
  -- remanente TOTAL real; la proyección distingue social del tenis aún abierto.
  select coalesce(jsonb_agg(z order by z->>'fecha'),'[]') into periodos from (
    select jsonb_build_object('source','caja_tarifa_vigente_v1','fecha',a.due,
      'before',(array_agg(e->'before' order by ord))[1],
      'after',jsonb_build_object('capital',d.capital,'capitalOpen',d.capital_open,'lateBase',d.late_base),
      'tariffRemainder',(array_agg(e->'tariffRemainder' order by ord) filter(where e->'tariffRemainder' is not null
        and e->'tariffRemainder'<>'null'))[1]) z
    from jsonb_array_elements(periodos) with ordinality t(e,ord)
    cross join lateral (select (e->>'fecha')::date due) a
    join public.member_dues_periods d on d.member_id=socio.id and d.due_on=a.due
    group by a.due,d.capital,d.capital_open,d.late_base
  ) consolidated;
  result:='[]';
  for x in select value from jsonb_array_elements(periodos) loop
    prior:=x->'tariffRemainder';
    if prior is not null and prior<>'null' then
      select coalesce(sum(greatest(pending,0)),0) into pendiente_tenis from public.fee_ledger_lines f
        where f.member_number=socio.member_number and date_trunc('month',f.line_date)=date_trunc('month',(x->>'fecha')::date)
          and public.mp_is_tennis_fee(f.type_label);
      pendiente_tenis:=least(pendiente_tenis,(x#>>'{after,capitalOpen}')::numeric-(prior->>'capitalOpen')::numeric);
      prior:=prior||jsonb_build_object('source','caja_tarifa_vigente_v1','sourcePaymentId',p.id,
        'periodCapitalOpen',(x#>>'{after,capitalOpen}')::numeric,'tennisCapitalOpen',greatest(pendiente_tenis,0));
      x:=jsonb_set(x,'{tariffRemainder}',prior);
      if (prior->>'capitalOpen')::numeric>0 then
        -- Un pago deportivo puede reducir el período compartido. Documentar su
        -- nuevo resto sin imputar capital ni mora social ni marcar esa cuota paga.
        insert into public.dues_imputations(payment_id,member_id,due_on,capital,surcharge,capital_open,surcharge_open,late_base_taken,kind)
          values(p.id,socio.id,(x->>'fecha')::date,0,0,(x#>>'{after,capitalOpen}')::numeric,0,0,'caja_snapshot')
          on conflict(payment_id,due_on) do nothing;
      end if;
    end if;
    update public.dues_imputations set capital_open=(x#>>'{after,capitalOpen}')::numeric
      where payment_id=p.id and due_on=(x->>'fecha')::date;
    result:=result||x;
  end loop;
  insert into app_private.caja_detalle_imputado(payment_id,auxiliares,periodos) values(p.id,auxiliares,result);
  update public.members set meta=meta||jsonb_build_object('creditBalance',(proof->>'explicitAfter')::numeric)
      ||case when social>0 then jsonb_build_object('lastPaymentDate',p.paid_at) else '{}'::jsonb end,
    next_due_date=case when social>0 and not exists(select 1 from public.member_dues_periods d where d.member_id=socio.id and d.capital_open>0)
      then greatest(next_due_date,public.mp_next_dues_date((select max((i->>'dueOn')::date) from jsonb_array_elements(items) i
        where i->>'scope'='cuota_social'))) else next_due_date end,updated_at=now()
    where id=socio.id returning * into socio;
  update public.member_payments set meta=meta||jsonb_build_object('quota',social_capital+tenis,'surcharge',suma_mora,
    'balanceRemaining',socio.outstanding_balance,'chargeBreakdown',jsonb_build_object('items',items,'socialAmount',social,'tennisAmount',tenis))
    where id=p.id returning * into p;
  perform app_private.caja_refresh_financial_state(socio.id);
  return app_private.caja_collection_reply(p,false);
exception when too_many_rows then raise exception 'Hay más de un vencimiento en el mes elegido.';
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_aplicar_conceptos"(p member_payments, form jsonb, saldo_anterior numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_asiento_conceptos(p member_payments, form jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare partes jsonb; medio jsonb; lineas jsonb:='[]'; suma numeric:=0; importe numeric; cuenta text;
  credito numeric:=coalesce((p.meta->>'creditApplied')::numeric,0);
  descuento numeric:=coalesce((p.meta->>'discount')::numeric,0);
  social numeric:=coalesce((p.meta#>>'{chargeBreakdown,socialAmount}')::numeric,0);
  tenis numeric:=coalesce((p.meta#>>'{chargeBreakdown,tennisAmount}')::numeric,0);
  permiso text:=coalesce(current_setting('jockey.internal_cuotas_journal',true),''); asiento jsonb;
begin
  partes:=case when p.method='mixto' then form->'paymentSplits'
    else jsonb_build_array(jsonb_build_object('method',p.method,'amount',p.amount,'bankId',form->>'bankId')) end;
  if jsonb_typeof(partes) is distinct from 'array' then raise exception 'Faltan los medios de pago.'; end if;
  if exists(select 1 from jsonb_array_elements(partes) m where m->>'method' in ('tarjeta','pos')) then
    if current_setting('jockey.caja_pos_autorizado',true) is distinct from '1' then
      raise exception 'El cobro con tarjeta debe registrarse por la operación POS con cupón.'; end if;
    return null;
  end if;
  for medio in select value from jsonb_array_elements(partes) loop
    importe:=(medio->>'amount')::numeric;
    if importe is null or importe<0 or importe<>round(importe,2)
      or (importe=0 and (p.amount<>0 or credito<=0)) then raise exception 'Importe inválido del medio de pago.'; end if;
    if importe=0 then continue; end if;
    cuenta:=public.pos_resolve_journal_account(medio->>'method',medio->>'bankId');
    lineas:=lineas||jsonb_build_object('account',cuenta,'type','debit','amount',importe); suma:=suma+importe;
  end loop;
  if suma<>p.amount or social+tenis<>suma+credito+descuento then
    raise exception 'Los medios no coinciden con el importe recibido y la deuda imputada.'; end if;
  if credito>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',credito); end if;
  if descuento>0 then lineas:=lineas||jsonb_build_object('account','Descuentos sobre cuotas','type','debit','amount',descuento); end if;
  if social>0 then lineas:=lineas||jsonb_build_object('account','Cuotas Sociales','type','credit','amount',social); end if;
  if tenis>0 then lineas:=lineas||jsonb_build_object('account','Abonos de Tenis','type','credit','amount',tenis); end if;
  perform set_config('jockey.internal_cuotas_journal','1',true);
  asiento:=public.post_cuotas_journal_for_payment(p.id,jsonb_build_object('lines',lineas,'date',p.paid_at,'concept',p.concept));
  perform set_config('jockey.internal_cuotas_journal',permiso,true);
  update public.member_payments set journal_entry_id=(asiento#>>'{entry,id}')::uuid where id=p.id;
  return asiento;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_asiento_conceptos"(p member_payments, form jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_collection_reply(p member_payments, replay boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object('payment',to_jsonb(p),'outstandingBalance',m.outstanding_balance,
    'nextDueDate',m.next_due_date,'financialState',app_private.caja_financial_state(m.id),'idempotent',replay,
    'imputations',coalesce((select jsonb_agg(jsonb_build_object('dueOn',i.due_on,'capital',i.capital,
      'surcharge',i.surcharge,'capitalOpen',i.capital_open,'surchargeOpen',i.surcharge_open) order by i.due_on)
      from public.dues_imputations i where i.payment_id=p.id and i.voided_at is null),'[]'::jsonb),
    'journal',(select jsonb_build_object('entry',to_jsonb(e),'lines',coalesce((select jsonb_agg(to_jsonb(l)
      order by l.line_order) from public.journal_lines l where l.journal_entry_id=e.id),'[]'::jsonb),'idempotent',replay)
      from public.journal_entries e where e.source_module='cuotas' and e.source_id=p.id and e.voided_at is null limit 1))
  from public.members m where m.id=p.member_id
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_collection_reply"(p member_payments, replay boolean) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_collection_request(mid uuid, amount numeric, form jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object('memberId',mid,'amount',round(amount,2),'financial',
    coalesce((select jsonb_object_agg(key,value) from jsonb_each(form)
      where key=any(array['method','paidAt','dueOns','schedule','quota','surcharge','discount','discountDetail',
        'creditApplied','chargeScope','socialAmount','tennisAmount','tennisPeriodDueOns','paymentSplits',
        'bankId','paymentPlanId','financingPercent','financingFixed','financingBase','surchargeAmount',
        'voucherAmount','receiptParse','adelanto'])),'{}'::jsonb))
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_collection_request"(mid uuid, amount numeric, form jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_credit_proof(m members, requested numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare explicit_credit numeric:=greatest(coalesce(nullif(m.meta->>'creditBalance','')::numeric,0),0);
  negative_credit numeric:=greatest(-m.outstanding_balance,0); explicit_used numeric;
begin
  if requested is null or requested<0 or requested<>round(requested,2)
    or requested>round(explicit_credit+negative_credit,2) then
    raise exception 'El saldo a favor aplicado ya no está disponible.';
  end if;
  explicit_used:=least(requested,explicit_credit);
  return jsonb_build_object('version',1,'explicitBefore',explicit_credit,'explicitApplied',explicit_used,
    'explicitAfter',explicit_credit-explicit_used,'negativeBefore',negative_credit,
    'negativeApplied',requested-explicit_used);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_credit_proof"(m members, requested numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_current_social_tariff(m members)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare n integer; amount numeric;
begin
  select count(*),max((t->>'monthlyDues')::numeric) into n,amount
  from public.app_settings s cross join lateral jsonb_array_elements(s.value) t
  where s.key='member_tiers' and t->>'id'=m.tier
    and coalesce((t->>'isActive')::boolean,true);
  if n<>1 or amount is null or amount<=0 or amount<>round(amount,2) then
    raise exception 'La categoría no tiene una tarifa social vigente única. Revisá el catálogo.';
  end if;
  return amount;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_current_social_tariff"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_financial_state(mid uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object('creditBalance',greatest(coalesce(nullif(m.meta->>'creditBalance','')::numeric,0),0),
    'duesOpenPeriods',coalesce((select jsonb_agg(jsonb_build_object('dueOn',d.due_on,'capital',d.capital,
      'capitalOpen',d.capital_open,'lateBase',d.late_base) order by d.due_on)
      from public.member_dues_periods d where d.member_id=mid and d.capital_open>0.009),'[]'::jsonb),
    'unpaidCapital',(select coalesce(sum(greatest(d.capital_open,0)),0) from public.member_dues_periods d where d.member_id=mid),
    'duesTariffRemainders',coalesce((select jsonb_agg(r order by d.due_on)
      from public.member_dues_periods d cross join lateral app_private.caja_tariff_remainder(mid,d.due_on) r
      where d.member_id=mid and d.capital_open>0.009 and r is not null),'[]'::jsonb),
    'feeLedgerLines',coalesce((select jsonb_agg(to_jsonb(f) order by f.line_date,f.id)
      from public.fee_ledger_lines f where f.member_number=m.member_number),'[]'::jsonb))
  from public.members m where m.id=mid
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_financial_state"(mid uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_prior_due_payment_evidence(mid uuid, due date, current_payment uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
    where i.member_id=mid and i.due_on=due and i.voided_at is null and coalesce(i.capital,0)>0.01
      and p.id<>current_payment and coalesce(p.meta->>'status','paid') not in ('void','cancelled'))
  or exists(select 1 from public.member_payments p where p.member_id=mid and p.id<>current_payment
    and coalesce(p.meta->>'status','paid') not in ('void','cancelled')
    and (p.meta->'periodDueOns' @> to_jsonb(array[to_char(due,'YYYY-MM-DD')]) or exists(
      select 1 from jsonb_array_elements(coalesce(p.meta->'periodDueOns','[]')) e
      where left(coalesce(e->>'dueOn',e->>'date',trim(both '"' from e::text)),10)=to_char(due,'YYYY-MM-DD'))))
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_prior_due_payment_evidence"(mid uuid, due date, current_payment uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_refresh_financial_state(mid uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare state jsonb;
begin
  state:=app_private.caja_financial_state(mid);
  update public.members set meta=coalesce(meta,'{}'::jsonb)||(state-'feeLedgerLines'),updated_at=now() where id=mid;
  return state;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_refresh_financial_state"(mid uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_revertir_conceptos(p_pago uuid, p_socio members, p_motivo text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  detalle app_private.caja_detalle_imputado;
  x jsonb;
  origen public.journal_entries;
  reverso uuid;
  ejercicio uuid;
begin
  select * into strict detalle from app_private.caja_detalle_imputado where payment_id=p_pago;
  for x in select value from jsonb_array_elements(detalle.auxiliares) loop
    update public.fee_ledger_lines set collected=collected-(x->>'capital')::numeric,pending=pending+(x->>'capital')::numeric,
      collected_at=case when collected=(x->>'capital')::numeric then null else collected_at end,
      collected_at_label=case when collected=(x->>'capital')::numeric then null else collected_at_label end
      where member_number=p_socio.member_number and id::text=x->>'id' and pending=(x->>'pending')::numeric
        and collected>=(x->>'capital')::numeric;
    if not found then raise exception 'El auxiliar cambió después del cobro. Revisá la anulación.'; end if;
  end loop;
  for x in select value from jsonb_array_elements(detalle.periodos) with ordinality e(value,i) order by i desc loop
    if x->>'source'='caja_tarifa_vigente_v1' then
      if x->'before' is null or x->'before'='null'::jsonb then
        delete from public.member_dues_periods where member_id=p_socio.id and due_on=(x->>'fecha')::date
          and capital=(x#>>'{after,capital}')::numeric and capital_open=(x#>>'{after,capitalOpen}')::numeric
          and late_base=(x#>>'{after,lateBase}')::numeric;
        if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
        update public.members set meta=jsonb_set(meta,'{prepaidSocialDueOns}',coalesce((
          select jsonb_agg(d) from jsonb_array_elements(coalesce(meta->'prepaidSocialDueOns','[]')) d
          where trim(both '"' from d::text)<>x->>'fecha'),'[]')) where id=p_socio.id;
      else
        update public.member_dues_periods set capital=(x#>>'{before,capital}')::numeric,
          capital_open=(x#>>'{before,capitalOpen}')::numeric,late_base=(x#>>'{before,lateBase}')::numeric
          where member_id=p_socio.id and due_on=(x->>'fecha')::date
            and capital=(x#>>'{after,capital}')::numeric and capital_open=(x#>>'{after,capitalOpen}')::numeric
            and late_base=(x#>>'{after,lateBase}')::numeric;
        if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
      end if;
    else
    update public.member_dues_periods set capital_open=capital_open+(x->>'capital')::numeric,late_base=late_base+(x->>'base')::numeric
      where member_id=p_socio.id and due_on=(x->>'fecha')::date and capital_open=(x->>'restante')::numeric and late_base=(x->>'baseRestante')::numeric;
    if not found then raise exception 'El período cambió después del cobro. Revisá la anulación.'; end if;
    end if;
  end loop;
  insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    select member_id,-amount,'void','void-'||source,charge_scope from public.member_dues_entries
    where member_id=p_socio.id and source in ('payment:'||p_pago,'desglose:'||p_pago,'social:'||p_pago,'tenis:'||p_pago,'credito:'||p_pago);
  update public.members set meta=jsonb_set(meta,'{creditBalance}',to_jsonb(
    greatest(coalesce(nullif(meta->>'creditBalance','')::numeric,0),0)+coalesce((
      select (p.meta#>>'{creditConsumption,explicitApplied}')::numeric from public.member_payments p where p.id=p_pago),0)))
    where id=p_socio.id and exists(select 1 from public.member_payments p where p.id=p_pago and p.meta ? 'creditConsumption');
  select * into strict origen from public.journal_entries where source_module='cuotas' and source_id=p_pago and status='posted' and voided_at is null for update;
  select id into strict ejercicio from public.fiscal_periods where not is_closed and public.club_today() between starts_on and ends_on order by starts_on desc limit 1;
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id)
    values(ejercicio,public.club_today(),left('Anulación · '||p_motivo||' · '||origen.concept,240),'draft','anulacion_cuotas',p_pago) returning id into reverso;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    select reverso,account_id,line_order,credit,debit,memo from public.journal_lines where journal_entry_id=origen.id order by line_order;
  update public.journal_entries set status='posted',posted_at=now() where id=reverso;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_revertir_conceptos"(p_pago uuid, p_socio members, p_motivo text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_social_fee(l fee_ledger_lines)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select coalesce(l.type_label,'') ~* '(cuota social|socio|amet|individual|familiar)'
    and not public.mp_is_tennis_fee(l.type_label)
    and coalesce(l.type_label,'') !~* '(recargo|inter[eé]s|inscrip|ajuste)'
    and concat_ws(' ',l.type_label,l.description,l.source)
      !~* '(saldo acumulado|saldo anterior|sin imputar|reclasific|contraajuste|sin ingreso|connect_admin_reconciliation)'
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_social_fee"(l fee_ledger_lines) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_social_period_quote(mid uuid, due date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare m public.members; dp public.member_dues_periods; r jsonb;
  historical numeric; original numeric; collected numeric; tennis numeric; tennis_collected numeric;
  n integer; open_social numeric; late numeric; full_unpaid boolean:=false; included boolean;
begin
  select * into strict m from public.members where id=mid;
  select * into dp from public.member_dues_periods where member_id=mid and due_on=due;
  if not found or dp.capital_open<=0 then return null; end if;
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.amount),0),
    coalesce(sum(f.collected),0),count(*) into historical,original,collected,n
  from public.fee_ledger_lines f where f.member_number=m.member_number
    and date_trunc('month',f.line_date)=date_trunc('month',due) and app_private.caja_social_fee(f);
  select coalesce(sum(greatest(f.pending,0)),0),coalesce(sum(f.collected),0) into tennis,tennis_collected from public.fee_ledger_lines f
  where f.member_number=m.member_number and date_trunc('month',f.line_date)=date_trunc('month',due)
    and public.mp_is_tennis_fee(f.type_label);
  r:=app_private.caja_tariff_remainder(mid,due);
  if r is not null then
    return r||jsonb_build_object('historicalCapital',historical,'capital',(r->>'capitalOpen')::numeric,
      'tennisIncluded',(r->>'tennisCapitalOpen')::numeric>0,'repriced',false,'verifiedRemainder',true);
  end if;
  if n=0 then
    -- Un período explícito puede existir sin auxiliar importado. No reconstruir
    -- desde un saldo global ni confundir un período deportivo con uno social.
    if tennis>0 then return null; end if;
    historical:=dp.capital_open; original:=dp.capital;
  end if;
  included:=tennis>0 and dp.capital_open=historical+tennis;
  if dp.capital_open<>historical and not included then return null; end if;
  if historical<=0 then return null; end if;
  open_social:=historical; late:=least(dp.late_base,historical);
  full_unpaid:=n>0 and historical=original and collected=0
    -- Pagar tenis antes no convierte la cuota social íntegra en un parcial.
    -- El importe ya cerrado del período debe corresponder al auxiliar deportivo.
    and (dp.capital_open=dp.capital or dp.capital-dp.capital_open=tennis_collected)
    and not exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=mid and i.due_on=due and i.voided_at is null and i.capital>0.009
        and coalesce(p.meta->>'status','paid') not in ('void','cancelled'))
    and not exists(select 1 from public.cobro_admin_clear_rows(m.meta) c
      where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons))
    and not public.cobro_due_is_frozen(mid,due)
    and not exists(select 1 from public.inactive_reinstatement_periods z
      where z.member_id=mid and z.period=to_char(due,'YYYY-MM'));
  if full_unpaid then
    open_social:=app_private.caja_current_social_tariff(m);
    late:=case when dp.late_base>0 then open_social else 0 end;
  end if;
  return jsonb_build_object('dueOn',due,'capital',open_social,'lateBase',late,
    'historicalCapital',historical,'tennisCapitalOpen',case when included then tennis else 0 end,
    'tennisIncluded',included,'repriced',open_social<>historical,'verifiedRemainder',false);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_social_period_quote"(mid uuid, due date) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_tariff_remainder(mid uuid, due date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select x->'tariffRemainder'
  from app_private.caja_detalle_imputado d
  join public.member_payments p on p.id=d.payment_id and p.member_id=mid
  cross join lateral jsonb_array_elements(d.periodos) x
  join public.member_dues_periods dp on dp.member_id=mid and dp.due_on=due
  where x->>'source'='caja_tarifa_vigente_v1' and (x->>'fecha')::date=due
    and coalesce(p.meta->>'status','paid') not in ('void','cancelled')
    and coalesce(p.meta->>'voidedAt','')=''
    and dp.capital=(x#>>'{after,capital}')::numeric
    and dp.capital_open=(x#>>'{after,capitalOpen}')::numeric
    and dp.late_base=(x#>>'{after,lateBase}')::numeric
    and (x#>>'{tariffRemainder,capitalOpen}')::numeric>0
    and exists(select 1 from public.dues_imputations i where i.payment_id=p.id
      and i.due_on=due and i.voided_at is null and i.capital_open=dp.capital_open)
    and (x#>>'{tariffRemainder,historicalCapitalOpen}')::numeric=(
      select coalesce(sum(greatest(f.pending,0)),0) from public.fee_ledger_lines f
      join public.members m on m.id=mid and m.member_number=f.member_number
      where app_private.caja_social_fee(f) and date_trunc('month',f.line_date)=date_trunc('month',due))
  order by p.created_at desc,p.id desc limit 1
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_tariff_remainder"(mid uuid, due date) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.caja_use_canonical_path(mid uuid, form jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare d text; q jsonb;
begin
  if coalesce((form->>'creditApplied')::numeric,0)>0
    or coalesce((form->>'tennisAmount')::numeric,0)>0
    or lower(coalesce(form->>'chargeScope','')) in ('abono_tenis','addon','tenis') then return true; end if;
  for d in select value from jsonb_array_elements_text(coalesce(form->'dueOns','[]')) loop
    q:=app_private.caja_social_period_quote(mid,d::date);
    if coalesce((q->>'repriced')::boolean,false) or coalesce((q->>'verifiedRemainder')::boolean,false) then return true; end if;
  end loop;
  return false;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."caja_use_canonical_path"(mid uuid, form jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.capture_reinstatement_debt(p_case uuid, m members, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
<<capture_sources>>
declare item record; line record; left_amount numeric:=p_amount; budget numeric; take numeric;
 ledger_sources jsonb; period_sources jsonb;
begin
 for item in select g.due_on,g.capital from app_private.gate_social_periods(m) g order by g.due_on loop
   if item.capital>left_amount+0.01 then raise exception 'Los meses abiertos superan la deuda autorizada.' using errcode='22023'; end if;
   if item.capital>0.009 then
    insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending) values(p_case,item.due_on,item.capital,item.capital);
    left_amount:=round(left_amount-item.capital,2);
   end if;
 end loop;
 if left_amount>0.009 then insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending)
   values(p_case,null,left_amount,left_amount); end if;
 -- Identidad e importe de origen quedan fijados al formalizar. Un ajuste o mes
 -- cargado después nunca se transforma en fuente del convenio anterior.
 for item in select * from app_private.reinstatement_debt_items where case_id=p_case order by due_on nulls first,id loop
   ledger_sources:='[]'; period_sources:='[]'; budget:=item.amount;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0
     and (case when item.due_on is null then
       l.line_date is null or l.line_date<=date '1900-01-10' or concat_ws(' ',l.type_label,l.description) ~* '(ajuste|recargo|saldo histórico)'
       else date_trunc('month',l.line_date)=date_trunc('month',item.due_on)
         and concat_ws(' ',l.type_label,l.description) ~* '(cuota|socio|familiar|individual)'
         and concat_ws(' ',l.type_label,l.description) !~* '(recargo|tenis|tennis|pileta|colonia|inscrip|ajuste)' end)
     order by l.line_date nulls first,l.id loop
     exit when budget<=0.009; take:=least(budget,line.pending);
     ledger_sources:=ledger_sources||jsonb_build_array(jsonb_build_object('id',line.id,'amount',take)); budget:=budget-take;
   end loop;
   budget:=item.amount;
   if item.due_on is not null then
     for line in select due_on,capital_open from public.member_dues_periods where member_id=m.id and capital_open>0
       and date_trunc('month',due_on)=date_trunc('month',item.due_on) order by due_on loop
       exit when budget<=0.009; take:=least(budget,line.capital_open);
       period_sources:=period_sources||jsonb_build_array(jsonb_build_object('dueOn',line.due_on,'amount',take)); budget:=budget-take;
     end loop;
   end if;
   update app_private.reinstatement_debt_items set ledger_sources=capture_sources.ledger_sources,
     period_sources=capture_sources.period_sources where id=item.id;
 end loop;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."capture_reinstatement_debt"(p_case uuid, m members, p_amount numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.capture_updated_reinstatement_debt(p_case uuid, m members, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare r app_private.reinstatement_update_runs; row record; line record; item_id uuid; left_amount numeric:=p_amount;
 cap numeric; late numeric; budget numeric; take numeric; ledger jsonb; periods jsonb; due date;
begin
 select u.* into strict r from app_private.reinstatement_update_runs u join app_private.reinstatement_cases c
   on c.request_id=u.request_id and c.member_id=u.member_id where c.id=p_case;
 for row in select * from app_private.reinstatement_update_months u where u.run_id=r.id order by u.period loop
   select coalesce(sum(greatest(l.pending,0)),0) into cap from public.fee_ledger_lines l where l.id=any(row.ledger_capital_ids);
   select coalesce(sum(greatest(l.pending,0)),0) into late from public.fee_ledger_lines l where l.id=any(row.ledger_surcharge_ids);
   if cap+late<=0.009 then continue; end if;
   if cap+late>left_amount+0.009 then raise exception 'Las fuentes actualizadas superan el saldo autorizado.' using errcode='40001'; end if;
   due:=(row.period||'-01')::date+case when public.member_is_amet_dues(m) then 17 else 9 end;
   ledger:='[]'; periods:='[]';
   for line in select l.id,l.pending from public.fee_ledger_lines l
     where l.id=any(row.ledger_capital_ids||row.ledger_surcharge_ids) and l.pending>0
     order by case when l.id=any(row.ledger_capital_ids) then 0 else 1 end,l.id loop
     ledger:=ledger||jsonb_build_array(jsonb_build_object('id',line.id,'amount',line.pending));
   end loop;
   for line in select due_on,capital_open from public.member_dues_periods where member_id=m.id
     and to_char(due_on,'YYYY-MM')=row.period and capital_open>0 order by due_on loop
     periods:=periods||jsonb_build_array(jsonb_build_object('dueOn',line.due_on,'amount',line.capital_open));
   end loop;
   insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending,ledger_sources,period_sources)
     values(p_case,due,cap+late,cap+late,ledger,periods) returning id into item_id;
   left_amount:=left_amount-cap-late;
 end loop;
 if left_amount>0.009 then
   ledger:='[]'; budget:=left_amount;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0
     and (l.line_date is null or l.line_date<=date '1900-01-10' or concat_ws(' ',l.type_label,l.description) ~* '(ajuste|recargo|saldo histórico)')
     and not exists(select 1 from app_private.reinstatement_update_months u where u.run_id=r.id
       and l.id=any(u.ledger_capital_ids||u.ledger_surcharge_ids))
     order by l.line_date nulls first,l.id loop
     exit when budget<=0.009; take:=least(budget,line.pending);
     ledger:=ledger||jsonb_build_array(jsonb_build_object('id',line.id,'amount',take)); budget:=budget-take;
   end loop;
   insert into app_private.reinstatement_debt_items(case_id,due_on,amount,pending,ledger_sources,period_sources)
     values(p_case,null,left_amount,left_amount,ledger,'[]');
 end if;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."capture_updated_reinstatement_debt"(p_case uuid, m members, p_amount numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.colonia_after_confirmed_payment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if tg_op='UPDATE' and old.status='confirmed' then return null; end if;
  if exists(select 1 from public.colonia_enrollments where id=new.enrollment_id and status='pendiente_pago')
    and exists(select 1 from public.colonia_charges where enrollment_id=new.enrollment_id and status='posted' and amount>0) then
    perform public.colonia_sync_enrollment_status(new.enrollment_id);
  else
    perform app_private.colonia_confirm_paid_admin(new.enrollment_id);
  end if;
  return null;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."colonia_after_confirmed_payment"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.colonia_billing_period_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare period text; tagged text;
begin
 if new.status<>'posted' or new.concept<>'colonia_cuota' then return new; end if;
 if not exists(select 1 from public.colonia_seasons s where s.id=new.season_id and s.code='2026-2027') then return new; end if;
 tagged:=substring(coalesce(new.note,'') from '(20[0-9]{2}-[0-9]{2})');
 if tagged is not null and tagged<'2026-12' then
   raise exception 'La primera cuota de Colonia es diciembre de 2026. Noviembre no es una cuota.' using errcode='22023';
 end if;
 period:=greatest('2026-12',public.colonia_charge_month(new.note,new.created_at));
 if tagged is null then new.note:='Cuota '||period||case when coalesce(btrim(new.note),'')<>'' then ' · '||new.note else '' end; end if;
 perform 1 from public.colonia_enrollments where id=new.enrollment_id for update;
 if exists(select 1 from public.colonia_charges c where c.enrollment_id=new.enrollment_id
   and c.status='posted' and c.concept='colonia_cuota' and c.id is distinct from new.id
   and public.colonia_charge_month(c.note,c.created_at)=period) then
   raise exception 'La cuota de ese mes ya está en la cuenta.' using errcode='23505';
 end if;
 return new;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."colonia_billing_period_guard"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.colonia_confirm_paid_admin(p_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  e public.colonia_enrollments;
  charged numeric;
  paid numeric;
begin
  select * into e from public.colonia_enrollments where id=p_id for update;
  if not found or e.source is distinct from 'admin' or e.status not in ('pendiente','pendiente_pago')
    or nullif(btrim(coalesce(e.observations,'')),'') is not null then return false; end if;
  select coalesce(sum(amount),0) into charged from public.colonia_charges where enrollment_id=p_id and status='posted';
  select coalesce(sum(amount),0) into paid from public.colonia_payments where enrollment_id=p_id and status='confirmed';
  if charged<=0 or round(charged-paid,2)<>0 then return false; end if;
  if exists(select 1 from public.colonia_payments p left join public.journal_entries j on j.id=p.journal_entry_id
    where p.enrollment_id=p_id and (p.status='pending' or (p.status='confirmed' and (j.id is null or j.status::text is distinct from 'posted'))))
    then return false; end if;
  if coalesce(jsonb_array_length(app_private.colonia_open_items(p_id,public.club_today())), -1)<>0 then return false; end if;
  return public.colonia_sync_enrollment_status(p_id)='confirmada';
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."colonia_confirm_paid_admin"(p_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.colonia_open_items(p_enrollment uuid, p_date date, p_exclude uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  rows_due jsonb;
  pay record;
  item jsonb;
  idx int;
  remainder numeric;
  taken numeric;
  targets jsonb;
  season_start date;
begin
  select s.activities_start_on into season_start from public.colonia_enrollments e
    join public.colonia_seasons s on s.id=e.season_id where e.id=p_enrollment;
  select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'concept',c.concept,'open',c.amount,
      'month',public.colonia_charge_month(c.note,c.created_at))
    order by (c.concept='colonia_inscripcion') desc,public.colonia_charge_month(c.note,c.created_at),c.created_at,c.id),'[]')
    into rows_due from public.colonia_charges c
    where c.enrollment_id=p_enrollment and c.status='posted' and c.concept<>'colonia_interes';
  for pay in select * from public.colonia_payments where enrollment_id=p_enrollment
    and status in ('confirmed','pending') and id is distinct from p_exclude order by created_at,id loop
    remainder:=pay.amount-coalesce((pay.meta->>'interestAmount')::numeric,0);
    targets:=nullif(pay.meta->'appliesTo','[]'::jsonb);
    for idx in 0..jsonb_array_length(rows_due)-1 loop
      exit when remainder<=0;
      item:=rows_due->idx;
      if targets is not null and not (targets ? (item->>'concept') or targets ? (item->>'id')) then continue; end if;
      taken:=least(remainder,(item->>'open')::numeric);
      rows_due:=jsonb_set(rows_due,array[idx::text,'open'],to_jsonb((item->>'open')::numeric-taken));
      remainder:=remainder-taken;
    end loop;
    if remainder>0 and not (
      pay.status='confirmed' and exists(
        select 1 from public.colonia_audit_logs a
        where a.action='colonia_november_advance' and a.entity_type='colonia_payments' and a.entity_id=pay.id
          and a.payload->>'enrollmentId'=p_enrollment::text
          and (a.payload->>'amount')::numeric>=remainder
      )
    ) then raise exception 'Colonia requiere conciliar un pago anterior con sus cargos.' using errcode='JC001'; end if;
  end loop;
  select coalesce(jsonb_agg(x || jsonb_build_object('late',x->>'concept'='colonia_cuota'
      and (x->>'month') >= (to_char(season_start,'YYYY')||'-12') and ((x->>'month')||'-10') < to_char(p_date,'YYYY-MM-DD'))
      order by n),'[]') into rows_due from jsonb_array_elements(rows_due) with ordinality as j(x,n) where (x->>'open')::numeric>0;
  return rows_due;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."colonia_open_items"(p_enrollment uuid, p_date date, p_exclude uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.family_audit_cases_for(p_ids uuid[])
 RETURNS SETOF app_private.family_audit_cases
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with seed as materialized (
  select m.member_number, nullif(btrim(m.meta->>'familyPrincipalNumber'),'') as principal,
    nullif(btrim(l.principal_number),'') as lila,
    (select e.previous_principal from app_private.family_audit_events e
     where e.member_id=m.id and e.kind in ('cambio','baja') order by id desc limit 1) as prior
  from public.members m left join public.lila_grupo_familiar l on l.member_number=m.member_number
  where m.id=any(p_ids)
), related as (
  select member_number from seed union select principal from seed union select lila from seed union select prior from seed
), manual as (
  select distinct on (a.entity_id) a.entity_id, a.action, a.created_at, a.id
  from public.audit_logs a
  where a.entity_type in ('member','members') and a.entity_id is not null
    and (a.action ~* '(famil|household|titularidad)'
      or (a.action = 'member.profile_update' and a.payload->>'source' ~* '^(famil|titularidad)'))
  order by a.entity_id, a.created_at desc, a.id desc
), last_link as (
  select distinct on (member_id) * from app_private.family_audit_events
  where kind in ('baja','cambio') order by member_id, id desc
), roster as materialized (
  select m.id, m.member_number, m.full_name, m.status::text, m.tier::text,
    public.member_is_operational(m) as operational,
    nullif(btrim(m.meta->>'familyPrincipalNumber'),'') as principal,
    nullif(btrim(m.meta->>'familyGroupName'),'') as group_name,
    public.member_calendar_date(m.meta->>'bajaFecha') as baja,
    coalesce(a.action, case when e.kind = 'cambio' then 'Cambio de vínculo registrado'
      when nullif(m.meta->'familyGroupCorrection','null'::jsonb) is not null
        or (jsonb_typeof(m.meta->'familyGroupHistory') = 'array' and m.meta->'familyGroupHistory' <> '[]'::jsonb)
        or m.meta->'lastProfileEdit'->>'source' ~* '^(famil|titularidad)' then 'Decisión en la ficha' end) as decision,
    a.id as decision_id, a.created_at as decision_at, e.id as link_event_id,
    case when e.kind = 'baja' then e.previous_principal end as prior
  from public.members m left join manual a on a.entity_id = m.id
  left join last_link e on e.member_id = m.id
  where p_ids is null or m.member_number in (select member_number from related)
), dependents as (
  select nullif(btrim(meta->>'familyPrincipalNumber'),'') as principal, count(*) as children
  from public.members where nullif(btrim(meta->>'familyPrincipalNumber'),'') <> member_number
  and (p_ids is null or nullif(btrim(meta->>'familyPrincipalNumber'),'') in (select member_number from seed)) group by 1
), evidence as (
  select m.*, old.full_name as current_name, old.operational as current_operational,
    l.corte, nullif(btrim(l.principal_number),'') as lila,
    coalesce(m.prior,nullif(btrim(l.principal_number),'')) as candidate,
    coalesce(d.children,0) as children,
    old.decision as current_decision, old.decision_id as current_decision_id,
    array_remove(array[
      case when not m.operational and nullif(btrim(l.principal_number),'') <> coalesce(m.principal,m.member_number) then 'lila' end,
      case when m.prior is not null and m.prior <> coalesce(m.principal,m.member_number) then 'baja_con_vinculo' end,
      case when m.principal <> m.member_number and old.id is null then 'titular_ausente' end,
      case when m.principal <> m.member_number and old.principal <> old.member_number then 'cadena' end,
      case when m.operational and m.principal <> m.member_number and not old.operational then 'titular_inactivo' end,
      case when not m.operational and app_private.reinstatement_needs_family_review((select source from public.members source where source.id=m.id)) then 'integrante_sin_titular' end,
      case when not m.operational and m.tier = 'socio_individual' and m.principal <> m.member_number then 'categoria' end,
      case when not m.operational and m.status = 'active' and m.baja is not null then 'baja_vigente' end,
      case when not m.operational and m.baja is null then 'sin_fecha' end
    ],null) as signals
  from roster m left join roster old on old.member_number=m.principal
  left join public.lila_grupo_familiar l on l.member_number=m.member_number
  left join dependents d on d.principal=m.member_number
  where p_ids is null or m.id=any(p_ids)
), checked as (
  select e.*, t.id as target_id, t.full_name as target_name, t.group_name as target_group,
    t.operational as target_operational, t.principal as target_principal, t.decision_id as target_decision_id,
    case
      when e.decision is not null then 'La ficha tiene una decisión administrativa registrada.'
      when e.current_decision is not null or t.decision is not null then 'El grupo de origen o destino tiene una decisión registrada.'
      when e.prior is not null and e.lila is not null and e.prior <> e.lila then 'El historial de baja y LILA indican titulares distintos.'
      when e.candidate is null then 'Falta un titular documentado.'
      when e.candidate = coalesce(e.principal,e.member_number) then 'El titular documentado coincide con Connect.'
      when e.candidate = e.member_number or e.children > 0 then 'El cambio requiere revisar la titularidad del grupo completo.'
      when t.id is null then 'El titular documentado no tiene ficha en Connect.'
      when t.principal is not null and t.principal <> t.member_number then 'El titular documentado figura como integrante de otro grupo.'
      when e.operational and not t.operational then 'Un integrante operativo quedaría a cargo de un titular de baja.'
    end as block_reason
  from evidence e left join roster t on t.member_number=e.candidate
), versioned as (
  select c.*, md5(jsonb_build_array(c.id,c.member_number,c.full_name,c.principal,c.group_name,c.status,c.tier,c.baja,
    c.operational,c.corte,c.lila,c.link_event_id,c.decision,c.decision_id,c.current_decision_id,c.current_name,
    c.current_operational,c.children,c.signals,c.target_id,c.target_principal,c.target_name,
    c.target_group,c.target_operational,c.target_decision_id,c.block_reason)::text) as version
  from checked c
)
select v.*, last_review.case_version=v.version as review_current, last_review.kind as review, last_review.reason as review_reason,
  last_review.created_at as reviewed_at, last_review.previous_principal as reviewed_from,
  last_review.next_principal as reviewed_to, last_review.actor_id as reviewed_by
from versioned v left join lateral (
  select r.kind,r.reason,r.created_at,r.case_version,r.previous_principal,r.next_principal,r.actor_id from app_private.family_audit_events r
  where r.member_id=v.id and r.kind in ('conservar','corregir') order by r.id desc limit 1
) last_review on true;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."family_audit_cases_for"(p_ids uuid[]) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.gate_admission_periods(holder members)
 RETURNS TABLE(due_on date, capital numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
 if app_private.reinstatement_unresolved_hold(holder.id) then
   raise exception 'El convenio revocado conserva deuda sin período. Requiere conciliación antes de habilitar acceso.' using errcode='22023'; end if;
 return query select g.due_on,g.capital from app_private.reinstatement_gate_rows(holder) g
 where g.kind='reinstatement_plan' or not exists(
   select 1 from app_private.gate_installment_clearances c
   join public.member_payments p on p.id=c.payment_id and p.member_id=c.member_id
   join public.journal_entries j on j.id=p.journal_entry_id and j.status='posted'
   where c.member_id=holder.id and c.due_on=g.due_on and g.capital<=c.max_capital
     and lower(coalesce(p.meta->>'status','')) not in ('void','voided','rejected','cancelled','refunded')
 );
end
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."gate_admission_periods"(holder members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.historical_purge_quote(m members)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  lines jsonb; raw numeric; other numeric; protected_amount numeric; balance numeric; available numeric:=0;
  plan jsonb; financed numeric; retained numeric; snapshot jsonb; history jsonb;
  note text; fingerprint text;
begin
  balance:=public.member_dues_balance(m.id);
  select coalesce(jsonb_agg(jsonb_build_object('id',l.id,'pending',l.pending) order by l.id)
       filter(where app_private.purge_eligible_line(l)),'[]'),
    coalesce(sum(l.pending) filter(where app_private.purge_eligible_line(l)),0),
    coalesce(sum(greatest(0,l.pending)) filter(where not app_private.purge_eligible_line(l)),0)
    into lines,raw,other from public.fee_ledger_lines l where l.member_number=m.member_number;
  plan:=app_private.reinstatement_plan_json(m.id);
  financed:=coalesce((plan->>'remainingFinanced')::numeric,0);
  -- Sumar meses diferentes; tomar el máximo entre representaciones del mismo
  -- mes (libro, obligación, ficha o convenio). Un servicio sin fecha conserva su saldo.
  with obligations as (
    select coalesce(to_char(l.line_date,'YYYY-MM'),'auxiliar sin fecha') as period,
      'auxiliar' as source,l.pending as due from public.fee_ledger_lines l
      where l.member_number=m.member_number and l.pending>0 and not app_private.purge_eligible_line(l)
    union all select to_char(p.due_on,'YYYY-MM'),'obligaciones',p.capital_open from public.member_dues_periods p
      where p.member_id=m.id
    union all select left(coalesce(v->>'dueOn',v->>'due_on','ficha sin fecha'),7),'ficha',
      coalesce((v->>'capitalOpen')::numeric,(v->>'capital_open')::numeric,(v->>'capital')::numeric,0)
      from jsonb_array_elements(coalesce(nullif(m.meta->'duesOpenPeriods','null'),'[]')) v where v->>'voidedAt' is null
    union all select left(v->>'dueOn',7),'congelado',(v->>'capitalOpen')::numeric
      from public.member_dues_frozen_agreement_balances a cross join lateral jsonb_array_elements(a.periods) v
      where a.member_id=m.id and a.status='active'
    union all select (case when coalesce(v->>'linkedToDues',v->>'linked_to_dues')='false' then 'plan:' else '' end)
        ||left(coalesce(v->>'dueOn',v->>'due_on','sin fecha'),7),'plan',
      coalesce(nullif((v->>'payable')::numeric,0),coalesce((v->>'capital')::numeric,0)+coalesce((v->>'surcharge')::numeric,0))-coalesce((v->>'paid')::numeric,0)
      from public.member_payment_plans p cross join lateral jsonb_array_elements(p.installments) v where p.member_id=m.id and p.status='active'
  ), per_source as (
    select period,source,sum(greatest(0,due)) as amount from obligations group by period,source
  ), per_month as (
    select period,max(amount) as amount from per_source group by period
  )
  select coalesce(sum(amount),0) into protected_amount from per_month;
  if raw<=0 then note:='El libro no tiene una partida histórica sin mes para ajustar.';
  elsif m.outstanding_balance is distinct from balance then note:='El saldo de ficha y el contable requieren conciliación.';
  elsif nullif(m.meta->>'familyPrincipalNumber','') is not null and m.meta->>'familyPrincipalNumber'<>m.member_number then
    note:='Revisá la cuenta del titular del grupo.';
  else
    select payload->'ACCESSIN_DETAILED_CC_HISTORY' into snapshot from public.club_snapshots where name='accessinDetailedCurrentAccounts';
    if jsonb_typeof(snapshot) is distinct from 'array' then note:='El historial de LILA no está disponible para verificar los meses.';
    else
      select coalesce(jsonb_agg(e order by n),'[]') into history from jsonb_array_elements(snapshot) with ordinality t(e,n)
        where ltrim(e->>0,'0')=ltrim(m.member_number,'0');
      retained:=app_private.purge_history_reserve(m,history,greatest(0,balance-other));
      available:=greatest(0,least(raw-retained,
        balance-protected_amount-retained));
      if financed>0 then
        -- Un convenio puede reservar líneas fechadas y sin mes. Sólo se ofrece el
        -- ajuste cuando se verificó cuáles de sus fuentes quedaron fuera del plan.
        if exists(select 1 from jsonb_array_elements(plan->'ledgerSources') source
          join jsonb_array_elements(lines) line on line->>'id'=source->>'id'
          where (source->>'pending')::numeric>0)
          or coalesce((plan->>'unallocatedFinanced')::numeric,0)>0 then available:=0;
        else available:=least(available,greatest(0,balance-financed)); end if;
      end if;
      if available<=0 then note:='El saldo está respaldado por cuotas, servicios o un convenio. Revisá su detalle.'; end if;
    end if;
  end if;
  fingerprint:=md5(jsonb_build_array(m.id,balance,lines,other,protected_amount,financed,retained,available,history)::text);
  return jsonb_build_object('memberId',m.id,'balance',balance,'amount',available,'after',balance-available,
    'version',fingerprint,'reason',note,'lines',lines);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."historical_purge_quote"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.pool_assert_receipt_current(p_receipt jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
begin
  if not exists(select 1 from public.journal_entries j where j.id=(p_receipt#>>'{journal,id}')::uuid
    and j.status='posted' and j.voided_at is null) then
    raise exception 'El comprobante de pileta está anulado o no está vigente.' using errcode='JC003';
  end if;
  if exists(select 1 from jsonb_array_elements(p_receipt->'passes') p
    left join public.pool_accesses a on a.id=(p->>'id')::uuid
    where a.id is null or a.status<>'active' or a.revoked_at is not null) then
    raise exception 'La operación contiene un pase revocado o no vigente. Consultá Administración.' using errcode='JC003';
  end if;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."pool_assert_receipt_current"(p_receipt jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.post_reinstatement_payment(p_member uuid, p_payment jsonb, p_request text, p_case uuid, p_installment uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
<<payment_post>>
declare m public.members; amount numeric; method text:=p_payment->>'method'; reference text:=btrim(coalesce(p_payment->>'reference',''));
 intent public.mp_intents; payment_id uuid:=gen_random_uuid(); journal_id uuid; debit_id uuid; income_id uuid; fiscal_id uuid;
 before_balance numeric; after_balance numeric; receipt text; key text:='cobro:reincf:'||p_request; matches integer;
begin
 if auth.uid() is null or not (case when p_installment is null then coalesce(public.can_operate_inactive_reinstatement(),false)
   else coalesce(public.has_capability('payments.collect') or public.has_capability('members.write'),false) end) then raise insufficient_privilege; end if;
 amount:=app_private.reinstatement_money(p_payment->'amount','pago');
 if amount<=0 then raise exception 'El pago debe ser positivo.' using errcode='22023'; end if;
 if method not in ('efectivo','transferencia','pos','mercadopago') or method is null then
   raise exception 'Elegí un medio de pago habilitado.' using errcode='22023'; end if;
 if method<>'mercadopago' and p_payment->'verified' is distinct from 'true'::jsonb then
   raise exception 'Confirmá que el dinero fue recibido por el medio elegido.' using errcode='22023'; end if;
 if method in ('transferencia','pos') and length(reference)<3 then
   raise exception 'Falta la referencia del comprobante confirmado.' using errcode='22023'; end if;
 select * into strict m from public.members where id=p_member for update;
 before_balance:=public.member_dues_balance(m.id);
 if amount>before_balance+0.009 then raise exception 'El pago supera el saldo social real.' using errcode='40001'; end if;
 if method='mercadopago' then
   select count(*) into matches from public.mp_intents i where i.member_id=m.id
     and (case when nullif(p_payment->>'mpIntentId','') is not null then i.id=(p_payment->>'mpIntentId')::uuid
       else i.provider_payment_id=reference and reference<>'' end);
   if matches<>1 then raise exception 'No hay un cobro aprobado único en Connect para esa operación de Mercado Pago.' using errcode='22023'; end if;
   select * into intent from public.mp_intents i where i.member_id=m.id
     and (case when nullif(p_payment->>'mpIntentId','') is not null then i.id=(p_payment->>'mpIntentId')::uuid
       else i.provider_payment_id=reference end) for update;
   if not found or intent.member_id<>m.id or intent.status<>'approved' or intent.kind<>'dues'
      or intent.amount is distinct from amount or intent.applied_at is not null or upper(coalesce(intent.currency,'ARS'))<>'ARS'
      or nullif(btrim(intent.provider_payment_id),'') is null
      or coalesce(intent.meta->>'chargeScope','cuota_social')<>'cuota_social' then
     raise exception 'No hay una intención Mercado Pago aprobada, social y pendiente de imputar por ese importe.' using errcode='22023'; end if;
   reference:=intent.provider_payment_id;
   if exists(select 1 from public.member_payments p where p.meta->>'mp_intent_id'=intent.id::text
      or p.meta->>'external_id'=reference or p.meta->>'mp_payment_id'=reference)
      or exists(select 1 from public.mp_intents i where i.id<>intent.id and i.provider_payment_id=reference and i.applied_at is not null) then
     raise exception 'Ese pago de Mercado Pago ya fue imputado.' using errcode='23505'; end if;
 end if;
 if method<>'efectivo' and exists(select 1 from app_private.reinstatement_external_receipts e
   where e.method=payment_post.method and e.reference=payment_post.reference) then
   raise exception 'Ese comprobante ya tiene un cobro registrado.' using errcode='23505'; end if;
 debit_id:=public.coa_id_by_name(public.reinstatement_cash_account(method)); income_id:=public.coa_id_by_name('Cuotas Sociales');
 select id into fiscal_id from public.fiscal_periods where not is_closed and public.club_today() between starts_on and ends_on order by starts_on desc limit 1;
 if debit_id is null or income_id is null or fiscal_id is null then raise exception 'Falta una cuenta contable o un ejercicio abierto para registrar el cobro.'; end if;
 receipt:='RF-'||m.member_number||'-'||to_char(public.club_today(),'YYYYMMDD')||'-'||left(payment_id::text,8);
 perform set_config('app.reinstatement_collect',m.id::text,true);
 perform set_config('app.reinstatement_payment_case',p_case::text,true);
 insert into public.member_payments(id,member_id,amount,paid_at,method,concept,period_label,receipt_number,recorded_by,idempotency_key,meta)
 values(payment_id,m.id,amount,public.club_today(),method,
   case when p_installment is null then 'Reincorporación · cuota social' else 'Cuota del plan de reincorporación' end,
   'Deuda social de reincorporación',receipt,auth.uid(),key,
   jsonb_build_object('circuit','reincorporacion','chargeScope','cuota_social','status','paid','verified',true,
    'reinstatementCaseId',p_case,'reinstatementInstallmentId',p_installment,'external_id',nullif(reference,''),
    'mp_intent_id',intent.id,'external_status',case when method='mercadopago' then 'approved' end));
 perform set_config('app.reinstatement_collect','',true);
 perform set_config('app.reinstatement_payment_case','',true);
 after_balance:=public.member_dues_balance(m.id);
 if round(before_balance-amount,2) is distinct from after_balance then
   raise exception 'El cobro no redujo exactamente el saldo. Se canceló la operación.'; end if;
 insert into public.journal_entries(fiscal_period_id,entry_date,concept,reference,status,source_module,source_id,created_by)
 values(fiscal_id,public.club_today(),'Cobro de reincorporación',receipt,'draft','reincorporacion',payment_id,auth.uid()) returning id into journal_id;
 insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo) values
 (journal_id,debit_id,1,amount,0,method),(journal_id,income_id,2,0,amount,'Cuotas Sociales · reincorporación');
 update public.journal_entries set status='posted',posted_at=now(),posted_by=auth.uid() where id=journal_id;
 update public.member_payments set journal_entry_id=journal_id where id=payment_id;
 if method<>'efectivo' then insert into app_private.reinstatement_external_receipts values(method,reference,payment_id); end if;
 if intent.id is not null then update public.mp_intents set applied_at=now(),updated_at=now(),
   meta=coalesce(meta,'{}')||jsonb_build_object('memberPaymentId',payment_id,'reinstatementCaseId',p_case) where id=intent.id; end if;
 perform app_private.allocate_reinstatement_payment(p_case,payment_id,amount,p_installment);
 return jsonb_build_object('id',payment_id,'receiptNumber',receipt,'amount',amount,'journalEntryId',journal_id,
   'date',public.club_today(),'method',method,'chargeScope','cuota_social','socialAmount',amount,
   'concept',case when p_installment is null then 'Reincorporación · cuota social' else 'Cuota del plan de reincorporación' end);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."post_reinstatement_payment"(p_member uuid, p_payment jsonb, p_request text, p_case uuid, p_installment uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.prevent_parallel_legacy_reinstatement_plan()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if exists(select 1 from app_private.reinstatement_plans p join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
   where p.member_id=new.member_id and p.status='active' and a.status in ('aprobado','vigente')) then
   raise exception 'Esta ficha ya tiene un plan formal de reincorporación. No se puede superponer otro plan.' using errcode='23505'; end if;
 return new;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."prevent_parallel_legacy_reinstatement_plan"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.purge_eligible_line(l fee_ledger_lines)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select l.line_date is null and l.pending > 0
    and (coalesce(l.source,'') like 'connect_admin_reconciliation%'
      or lower(coalesce(l.type_label,'')) like '%ajuste administrativo%')
    and lower(concat_ws(' ', l.type_label,l.source,l.description,l.id)) !~ 'tenis|reclasific|contraajuste|sin ingreso|imputed'
    and lower(coalesce(l.type_label,'')) !~ 'recargo|cuota|pago|abono';
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."purge_eligible_line"(l fee_ledger_lines) FROM PUBLIC, "anon", "authenticated", "service_role";

-- 020_functions_02.sql
CREATE OR REPLACE FUNCTION app_private.purge_history_reserve(m members, history jsonb, gap numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  h record; ym text; targets text[]; target text; row_month jsonb;
  months jsonb := '{}'; payments jsonb := '[]'; pay jsonb;
  yy text; credit numeric; share numeric; applied numeric; remainder numeric;
  cap numeric; mora numeric; reserve numeric := 0; covered boolean; opened boolean;
  names constant text[] := array['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
begin
  for h in select e->>1 as dt,lower(e->>2) as kind,
      translate(lower(coalesce(e->>3,'')),'áéíóúüñ','aeiouun') as concept,
      round((e->>4)::numeric,2) as amount
    from jsonb_array_elements(history) with ordinality t(e,ord)
    order by e->>1,ord
  loop
    if h.amount < 0 and (h.kind like 'saldo anterior%' or
       (h.kind ~ 'pago|bonific' and h.concept ~ 'cuota' and h.concept ~ 'tenis|pulsera|reserva|salon|espacio verde|cancha')) then
      return 0;
    end if;
    if concat_ws(' ',h.kind,h.concept) ~ 'tenis|pulsera|reserva|salon|espacio verde|cancha' then continue; end if;
    yy := coalesce(substring(h.concept from '\m(20[0-9]{2})\M'),left(h.dt,4));
    select array_agg(distinct yy||'-'||lpad(array_position(names,case when left(token[1],3)='set' then 'sep' else left(token[1],3) end)::text,2,'0'))
      into targets from regexp_matches(h.concept,'\m(ene(?:ro)?|feb(?:rero)?|mar(?:zo)?|abr(?:il)?|may(?:o)?|jun(?:io)?|jul(?:io)?|ago(?:sto)?|sep(?:tiembre)?|set(?:iembre)?|oct(?:ubre)?|nov(?:iembre)?|dic(?:iembre)?)\M','g') token;
    select array_agg(v order by v) into targets from unnest(targets) v;
    ym := coalesce(targets[1],left(h.dt,7));
    if h.amount>0 and (h.kind ~ '^cuota\M' or h.kind like '%recargo%') then
      row_month := coalesce(months->ym,'{"capital":0,"mora":0,"extra":0,"applied":0}');
      target := case when h.kind like '%recargo%' then 'mora' else 'capital' end;
      months := jsonb_set(months,array[ym],jsonb_set(row_month,array[target],to_jsonb((row_month->>target)::numeric+h.amount)));
    elsif h.amount>0 and h.concept like '%actualizacion%' and cardinality(targets)>0 then
      remainder:=h.amount;
      foreach target in array targets loop
        share:=case when target=targets[cardinality(targets)] then remainder else round(h.amount/cardinality(targets),2) end;
        row_month:=coalesce(months->target,'{"capital":0,"mora":0,"extra":0,"applied":0}');
        months:=jsonb_set(months,array[target],jsonb_set(row_month,'{extra}',to_jsonb((row_month->>'extra')::numeric+share)));
        remainder:=remainder-share;
      end loop;
    elsif h.amount<0 and (h.kind ~ 'pago|bonific' or h.concept ~ 'bonific') then
      if targets is null and h.concept in ('',h.dt) then targets:=array[left(h.dt,7)]; end if;
      payments:=payments||jsonb_build_array(jsonb_build_object('credit',-h.amount,'months',coalesce(targets,'{}'::text[])));
    end if;
  end loop;
  for pay in select value from jsonb_array_elements(payments) loop
    credit:=(pay->>'credit')::numeric;
    for ym in select value from jsonb_array_elements_text(pay->'months') loop
      row_month:=months->ym;
      if row_month is null then continue; end if;
      applied:=(row_month->>'applied')::numeric;
      share:=least(credit,(row_month->>'capital')::numeric+(row_month->>'mora')::numeric+(row_month->>'extra')::numeric-applied);
      months:=jsonb_set(months,array[ym,'applied'],to_jsonb(applied+share));
      credit:=credit-share;
    end loop;
  end loop;
  for ym,row_month in select key,value from jsonb_each(months) loop
    cap := (row_month->>'capital')::numeric;
    if cap<=0 or ym>to_char(public.club_today(),'YYYY-MM') then continue; end if;
    applied := (row_month->>'applied')::numeric;
    mora := greatest(0,(row_month->>'mora')::numeric-greatest(0,applied-cap));
    select coalesce(bool_or(l.pending<=0 and (l.collected>0 or l.amount>0)),false),
           coalesce(bool_or(l.pending>0),false)
      into covered,opened from public.fee_ledger_lines l where l.member_number=m.member_number
        and to_char(l.line_date,'YYYY-MM')=ym and lower(l.type_label) ~ 'cuota|socio|familiar|individual|amet'
        and lower(l.type_label) !~ 'tenis|recargo|ajuste';
    if covered or public.member_social_month_fully_covered(m.id,ym) or exists (
      select 1 from jsonb_array_elements(coalesce(nullif(m.meta->'feeLedgerAdminReconcile','null'),'[]')
        || coalesce(nullif(m.meta->'feeLedgerAdminPartialReconcile','null'),'[]')) adj
      where left(adj->>'period',7)=ym and abs(coalesce((adj->>'amount')::numeric,0))>0
    ) then continue; end if;
    if opened then reserve:=reserve+mora;
    elsif cap>applied then reserve:=reserve+cap-applied+mora; end if;
  end loop;
  return case when reserve>gap then 0 else reserve end;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."purge_history_reserve"(m members, history jsonb, gap numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_agreement_status()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if new.status not in ('aprobado','vigente','cumplido') then
   update app_private.reinstatement_plans set status='revoked' where agreement_id=new.id and status='active';
 end if;
 return new;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_agreement_status"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_block_reason(m members, principal text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case
  when coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>principal then 'El socio pertenece a otro grupo.'
  when lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
   or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
   then 'Ficha histórica duplicada: requiere revisión.'
  when concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)' then 'Baja por fallecimiento.'
  when m.tier ilike '%no_socio%' or (not public.member_is_operational(m,public.club_today()) and app_private.reinstatement_has_nonsocial_evidence(m))
   then 'La ficha no corresponde al circuito social.'
  when app_private.reinstatement_needs_family_review(m)
   then 'El integrante no tiene un titular familiar válido. Revisá Socios → Revisión vínculos y después retomá la reincorporación.'
  when m.member_number<>principal and (abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009)
   then 'El integrante tiene saldo propio: debe conciliarse en su ficha.'
  when m.member_number<>principal and (
   exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009))
   then 'El integrante tiene conceptos propios pendientes: debe conciliarse en su ficha.'
  when m.member_number<>principal and not app_private.reinstatement_valid_family_member(m,principal,true)
   and app_private.reinstatement_category_correction(m,principal) is null
   then 'Revisar categoría del integrante antes de reincorporarlo.'
  when m.member_number=principal and m.tier='socio_individual' and not public.member_is_operational(m,public.club_today())
   and app_private.reinstatement_family_member_tier(app_private.reinstatement_family_quota_evidence(m)) is not null
   and app_private.reinstatement_category_correction(m,principal) is null
   then 'Revisar categoría familiar del titular antes de reincorporarlo.'
  else null end
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_block_reason"(m members, principal text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_category_correction(m members, principal text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare target text; holder_tier text; target_label text; source_label text; holder public.members;
begin
 if public.member_is_operational(m,public.club_today()) or m.tier is distinct from 'socio_individual'
  or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number) is distinct from principal
  or lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
  or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
  or concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
  or app_private.reinstatement_needs_family_review(m) then return null; end if;
 target:=app_private.reinstatement_family_quota_evidence(m);
 if m.member_number=principal then
  if app_private.reinstatement_family_member_tier(target) is null then return null; end if;
  -- Una exención vigente nunca se convierte en una categoría que cobra cuota.
  if public.member_is_dues_exempt(m) and target not in ('socio_vitalicio','fundador') then return null; end if;
 else
  if target not in ('grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador') or target is null
   or abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009) then return null; end if;
  select * into holder from public.members where member_number=principal;
  if not found or coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)<>principal then return null; end if;
  holder_tier:=holder.tier;
  if app_private.reinstatement_family_member_tier(holder_tier) is null then
   holder_tier:=app_private.reinstatement_category_correction(holder,principal)->>'toTier';
  end if;
  if app_private.reinstatement_family_member_tier(holder_tier) is distinct from target then return null; end if;
  if not exists(select 1 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
   where s.key='member_tiers' and t->>'id'=holder_tier and t->>'isActive'='true') then return null; end if;
 end if;
 select nullif(t->>'name','') into target_label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id'=target and t->>'isActive'='true';
 if target_label is null then return null; end if;
 select nullif(t->>'name','') into source_label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id'=m.tier;
 return jsonb_build_object('fromTier',m.tier,'toTier',target,'fromLabel',coalesce(source_label,'SOCIO INDIVIDUAL'),
  'toLabel',target_label,'reason','La categoría de cuota guardada y el vínculo familiar verifican esta categoría.');
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_category_correction"(m members, principal text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_category_token(value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select btrim(regexp_replace(translate(lower(coalesce(value,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]+','_','g'),'_')
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_category_token"(value text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_draft_holder(h members, promote boolean)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare effective text:=coalesce(app_private.reinstatement_category_correction(h,h.member_number)->>'toTier',h.tier);
begin
 if coalesce(nullif(h.meta->>'familyPrincipalNumber',''),h.member_number)<>h.member_number
    or app_private.reinstatement_needs_family_review(h) then
   raise exception 'Elegí una ficha titular válida.' using errcode='22023';
 end if;
 if promote then
   if effective<>'socio_individual' or public.member_is_dues_exempt(h)
      or app_private.reinstatement_has_nonsocial_evidence(h)
      or not exists(select 1 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
        where s.key='member_tiers' and t->>'id'='socio_familiar' and t->>'isActive'='true') then
     raise exception 'La categoría vigente del titular requiere revisión.' using errcode='22023';
   end if;
   effective:='socio_familiar';
 end if;
 if app_private.reinstatement_family_member_tier(effective) is null then
   raise exception 'Elegí pasar al titular a Socio Familiar antes de incorporar integrantes.' using errcode='22023';
 end if;
 return effective;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_draft_holder"(h members, promote boolean) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_entry_floor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare financed numeric;
begin
 perform 1 from public.members where id=new.member_id for update;
 financed:=app_private.reinstatement_remaining(new.member_id);
 if new.amount<0 and financed>0.009 and public.member_dues_balance(new.member_id)+new.amount<financed-0.009 then
   if not exists(select 1 from public.member_payments p join app_private.reinstatement_cases c
     on c.id::text=current_setting('app.reinstatement_payment_case',true) and c.member_id=p.member_id
     where new.source='payment:'||p.id::text and p.member_id=new.member_id
       and p.meta->>'reinstatementCaseId'=c.id::text) then
     raise exception 'Ese movimiento consumiría capital financiado. Cobrá la cuota del plan o conciliá el acuerdo.' using errcode='22023';
   end if;
 end if;
 return new;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_entry_floor"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_family_account_clear(holder members)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare plan jsonb;
begin
 if public.member_dues_balance(holder.id) is distinct from holder.outstanding_balance then return false; end if;
 if holder.outstanding_balance<=0.009 then return true; end if;
 plan:=app_private.reinstatement_plan_json(holder.id);
 return coalesce(plan->>'status'='active'
  and coalesce((plan->>'overdueAmount')::numeric,0)<=0.009
  and holder.outstanding_balance<=coalesce((plan->>'remainingFinanced')::numeric,0)+0.009,false);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_family_account_clear"(holder members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_family_member_tier(principal_tier text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case principal_tier
  when 'socio_familiar' then 'grupo_familiar_familiar'
  when 'socio_familiar_amet' then 'grupo_familiar_amet'
  when 'socio_vitalicio' then 'grupo_familiar_vitalicio'
  when 'fundador' then 'grupo_familiar_fundador' end
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_family_member_tier"(principal_tier text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_family_quota_evidence(m members)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare category jsonb; normalized text; social text; candidate text; amet_component boolean:=false;
begin
 if jsonb_typeof(m.meta->'cuotaCategories') is distinct from 'array' then return null; end if;
 for category in select value from jsonb_array_elements(m.meta->'cuotaCategories') loop
  if jsonb_typeof(category) is distinct from 'string' then return null; end if;
  normalized:=app_private.reinstatement_category_token(category#>>'{}');
  if normalized ~ '(^|_)no_socios?[0-9]*(_|$)' then return null; end if;
  candidate:=case
   when normalized in ('socio_familiar','socio_familiar_titular') then 'socio_familiar'
   when normalized in ('socio_familiar_amet','socio_familiar_amet_titular') then 'socio_familiar_amet'
   when normalized in ('socio_vitalicio','vitalicio') then 'socio_vitalicio'
   when normalized in ('fundador','socio_fundador') then 'fundador'
   when normalized in ('grupo_familiar','grupo_familiar_familiar') then 'grupo_familiar_familiar'
   when normalized='grupo_familiar_amet' then 'grupo_familiar_amet'
   when normalized='grupo_familiar_vitalicio' then 'grupo_familiar_vitalicio'
   when normalized='grupo_familiar_fundador' then 'grupo_familiar_fundador' end;
  if candidate is not null then
   if social is not null and social<>candidate then return null; end if;
   social:=candidate; continue;
  end if;
  -- Etiquetas de servicios documentadas en el padrón. Se conservan intactas;
  -- aquí sólo se evita confundirlas con una segunda categoría social.
  if normalized in ('abono_tenis','turf','escuela_tenis_socio','voleibol_socio') then continue; end if;
  -- Otros servicios requieren correspondencia exacta con el catálogo activo y
  -- la indicación explícita «Socio». No se ignoran categorías desconocidas.
  if normalized ~ '_socio$' and exists(
   select 1 from public.app_settings s cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end)t
   where s.key='member_tiers' and t->>'isActive'='true'
    and normalized in (app_private.reinstatement_category_token(t->>'id'),app_private.reinstatement_category_token(t->>'name'))
    and concat_ws('_',app_private.reinstatement_category_token(t->>'id'),app_private.reinstatement_category_token(t->>'name')) !~ '(no_socio|grupo_familiar|socio_familiar|socio_individual|vitalicio|fundador|comision)'
  ) then continue; end if;
  -- En LILA este componente documenta AMET; no es otra cuota ni autoriza AMET
  -- por sí solo. Debe acompañar a una categoría familiar AMET inequívoca.
  if normalized in ('interes_por_transaccion_2_5_grupo_familiar_amet','interes_por_transaccion_25_grupo_familiar_amet') then
   amet_component:=true; continue;
  end if;
  return null;
 end loop;
 if amet_component and social is distinct from 'socio_familiar_amet' and social is distinct from 'grupo_familiar_amet' then return null; end if;
 return social;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_family_quota_evidence"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_financial_blockers(m members)
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare problems text[]:='{}';
begin
 if public.member_dues_balance(m.id) is distinct from m.outstanding_balance then
   problems:=array_append(problems,'El saldo de la ficha no coincide con el libro de deuda.'); end if;
 if exists(select 1 from public.member_dues_entries e where e.member_id=m.id and e.charge_scope is not null
   and e.charge_scope<>'cuota_social' group by e.charge_scope having abs(sum(e.amount))>0.009)
  or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0.009 and (
    concat_ws(' ',l.type_label,l.description) ~* '(tenis|tennis|pileta|colonia|reserva|actividad|invitado|inscrip)'
    or not (concat_ws(' ',l.type_label,l.description) ~* '(cuota([ _]+social|[ (]+(socio[ _(]+(familiar|individual)|amet|familiar|individual))|socio[ _(]+(familiar|individual)|recargo[ _]+(cuota|social)|ajuste administrativo.*conciliación connect|saldo histórico.*social)'))) then
   problems:=array_append(problems,'Hay conceptos abiertos sin clasificación social comprobada; deben conciliarse antes de financiar.'); end if;
 if exists(select 1 from public.member_dues_frozen_agreements a where a.member_id=m.id and a.status='active') then
   problems:=array_append(problems,'Existe un convenio de cuotas vigente: no puede reemplazarse por este trámite.'); end if;
 if exists(select 1 from public.member_payment_plans p where p.member_id=m.id and p.status='active') then
   problems:=array_append(problems,'Ya existe un plan de pagos en la ficha: debe revisarse antes de formalizar otro.'); end if;
 if exists(select 1 from public.member_dues_periods p join lateral(
   select sum(l.pending) pending from public.fee_ledger_lines l where l.member_number=m.member_number
    and date_trunc('month',l.line_date)=date_trunc('month',p.due_on)
    and concat_ws(' ',l.type_label,l.description) ~* '(cuota|socio|familiar|individual)'
    and concat_ws(' ',l.type_label,l.description) !~* '(recargo|tenis|tennis|pileta|colonia|inscrip|ajuste)'
 ) l on l.pending is not null where p.member_id=m.id and p.due_on>date '1900-01-10'
   and abs(p.capital_open-l.pending)>0.01) then
   problems:=array_append(problems,'El auxiliar social y las obligaciones mensuales no coinciden; requiere conciliación.'); end if;
 if (select coalesce(sum(g.capital),0) from app_private.gate_social_periods(m) g)>greatest(m.outstanding_balance,0)+0.01 then
   problems:=array_append(problems,'Los períodos abiertos superan el saldo vigente; requiere conciliación.'); end if;
 return problems;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_financial_blockers"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_gate_rows(holder members)
 RETURNS TABLE(due_on date, capital numeric, kind text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 with financed as (
   select d.due_on,sum(d.pending) pending from app_private.reinstatement_debt_items d
   join app_private.reinstatement_plans p on p.case_id=d.case_id and p.member_id=holder.id and p.status='active'
   join public.inactive_reinstatement_agreements a on a.id=p.agreement_id and a.status in ('aprobado','vigente')
   where d.due_on is not null group by d.due_on
 ), ordinary as (
   select g.due_on,greatest(0,g.capital-coalesce(f.pending,0)) capital
   from app_private.gate_social_periods(holder) g left join financed f on f.due_on=g.due_on
 )
 select o.due_on,o.capital,'cuota_social'::text from ordinary o where o.capital>0.009
 union all
 select i.due_on,i.amount-i.paid,'reinstatement_plan'::text
 from app_private.reinstatement_installments i
 join app_private.reinstatement_plans p on p.id=i.plan_id and p.member_id=holder.id and p.status='active'
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id and a.status in ('aprobado','vigente')
 where i.amount-i.paid>0.009
 union all
 select null::date,sum(d.pending),'reinstatement_hold'::text from app_private.reinstatement_debt_items d
 join app_private.reinstatement_cases c on c.id=d.case_id
 left join app_private.reinstatement_plans p on p.case_id=c.id
 left join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where c.member_id=holder.id and d.pending>0.009 and d.due_on is null
   and ((p.id is null and exists(select 1 from app_private.reinstatement_requests r where r.request_id=c.request_id))
     or p.status='revoked' or a.status not in ('aprobado','vigente','cumplido'))
 having sum(d.pending)>0.009
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_gate_rows"(holder members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_has_family_member_evidence(m members)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select coalesce(m.tier like 'grupo_familiar_%',false) or exists(
  select 1 from jsonb_array_elements(case when jsonb_typeof(m.meta->'cuotaCategories')='array'
   then m.meta->'cuotaCategories' else '[]'::jsonb end)c
  where jsonb_typeof(c)='string' and app_private.reinstatement_category_token(c#>>'{}') in
   ('grupo_familiar','grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador'))
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_has_family_member_evidence"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_has_nonsocial_evidence(m members)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select exists(select 1 from jsonb_array_elements(case when jsonb_typeof(m.meta->'cuotaCategories')='array'
  then m.meta->'cuotaCategories' else '[]'::jsonb end) c
  where jsonb_typeof(c)='string'
    and app_private.reinstatement_category_token(c#>>'{}') ~ '(^|_)no_socios?[0-9]*(_|$)')
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_has_nonsocial_evidence"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_lila_rebuild_quote(p_member uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare m public.members; h public.inactive_debt_plan; book_count integer; opening numeric; baja date; today date;
 diff numeric; credit numeric; dropped_surcharge numeric; item jsonb; ym text; due date; cap numeric;
 rows jsonb:='[]'; chosen text[]:='{}'; capital_total numeric:=0; surcharge_total numeric:=0; original_sum numeric:=0;
 new_cap numeric; new_surcharge numeric; state text; note text; last_index integer; idx integer:=0; problems text[]:='{}';
 history_capital numeric; history_count integer; distinct_count integer;
begin
 select * into strict m from public.members where id=p_member;
 select * into h from public.inactive_debt_plan where member_id=m.id;
 if not found or h.klass in ('D','E') or coalesce(h.flags,'{}') && array['non_social','after_baja'] then return null; end if;
 today:=public.club_today();
 if m.outstanding_balance<=0.009 or public.member_is_operational(m,today) then return null; end if;

 -- La cuenta sigue tal cual se migró: nada registrado después en Connect.
 select count(*),max(e.amount) filter(where e.kind='opening' and e.source='opening:'||m.id::text)
   into book_count,opening from public.member_dues_entries e where e.member_id=m.id;
 if book_count<>1 or opening is distinct from m.outstanding_balance
   or public.member_dues_balance(m.id) is distinct from m.outstanding_balance then return null; end if;
 if exists(select 1 from public.member_payments p where p.member_id=m.id)
   or exists(select 1 from public.member_dues_periods p where p.member_id=m.id)
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0.009)
   or exists(select 1 from public.dues_imputations i where i.member_id=m.id)
   or exists(select 1 from public.inactive_reinstatement_runs r where r.member_id=m.id)
   or exists(select 1 from public.inactive_reinstatement_periods r where r.member_id=m.id)
   or exists(select 1 from app_private.reinstatement_cases c where c.member_id=m.id)
   or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id)
   or m.meta ? 'lastInactiveRegularization' or m.meta ? 'historicalDuesReconstruction' then return null; end if;

 -- El detalle mensual de LILA explica todo el capital, un renglón por mes.
 select count(*),count(distinct x->>'period'),coalesce(sum((x->>'capital')::numeric),0)
   into history_count,distinct_count,history_capital from jsonb_array_elements(coalesce(h.periods,'[]'))x;
 if history_count=0 or distinct_count<>history_count or abs(history_capital-h.original_capital)>0.009
   or exists(select 1 from jsonb_array_elements(h.periods)x where x->>'evidence' is distinct from 'deudas-mes'
     or coalesce(x->>'lineKind','') not in ('monthly','partial','accumulated')
     or coalesce(x->>'period','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or x->>'period'>to_char(today,'YYYY-MM')
     or coalesce((x->>'capital')::numeric,0)<=0) then return null; end if;

 -- Saldo menor que LILA = saldo a favor sin imputar (se descuenta una vez).
 -- Saldo mayor que LILA = hay otro cargo: no se reconstruye.
 diff:=round(h.original_capital+h.original_surcharge-coalesce(h.credits_applied,0)-m.outstanding_balance,2);
 if diff< -0.009 then return null; end if;
 credit:=round(coalesce(h.credits_applied,0)+diff,2);
 dropped_surcharge:=round(m.outstanding_balance+credit-h.original_capital,2);
 if dropped_surcharge< -0.009 then return null; end if;

 baja:=public.member_calendar_date(m.meta->>'bajaFecha');
 for item in select value from jsonb_array_elements(h.periods) order by value->>'period' loop
   ym:=item->>'period'; due:=(ym||'-10')::date; cap:=(item->>'capital')::numeric; idx:=idx+1;
   if baja is not null and due>baja then
     state:='excluded'; new_cap:=0; new_surcharge:=0;
     note:='Posterior a la baja del '||to_char(baja,'DD/MM/YYYY')||': no se cobra.';
   elsif item->>'lineKind'='partial' then
     state:='partial'; new_cap:=cap; new_surcharge:=0; note:='LILA registra un pago parcial: se conserva el remanente real.';
   else
     state:='full'; new_cap:=70000; new_surcharge:=case when ym>='2026-10' and due<today then 7000 else 0 end;
     note:=case when item->>'lineKind'='accumulated' then 'LILA acumuló este importe en el mes; se toma como una sola cuota de $70.000.'
       when ym<'2026-10' then 'Cuota anterior a octubre de 2026: capital $70.000 sin recargo nuevo.'
       when due<today then 'Capital $70.000 y recargo del mes $7.000.'
       else 'Capital $70.000; el recargo empieza el día 11.' end;
     chosen:=array_append(chosen,ym);
   end if;
   if state in ('full','partial') then last_index:=idx-1; end if;
   capital_total:=capital_total+new_cap; surcharge_total:=surcharge_total+new_surcharge; original_sum:=original_sum+cap;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status',state,'source','history',
     'originalCapital',cap,'originalSurcharge',0,'originalTotal',cap,
     'capital',new_cap,'surcharge',new_surcharge,'total',new_cap+new_surcharge,'adjustment',new_cap+new_surcharge-cap,
     'reason',note,'ledgerCapitalIds','[]'::jsonb,'ledgerSurchargeIds','[]'::jsonb,'periodDueOns','[]'::jsonb));
 end loop;
 if cardinality(chosen)=0 then return null; end if;

 -- Los recargos de LILA se muestran en el último mes cobrable y no se suman.
 if dropped_surcharge>0.009 then
   item:=rows->last_index;
   rows:=jsonb_set(rows,array[last_index::text],item||jsonb_build_object('originalSurcharge',dropped_surcharge,
     'originalTotal',(item->>'originalCapital')::numeric+dropped_surcharge,
     'adjustment',(item->>'total')::numeric-(item->>'originalCapital')::numeric-dropped_surcharge,
     'reason',(item->>'reason')||' Incluye $ '||replace(replace(replace(to_char(dropped_surcharge,'FM999,999,990.00'),',','#'),'.',','),'#','.')
       ||' de recargos históricos de LILA, que no se suman.'));
   original_sum:=original_sum+dropped_surcharge;
 end if;
 if credit>capital_total+surcharge_total+0.009 then
   problems:=array_append(problems,'El saldo a favor de LILA supera la deuda reconstruida; requiere conciliación.'); end if;

 return jsonb_build_object('policy','reinstatement_70000_oct2026_lila','available',cardinality(problems)=0,
   'balanceAfter',round(capital_total+surcharge_total-credit,2),'adjustment',round(capital_total+surcharge_total-original_sum,2),
   'periods',chosen,'rows',rows,'capitalTotal',capital_total,'surchargeTotal',surcharge_total,
   'unallocatedBalance',0,'creditsPreserved',credit,
   'reason',case when cardinality(problems)>0 then problems[1]
     else 'Actualización de reincorporación con los meses de LILA: cuota vigente por mes hasta la baja, sin recargos históricos'
       ||case when credit>0 then ' y con el saldo a favor descontado una vez.' else '.' end end,
   'historyOpeningVerified',true);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_lila_rebuild_quote"(p_member uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_manual_update_quote(p_member uuid, p_additions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
 m public.members; q jsonb; r jsonb; a jsonb; rows jsonb:='[]'; new_rows jsonb:='[]';
 canonical jsonb:='[]'; seen text[]:='{}'; periods jsonb; ym text; due date;
 cap numeric; included numeric; late numeric; reason text; baja date; today date:=public.club_today(); after_baja boolean;
 capital_sum numeric:=0; late_sum numeric:=0; included_sum numeric:=0; available_capital numeric:=0;
 delta numeric; unallocated numeric; used numeric; remaining numeric;
begin
 if jsonb_typeof(p_additions) is distinct from 'array' or jsonb_array_length(p_additions)>60 then
   raise exception 'Elegí hasta 60 cuotas adicionales por trámite.' using errcode='22023'; end if;
 q:=app_private.reinstatement_update_quote(p_member);
 if jsonb_array_length(p_additions)=0 then return q; end if;
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise insufficient_privilege; end if;
 select * into strict m from public.members where id=p_member;
 if public.member_is_operational(m,today) or m.tier not in ('socio_individual','socio_familiar')
   or public.member_is_dues_exempt(m) or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then
   raise exception 'Las cuotas manuales se agregan sólo a la cuenta titular individual o familiar en reincorporación.' using errcode='22023'; end if;
 if public.member_dues_balance(m.id) is distinct from m.outstanding_balance or m.outstanding_balance<0
   or (not coalesce((q->>'available')::boolean,false) and q->>'reason' is distinct from 'No hay meses impagos completos comprobados para actualizar.') then
   raise exception 'La actualización original requiere revisión antes de agregar meses.' using errcode='22023'; end if;
 baja:=public.member_calendar_date(m.meta->>'bajaFecha');
 select coalesce(sum((x->>'originalCapital')::numeric),0) into available_capital
   from jsonb_array_elements(coalesce(q->'rows','[]'))x where x->>'status'='unallocated';
 for a in select value from jsonb_array_elements(p_additions) order by value->>'period' loop
   ym:=a->>'period'; reason:=btrim(coalesce(a->>'reason',''));
   if jsonb_typeof(a) is distinct from 'object' or coalesce(ym,'') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     or ym<'1901-01' or ym>to_char(today,'YYYY-MM') or length(reason) not between 8 and 1000
     or jsonb_typeof(a->'capital') is distinct from 'number' or jsonb_typeof(a->'included') is distinct from 'number' then
     raise exception 'Indicá mes transcurrido, tarifa y respaldo de cada cuota agregada.' using errcode='22023'; end if;
   due:=(ym||'-10')::date;
   cap:=(a->>'capital')::numeric; included:=(a->>'included')::numeric;
   if cap not in (40000,70000) or included<0 or included>cap or included<>round(included,2) then
     raise exception 'La cuota debe ser de $40.000 o $70.000; el importe ya incluido debe ser válido.' using errcode='22023'; end if;
   -- manual_after_baja_v1: excepción explícita del acuerdo, no liquidación automática.
   after_baja:=baja is not null and due>baja and ym<>to_char(today,'YYYY-MM');
   if after_baja and a->'afterBaja' is distinct from 'true'::jsonb then
     raise exception 'El mes % es posterior a la baja: debe seleccionarse por acuerdo de reincorporación.',ym using errcode='22023'; end if;
   if ym=any(seen)
     or exists(select 1 from jsonb_array_elements(coalesce(q->'rows','[]')) x where x->>'period'=ym)
     or exists(select 1 from public.member_dues_periods d where d.member_id=m.id and to_char(d.due_on,'YYYY-MM')=ym)
     or exists(select 1 from public.dues_period_adjustments d where d.member_id=m.id and d.voided_at is null and to_char(d.due_on,'YYYY-MM')=ym)
     or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and to_char(l.line_date,'YYYY-MM')=ym
       and app_private.reinstatement_update_ledger_kind(l) is not null)
     or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id and u.period=ym)
     or exists(select 1 from public.inactive_reinstatement_periods u where u.member_id=m.id and u.period=ym)
     or public.member_social_month_fully_covered(m.id,ym)
     or public.cobro_due_already_paid(m.id,due)
     or public.cobro_due_has_payment_evidence(m.id,due)
     or exists(select 1 from public.cobro_admin_clear_rows(m.meta) c where public.cobro_clear_covers_due(due,c.due_on,c.through_due,c.period_due_ons))
     or exists(select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
       where i.member_id=m.id and to_char(i.due_on,'YYYY-MM')=ym and i.voided_at is null
         and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded'))
     or exists(select 1 from public.member_payments p
       cross join lateral jsonb_array_elements(case when jsonb_typeof(p.meta->'periodDueOns')='array' then p.meta->'periodDueOns' else '[]'::jsonb end) x
       where p.member_id=m.id and nullif(p.meta->>'voidedAt','') is null
         and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded')
         and left(coalesce(x->>'dueOn',x->>'date',trim(both '"' from x::text)),7)=ym) then
     raise exception 'El mes % ya tiene registro, pago o regularización. No se agrega otra cuota.',ym using errcode='22023'; end if;
   -- Un antecedente mensual bloqueado/ambiguo no se transforma en otra deuda
   -- sin que el operador identifique qué parte ya estaba incluida en el saldo.
   if exists(select 1 from public.inactive_debt_plan h cross join lateral jsonb_array_elements(coalesce(h.periods,'[]')) x
       where h.member_id=m.id and x->>'period'=ym) and included<=0 then
     raise exception 'El mes % ya aparece en el antecedente. Identificá su importe incluido en el saldo antes de agregarlo.',ym using errcode='22023'; end if;
   included_sum:=included_sum+included;
   if included_sum>available_capital then
     raise exception 'El importe ya incluido supera el capital sin período disponible.' using errcode='22023'; end if;
   late:=case when ym>='2026-10' and due<today then round(cap*0.10,2) else 0 end;
   seen:=array_append(seen,ym); capital_sum:=capital_sum+cap; late_sum:=late_sum+late;
   canonical:=canonical||jsonb_build_array(jsonb_build_object('period',ym,'capital',cap,'included',included,'reason',reason)
     ||case when after_baja then jsonb_build_object('afterBaja',true) else '{}'::jsonb end);
   new_rows:=new_rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status','full','source','manual',
     'originalCapital',included,'originalSurcharge',0,'originalTotal',included,
     'capital',cap,'surcharge',late,'total',cap+late,'adjustment',cap+late-included,
     'reason',case when after_baja then 'Cuota por acuerdo de reincorporación (posterior a la baja). ' else 'Cuota agregada por Administración. ' end||reason,'ledgerCapitalIds','[]'::jsonb,
     'ledgerSurchargeIds','[]'::jsonb,'periodDueOns','[]'::jsonb));
 end loop;
 remaining:=included_sum;
 for r in select value from jsonb_array_elements(coalesce(q->'rows','[]')) loop
   if r->>'status'='unallocated' then
     used:=least(remaining,(r->>'originalCapital')::numeric); remaining:=remaining-used;
     r:=r||jsonb_build_object('originalCapital',(r->>'originalCapital')::numeric-used,
       'originalTotal',(r->>'originalTotal')::numeric-used,'capital',(r->>'capital')::numeric-used,
       'total',(r->>'total')::numeric-used);
     if (r->>'total')::numeric<=0.009 then continue; end if;
   end if;
   rows:=rows||jsonb_build_array(r);
 end loop;
 select coalesce(jsonb_agg(x order by x->>'period' nulls last),'[]') into rows
   from jsonb_array_elements(rows||new_rows)x;
 select coalesce(jsonb_agg(to_jsonb(p) order by p),'[]') into periods
   from (select distinct x as p from jsonb_array_elements_text(coalesce(q->'periods','[]'))x union select unnest(seen))v;
 delta:=capital_sum+late_sum-included_sum;
 unallocated:=(q->>'unallocatedBalance')::numeric-included_sum;
 q:=q||jsonb_build_object('available',true,'rows',rows,'periods',periods,'manualAdditions',canonical,
   'manualIncluded',included_sum,'capitalTotal',(q->>'capitalTotal')::numeric+capital_sum,
   'surchargeTotal',(q->>'surchargeTotal')::numeric+late_sum,
   'unallocatedBalance',unallocated,'adjustment',(q->>'adjustment')::numeric+delta,
   'balanceAfter',(q->>'balanceAfter')::numeric+delta,
   'reason','Actualización por meses comprobados y cuotas adicionales respaldadas. Sólo se aplica al confirmar.');
 return q||jsonb_build_object('manualQuoteHash',md5(q::text));
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_manual_update_quote"(p_member uuid, p_additions jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_money(value jsonb, label text)
 RETURNS numeric
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare n numeric;
begin
  if jsonb_typeof(value) is distinct from 'number' then raise exception 'Falta un importe válido: %.',label using errcode='22023'; end if;
  n:=(value#>>'{}')::numeric;
  if n<0 or n>10000000000 or n<>round(n,2) then raise exception 'Importe inválido: %.',label using errcode='22023'; end if;
  return n;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_money"(value jsonb, label text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_move_manual_opening(p_member uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare m public.members; l record; remaining numeric:=p_amount; take numeric;
begin
 if remaining<=0.009 then return; end if;
 select * into strict m from public.members where id=p_member;
 for l in select f.id,f.pending from public.fee_ledger_lines f where f.member_number=m.member_number
   and (f.line_date is null or f.line_date<=date '1900-01-10') and f.pending>0.009
   and concat_ws(' ',f.type_label,f.description,f.source) ~* '(connect_admin_reconciliation|ajuste administrativo|saldo anterior|saldo histórico|apertura)'
   and concat_ws(' ',f.type_label,f.description) !~* '(tenis|pileta|colonia|reserva|inscrip|recargo|inter[eé]s|contraajuste|reclasific|sin ingreso)'
   order by f.id for update loop
   exit when remaining<=0.009;
   take:=least(remaining,l.pending); remaining:=remaining-take;
   update public.fee_ledger_lines set pending=pending-take where id=l.id;
 end loop;
 -- El saldo puede existir sólo en el asiento de apertura, sin auxiliar.
 -- Si también tiene un período centinela, reducir su remanente sin crear pago.
 remaining:=p_amount;
 for l in select d.due_on,d.capital_open from public.member_dues_periods d where d.member_id=m.id
   and d.due_on<=date '1900-01-10' and d.capital_open>0.009 order by d.due_on for update loop
   exit when remaining<=0.009;
   take:=least(remaining,l.capital_open); remaining:=remaining-take;
   update public.member_dues_periods set capital_open=capital_open-take,late_base=least(late_base,capital_open-take)
     where member_id=m.id and due_on=l.due_on;
 end loop;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_move_manual_opening"(p_member uuid, p_amount numeric) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_needs_family_review(m members)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare principal text:=nullif(btrim(m.meta->>'familyPrincipalNumber'),''); holder public.members;
begin
 if principal is null or principal=m.member_number then return app_private.reinstatement_has_family_member_evidence(m); end if;
 select * into holder from public.members where member_number=principal;
 return not found or coalesce(nullif(btrim(holder.meta->>'familyPrincipalNumber'),''),holder.member_number) is distinct from principal;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_needs_family_review"(m members) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_period_financed(p_member uuid, p_due date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select exists(select 1 from app_private.reinstatement_debt_items d
 join app_private.reinstatement_plans p on p.case_id=d.case_id
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where p.member_id=p_member and p.status='active' and a.status in ('aprobado','vigente')
   and d.pending>0.009 and date_trunc('month',d.due_on)=date_trunc('month',p_due))
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_period_financed"(p_member uuid, p_due date) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_plan_json(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select jsonb_build_object('id',p.id,'memberId',p.member_id,
   'status',case when a.status not in ('aprobado','vigente','cumplido') then 'revoked' else p.status end,
   'originalAmount',p.original_amount,'outstandingAmount',coalesce(i.remaining,0),
   'accountBalance',(select outstanding_balance from public.members where id=p.member_id),
   'remainingFinanced',case when p.status='active' and a.status in ('aprobado','vigente') then coalesce(i.remaining,0) else 0 end,
   'overdueAmount',coalesce(i.overdue,0),'nextDueOn',i.next_due,
   'installments',coalesce(i.rows,'[]'::jsonb),
   'coveredPeriods',coalesce(d.rows,'[]'::jsonb),'unallocatedFinanced',coalesce(d.unallocated,0),
   'ledgerSources',coalesce(s.rows,'[]'::jsonb),
   'documentReference',a.document_ref,'conditions',a.conditions)
 from app_private.reinstatement_plans p
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 left join lateral (
   select sum(x.amount-x.paid) remaining,
     sum(x.amount-x.paid) filter(where x.due_on<public.club_today()) overdue,
     min(x.due_on) filter(where x.amount>x.paid) next_due,
     jsonb_agg(jsonb_build_object('id',x.id,'number',x.number,'dueOn',x.due_on,'amount',x.amount,
       'paid',x.paid,'pending',x.amount-x.paid) order by x.number) rows
   from app_private.reinstatement_installments x where x.plan_id=p.id
 ) i on true
 left join lateral (
   select jsonb_agg(jsonb_build_object('dueOn',x.due_on,'amount',x.amount,'pending',x.pending)
     order by x.due_on) filter(where x.due_on is not null) rows,
     sum(x.pending) filter(where x.due_on is null) unallocated
   from app_private.reinstatement_debt_items x where x.case_id=p.case_id
 ) d on true
 left join lateral (
   select jsonb_agg(jsonb_build_object('id',source_id,'pending',pending) order by source_id) rows from (
     select src->>'id' source_id,sum(greatest(0,(src->>'amount')::numeric-coalesce(applied.amount,0))) pending
     from app_private.reinstatement_debt_items x cross join lateral jsonb_array_elements(x.ledger_sources)src
     left join lateral (
       select sum((change->>'amount')::numeric) amount from app_private.reinstatement_allocations a
       cross join lateral jsonb_array_elements(a.ledger_changes)change
       where a.item_id=x.id and change->>'id'=src->>'id'
         and not exists(select 1 from app_private.reinstatement_voids v where v.payment_id=a.payment_id)
     ) applied on true
     where x.case_id=p.case_id group by src->>'id'
     having sum(greatest(0,(src->>'amount')::numeric-coalesce(applied.amount,0)))>0.009
   ) sources
 ) s on true
 where p.member_id=p_member_id
 order by (p.status='active') desc,p.created_at desc limit 1
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_plan_json"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_remaining(p_member uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select coalesce(sum(i.amount-i.paid),0) from app_private.reinstatement_installments i
 join app_private.reinstatement_plans p on p.id=i.plan_id
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where p.member_id=p_member and p.status='active' and a.status in ('aprobado','vigente')
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_remaining"(p_member uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_snapshot(p_member_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select md5(jsonb_build_object(
   'member',to_jsonb(m),
   'household',(select jsonb_agg(to_jsonb(h) order by h.id) from public.members h
     where h.id=m.id or h.meta->>'familyPrincipalNumber'=m.member_number),
   'ledger',(select jsonb_agg(to_jsonb(l) order by l.id) from public.fee_ledger_lines l where l.member_number=m.member_number),
   'periods',(select jsonb_agg(to_jsonb(d) order by d.due_on) from public.member_dues_periods d where d.member_id=m.id),
   'book',(select jsonb_agg(to_jsonb(e) order by e.id) from public.member_dues_entries e where e.member_id=m.id),
   'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.member_payments p where p.member_id=m.id),
   'imputations',(select jsonb_agg(to_jsonb(i) order by i.id) from public.dues_imputations i where i.member_id=m.id),
   'updates',(select jsonb_agg(to_jsonb(u) order by u.id) from app_private.reinstatement_update_runs u where u.member_id=m.id),
   'updateMonths',(select jsonb_agg(to_jsonb(u) order by u.period,u.run_id) from app_private.reinstatement_update_months u where u.member_id=m.id),
   'cases',(select jsonb_agg(to_jsonb(c) order by c.id) from app_private.reinstatement_cases c where c.member_id=m.id),
   'history',(select to_jsonb(d) from public.inactive_debt_plan d where d.member_id=m.id),
   'runs',(select jsonb_agg(to_jsonb(r) order by r.id) from public.inactive_reinstatement_runs r where r.member_id=m.id),
   'legacyPlan',(select to_jsonb(p) from public.member_payment_plans p where p.member_id=m.id),
   'plan',app_private.reinstatement_plan_json(m.id),
   'tariffs',(select value from public.app_settings where key='member_tiers'),
   'day',public.club_today()
 )::text) from public.members m where m.id=p_member_id
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_snapshot"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_social_schedule(pay member_payments, rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare result jsonb; intent public.mp_intents;
begin
 result:=case when jsonb_typeof(rows)='array' then rows else '[]'::jsonb end;
 if jsonb_array_length(result)=0 and coalesce(pay.meta->>'mp_intent_id','') ~* '^[0-9a-f-]{36}$' then
   select * into intent from public.mp_intents i where i.id=(pay.meta->>'mp_intent_id')::uuid and i.member_id=pay.member_id
     and i.kind='dues' and i.status='approved' and i.amount=pay.amount
     and i.meta->>'chargeScope'='cuota_social' and i.meta->>'channel'='subscription'
     and exists(select 1 from public.mp_intents a where a.id::text=i.meta->>'from_subscription'
       and a.member_id=i.member_id and a.kind='subscription' and a.status in ('authorized','approved'));
   if found and coalesce(intent.meta->>'periodDueOn','') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
     result:=jsonb_build_array(jsonb_build_object('dueOn',intent.meta->>'periodDueOn','capital',intent.amount,'lateBase',intent.amount));
   end if;
 end if;
 select coalesce(jsonb_agg(case when jsonb_typeof(r)='object' then r-array['scope','chargeScope'] else r end),'[]'::jsonb)
   into result from jsonb_array_elements(result)r;
 perform app_private.assert_reinstatement_collection(pay.member_id,result);
 return result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_social_schedule"(pay member_payments, rows jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_source_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if tg_table_name='fee_ledger_lines' then
   perform 1 from public.members where member_number=case when tg_op='DELETE' then old.member_number else new.member_number end for update;
 else
   perform 1 from public.members where id=case when tg_op='DELETE' then old.member_id else new.member_id end for update;
 end if;
 return case when tg_op='DELETE' then old else new end;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_source_lock"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_unresolved_hold(p_member uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select exists(select 1 from app_private.reinstatement_debt_items d
 join app_private.reinstatement_cases c on c.id=d.case_id
 left join app_private.reinstatement_plans p on p.case_id=d.case_id
 left join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where c.member_id=p_member and d.pending>0.009 and d.due_on is null
   and ((p.id is null and exists(select 1 from app_private.reinstatement_requests r where r.request_id=c.request_id))
     or p.status='revoked' or a.status not in ('aprobado','vigente','cumplido')))
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_unresolved_hold"(p_member uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_update_ledger_kind(l fee_ledger_lines)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select case
 when l.line_date is null or l.line_date<=date '1900-01-10'
   or concat_ws(' ',l.type_label,l.description,l.source) ~* '(connect_admin_reconciliation|ajuste administrativo|saldo anterior|saldo histórico|apertura|acumulado)'
   or concat_ws(' ',l.type_label,l.description) ~* '(tenis|tennis|pileta|colonia|reserva|actividad|gimnasio|invitado|inscrip)' then null
 when concat_ws(' ',l.type_label,l.description) ~* 'recargo' then 'surcharge'
 when concat_ws(' ',l.type_label,l.description) ~* '(cuota[ _]+social|socio[ _(]+(familiar|individual)|cuota[ (]+(familiar|individual|amet)|^cuota cuota|^familiar |^individual |^amet )' then 'capital'
 else null end
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_update_ledger_kind"(l fee_ledger_lines) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_update_quote(p_member uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare m public.members; h public.inactive_debt_plan; candidate record; base record; late record; obligation record;
 history_row jsonb; rows jsonb:='[]'; source text; state text; note text; problems text[]:='{}'; chosen text[]:='{}';
 ym text; due date; cap numeric; surcharge numeric; new_cap numeric; new_surcharge numeric;
 original_sum numeric:=0; capital_total numeric:=0; surcharge_total numeric:=0; adjustment numeric:=0; remainder numeric;
 residual_surcharge numeric:=0; historical_month_surcharge numeric:=0; sealed boolean:=false; historical_ok boolean;
 historical_count integer; monthly_count integer:=0; partial boolean; protected boolean; evidence_paid numeric;
 book_count integer; opening numeric; credit_proof numeric:=0; eligible boolean;
begin
 select * into strict m from public.members where id=p_member;
 select * into h from public.inactive_debt_plan where member_id=m.id;
 -- reinstatement_lila_rebuild_v1
 declare rebuilt jsonb := app_private.reinstatement_lila_rebuild_quote(m.id);
 begin
   if rebuilt is not null then return rebuilt; end if;
 end;
 select count(*),max(e.amount) filter(where e.kind='opening' and e.source='opening:'||m.id::text)
   into book_count,opening from public.member_dues_entries e where e.member_id=m.id;
 sealed:=h.member_id=m.id and h.klass not in ('D','E') and book_count=1 and opening=m.outstanding_balance
   and opening=round(h.original_capital+h.original_surcharge-coalesce(h.credits_applied,0),2)
   and not exists(select 1 from public.member_payments p where p.member_id=m.id and p.amount>0
     and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','cancelled','rejected','refunded'))
   and not exists(select 1 from public.inactive_reinstatement_runs r where r.member_id=m.id)
   and not exists(select 1 from app_private.reinstatement_cases c where c.member_id=m.id)
   and not exists(select 1 from unnest(coalesce(h.flags,'{}')) f where f not in ('accumulated','contradictory_category','surcharge_explained'))
   and not (m.meta ? 'lastInactiveRegularization');
 if coalesce(sealed,false) then credit_proof:=greatest(h.credits_applied,0); end if;
 select credit_proof+greatest(-coalesce(sum(e.amount),0),0) into credit_proof from public.member_dues_entries e
   where e.member_id=m.id and e.kind in ('credit','credito','regularizacion_administrativa')
     and coalesce(e.charge_scope,'cuota_social')='cuota_social' and nullif(e.source,'') is not null;
 if public.member_is_operational(m,public.club_today()) then problems:=array_append(problems,'El titular ya está activo: se conserva su cuenta.'); end if;
 if public.member_dues_balance(m.id) is distinct from m.outstanding_balance then problems:=array_append(problems,'El saldo de la ficha cambió respecto del libro.'); end if;

 for candidate in
   select distinct x.period from (
     select to_char(l.line_date,'YYYY-MM') period from public.fee_ledger_lines l
       where l.member_number=m.member_number and app_private.reinstatement_update_ledger_kind(l)='capital'
     union all select to_char(p.due_on,'YYYY-MM') from public.member_dues_periods p where p.member_id=m.id and p.due_on>date '1900-01-10'
     union all select x->>'period' from jsonb_array_elements(coalesce(h.periods,'[]'))x
       where x->>'lineKind' in ('monthly','partial') and x->>'period' ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
   ) x where x.period<='9999-12' and x.period<=to_char(public.club_today(),'YYYY-MM') order by x.period
 loop
   ym:=candidate.period; due:=(ym||'-10')::date;
   select count(*) n,coalesce(sum(greatest(l.pending,0)),0) pending,
     coalesce(sum(greatest(l.amount,0)),0) original,coalesce(sum(greatest(l.collected,0)),0) paid,
     coalesce(array_agg(l.id order by l.line_date,l.id),'{}') ids
     into base from public.fee_ledger_lines l where l.member_number=m.member_number
       and to_char(l.line_date,'YYYY-MM')=ym and app_private.reinstatement_update_ledger_kind(l)='capital';
   select count(*) n,coalesce(sum(greatest(l.pending,0)),0) pending,coalesce(sum(greatest(l.collected,0)),0) paid,
     coalesce(array_agg(l.id order by l.line_date,l.id),'{}') ids
     into late from public.fee_ledger_lines l where l.member_number=m.member_number
       and to_char(l.line_date,'YYYY-MM')=ym and app_private.reinstatement_update_ledger_kind(l)='surcharge';
   select count(*) n,coalesce(sum(p.capital),0) original,coalesce(sum(p.capital_open),0) pending,
     coalesce(array_agg(p.due_on order by p.due_on),'{}') dates into obligation
     from public.member_dues_periods p where p.member_id=m.id and to_char(p.due_on,'YYYY-MM')=ym;
   select count(distinct jsonb_build_object('capital',x->'capital','surcharge',x->'surcharge','lineKind',x->'lineKind'))
     into historical_count from jsonb_array_elements(coalesce(h.periods,'[]'))x
       where x->>'period'=ym and x->>'lineKind' in ('monthly','partial');
   select x into history_row from jsonb_array_elements(coalesce(h.periods,'[]'))x
     where x->>'period'=ym and x->>'lineKind' in ('monthly','partial') limit 1;
   historical_ok:=coalesce(sealed,false) and historical_count=1 and history_row->>'evidence'='deudas-mes'
     and ((coalesce((history_row->>'blocked')::boolean,false)=false and coalesce((history_row->>'complete')::boolean,true))
       or (public.member_calendar_date(m.meta->>'bajaFecha') is not null
         and due<=public.member_calendar_date(m.meta->>'bajaFecha')));
   if base.n=0 and obligation.n=0 and not coalesce(historical_ok,false) then continue; end if;
   if historical_count>1 and base.n=0 and obligation.n=0 then problems:=array_append(problems,'Hay antecedentes distintos para el mismo mes: '||ym); continue; end if;
   if base.n>1 and not exists(select 1 from app_private.reinstatement_update_months u where u.member_id=m.id and u.period=ym) then
     problems:=array_append(problems,'Hay más de una fuente de cuota para el mismo mes: '||ym); end if;
   if base.n>0 and obligation.n>0 and abs(base.pending-obligation.pending)>0.009 then
     problems:=array_append(problems,'El auxiliar y la obligación no coinciden en '||ym); end if;
   source:=case when base.n>0 then 'ledger' when obligation.n>0 then 'period' else 'history' end;
   cap:=case when obligation.n>0 then obligation.pending when base.n>0 then base.pending else greatest(coalesce((history_row->>'capital')::numeric,0),0) end;
   surcharge:=case when late.n>0 then late.pending when source='history' then greatest(coalesce((history_row->>'surcharge')::numeric,0),0) else 0 end;
   if source='history' then historical_month_surcharge:=historical_month_surcharge+surcharge; end if;
   select coalesce(sum(i.capital+i.surcharge),0) into evidence_paid from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
     where i.member_id=m.id and to_char(i.due_on,'YYYY-MM')=ym and i.voided_at is null
       and nullif(p.meta->>'voidedAt','') is null and lower(coalesce(p.meta->>'status','paid')) not in ('void','voided','rejected','cancelled','refunded');
   protected:=exists(select 1 from public.inactive_reinstatement_periods p where p.member_id=m.id and p.period=ym)
     or exists(select 1 from app_private.reinstatement_update_months p where p.member_id=m.id and p.period=ym)
     or public.member_social_month_fully_covered(m.id,ym);
   if source='history' and (protected or evidence_paid>0.009 or m.outstanding_balance<=0.009) then cap:=0; surcharge:=0; end if;
   partial:=base.paid>0.009 or late.paid>0.009 or (base.n>0 and base.pending<base.original-0.009)
     or (obligation.n>0 and obligation.pending<obligation.original-0.009) or evidence_paid>0.009 or protected
     or history_row->>'lineKind'='partial';
   if cap<=0.009 and surcharge<=0.009 then
     state:='settled'; new_cap:=0; new_surcharge:=0; note:='Mes saldado o regularizado: no se vuelve a abrir.';
   elsif coalesce(partial,false) or cap<=0.009 then
     state:='partial'; new_cap:=cap; new_surcharge:=surcharge; note:='Se conserva el remanente real; no se reemplaza por una cuota completa.';
   else
     state:='full'; new_cap:=70000; new_surcharge:=case when ym>='2026-10' and due<public.club_today() then 7000 else 0 end;
     note:=case when ym<'2026-10' then 'Cuota anterior a octubre de 2026: capital $70.000 sin recargo nuevo.'
       when due<public.club_today() then 'Capital $70.000 y recargo del mes $7.000; no se duplica el recargo registrado.'
       else 'Capital $70.000; el recargo empieza el día 11.' end;
     monthly_count:=monthly_count+1; chosen:=array_append(chosen,ym);
   end if;
   original_sum:=original_sum+cap+surcharge; capital_total:=capital_total+new_cap; surcharge_total:=surcharge_total+new_surcharge;
   adjustment:=adjustment+new_cap+new_surcharge-cap-surcharge;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',ym,'dueOn',due,'status',state,'source',source,
     'originalCapital',cap,'originalSurcharge',surcharge,'originalTotal',cap+surcharge,
     'capital',new_cap,'surcharge',new_surcharge,'total',new_cap+new_surcharge,'adjustment',new_cap+new_surcharge-cap-surcharge,
     'reason',note,'ledgerCapitalIds',base.ids,'ledgerSurchargeIds',late.ids,'periodDueOns',obligation.dates));
 end loop;
 remainder:=round(m.outstanding_balance-original_sum,2);
 if remainder< -0.009 and credit_proof+0.009<abs(remainder) then
   problems:=array_append(problems,'Los meses superan el saldo sin un crédito de origen verificable. Se conserva el saldo y requiere conciliación.'); end if;
 if remainder>0.009 then
   residual_surcharge:=case when coalesce(sealed,false) then least(remainder,greatest(h.original_surcharge-historical_month_surcharge,0)) else 0 end;
   rows:=rows||jsonb_build_array(jsonb_build_object('period',null,'dueOn',null,'status','unallocated','source','balance',
     'originalCapital',remainder-residual_surcharge,'originalSurcharge',residual_surcharge,'originalTotal',remainder,
     'capital',remainder-residual_surcharge,'surcharge',residual_surcharge,'total',remainder,'adjustment',0,
     'reason','Saldo acumulado, recargo histórico sin mes o conciliación que se conserva sin repartir entre cuotas.'));
 end if;
 eligible:=monthly_count>0 and cardinality(problems)=0;
 return jsonb_build_object('policy','reinstatement_70000_oct2026','available',eligible,'balanceAfter',round(m.outstanding_balance+adjustment,2),
   'adjustment',round(adjustment,2),'periods',chosen,'rows',rows,'capitalTotal',capital_total,'surchargeTotal',surcharge_total,
   'unallocatedBalance',greatest(remainder,0),'creditsPreserved',greatest(-remainder,0),
   'reason',case when cardinality(problems)>0 then problems[1] when monthly_count=0 then 'No hay meses impagos completos comprobados para actualizar.'
     else 'Actualización especial de reincorporación por meses comprobados; se aplica al confirmar.' end,
   'historyOpeningVerified',coalesce(sealed,false));
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_update_quote"(p_member uuid) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_update_sources(p_member uuid, p_run uuid, p_period text, p_kind text, p_ids text[], p_before numeric, p_after numeric, p_account text)
 RETURNS text[]
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare m public.members; ids text[]:=coalesce(p_ids,'{}'); entry_id text; change numeric:=round(p_after-p_before,2);
 remaining numeric; take numeric; line record;
begin
 select * into strict m from public.members where id=p_member;
 if cardinality(ids)=0 and p_before>0.009 then
   entry_id:='rf-update:'||p_run::text||':'||p_period||':'||p_kind||':original';
   insert into public.fee_ledger_lines(id,account_id,member_number,member_name,line_date,date_label,type_label,description,amount,collected,pending,source)
   values(entry_id,p_account,m.member_number,m.full_name,(p_period||'-10')::date,p_period,
     case when p_kind='capital' then 'CUOTA SOCIAL' else 'RECARGO SOCIAL' end,
     'Antecedente mensual comprobado · reincorporación '||p_period,p_before,0,p_before,'connect_reinstatement_history_verified');
   ids:=array_append(ids,entry_id);
 end if;
 if change>0.009 then
   entry_id:='rf-update:'||p_run::text||':'||p_period||':'||p_kind||':delta';
   insert into public.fee_ledger_lines(id,account_id,member_number,member_name,line_date,date_label,type_label,description,amount,collected,pending,source)
   values(entry_id,p_account,m.member_number,m.full_name,(p_period||'-10')::date,p_period,
     case when p_kind='capital' then 'CUOTA SOCIAL · ACTUALIZACIÓN' else 'RECARGO SOCIAL · ACTUALIZACIÓN' end,
     'Diferencia autorizada de reincorporación · '||p_period,change,0,change,'connect_reinstatement_update_70000');
   ids:=array_append(ids,entry_id);
 elsif change< -0.009 then
   remaining:=-change;
   for line in select l.id,l.pending from public.fee_ledger_lines l where l.id=any(ids) and l.member_number=m.member_number
     order by l.line_date,l.id for update loop
     exit when remaining<=0.009; take:=least(remaining,greatest(line.pending,0));
     update public.fee_ledger_lines set pending=round(pending-take,2) where id=line.id;
     remaining:=remaining-take;
   end loop;
   if remaining>0.009 then raise exception 'La reducción supera las fuentes comprobadas del mes.' using errcode='40001'; end if;
 end if;
 return ids;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_update_sources"(p_member uuid, p_run uuid, p_period text, p_kind text, p_ids text[], p_before numeric, p_after numeric, p_account text) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reinstatement_valid_family_member(m members, principal text, allow_proposed boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare holder public.members; holder_tier text;
begin
 if m.member_number=principal or m.meta->>'familyPrincipalNumber' is distinct from principal
  or m.tier not in ('grupo_familiar_familiar','grupo_familiar_amet','grupo_familiar_vitalicio','grupo_familiar_fundador') or m.tier is null
  or lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
  or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
  or concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
  or app_private.reinstatement_has_nonsocial_evidence(m)
  or abs(coalesce(m.outstanding_balance,0))>0.009 or abs(public.member_dues_balance(m.id))>0.009
  or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and abs(l.pending)>0.009)
  or exists(select 1 from public.member_dues_periods p where p.member_id=m.id and p.capital_open>0.009) then return false; end if;
 select * into holder from public.members where member_number=principal;
 if not found or coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)<>principal then return false; end if;
 holder_tier:=holder.tier;
 if allow_proposed and app_private.reinstatement_family_member_tier(holder_tier) is null then
  holder_tier:=app_private.reinstatement_category_correction(holder,principal)->>'toTier';
 end if;
 if app_private.reinstatement_family_member_tier(holder_tier) is distinct from m.tier then return false; end if;
 return (select count(distinct t->>'id')=2 from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
  where s.key='member_tiers' and t->>'id' in (m.tier,holder_tier) and t->>'isActive'='true');
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reinstatement_valid_family_member"(m members, principal text, allow_proposed boolean) FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.require_historical_purge_operator()
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or (public.user_has_role('superadmin') or public.user_has_role('accountant')
    or public.current_role() in ('superadmin','accountant')) is not true then
    raise exception 'Solo Contaduría o Superadministración pueden ajustar saldos históricos.' using errcode='42501';
  end if;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."require_historical_purge_operator"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION app_private.reverse_reinstatement_allocation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare pay public.member_payments; alloc record; change jsonb; delta numeric; late_delta numeric;
 journal_id uuid; fiscal_id uuid; parent_id uuid; plan_id uuid; principal public.members;
begin
 if new.kind<>'void' or new.source not like 'void:%' then return new; end if;
 select * into pay from public.member_payments where id::text=substring(new.source from 6) for update;
 if not found or not exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=pay.id) then return new; end if;
 if exists(select 1 from app_private.reinstatement_voids v where v.payment_id=pay.id) then return new; end if;
 if new.member_id<>pay.member_id or new.amount<>pay.amount or lower(coalesce(pay.meta->>'status',''))<>'void'
   or not exists(select 1 from public.member_dues_entries e where e.member_id=pay.member_id
       and e.source='payment:'||pay.id::text and e.amount=-new.amount) then
   raise exception 'La anulación no coincide con el cobro original del plan.'; end if;
 select * into strict principal from public.members where id=pay.member_id for update;
 if exists(select 1 from app_private.reinstatement_allocations a join app_private.reinstatement_debt_items d on d.id=a.item_id
   join app_private.reinstatement_plans p on p.case_id=d.case_id where a.payment_id=pay.id and a.installment_id is null) then
   raise exception 'La entrega inicial forma parte de un plan formal. Revisá el acuerdo antes de anularla.' using errcode='22023'; end if;
 for alloc in select a.*,d.case_id from app_private.reinstatement_allocations a
   join app_private.reinstatement_debt_items d on d.id=a.item_id where a.payment_id=pay.id order by a.item_id for update of a,d loop
   update app_private.reinstatement_debt_items set pending=pending+alloc.amount where id=alloc.item_id;
   for change in select value from jsonb_array_elements(alloc.ledger_changes) loop
     delta:=(change->>'amount')::numeric;
     update public.fee_ledger_lines set pending=pending+delta,collected=collected-delta
       where id=change->>'id' and member_number=principal.member_number and collected>=delta;
     if not found then raise exception 'Cambió el origen del cobro. Conciliá el auxiliar antes de anular.'; end if;
   end loop;
   for change in select value from jsonb_array_elements(alloc.period_changes) loop
     delta:=(change->>'amount')::numeric; late_delta:=(change->>'lateBase')::numeric;
     update public.member_dues_periods set capital_open=capital_open+delta,late_base=coalesce(late_base,0)+late_delta
       where member_id=pay.member_id and due_on=(change->>'dueOn')::date and capital_open+delta<=capital+0.009;
     if not found then raise exception 'Cambió la obligación original. Conciliá el período antes de anular.'; end if;
   end loop;
   if alloc.installment_id is not null then
     update app_private.reinstatement_installments set paid=paid-alloc.amount where id=alloc.installment_id and paid>=alloc.amount
       returning app_private.reinstatement_installments.plan_id into plan_id;
     if not found then raise exception 'La cuota del plan cambió. No se pudo verificar la anulación.'; end if;
     update app_private.reinstatement_plans p set status='active' where p.id=plan_id and p.status='paid'
       and exists(select 1 from public.inactive_reinstatement_agreements a where a.id=p.agreement_id and a.status='cumplido')
       returning agreement_id into parent_id;
     if found then update public.inactive_reinstatement_agreements set status='vigente' where id=parent_id and status='cumplido'; end if;
   end if;
 end loop;
 select id into fiscal_id from public.fiscal_periods where not is_closed and public.club_today() between starts_on and ends_on order by starts_on desc limit 1;
 if fiscal_id is null or not exists(select 1 from public.journal_entries where id=pay.journal_entry_id and status='posted') then
   raise exception 'Falta el asiento original o un ejercicio abierto para anular.'; end if;
 insert into public.journal_entries(fiscal_period_id,entry_date,concept,reference,status,source_module,source_id,created_by)
 values(fiscal_id,public.club_today(),'Anulación de cobro de reincorporación',pay.receipt_number,'draft','reincorporacion_anulacion',pay.id,auth.uid()) returning id into journal_id;
 insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
 select journal_id,account_id,line_order,credit,debit,'Reversión: '||coalesce(memo,'') from public.journal_lines where journal_entry_id=pay.journal_entry_id;
 update public.journal_entries set status='posted',posted_at=now(),posted_by=auth.uid() where id=journal_id;
 insert into app_private.reinstatement_voids(payment_id,dues_entry_id,journal_entry_id) values(pay.id,new.id,journal_id);
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
 values(auth.uid(),'reinstatement_payment_reversed','members',pay.member_id,jsonb_build_object('paymentId',pay.id,'amount',pay.amount,'journalEntryId',journal_id));
 return new;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "app_private"."reverse_reinstatement_allocation"() FROM PUBLIC, "anon", "authenticated", "service_role";

CREATE OR REPLACE FUNCTION public.anular_lugares_fiesta(p_registration uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  reg public.event_registrations;
  original public.journal_entries;
  reversal public.journal_entries;
  why text := btrim(coalesce(p_reason, ''));
  period_id uuid;
  session_id uuid;
  income_id uuid;
  cash_back numeric;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) or coalesce(public.is_cashier_desk(), false) then
    raise exception 'Sin permiso para anular ventas de la fiesta.' using errcode = '42501';
  end if;
  if length(why) not between 5 and 500 then
    raise exception 'Indicá el motivo de la anulación.' using errcode = '22023';
  end if;
  select * into reg from public.event_registrations where id = p_registration for update;
  if not found or reg.zone_id is null then raise exception 'No se encontró la venta.'; end if;
  if reg.status = 'revoked' then return to_jsonb(reg) || jsonb_build_object('alreadyApplied', true); end if;

  if reg.journal_entry_id is not null and reg.amount_paid > 0 then
    select * into strict original from public.journal_entries where id = reg.journal_entry_id;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para registrar la anulación.'; end if;
    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, left('Anulación · ' || original.concept, 240), 'draft', 'eventos', reg.id, actor)
      returning * into reversal;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      select reversal.id, l.account_id, l.line_order, l.credit, l.debit, 'Anulación: ' || why
      from public.journal_lines l where l.journal_entry_id = original.id;
    -- Se devuelve en caja sólo lo que entró en efectivo (en un mixto, esa parte).
    cash_back := case
      when jsonb_typeof(reg.payment_splits) = 'array' and jsonb_array_length(reg.payment_splits) > 0 then
        (select coalesce(sum((t->>'amount')::numeric), 0) from jsonb_array_elements(reg.payment_splits) t
          where t->>'method' = 'efectivo')
      when reg.payment_method = 'efectivo' then reg.amount_paid
      else 0 end;
    if cash_back > 0 then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja para devolver el efectivo.'; end if;
      select l.account_id into income_id from public.journal_lines l
        where l.journal_entry_id = original.id and l.credit > 0 order by l.line_order limit 1;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'expense', cash_back, left('Devolución · ' || original.concept, 240), income_id,
          reg.member_id, actor, reversal.id);
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor where id = reversal.id;
  end if;

  update public.event_registrations
    set status = 'revoked', revoked_at = now(), revoked_by = actor, revoke_reason = why,
        payment_status = case when amount_paid > 0 then 'refunded' else payment_status end,
        reversal_entry_id = reversal.id
    where id = reg.id returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_anulados', 'event_registrations', reg.id,
      jsonb_build_object('reason', why, 'reversal', reversal.id, 'seats', reg.guests_count, 'amount', reg.amount_paid));
  return to_jsonb(reg);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."anular_lugares_fiesta"(p_registration uuid, p_reason text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."anular_lugares_fiesta"(p_registration uuid, p_reason text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."anular_lugares_fiesta"(p_registration uuid, p_reason text) TO "service_role";

-- 020_functions_03.sql
CREATE OR REPLACE FUNCTION public.assert_pos_idempotent_snapshot(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_pay jsonb := coalesce(p_payment, '{}'::jsonb);
  v_meta jsonb := case
    when jsonb_typeof(v_pay->'meta') = 'object' then v_pay->'meta'
    else '{}'::jsonb
  end;
  v_fin jsonb := case when jsonb_typeof(v_meta->'cardFinancing') = 'object'
    then v_meta->'cardFinancing' else '{}'::jsonb end;
  v_req jsonb := coalesce(p_periodos, '{}'::jsonb);
  v_method text := lower(nullif(btrim(coalesce(v_req->>'method', v_pay->>'method', '')), ''));
  v_stored_plan text;
  v_req_plan text;
  v_stored_pct numeric;
  v_req_pct numeric;
  v_stored_fin numeric;
  v_req_fin numeric;
  v_stored_mode text;
  v_req_mode text;
  v_stored_voucher numeric;
  v_req_voucher numeric;
  v_stored_ref text;
  v_req_ref text;
  v_stored_periods jsonb;
  v_req_periods jsonb;
  v_stored_splits jsonb;
  v_req_splits jsonb;
  v_s jsonb;
  v_r jsonb;
  v_i int;
  v_n int;
begin
  if abs(round(coalesce(nullif(v_pay->>'amount', '')::numeric, 0), 2) - round(p_importe, 2)) > 0.01 then
    raise exception 'Conflicto de idempotencia: el importe no coincide con el cobro original.';
  end if;
  if nullif(v_pay->>'member_id', '')::uuid is distinct from p_member_id then
    raise exception 'Conflicto de idempotencia: el socio no coincide con el cobro original.';
  end if;
  if lower(coalesce(v_pay->>'method', '')) is distinct from v_method then
    raise exception 'Conflicto de idempotencia: el medio no coincide con el cobro original.';
  end if;

  -- POS_DISCOUNT_IDEMPOTENCY_V1
  if round(coalesce(nullif(v_meta->>'discount', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'discount', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el descuento no coincide con el cobro original.';
  end if;
  if round(coalesce(nullif(v_meta->>'creditApplied', '')::numeric, 0), 2)
     is distinct from round(coalesce(nullif(v_req->>'creditApplied', '')::numeric, 0), 2) then
    raise exception 'Conflicto de idempotencia: el crédito no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'quota', '') is not null and nullif(v_meta->>'quota', '') is not null
     and abs((v_req->>'quota')::numeric - (v_meta->>'quota')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: el capital no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surcharge', '') is not null and nullif(v_meta->>'surcharge', '') is not null
     and abs((v_req->>'surcharge')::numeric - (v_meta->>'surcharge')::numeric) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'financingBase', '') is not null
     and coalesce(nullif(v_fin->>'financingBase', ''), nullif(v_meta->>'financingBase', '')) is not null
     and abs((v_req->>'financingBase')::numeric -
       coalesce(nullif(v_fin->>'financingBase', '')::numeric, nullif(v_meta->>'financingBase', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la base financiable no coincide con el cobro original.';
  end if;
  if nullif(v_req->>'surchargeAmount', '') is not null
     and coalesce(nullif(v_fin->>'surchargeAmount', ''), nullif(v_meta->>'surchargeAmount', '')) is not null
     and abs((v_req->>'surchargeAmount')::numeric -
       coalesce(nullif(v_fin->>'surchargeAmount', '')::numeric, nullif(v_meta->>'surchargeAmount', '')::numeric)) > 0.01 then
    raise exception 'Conflicto de idempotencia: la mora del cupón no coincide con el cobro original.';
  end if;

  -- B18: dueOns (cobroPeriods) ≡ periodDueOns persistidos.
  v_stored_periods := public.pos_normalize_due_ons(v_meta);
  v_req_periods := public.pos_normalize_due_ons(v_req);
  if v_stored_periods is distinct from v_req_periods then
    raise exception 'Conflicto de idempotencia: los períodos no coinciden con el cobro original.';
  end if;

  if v_method in ('tarjeta', 'pos') then
    v_stored_plan := lower(coalesce(
      nullif(v_meta->>'paymentPlanId', ''),
      nullif(v_fin->>'planId', ''),
      nullif(v_meta->'paymentPlanSnapshot'->>'id', ''),
      ''
    ));
    v_req_plan := lower(coalesce(nullif(v_req->>'paymentPlanId', ''), ''));
    if v_req_plan is distinct from v_stored_plan then
      raise exception 'Conflicto de idempotencia: el plan POS no coincide con el cobro original.';
    end if;

    v_stored_pct := coalesce(
      nullif(v_fin->>'percent', '')::numeric,
      nullif(v_fin->>'appliedPercent', '')::numeric,
      nullif(v_meta->'paymentPlanSnapshot'->>'financingPercent', '')::numeric
    );
    v_req_pct := coalesce(
      nullif(v_req->>'financingPercent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'percent', '')::numeric,
      nullif(v_req->'cardFinancing'->>'appliedPercent', '')::numeric
    );
    -- Si el cliente omite el %, igual exige igualdad con lo persistido cuando hay tasa guardada:
    -- un reintento que cambie el interés vía otro canal se detecta por plan/importe financiero.
    if v_req_pct is not null and v_stored_pct is not null
       and abs(v_req_pct - v_stored_pct) > 0.0001 then
      raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
    end if;
    if v_req_pct is null and v_stored_pct is not null
       and nullif(v_req->>'paymentPlanId', '') is not null then
      -- Reintento sin cardFinancing pero con financingPercent omitido: contrastar plan snapshot.
      if abs(coalesce(nullif(v_req->>'financingPercent', '')::numeric, v_stored_pct) - v_stored_pct) > 0.0001 then
        raise exception 'Conflicto de idempotencia: el interés POS no coincide con el cobro original.';
      end if;
    end if;

    v_stored_fin := coalesce(nullif(v_fin->>'financingAmount', '')::numeric, -1);
    v_req_fin := coalesce(
      nullif(v_req->'cardFinancing'->>'financingAmount', '')::numeric,
      nullif(v_req->>'financingFixed', '')::numeric
    );
    if v_req_fin is not null and v_stored_fin >= 0
       and abs(v_req_fin - v_stored_fin) > 0.01 then
      raise exception 'Conflicto de idempotencia: la financiación no coincide con el cobro original.';
    end if;

    v_stored_mode := coalesce(nullif(v_fin->>'mode', ''), nullif(v_meta->'paymentPlanSnapshot'->>'financingMode', ''), '');
    v_req_mode := coalesce(
      nullif(v_req->'cardFinancing'->>'mode', ''),
      nullif(v_req->>'financingMode', ''),
      v_stored_mode
    );
    if v_stored_mode <> '' and v_req_mode is distinct from v_stored_mode then
      raise exception 'Conflicto de idempotencia: la modalidad POS no coincide con el cobro original.';
    end if;

    v_stored_voucher := coalesce(
      nullif(v_meta->>'voucherAmount', '')::numeric,
      nullif(v_fin->>'voucherTotal', '')::numeric,
      nullif(v_fin->>'receiptVoucher', '')::numeric
    );
    v_req_voucher := coalesce(
      nullif(v_req->>'voucherAmount', '')::numeric,
      nullif(v_req->'receiptParse'->>'amount', '')::numeric,
      nullif(v_req->'cardFinancing'->>'voucherTotal', '')::numeric
    );
    if v_req_voucher is not null and v_stored_voucher is not null
       and abs(v_req_voucher - v_stored_voucher) > 0.01 then
      raise exception 'Conflicto de idempotencia: el cupón no coincide con el cobro original.';
    end if;

    v_stored_ref := lower(coalesce(
      nullif(btrim(coalesce(v_fin->>'authReference', '')), ''),
      nullif(btrim(coalesce(v_meta->'receiptParse'->>'reference', '')), ''),
      ''
    ));
    v_req_ref := lower(coalesce(
      nullif(btrim(coalesce(v_req->'receiptParse'->>'reference', '')), ''),
      nullif(btrim(coalesce(v_req->>'authReference', '')), ''),
      ''
    ));
    if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
      raise exception 'Conflicto de idempotencia: la referencia del comprobante no coincide.';
    end if;
  end if;

  if v_method = 'mixto' then
    v_stored_splits := case
      when jsonb_typeof(v_meta->'paymentSplits') = 'array' then v_meta->'paymentSplits'
      else '[]'::jsonb
    end;
    v_req_splits := case
      when jsonb_typeof(v_req->'paymentSplits') = 'array' then v_req->'paymentSplits'
      else '[]'::jsonb
    end;
    if jsonb_array_length(v_stored_splits) is distinct from jsonb_array_length(v_req_splits) then
      raise exception 'Conflicto de idempotencia: los tramos del mixto no coinciden.';
    end if;
    v_n := coalesce(jsonb_array_length(v_stored_splits), 0);
    for v_i in 0 .. greatest(v_n - 1, 0) loop
      exit when v_n = 0;
      v_s := v_stored_splits->v_i;
      v_r := v_req_splits->v_i;
      if lower(coalesce(v_s->>'method', '')) is distinct from lower(coalesce(v_r->>'method', '')) then
        raise exception 'Conflicto de idempotencia: el medio del tramo % no coincide.', v_i + 1;
      end if;
      if abs(coalesce(nullif(v_s->>'amount', '')::numeric, 0)
            - coalesce(nullif(v_r->>'amount', '')::numeric, 0)) > 0.01 then
        raise exception 'Conflicto de idempotencia: el importe del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'capitalAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'capitalAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'capitalAmount')::numeric - (v_r->>'capitalAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if coalesce(nullif(v_s->>'surchargeAmount', '')::numeric, -1) >= 0
         and coalesce(nullif(v_r->>'surchargeAmount', '')::numeric, -1) >= 0
         and abs((v_s->>'surchargeAmount')::numeric - (v_r->>'surchargeAmount')::numeric) > 0.01 then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      -- Si el original tiene capital/mora y el reintento los omite → conflicto.
      if (nullif(v_s->>'capitalAmount', '') is not null or nullif(v_s->>'surchargeAmount', '') is not null)
         and (nullif(v_r->>'capitalAmount', '') is null and nullif(v_r->>'surchargeAmount', '') is null) then
        raise exception 'Conflicto de idempotencia: la distribución capital/mora del tramo % no coincide.', v_i + 1;
      end if;
      if lower(coalesce(v_s->>'method', '')) in ('tarjeta', 'pos') then
        if lower(coalesce(nullif(v_s->>'paymentPlanId', ''), nullif(v_s->'cardFinancing'->>'planId', ''), ''))
           is distinct from
           lower(coalesce(nullif(v_r->>'paymentPlanId', ''), nullif(v_r->'cardFinancing'->>'planId', ''), ''))
        then
          raise exception 'Conflicto de idempotencia: el plan POS del tramo % no coincide.', v_i + 1;
        end if;
        if coalesce(nullif(v_s->'cardFinancing'->>'mode', ''), '') <> ''
           and coalesce(nullif(v_r->'cardFinancing'->>'mode', ''), v_s->'cardFinancing'->>'mode')
             is distinct from (v_s->'cardFinancing'->>'mode') then
          raise exception 'Conflicto de idempotencia: la modalidad del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_pct := coalesce(
          nullif(v_s->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_s->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        v_req_pct := coalesce(
          nullif(v_r->>'financingPercent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'percent', '')::numeric,
          nullif(v_r->'cardFinancing'->>'appliedPercent', '')::numeric
        );
        if v_req_pct is not null and v_stored_pct is not null
           and abs(v_req_pct - v_stored_pct) > 0.0001 then
          raise exception 'Conflicto de idempotencia: el interés del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_fin := coalesce(nullif(v_s->'cardFinancing'->>'financingAmount', '')::numeric, -1);
        v_req_fin := nullif(v_r->'cardFinancing'->>'financingAmount', '')::numeric;
        if v_req_fin is not null and v_stored_fin >= 0
           and abs(v_req_fin - v_stored_fin) > 0.01 then
          raise exception 'Conflicto de idempotencia: la financiación del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_voucher := coalesce(
          nullif(v_s->>'voucherAmount', '')::numeric,
          nullif(v_s->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        v_req_voucher := coalesce(
          nullif(v_r->>'voucherAmount', '')::numeric,
          nullif(v_r->'receiptParse'->>'amount', '')::numeric,
          nullif(v_r->'cardFinancing'->>'voucherTotal', '')::numeric
        );
        if v_req_voucher is not null and v_stored_voucher is not null
           and abs(v_req_voucher - v_stored_voucher) > 0.01 then
          raise exception 'Conflicto de idempotencia: el cupón del tramo % no coincide.', v_i + 1;
        end if;
        v_stored_ref := lower(coalesce(
          nullif(btrim(coalesce(v_s->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_s->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        v_req_ref := lower(coalesce(
          nullif(btrim(coalesce(v_r->'receiptParse'->>'reference', '')), ''),
          nullif(btrim(coalesce(v_r->'cardFinancing'->>'authReference', '')), ''),
          ''
        ));
        if v_req_ref <> '' and v_stored_ref <> '' and v_req_ref is distinct from v_stored_ref then
          raise exception 'Conflicto de idempotencia: la referencia del tramo % no coincide.', v_i + 1;
        end if;
      end if;
    end loop;
  end if;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."assert_pos_idempotent_snapshot"(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."assert_pos_idempotent_snapshot"(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."assert_pos_idempotent_snapshot"(p_payment jsonb, p_importe numeric, p_member_id uuid, p_periodos jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.assert_social_recovery_checkout(p_member_id uuid, p_items jsonb, p_subscription boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members;
  item jsonb;
  d date;
begin

  -- reinstatement_checkout_guard_v1
  if not coalesce(p_subscription,false) then
    perform app_private.assert_reinstatement_collection(p_member_id,p_items);
  end if;
  if coalesce(auth.role(),'') <> 'service_role' then raise insufficient_privilege; end if;
  select * into strict m from public.members where id=p_member_id;
  if not app_private.social_recovery_tracked(m.meta) then return; end if;
  if p_subscription and app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
    raise exception 'La cuota social todavía está en recuperación.';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)=0 then
    if app_private.social_recovery_period_blocked(m.meta,public.club_today()) then
      raise exception 'Seleccioná obligaciones sociales registradas, no un nuevo adelanto.';
    end if;
    return;
  end if;
  for item in select value from jsonb_array_elements(p_items) loop
    if coalesce(item->>'scope','cuota_social') <> 'cuota_social' then continue; end if;
    d := (item->>'dueOn')::date;
    if app_private.social_recovery_period_blocked(m.meta,d)
      and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=d and g.capital>0.009) then
      raise exception 'El período seleccionado no está habilitado para nueva cuota social.';
    end if;
  end loop;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."assert_social_recovery_checkout"(p_member_id uuid, p_items jsonb, p_subscription boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."assert_social_recovery_checkout"(p_member_id uuid, p_items jsonb, p_subscription boolean) TO "service_role";

CREATE OR REPLACE FUNCTION public.authorize_pos_card_financing(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_plans jsonb;
  v_plan jsonb;
  v_plan_id text;
  v_base numeric;
  v_surcharge numeric;
  v_installments int;
  v_mode text;
  v_percent numeric;
  v_fixed numeric;
  v_financing numeric := 0;
  v_voucher numeric;
  v_receipt numeric;
  v_allow_override boolean;
  v_client jsonb;
  v_day date;
  v_valid_from date;
  v_valid_to date;
  v_active boolean;
  v_applied_percent numeric := null;
  v_applied_fixed numeric := null;
  v_declared numeric;
  v_parsed numeric;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para autorizar financiación POS.';
  end if;

  v_plans := public.payment_plans_catalog();
  v_plan_id := nullif(btrim(coalesce(p_payload->>'paymentPlanId', p_payload->>'planId', '')), '');
  if v_plan_id is null then
    raise exception 'Falta el plan POS autorizado.';
  end if;

  select value into v_plan
  from jsonb_array_elements(v_plans) as t(value)
  where lower(coalesce(value->>'id', '')) = lower(v_plan_id)
  limit 1;

  if v_plan is null then
    raise exception 'Plan POS «%» inexistente o no cargado en el catálogo.', v_plan_id;
  end if;

  v_active := coalesce((v_plan->>'active')::boolean, true);
  v_day := coalesce(nullif(left(coalesce(p_payload->>'dayISO', ''), 10), '')::date, public.club_today());
  begin
    v_valid_from := nullif(left(coalesce(v_plan->>'validFrom', ''), 10), '')::date;
    v_valid_to := nullif(left(coalesce(v_plan->>'validTo', ''), 10), '')::date;
  exception when others then
    v_valid_from := null;
    v_valid_to := null;
  end;
  if v_active is distinct from true
     or (v_valid_from is not null and v_day < v_valid_from)
     or (v_valid_to is not null and v_day > v_valid_to) then
    raise exception 'El plan POS «%» no está vigente.', coalesce(v_plan->>'label', v_plan_id);
  end if;

  v_base := round(coalesce(nullif(p_payload->>'financingBase', '')::numeric,
                           nullif(p_payload->>'socialAmount', '')::numeric, 0), 2);
  v_surcharge := round(coalesce(nullif(p_payload->>'surchargeAmount', '')::numeric, 0), 2);
  if v_base < 0 or v_surcharge < 0 then
    raise exception 'Base o mora inválidas para financiación POS.';
  end if;

  v_installments := greatest(1, coalesce(nullif(v_plan->>'installments', '')::int, 1));
  v_mode := case
    when coalesce(v_plan->>'financingMode', '') = 'club_keeps' then 'club_keeps'
    else 'issuer_keeps'
  end;
  v_allow_override := coalesce((v_plan->>'allowOperatorOverride')::boolean, false);

  v_client := case when jsonb_typeof(p_payload->'clientCardFinancing') = 'object'
    then p_payload->'clientCardFinancing' else null end;
  if v_client is not null
     and nullif(v_client->>'mode', '') is not null
     and v_client->>'mode' is distinct from v_mode then
    raise exception 'La modalidad de financiación del plan no puede cambiarse desde caja.';
  end if;

  if v_installments <= 1 then
    v_financing := 0;
  else
    if v_allow_override
       and nullif(p_payload->>'fixedAmount', '') is not null then
      v_fixed := round((p_payload->>'fixedAmount')::numeric, 2);
      if v_fixed < 0 then raise exception 'El importe fijo de financiación no puede ser negativo.'; end if;
      v_applied_fixed := v_fixed;
      v_financing := v_fixed;
    elsif v_allow_override
          and nullif(p_payload->>'percent', '') is not null then
      v_percent := round((p_payload->>'percent')::numeric, 2);
      if v_percent < 0 then raise exception 'El porcentaje de financiación no puede ser negativo.'; end if;
      if v_percent > 100 then raise exception 'El porcentaje de financiación no puede superar 100 %%.'; end if;
      v_applied_percent := v_percent;
      v_financing := round(v_base * v_percent / 100.0, 2);
    elsif nullif(v_plan->>'financingFixed', '') is not null then
      v_applied_fixed := round((v_plan->>'financingFixed')::numeric, 2);
      v_financing := greatest(0, v_applied_fixed);
    elsif nullif(v_plan->>'financingPercent', '') is not null then
      v_applied_percent := round((v_plan->>'financingPercent')::numeric, 2);
      v_financing := round(v_base * v_applied_percent / 100.0, 2);
    else
      v_financing := 0;
    end if;
  end if;

  v_voucher := round(v_base + v_financing + v_surcharge, 2);

  v_declared := nullif(p_payload->>'receiptVoucher', '')::numeric;
  if v_declared is null then
    v_declared := nullif(p_payload->>'voucherAmount', '')::numeric;
  end if;
  v_parsed := nullif(p_payload->'receiptParse'->>'amount', '')::numeric;

  if v_declared is not null and v_parsed is not null
     and abs(v_declared - v_parsed) > 0.01 then
    raise exception
      'El cupón declarado (%) no coincide con el monto del comprobante (%).',
      to_char(v_declared, 'FM999999990.00'),
      to_char(v_parsed, 'FM999999990.00');
  end if;
  if v_declared is not null and abs(v_declared - v_voucher) > 0.01 then
    raise exception
      'El cupón declarado (%) no coincide con el total calculado del plan (%). Resolvé la diferencia antes de acreditar.',
      to_char(v_declared, 'FM999999990.00'),
      to_char(v_voucher, 'FM999999990.00');
  end if;
  if v_parsed is not null and abs(v_parsed - v_voucher) > 0.01 then
    raise exception
      'El cupón del comprobante (%) no coincide con el total calculado del plan (%). Resolvé la diferencia antes de acreditar.',
      to_char(v_parsed, 'FM999999990.00'),
      to_char(v_voucher, 'FM999999990.00');
  end if;
  v_receipt := coalesce(v_parsed, v_declared);

  if v_client is not null then
    if abs(coalesce(nullif(v_client->>'financingAmount', '')::numeric, -1) - v_financing) > 0.01
       or abs(coalesce(nullif(v_client->>'voucherTotal', '')::numeric, -1) - v_voucher) > 0.01 then
      raise exception 'Los importes de financiación enviados no coinciden con el plan autorizado.';
    end if;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'mode', v_mode,
    'percent', v_applied_percent,
    'fixedAmount', v_applied_fixed,
    'baseAmount', v_base,
    'financingBase', v_base,
    'surchargeAmount', v_surcharge,
    'financingAmount', v_financing,
    'voucherTotal', v_voucher,
    'installments', v_installments,
    'planId', v_plan->>'id',
    'planLabel', v_plan->>'label',
    'cardBrand', v_plan->>'cardBrand',
    'acquirer', coalesce(v_plan->>'acquirer', v_plan->>'cardBrand'),
    'authReference', nullif(btrim(coalesce(
      p_payload->>'authReference',
      p_payload->'receiptParse'->>'reference',
      ''
    )), ''),
    'receiptVoucher', v_receipt,
    'voucherRoundingAdjustment', round(coalesce(v_receipt, v_voucher) - v_voucher, 2),
    'authorizedByServer', true,
    'authorizedAt', to_jsonb(now()),
    'paymentPlanSnapshot', jsonb_build_object(
      'id', v_plan->>'id',
      'label', v_plan->>'label',
      'cardBrand', v_plan->>'cardBrand',
      'installments', v_installments,
      'acquirer', coalesce(v_plan->>'acquirer', v_plan->>'cardBrand'),
      'financingMode', v_mode,
      'financingPercent', v_applied_percent,
      'financingFixed', v_applied_fixed
    )
  ));
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."authorize_pos_card_financing"(p_payload jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."authorize_pos_card_financing"(p_payload jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."authorize_pos_card_financing"(p_payload jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.cobrar_cuota_plan_reincorporacion(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.members; plan app_private.reinstatement_plans; installment app_private.reinstatement_installments;
 prior app_private.reinstatement_requests; request_key text:=p_payload->>'requestId'; payment_amount numeric; pending numeric;
 payment_result jsonb; result jsonb;
begin
 if auth.uid() is null or not coalesce(public.has_capability('payments.collect') or public.has_capability('members.write'),false) then
   raise exception 'Sin permiso para cobrar este plan.' using errcode='42501'; end if;
 if coalesce(request_key,'') !~ '^[A-Za-z0-9._:-]{8,80}$' then raise exception 'Solicitud inválida.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('reincorporacion:'||request_key,0));
 select * into prior from app_private.reinstatement_requests where request_id=request_key;
 if found then
   if prior.operation<>'installment' or prior.payload is distinct from p_payload or prior.actor_id<>auth.uid() then
     raise exception 'La solicitud ya se usó con otros datos.' using errcode='23505'; end if;
   return prior.result||jsonb_build_object('alreadyApplied',true);
 end if;
 select * into strict m from public.members where id=(p_payload->>'memberId')::uuid for update;
 select * into plan from app_private.reinstatement_plans where id=(p_payload->>'planId')::uuid and member_id=m.id for update;
 if not found or plan.status<>'active' or not exists(select 1 from public.inactive_reinstatement_agreements a
     where a.id=plan.agreement_id and a.status in ('aprobado','vigente')) then
   raise exception 'No hay un plan vigente en esta ficha.' using errcode='22023'; end if;
 if not public.member_is_operational(m,public.club_today()) then
   raise exception 'La ficha tiene otra baja posterior. Debe revisarse antes de cobrar el plan.' using errcode='22023'; end if;
 select * into installment from app_private.reinstatement_installments where id=(p_payload->>'installmentId')::uuid and plan_id=plan.id for update;
 if not found then raise exception 'Esa cuota no pertenece al plan.' using errcode='22023'; end if;
 pending:=round(installment.amount-installment.paid,2);
 if pending is distinct from app_private.reinstatement_money(p_payload->'expectedPending','saldo de la cuota') then
   raise exception 'La cuota cambió. Volvé a consultar el plan.' using errcode='40001'; end if;
 payment_amount:=app_private.reinstatement_money(p_payload->'payment'->'amount','pago');
 if payment_amount<=0 or payment_amount>pending then raise exception 'El importe supera el pendiente de esta cuota.' using errcode='22023'; end if;
 if public.member_dues_balance(m.id)<(select sum(amount-paid) from app_private.reinstatement_installments where plan_id=plan.id)-0.009 then
   raise exception 'La deuda fue modificada por otro circuito. Requiere conciliar el plan antes de cobrar.' using errcode='40001'; end if;
 payment_result:=app_private.post_reinstatement_payment(m.id,p_payload->'payment',request_key,plan.case_id,installment.id);
 update app_private.reinstatement_installments set paid=round(paid+payment_amount,2) where id=installment.id;
 if not exists(select 1 from app_private.reinstatement_installments where plan_id=plan.id and paid<amount) then
   update app_private.reinstatement_plans set status='paid' where id=plan.id;
   update public.inactive_reinstatement_agreements set status='cumplido' where id=plan.agreement_id;
 end if;
 result:=jsonb_build_object('alreadyApplied',false,'memberId',m.id,'payment',payment_result,
   'plan',app_private.reinstatement_plan_json(m.id),'balanceAfter',public.member_dues_balance(m.id));
 insert into app_private.reinstatement_requests(request_id,member_id,operation,payload,result,actor_id)
   values(request_key,m.id,'installment',p_payload,result,auth.uid());
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   values(auth.uid(),'reinstatement_installment_payment','members',m.id,result||jsonb_build_object('requestId',request_key,'installmentId',installment.id));
 return result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."cobrar_cuota_plan_reincorporacion"(p_payload jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cobrar_cuota_plan_reincorporacion"(p_payload jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."cobrar_cuota_plan_reincorporacion"(p_payload jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.cobro_apply_social_advance(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_cap numeric;
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin
  if p_member_id is null or p_payment_id is null or v_cash <= 0.009 then
    return v_cash;
  end if;

  for v_item in
    select value
    from jsonb_array_elements(v_schedule)
    order by left(coalesce(value->>'dueOn', ''), 10)
  loop
    exit when v_cash <= 0.009;
    v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
    if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
      continue;
    end if;
    if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
      continue;
    end if;
    v_due := v_due_text::date;
    if date_trunc('month', v_due) <= date_trunc('month', coalesce(p_paid, current_date)) then
      continue;
    end if;
    -- recovery_advance_v1: no crear períodos; conservar efectivo restante para el circuito existente.
    if exists(select 1 from public.members m where m.id=p_member_id
      and app_private.social_recovery_period_blocked(m.meta,v_due)) then
      continue;
    end if;
    v_cap := round((v_item->>'capital')::numeric, 2);
    if v_cap <= 0.009 or v_cash + 0.01 < v_cap then
      continue;
    end if;
    if exists (
      select 1
      from public.member_dues_periods
      where member_id = p_member_id
        and due_on = v_due
        and capital_open > 0.009
    ) then
      continue;
    end if;
    if app_private.caja_prior_due_payment_evidence(p_member_id,v_due,p_payment_id) then
      continue;
    end if;

    insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
    values (p_member_id, v_due, v_cap, 0, 0)
    on conflict (member_id, due_on) do update
      set capital = excluded.capital,
          capital_open = 0,
          late_base = 0
      where public.member_dues_periods.capital_open <= 0;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id, p_member_id, v_due, v_cap, 0, 0, 0, 0, 'payment'
    );

    update public.members
    set meta = jsonb_set(
      coalesce(meta, '{}'::jsonb),
      '{prepaidSocialDueOns}',
      (
        select coalesce(jsonb_agg(to_jsonb(d) order by d), '[]'::jsonb)
        from (
          select distinct left(value, 10) as d
          from jsonb_array_elements_text(coalesce(meta->'prepaidSocialDueOns', '[]'::jsonb))
          where left(value, 10) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
          union
          select v_due_text
        ) q
      ),
      true
    )
    where id = p_member_id;

    v_cash := round(v_cash - v_cap, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_cash;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."cobro_apply_social_advance"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cobro_apply_social_advance"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."cobro_apply_social_advance"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."cobro_apply_social_advance"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date) TO "service_role";

CREATE OR REPLACE FUNCTION public.cobro_assert_due_ons_collectable(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb DEFAULT '{}'::jsonb, p_importe numeric DEFAULT NULL::numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_item jsonb;
  v_due date;
  v_due_text text;
  v_open numeric;
  v_uncovered numeric;
  v_sched_cap numeric;
  v_clear_budget jsonb := '{}'::jsonb;
  v_unc jsonb;
  v_meta jsonb;
  v_has_open_row boolean;
  v_other_open int;
  v_sum_uncovered numeric := 0;
  v_sum_sched numeric := 0;
  v_sum_advance numeric := 0;
  v_adelanto boolean := false;
  v_clear_covers boolean;
  v_effective jsonb := '[]'::jsonb;
  v_seen text[] := '{}';
  v_imputed numeric;
  v_allow_unallocated boolean := false;
  v_uncovered_open int := 0;
begin

  -- reinstatement_collection_guard_v1
  if coalesce(p_periodos->>'chargeScope','cuota_social') <> 'abono_tenis' then
    perform app_private.assert_reinstatement_collection(p_member_id,p_due_ons);
  end if;
  if p_member_id is null then
    return;
  end if;

  -- Nunca confiar en concept/concepto/chargeScope del cliente para saltear controles.
  -- Solo modos explícitos de servidor (método / paymentMode / kind) habilitan cobro
  -- sin períodos cuando no hay deuda exigible abierta.
  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  v_allow_unallocated :=
    lower(coalesce(p_periodos->>'method', p_periodos->>'medio', '')) in ('a_cuenta', 'on_account')
    or lower(coalesce(p_periodos->>'paymentMode', '')) in (
      'a_cuenta', 'on_account', 'unallocated', 'unallocated_credit'
    )
    or lower(coalesce(p_periodos->>'kind', '')) in (
      'pago_a_cuenta', 'a_cuenta', 'on_account'
    );

  select coalesce(meta, '{}'::jsonb) into v_meta
  from public.members
  where id = p_member_id;

  -- Períodos efectivos: dueOns → schedule → filas abiertas con capital_open > 0.
  if jsonb_typeof(p_due_ons) = 'array' and jsonb_array_length(p_due_ons) > 0 then
    v_effective := p_due_ons;
  elsif jsonb_typeof(coalesce(p_periodos->'schedule', 'null'::jsonb)) = 'array'
        and jsonb_array_length(p_periodos->'schedule') > 0 then
    select coalesce(jsonb_agg(to_jsonb(left(coalesce(s.value->>'dueOn', ''), 10))), '[]'::jsonb)
      into v_effective
    from jsonb_array_elements(p_periodos->'schedule') s
    where length(left(coalesce(s.value->>'dueOn', ''), 10)) = 10;
  else
    select coalesce(
      jsonb_agg(to_jsonb(to_char(dp.due_on, 'YYYY-MM-DD')) order by dp.due_on),
      '[]'::jsonb
    )
      into v_effective
    from public.member_dues_periods dp
    where dp.member_id = p_member_id
      and coalesce(dp.capital_open, 0) > 0.01
      and dp.due_on > date '1900-01-10';
  end if;

  if jsonb_typeof(v_effective) is distinct from 'array'
     or jsonb_array_length(v_effective) = 0 then
    if v_adelanto then
      raise exception
        'Anticipo ambiguo: indique dueOns o schedule del período a adelantar.';
    end if;

    if round(coalesce(p_importe, 0), 2) > 0.01 then
      if not v_allow_unallocated then
        raise exception
          'Cobro ambiguo: indique dueOns o schedule. El concepto no autoriza omitir períodos.';
      end if;
      -- Pago a cuenta sin períodos: solo si no hay capital exigible abierto.
      select count(*)::int
        into v_uncovered_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and coalesce(dp.capital_open, 0) > 0.01
        and dp.due_on > date '1900-01-10'
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;
      if coalesce(v_uncovered_open, 0) > 0 then
        raise exception
          'Hay deuda exigible abierta; indique dueOns o schedule para imputar el cobro.';
      end if;
    end if;
    return;
  end if;

  for v_item in select value from jsonb_array_elements(v_effective)
  loop
    begin
      v_due_text := left(coalesce(
        v_item->>'dueOn',
        v_item->>'date',
        trim(both '"' from v_item::text)
      ), 10);
      v_due := v_due_text::date;
    exception when others then
      raise exception 'Período de cobro inválido.';
    end;

    if v_due <= date '1900-01-10' then
      continue;
    end if;
    if v_due_text = any (v_seen) then
      continue;
    end if;
    v_seen := array_append(v_seen, v_due_text);

    select coalesce(capital_open, 0)
      into v_open
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on = v_due;
    v_has_open_row := found;
    v_open := round(coalesce(v_open, 0), 2);
    -- recovery_collection_v1: permite deuda registrada; no un mes nuevo durante recuperación.
    if app_private.social_recovery_period_blocked(v_meta,v_due) and v_open <= 0.009
      and not exists(select 1 from public.members m cross join lateral app_private.gate_social_periods(m) g
        where m.id=p_member_id and g.due_on=v_due and g.capital>0.009) then
      raise exception 'Ese período no está habilitado para generar cuota social. Seleccioná deuda existente o pago a cuenta.';
    end if;

    -- Totalmente saldado (evidencia + sin remanente): rechazar.
    if v_open > 0.009
       and lower(coalesce(p_periodos->>'chargeScope','social')) not in ('abono_tenis','tenis','addon')
       and public.member_social_month_fully_covered(p_member_id,to_char(v_due,'YYYY-MM')) then
      raise exception 'La cuota social de ese mes ya está cubierta.';
    end if;
    if public.cobro_due_already_paid(p_member_id, v_due) then
      raise exception
        'Ese período ya está pago y no se puede volver a cobrar.';
    end if;
    perform public.cobro_reject_settled_tennis(
      p_member_id,
      v_due,
      coalesce((
        select round(coalesce(sum(coalesce(nullif(s.value->>'capital', '')::numeric, 0)), 0), 2)
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0),
      p_importe
    );

    -- Clear admin que cubre el due aunque no haya fila abierta.
    select exists (
      select 1
      from public.cobro_admin_clear_rows(v_meta) c
      where public.cobro_clear_covers_due(v_due, c.due_on, c.through_due, c.period_due_ons)
    ) into v_clear_covers;

    if v_has_open_row then
      if v_open <= 0.01 then
        raise exception
          'Ese período ya está pago o cerrado y no se puede volver a cobrar.';
      end if;

      v_unc := public.cobro_due_uncovered_capital(p_member_id, v_due, v_clear_budget);
      v_uncovered := round(coalesce((v_unc->>'uncovered')::numeric, 0), 2);
      v_clear_budget := coalesce(v_unc->'budget', v_clear_budget);
      -- CAJA_CREDITO_TARIFA_V1: un mes completo documentado puede cotizar a
      -- tarifa actual. Los clears, meses pagados y parciales siguen protegidos.
      declare quote jsonb;
      begin
        quote:=app_private.caja_social_period_quote(p_member_id,v_due);
        if coalesce((quote->>'repriced')::boolean,false) and v_uncovered=v_open then
          v_uncovered:=(quote->>'capital')::numeric+coalesce((quote->>'tennisCapitalOpen')::numeric,0);
        end if;
      end;

      if v_uncovered <= 0.01 then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;

      -- Capital ya imputado: el schedule no puede pedir más que remanente (ni la cuota entera).
      select round(coalesce(sum(coalesce(i.capital, 0)), 0), 2)
        into v_imputed
      from public.dues_imputations i
      join public.member_payments p on p.id = i.payment_id
      where i.member_id = p_member_id
        and i.due_on = v_due
        and i.voided_at is null
        and coalesce(p.meta->>'status', 'paid') not in ('void', 'cancelled');

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);

      if v_sched_cap > v_uncovered + 0.01 then
        raise exception
          'El capital pedido (%) supera el exigible (%) del período.',
          v_sched_cap, v_uncovered;
      end if;
      -- Defensa extra: si piden capital >= (open + ya imputado) = cuota completa tras parcial → no.
      if v_imputed > 0.01
         and v_sched_cap > 0.01
         and v_sched_cap > v_open + 0.01 then
        raise exception
          'El capital pedido (%) supera el remanente abierto (%) del período.',
          v_sched_cap, v_open;
      end if;

      v_sum_uncovered := round(v_sum_uncovered + v_uncovered, 2);
      if v_sched_cap > 0.01 then
        v_sum_sched := round(v_sum_sched + v_sched_cap, 2);
      else
        v_sum_sched := round(v_sum_sched + v_uncovered, 2);
      end if;
    else
      -- Sin fila abierta: solo adelanto de mes nuevo (no clear, no pago, no sustituir).
      if v_clear_covers then
        raise exception
          'Ese período está autorizado en cero operativo y no se puede cobrar.';
      end if;
      if public.member_social_month_fully_covered(p_member_id, to_char(v_due, 'YYYY-MM')) then
        raise exception
          'Ese período ya está pago y no se puede volver a cobrar.';
      end if;

      select count(*)::int
        into v_other_open
      from public.member_dues_periods dp
      where dp.member_id = p_member_id
        and dp.capital_open > 0.01
        and dp.due_on > date '1900-01-10'
        and dp.due_on is distinct from v_due
        and coalesce((
          public.cobro_due_uncovered_capital(p_member_id, dp.due_on, '{}'::jsonb)
            ->>'uncovered'
        )::numeric, 0) > 0.01;

      v_sched_cap := round(coalesce((
        select sum(round(coalesce(nullif(s.value->>'capital', '')::numeric, 0), 2))
        from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb)) s
        where left(coalesce(s.value->>'dueOn', ''), 10) = v_due_text
      ), 0), 2);
      if date_trunc('month', v_due) > date_trunc('month', (timezone('America/Argentina/San_Juan', now()))::date) then
        if v_sched_cap <= 0.01 then
          raise exception 'Adelanto de cuota social: indique el capital del mes.';
        end if;
        v_sum_advance := round(v_sum_advance + v_sched_cap, 2);
      elsif exists (
        select 1
        from public.member_dues_periods dp
        where dp.member_id = p_member_id
          and dp.capital_open > 0.01
          and dp.due_on > date '1900-01-10'
          and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
      ) then
        if not exists (
          select 1
          from unnest(v_seen) s
          where left(s, 7) = to_char(v_due, 'YYYY-MM')
            and s is distinct from v_due_text
        ) then
          v_sum_uncovered := round(v_sum_uncovered + coalesce((
            select sum(round(dp.capital_open, 2))
            from public.member_dues_periods dp
            where dp.member_id = p_member_id
              and dp.capital_open > 0.01
              and date_trunc('month', dp.due_on) = date_trunc('month', v_due)
          ), 0), 2);
        end if;
      elsif coalesce(v_other_open, 0) > 0 and not v_adelanto then
        raise exception
          'Ese período no es cobrable en este momento. No se sustituye por otro mes.';
      elsif coalesce(v_other_open, 0) > 0 and v_adelanto then
        raise exception
          'Hay deuda exigible abierta; no se registra adelanto de otro período.';
      end if;
    end if;
  end loop;

  perform public.cobro_reject_frozen_manipulation(p_member_id, v_seen, p_periodos, p_importe);
  -- Tope de importe: no cobrar más que el capital exigible (+10 % mora máx.).
  if (v_sum_uncovered > 0.01 or v_sum_advance > 0.01) and p_importe is not null then
    declare
      v_allowed numeric;
    begin
      v_allowed := case
        when v_sum_sched > 0.01 then least(v_sum_sched, v_sum_uncovered)
        else v_sum_uncovered
      end;
      v_allowed := round(v_allowed * 1.10, 2) + v_sum_advance;
      if round(p_importe, 2) > v_allowed + 0.01 then
        raise exception
          'El importe supera el capital exigible de los períodos solicitados.';
      end if;
    end;
  end if;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."cobro_assert_due_ons_collectable"(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb, p_importe numeric) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cobro_assert_due_ons_collectable"(p_member_id uuid, p_due_ons jsonb, p_periodos jsonb, p_importe numeric) TO "service_role";

CREATE OR REPLACE FUNCTION public.cobro_reject_settled_tennis(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_number text;
  v_count int := 0;
  v_pending numeric := 0;
  v_other numeric := 0;
  v_open numeric := 0;
  v_room numeric := 0;
  v_asked numeric := 0;
  v_tennis numeric := 0;
begin
  if p_member_id is null or p_due is null then
    return;
  end if;

  select member_number into v_number
  from public.members
  where id = p_member_id;
  if v_number is null then
    return;
  end if;

  select count(*)::int, round(coalesce(sum(pending), 0), 2)
    into v_count, v_pending
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and type_label ilike '%abono tenis%';

  if coalesce(v_count, 0) = 0 then
    return;
  end if;

  select round(coalesce(sum(pending), 0), 2)
    into v_other
  from public.fee_ledger_lines
  where member_number = v_number
    and line_date >= date_trunc('month', p_due)::date
    and line_date < (date_trunc('month', p_due) + interval '1 month')::date
    and coalesce(type_label, '') not ilike '%abono tenis%';

  select round(coalesce(capital_open, capital, 0), 2)
    into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and due_on = p_due
  limit 1;

  v_room := greatest(
    coalesce(v_other, 0),
    greatest(0, coalesce(v_open, 0) - coalesce(v_pending, 0))
  );
  -- La diferencia de tarifa social no es un segundo abono de tenis.
  -- Sólo ampliar el cupo social si la cotización tiene evidencia mensual privada.
  declare quote jsonb;
  begin
    quote:=app_private.caja_social_period_quote(p_member_id,p_due);
    if coalesce((quote->>'repriced')::boolean,false) or coalesce((quote->>'verifiedRemainder')::boolean,false) then
      v_room:=greatest(v_room,(quote->>'capital')::numeric);
    end if;
  end;
  v_asked := case
    when round(coalesce(p_capital, 0), 2) > 0.01 then round(p_capital, 2)
    else round(coalesce(p_importe, 0), 2)
  end;
  v_tennis := round(greatest(0, v_asked - v_room), 2);

  if coalesce(v_pending, 0) <= 0.01 and v_tennis > 0.01 then
    raise exception 'Ese abono de tenis ya está regularizado y no se puede volver a cobrar.';
  end if;

  if v_tennis > coalesce(v_pending, 0) + 0.01 then
    raise exception 'El abono de tenis pedido (%) supera el remanente (%).', v_tennis, v_pending;
  end if;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."cobro_reject_settled_tennis"(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cobro_reject_settled_tennis"(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric) TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."cobro_reject_settled_tennis"(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric) TO "anon";
GRANT EXECUTE ON FUNCTION "public"."cobro_reject_settled_tennis"(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."cobro_reject_settled_tennis"(p_member_id uuid, p_due date, p_capital numeric, p_importe numeric) TO "service_role";

CREATE OR REPLACE FUNCTION public.confirmar_reincorporacion_con_vinculos(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 h public.members; c public.members; prior app_private.reinstatement_requests; draft jsonb:=p_payload->'familyDraft';
 links jsonb:=draft->'links'; promote boolean:=coalesce((draft->>'promote')::boolean,false);
 key text:=p_payload->>'requestId'; ids uuid[]; link jsonb; checked jsonb; reviewed jsonb:='[]'; before_quote jsonb;
 why text; saved_result jsonb; inner_payload jsonb; record_changes jsonb:='[]';
begin
 perform app_private.require_family_auditor();
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para reincorporar el grupo.' using errcode='42501'; end if;
 if coalesce(key,'') !~ '^[A-Za-z0-9._:-]{8,80}$' or jsonb_typeof(links) is distinct from 'array'
    or jsonb_typeof(p_payload->'householdIds') is distinct from 'array' or (not promote and jsonb_array_length(links)=0) then
   raise exception 'Falta revisar la selección familiar.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('reincorporacion:'||key,0));
 select * into prior from app_private.reinstatement_requests where request_id=key;
 if found then
   if prior.operation<>'activate' or prior.actor_id is distinct from auth.uid() or not (prior.result ? 'familyChanges')
     or prior.payload->'familyDraftOriginal' is distinct from p_payload then
     raise exception 'La solicitud ya se usó con otros datos.' using errcode='23505'; end if;
   return prior.result||jsonb_build_object('alreadyApplied',true);
 end if;
 select array_agg(x::uuid) into ids from jsonb_array_elements_text(p_payload->'householdIds')x;
 if exists(select 1 from jsonb_array_elements(links) l where l->>'id' is null
      or not ((l->>'id')::uuid=any(coalesce(ids,'{}'::uuid[]))))
   or (select count(distinct l->>'id') from jsonb_array_elements(links)l)<>jsonb_array_length(links) then
   raise exception 'Cada vínculo debe corresponder a una ficha seleccionada una sola vez.' using errcode='22023'; end if;
 perform m.id from public.members m where m.id=any(ids) or m.id=(p_payload->>'memberId')::uuid
   or m.member_number in (select c0.meta->>'familyPrincipalNumber' from public.members c0 where c0.id=any(ids))
   order by m.id for update;
 select * into strict h from public.members where id=(p_payload->>'memberId')::uuid;
 perform 1 from public.fee_ledger_lines where member_number=h.member_number order by id for update;
 perform 1 from public.member_dues_periods where member_id=h.id order by due_on for update;
 perform 1 from public.inactive_debt_plan where member_id=h.id for update;
 if p_payload->>'snapshot' is distinct from app_private.reinstatement_snapshot(h.id)
     or (p_payload->>'expectedBalance')::numeric is distinct from h.outstanding_balance then
   raise exception 'La cuenta o el grupo cambió. Volvé a consultar.' using errcode='40001'; end if;
 perform app_private.reinstatement_draft_holder(h,promote);
 before_quote:=app_private.reinstatement_update_quote(h.id);
 for link in select value from jsonb_array_elements(links) loop
   why:=btrim(coalesce(link->>'reason',''));
   if length(why) not between 8 and 1000 then raise exception 'Indicá el motivo del vínculo familiar.' using errcode='22023'; end if;
   checked:=public.revisar_integrante_reincorporacion(h.id,(link->>'id')::uuid,promote,link->>'historyVersion');
   if checked->>'version' is distinct from link->>'version' then
     raise exception 'La ficha del integrante cambió. Volvé a consultar.' using errcode='40001'; end if;
   reviewed:=reviewed||jsonb_build_array(checked||jsonb_build_object('reason',why));
 end loop;
 -- Primero se aplican las correcciones respaldadas por auditoría con su propia validación de versión.
 for checked in select value from jsonb_array_elements(reviewed) where value->>'historyVersion' is not null loop
   perform public.resolver_auditoria_familiar((checked->>'id')::uuid,checked->>'historyVersion','corregir',h.member_number,checked->>'reason');
 end loop;
 if promote then
   why:=btrim(coalesce(p_payload->>'reason',''));
   if length(why) not between 8 and 1000 then raise exception 'Indicá el motivo de la nueva categoría del titular.'; end if;
   update public.members set tier='socio_familiar' where id=h.id;
   record_changes:=jsonb_build_array(jsonb_build_object('memberId',h.id,'memberNumber',h.member_number,'fromTier',h.tier,'toTier','socio_familiar','reason',why));
 end if;
 for checked in select value from jsonb_array_elements(reviewed) loop
   select * into strict c from public.members where id=(checked->>'id')::uuid;
   update public.members set tier=checked->>'toTier',
     meta=coalesce(meta,'{}')||jsonb_build_object('familyPrincipalNumber',h.member_number,
       'familyGroupName',coalesce(nullif(h.meta->>'familyGroupName',''),'Grupo '||h.member_number))
     where id=c.id;
   if public.member_dues_balance(c.id)<>0 or (select outstanding_balance from public.members where id=c.id)<>0 then
     raise exception 'El vínculo modificaría la cuenta del integrante.'; end if;
   record_changes:=record_changes||jsonb_build_array(jsonb_build_object('memberId',c.id,'memberNumber',c.member_number,
     'fromTier',c.tier,'toTier',checked->>'toTier','fromPrincipal',checked->>'fromPrincipal','toPrincipal',h.member_number,'reason',checked->>'reason'));
 end loop;
 if public.member_dues_balance(h.id) is distinct from h.outstanding_balance or
    app_private.reinstatement_update_quote(h.id) is distinct from before_quote then
   raise exception 'El cambio de grupo alteraría la actualización de deuda revisada.' using errcode='40001'; end if;
 inner_payload:=(p_payload-'familyDraft')||jsonb_build_object('familyDraftOriginal',p_payload,'snapshot',app_private.reinstatement_snapshot(h.id));
 saved_result:=public.confirmar_reincorporacion_familiar(inner_payload)||jsonb_build_object('familyChanges',record_changes);
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   select auth.uid(),'reinstatement_family_link','members',(r->>'memberId')::uuid,r||jsonb_build_object('requestId',key,'principalId',h.id)
     from jsonb_array_elements(record_changes)r;
 update app_private.reinstatement_requests set result=saved_result where request_id=key;
 if not found then raise exception 'No se pudo verificar el cierre del trámite.'; end if;
 return saved_result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."confirmar_reincorporacion_con_vinculos"(p_payload jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."confirmar_reincorporacion_con_vinculos"(p_payload jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."confirmar_reincorporacion_con_vinculos"(p_payload jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.confirmar_reincorporacion_familiar(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.members; h public.members; hist public.inactive_debt_plan; prior app_private.reinstatement_requests;
 request_key text:=p_payload->>'requestId'; selected_id uuid:=(p_payload->>'memberId')::uuid;
 preview jsonb; ids uuid[]; why text; reason text:=btrim(coalesce(p_payload->>'reason',''));
 cut numeric; payment_amount numeric:=0; before_balance numeric; final_amount numeric; financed numeric;
 aux numeric; updating boolean:=coalesce((p_payload->>'updateDebt')::boolean,false); modes text:=p_payload->>'resolution';
 quote jsonb; periods text[]; agreement_id uuid; case_id uuid:=gen_random_uuid(); plan_id uuid; installment jsonb;
 previous_due date; due date; amount numeric; total numeric:=0; n integer:=0; result jsonb; payment_result jsonb;
 document text; activation_only boolean; any_inactive boolean:=false;
 category_corrections jsonb:='[]';
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para reincorporar socios.' using errcode='42501'; end if;
 if jsonb_typeof(p_payload) is distinct from 'object' or coalesce(request_key,'') !~ '^[A-Za-z0-9._:-]{8,80}$' then
   raise exception 'Falta una solicitud válida.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended('reincorporacion:'||request_key,0));
 select * into prior from app_private.reinstatement_requests where request_id=request_key;
 if found then
   if prior.operation<>'activate' or prior.member_id<>selected_id or prior.payload is distinct from p_payload or prior.actor_id<>auth.uid() then
     raise exception 'La solicitud ya se usó con otros datos.' using errcode='23505'; end if;
   return prior.result||jsonb_build_object('alreadyApplied',true);
 end if;
 if length(reason)<8 or modes not in ('pay','plan','administrative') or modes is null then
   raise exception 'Falta motivo o resolución del trámite.' using errcode='22023'; end if;
 if jsonb_typeof(p_payload->'householdIds') is distinct from 'array' then
   raise exception 'Elegí los integrantes que vuelven.' using errcode='22023'; end if;
 select array_agg(x::uuid order by x) into ids from jsonb_array_elements_text(p_payload->'householdIds')x;
 if cardinality(ids) is null or cardinality(ids)=0 or not(selected_id=any(ids))
    or cardinality(ids)<>(select count(distinct x) from unnest(ids)x) then
   raise exception 'Seleccioná el titular y cada integrante una sola vez.' using errcode='22023'; end if;
 -- Todas las operaciones del grupo adquieren los bloqueos en el mismo orden.
 perform 1 from public.members where id=any(ids) order by id for update;
 select * into strict m from public.members where id=selected_id for update;
 if coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then
   raise exception 'El trámite debe confirmarse en la ficha del titular.' using errcode='22023'; end if;
 perform 1 from public.fee_ledger_lines where member_number=m.member_number order by id for update;
 perform 1 from public.member_dues_periods where member_id=m.id order by due_on for update;
 perform 1 from public.inactive_debt_plan where member_id=m.id for update;
 if coalesce(p_payload->>'snapshot','')<>app_private.reinstatement_snapshot(m.id)
   or jsonb_typeof(p_payload->'expectedBalance') is distinct from 'number'
   or (p_payload->>'expectedBalance')::numeric is distinct from m.outstanding_balance then
   raise exception 'La ficha, el grupo o la deuda cambió. Volvé a actualizar la revisión.' using errcode='40001'; end if;
 preview:=public.preparar_reincorporacion_familiar(m.id);
 if p_payload ? 'manualAdditions' then
   if jsonb_typeof(p_payload->'manualAdditions') is distinct from 'array' then
     raise exception 'Revisá las cuotas adicionales.' using errcode='22023'; end if;
   if jsonb_array_length(p_payload->'manualAdditions')>0 then
     if not updating or modes not in ('pay','plan') then
       raise exception 'Las cuotas agregadas requieren aplicar la actualización y pagar o financiar.' using errcode='22023'; end if;
     quote:=app_private.reinstatement_manual_update_quote(m.id,p_payload->'manualAdditions');
     if quote->>'manualQuoteHash' is distinct from p_payload->>'manualQuoteHash' then
       raise exception 'La cotización de las cuotas agregadas cambió. Volvé a consultar.' using errcode='40001'; end if;
     preview:=preview||jsonb_build_object('update',quote);
   end if;
 end if;

 if modes <> 'administrative' and not updating and coalesce((preview->'update'->>'available')::boolean,false)
   and coalesce((preview->'update'->>'creditsPreserved')::numeric,0)>0.009 then
   raise exception 'El crédito está en el saldo pero falta reflejarlo en las fuentes. Aplicá la actualización o conciliá el crédito antes de continuar.' using errcode='22023';
 end if;
 if jsonb_array_length(preview->'blockers')>0 then
   raise exception '%',preview->'blockers'->>0 using errcode='22023'; end if;
 foreach selected_id in array ids loop
   select * into h from public.members where id=selected_id;
   if not found then raise exception 'Un integrante ya no existe.' using errcode='40001'; end if;
   why:=app_private.reinstatement_block_reason(h,m.member_number);
   if why is not null then raise exception '%: %',h.full_name,why using errcode='22023'; end if;
   any_inactive:=any_inactive or not public.member_is_operational(h,public.club_today())
     or nullif(h.meta->>'bajaFecha','') is not null or coalesce(h.meta->'pendingBaja'='true'::jsonb,false);
 end loop;
 if not any_inactive then raise exception 'No hay integrantes pendientes seleccionados.' using errcode='22023'; end if;
 before_balance:=m.outstanding_balance;
 activation_only:=coalesce((preview->>'activationOnly')::boolean,false);
 cut:=app_private.reinstatement_money(coalesce(p_payload->'discount'->'amount','0'::jsonb),'descuento');
 if p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb then
   payment_amount:=app_private.reinstatement_money(p_payload->'payment'->'amount','pago'); end if;
 if modes='administrative' then
   if not coalesce((preview->>'canReinstateWithOpenDebt')::boolean,false) then
     raise exception 'La reincorporación con deuda pendiente requiere superadministración.' using errcode='42501';
   end if;
   if activation_only or updating or cut<>0 or before_balance<=0 or preview->'plan'->>'status'='active'
      or nullif(p_payload->'payment','null'::jsonb) is not null
      or nullif(p_payload->'plan','null'::jsonb) is not null then
     raise exception 'La regularización administrativa conserva la deuda exigible y requiere un titular inactivo con saldo pendiente.' using errcode='22023';
   end if;
 end if;
 if activation_only then
   if not coalesce((preview->>'canActivateWithoutPayment')::boolean,false) or modes<>'pay' or updating or cut<>0
     or p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb
     or p_payload->'plan' is not null and p_payload->'plan'<>'null'::jsonb then
     raise exception 'El titular ya está activo: se conserva su cuenta y solo vuelven integrantes.' using errcode='22023'; end if;
   category_corrections:=app_private.apply_reinstatement_category_corrections(m.id,ids,request_key);
   perform public.reincorporar_socio(m.id,ids,request_key);
 else
   -- Un intento social externo pendiente se resuelve antes de financiar; evita acreditaciones tardías duplicadas.
   perform 1 from public.mp_intents where member_id=m.id order by id for update;
   if exists(select 1 from public.mp_intents i where i.member_id=m.id and i.kind='dues'
     and coalesce(i.meta->>'chargeScope','cuota_social')='cuota_social'
     and i.status in ('pending','authorized','in_process','approved') and i.applied_at is null
     and i.id::text is distinct from p_payload->'payment'->>'mpIntentId'
     and not coalesce(p_payload->'payment'->>'method'='mercadopago'
       and i.provider_payment_id=btrim(p_payload->'payment'->>'reference'),false)) then
     raise exception 'Hay un pago Mercado Pago social pendiente de resolver antes de reincorporar.' using errcode='22023'; end if;
   if updating then
     if not coalesce((preview->'update'->>'available')::boolean,false) then
       raise exception '%',preview->'update'->>'reason' using errcode='22023'; end if;
     quote:=app_private.apply_reinstatement_update(m.id,request_key,preview->'update');
     select * into strict m from public.members where id=m.id;
   end if;
   if cut>0 then
     if not coalesce((preview->>'canDiscount')::boolean,false) or length(btrim(coalesce(p_payload->'discount'->>'reason','')))<8 then
       raise exception 'El descuento requiere superadministración y respaldo documental.' using errcode='42501'; end if;
     if cut>greatest(m.outstanding_balance,0) then raise exception 'El descuento supera la deuda.' using errcode='22023'; end if;
     select coalesce(round(sum(pending),2),0) into aux from public.fee_ledger_lines where member_number=m.member_number;
     perform public.regularizar_deuda_administrativa(m.id,-cut,m.outstanding_balance,aux,
       'Reincorporación: '||btrim(p_payload->'discount'->>'reason'),'rf-discount:'||md5(request_key));
     if updating then perform app_private.align_reinstatement_update_periods(m.id,request_key); end if;
     select * into strict m from public.members where id=m.id;
   end if;
   final_amount:=greatest(m.outstanding_balance,0);
   financed:=round(final_amount-payment_amount,2);
   if payment_amount>final_amount or (modes='pay' and payment_amount<>final_amount)
     or (payment_amount=0 and p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb) then
     raise exception 'El pago debe coincidir con la deuda final; un saldo cero se confirma sin pago.' using errcode='22023'; end if;
   if modes='plan' then
     if financed<=0 then raise exception 'El plan necesita deuda positiva pendiente.' using errcode='22023'; end if;
     if jsonb_typeof(p_payload->'plan'->'installments') is distinct from 'array'
       or jsonb_array_length(p_payload->'plan'->'installments') not between 1 and 24
       or length(btrim(coalesce(p_payload->'plan'->>'documentReference','')))<8
       or length(btrim(coalesce(p_payload->'plan'->>'conditions','')))<8 then
       raise exception 'El plan necesita de 1 a 24 cuotas y respaldo documental con sus condiciones.' using errcode='22023'; end if;
     for installment in select value from jsonb_array_elements(p_payload->'plan'->'installments') loop
       amount:=app_private.reinstatement_money(installment->'amount','cuota del plan');
       if coalesce(installment->>'dueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
         raise exception 'Vencimiento de plan inválido.' using errcode='22023'; end if;
       due:=(installment->>'dueOn')::date;
       if amount<=0 or due<public.club_today() or due is null or (previous_due is not null and due<=previous_due) then
         raise exception 'Las cuotas deben ser positivas, futuras o de hoy y tener vencimientos crecientes.' using errcode='22023'; end if;
       previous_due:=due; total:=round(total+amount,2);
     end loop;
     if total<>financed then raise exception 'El calendario no suma la deuda que queda por financiar.' using errcode='22023'; end if;
   elsif p_payload->'plan' is not null and p_payload->'plan'<>'null'::jsonb then
     raise exception 'El pago total no crea un plan.' using errcode='22023';
   end if;
   document:=case when modes='plan' then btrim(p_payload->'plan'->>'documentReference') else reason end;
   agreement_id:=public.register_inactive_reinstatement_agreement(m.id,'RF:'||request_key,'aprobado',final_amount,
     document,public.club_today(),case when modes='plan' then btrim(p_payload->'plan'->>'conditions') else reason end,'{}',m.member_number);
   update public.inactive_reinstatement_agreements set original_amount=before_balance,authorized_discount=cut,
     installments=case when modes='plan' then jsonb_array_length(p_payload->'plan'->'installments') else null end,
     valid_from=public.club_today(),valid_to=case when modes='plan' then previous_due else public.club_today() end,
     covered_concept='cuota_social' where id=agreement_id;
   if modes <> 'administrative' then
   insert into app_private.reinstatement_cases(id,member_id,request_id,agreement_id,balance_before,final_amount,discount,household_ids,created_by)
     values(case_id,m.id,request_key,agreement_id,before_balance,final_amount,cut,ids,auth.uid());
   if updating then
     perform app_private.capture_updated_reinstatement_debt(case_id,m,final_amount);
   else
     perform app_private.capture_reinstatement_debt(case_id,m,final_amount);
   end if;
   end if;
   if payment_amount>0 then payment_result:=app_private.post_reinstatement_payment(m.id,p_payload->'payment',request_key,case_id); end if;
   if modes='plan' then
     insert into app_private.reinstatement_plans(case_id,member_id,agreement_id,original_amount)
       values(case_id,m.id,agreement_id,financed) returning id into plan_id;
     for installment in select value from jsonb_array_elements(p_payload->'plan'->'installments') loop
       n:=n+1; insert into app_private.reinstatement_installments(plan_id,number,due_on,amount)
       values(plan_id,n,(installment->>'dueOn')::date,(installment->>'amount')::numeric);
     end loop;
     update public.inactive_reinstatement_agreements set status='vigente' where id=agreement_id;
   end if;
   category_corrections:=app_private.apply_reinstatement_category_corrections(m.id,ids,request_key);
   perform public.reincorporar_socio(m.id,ids,request_key);
   if modes in ('pay','administrative') then update public.inactive_reinstatement_agreements set status='cumplido' where id=agreement_id; end if;
 end if;
 foreach selected_id in array ids loop
   select * into strict h from public.members where id=selected_id;
   if public.member_is_operational(h,public.club_today()) and nullif(h.meta->>'bajaFecha','') is not null then
     update public.members set meta=(meta-'bajaFecha')||jsonb_build_object('reinstatementHistory',
       coalesce(meta->'reinstatementHistory','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
         'bajaFecha',meta->>'bajaFecha','bajaMotivo',meta->>'bajaMotivo','at',now(),'by',auth.uid(),'cancelledFutureBaja',true)))
       where id=selected_id;
   end if;
   update public.members set meta=(coalesce(meta,'{}')-array['reactivateCuotas','reactivateMonto','reactivateDiscount','reactivateDiscountDetail'])
      ||jsonb_build_object('pendingBaja',false,'reincorporationRequestId',request_key)
      ||case when meta->'socialBillingExcluded'='true'::jsonb then jsonb_build_object('socialBillingExcluded',false) else '{}'::jsonb end
     where id=selected_id and not (activation_only and selected_id=m.id and nullif(h.meta->>'bajaFecha','') is null
       and coalesce(h.meta->'pendingBaja','false'::jsonb)='false'::jsonb);
   select * into strict h from public.members where id=selected_id;
   if not public.member_is_operational(h,public.club_today()) then raise exception 'El grupo no quedó operativo; se canceló el trámite.'; end if;
 end loop;
 result:=jsonb_build_object('alreadyApplied',false,'memberId',m.id,'householdIds',ids,'balanceBefore',before_balance,
   'resolution',modes,'balanceAfter',public.member_dues_balance(m.id),'discount',cut,'payment',payment_result,
   'plan',case when plan_id is not null or activation_only then app_private.reinstatement_plan_json(m.id) else null end,'operational',true,'categoryCorrections',category_corrections,'debtUpdate',case when updating then quote else null end);
 insert into app_private.reinstatement_requests(request_id,member_id,operation,payload,result,actor_id)
   values(request_key,m.id,'activate',p_payload,result,auth.uid());
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   values(auth.uid(),'family_reinstatement_complete','members',m.id,result||jsonb_build_object('requestId',request_key,'reason',reason));
 return result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."confirmar_reincorporacion_familiar"(p_payload jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."confirmar_reincorporacion_familiar"(p_payload jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."confirmar_reincorporacion_familiar"(p_payload jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.consultar_plan_reincorporacion(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare requested public.members; principal public.members;
begin
  if auth.uid() is null then raise insufficient_privilege; end if;
  select * into strict requested from public.members where id=p_member_id;
  select * into strict principal from public.members where member_number=coalesce(nullif(requested.meta->>'familyPrincipalNumber',''),requested.member_number);
  if auth.uid() is null or not (public.has_staff_access() or exists(
    select 1 from public.members owner
    where owner.profile_id=auth.uid() and (owner.id=principal.id or owner.meta->>'familyPrincipalNumber'=principal.member_number)
  )) then raise exception 'Sin permiso para consultar este plan.' using errcode='42501'; end if;
  return app_private.reinstatement_plan_json(principal.id);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."consultar_plan_reincorporacion"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."consultar_plan_reincorporacion"(p_member_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."consultar_plan_reincorporacion"(p_member_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.cotizar_cuotas_reincorporacion(p_member_id uuid, p_additions jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p jsonb;
begin
 p:=public.preparar_reincorporacion_familiar(p_member_id);
 if jsonb_array_length(coalesce(p->'blockers','[]'))>0 or coalesce((p->>'activationOnly')::boolean,false)
   or coalesce((p->>'needsFamilyReview')::boolean,false) then
   raise exception 'Revisá primero la cuenta del titular y su grupo.' using errcode='22023'; end if;
 return p||jsonb_build_object('update',app_private.reinstatement_manual_update_quote((p->'member'->>'id')::uuid,p_additions));
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."cotizar_cuotas_reincorporacion"(p_member_id uuid, p_additions jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."cotizar_cuotas_reincorporacion"(p_member_id uuid, p_additions jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."cotizar_cuotas_reincorporacion"(p_member_id uuid, p_additions jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.fiesta_repartir_mesas(p_zone uuid, p_member uuid, p_quantity integer, p_table integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  zone public.club_event_zones;
  free integer[];
  remaining integer := p_quantity;
  result jsonb := '[]'::jsonb;
  preferred integer[] := '{}';
  t integer;
  take integer;
  best integer;
begin
  select * into strict zone from public.club_event_zones where id = p_zone;
  if zone.tables_count = 0 then return '[]'::jsonb; end if;

  free := array_fill(zone.seats_per_table, array[zone.tables_count]);
  for t, take in
    select (s->>'table')::integer, sum((s->>'seats')::integer)::integer
    from public.event_registrations r, jsonb_array_elements(r.table_seats) s
    where r.zone_id = zone.id and r.status = 'active'
    group by 1
  loop
    if t between 1 and zone.tables_count then free[t] := free[t] - take; end if;
  end loop;

  if p_table is not null then
    if p_table not between 1 and zone.tables_count then
      raise exception 'La % no tiene mesa %.', zone.name, p_table using errcode = '22023';
    end if;
    if free[p_table] <= 0 then
      raise exception 'La mesa % de la % está completa.', p_table, zone.name using errcode = '22023';
    end if;
    preferred := array[p_table];
  elsif p_member is not null then
    -- Si vuelve a comprar, primero la mesa donde ya está.
    select coalesce(array_agg(distinct (s->>'table')::integer), '{}') into preferred
      from public.event_registrations r, jsonb_array_elements(r.table_seats) s
      where r.zone_id = zone.id and r.status = 'active' and r.member_id = p_member;
  end if;

  -- La mesa elegida se llena y el resto sigue en otra; la mesa del socio se usa
  -- sólo si entra la compra entera (así cada compra queda junta).
  foreach t in array preferred loop
    exit when remaining = 0;
    take := case when p_table is not null then least(greatest(free[t], 0), remaining)
                 when free[t] >= remaining then remaining else 0 end;
    if take > 0 then
      result := result || jsonb_build_array(jsonb_build_object('table', t, 'seats', take));
      free[t] := free[t] - take;
      remaining := remaining - take;
    end if;
  end loop;

  while remaining > 0 loop
    best := null;
    -- La primera mesa donde entran todas juntas…
    for t in 1..zone.tables_count loop
      if free[t] >= remaining then best := t; exit; end if;
    end loop;
    -- …y si no hay, la más libre.
    if best is null then
      for t in 1..zone.tables_count loop
        if free[t] > 0 and (best is null or free[t] > free[best]) then best := t; end if;
      end loop;
    end if;
    if best is null then
      raise exception 'La % está completa.', zone.name using errcode = '22023';
    end if;
    take := least(free[best], remaining);
    if exists (select 1 from jsonb_array_elements(result) e where (e->>'table')::integer = best) then
      result := (select jsonb_agg(case when (e->>'table')::integer = best
        then jsonb_build_object('table', best, 'seats', (e->>'seats')::integer + take) else e end)
        from jsonb_array_elements(result) e);
    else
      result := result || jsonb_build_array(jsonb_build_object('table', best, 'seats', take));
    end if;
    free[best] := free[best] - take;
    remaining := remaining - take;
  end loop;
  return result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."fiesta_repartir_mesas"(p_zone uuid, p_member uuid, p_quantity integer, p_table integer) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."fiesta_repartir_mesas"(p_zone uuid, p_member uuid, p_quantity integer, p_table integer) TO "service_role";

CREATE OR REPLACE FUNCTION public.gate_social_standing(p_number text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare holder public.members;
begin
 if auth.uid() is null or (public.has_staff_access() or exists(select 1 from public.members m where m.profile_id=auth.uid()
   and (m.member_number=p_number or m.meta->>'familyPrincipalNumber'=p_number))) is not true then raise insufficient_privilege; end if;
 select * into strict holder from public.members where member_number=p_number;
 return (select coalesce(jsonb_agg(jsonb_build_object('dueOn',g.due_on,'capital',g.capital,'kind',g.kind) order by g.due_on,g.kind),'[]'::jsonb)
   from app_private.reinstatement_gate_rows(holder) g
   where g.kind='reinstatement_plan' or not exists(
     select 1 from app_private.gate_installment_clearances c
     join public.member_payments p on p.id=c.payment_id and p.member_id=c.member_id
     join public.journal_entries j on j.id=p.journal_entry_id and j.status='posted'
     where c.member_id=holder.id and c.due_on=g.due_on and g.capital<=c.max_capital
       and lower(coalesce(p.meta->>'status','')) not in ('void','voided','rejected','cancelled','refunded')
   ));
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."gate_social_standing"(p_number text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."gate_social_standing"(p_number text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."gate_social_standing"(p_number text) TO "service_role";

CREATE OR REPLACE FUNCTION public.guardar_zonas_fiesta(p_event uuid, p_zones jsonb)
 RETURNS SETOF club_event_zones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  ev public.club_events;
  z jsonb;
  existing public.club_event_zones;
  saved public.club_event_zones;
  sold integer;
  codes smallint[] := '{}';
  v_code smallint;
  v_capacity integer;
  v_price numeric;
  v_tables integer;
  v_per_table integer;
  t integer;
  used integer;
  pending public.event_registrations;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) or coalesce(public.is_cashier_desk(), false) then
    raise exception 'Sin permiso para armar las zonas del evento.' using errcode = '42501';
  end if;
  select * into ev from public.club_events where id = p_event for update;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if jsonb_typeof(p_zones) is distinct from 'array' or jsonb_array_length(p_zones) not between 1 and 20 then
    raise exception 'Indicá entre 1 y 20 zonas.' using errcode = '22023';
  end if;

  for z in select value from jsonb_array_elements(p_zones) loop
    v_code := (z->>'code')::smallint;
    v_price := round((z->>'price')::numeric, 2);
    v_tables := coalesce(nullif(z->>'tablesCount', '')::integer, 0);
    v_per_table := nullif(z->>'seatsPerTable', '')::integer;
    if v_code is null or v_code = any(codes) then
      raise exception 'Cada zona necesita un número distinto.' using errcode = '22023';
    end if;
    if v_tables < 0 or v_tables > 300 then
      raise exception 'La zona % puede tener hasta 300 mesas.', v_code using errcode = '22023';
    end if;
    if v_tables > 0 then
      if v_per_table is null or v_per_table not between 1 and 50 then
        raise exception 'Indicá cuántas personas entran en cada mesa de la zona % (de 1 a 50).', v_code using errcode = '22023';
      end if;
      v_capacity := v_tables * v_per_table;
    else
      v_per_table := null;
      v_capacity := (z->>'capacity')::integer;
    end if;
    if v_capacity is null or v_capacity <= 0 then
      raise exception 'Indicá cuántos lugares tiene la zona %.', v_code using errcode = '22023';
    end if;
    if v_capacity > 5000 then
      raise exception 'La zona % no puede tener más de 5000 lugares.', v_code using errcode = '22023';
    end if;
    if v_price is null or v_price < 0 then
      raise exception 'Indicá el precio por lugar de la zona %.', v_code using errcode = '22023';
    end if;
    codes := array_append(codes, v_code);

    select * into existing from public.club_event_zones where event_id = ev.id and code = v_code for update;
    if found then
      select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
        where r.zone_id = existing.id and r.status = 'active';
      if v_capacity < sold then
        raise exception 'La zona % ya tiene % lugares vendidos: el cupo no puede ser menor.', v_code, sold using errcode = '22023';
      end if;
      if sold > 0 and v_price <> existing.price then
        raise exception 'La zona % ya tiene ventas: no se puede cambiar su precio.', v_code using errcode = '22023';
      end if;
      if v_tables = 0 and exists (
        select 1 from public.event_registrations r
        where r.zone_id = existing.id and r.status = 'active' and jsonb_array_length(r.table_seats) > 0
      ) then
        raise exception 'La zona % tiene entradas con mesa asignada: no se pueden quitar las mesas.', v_code using errcode = '22023';
      end if;
      for t, used in
        select (s->>'table')::integer, sum((s->>'seats')::integer)::integer
        from public.event_registrations r, jsonb_array_elements(r.table_seats) s
        where r.zone_id = existing.id and r.status = 'active'
        group by 1 order by 1
      loop
        if t > v_tables then
          raise exception 'La mesa % de la zona % tiene % entradas vendidas: no se puede sacar.', t, v_code, used using errcode = '22023';
        end if;
        if used > v_per_table then
          raise exception 'La mesa % de la zona % tiene % entradas vendidas: no puede tener menos lugares.', t, v_code, used using errcode = '22023';
        end if;
      end loop;
      update public.club_event_zones
        set name = btrim(z->>'name'), color = z->>'color', capacity = v_capacity, price = v_price,
            tables_count = v_tables, seats_per_table = v_per_table, updated_at = now()
        where id = existing.id returning * into saved;
    else
      insert into public.club_event_zones (event_id, code, name, color, capacity, price, tables_count, seats_per_table)
        values (ev.id, v_code, btrim(z->>'name'), z->>'color', v_capacity, v_price, v_tables, v_per_table)
        returning * into saved;
    end if;

    -- Ventas de la zona que todavía no tienen mesa: se les asigna, de la más vieja a la más nueva.
    if v_tables > 0 then
      for pending in
        select * from public.event_registrations r
        where r.zone_id = saved.id and r.status = 'active' and jsonb_array_length(r.table_seats) = 0
        order by r.registered_at, r.id
        for update
      loop
        update public.event_registrations
          set table_seats = public.fiesta_repartir_mesas(saved.id, pending.member_id, pending.guests_count, null)
          where id = pending.id;
      end loop;
    end if;
  end loop;

  if exists (
    select 1 from public.club_event_zones zz
    where zz.event_id = ev.id and not (zz.code = any(codes))
      and exists (select 1 from public.event_registrations r where r.zone_id = zz.id)
  ) then
    raise exception 'No se puede quitar una zona que ya tiene ventas.' using errcode = '22023';
  end if;
  delete from public.club_event_zones zz where zz.event_id = ev.id and not (zz.code = any(codes));

  update public.club_events
    set capacity = (select sum(capacity) from public.club_event_zones where event_id = ev.id), updated_at = now()
    where id = ev.id;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_zonas_guardadas', 'club_events', ev.id, jsonb_build_object('zones', p_zones));

  return query select * from public.club_event_zones where event_id = ev.id order by code;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."guardar_zonas_fiesta"(p_event uuid, p_zones jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."guardar_zonas_fiesta"(p_event uuid, p_zones jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."guardar_zonas_fiesta"(p_event uuid, p_zones jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.impute_dues_account_payment(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date, p_skip_surcharge boolean DEFAULT false)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_cash numeric := round(coalesce(p_cash, 0), 2);
  v_old numeric;
  v_left numeric;
  v_sched numeric := 0;
  v_open numeric := 0;
  v_item jsonb;
  v_due_text text;
  v_due date;
  v_cap numeric;
  v_late numeric;
  v_period public.member_dues_periods%rowtype;
  v_capital_open numeric;
  v_late_base numeric;
  v_surcharge_open numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_applied numeric := 0;
  v_skip_surcharge boolean := coalesce(p_skip_surcharge, false);
  v_schedule jsonb := case
    when jsonb_typeof(p_schedule) = 'array' then p_schedule
    else '[]'::jsonb
  end;
begin

  -- reinstatement_collection_guard_v1
  if app_private.reinstatement_remaining(p_member_id)>0.009 then
    if exists(select 1 from public.member_payments p where p.id=p_payment_id and p.meta->>'chargeScope'='abono_tenis') then return null; end if;
    select app_private.reinstatement_social_schedule(p,p_schedule) into v_schedule from public.member_payments p where p.id=p_payment_id and p.member_id=p_member_id;
    if not found then raise exception 'Falta el recibo de la imputación social.' using errcode='22023'; end if;
  end if;
  if p_member_id is null or p_payment_id is null or v_cash <= 0 then
    return null;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = p_member_id
  for update;
  if not found then
    return null;
  end if;
  if exists (
    select 1 from public.dues_imputations
    where payment_id = p_payment_id and voided_at is null
  ) then
    return 0;
  end if;
  v_old := round(coalesce(v_old, 0), 2);
  -- reinstatement_imputation_sources_v1
  v_old:=greatest(0,v_old-app_private.reinstatement_remaining(p_member_id));

  select coalesce(sum(capital_open), 0) into v_open
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0
    and due_on > date '1900-01-10'
    and not app_private.reinstatement_period_financed(p_member_id,due_on);

  if v_open > 0.009 then
    if v_old > 0.009 and abs(v_open - v_old) > 0.01 then
      return null;
    end if;
  else
    select coalesce(sum(round((value->>'capital')::numeric, 2)), 0) into v_sched
    from jsonb_array_elements(v_schedule)
    where left(coalesce(value->>'dueOn', ''), 10) > '1900-01-10'
      and coalesce(value->>'capital', '') ~ '^[0-9]+(\.[0-9]+)?$';
    if v_old > 0.009 and v_sched + 0.01 < v_old then
      return null;
    end if;

    v_left := greatest(v_old, 0);
    for v_item in
      select value
      from jsonb_array_elements(v_schedule)
      order by left(coalesce(value->>'dueOn', ''), 10)
    loop
      exit when v_left <= 0.009;
      v_due_text := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or v_due_text <= '1900-01-10' then
        continue;
      end if;
      if coalesce(v_item->>'capital', '') !~ '^[0-9]+(\.[0-9]+)?$' then
        continue;
      end if;
      v_due := v_due_text::date;
      if date_trunc('month', v_due) > date_trunc('month', coalesce(p_paid, current_date)) then
        continue;
      end if;
      -- recovery_imputation_v1: el dinero aprobado sigue su circuito, sin inventar meses excluidos.
      if exists(select 1 from public.members m where m.id=p_member_id and app_private.social_recovery_period_blocked(m.meta,v_due)
        and not exists(select 1 from app_private.gate_social_periods(m) g where g.due_on=v_due and g.capital>0.009)) then
        continue;
      end if;
      v_cap := least(round((v_item->>'capital')::numeric, 2), v_left);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := v_cap;
      if coalesce(v_item->>'lateBase', '') ~ '^[0-9]+(\.[0-9]+)?$' then
        v_late := least(v_cap, round((v_item->>'lateBase')::numeric, 2));
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due, v_cap, v_cap, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
        set capital = public.member_dues_periods.capital + excluded.capital,
            capital_open = public.member_dues_periods.capital_open + excluded.capital,
            late_base = public.member_dues_periods.late_base + excluded.late_base
        where public.member_dues_periods.capital_open <= 0;
      v_left := round(v_left - v_cap, 2);
    end loop;
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id, p_payment_id, v_cash, v_schedule, p_paid
  );

  for v_period in
    select *
    from public.member_dues_periods
    where member_id = p_member_id
      and capital_open > 0
      and due_on > date '1900-01-10'
    and not app_private.reinstatement_period_financed(p_member_id,due_on)
    order by due_on
    for update
  loop
    exit when v_cash <= 0.009;
    v_capital_open := round(v_period.capital_open, 2);
    v_late_base := round(coalesce(
      nullif(v_period.late_base, 0),
      case when v_period.due_on >= date '2026-10-10' then v_capital_open else 0 end
    ), 2);
    v_surcharge_open := case
      when v_skip_surcharge then 0
      when p_paid > v_period.due_on then round(v_late_base * 0.10, 2)
      else 0
    end;
    v_capital_take := least(v_cash, v_capital_open);
    v_surcharge_take := least(greatest(0, round(v_cash - v_capital_take, 2)), greatest(v_surcharge_open, 0));
    if v_capital_take <= 0 and v_surcharge_take <= 0 then
      continue;
    end if;
    v_next_capital := greatest(0, round(v_capital_open - v_capital_take, 2));
    v_next_late := case
      when v_capital_open > 0 then round(v_late_base * v_next_capital / v_capital_open, 2)
      else 0
    end;
    update public.member_dues_periods
    set capital_open = v_next_capital,
        late_base = greatest(0, v_next_late)
    where member_id = p_member_id
      and due_on = v_period.due_on;

    insert into public.dues_imputations (
      payment_id, member_id, due_on, capital, surcharge,
      capital_open, surcharge_open, late_base_taken, kind
    ) values (
      p_payment_id,
      p_member_id,
      v_period.due_on,
      v_capital_take,
      v_surcharge_take,
      v_next_capital,
      case
        when v_skip_surcharge then 0
        when p_paid > v_period.due_on then round(greatest(v_next_late, 0) * 0.10, 2)
        else 0
      end,
      greatest(0, round(v_late_base - v_next_late, 2)),
      'payment'
    );
    v_cash := round(v_cash - v_capital_take - v_surcharge_take, 2);
    v_applied := round(v_applied + v_capital_take, 2);
  end loop;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(id, next_due_date)
  where id = p_member_id;

  return v_applied;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."impute_dues_account_payment"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date, p_skip_surcharge boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."impute_dues_account_payment"(p_member_id uuid, p_payment_id uuid, p_cash numeric, p_schedule jsonb, p_paid date, p_skip_surcharge boolean) TO "service_role";

-- 020_functions_04.sql
CREATE OR REPLACE FUNCTION public.list_family_migration_recovery_candidates()
 RETURNS TABLE(id uuid, member_number text, full_name text, status text, tier text, outstanding_balance numeric, updated_at timestamp with time zone, active_dependents integer, operation text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  hoy date := public.club_today();
begin
  if auth.uid() is null
     or not coalesce(public.can_operate_inactive_reinstatement(), false)
     or not coalesce(public.user_has_role('superadmin') or public.current_role()::text = 'superadmin', false) then
    raise exception 'Sin permiso para revisar recuperación por migración.' using errcode = '42501';
  end if;

  return query
  with deps as (
    select x.meta->>'familyPrincipalNumber' as principal,
           count(*)::integer as n
    from public.members x
    where x.tier like 'grupo_familiar_%'
      and public.member_is_operational(x, hoy)
      and nullif(btrim(x.meta->>'familyPrincipalNumber'), '') is not null
      and x.meta->>'familyPrincipalNumber' is distinct from x.member_number
    group by 1
  )
  select m.id, m.member_number, m.full_name, m.status::text, m.tier, m.outstanding_balance, m.updated_at,
         d.n, 'recover'::text
  from deps d
  join public.members m on m.member_number = d.principal
  where d.n > 0
    and m.meta->>'familyPrincipalNumber' = m.member_number
    and m.tier in ('socio_individual','socio_familiar','socio_familiar_amet','grupo_familiar_familiar')
    and m.status::text = 'inactive'
    and not public.member_is_operational(m, hoy)
    and m.meta->'socialBillingExcluded' is distinct from 'true'::jsonb
    and nullif(btrim(m.meta->>'bajaFecha'), '') is null
    and nullif(btrim(m.meta->>'bajaMotivo'), '') is null
    and nullif(btrim(m.meta->>'bajaRegistradaAt'), '') is null
    and lower(coalesce(m.meta->>'pendingBaja', '')) not in ('true','t','1')
    and not exists (
      select 1 from public.lila_grupo_familiar l
      where l.member_number = m.member_number
        and (l.fecha_baja is not null or nullif(btrim(l.motivo_baja), '') is not null)
    )
    and exists (
      select 1 from public.lila_grupo_familiar l
      where l.member_number = m.member_number
    )
    and not exists (
      select 1 from public.audit_logs a
      where a.entity_id = m.id
        and (
          a.action in ('member.delete','member.administrative_inactivation_20261120')
          or (a.action = 'cambiar_estado' and a.payload#>>'{new,status}' = 'inactive')
        )
    )
  union all
  select m.id, m.member_number, m.full_name, m.status::text, m.tier, m.outstanding_balance, m.updated_at,
         d.n, 'finish'::text
  from deps d
  join public.members m on m.member_number = d.principal
  where d.n > 0
    and m.meta->'socialBillingExcluded' = 'true'::jsonb
    and public.member_is_operational(m, hoy)
    and m.meta->>'familyPrincipalNumber' = m.member_number
    and m.tier in ('socio_individual','socio_familiar','socio_familiar_amet','grupo_familiar_familiar')
    and nullif(btrim(m.meta->>'bajaFecha'), '') is null
    and nullif(btrim(m.meta->>'bajaMotivo'), '') is null
    and nullif(btrim(m.meta->>'bajaRegistradaAt'), '') is null
    and lower(coalesce(m.meta->>'pendingBaja', '')) not in ('true','t','1')
    and not exists (
      select 1 from public.lila_grupo_familiar l
      where l.member_number = m.member_number
        and (l.fecha_baja is not null or nullif(btrim(l.motivo_baja), '') is not null)
    )
    and exists (
      select 1 from public.audit_logs a
      where a.entity_id = m.id and a.action = 'family_migration_recover'
    )
    and not exists (
      select 1 from public.audit_logs a
      where a.entity_id = m.id
        and (
          a.action in ('member.delete','member.administrative_inactivation_20261120')
          or (a.action = 'cambiar_estado' and a.payload#>>'{new,status}' = 'inactive')
        )
    )
  order by member_number;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."list_family_migration_recovery_candidates"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."list_family_migration_recovery_candidates"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."list_family_migration_recovery_candidates"() TO "service_role";

CREATE OR REPLACE FUNCTION public.member_payment_posts_dues()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_old numeric;
  v_delta numeric;
  v_key text;
  v_schedule jsonb;
  v_capital numeric;
  v_paid date;
  v_scope text;
  v_social numeric;
  v_skip_surcharge boolean := false;
  v_intent_id text;
begin
  if coalesce(new.amount, 0) <= 0 then
    return new;
  end if;
  if public.member_id_is_dues_exempt(new.member_id) then
    return new;
  end if;

  select outstanding_balance into v_old
  from public.members
  where id = new.member_id
  for update;

  if not found then
    return new;
  end if;

  v_key := coalesce(new.idempotency_key, new.meta->>'idempotencyKey', '');
  v_schedule := case
    when jsonb_typeof(new.meta->'schedule') = 'array' then new.meta->'schedule'
    else '[]'::jsonb
  end;
  v_paid := coalesce(new.paid_at, current_date);
  v_scope := lower(btrim(coalesce(new.meta->>'chargeScope', '')));
  -- MP_TENNIS_POSTING_V1
  if v_scope in ('social_tenis','cuenta_colonia','cuenta_pileta') or (v_scope='abono_tenis' and new.meta ? 'mp_intent_id') then
    -- Sólo la función de MP autorizada puede posponer la imputación automática.
    if coalesce(current_setting('jockey.internal_mp_combined',true),'')<>'1'
       or coalesce(new.meta->>'mp_intent_id','') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or not exists(
         select 1 from public.mp_intents m
         where m.id=(new.meta->>'mp_intent_id')::uuid
           and m.member_id=new.member_id and m.kind='dues'
           and m.meta->>'chargeScope'=v_scope
           and m.meta->>'combinedQuoteValidated'='true'
           and abs(m.amount-new.amount)<0.01
       ) then
       raise exception 'Un pago multiconcepto debe pasar por la acreditación atómica validada.';
    end if;
    return new;
  end if;
  v_intent_id := nullif(btrim(coalesce(new.meta->>'mp_intent_id', '')), '');
  if v_intent_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select exists (
      select 1
      from public.mp_intents charge
      join public.mp_intents adhesion
        on lower(adhesion.id::text) = lower(charge.meta->>'from_subscription')
      where charge.id = v_intent_id::uuid
        and charge.member_id = new.member_id
        and charge.kind = 'dues'
        and coalesce(charge.meta->>'channel', '') = 'subscription'
        and coalesce(charge.meta->>'chargeScope', '') = 'cuota_social'
        and adhesion.kind = 'subscription'
        and adhesion.member_id = new.member_id
        and adhesion.status in ('authorized', 'approved')
        and round(coalesce(charge.amount, 0), 2) = round(coalesce(new.amount, 0), 2)
    ) into v_skip_surcharge;
  end if;
  if v_scope = 'cuota_social' and coalesce(v_old, 0) > 0 then
    select round(coalesce(sum(amount), 0), 2) into v_social
    from public.member_dues_entries
    where member_id = new.member_id
      and coalesce(charge_scope, '') <> 'abono_tenis';
    v_old := least(v_old, greatest(coalesce(v_social, 0), 0));
  end if;

  -- reinstatement_balance_floor_v1
  if app_private.reinstatement_remaining(new.member_id)>0.009 and not coalesce(
    current_setting('app.reinstatement_payment_case',true)=new.meta->>'reinstatementCaseId'
    and exists(select 1 from app_private.reinstatement_cases c where c.id::text=new.meta->>'reinstatementCaseId' and c.member_id=new.member_id),false) then
    v_old:=greatest(0,v_old-app_private.reinstatement_remaining(new.member_id));
    if v_scope in ('','cuota_social') then
      v_schedule:=app_private.reinstatement_social_schedule(new,v_schedule);
    end if;
  end if;
  if v_key not like 'cobro:%' then
    v_capital := public.impute_dues_account_payment(
      new.member_id,
      new.id,
      new.amount,
      v_schedule,
      v_paid,
      v_skip_surcharge
    );
  end if;

  if v_old > 0 then
    if v_capital is not null then
      v_delta := -least(v_old, v_capital);
    else
      v_delta := -least(v_old, new.amount);
    end if;
  else
    v_delta := 0;
  end if;

  if v_delta = 0 then
    return new;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source, charge_scope)
  values (
    new.member_id,
    round(v_delta, 2),
    'payment',
    'payment:' || new.id::text,
    case when v_scope in ('cuota_social', 'abono_tenis') then v_scope else null end
  )
  on conflict (source) where source <> '' do nothing;

  update public.members
  set updated_at = now()
  where id = new.member_id;

  return new;
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."member_payment_posts_dues"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."member_payment_posts_dues"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."member_payment_posts_dues"() TO "anon";
GRANT EXECUTE ON FUNCTION "public"."member_payment_posts_dues"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."member_payment_posts_dues"() TO "service_role";

CREATE OR REPLACE FUNCTION public.member_social_standing(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_member public.members%rowtype;
  v_today date := public.club_today();
  v_day int := 10;
  v_anchor date;
  v_cursor date;
  v_guard int := 0;
  v_months int := 0;
  v_free text;
  v_cov text;
begin
  if p_member_id is null then
    return null;
  end if;

  select * into v_member from public.members where id = p_member_id;
  if not found then
    return null;
  end if;

  if public.member_is_dues_exempt(v_member) or v_member.status is distinct from 'active' then
    return jsonb_build_object(
      'nextDue', case when v_member.status is distinct from 'active' then v_member.next_due_date else null end,
      'overdueSince', null,
      'monthsBehind', 0,
      'hold', v_member.status is distinct from 'active'
    );
  end if;

  if public.member_is_amet_dues(v_member) then
    v_day := 18;
  end if;


  -- reinstatement_standing_v1: una obligación financiada no es un mes nuevo.
  if exists(select 1 from app_private.reinstatement_cases c where c.member_id=v_member.id) then
    if app_private.reinstatement_unresolved_hold(v_member.id) then
      return jsonb_build_object('nextDue',null,'overdueSince',null,'monthsBehind',0,'hold',true);
    end if;
    select min(g.due_on),count(*) filter(where g.due_on<v_today)::int into v_cursor,v_months
      from app_private.gate_admission_periods(v_member) g where g.capital>0.009;
    if v_cursor is null then
      v_cursor:=v_member.next_due_date;
      if v_cursor is null or v_cursor<v_today then
        v_cursor:=(date_trunc('month',v_today)+interval '1 month')::date+(v_day-1);
      end if;
    end if;
    return jsonb_build_object('nextDue',v_cursor,'overdueSince',case when v_months>0 then v_cursor end,
      'monthsBehind',coalesce(v_months,0),'hold',false);
  end if;
  -- recovery_standing_v1: solo obligaciones existentes; nunca inferir un mes excluido.
  if app_private.social_recovery_tracked(v_member.meta) then
    select min(g.due_on), count(*) filter (where g.due_on < v_today)::int
      into v_cursor, v_months
    from app_private.gate_social_periods(v_member) g
    where v_member.outstanding_balance > 0.009 and g.capital > 0.009
      and not exists (
        select 1 from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id=fp.agreement_id
        where fp.member_id=v_member.id and fp.due_on=g.due_on and fa.status='active'
      );
    if v_cursor is null and coalesce(v_member.meta->'socialBillingExcluded','false'::jsonb) <> 'true'::jsonb
       and coalesce(v_member.meta->>'socialBillingResumeFrom','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
       and left(v_member.meta->>'socialBillingResumeFrom',4) <> '0000' then
      v_cursor := greatest(date_trunc('month',v_today)::date,(v_member.meta->>'socialBillingResumeFrom'||'-01')::date) + (v_day-1);
      if v_cursor < v_today then
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
      end if;
      while v_guard < 36 and public.member_social_month_fully_covered(p_member_id,to_char(v_cursor,'YYYY-MM')) loop
        v_cursor := (date_trunc('month',v_cursor)+interval '1 month')::date + (v_day-1);
        v_guard := v_guard+1;
      end loop;
    end if;
    return jsonb_build_object('nextDue',v_cursor,'overdueSince',case when v_cursor<v_today then v_cursor end,
      'monthsBehind',coalesce(v_months,0),'hold',false);
  end if;

  select least(p.min_due, a.min_due)
    into v_anchor
  from (
    select min(due_on) as min_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10'
  ) p
  cross join (
    select min(make_date(
      left(r->>'period', 4)::int,
      right(left(r->>'period', 7), 2)::int,
      v_day
    )) as min_due
    from jsonb_array_elements(coalesce(v_member.meta->'feeLedgerAdminReconcile', '[]'::jsonb)) r
    where coalesce(r->>'period', '') ~ '^\d{4}-\d{2}'
  ) a;

  if v_anchor is null then
    v_anchor := make_date(
      extract(year from v_today)::int,
      extract(month from v_today)::int,
      v_day
    );
  end if;

  v_cursor := v_anchor;
  while v_guard < 36 loop
    exit when not public.member_social_month_fully_covered(
      p_member_id,
      to_char(v_cursor, 'YYYY-MM')
    );
    v_cursor := (date_trunc('month', v_cursor) + interval '1 month')::date + (v_day - 1);
    v_guard := v_guard + 1;
  end loop;

  v_free := left(coalesce(v_member.meta->>'duesFreeThrough', ''), 7);
  v_cov := left(coalesce(v_member.meta->>'duesCoveredThrough', ''), 7);
  if v_free ~ '^\d{4}-\d{2}$'
     and v_cov ~ '^\d{4}-\d{2}$'
     and v_free is distinct from v_cov
     and v_member.next_due_date is not null
     and v_member.next_due_date > v_cursor
     and to_char(v_cursor, 'YYYY-MM') > least(v_free, v_cov)
     and to_char(v_cursor, 'YYYY-MM') <= greatest(v_free, v_cov)
  then
    v_cursor := v_member.next_due_date;
  end if;

  if v_member.outstanding_balance <= 0 and v_member.next_due_date > v_cursor
    and not exists (select 1 from public.member_dues_periods p where p.member_id=v_member.id
      and p.capital_open>0.009)
    and exists (select 1 from public.dues_imputations i join public.member_payments p on p.id=i.payment_id
      where i.member_id=v_member.id and p.member_id=i.member_id and i.voided_at is null and i.capital>0
        and i.due_on >= date_trunc('month',least(v_cursor,v_today))::date and i.due_on < v_member.next_due_date
        and nullif(p.meta->>'voidedAt','') is null
      and lower(coalesce(p.meta->>'status','paid')) in ('paid','approved','confirmed','')
        and public.member_social_month_fully_covered(v_member.id,to_char(i.due_on,'YYYY-MM'))
    ) then
    v_cursor := v_member.next_due_date;
  end if;
  if v_cursor < v_today then
    v_months := (
      select count(*)::int
      from public.member_dues_periods p
      where p.member_id = p_member_id
        and p.due_on > date '1900-01-10'
        and p.due_on < v_today
        and coalesce(p.capital_open, 0) > 0.009
        and not exists (
          select 1
          from public.member_dues_frozen_periods fp
          join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
          where fp.member_id = p_member_id
            and fp.due_on = p.due_on
            and fa.status = 'active'
        )
    );
  end if;

  return jsonb_build_object(
    'nextDue', v_cursor,
    'overdueSince', case when v_cursor < v_today then v_cursor else null end,
    'monthsBehind', coalesce(v_months, 0),
    'hold', false
  );
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."member_social_standing"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."member_social_standing"(p_member_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.pool_guest_sale_tariff(p_with_pool boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare settings jsonb; fee numeric;
begin
  if auth.uid() is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para consultar tarifas de pileta.' using errcode='42501';
  end if;
  select value into settings from public.app_settings where key='pool';
  if coalesce((settings->>'guestEnabled')::boolean,false) is not true
    or coalesce((settings->>'guestTariffApproved')::boolean,false) is not true then
    return jsonb_build_object('enabled',false,'reason','El cobro de invitados está deshabilitado o su tarifa no está aprobada.');
  end if;
  fee := case when p_with_pool then coalesce(nullif(settings->>'guestWithPoolFee','')::numeric,
    nullif(settings->>'guestDayFee','')::numeric) else nullif(settings->>'guestWithoutPoolFee','')::numeric end;
  if p_with_pool is null or fee is null or fee<=0 or fee<>round(fee,2) then
    return jsonb_build_object('enabled',false,'reason','Falta una tarifa aprobada para este tipo de invitado.');
  end if;
  return jsonb_build_object('enabled',true,'amount',fee,'withPool',p_with_pool);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."pool_guest_sale_tariff"(p_with_pool boolean) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."pool_guest_sale_tariff"(p_with_pool boolean) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."pool_guest_sale_tariff"(p_with_pool boolean) TO "service_role";

CREATE OR REPLACE FUNCTION public.pool_sale_receipt(p_journal_id uuid DEFAULT NULL::uuid, p_request_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  source_request uuid;
  sale app_private.pool_counter_sales;
  payer jsonb;
  current_journal public.journal_entries;
begin
  if auth.uid() is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para consultar comprobantes de pileta.' using errcode='42501';
  end if;
  if p_journal_id is null and p_request_id is null then raise exception 'Indicá el comprobante de pileta.'; end if;
  if p_journal_id is not null then
    select * into current_journal from public.journal_entries where id=p_journal_id and source_module='pileta';
    if not found then raise exception 'No se encontró el asiento de pileta.'; end if;
    source_request := current_journal.source_id;
    if p_request_id is not null and p_request_id is distinct from source_request then
      raise exception 'El asiento no corresponde a ese comprobante de pileta.';
    end if;
  end if;
  select * into sale from app_private.pool_counter_sales where request_id=coalesce(p_request_id,source_request);
  if not found then
    if current_journal.id is null then raise exception 'No se encontró el comprobante de pileta.'; end if;
    if current_journal.status<>'posted' or current_journal.voided_at is not null then
      raise exception 'El comprobante de pileta está anulado o no está vigente.' using errcode='JC003';
    end if;
    if exists(select 1 from public.pool_accesses where journal_entry_id=current_journal.id
      and (status<>'active' or revoked_at is not null)) then
      raise exception 'La operación contiene un pase revocado. Consultá Administración.' using errcode='JC003';
    end if;
    return jsonb_build_object('legacy',true);
  end if;
  if p_journal_id is not null and sale.receipt#>>'{journal,id}'<>p_journal_id::text then
    raise exception 'El asiento no coincide con el comprobante guardado.';
  end if;
  perform app_private.pool_assert_receipt_current(sale.receipt);
  payer := sale.receipt->'payer';
  if payer is null then
    select jsonb_build_object('id',m.id,'member_number',m.member_number,'full_name',m.full_name) into payer
      from public.members m where m.id=(sale.sale_request->>'payer')::uuid;
  end if;
  return sale.receipt || jsonb_build_object('payer',payer);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."pool_sale_receipt"(p_journal_id uuid, p_request_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."pool_sale_receipt"(p_journal_id uuid, p_request_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."pool_sale_receipt"(p_journal_id uuid, p_request_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.preparar_purga_historica(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m public.members;
begin
  perform app_private.require_historical_purge_operator();
  select * into strict m from public.members where id=p_member_id;
  return app_private.historical_purge_quote(m) - 'lines';
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."preparar_purga_historica"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."preparar_purga_historica"(p_member_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."preparar_purga_historica"(p_member_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.preparar_reincorporacion_familiar(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare requested public.members; m public.members; h public.members; hist public.inactive_debt_plan;
  roster jsonb:='[]'; problems text[]:='{}'; why text; update_quote jsonb; periods text[]:='{}';
  can_update boolean:=false; update_reason text:='No hay períodos completos verificados para actualizar automáticamente.';
  tariff numeric; current_plan jsonb; active boolean; only_activation boolean; can_without boolean;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict requested from public.members where id=p_member_id;
 select * into m from public.members where member_number=coalesce(nullif(requested.meta->>'familyPrincipalNumber',''),requested.member_number);
 if not found or app_private.reinstatement_needs_family_review(requested) then m:=requested; end if;
 active:=public.member_is_operational(m,public.club_today()); only_activation:=active;
 current_plan:=app_private.reinstatement_plan_json(m.id);
 if app_private.reinstatement_needs_family_review(requested) or app_private.reinstatement_needs_family_review(m) then
   problems:=array_append(problems,'El vínculo familiar requiere revisión. Abrí Socios → Revisión vínculos y después retomá la reincorporación.');
 end if;
 update_quote:=app_private.reinstatement_update_quote(m.id);
 for h in select * from public.members where id=m.id or meta->>'familyPrincipalNumber'=m.member_number order by (id=m.id) desc,member_number loop
   why:=app_private.reinstatement_block_reason(h,m.member_number);
   roster:=roster||jsonb_build_array(jsonb_build_object('id',h.id,'memberNumber',h.member_number,'name',h.full_name,
     'status',h.status,'tier',h.tier,'balance',h.outstanding_balance,'principal',h.id=m.id,
     'operational',public.member_is_operational(h,public.club_today()),
     'pendingBaja',coalesce(h.meta->'pendingBaja','false'::jsonb),
     'reactivatable',not public.member_is_operational(h,public.club_today()) or nullif(h.meta->>'bajaFecha','') is not null or coalesce(h.meta->'pendingBaja'='true'::jsonb,false),
     'eligible',why is null,'reason',why,'categoryCorrection',app_private.reinstatement_category_correction(h,m.member_number)));
   if h.id=m.id and why is not null then problems:=array_append(problems,why); end if;
 end loop;
 can_without:=m.outstanding_balance<=0.009;
 if active then
   can_without:=can_without or (current_plan->>'status'='active' and coalesce((current_plan->>'overdueAmount')::numeric,0)<=0.009
     and m.outstanding_balance<=coalesce((current_plan->>'remainingFinanced')::numeric,0)+0.009);
   if not can_without then problems:=array_append(problems,'El titular activo tiene deuda exigible: regularizala en su ficha antes de reincorporar integrantes.'); end if;
   update_reason:='El titular ya está activo: se conserva su cuenta y solo vuelven los integrantes seleccionados.';
 else
   problems:=problems||app_private.reinstatement_financial_blockers(m);
   if current_plan->>'status'='active' then problems:=array_append(problems,'Existe un plan de reincorporación vigente. Debe revisarse antes de iniciar otro trámite.'); end if;
   if m.meta->'socialBillingExcluded'='true'::jsonb and not public.user_has_role('superadmin') then
     problems:=array_append(problems,'Superadministración debe cerrar la exclusión de cuota social para volver al circuito normal.'); end if;
   if coalesce((update_quote->>'available')::boolean,false) and coalesce((update_quote->>'creditsPreserved')::numeric,0)>0 then
     problems:=array_remove(problems,'Los períodos abiertos superan el saldo vigente; requiere conciliación.');
   end if;
 end if;
 return jsonb_build_object('requestedMemberId',requested.id,'needsFamilyReview',app_private.reinstatement_needs_family_review(requested) or app_private.reinstatement_needs_family_review(m),'member',jsonb_build_object('id',m.id,'memberNumber',m.member_number,
   'name',m.full_name,'status',m.status,'tier',m.tier,'balance',m.outstanding_balance,
   'categoryCorrection',app_private.reinstatement_category_correction(m,m.member_number),
   'operational',active,'pendingBaja',coalesce(m.meta->'pendingBaja','false'::jsonb),
   'reactivatable',not active or nullif(m.meta->>'bajaFecha','') is not null or coalesce(m.meta->'pendingBaja'='true'::jsonb,false)),
   'household',roster,'snapshot',app_private.reinstatement_snapshot(m.id),'balance',m.outstanding_balance,
   
   'manualMonthLimits',jsonb_build_object('today',public.club_today(),
     'baja',public.member_calendar_date(m.meta->>'bajaFecha')),
   'update',update_quote,
   'canReinstateWithOpenDebt',not active and (public.user_has_role('superadmin') or public.current_role()::text='superadmin'),
   'canDiscount',not active and (public.user_has_role('superadmin') or public.current_role()::text='superadmin'),
   'blockers',to_jsonb(problems),'plan',current_plan,'activationOnly',only_activation,'canActivateWithoutPayment',can_without);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."preparar_reincorporacion_familiar"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."preparar_reincorporacion_familiar"(p_member_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."preparar_reincorporacion_familiar"(p_member_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.purgar_saldo_historico(p_member_id uuid, p_amount numeric, p_version text, p_reason text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  m public.members; q jsonb; line jsonb; changes jsonb:='[]'; remaining numeric; take numeric;
  actor uuid:=auth.uid(); reason text:=btrim(p_reason); src text:='purga_historica:'||p_request_id;
  entry uuid; previous jsonb; result jsonb; new_balance numeric;
begin
  perform app_private.require_historical_purge_operator();
  if p_request_id is null or nullif(p_version,'') is null or p_amount is null
    or p_amount<=0 or p_amount<>round(p_amount,2) or p_amount::text in ('NaN','Infinity','-Infinity')
    or coalesce(length(reason),0) not between 8 and 500 then
    raise exception 'Revisá el importe y escribí un motivo de 8 a 500 caracteres.' using errcode='22023';
  end if;
  select * into strict m from public.members where id=p_member_id for update;
  select a.payload into previous from public.audit_logs a
    where a.entity_id=m.id and a.action='purga_saldo_historico' and a.payload->>'requestId'=p_request_id::text;
  if found then
    if previous->>'actorId'<>actor::text or previous->>'reason'<>reason or (previous->>'amount')::numeric<>p_amount
      or previous->>'version'<>p_version then raise exception 'Esta confirmación ya se utilizó para otro ajuste.'; end if;
    return (previous - 'lines') || jsonb_build_object('alreadyApplied',true);
  end if;

  perform 1 from public.fee_ledger_lines where member_number=m.member_number order by id for update;
  perform 1 from public.club_snapshots where name='accessinDetailedCurrentAccounts' for share;
  q:=app_private.historical_purge_quote(m);
  if q->>'version' is distinct from p_version or p_amount>(q->>'amount')::numeric then
    raise exception 'La cuenta cambió o parte del saldo ya tiene respaldo. Volvé a consultar antes de confirmar.' using errcode='40001';
  end if;
  remaining:=p_amount;
  for line in select value from jsonb_array_elements(q->'lines') loop
    exit when remaining=0;
    take:=least(remaining,(line->>'pending')::numeric);
    update public.fee_ledger_lines l set pending=l.pending-take
      where l.id=line->>'id' and l.member_number=m.member_number and app_private.purge_eligible_line(l)
        and l.pending=(line->>'pending')::numeric;
    if not found then raise exception 'Cambió el saldo de la partida histórica.'; end if;
    changes:=changes||jsonb_build_array(line||jsonb_build_object('after',(line->>'pending')::numeric-take));
    remaining:=remaining-take;
  end loop;
  if remaining<>0 then raise exception 'Falta respaldo para el importe del ajuste.'; end if;

  insert into public.member_dues_entries(member_id,amount,kind,source)
    values(m.id,-p_amount,'ajuste_historico_sin_periodo',src) returning id into entry;
  update public.members set updated_at=now() where id=m.id returning outstanding_balance into new_balance;
  if new_balance is distinct from (q->>'balance')::numeric-p_amount then raise exception 'El ajuste no coincide con el libro.'; end if;
  result:=jsonb_build_object('memberId',m.id,'memberNumber',m.member_number,'entryId',entry,'requestId',p_request_id,
    'actorId',actor,'reason',reason,'version',p_version,'amount',p_amount,'before',q->'balance','after',new_balance);
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
    values(actor,'purga_saldo_historico','members',m.id,result||jsonb_build_object('lines',changes));
  return result||jsonb_build_object('alreadyApplied',false);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."purgar_saldo_historico"(p_member_id uuid, p_amount numeric, p_version text, p_reason text, p_request_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."purgar_saldo_historico"(p_member_id uuid, p_amount numeric, p_version text, p_reason text, p_request_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."purgar_saldo_historico"(p_member_id uuid, p_amount numeric, p_version text, p_reason text, p_request_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.read_resend_inbox_key()
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'vault', 'public'
AS $function$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'RESEND_INBOX_API_KEY'
  limit 1;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."read_resend_inbox_key"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."read_resend_inbox_key"() TO "service_role";

CREATE OR REPLACE FUNCTION public.record_pool_guest_sale(p_request_id uuid, p_host uuid, p_guest_name text, p_with_pool boolean, p_total numeric, p_tenders jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  host public.members;
  settings jsonb;
  guest text := regexp_replace(btrim(coalesce(p_guest_name,'')), '\s+', ' ', 'g');
  fee numeric;
  guest_limit integer;
  sale_request jsonb;
  previous app_private.pool_counter_sales;
  tender jsonb;
  tenders jsonb := '[]';
  amount numeric;
  total numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  method text;
  account_code text;
  target_account uuid;
  period_id uuid;
  income_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement public.cash_movements;
  access_row public.pool_accesses;
  lines jsonb;
  receipt jsonb;
  description text;
  line_no integer := 0;
begin
  if actor is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para cobrar pileta.' using errcode='42501';
  end if;
  if p_request_id is null or p_host is null or p_with_pool is null or length(guest) not between 1 and 80 then
    raise exception 'Identificá la operación, el anfitrión y el nombre completo del invitado.' using errcode='JC001';
  end if;
  sale_request := jsonb_build_object('kind','guest','host',p_host,'guestName',guest,
    'withPool',p_with_pool,'total',p_total,'tenders',p_tenders);
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into previous from app_private.pool_counter_sales where request_id=p_request_id;
  if found then
    if previous.actor_id<>actor or previous.sale_request is distinct from sale_request then
      raise exception 'Este comprobante corresponde a otra operación.' using errcode='JC001';
    end if;
    perform app_private.pool_assert_receipt_current(previous.receipt);
    return previous.receipt;
  end if;

  -- El tipo de acceso es fijo en esta RPC; nunca se deduce del concepto enviado.
  select * into host from public.members where id=p_host for update;
  if not found or not public.member_is_operational(host) then
    raise exception 'El anfitrión debe tener una ficha operativa.' using errcode='JC001';
  end if;
  select value into settings from public.app_settings where key='pool' for share;
  if coalesce((settings->>'guestEnabled')::boolean,false) is not true
     or coalesce((settings->>'guestTariffApproved')::boolean,false) is not true then
    raise exception 'El cobro de invitados está deshabilitado o su tarifa no está aprobada.' using errcode='JC001';
  end if;
  fee := case when p_with_pool then coalesce(nullif(settings->>'guestWithPoolFee','')::numeric,
      nullif(settings->>'guestDayFee','')::numeric)
    else nullif(settings->>'guestWithoutPoolFee','')::numeric end;
  if fee is null or fee<=0 or fee<>round(fee,2) then
    raise exception 'Falta una tarifa aprobada para este tipo de invitado.' using errcode='JC001';
  end if;
  if p_total is distinct from fee then
    raise exception 'Cambió la tarifa del invitado. Revisá el importe antes de cobrar.' using errcode='JC001';
  end if;
  if not exists(select 1 from public.pool_accesses a where a.access_date=day and a.kind='member'
    and a.status='active' and (a.member_id=host.id or a.member_number=host.member_number)
    and case when a.meta ? 'entered' then a.meta->>'entered'='true'
      else not (a.payment_amount>0 and a.payment_concept ilike '%temporada%' and a.medical_expires_at is null) end) then
    raise exception 'Registrá primero el ingreso de hoy del anfitrión.' using errcode='JC001';
  end if;
  guest_limit := greatest(0,coalesce((settings->>'maxGuestsPerMember')::integer,3));
  if (select count(*) from public.pool_accesses a where a.access_date=day and a.kind='guest'
      and a.status='active' and a.host_member_number=host.member_number
      and coalesce(a.meta->>'paymentScope','')<>'chequera')>=guest_limit then
    raise exception 'El anfitrión alcanzó el máximo de invitados de hoy.' using errcode='JC001';
  end if;
  if exists(select 1 from public.pool_accesses a where a.access_date=day and a.kind='guest'
    and a.status='active' and a.host_member_number=host.member_number
    and lower(regexp_replace(btrim(a.guest_name),'\s+',' ','g'))=lower(guest)
    and coalesce(a.meta->>'paymentScope','')<>'chequera') then
    raise exception 'Ese invitado ya tiene un ingreso de hoy. Consultá el comprobante.' using errcode='JC001';
  end if;
  if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders)=0 then
    raise exception 'Indicá los medios de pago.' using errcode='JC001';
  end if;
  select id into period_id from public.fiscal_periods where day between starts_on and ends_on and not is_closed
    order by starts_on desc limit 1 for share;
  if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
  -- Las entradas sin pileta usan la cuenta de Portería ya vigente en record_porter_shift.
  select id into income_id from public.chart_of_accounts
    where code=case when p_with_pool then '4.1.02' else '4.1.03' end and is_active and is_postable;
  if income_id is null then raise exception 'Falta la cuenta contable de pileta o Portería.'; end if;
  description := left('Invitado ' || case when p_with_pool then 'con pileta' else 'sin pileta' end ||
    ' · ' || guest || ' · anfitrión ' || host.full_name,240);
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id,created_by)
    values(period_id,day,description,'draft','pileta',p_request_id,actor) returning * into journal;
  for tender in select value from jsonb_array_elements(p_tenders) loop
    method := tender->>'method';
    if method<>'tarjeta' and tender ? 'cardFinancing' then
      raise exception 'La financiación sólo corresponde a un medio de tarjeta.';
    end if;
    amount := (tender->>'amount')::numeric;
    if jsonb_typeof(tender->'amount') is distinct from 'number' or amount<=0 or amount<>round(amount,2) then
      raise exception 'Importe inválido en un medio de pago.';
    end if;
    total := total+amount;
    extra := 0;
    if method='efectivo' then
      account_code := '1.1.01'; cash_total := cash_total+amount;
    elsif method='tarjeta' then
      account_code := '1.1.09';
      if nullif(tender->>'planId','') is not null then
        pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId',tender->>'planId','dayISO',day,
          'financingBase',amount,'clientCardFinancing',tender->'cardFinancing',
          'receiptVoucher',tender#>'{cardFinancing,receiptVoucher}',
          'percent',tender#>'{cardFinancing,percent}','fixedAmount',tender#>'{cardFinancing,fixedAmount}'));
        if (pos->>'financingAmount')::numeric>0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
          raise exception 'Confirmá el importe del cupón con financiación.';
        end if;
        if pos->>'mode'='club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
        tender := tender || jsonb_build_object('cardFinancing',pos,'paymentPlanLabel',pos->>'planLabel');
      elsif jsonb_typeof(tender->'cardFinancing')='object' then
        raise exception 'Falta el plan del cupón.';
      end if;
    elsif method in ('debito','transferencia') and tender->>'bankId' in ('macro','mercadopago') then
      account_code := case when tender->>'bankId'='macro' then '1.1.03' else '1.1.08' end;
    else
      raise exception 'Revisá el medio de pago y la cuenta de destino.';
    end if;
    financing := financing+extra;
    select id into strict target_account from public.chart_of_accounts where code=account_code and is_active and is_postable;
    line_no := line_no+1;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no,amount+extra,0,method);
    tender := jsonb_strip_nulls(jsonb_build_object('method',method,'amount',amount,
      'bankId',case when method in ('debito','transferencia') then tender->>'bankId' end,
      'planId',case when method='tarjeta' then nullif(tender->>'planId','') end,
      'cardFinancing',case when method='tarjeta' and nullif(tender->>'planId','') is not null then tender->'cardFinancing' end,
      'paymentPlanLabel',case when method='tarjeta' then tender->>'paymentPlanLabel' end));
    tenders := tenders || jsonb_build_array(tender);
  end loop;
  if total<>fee then raise exception 'Los medios de pago no suman el importe del invitado.'; end if;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    values(journal.id,income_id,line_no+1,0,total,case when p_with_pool then 'Derecho a pileta invitado' else 'Entrada invitado sin pileta' end);
  if financing>0 then
    select id into strict target_account from public.chart_of_accounts where code='4.1.05' and is_active and is_postable;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no+2,0,financing,'Financiación POS');
  end if;
  if cash_total>0 then
    select s.id into session_id from public.cash_sessions s join public.cash_registers r on r.id=s.cash_register_id
      join public.chart_of_accounts a on a.id=r.account_id where s.status='open' and r.is_active and a.code='1.1.01'
      order by s.opened_at desc,s.id limit 1 for update of s;
    if session_id is null then raise exception 'Abrí la caja del día antes de cobrar.'; end if;
    insert into public.cash_movements(cash_session_id,movement_type,amount,concept,related_account_id,member_id,created_by,journal_entry_id)
      values(session_id,'income',cash_total,description,income_id,host.id,actor,journal.id) returning * into movement;
  end if;
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor where id=journal.id returning * into journal;
  method := case when jsonb_array_length(tenders)>1 then 'mixto' else tenders#>>'{0,method}' end;
  insert into public.pool_accesses(access_date,kind,member_id,member_number,member_name,guest_name,host_member_number,
    payment_amount,payment_method,payment_concept,status,source,enabled_by,journal_entry_id,cash_movement_id,meta)
    values(day,'guest',host.id,host.member_number,host.full_name,guest,host.member_number,
      fee,method,description,'active','mostrador',actor::text,journal.id,movement.id,
      jsonb_build_object('paymentScope','guest','entered',true,'withPool',p_with_pool,
        'payerId',host.id,'requestId',p_request_id,'paymentSplits',tenders)) returning * into access_row;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into lines from public.journal_lines l where l.journal_entry_id=journal.id;
  receipt := jsonb_build_object('passes',jsonb_build_array(to_jsonb(access_row)),'journal',to_jsonb(journal),'lines',lines,
    'tenders',tenders,'movement',case when movement.id is not null then to_jsonb(movement) end,
    'payer',jsonb_build_object('id',host.id,'member_number',host.member_number,'full_name',host.full_name));
  insert into app_private.pool_counter_sales values(p_request_id,actor,sale_request,receipt);
  return receipt;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."record_pool_guest_sale"(p_request_id uuid, p_host uuid, p_guest_name text, p_with_pool boolean, p_total numeric, p_tenders jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_pool_guest_sale"(p_request_id uuid, p_host uuid, p_guest_name text, p_with_pool boolean, p_total numeric, p_tenders jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."record_pool_guest_sale"(p_request_id uuid, p_host uuid, p_guest_name text, p_with_pool boolean, p_total numeric, p_tenders jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.record_pool_season_sale(p_request_id uuid, p_payer uuid, p_numbers text[], p_total numeric, p_tenders jsonb, p_season_end date, p_reviewed_balance numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  sale_request jsonb;
  previous app_private.pool_counter_sales;
  current_balance numeric;
  quote jsonb;
  person jsonb;
  tender jsonb;
  tenders jsonb := '[]';
  amount numeric;
  total numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  method text;
  account_code text;
  target_account uuid;
  period_id uuid;
  income_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement public.cash_movements;
  access_row public.pool_accesses;
  passes jsonb := '[]';
  lines jsonb;
  receipt jsonb;
  description text;
  line_no int := 0;
  tender_index int := 0;
  tender_left numeric := 0;
  person_left numeric;
  share numeric;
  shares jsonb;
  paid_cash boolean;
begin
  if actor is null or not coalesce(public.has_capability('pool.operate') and public.has_staff_access(),false) then
    raise exception 'No tenés permiso para cobrar pileta.';
  end if;
  if p_request_id is null or p_payer is null or p_season_end is null then
    raise exception 'Falta identificar la operación, la temporada o el titular.';
  end if;
  sale_request := jsonb_build_object('payer',p_payer,'seasonEnd',p_season_end,'total',p_total,'tenders',p_tenders,
    'reviewedBalance',p_reviewed_balance,'numbers',array(select n from unnest(p_numbers) n order by n));
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into previous from app_private.pool_counter_sales where request_id=p_request_id;
  if found then
    if previous.actor_id<>actor or previous.sale_request is distinct from sale_request then
      raise exception 'Este comprobante corresponde a otra operación.';
    end if;
    perform app_private.pool_assert_receipt_current(previous.receipt);
    return previous.receipt;
  end if;
  -- El webhook bloquea la misma cuenta antes de acreditar. Se vuelve a cotizar bajo el bloqueo.
  select coalesce(outstanding_balance,0) into strict current_balance from public.members where id=p_payer for update;
  if p_reviewed_balance is distinct from current_balance then
    raise exception 'Cambió el saldo de cuota del titular. Actualizá la ficha antes de cobrar.' using errcode='JC002';
  end if;
  if current_balance > 0 then
    quote := app_private.pool_season_quote(p_payer,p_numbers,'[]');
  else
    -- Un saldo administrativo cancelado no se reabre por períodos auxiliares viejos.
    quote := app_private.pool_season_beneficiaries(p_payer,p_numbers);
  end if;
  if (quote->>'amount')::numeric is distinct from p_total or (quote->>'endsOn')::date<>p_season_end then
    raise exception 'Cambió la temporada o el importe del grupo. Volvé a revisar el cobro.' using errcode='JC001';
  end if;
  if exists(select 1 from public.mp_intents i where i.member_id=p_payer and i.status='approved' and i.applied_at is null
    and i.meta#>>'{poolQuote,endsOn}'=p_season_end::text and exists (
      select 1 from jsonb_array_elements(i.meta#>'{poolQuote,people}') b where b->>'number'=any(p_numbers))) then
    raise exception 'Mercado Pago ya aprobó el pago de un beneficiario. Revisá su acreditación antes de cobrar.' using errcode='JC001';
  end if;
  if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders)=0 then
    raise exception 'Indicá el medio de pago.';
  end if;

  select id into period_id from public.fiscal_periods where day between starts_on and ends_on and not is_closed
    order by starts_on desc limit 1 for share;
  if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
  select id into income_id from public.chart_of_accounts where code='4.1.02' and is_active and is_postable;
  if income_id is null then raise exception 'Falta la cuenta contable de pileta.'; end if;
  select left('Derecho a pileta temporada · ' || string_agg(b->>'name',', ' order by b->>'number'),240)
    into description from jsonb_array_elements(quote->'people') b;
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,status,source_module,source_id,created_by)
    values(period_id,day,description,'draft','pileta',p_request_id,actor) returning * into journal;
  for tender in select value from jsonb_array_elements(p_tenders) loop
    method := tender->>'method';
    if method<>'tarjeta' and tender ? 'cardFinancing' then
      raise exception 'La financiación sólo corresponde a un medio de tarjeta.';
    end if;
    amount := (tender->>'amount')::numeric;
    if jsonb_typeof(tender->'amount') is distinct from 'number' or amount<=0 or amount<>round(amount,2) then
      raise exception 'Importe inválido en un medio de pago.';
    end if;
    total := total + amount;
    extra := 0;
    if method='efectivo' then
      account_code := '1.1.01';
      cash_total := cash_total + amount;
    elsif method='tarjeta' then
      account_code := '1.1.09';
      if nullif(tender->>'planId','') is not null then
        pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId',tender->>'planId','dayISO',day,
          'financingBase',amount,'clientCardFinancing',tender->'cardFinancing',
          'receiptVoucher',tender#>'{cardFinancing,receiptVoucher}',
          'percent',tender#>'{cardFinancing,percent}','fixedAmount',tender#>'{cardFinancing,fixedAmount}'));
        if (pos->>'financingAmount')::numeric>0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
          raise exception 'Confirmá el importe del cupón con financiación.';
        end if;
        if pos->>'mode'='club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
        tender := tender || jsonb_build_object('cardFinancing',pos,'paymentPlanLabel',pos->>'planLabel');
      elsif jsonb_typeof(tender->'cardFinancing')='object' then
        raise exception 'Falta el plan del cupón.';
      end if;
    elsif method in ('debito','transferencia') and tender->>'bankId' in ('macro','mercadopago') then
      account_code := case when tender->>'bankId'='macro' then '1.1.03' else '1.1.08' end;
    else
      raise exception 'Revisá el medio de pago y la cuenta de destino.';
    end if;
    financing := financing + extra;
    select id into strict target_account from public.chart_of_accounts where code=account_code and is_active and is_postable;
    line_no := line_no+1;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no,amount+extra,0,method);

    tender := jsonb_strip_nulls(jsonb_build_object('method',method,'amount',amount,
      'bankId',case when method in ('debito','transferencia') then tender->>'bankId' end,
      'planId',case when method='tarjeta' then nullif(tender->>'planId','') end,
      'cardFinancing',case when method='tarjeta' and nullif(tender->>'planId','') is not null then tender->'cardFinancing' end,
      'paymentPlanLabel',case when method='tarjeta' then tender->>'paymentPlanLabel' end));
    tenders := tenders || jsonb_build_array(tender);
  end loop;
  if total<>p_total then raise exception 'Los medios de pago no suman el importe del grupo.'; end if;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
    values(journal.id,income_id,line_no+1,0,total,'Derecho a pileta');
  if financing>0 then
    select id into strict target_account from public.chart_of_accounts where code='4.1.05' and is_active and is_postable;
    insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit,memo)
      values(journal.id,target_account,line_no+2,0,financing,'Financiación POS');
  end if;
  if cash_total>0 then
    select s.id into session_id from public.cash_sessions s join public.cash_registers r on r.id=s.cash_register_id
      join public.chart_of_accounts a on a.id=r.account_id
      where s.status='open' and r.is_active and a.code='1.1.01' order by s.opened_at desc,s.id limit 1 for update of s;
    if session_id is null then raise exception 'Abrí la caja del día antes de cobrar.'; end if;
    insert into public.cash_movements(cash_session_id,movement_type,amount,concept,related_account_id,member_id,created_by,journal_entry_id)
      values(session_id,'income',cash_total,description,income_id,p_payer,actor,journal.id) returning * into movement;
  end if;
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor where id=journal.id returning * into journal;

  -- Cada pase conserva sólo la parte del efectivo, transferencia o cupón que le corresponde.
  for person in select value from jsonb_array_elements(quote->'people') loop
    shares := '[]';
    person_left := (person->>'amount')::numeric;
    paid_cash := false;
    while person_left>0 loop
      if tender_left=0 then
        tender := tenders->tender_index;
        tender_index := tender_index+1;
        tender_left := (tender->>'amount')::numeric;
      end if;
      share := least(person_left,tender_left);
      shares := shares || jsonb_build_object('method',tender->>'method','amount',share,'bankId',tender->>'bankId');
      paid_cash := paid_cash or tender->>'method'='efectivo';
      person_left := person_left-share;
      tender_left := tender_left-share;
    end loop;
    method := case when jsonb_array_length(shares)>1 then 'mixto' else shares#>>'{0,method}' end;
    insert into public.pool_accesses(access_date,kind,member_id,member_number,member_name,payment_amount,payment_method,
      payment_concept,status,source,enabled_by,journal_entry_id,cash_movement_id,meta)
    values(day,'member',(person->>'id')::uuid,person->>'number',person->>'name',(person->>'amount')::numeric,method,
      'Derecho a pileta temporada','active','mostrador',actor::text,journal.id,case when paid_cash then movement.id end,
      jsonb_build_object('paymentScope','season','entered',false,'payerId',p_payer,'paymentSplits',shares,'seasonEndsOn',p_season_end))
      returning * into access_row;
    passes := passes || to_jsonb(access_row);
  end loop;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into lines from public.journal_lines l where l.journal_entry_id=journal.id;
  receipt := jsonb_build_object('passes',passes,'journal',to_jsonb(journal),'lines',lines,'tenders',tenders,
    'movement',case when movement.id is not null then to_jsonb(movement) end);
  insert into app_private.pool_counter_sales values(p_request_id,actor,sale_request,receipt);
  return receipt;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."record_pool_season_sale"(p_request_id uuid, p_payer uuid, p_numbers text[], p_total numeric, p_tenders jsonb, p_season_end date, p_reviewed_balance numeric) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_pool_season_sale"(p_request_id uuid, p_payer uuid, p_numbers text[], p_total numeric, p_tenders jsonb, p_season_end date, p_reviewed_balance numeric) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."record_pool_season_sale"(p_request_id uuid, p_payer uuid, p_numbers text[], p_total numeric, p_tenders jsonb, p_season_end date, p_reviewed_balance numeric) TO "service_role";

CREATE OR REPLACE FUNCTION public.record_porter_shift(request_id uuid, turn_day date, porter_id uuid, book text, detail text, breakdown jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  income public.other_incomes;
  journal jsonb;
  entry public.journal_entries;
  saved_lines jsonb;
  receipt_lines jsonb := '[]';
  actor uuid := auth.uid();
  porter text;
  receiver text;
  fiscal uuid;
  cfg jsonb;
  line jsonb;
  amounts jsonb := '{"efectivo":0,"mercadopago":0}';
  entries jsonb := '[]';
  seen text[] := '{}';
  cat text;
  method text;
  qty numeric;
  price numeric;
  fee numeric;
  subtotal numeric;
  total numeric := 0;
  account uuid;
  label text;
  request jsonb := jsonb_build_array(turn_day,porter_id,book,detail,breakdown);
begin
  if actor is null or not coalesce(public.has_accounting_access(),false) then
    raise exception 'Sin permiso para registrar rendiciones.';
  end if;
  if request_id is null or turn_day is null or nullif(trim(book),'') is null
    or jsonb_typeof(breakdown) is distinct from 'array' or jsonb_array_length(breakdown) not between 1 and 8 then
    raise exception 'Revisá los datos del turno.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(request_id::text,0));
  select * into income from public.other_incomes where id=request_id;
  if found then
    if income.meta->'request' is distinct from request or income.meta->>'receivedById' is distinct from actor::text then
      raise exception 'La referencia corresponde a otra rendición.';
    end if;
    select jsonb_build_object('entry',to_jsonb(j),'lines',(select jsonb_agg(to_jsonb(l) order by line_order)
      from public.journal_lines l where l.journal_entry_id=j.id)) into strict journal
      from public.journal_entries j where j.id=(income.meta->>'journalEntryId')::uuid;
    return jsonb_build_object('income',to_jsonb(income),'journal',journal);
  end if;
  select coalesce(nullif(full_name,''),concat_ws(' ',first_name,last_name)) into strict porter from public.profiles p
    where p.id=porter_id and p.is_active is not false and (p.role='gate_operator' or exists
      (select 1 from public.profile_roles r where r.profile_id=p.id and r.role_key='gate_operator' and r.revoked_at is null));
  select coalesce(nullif(full_name,''),concat_ws(' ',first_name,last_name)) into strict receiver from public.profiles where id=actor;
  select value into cfg from public.app_settings where key='pool';
  select id into strict fiscal from public.fiscal_periods where turn_day between starts_on and ends_on and not is_closed;
  for line in select value from jsonb_array_elements(breakdown) loop
    cat:=line->>'category'; method:=line->>'method'; qty:=(line->>'quantity')::numeric; price:=(line->>'unitPrice')::numeric;
    if cat is null or cat not in ('guestWith','guestWithout','parking','other') or method is null or method not in ('efectivo','mercadopago')
      or (cat||method)=any(seen) or qty is null or qty<=0 or qty<>trunc(qty)
      or price is null or price<0 or price<>round(price,2) then raise exception 'Detalle de turno inválido.'; end if;
    seen:=array_append(seen,cat||method);
    if cat in ('guestWith','guestWithout') then
      -- PORTER_LARGE_QUANTITY_REVIEW_V1
      if qty>=1000 and line->'largeQuantityConfirmed' is distinct from 'true'::jsonb then
        raise exception 'Revisá la cantidad: % entradas, no pesos. Confirmá la cantidad antes de registrar.',qty using errcode='22023';
      end if;
      fee:=case when cat='guestWith' then greatest(0,coalesce(nullif((cfg->>'guestWithPoolFee')::numeric,8000),
        nullif((cfg->>'guestDayFee')::numeric,8000),40000))
        else coalesce((cfg->>'guestWithoutPoolFee')::numeric,20000) end;
      if price<>fee then raise exception 'Cambió la tarifa por entrada. Actualizá el formulario.'; end if;
    elsif qty<>1 or (cat='other' and nullif(trim(detail),'') is null) then raise exception 'Revisá el importe y detalle.'; end if;
    subtotal:=round(qty*price,2);
    if subtotal is distinct from (line->>'amount')::numeric then raise exception 'Importe inconsistente.'; end if;
    label:=case cat when 'guestWith' then 'Invitados con pileta' when 'guestWithout' then 'Invitados sin pileta'
      when 'parking' then 'Estacionamiento' else 'Otro ingreso' end;
    receipt_lines:=receipt_lines||jsonb_build_object('category',cat,'method',method,'quantity',qty,
      'unitPrice',price,'amount',subtotal,'description',label||' · '||case method when 'efectivo' then 'Efectivo' else 'Mercado Pago' end);
    amounts:=jsonb_set(amounts,array[method],to_jsonb((amounts->>method)::numeric+subtotal)); total:=total+subtotal;
  end loop;
  if total<=0 then raise exception 'El total debe ser mayor que cero.'; end if;
  foreach method in array array['efectivo','mercadopago'] loop
    subtotal:=(amounts->>method)::numeric;
    if subtotal>0 then
      select id into strict account from public.chart_of_accounts where is_active and is_postable and code=case method when 'efectivo' then '1.1.01' else '1.1.08' end;
      entries:=entries||jsonb_build_object('accountId',account,'debit',subtotal,'credit',0);
    end if;
  end loop;
  select id into strict account from public.chart_of_accounts where code='4.1.03' and is_active and is_postable;
  entries:=entries||jsonb_build_object('accountId',account,'debit',0,'credit',total);
  insert into public.journal_entries(fiscal_period_id,entry_date,concept,reference,status,source_module,source_id,created_by)
  values(fiscal,turn_day,'Rendición portería — rindió '||porter,book,'draft','otros_ingresos',request_id,actor)
  returning * into entry;
  insert into public.journal_lines(journal_entry_id,account_id,line_order,debit,credit)
  select entry.id,(item->>'accountId')::uuid,position,(item->>'debit')::numeric,(item->>'credit')::numeric
  from jsonb_array_elements(entries) with ordinality as lines(item,position);
  update public.journal_entries set status='posted',posted_at=now(),posted_by=actor
  where id=entry.id returning * into strict entry;
  select jsonb_agg(to_jsonb(l) order by l.line_order) into saved_lines from public.journal_lines l where l.journal_entry_id=entry.id;
  journal:=jsonb_build_object('entry',to_jsonb(entry),'lines',saved_lines);
  method:=case when (amounts->>'efectivo')::numeric=0 then 'mercadopago' when (amounts->>'mercadopago')::numeric=0 then 'efectivo' else 'mixto' end;
  label:=case method when 'efectivo' then 'Efectivo' when 'mercadopago' then 'Mercado Pago' else 'Efectivo y Mercado Pago' end;
  insert into public.other_incomes(id,income_date,payer_name,concept,income_group,payment_method,amount,notes,meta)
  values(request_id,turn_day,porter,'Rendición de turno de portería','porteria',method,total,detail,jsonb_build_object(
    'paymentMethodLabel',label,'renderedBy',porter,'renderedById',porter_id,'receivedBy',receiver,'receivedById',actor,
    'bookNumber',book,'request',request,'shift',jsonb_build_object('lines',receipt_lines,'totals',amounts,'amount',total),
    'journalEntryId',journal#>>'{entry,id}')) returning * into income;
  return jsonb_build_object('income',to_jsonb(income),'journal',journal);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."record_porter_shift"(request_id uuid, turn_day date, porter_id uuid, book text, detail text, breakdown jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_porter_shift"(request_id uuid, turn_day date, porter_id uuid, book text, detail text, breakdown jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."record_porter_shift"(request_id uuid, turn_day date, porter_id uuid, book text, detail text, breakdown jsonb) TO "service_role";

-- 020_functions_05.sql
CREATE OR REPLACE FUNCTION public.registrar_cobro(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_member public.members%rowtype;
  v_payment public.member_payments%rowtype;
  v_period public.member_dues_periods%rowtype;
  v_due_ons jsonb := '[]'::jsonb;
  v_months text[] := '{}';
  v_item jsonb;
  v_due text;
  v_quota numeric;
  v_surcharge numeric;
  v_old numeric;
  v_now numeric;
  v_left numeric;
  v_new numeric;
  v_cover numeric;
  v_line record;
  v_take numeric;
  v_paid date;
  v_next_due date;
  v_open_due date;
  v_method text;
  v_concept text;
  v_receipt text;
  v_meta jsonb;
  v_cash numeric;
  v_cap numeric;
  v_late numeric;
  v_surcharge_open numeric;
  v_total numeric;
  v_capital_take numeric;
  v_surcharge_take numeric;
  v_next_capital numeric;
  v_next_late numeric;
  v_next_surcharge numeric;
  v_capital_paid numeric := 0;
  v_surcharge_paid numeric := 0;
  v_should numeric;
  v_imputations jsonb := '[]'::jsonb;
  v_adelanto boolean := false;
  v_payable numeric := 0;
  v_open_capital numeric := 0;
  v_surcharge_due numeric := 0;
  v_advance_due date;
  v_last_due date;
  v_today date;
  v_paid_reason text;
  v_baked numeric := 0;
  v_schedule_surcharge numeric := 0;
  v_sched_due text;
  v_sched_late numeric;
  v_discount numeric := 0;
  v_isolate_unassigned_history boolean := false;
  -- CAJA_CREDITO_TARIFA_V1
  v_credit numeric;
  v_credit_proof jsonb;
  v_canonical boolean;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para registrar el cobro.';
  end if;
  if p_member_id is null then
    raise exception 'Falta el socio.';
  end if;
  if p_importe is null or p_importe < 0 then
    raise exception 'Importe de cobro inválido.';
  end if;
  if coalesce(btrim(p_idempotency_key), '') = '' then
    raise exception 'Falta la clave del cobro.';
  end if;
  if coalesce(p_periodos->>'waiveSurcharge', '') in ('true', 't', '1')
     or coalesce(nullif(p_periodos->>'waivedSurcharge', '')::numeric, 0) > 0 then
    raise exception 'El recargo no se perdona al cobrar.';
  end if;

  select * into v_member
  from public.members
  where id = p_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio.';
  end if;

  if jsonb_typeof(p_periodos) = 'array' then
    v_due_ons := p_periodos;
  elsif jsonb_typeof(p_periodos) = 'object' then
    v_due_ons := coalesce(p_periodos->'dueOns', p_periodos->'periods', '[]'::jsonb);
  end if;
  if jsonb_typeof(v_due_ons) <> 'array' then
    v_due_ons := '[]'::jsonb;
  end if;

  for v_item in select value from jsonb_array_elements(v_due_ons)
  loop
    v_due := left(coalesce(v_item->>'dueOn', v_item->>'date', trim(both '"' from v_item::text)), 10);
    if v_due ~ '^\d{4}-\d{2}-\d{2}$' then
      v_months := array_append(v_months, left(v_due, 7));
    end if;
  end loop;

  select * into v_payment
  from public.member_payments
  where meta->>'idempotencyKey' = p_idempotency_key
  limit 1;

  if found then
    if v_payment.member_id is distinct from p_member_id or v_payment.amount<>round(p_importe,2)
      or coalesce(v_payment.meta->>'status','paid') in ('void','cancelled')
      or coalesce(v_payment.meta->>'voidedAt','')<>'' then
      raise exception 'La clave del cobro ya corresponde a otra operación o a un cobro anulado.';
    end if;
    if v_payment.meta ? 'collectionRequest' then
      if v_payment.meta->'collectionRequest' is distinct from app_private.caja_collection_request(p_member_id,p_importe,p_periodos) then
        raise exception 'El reintento cambió los datos financieros del cobro.';
      end if;
      return app_private.caja_collection_reply(v_payment,true);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end if;

  -- Cuota social y tenis se cobran juntos con dos destinos contables.
  -- Otros servicios siguen en sus módulos hasta habilitar el pago agrupador.
  if jsonb_typeof(p_periodos)='object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones',
       'actividad','actividades','otros','otro') then
      raise exception 'Este servicio necesita su imputación de origen, no un cobro social.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount','')::numeric,0)>0.009
       and coalesce(nullif(p_periodos->>'tennisAmount','')::numeric,0)>0.009 then
      if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) not in
         ('all','social_tenis') then
        raise exception 'Un cobro conjunto requiere identificar ambos conceptos.';
      end if;
      if jsonb_typeof(p_periodos->'tennisPeriodDueOns') is distinct from 'array'
         or jsonb_array_length(p_periodos->'tennisPeriodDueOns')=0 then
        raise exception 'Falta desglosar los meses de tenis del cobro único.';
      end if;
      if abs(round(
        (p_periodos->>'socialAmount')::numeric
        + (p_periodos->>'tennisAmount')::numeric
        - p_importe
        - coalesce(nullif(p_periodos->>'discount','')::numeric,0)
        - coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0)
      ,2))>0.01 then
        raise exception 'El total del cobro debe coincidir con social y tenis.';
      end if;
    elsif jsonb_typeof(p_periodos->'tennisPeriodDueOns')='array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns')>0
       and lower(btrim(coalesce(p_periodos->>'chargeScope','social'))) not in
          ('abono_tenis','addon','tenis') then
      raise exception 'La cuota social y tenis requieren un desglose conjunto.';
    end if;
  end if;

  v_today := public.club_today();
  begin
    if coalesce(p_periodos->>'paidAt', '') ~ 'T' then
      v_paid := (timezone(
        'America/Argentina/Buenos_Aires',
        (p_periodos->>'paidAt')::timestamptz
      ))::date;
    else
      v_paid := nullif(left(coalesce(p_periodos->>'paidAt', ''), 10), '')::date;
    end if;
  exception when others then
    v_paid := null;
  end;
  v_paid := coalesce(v_paid, v_today);
  if v_paid > v_today then
    raise exception 'La fecha de cobro no puede ser futura.';
  end if;
  if v_paid < v_today then
    if not (
      public.user_has_role('superadmin')
      or public.user_has_role('accountant')
    ) then
      raise exception 'Solo superadmin o contador pueden antedatar el cobro.';
    end if;
    v_paid_reason := btrim(coalesce(
      p_periodos->>'paidAtReason',
      p_periodos->>'backdateReason',
      ''
    ));
    if char_length(v_paid_reason) < 8 then
      raise exception 'Falta el motivo del cobro antedatado (mínimo 8 caracteres).';
    end if;
  end if;
  v_method := nullif(btrim(coalesce(p_periodos->>'method', '')), '');
  v_concept := nullif(btrim(coalesce(p_periodos->>'concept', '')), '');
  v_receipt := nullif(btrim(coalesce(p_periodos->>'receiptNumber', '')), '');
  v_quota := nullif(p_periodos->>'quota', '')::numeric;
  v_surcharge := coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0);
  -- descuento de mostrador: monto, con detalle. No reescribe la cuota.
  v_discount := round(coalesce(nullif(p_periodos->>'discount', '')::numeric, 0), 2);
  if v_discount < 0 then
    raise exception 'El descuento no puede ser negativo.';
  end if;
  if v_discount > 0 and char_length(btrim(coalesce(p_periodos->>'discountDetail', ''))) < 3 then
    raise exception 'Falta el detalle del descuento.';
  end if;
  if nullif(p_periodos->>'nextDueDate', '') ~ '^\d{4}-\d{2}-\d{2}$' then
    v_next_due := (p_periodos->>'nextDueDate')::date;
  end if;

  v_meta := jsonb_strip_nulls(jsonb_build_object(
    'idempotencyKey', p_idempotency_key,
    'periodDueOns', v_due_ons,
    'balanceBefore', nullif(p_periodos->>'balanceBefore', '')::numeric,
    'balanceRemaining', nullif(p_periodos->>'balanceRemaining', '')::numeric,
    'creditLeftover', nullif(p_periodos->>'creditLeftover', '')::numeric,
    'methodLabel', nullif(btrim(coalesce(p_periodos->>'methodLabel', '')), ''),
    'nextDueBefore', nullif(p_periodos->>'nextDueBefore', ''),
    'lastPaymentBefore', nullif(p_periodos->>'lastPaymentBefore', ''),
    'paidAt', p_periodos->>'paidAt',
    'time', p_periodos->>'time',
    'quota', v_quota,
    'surcharge', v_surcharge,
    'waiveSurcharge', p_periodos->>'waiveSurcharge',
    'waivedSurcharge', nullif(p_periodos->>'waivedSurcharge', '')::numeric,
    'creditApplied', nullif(p_periodos->>'creditApplied', '')::numeric,
    'bank', p_periodos->>'bankName',
    'bankId', p_periodos->>'bankId',
    'receiptName', p_periodos->>'receiptName',
    'receiptPath', p_periodos->>'receiptPath',
    'receiptBucket', p_periodos->>'receiptBucket',
    'receiptMime', p_periodos->>'receiptMime',
    'receiptSize', nullif(p_periodos->>'receiptSize', '')::numeric,
    'paymentPlanId', p_periodos->>'paymentPlanId',
    'paymentPlanLabel', p_periodos->>'paymentPlanLabel',
    'paymentSplits', p_periodos->'paymentSplits',
    'paidAtReason', nullif(v_paid_reason, ''),
    'paidAtServerDate', to_char(v_today, 'YYYY-MM-DD'),
    'discount', case when v_discount > 0 then v_discount else null end,
    'discountDetail', case when v_discount > 0 then nullif(btrim(coalesce(p_periodos->>'discountDetail', '')), '') else null end,
    'importSource', nullif(btrim(coalesce(p_periodos->>'importSource', '')), '')
  ));
  v_meta := coalesce(v_meta, '{}'::jsonb) || public.cobro_periodos_pos_meta(p_periodos)
    || jsonb_strip_nulls(jsonb_build_object(
      'chargeScope', nullif(p_periodos->>'chargeScope', ''),
      'socialAmount', nullif(p_periodos->>'socialAmount','')::numeric,
      'tennisAmount', nullif(p_periodos->>'tennisAmount','')::numeric,
      'addonPeriodDueOns', p_periodos->'tennisPeriodDueOns'
    ));


  if lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','addon','tenis') then
    v_meta:=(v_meta-'periodDueOns'-'periodAdjustments')||jsonb_build_object('addonPeriodDueOns',v_due_ons);
  end if;
  v_old := coalesce(v_member.outstanding_balance, 0);
  -- CAJA_SOLO_MESES_V1: no dejar que el saldo de apertura absorba una cuota.
  v_isolate_unassigned_history := cardinality(v_months)>0 and exists (
    select 1 from public.fee_ledger_lines f
    where f.member_number=v_member.member_number and f.line_date is null and f.pending>0.009
      and (lower(coalesce(f.source,'')) like 'connect_admin_reconciliation%'
        or lower(coalesce(f.type_label,'')) like '%ajuste administrativo%')
      and lower(concat_ws(' ',f.type_label,f.source,f.description)) !~ 'tenis|reclasific|contraajuste|sin ingreso|imputed'
      and lower(coalesce(f.type_label,'')) !~ 'recargo|inter[eé]s|cuota|pago|abono'
  );
  if v_isolate_unassigned_history and '1900-01'=any(v_months) then
    raise exception 'Seleccioná cuotas con mes identificado.';
  end if;

  v_credit:=coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0);
  v_credit_proof:=app_private.caja_credit_proof(v_member,v_credit);
  v_canonical:=app_private.caja_use_canonical_path(p_member_id,p_periodos);
  if v_canonical then
    v_meta:=v_meta||jsonb_build_object('creditConsumption',v_credit_proof,
      'collectionRequest',app_private.caja_collection_request(p_member_id,p_importe,p_periodos));
  end if;


  v_adelanto := lower(coalesce(p_periodos->>'adelanto', '')) in ('true', 't', '1');
  if coalesce((p_periodos->>'tennisAmount')::numeric,0)>0 then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,(p_periodos->>'socialAmount')::numeric);
  elsif lower(coalesce(p_periodos->>'chargeScope','')) not in ('abono_tenis','addon','tenis') then
    perform public.cobro_assert_due_ons_collectable(p_member_id,v_due_ons,p_periodos,p_importe);
  end if;

  select coalesce(sum(capital_open), 0),
         coalesce(sum(
           case
             when v_today > due_on and due_on > date '1900-01-10'
               then public.cobro_period_surcharge_open(member_id, due_on, late_base, capital_open, v_today)
             else 0
           end
         ), 0)
    into v_open_capital, v_surcharge_due
  from public.member_dues_periods
  where member_id = p_member_id
    and capital_open > 0;

  
  v_baked := 0; -- No se permite cancelar deuda a partir de una diferencia calculada por el frontend
  if v_baked < 0 then
    v_baked := 0;
  end if;
  v_schedule_surcharge := 0;
  if not exists (
    select 1 from public.member_dues_periods
    where member_id = p_member_id and capital_open > 0
  ) then
    for v_item in
      select value
      from jsonb_array_elements(coalesce(p_periodos->'schedule', '[]'::jsonb))
    loop
      v_sched_due := left(coalesce(v_item->>'dueOn', ''), 10);
      v_sched_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_sched_due ~ '^\d{4}-\d{2}-\d{2}$'
         and v_sched_due::date > date '1900-01-10'
         and v_today > v_sched_due::date
         and (v_sched_late > 0 or (v_sched_due >= '2026-10-10' and coalesce((v_item->>'capital')::numeric, 0) > 0)) then
        if v_sched_late <= 0 then
          v_sched_late := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        end if;
        v_schedule_surcharge := round(
          v_schedule_surcharge + round(v_sched_late * 0.10, 2),
          2
        );
      end if;
    end loop;
  end if;

  if public.dues_method_skips_surcharge(v_method)
     or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then
    v_surcharge_due := 0;
    v_schedule_surcharge := 0;
    v_surcharge := 0;
  end if;

  v_payable := round(
    greatest(v_old, public.cobro_schedule_tariff_capital(coalesce(p_periodos->'schedule', '[]'::jsonb)), 0)
    + greatest(
      v_surcharge_due,
      v_schedule_surcharge,
      coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0)
    ),
    2
  );

  if round(p_importe, 2) > v_payable + 0.01 then
    v_adelanto := true;
  end if;

  begin
    insert into public.member_payments (
      member_id, amount, paid_at, method, concept, period_label, receipt_number, recorded_by, meta
    ) values (
      p_member_id, round(p_importe, 2), v_paid, v_method,
      coalesce(v_concept, 'Cuota social'),
      nullif(array_to_string(v_months, ', '), ''),
      v_receipt, auth.uid(), v_meta
    )
    returning * into v_payment;
  exception
    when unique_violation then
    select * into v_payment
    from public.member_payments
    where meta->>'idempotencyKey' = p_idempotency_key
    limit 1;
    if not found then
      raise;
    end if;
    if v_payment.member_id is distinct from p_member_id or v_payment.amount<>round(p_importe,2)
      or (v_payment.meta ? 'collectionRequest' and v_payment.meta->'collectionRequest'
        is distinct from app_private.caja_collection_request(p_member_id,p_importe,p_periodos)) then
      raise exception 'La clave del cobro ya corresponde a otra operación.';
    end if;
    if v_payment.meta ? 'collectionRequest' then return app_private.caja_collection_reply(v_payment,true); end if;

    select coalesce(jsonb_agg(jsonb_build_object(
      'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
      'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
    ) order by i.due_on), '[]'::jsonb)
      into v_imputations
    from public.dues_imputations i
    where i.payment_id = v_payment.id and i.voided_at is null;
    return jsonb_build_object(
      'payment', to_jsonb(v_payment),
      'outstandingBalance', v_member.outstanding_balance,
      'nextDueDate', v_member.next_due_date,
      'imputations', v_imputations,
      'idempotent', true
    );
  end;

  if v_canonical then
    if p_idempotency_key not like 'cobro:%' then raise exception 'El cobro requiere una referencia de Caja.'; end if;
    v_meta:=app_private.caja_aplicar_conceptos(v_payment,p_periodos,v_old);
    select * into strict v_payment from public.member_payments where id=v_payment.id;
    perform app_private.caja_asiento_conceptos(v_payment,p_periodos);
    select * into strict v_payment from public.member_payments where id=v_payment.id;
    return app_private.caja_collection_reply(v_payment,false);
  end if;

  if v_old > 0 and not exists (
    select 1 from public.member_dues_periods where member_id = p_member_id
  ) then
    v_left := v_old;
    if not v_isolate_unassigned_history and coalesce(v_baked, 0) <= 0.01
       and coalesce(v_quota, 0) > 0
       and v_old > coalesce(v_quota, 0)
       and round(v_old - v_quota, 2) <= round(coalesce(v_surcharge, 0), 2) + 0.01
       and public.cobro_schedule_or_months(
         coalesce(p_periodos->'schedule', '[]'::jsonb),
         v_due_ons, v_quota, v_surcharge, v_today, p_importe
       ) is distinct from coalesce(p_periodos->'schedule', '[]'::jsonb) then
      v_baked := round(v_old - v_quota, 2);
    end if;
    for v_item in
      select value
      from jsonb_array_elements(public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ))
      order by value->>'dueOn'
    loop
      exit when v_left <= 0;
      v_due := left(coalesce(v_item->>'dueOn', ''), 10);
      if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
        continue;
      end if;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
      if v_cap <= 0 then
        continue;
      end if;
      v_late := round(coalesce(nullif(v_item->>'lateBase', '')::numeric, case when coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then coalesce((v_item->>'capital')::numeric, 0) else 0 end), 2);
      if v_late <= 0 and v_today > v_due::date and coalesce(nullif(p_periodos->>'surcharge', '')::numeric, 0) > 0 then
        v_late := v_cap;
      end if;
      v_take := least(v_cap, v_left);
      if v_cap > 0 then
        v_late := round(v_late * v_take / v_cap, 2);
      end if;
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, v_due::date, v_take, v_take, greatest(v_late, 0))
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital,
          late_base = public.member_dues_periods.late_base + excluded.late_base;
      v_left := round(v_left - v_take, 2);
    end loop;
    if not v_isolate_unassigned_history and v_left > 0 and abs(v_left - v_baked) > 0.01 then
      insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
      values (p_member_id, date '1900-01-10', v_left, v_left, 0)
      on conflict (member_id, due_on) do update
      set capital = public.member_dues_periods.capital + excluded.capital,
          capital_open = public.member_dues_periods.capital_open + excluded.capital;
    end if;
  end if;

  v_cash := round(p_importe + v_discount, 2);
  if v_old > 0 then
    declare
      v_declared text;
      v_open_n int;
      v_from date;
      v_open numeric;
    begin
      if jsonb_typeof(v_due_ons) = 'array' and jsonb_array_length(v_due_ons) = 1 then
        v_declared := left(coalesce(
          v_due_ons->0->>'dueOn',
          v_due_ons->0->>'date',
          trim(both '"' from (v_due_ons->0)::text)
        ), 10);
        if v_declared ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           and v_declared::date >= v_today then
          select count(*) into v_open_n
          from public.member_dues_periods
          where member_id = p_member_id and capital_open > 0;
          if v_open_n = 1 then
            select due_on, capital_open into v_from, v_open
            from public.member_dues_periods
            where member_id = p_member_id and capital_open > 0;
            if (not v_isolate_unassigned_history or v_from>date '1900-01-10') and v_from < v_declared::date
               and abs(v_open - round(p_importe + v_discount, 2)) <= 0.01
               and not exists (
                 select 1 from public.member_dues_periods
                 where member_id = p_member_id and due_on = v_declared::date
               ) then
              update public.member_dues_periods
              set due_on = v_declared::date,
                  late_base = 0
              where member_id = p_member_id and due_on = v_from;
            end if;
          end if;
        end if;
      end if;
    end;

    -- cobro_filter_marked_months
    if cardinality(v_months) > 0 then
      for v_item in
        select value
        from jsonb_array_elements(public.cobro_schedule_or_months(
          coalesce(p_periodos->'schedule', '[]'::jsonb),
          v_due_ons, v_quota, v_surcharge, v_today, p_importe
        ))
        order by value->>'dueOn'
      loop
        v_due := left(coalesce(v_item->>'dueOn', ''), 10);
        if v_due !~ '^\d{4}-\d{2}-\d{2}$' then
          continue;
        end if;
        if to_char(v_due::date, 'YYYY-MM') <> all (v_months) then
          continue;
        end if;
        v_cap := round(coalesce((v_item->>'capital')::numeric, 0), 2);
        if v_cap <= 0 then
          continue;
        end if;
        v_late := round(coalesce((v_item->>'lateBase')::numeric, 0), 2);
        insert into public.member_dues_periods (member_id, due_on, capital, capital_open, late_base)
        values (p_member_id, v_due::date, v_cap, v_cap, greatest(v_late, 0))
        on conflict (member_id, due_on) do update
        set capital = greatest(public.member_dues_periods.capital, excluded.capital),
            capital_open = greatest(public.member_dues_periods.capital_open, excluded.capital_open),
            late_base = greatest(public.member_dues_periods.late_base, excluded.late_base);
      end loop;
    end if;

    perform public.cobro_expand_periods_from_schedule(
      p_member_id,
      public.cobro_schedule_or_months(
        coalesce(p_periodos->'schedule', '[]'::jsonb),
        v_due_ons, v_quota, v_surcharge, v_today, p_importe
      ),
      case when cardinality(v_months) > 0 then v_months else null end
    );

    for v_period in
      select * from public.member_dues_periods
      where member_id = p_member_id and capital_open > 0
        and (
          cardinality(v_months) = 0
          or (not v_isolate_unassigned_history and due_on <= date '1900-01-10')
          or to_char(due_on, 'YYYY-MM') = any (v_months)
        )
      order by due_on
      for update
    loop
      exit when v_cash <= 0;
      v_surcharge_open := case
        when public.dues_method_skips_surcharge(v_method)
          or coalesce(p_periodos->>'skipSurcharge', '') in ('true', 't', '1') then 0
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then public.cobro_period_surcharge_open(p_member_id, v_period.due_on, v_period.late_base, v_period.capital_open, v_today) /* Desde octubre la cuota abierta también lleva 10 */
        else 0
      end;
      if v_period.capital_open <= 0 and v_surcharge_open <= 0 then
        continue;
      end if;
      -- Primero entra la cuota. El 10 % solo si sobra plata.
      v_capital_take := least(v_cash, v_period.capital_open);
      v_surcharge_take := least(
        greatest(0, round(v_cash - v_capital_take, 2)),
        v_surcharge_open
      );
      v_take := round(v_capital_take + v_surcharge_take, 2);
      if v_take <= 0 then
        continue;
      end if;
      v_next_capital := greatest(0, round(v_period.capital_open - v_capital_take, 2));
      if v_period.capital_open > 0 then
        v_next_late := round(v_period.late_base * v_next_capital / v_period.capital_open, 2);
      else
        v_next_late := 0;
      end if;
      v_next_surcharge := case
        when v_today > v_period.due_on and v_period.due_on > date '1900-01-10'
          then round(v_next_late * 0.10, 2)
        else 0
      end;
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken
      ) values (
        v_payment.id, p_member_id, v_period.due_on,
        v_capital_take, v_surcharge_take,
        v_next_capital, v_next_surcharge,
        greatest(0, round(v_period.late_base - v_next_late, 2))
      );
      update public.member_dues_periods
      set capital_open = v_next_capital, late_base = v_next_late
      where member_id = p_member_id and due_on = v_period.due_on;
      v_capital_paid := round(v_capital_paid + v_capital_take, 2);
      v_surcharge_paid := round(v_surcharge_paid + v_surcharge_take, 2);
      v_cash := round(v_cash - v_take, 2);
    end loop;
  end if;

  v_cover := round(v_capital_paid + v_surcharge_paid, 2);
  if v_cover <= 0 then
    v_cover := round(coalesce(v_quota, 0) + coalesce(v_surcharge, 0), 2);
  end if;
  if v_cover <= 0 then
    v_cover := round(p_importe, 2);
  end if;

  if cardinality(v_months) > 0 then
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric,0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric,0) > 0.009 then
      -- Una operación, dos conceptos. El cargo social y su mora no incluyen tenis.
      -- El auxiliar social refleja capital, no la mora cobrada.
      v_cover := round(greatest(0,
        (p_periodos->>'socialAmount')::numeric - v_surcharge_paid),2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL')
          and type_label not ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
      v_cover := round((p_periodos->>'tennisAmount')::numeric,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    elsif lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
      -- Solo tenis: se aplica únicamente al auxiliar deportivo.
      v_cover := round(p_importe,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    else
      -- Compatibilidad: cobros de un solo concepto existentes mantienen su circuito.
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    end if;
  end if;

  select outstanding_balance into v_now from public.members where id = p_member_id;
  if v_old > 0 then
    v_should := round(v_old - v_capital_paid, 2);
    if v_baked > 0.01 and v_capital_paid + 0.01 >= round(v_old - v_baked, 2) then
      v_should := round(v_should - least(v_baked, greatest(v_should, 0)), 2);
    end if;
    v_should := greatest(0, v_should);
  else
    v_should := coalesce(v_now, 0);
  end if;

  if round(coalesce(v_should, 0) - coalesce(v_now, 0), 2) <> 0 then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (
      p_member_id,
      round(v_should - coalesce(v_now, 0), 2),
      'payment_adjust',
      'impute:' || p_idempotency_key
    );
  end if;


  if round(v_cash, 2) > 0.01 then
    for v_item in
      select jsonb_build_object('id', id, 'capital', capital, 'surcharge', surcharge)
      from public.dues_imputations
      where payment_id = v_payment.id
        and voided_at is null
        and due_on > date '1900-01-10'
        and due_on < v_today and not public.cobro_due_is_frozen(p_member_id, due_on)
      order by due_on
    loop
      exit when v_cash <= 0.01;
      v_cap := round(coalesce((v_item->>'capital')::numeric, 0) * 0.10, 2)
        - round(coalesce((v_item->>'surcharge')::numeric, 0), 2);
      if v_cap > 0.01 then
        v_take := least(v_cash, v_cap);
        update public.dues_imputations
        set surcharge = round(surcharge + v_take, 2)
        where id = (v_item->>'id')::uuid;
        v_surcharge_paid := round(v_surcharge_paid + v_take, 2);
        v_cash := round(v_cash - v_take, 2);
      end if;
    end loop;
  end if;

  -- Un descuento administrativo no es efectivo ni puede generar saldo a favor.
  if v_discount > 0 then
    v_cash := least(v_cash, greatest(0, round(p_importe - v_capital_paid - greatest(0, v_surcharge_paid - v_discount), 2)));
  end if;

  v_cash := public.cobro_apply_social_advance(
    p_member_id,
    v_payment.id,
    v_cash,
    coalesce(p_periodos->'schedule', '[]'::jsonb),
    v_paid
  );

  if round(v_cash, 2) > 0.01 then

    v_adelanto := true;
    select max(due_on) into v_last_due
    from public.member_dues_periods
    where member_id = p_member_id
      and due_on > date '1900-01-10';
    if v_last_due is null then
      if extract(day from v_paid) <= 10 then
        v_advance_due := (date_trunc('month', v_paid))::date + 9;
      else
        v_advance_due := (date_trunc('month', v_paid) + interval '1 month')::date + 9;
      end if;
    else
      v_advance_due := (date_trunc('month', v_last_due) + interval '1 month')::date + 9;
    end if;
    -- recovery_unallocated_v1: usar la ruta existente de crédito libre, no asignar un mes excluido.
    if v_advance_due > public.cobro_current_month_due(v_today)
       or app_private.social_recovery_period_blocked(v_member.meta,v_advance_due) then
      v_advance_due := null;
    else
      insert into public.dues_imputations (
        payment_id, member_id, due_on, capital, surcharge,
        capital_open, surcharge_open, late_base_taken, kind
      ) values (
        v_payment.id, p_member_id, v_advance_due,
        round(v_cash, 2), 0, 0, 0, 0, 'adelanto'
      );
    end if;
    -- Si se imputó el anticipo a un período, no registrar un segundo crédito libre.
    if v_advance_due is null then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      values (p_member_id, round(-v_cash, 2), 'adelanto', 'adelanto:' || v_payment.id::text);
    end if;
    update public.member_payments
    set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
      'adelanto', true,
      'advanceDueOn', v_advance_due
    )
    where id = v_payment.id;
    v_cash := 0;
  end if;

  select min(due_on) into v_open_due
  from public.member_dues_periods
  where member_id = p_member_id and capital_open > 0 and due_on > date '1900-01-10';

  update public.member_payments
  set period_label = coalesce(
        case when cardinality(v_months) > 0 then (
          select string_agg(to_char((m || '-01')::date, 'MM/YYYY'), ', ' order by m)
          from unnest(v_months) as m
        ) else null end,
        (
          select string_agg(
            case when i.due_on <= date '1900-01-10' then 'Saldo anterior' else to_char(i.due_on, 'MM/YYYY') end,
            ', ' order by i.due_on)
          from public.dues_imputations i
          where i.payment_id = v_payment.id and i.voided_at is null
            and coalesce(i.kind, 'cobro') is distinct from 'adelanto'
        ),
        period_label
      ),
      meta = meta || jsonb_build_object('quota', v_capital_paid, 'surcharge', v_surcharge_paid)
  where id = v_payment.id
  returning * into v_payment;

  update public.members
  set next_due_date = public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, case when v_advance_due is not null and v_advance_due <= public.cobro_current_month_due(v_today) then v_advance_due else null end, v_next_due, next_due_date)),
      overdue_since = case when coalesce(v_should, 0) <= 0 then null else overdue_since end,
      meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('lastPaymentDate', to_char(v_paid, 'YYYY-MM-DD')) || case when v_baked > 0.01 and coalesce(v_should, 0) <= 0.01 then jsonb_build_object('unpaidCapital', 0, 'unpaidSurcharges', 0, 'unpaidInterest', 0, 'unallocatedBalance', 0) else '{}'::jsonb end || case when v_open_due is null then jsonb_build_object('duesOpenPeriods', '[]'::jsonb, 'unpaidCapital', 0) else '{}'::jsonb end
  where id = p_member_id
  returning outstanding_balance into v_new;

  select coalesce(jsonb_agg(jsonb_build_object(
    'dueOn', i.due_on, 'capital', i.capital, 'surcharge', i.surcharge,
    'capitalOpen', i.capital_open, 'surchargeOpen', i.surcharge_open
  ) order by i.due_on), '[]'::jsonb)
    into v_imputations
  from public.dues_imputations i
  where i.payment_id = v_payment.id and i.voided_at is null;

  return jsonb_build_object(
    'payment', to_jsonb(v_payment),
    'outstandingBalance', v_new,
    'nextDueDate', public.cobro_next_due_after_advance(p_member_id, coalesce(v_open_due, v_next_due, v_member.next_due_date)),
    'imputations', v_imputations,
    'idempotent', false
  );
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."registrar_cobro"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."registrar_cobro"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."registrar_cobro"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text) TO "service_role";

CREATE OR REPLACE FUNCTION public.registrar_cobro_pos(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text, p_journal jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_periodos jsonb := coalesce(p_periodos, '{}'::jsonb);
  v_method text;
  v_auth jsonb;
  v_cobro jsonb;
  v_payment_id uuid;
  v_payment public.member_payments%rowtype;
  v_journal jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_cash numeric;
  v_discount numeric;
  v_financing numeric := 0;
  v_mode text := 'issuer_keeps';
  v_card_account text;
  v_resolved_account text;
  v_is_pos boolean := false;
  v_split jsonb;
  v_splits jsonb;
  v_auth_splits jsonb := '[]'::jsonb;
  v_imp_capital numeric := 0;
  v_imp_surcharge numeric := 0;
  v_claimed_base numeric;
  v_claimed_surcharge numeric;
  v_split_sum numeric := 0;
  v_pos_capital numeric := 0;
  v_split_cap_sum numeric := 0;
  v_split_sur_sum numeric := 0;
  v_split_cap numeric;
  v_split_sur numeric;
  v_split_amt numeric;
  v_client_account text;
  v_existing_meta jsonb;
  -- POS_NET_DISCOUNT_V1
  v_pos_base numeric;
  v_pos_surcharge numeric;
  v_credit numeric;
  v_other_capital numeric;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (public.has_capability('payments.collect') or public.has_capability('members.write')) then
    raise exception 'Sin permiso para cobrar POS.';
  end if;

  v_method := lower(nullif(btrim(coalesce(v_periodos->>'method', '')), ''));
  v_is_pos := v_method in ('tarjeta', 'pos')
    or (
      v_method = 'mixto'
      and exists (
        select 1
        from jsonb_array_elements(coalesce(v_periodos->'paymentSplits', '[]'::jsonb)) s
        where lower(coalesce(s->>'method', '')) in ('tarjeta', 'pos')
      )
    );

  if not v_is_pos then
    raise exception 'registrar_cobro_pos solo admite cobros POS / mixtos con POS.';
  end if;

  if jsonb_typeof(p_journal->'lines') = 'array'
     and jsonb_array_length(p_journal->'lines') > 0 then
    raise exception 'Las líneas del asiento no se aceptan desde el cliente.';
  end if;

  v_periodos := v_periodos - 'cardFinancing' - 'paymentPlanSnapshot';

  -- B15: resolver cuenta POS simple y rechazar journalAccount arbitrario.
  if v_method in ('tarjeta', 'pos') then
    v_card_account := public.pos_resolve_journal_account(v_method, v_periodos->>'bankId');
    v_client_account := nullif(btrim(coalesce(v_periodos->>'journalAccount', '')), '');
    if v_client_account is not null
       and lower(v_client_account) is distinct from lower(v_card_account) then
      raise exception
        'La cuenta contable «%» no está autorizada para POS. Debe ser «%».',
        v_client_account, v_card_account;
    end if;
  end if;

  if v_method = 'mixto' then
    v_splits := coalesce(v_periodos->'paymentSplits', '[]'::jsonb);
    select coalesce(sum((s->>'amount')::numeric), 0)
      into v_split_sum
    from jsonb_array_elements(v_splits) s;
    if abs(round(v_split_sum, 2) - round(p_importe, 2)) > 0.01 then
      raise exception 'Los tramos del pago mixto (%) no coinciden con el cobro (%).',
        to_char(v_split_sum, 'FM999999990.00'),
        to_char(p_importe, 'FM999999990.00');
    end if;
    -- B15: validar cuentas por tramo antes de acreditar.
    for v_split in select value from jsonb_array_elements(v_splits)
    loop
      v_resolved_account := public.pos_resolve_journal_account(
        v_split->>'method',
        v_split->>'bankId'
      );
      v_client_account := nullif(btrim(coalesce(v_split->>'journalAccount', '')), '');
      if v_client_account is not null
         and lower(v_client_account) is distinct from lower(v_resolved_account) then
        raise exception
          'La cuenta «%» no está autorizada para el medio %. Debe ser «%».',
          v_client_account, v_split->>'method', v_resolved_account;
      end if;
    end loop;
  end if;

  -- 1) Cobro + imputaciones.
  perform set_config('jockey.caja_pos_autorizado','1',true);
  v_cobro := public.registrar_cobro(p_member_id, p_importe, v_periodos, p_idempotency_key);
  perform set_config('jockey.caja_pos_autorizado','0',true);
  v_payment_id := (v_cobro->'payment'->>'id')::uuid;
  if v_payment_id is null then
    raise exception 'El cobro POS no devolvió id de pago.';
  end if;

  select * into v_payment from public.member_payments where id = v_payment_id;
  v_existing_meta := coalesce(v_payment.meta, '{}'::jsonb);

  -- B17: idempotencia inmutable — no reescribir snapshot ni asiento.
  if coalesce((v_cobro->>'idempotent')::boolean, false) then
    perform public.assert_pos_idempotent_snapshot(
      to_jsonb(v_payment),
      p_importe,
      p_member_id,
      (coalesce(p_periodos, '{}'::jsonb) || coalesce(v_periodos, '{}'::jsonb))
        || jsonb_build_object('method', v_method)
    );

    select jsonb_build_object(
      'entry', to_jsonb(e),
      'lines', coalesce((
        select jsonb_agg(to_jsonb(l) order by l.line_order)
        from public.journal_lines l where l.journal_entry_id = e.id
      ), '[]'::jsonb),
      'idempotent', true
    )
      into v_journal
    from public.journal_entries e
    where e.source_module = 'cuotas'
      and e.source_id = v_payment_id
      and e.voided_at is null
    limit 1;

    -- B18: reintento idempotente exige asiento original; sin él no hay éxito.
    if v_journal is null or nullif(v_journal->'entry'->>'id', '') is null then
      raise exception
        'Integridad POS: el cobro idempotente no tiene asiento contable original.';
    end if;

    return v_cobro || jsonb_build_object(
      'journal', v_journal,
      'cardFinancing', v_existing_meta->'cardFinancing',
      'authorized', true,
      'idempotent', true
    );
  end if;

  -- 2) Imputación bruta preservada; sólo el cupón usa capital y mora netos.
  select coalesce(sum(capital), 0), coalesce(sum(surcharge), 0)
    into v_imp_capital, v_imp_surcharge
  from public.dues_imputations
  where payment_id = v_payment_id and voided_at is null;

  -- Caja guarda tenis en su auxiliar y el desglose canónico del mismo pago.
  -- No volver a sumar tenis cuando el pago no tiene imputaciones sociales.
  v_other_capital := round(coalesce(
    nullif(v_existing_meta->'chargeBreakdown'->>'tennisAmount', '')::numeric, 0), 2);
  if v_imp_capital <= 0 and v_imp_surcharge <= 0 then
    v_imp_capital := round(coalesce(nullif(v_existing_meta->>'quota', '')::numeric, p_importe), 2);
    v_imp_surcharge := round(coalesce(nullif(v_existing_meta->>'surcharge', '')::numeric, 0), 2);
  elsif v_other_capital > 0 then
    v_imp_capital := round(v_imp_capital + v_other_capital, 2);
  end if;

  v_discount := round(coalesce(nullif(v_existing_meta->>'discount', '')::numeric, 0), 2);
  -- El circuito combinado aplica este crédito sobre el capital bruto. El cobro
  -- social ya devuelve su imputación efectiva: no descontar el crédito dos veces.
  v_credit := case when v_other_capital > 0 or v_existing_meta ? 'creditConsumption' then
    round(coalesce(nullif(v_existing_meta->>'creditApplied', '')::numeric, 0), 2) else 0 end;
  if v_discount < 0 or v_credit < 0
     or v_discount + v_credit > v_imp_capital + v_imp_surcharge then
    raise exception 'El descuento y el crédito no pueden superar la deuda imputada.';
  end if;
  -- Un descuento cancela deuda pero no es dinero financiado por la tarjeta.
  -- Reduce primero el capital del cupón y, si lo supera, la mora del cupón.
  v_pos_base := greatest(0, round(v_imp_capital - v_discount - v_credit, 2));
  v_pos_surcharge := greatest(0, round(v_imp_surcharge
    - greatest(0, v_discount + v_credit - v_imp_capital), 2));
  if abs(round(p_importe, 2) - v_pos_base - v_pos_surcharge) > 0.01 then
    raise exception 'El importe POS debe coincidir con la deuda imputada menos el descuento y el crédito.';
  end if;

  if nullif(p_periodos->>'quota', '') is not null
     and abs(round((p_periodos->>'quota')::numeric, 2) - v_imp_capital) > 0.01 then
    raise exception 'La cuota enviada no coincide con el capital bruto imputado.';
  end if;
  if nullif(p_periodos->>'surcharge', '') is not null
     and abs(round((p_periodos->>'surcharge')::numeric, 2) - v_imp_surcharge) > 0.01 then
    raise exception 'La mora enviada no coincide con la mora bruta imputada.';
  end if;
  if nullif(p_periodos->>'financingBase', '') is not null
     and abs(round((p_periodos->>'financingBase')::numeric, 2) - v_pos_base) > 0.01 then
    raise exception 'La base financiable enviada no coincide con el capital neto después del descuento.';
  end if;
  if nullif(p_periodos->>'surchargeAmount', '') is not null
     and abs(round((p_periodos->>'surchargeAmount')::numeric, 2) - v_pos_surcharge) > 0.01 then
    raise exception 'La mora del cupón no coincide con la mora neta después del descuento.';
  end if;

  -- 3) Autorizar plan(es).
  if v_method in ('tarjeta', 'pos') then
    v_auth := public.authorize_pos_card_financing(jsonb_build_object(
      'paymentPlanId', v_periodos->>'paymentPlanId',
      'financingBase', v_pos_base,
      'surchargeAmount', v_pos_surcharge,
      'percent', v_periodos->>'financingPercent',
      'fixedAmount', v_periodos->>'financingFixed',
      'receiptVoucher', v_periodos->>'voucherAmount',
      'receiptParse', v_periodos->'receiptParse',
      'clientCardFinancing', p_periodos->'cardFinancing',
      'authReference', v_periodos->'receiptParse'->>'reference'
    ));
    v_financing := coalesce((v_auth->>'financingAmount')::numeric, 0);
    v_mode := coalesce(v_auth->>'mode', 'issuer_keeps');
    v_periodos := v_periodos || jsonb_build_object(
      'cardFinancing', v_auth,
      'voucherAmount', coalesce(v_auth->>'receiptVoucher', v_auth->>'voucherTotal'),
      'paymentPlanSnapshot', v_auth->'paymentPlanSnapshot',
      'paymentPlanLabel', coalesce(v_periodos->>'paymentPlanLabel', v_auth->>'planLabel'),
      'journalAccount', v_card_account
    );
  else
    -- B16: mixto + mora exige asignación explícita capital/mora por tramo.
    v_splits := coalesce(v_periodos->'paymentSplits', '[]'::jsonb);
    if v_pos_surcharge > 0.009 or exists (
      select 1 from jsonb_array_elements(v_splits) s
      where nullif(s->>'capitalAmount', '') is not null or nullif(s->>'surchargeAmount', '') is not null
    ) then
      for v_split in select value from jsonb_array_elements(v_splits)
      loop
        if nullif(v_split->>'capitalAmount', '') is null
           or nullif(v_split->>'surchargeAmount', '') is null then
          raise exception
            'Pago mixto con mora y POS: cada tramo debe declarar capitalAmount y surchargeAmount. No se financia mora por defecto.';
        end if;
        v_split_cap := round((v_split->>'capitalAmount')::numeric, 2);
        v_split_sur := round((v_split->>'surchargeAmount')::numeric, 2);
        v_split_amt := round(coalesce(nullif(v_split->>'amount', '')::numeric, 0), 2);
        if v_split_cap < 0 or v_split_sur < 0 or v_split_amt <= 0 then
          raise exception 'El capital y la mora de cada tramo deben ser no negativos y el importe positivo.';
        end if;
        if abs(v_split_cap + v_split_sur - v_split_amt) > 0.01 then
          raise exception
            'En el tramo %, capital (%) + mora (%) debe igualar el importe (%).',
            coalesce(v_split->>'method', '?'),
            to_char(v_split_cap, 'FM999999990.00'),
            to_char(v_split_sur, 'FM999999990.00'),
            to_char(v_split_amt, 'FM999999990.00');
        end if;
        v_split_cap_sum := v_split_cap_sum + v_split_cap;
        v_split_sur_sum := v_split_sur_sum + v_split_sur;
      end loop;
      if abs(v_split_cap_sum - v_pos_base) > 0.01
         or abs(v_split_sur_sum - v_pos_surcharge) > 0.01 then
        raise exception
          'La asignación capital/mora de los tramos no cierra con la liquidación (capital %/%, mora %/%).',
          to_char(v_split_cap_sum, 'FM999999990.00'), to_char(v_pos_base, 'FM999999990.00'),
          to_char(v_split_sur_sum, 'FM999999990.00'), to_char(v_pos_surcharge, 'FM999999990.00');
      end if;
    end if;

    for v_split in select value from jsonb_array_elements(v_splits)
    loop
      v_resolved_account := public.pos_resolve_journal_account(
        v_split->>'method',
        v_split->>'bankId'
      );
      if lower(coalesce(v_split->>'method', '')) in ('tarjeta', 'pos') then
        if v_pos_surcharge > 0.009 then
          v_pos_capital := round((v_split->>'capitalAmount')::numeric, 2);
          v_split_sur := round(coalesce(nullif(v_split->>'surchargeAmount', '')::numeric, 0), 2);
        else
          v_pos_capital := round(coalesce(nullif(v_split->>'amount', '')::numeric, 0), 2);
          v_split_sur := 0;
        end if;
        -- Interés solo sobre capital; mora del tramo entra al cupón sin financiarse.
        v_auth := public.authorize_pos_card_financing(jsonb_build_object(
          'paymentPlanId', v_split->>'paymentPlanId',
          'financingBase', v_pos_capital,
          'surchargeAmount', v_split_sur,
          'percent', v_split->>'financingPercent',
          'fixedAmount', v_split->>'financingFixed',
          'receiptVoucher', coalesce(v_split->>'voucherAmount', v_split->'receiptParse'->>'amount'),
          'receiptParse', v_split->'receiptParse',
          'clientCardFinancing', v_split->'cardFinancing'
        ));
        v_split := v_split || jsonb_build_object(
          'cardFinancing', v_auth,
          'voucherAmount', coalesce(v_auth->>'receiptVoucher', v_auth->>'voucherTotal'),
          'paymentPlanSnapshot', v_auth->'paymentPlanSnapshot',
          'journalAccount', v_resolved_account,
          'financingBase', v_pos_capital,
          'capitalAmount', coalesce(nullif(v_split->>'capitalAmount', '')::numeric, v_pos_capital),
          'surchargeAmount', v_split_sur
        );
        if coalesce((v_auth->>'mode'), '') = 'club_keeps' then
          v_financing := v_financing + coalesce((v_auth->>'financingAmount')::numeric, 0);
          v_mode := 'club_keeps';
        end if;
      else
        v_split := v_split || jsonb_build_object('journalAccount', v_resolved_account);
      end if;
      v_auth_splits := v_auth_splits || jsonb_build_array(v_split);
    end loop;
    v_periodos := v_periodos || jsonb_build_object('paymentSplits', v_auth_splits);
  end if;

  update public.member_payments
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
    'cardFinancing', v_periodos->'cardFinancing',
    'voucherAmount', nullif(v_periodos->>'voucherAmount', '')::numeric,
    'paymentPlanSnapshot', v_periodos->'paymentPlanSnapshot',
    'paymentPlanId', v_periodos->>'paymentPlanId',
    'paymentSplits', v_periodos->'paymentSplits',
    'journalAccount', coalesce(v_periodos->>'journalAccount', v_card_account),
    'authorizedByServer', true,
    'financingBase', v_pos_base,
    'surchargeAmount', v_pos_surcharge
  ))
  where id = v_payment_id;

  -- 4) Asiento con cuentas resueltas en servidor (B15).
  v_cash := round(p_importe, 2);
  v_discount := round(coalesce(nullif(v_periodos->>'discount', '')::numeric, 0), 2);
  if v_card_account is null then
    v_card_account := public.pos_resolve_journal_account('tarjeta', null);
  end if;

  if v_method = 'mixto' then
    v_lines := '[]'::jsonb;
    for v_split in select value from jsonb_array_elements(coalesce(v_periodos->'paymentSplits', '[]'::jsonb))
    loop
      v_resolved_account := coalesce(
        nullif(v_split->>'journalAccount', ''),
        public.pos_resolve_journal_account(v_split->>'method', v_split->>'bankId')
      );
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', v_resolved_account,
        'type', 'debit',
        'amount', round(coalesce(nullif(v_split->>'amount', '')::numeric, 0)
          + case
              when lower(coalesce(v_split->>'method', '')) in ('tarjeta', 'pos')
                   and coalesce(v_split->'cardFinancing'->>'mode', '') = 'club_keeps'
              then coalesce((v_split->'cardFinancing'->>'financingAmount')::numeric, 0)
              else 0
            end, 2)
      ));
    end loop;
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)
    ));
    if v_mode = 'club_keeps' and v_financing > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Ingresos por financiación tarjetas', 'type', 'credit', 'amount', v_financing
      ));
    end if;
  elsif v_mode = 'club_keeps' and v_financing > 0.009 then
    v_lines := jsonb_build_array(
      jsonb_build_object('account', v_card_account, 'type', 'debit', 'amount', round(v_cash + v_financing, 2))
    );
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)),
      jsonb_build_object('account', 'Ingresos por financiación tarjetas', 'type', 'credit', 'amount', v_financing)
    );
  else
    v_lines := jsonb_build_array(
      jsonb_build_object('account', v_card_account, 'type', 'debit', 'amount', v_cash)
    );
    if v_discount > 0.009 then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account', 'Descuentos sobre cuotas', 'type', 'debit', 'amount', v_discount
      ));
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account', 'Cuotas Sociales', 'type', 'credit', 'amount', round(v_cash + v_discount, 2)
    ));
  end if;

  if v_credit>0 then
    select jsonb_agg(case when l->>'account'='Cuotas Sociales' and l->>'type'='credit'
      then jsonb_set(l,'{amount}',to_jsonb((l->>'amount')::numeric+v_credit)) else l end order by i)
      into v_lines from jsonb_array_elements(v_lines) with ordinality e(l,i);
    v_lines:=v_lines||jsonb_build_object('account','Cuotas Sociales Cobradas por Adelantado','type','debit','amount',v_credit);
  end if;
  -- Contabilización del mismo pago en dos haberes (solo una entrada bancaria).
  if coalesce(nullif(v_periodos->>'socialAmount','')::numeric,0) > 0.009
     and coalesce(nullif(v_periodos->>'tennisAmount','')::numeric,0) > 0.009 then
    if not exists (
      select 1 from jsonb_array_elements(v_lines) j
      where j->>'account'='Cuotas Sociales' and j->>'type'='credit'
        and coalesce((j->>'amount')::numeric,0) >=
            coalesce((v_periodos->>'tennisAmount')::numeric,0)
    ) then
      raise exception 'No se pudo separar el asiento de cuota social y tenis.';
    end if;
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales'
                  and j.value->>'type'='credit'
           then jsonb_set(j.value,'{amount}',
             to_jsonb(round((j.value->>'amount')::numeric -
               (v_periodos->>'tennisAmount')::numeric,2)))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account','Abonos de Tenis','type','credit',
                         'amount',round((v_periodos->>'tennisAmount')::numeric,2)));
  elsif lower(coalesce(v_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
    -- Tenis por sí solo usa el mismo ingreso y su cuenta propia.
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales' and j.value->>'type'='credit'
           then jsonb_set(j.value,'{account}',to_jsonb('Abonos de Tenis'::text))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
  end if;

  perform set_config('jockey.internal_cuotas_journal', '1', true);

  v_journal := public.post_cuotas_journal_for_payment(
    v_payment_id,
    jsonb_strip_nulls(jsonb_build_object(
      'lines', v_lines,
      'concept', coalesce(p_journal->>'concept', p_journal->>'description', v_periodos->>'concept', 'Cobro cuota social'),
      'date', coalesce(p_journal->>'date', left(coalesce(v_periodos->>'paidAt', ''), 10)),
      'fiscalPeriodId', p_journal->>'fiscalPeriodId',
      'reference', p_journal->>'reference',
      'sourceModule', 'cuotas',
      'sourceId', v_payment_id
    ))
  );

  v_cobro := v_cobro || jsonb_build_object(
    'payment', to_jsonb((select p from public.member_payments p where p.id = v_payment_id))
  );

  return v_cobro || jsonb_build_object(
    'journal', v_journal,
    'cardFinancing', v_periodos->'cardFinancing',
    'authorized', true,
    'idempotent', false
  );
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."registrar_cobro_pos"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text, p_journal jsonb) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."registrar_cobro_pos"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text, p_journal jsonb) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."registrar_cobro_pos"(p_member_id uuid, p_importe numeric, p_periodos jsonb, p_idempotency_key text, p_journal jsonb) TO "service_role";

CREATE OR REPLACE FUNCTION public.reincorporar_socio(p_member_id uuid, p_household_ids uuid[], p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_family_member boolean;
  v_principal_was_operational boolean;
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
  v_principal_was_operational := coalesce((select public.member_is_operational(holder,v_today) from public.members holder where holder.id=p_member_id),false);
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
    if app_private.reinstatement_needs_family_review(v_member) then
      raise exception 'El integrante no tiene un titular familiar válido. Revisá Socios → Revisión vínculos.' using errcode='22023';
    end if;
    if v_id<>p_member_id and v_principal_was_operational and not exists(
      select 1 from public.members holder where holder.id=p_member_id
        and holder.member_number=v_principal and app_private.reinstatement_family_account_clear(holder)) then
      raise exception 'El titular activo tiene deuda exigible: regularizala antes de reincorporar integrantes.' using errcode='22023';
    end if;
    v_family_member := v_id<>p_member_id
      and exists(select 1 from public.members holder where holder.id=p_member_id
        and holder.member_number=v_principal
        and coalesce(nullif(holder.meta->>'familyPrincipalNumber',''),holder.member_number)=v_principal
        and (not v_principal_was_operational or app_private.reinstatement_family_account_clear(holder)))
      and app_private.reinstatement_valid_family_member(v_member,v_principal);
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
       and not v_family_member then
      raise exception 'Queda saldo social sin un acuerdo que autorice la reincorporación.' using errcode = '22023';
    end if;
    if v_family_member and v_balance > 0.01 and v_agreement is null then
      raise exception 'El integrante tiene saldo propio sin un acuerdo.' using errcode = '22023';
    end if;
    if v_agreement is null and not exists (
      select 1 from public.inactive_reinstatement_runs where member_id = v_id
    ) and not v_family_member then
      raise exception 'Falta la regularización o un acuerdo vigente.' using errcode = '22023';
    end if;

    v_month := to_char(v_today, 'YYYY-MM');
    
-- reinstatement_update_next_month_v1
    if extract(day from v_today) > 10 or exists(select 1 from app_private.reinstatement_update_months u where u.member_id=v_id and u.period=v_month) or exists (

      select 1 from public.inactive_reinstatement_periods p
      where p.member_id = v_id and p.period = v_month
    ) then
      v_next := (date_trunc('month', v_today) + interval '1 month' + interval '9 days')::date;
    else
      v_next := (date_trunc('month', v_today) + interval '9 days')::date;
    end if;
    -- Mantener el vencimiento ya liquidado cuando el acuerdo cubre los meses previos.
    if v_member.next_due_date > v_next and exists (
      select 1 from public.inactive_reinstatement_agreements a
      where a.id = v_agreement and a.covered_concept = 'cuota_social'
        and a.approved_on <= v_today and a.valid_from <= v_today
        and a.valid_to >= (date_trunc('month', v_member.next_due_date) - interval '1 day')::date
        and not exists (
          select 1 from generate_series(date_trunc('month', v_next::timestamp),
            date_trunc('month', v_member.next_due_date::timestamp) - interval '1 month', interval '1 month') month_start
          where not (to_char(month_start, 'YYYY-MM') = any(a.covered_periods))
        )
    ) then
      v_next := v_member.next_due_date;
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
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."reincorporar_socio"(p_member_id uuid, p_household_ids uuid[], p_idempotency_key text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."reincorporar_socio"(p_member_id uuid, p_household_ids uuid[], p_idempotency_key text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."reincorporar_socio"(p_member_id uuid, p_household_ids uuid[], p_idempotency_key text) TO "service_role";

CREATE OR REPLACE FUNCTION public.revert_dues_payment(p_payment_id uuid, p_reason text)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  v_entry public.member_dues_entries%rowtype;
  v_balance numeric;
  v_key text;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_meta jsonb;
  v_member_id uuid;
  v_member public.members%rowtype;
  v_next date;
  v_last text;
  v_open_capital numeric := 0;
  v_imp record;
  v_left numeric;
  v_take numeric;
  v_line record;
  v_month text;
  v_member_number text;
begin
  if auth.uid() is null then
    raise exception 'Tenés que estar logueado.';
  end if;
  if not (
    public.has_capability('payments.void')
    or public.has_capability('members.write')
    or public.user_has_role('tesorero')
  ) then
    raise exception 'Sin permiso para anular el cobro.';
  end if;
  if char_length(v_reason) < 8 then
    raise exception 'Falta el motivo de la anulación (mínimo 8 caracteres).';
  end if;

  select meta, member_id into v_meta, v_member_id
  from public.member_payments
  where id = p_payment_id
  for update;

  if not found then
    raise exception 'No se encontró el cobro.';
  end if;
  if coalesce(v_meta->>'status', '') = 'void' or coalesce(v_meta->>'voidedAt', '') <> '' then
    raise exception 'Ese cobro ya está anulado.';
  end if;

  select * into v_member
  from public.members
  where id = v_member_id
  for update;

  if not found then
    raise exception 'No se encontró el socio del cobro.';
  end if;

  v_member_number := coalesce(v_member.member_number::text, '');

  if exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    perform app_private.caja_revertir_conceptos(p_payment_id,v_member,v_reason);
  else
  update public.member_dues_periods p
  set capital_open = round(p.capital_open + i.capital, 2),
      late_base = round(p.late_base + i.late_base_taken, 2)
  from public.dues_imputations i
  where i.payment_id = p_payment_id
    and i.voided_at is null
    and p.member_id = i.member_id
    and p.due_on = i.due_on;

  for v_imp in
    select due_on,
           round(coalesce(capital, 0) + coalesce(surcharge, 0), 2) as cover
    from public.dues_imputations
    where payment_id = p_payment_id
      and voided_at is null
      and due_on > date '1900-01-10'
    order by due_on
  loop
    v_left := greatest(v_imp.cover, 0);
    v_month := to_char(v_imp.due_on, 'YYYY-MM');
    if v_left <= 0.009 or v_member_number = '' then
      continue;
    end if;
    for v_line in
      select id, collected, pending
      from public.fee_ledger_lines
      where member_number = v_member_number
        and collected > 0.009
        and to_char(line_date, 'YYYY-MM') = v_month
      order by line_date desc, id desc
      for update
    loop
      exit when v_left <= 0.009;
      v_take := least(v_line.collected, v_left);
      update public.fee_ledger_lines
      set collected = round(collected - v_take, 2),
          pending = round(pending + v_take, 2),
          collected_at = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at
          end,
          collected_at_label = case
            when round(collected - v_take, 2) <= 0.009 then null
            else collected_at_label
          end
      where id = v_line.id;
      v_left := round(v_left - v_take, 2);
    end loop;
  end loop;

  end if;
  update public.dues_imputations
  set voided_at = now()
  where payment_id = p_payment_id
    and voided_at is null;

  update public.member_payments
  set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object(
    'status', 'void',
    'voidReason', v_reason,
    'voidedAt', now(),
    'voidedBy', auth.uid()
  )
  where id = p_payment_id;

  select * into v_entry
  from public.member_dues_entries
  where source = 'payment:' || p_payment_id::text;

  if found and not exists(select 1 from app_private.caja_detalle_imputado where payment_id=p_payment_id) then
    insert into public.member_dues_entries (member_id, amount, kind, source)
    values (v_entry.member_id, round(-v_entry.amount, 2), 'void', 'void:' || p_payment_id::text)
    on conflict (source) where source <> '' do nothing;

    select meta->>'idempotencyKey' into v_key
    from public.member_payments
    where id = p_payment_id;

    if coalesce(v_key, '') <> '' and exists (
      select 1 from public.member_dues_entries
      where source = 'impute:' || v_key
    ) and not exists (
      select 1 from public.member_dues_entries
      where source = 'void-impute:' || p_payment_id::text
    ) then
      insert into public.member_dues_entries (member_id, amount, kind, source)
      select member_id, round(-amount, 2), 'void', 'void-impute:' || p_payment_id::text
      from public.member_dues_entries
      where source = 'impute:' || v_key;
    end if;
  end if;

  insert into public.member_dues_entries (member_id, amount, kind, source)
  select member_id, round(-amount, 2), 'void', 'void-adelanto:' || p_payment_id::text
  from public.member_dues_entries
  where source = 'adelanto:' || p_payment_id::text
  on conflict (source) where source <> '' do nothing;

  select outstanding_balance into v_balance
  from public.members
  where id = v_member_id;

  select coalesce(sum(capital_open), 0)
    into v_open_capital
  from public.member_dues_periods
  where member_id = v_member_id
    and capital_open > 0.009;

  begin
    if coalesce(nullif(v_meta->>'nextDueBefore', ''), '') ~ '^\d{4}-\d{2}-\d{2}$' then
      v_next := (v_meta->>'nextDueBefore')::date;
    end if;
  exception when others then
    v_next := null;
  end;

  if v_next is null then
    select min(due_on) into v_next
    from public.member_dues_periods
    where member_id = v_member_id
      and capital_open > 0.009
      and due_on > date '1900-01-10';
  end if;

  -- reinstatement_void_anchor_v1: el origen reabierto no reemplaza el mes social actual.
  if exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then
    v_next:=v_member.next_due_date;
  end if;

  v_last := nullif(btrim(coalesce(v_meta->>'lastPaymentBefore', '')), '');
  if v_last is null or v_last = '' then
    select to_char(
      (timezone('America/Argentina/Buenos_Aires', p.paid_at))::date,
      'YYYY-MM-DD'
    )
      into v_last
    from public.member_payments p
    where p.member_id = v_member_id
      and p.id <> p_payment_id
      and coalesce(p.meta->>'status', '') <> 'void'
      and coalesce(p.meta->>'voidedAt', '') = ''
    order by p.paid_at desc nulls last
    limit 1;
  end if;

  update public.members
  set next_due_date = v_next,
      overdue_since = case
        when exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then v_member.overdue_since
        when coalesce(v_balance, 0) <= 0.01 then null
        when v_next is not null and v_next < public.club_today() then v_next
        else overdue_since
      end,
      meta = (coalesce(meta, '{}'::jsonb) - 'lastPaymentDate')
        || case
          when v_last is null then '{}'::jsonb
          else jsonb_build_object('lastPaymentDate', v_last)
        end
        || jsonb_build_object(
          'unpaidCapital', round(greatest(v_open_capital, 0), 2)
        ),
      updated_at = now()
  where id = v_member_id
  returning outstanding_balance into v_balance;

  if v_meta ? 'creditConsumption' then
    perform app_private.caja_refresh_financial_state(v_member_id);
  end if;
  return coalesce(v_balance, 0);
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."revert_dues_payment"(p_payment_id uuid, p_reason text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."revert_dues_payment"(p_payment_id uuid, p_reason text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."revert_dues_payment"(p_payment_id uuid, p_reason text) TO "service_role";

CREATE OR REPLACE FUNCTION public.revisar_integrante_reincorporacion(p_member_id uuid, p_integrante_id uuid, p_promover boolean, p_version_historica text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare h public.members; c public.members; prior text; target text; evidence text; label text;
  a app_private.family_audit_cases%rowtype;
begin
 perform app_private.require_family_auditor();
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict h from public.members where id=p_member_id;
 select * into strict c from public.members where id=p_integrante_id;
 target:=app_private.reinstatement_family_member_tier(app_private.reinstatement_draft_holder(h,p_promover));
 prior:=coalesce(nullif(c.meta->>'familyPrincipalNumber',''),c.member_number);
 if h.id=c.id or prior=h.member_number then raise exception 'Esta ficha ya pertenece al grupo.' using errcode='22023'; end if;
 if exists(select 1 from public.members d where d.id<>c.id and d.meta->>'familyPrincipalNumber'=c.member_number)
    or exists(select 1 from public.member_adherents d where d.member_id=c.id) then
   raise exception 'Esta ficha tiene integrantes a cargo. Revisá su titularidad.' using errcode='22023'; end if;
 if lower(coalesce(c.meta->>'historicalDuplicate','false')) in ('true','1','t')
    or coalesce(nullif(c.meta->>'canonicalMemberNumber',''),c.member_number)<>c.member_number
    or concat_ws(' ',c.meta->>'bajaMotivo',c.meta->>'bajaKind') ~* '(fallec|defunci|difunt)'
    or app_private.reinstatement_has_nonsocial_evidence(c) then
   raise exception 'La ficha requiere revisión antes de incorporarla al grupo.' using errcode='22023'; end if;
 if abs(c.outstanding_balance)>0.009 or abs(public.member_dues_balance(c.id))>0.009
   or exists(select 1 from public.fee_ledger_lines l where l.member_number=c.member_number and abs(l.pending)>0.009)
   or exists(select 1 from public.member_dues_periods p where p.member_id=c.id and p.capital_open>0.009) then
   raise exception 'El integrante tiene saldo o cuotas propias pendientes. Revisá su cuenta.' using errcode='22023'; end if;
 select * into a from app_private.family_audit_cases_for(array[c.id]);
 if p_version_historica is not null then
   if not found or a.version is distinct from p_version_historica or a.candidate is distinct from h.member_number
     or a.block_reason is not null or a.review is not null or a.decision is not null or cardinality(a.signals)=0 then
     raise exception 'La revisión del vínculo histórico cambió o requiere conciliación.' using errcode='40001'; end if;
 elsif prior<>c.member_number or a.review is not null or a.decision is not null or (a.candidate is not null and a.candidate not in (c.member_number,h.member_number))
    or (a.candidate=h.member_number and (a.review is not null or a.decision is not null or a.block_reason is not null)) then
   raise exception 'El vínculo de esta ficha requiere revisar el grupo anterior.' using errcode='22023';
 end if;
 evidence:=app_private.reinstatement_family_quota_evidence(c);
 if c.tier<>target and (c.tier<>'socio_individual' or (evidence is distinct from target and
    (target<>'grupo_familiar_familiar' or public.member_is_dues_exempt(c) or evidence is not null
     or exists(select 1 from jsonb_array_elements_text(coalesce(nullif(c.meta->'cuotaCategories','null'),'[]')) k
       where app_private.reinstatement_category_token(k) not in ('socio_individual','abono_tenis','turf','escuela_tenis_socio','voleibol_socio'))))) then
   raise exception 'Las categorías del integrante y del titular requieren revisión.' using errcode='22023'; end if;
 select t->>'name' into label from public.app_settings s cross join lateral jsonb_array_elements(s.value)t
 where s.key='member_tiers' and t->>'id'=target and t->>'isActive'='true';
 if label is null then raise exception 'La categoría familiar no está vigente en el catálogo.'; end if;
 return jsonb_build_object('id',c.id,'memberNumber',c.member_number,'name',c.full_name,'status',c.status,
   'operational',public.member_is_operational(c,public.club_today()),'eligible',true,'balance',c.outstanding_balance,
   'tier',c.tier,'fromPrincipal',prior,'toTier',target,'toLabel',label,'version',md5(to_jsonb(c)::text),'historyVersion',p_version_historica);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."revisar_integrante_reincorporacion"(p_member_id uuid, p_integrante_id uuid, p_promover boolean, p_version_historica text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."revisar_integrante_reincorporacion"(p_member_id uuid, p_integrante_id uuid, p_promover boolean, p_version_historica text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."revisar_integrante_reincorporacion"(p_member_id uuid, p_integrante_id uuid, p_promover boolean, p_version_historica text) TO "service_role";

CREATE OR REPLACE FUNCTION public.solicitar_anulacion_cobros(p_payment_ids uuid[], p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  pago public.member_payments%rowtype;
  intencion uuid;
  motivo text := btrim(p_reason);
  solicitante uuid := auth.uid();
  revisiones integer := 0;
  bloqueados integer := 0;
  saldos jsonb := '{}'::jsonb;
  recibo uuid;
begin
  if solicitante is null or (public.has_capability('payments.void') or public.has_capability('members.write')
      or public.user_has_role('tesorero')) is not true then
    raise exception 'Sin permiso para solicitar la anulación.' using errcode='42501';
  end if;
  if motivo is null or length(motivo)<8 then raise exception 'Indicá un motivo de al menos 8 caracteres.'; end if;
  if coalesce(cardinality(p_payment_ids),0)=0 or cardinality(p_payment_ids)<>(select count(distinct id) from unnest(p_payment_ids) id)
    then raise exception 'Seleccioná comprobantes válidos sin repetir.'; end if;
  for pago in select p.* from public.member_payments p where p.id=any(p_payment_ids) order by p.id for update loop
    bloqueados:=bloqueados+1;
    if pago.meta->>'status'='void' or nullif(pago.meta->>'voidedAt','') is not null then
      raise exception 'Ese cobro ya está anulado.';
    end if;
    intencion:=app_private.acreditacion_mp_del_recibo(pago);
    if intencion is not null then
      insert into public.mp_dues_void_reviews(payment_id,intent_id,member_number,provider_payment_id,amount,reason,requested_by)
        select pago.id,i.id,m.member_number,i.provider_payment_id,pago.amount,motivo,solicitante
        from public.mp_intents i join public.members m on m.id=i.member_id where i.id=intencion
        on conflict (payment_id) do nothing;
      revisiones:=revisiones+1;
    end if;
  end loop;
  if bloqueados<>cardinality(p_payment_ids) then raise exception 'No se encontró uno de los comprobantes.'; end if;
  if revisiones>0 then
    return jsonb_build_object('status','pending_review','count',revisiones);
  end if;
  foreach recibo in array p_payment_ids loop
    saldos:=saldos || jsonb_build_object(recibo::text,public.revert_dues_payment(recibo,motivo));
  end loop;
  return jsonb_build_object('status','voided','balances',saldos,'operations',(
    select jsonb_object_agg(p.id::text,jsonb_build_object(
      'outstandingBalance',m.outstanding_balance,'nextDueDate',m.next_due_date,
      'lastPaymentDate',m.meta->>'lastPaymentDate',
      'financialState',case when p.meta ? 'creditConsumption' then app_private.caja_financial_state(m.id) else null end,
      'journal',(select jsonb_build_object('entry',to_jsonb(e),'lines',coalesce((select jsonb_agg(to_jsonb(l)
        order by l.line_order) from public.journal_lines l where l.journal_entry_id=e.id),'[]'::jsonb))
        from public.journal_entries e where e.source_module='anulacion_cuotas' and e.source_id=p.id
          and e.status='posted' and e.voided_at is null limit 1)))
    from public.member_payments p join public.members m on m.id=p.member_id where p.id=any(p_payment_ids)));

end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."solicitar_anulacion_cobros"(p_payment_ids uuid[], p_reason text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."solicitar_anulacion_cobros"(p_payment_ids uuid[], p_reason text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."solicitar_anulacion_cobros"(p_payment_ids uuid[], p_reason text) TO "service_role";

CREATE OR REPLACE FUNCTION public.sugerir_integrantes_reincorporacion(p_member_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare h public.members; result jsonb;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict h from public.members where id=p_member_id;
 select coalesce(jsonb_agg(jsonb_build_object(
     'id',c.id,'memberNumber',c.member_number,'name',c.full_name,'status',c.status,
     'bajaFecha',nullif(c.meta->>'bajaFecha',''),'balance',c.outstanding_balance,'method',s.method,
     'otherCandidates',(select count(*) from app_private.family_link_suggestions o
        where o.member_number=s.member_number and o.principal_number<>s.principal_number))
   order by c.full_name, c.member_number),'[]'::jsonb)
   into result
   from app_private.family_link_suggestions s
   join public.members c on c.member_number=s.member_number
  where s.principal_number=h.member_number and c.id<>h.id
    and coalesce(nullif(c.meta->>'familyPrincipalNumber',''),c.member_number)=c.member_number
    and not public.member_is_operational(c,public.club_today());
 return result;
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."sugerir_integrantes_reincorporacion"(p_member_id uuid) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."sugerir_integrantes_reincorporacion"(p_member_id uuid) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."sugerir_integrantes_reincorporacion"(p_member_id uuid) TO "service_role";

CREATE OR REPLACE FUNCTION public.sync_own_dues_standing()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'America/Argentina/Buenos_Aires'
AS $function$
declare
  m public.members%rowtype;
  v_stand jsonb;
  v_next date;
  v_overdue date;
  v_months int := 0;
  v_surcharge numeric := 0;
  v_outstanding numeric := 0;
  v_day int := 10;
  v_last date;
begin
  if auth.uid() is null then
    return null;
  end if;

  select * into m
  from public.members
  where profile_id = auth.uid()
  limit 1;

  if not found then
    return null;
  end if;

  v_outstanding := coalesce(m.outstanding_balance, 0);
  if public.member_is_amet_dues(m) then
    v_day := 18;
  end if;

  select max(p.paid_at)::date into v_last
  from public.member_payments p
  where p.member_id = m.id
    and coalesce(p.meta->>'status', '') not in ('void', 'anulled', 'cancelled');

  if public.member_is_dues_exempt(m) then
    return jsonb_build_object(
      'outstanding', 0,
      'monthsBehind', 0,
      'nextDue', null,
      'overdueSince', null,
      'lastPaymentDate', m.meta->>'lastPaymentDate',
      'monthly', 0,
      'surcharge', 0,
      'payable', 0,
      'dueDay', v_day
    );
  end if;

  v_stand := public.member_social_standing(m.id);
  if coalesce((v_stand->>'hold')::boolean, false) then
    return jsonb_build_object(
      'outstanding', v_outstanding,
      'monthsBehind', 0,
      'nextDue', m.next_due_date,
      'overdueSince', m.overdue_since,
      'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
      'monthly', 0,
      'surcharge', 0,
      'payable', v_outstanding,
      'dueDay', v_day
    );
  end if;

  v_next := (v_stand->>'nextDue')::date;
  v_overdue := nullif(v_stand->>'overdueSince', '')::date;
  v_months := coalesce((v_stand->>'monthsBehind')::int, 0);

  if not public.member_is_amet_dues(m) and v_months > 0 then
    select coalesce(sum(round(p.late_base * 0.10, 2)), 0)
      into v_surcharge
    from public.member_dues_periods p
    where p.member_id = m.id
      and p.capital_open > 0.009
      and p.due_on > date '1900-01-10'
      and p.due_on < public.club_today()
      -- reinstatement_surcharge_v1
      and not app_private.reinstatement_period_financed(m.id,p.due_on)
      and not exists (
        select 1
        from public.member_dues_frozen_periods fp
        join public.member_dues_frozen_agreements fa on fa.id = fp.agreement_id
        where fp.member_id = m.id
          and fp.due_on = p.due_on
          and fa.status = 'active'
      );
  end if;

  if app_private.reinstatement_remaining(m.id)<=0.009 then
  update public.members
  set next_due_date = v_next,
      overdue_since = v_overdue,
      updated_at = now()
  where id = m.id
    and (
      next_due_date is distinct from v_next
      or overdue_since is distinct from v_overdue
    );

  end if;

  return jsonb_build_object(
    'outstanding', v_outstanding,
    'monthsBehind', v_months,
    'nextDue', v_next,
    'overdueSince', v_overdue,
    'lastPaymentDate', coalesce(m.meta->>'lastPaymentDate', v_last::text),
    'monthly', 0,
    'surcharge', coalesce(v_surcharge, 0),
    'payable', round(v_outstanding + coalesce(v_surcharge, 0), 2),
    'dueDay', v_day
  );
end;
$function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."sync_own_dues_standing"() FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."sync_own_dues_standing"() TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."sync_own_dues_standing"() TO "service_role";

CREATE OR REPLACE FUNCTION public.validar_entrada_fiesta(p_payload text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  parts text[];
  reg public.event_registrations;
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  first_day date;
  last_day date;
  info jsonb;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para validar entradas.' using errcode = '42501';
  end if;
  parts := regexp_match(btrim(coalesce(p_payload, '')), '^JCF1\.([0-9a-f-]{36})\.([0-9a-f]{64})$');
  if parts is null then
    return jsonb_build_object('valid', false, 'reason', 'formato');
  end if;

  select * into reg from public.event_registrations where id = parts[1]::uuid for update;
  if not found or reg.ticket_code is null or reg.ticket_code <> parts[2] then
    return jsonb_build_object('valid', false, 'reason', 'no_reconocida');
  end if;

  select * into ev from public.club_events where id = reg.event_id;
  select * into zone from public.club_event_zones where id = reg.zone_id;
  select * into titular from public.members where id = reg.member_id;
  info := jsonb_build_object(
    'registrationId', reg.id, 'eventTitle', ev.title, 'eventStartsAt', ev.starts_at,
    'zoneName', zone.name, 'zoneColor', zone.color, 'seats', reg.guests_count,
    'tables', reg.table_seats,
    'titularName', titular.full_name, 'titularNumber', titular.member_number,
    'attendees', reg.attendees, 'checkedInAt', reg.checked_in_at);

  if reg.status <> 'active' then
    return info || jsonb_build_object('valid', false, 'reason', 'anulada');
  end if;
  first_day := (ev.starts_at at time zone 'America/Argentina/Buenos_Aires')::date;
  last_day := (coalesce(ev.ends_at, ev.starts_at + interval '12 hours') at time zone 'America/Argentina/Buenos_Aires')::date;
  if day < first_day or day > last_day then
    return info || jsonb_build_object('valid', false, 'reason', 'otro_dia');
  end if;
  if reg.checked_in_at is not null then
    return info || jsonb_build_object('valid', false, 'reason', 'usada');
  end if;

  update public.event_registrations set checked_in_at = now(), checked_in_by = actor
    where id = reg.id returning * into reg;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_ingreso', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', reg.guests_count, 'tables', reg.table_seats));
  return info || jsonb_build_object('valid', true, 'checkedInAt', reg.checked_in_at);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."validar_entrada_fiesta"(p_payload text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."validar_entrada_fiesta"(p_payload text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."validar_entrada_fiesta"(p_payload text) TO "service_role";

-- 020_functions_06.sql
CREATE OR REPLACE FUNCTION public.vender_entradas_fiesta(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_quantity integer, p_table integer, p_tenders jsonb, p_total numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  previous public.event_registrations;
  reg public.event_registrations;
  seats integer := p_quantity;
  sold integer;
  total numeric;
  method text;
  tender jsonb;
  tenders jsonb := '[]'::jsonb;
  t_method text;
  amount numeric;
  paid numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  line_no integer := 0;
  target_account uuid;
  account_code text;
  income_id uuid;
  period_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement_id uuid;
  description text;
  v_ticket text;
  v_tables jsonb := '[]'::jsonb;
  tables_text text;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para vender entradas.' using errcode = '42501';
  end if;
  if p_request_id is null or p_event is null or p_zone is null or p_titular is null then
    raise exception 'Faltan datos de la venta.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fiesta:' || p_request_id::text, 0));
  select * into previous from public.event_registrations where request_id = p_request_id;
  if found then
    if previous.registered_by is distinct from actor or previous.event_id <> p_event
       or previous.zone_id is distinct from p_zone or previous.member_id is distinct from p_titular
       or previous.guests_count is distinct from p_quantity then
      raise exception 'Esta operación ya se usó con otros datos.' using errcode = '23505';
    end if;
    return to_jsonb(previous) || jsonb_build_object('alreadyApplied', true);
  end if;

  if seats is null or seats not between 1 and 100 then
    raise exception 'Indicá entre 1 y 100 entradas.' using errcode = '22023';
  end if;

  select * into ev from public.club_events where id = p_event for share;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if ev.status <> 'published' then
    raise exception 'El evento no está abierto a la venta.' using errcode = '22023';
  end if;
  -- El bloqueo de la zona ordena las ventas simultáneas del último lugar y de cada mesa.
  select * into zone from public.club_event_zones where id = p_zone and event_id = ev.id for update;
  if not found then raise exception 'La zona no pertenece a este evento.' using errcode = '22023'; end if;

  select * into titular from public.members where id = p_titular;
  if not found or not public.member_is_operational(titular, day) then
    raise exception 'El socio que compra tiene que estar activo.' using errcode = '22023';
  end if;

  select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
    where r.zone_id = zone.id and r.status = 'active';
  if sold + seats > zone.capacity then
    raise exception '%', case
        when zone.capacity - sold <= 0 then format('La %s está completa.', zone.name)
        when zone.capacity - sold = 1 then format('En la %s queda 1 entrada.', zone.name)
        else format('En la %s quedan %s entradas.', zone.name, zone.capacity - sold) end
      using errcode = '22023';
  end if;

  if zone.tables_count > 0 then
    v_tables := public.fiesta_repartir_mesas(zone.id, titular.id, seats, p_table);
    select string_agg(format('Mesa %s', e->>'table') || case when jsonb_array_length(v_tables) > 1
        then format(' (%s)', e->>'seats') else '' end, ', ')
      into tables_text from jsonb_array_elements(v_tables) e;
  elsif p_table is not null then
    raise exception 'La % no está dividida en mesas.', zone.name using errcode = '22023';
  end if;

  total := seats * zone.price;
  if p_total is distinct from total then
    raise exception 'El importe cambió: son % entradas a % = %. Revisá antes de cobrar.', seats, zone.price, total
      using errcode = '40001';
  end if;

  description := left(format('Fiesta %s · %s%s · %s %s · %s', ev.title, zone.name,
    coalesce(' · ' || tables_text, ''), seats,
    case when seats = 1 then 'entrada' else 'entradas' end, titular.full_name), 240);

  if total > 0 then
    if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders) = 0 then
      raise exception 'Indicá los medios de pago.' using errcode = '22023';
    end if;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
    select coalesce(
      (select c.id from public.chart_of_accounts c where c.id = ev.income_account_id and c.is_active and c.is_postable),
      (select c.id from public.chart_of_accounts c where c.code = '4.1.03' and c.is_active and c.is_postable)
    ) into income_id;
    if income_id is null then raise exception 'Falta la cuenta contable de Eventos y Fiestas.'; end if;

    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, description, 'draft', 'eventos', p_request_id, actor) returning * into journal;
    for tender in select value from jsonb_array_elements(p_tenders) loop
      t_method := tender->>'method';
      if t_method is distinct from 'tarjeta' and tender ? 'cardFinancing' then
        raise exception 'La financiación sólo corresponde a un medio de tarjeta.' using errcode = '22023';
      end if;
      if jsonb_typeof(tender->'amount') is distinct from 'number' then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      amount := (tender->>'amount')::numeric;
      if amount <= 0 or amount <> round(amount, 2) then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      paid := paid + amount;
      extra := 0;
      if t_method = 'efectivo' then
        account_code := '1.1.01';
        cash_total := cash_total + amount;
      elsif t_method = 'tarjeta' then
        account_code := '1.1.09';
        if nullif(tender->>'planId', '') is not null then
          pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId', tender->>'planId', 'dayISO', day,
            'financingBase', amount, 'clientCardFinancing', tender->'cardFinancing',
            'receiptVoucher', tender#>'{cardFinancing,receiptVoucher}',
            'percent', tender#>'{cardFinancing,percent}', 'fixedAmount', tender#>'{cardFinancing,fixedAmount}'));
          if (pos->>'financingAmount')::numeric > 0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
            raise exception 'Confirmá el importe del cupón con financiación.' using errcode = '22023';
          end if;
          if pos->>'mode' = 'club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
          tender := tender || jsonb_build_object('cardFinancing', pos, 'paymentPlanLabel', pos->>'planLabel');
        elsif jsonb_typeof(tender->'cardFinancing') = 'object' then
          raise exception 'Falta el plan del cupón.' using errcode = '22023';
        end if;
      elsif t_method in ('debito', 'transferencia') and tender->>'bankId' in ('macro', 'mercadopago') then
        account_code := case when tender->>'bankId' = 'macro' then '1.1.03' else '1.1.08' end;
      else
        raise exception 'Revisá el medio de pago y la cuenta de destino.' using errcode = '22023';
      end if;
      financing := financing + extra;
      select id into strict target_account from public.chart_of_accounts where code = account_code and is_active and is_postable;
      line_no := line_no + 1;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no, amount + extra, 0, t_method);
      tender := jsonb_strip_nulls(jsonb_build_object('method', t_method, 'amount', amount,
        'bankId', case when t_method in ('debito', 'transferencia') then tender->>'bankId' end,
        'planId', case when t_method = 'tarjeta' then nullif(tender->>'planId', '') end,
        'cardFinancing', case when t_method = 'tarjeta' and nullif(tender->>'planId', '') is not null then tender->'cardFinancing' end,
        'paymentPlanLabel', case when t_method = 'tarjeta' then tender->>'paymentPlanLabel' end));
      tenders := tenders || jsonb_build_array(tender);
    end loop;
    if paid <> total then
      raise exception 'Los medios de pago no suman el total de la venta.' using errcode = '22023';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (journal.id, income_id, line_no + 1, 0, total, left(zone.name || coalesce(' · ' || tables_text, '') || ' · ' || seats || ' entradas', 240));
    if financing > 0 then
      select id into strict target_account from public.chart_of_accounts where code = '4.1.05' and is_active and is_postable;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no + 2, 0, financing, 'Financiación POS');
    end if;
    if cash_total > 0 then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja del día antes de cobrar en efectivo.'; end if;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'income', cash_total, description, income_id, titular.id, actor, journal.id) returning id into movement_id;
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor
      where id = journal.id returning * into journal;
    method := case when jsonb_array_length(tenders) > 1 then 'mixto' else tenders#>>'{0,method}' end;
  else
    method := 'sin_cargo';
  end if;

  v_ticket := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, payment_splits, journal_entry_id, status, request_id, registered_by, notes,
      ticket_code, table_seats)
    values (ev.id, titular.id, zone.id, '[]'::jsonb, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, tenders, journal.id, 'active', p_request_id, actor,
      description, v_ticket, v_tables)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_entradas_vendidas', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'tables', v_tables, 'total', total,
        'method', method, 'tenders', tenders, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."vender_entradas_fiesta"(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_quantity integer, p_table integer, p_tenders jsonb, p_total numeric) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."vender_entradas_fiesta"(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_quantity integer, p_table integer, p_tenders jsonb, p_total numeric) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."vender_entradas_fiesta"(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_quantity integer, p_table integer, p_tenders jsonb, p_total numeric) TO "service_role";

CREATE OR REPLACE FUNCTION public.vender_lugares_fiesta(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_attendees jsonb, p_tenders jsonb, p_total numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  day date := public.club_today();
  ev public.club_events;
  zone public.club_event_zones;
  titular public.members;
  person public.members;
  previous public.event_registrations;
  reg public.event_registrations;
  a jsonb;
  clean jsonb := '[]'::jsonb;
  seen uuid[] := '{}';
  seats integer;
  sold integer;
  total numeric;
  guest text;
  method text;
  tender jsonb;
  tenders jsonb := '[]'::jsonb;
  t_method text;
  amount numeric;
  paid numeric := 0;
  cash_total numeric := 0;
  financing numeric := 0;
  extra numeric;
  pos jsonb;
  line_no integer := 0;
  target_account uuid;
  account_code text;
  debit_account uuid;
  income_id uuid;
  period_id uuid;
  session_id uuid;
  journal public.journal_entries;
  movement_id uuid;
  description text;
  v_ticket text;
begin
  if actor is null or not coalesce(public.has_staff_access(), false) then
    raise exception 'Sin permiso para vender lugares.' using errcode = '42501';
  end if;
  if p_request_id is null or p_event is null or p_zone is null or p_titular is null then
    raise exception 'Faltan datos de la venta.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('fiesta:' || p_request_id::text, 0));
  select * into previous from public.event_registrations where request_id = p_request_id;
  if found then
    if previous.registered_by is distinct from actor or previous.event_id <> p_event
       or previous.zone_id is distinct from p_zone or previous.member_id is distinct from p_titular then
      raise exception 'Esta operación ya se usó con otros datos.' using errcode = '23505';
    end if;
    return to_jsonb(previous) || jsonb_build_object('alreadyApplied', true);
  end if;

  select * into ev from public.club_events where id = p_event for share;
  if not found then raise exception 'No se encontró el evento.'; end if;
  if ev.status <> 'published' then
    raise exception 'El evento no está abierto a la venta.' using errcode = '22023';
  end if;
  -- El bloqueo de la zona ordena las ventas simultáneas del último lugar.
  select * into zone from public.club_event_zones where id = p_zone and event_id = ev.id for update;
  if not found then raise exception 'La zona no pertenece a este evento.' using errcode = '22023'; end if;

  select * into titular from public.members where id = p_titular;
  if not found or not public.member_is_operational(titular, day) then
    raise exception 'El socio que compra tiene que estar activo.' using errcode = '22023';
  end if;

  if jsonb_typeof(p_attendees) is distinct from 'array' or jsonb_array_length(p_attendees) not between 1 and 40 then
    raise exception 'Anotá entre 1 y 40 personas.' using errcode = '22023';
  end if;
  for a in select value from jsonb_array_elements(p_attendees) loop
    if a->>'kind' = 'socio' then
      select * into person from public.members where id = (a->>'memberId')::uuid;
      if not found then raise exception 'Uno de los socios anotados no existe en el padrón.' using errcode = '22023'; end if;
      if person.id = any(seen) then
        raise exception '% está anotado dos veces.', person.full_name using errcode = '22023';
      end if;
      if exists (
        select 1 from public.event_registrations r
        where r.event_id = ev.id and r.status = 'active'
          and r.attendees @> jsonb_build_array(jsonb_build_object('memberId', person.id::text))
      ) then
        raise exception '% ya tiene lugar en este evento.', person.full_name using errcode = '22023';
      end if;
      seen := array_append(seen, person.id);
      clean := clean || jsonb_build_array(jsonb_build_object(
        'kind', 'socio', 'memberId', person.id::text, 'memberNumber', person.member_number, 'name', person.full_name));
    elsif a->>'kind' = 'invitado' then
      -- El nombre del invitado es opcional: sin nombre, igual ocupa un lugar.
      guest := nullif(regexp_replace(btrim(coalesce(a->>'name', '')), '\s+', ' ', 'g'), '');
      if guest is not null and length(guest) not between 3 and 80 then
        raise exception 'Escribí nombre y apellido del invitado, o dejalo sin nombre.' using errcode = '22023';
      end if;
      clean := clean || jsonb_build_array(jsonb_build_object('kind', 'invitado', 'name', guest));
    else
      raise exception 'Cada persona tiene que ser socio o invitado.' using errcode = '22023';
    end if;
  end loop;

  seats := jsonb_array_length(clean);
  select coalesce(sum(r.guests_count), 0) into sold from public.event_registrations r
    where r.zone_id = zone.id and r.status = 'active';
  if sold + seats > zone.capacity then
    raise exception '%', case
        when zone.capacity - sold <= 0 then format('La %s está completa.', zone.name)
        when zone.capacity - sold = 1 then format('En la %s queda 1 lugar.', zone.name)
        else format('En la %s quedan %s lugares.', zone.name, zone.capacity - sold) end
      using errcode = '22023';
  end if;

  total := seats * zone.price;
  if p_total is distinct from total then
    raise exception 'El importe cambió: son % lugares a % = %. Revisá antes de cobrar.', seats, zone.price, total
      using errcode = '40001';
  end if;

  description := left(format('Fiesta %s · %s · %s %s · %s', ev.title, zone.name, seats,
    case when seats = 1 then 'lugar' else 'lugares' end, titular.full_name), 240);

  -- Medios de cobro: los mismos que la pileta y la cuota en mostrador.
  if total > 0 then
    if jsonb_typeof(p_tenders) is distinct from 'array' or jsonb_array_length(p_tenders) = 0 then
      raise exception 'Indicá los medios de pago.' using errcode = '22023';
    end if;
    select id into period_id from public.fiscal_periods
      where day between starts_on and ends_on and not is_closed order by starts_on desc limit 1 for share;
    if period_id is null then raise exception 'No hay ejercicio contable abierto para la fecha del cobro.'; end if;
    select coalesce(
      (select c.id from public.chart_of_accounts c where c.id = ev.income_account_id and c.is_active and c.is_postable),
      (select c.id from public.chart_of_accounts c where c.code = '4.1.03' and c.is_active and c.is_postable)
    ) into income_id;
    if income_id is null then raise exception 'Falta la cuenta contable de Eventos y Fiestas.'; end if;

    insert into public.journal_entries (fiscal_period_id, entry_date, concept, status, source_module, source_id, created_by)
      values (period_id, day, description, 'draft', 'eventos', p_request_id, actor) returning * into journal;
    for tender in select value from jsonb_array_elements(p_tenders) loop
      t_method := tender->>'method';
      if t_method is distinct from 'tarjeta' and tender ? 'cardFinancing' then
        raise exception 'La financiación sólo corresponde a un medio de tarjeta.' using errcode = '22023';
      end if;
      if jsonb_typeof(tender->'amount') is distinct from 'number' then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      amount := (tender->>'amount')::numeric;
      if amount <= 0 or amount <> round(amount, 2) then
        raise exception 'Importe inválido en un medio de pago.' using errcode = '22023';
      end if;
      paid := paid + amount;
      extra := 0;
      if t_method = 'efectivo' then
        account_code := '1.1.01';
        cash_total := cash_total + amount;
      elsif t_method = 'tarjeta' then
        account_code := '1.1.09';
        if nullif(tender->>'planId', '') is not null then
          pos := public.authorize_pos_card_financing(jsonb_build_object('paymentPlanId', tender->>'planId', 'dayISO', day,
            'financingBase', amount, 'clientCardFinancing', tender->'cardFinancing',
            'receiptVoucher', tender#>'{cardFinancing,receiptVoucher}',
            'percent', tender#>'{cardFinancing,percent}', 'fixedAmount', tender#>'{cardFinancing,fixedAmount}'));
          if (pos->>'financingAmount')::numeric > 0 and jsonb_typeof(tender->'cardFinancing') is distinct from 'object' then
            raise exception 'Confirmá el importe del cupón con financiación.' using errcode = '22023';
          end if;
          if pos->>'mode' = 'club_keeps' then extra := (pos->>'financingAmount')::numeric; end if;
          tender := tender || jsonb_build_object('cardFinancing', pos, 'paymentPlanLabel', pos->>'planLabel');
        elsif jsonb_typeof(tender->'cardFinancing') = 'object' then
          raise exception 'Falta el plan del cupón.' using errcode = '22023';
        end if;
      elsif t_method in ('debito', 'transferencia') and tender->>'bankId' in ('macro', 'mercadopago') then
        account_code := case when tender->>'bankId' = 'macro' then '1.1.03' else '1.1.08' end;
      else
        raise exception 'Revisá el medio de pago y la cuenta de destino.' using errcode = '22023';
      end if;
      financing := financing + extra;
      select id into strict target_account from public.chart_of_accounts where code = account_code and is_active and is_postable;
      line_no := line_no + 1;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no, amount + extra, 0, t_method);
      tender := jsonb_strip_nulls(jsonb_build_object('method', t_method, 'amount', amount,
        'bankId', case when t_method in ('debito', 'transferencia') then tender->>'bankId' end,
        'planId', case when t_method = 'tarjeta' then nullif(tender->>'planId', '') end,
        'cardFinancing', case when t_method = 'tarjeta' and nullif(tender->>'planId', '') is not null then tender->'cardFinancing' end,
        'paymentPlanLabel', case when t_method = 'tarjeta' then tender->>'paymentPlanLabel' end));
      tenders := tenders || jsonb_build_array(tender);
    end loop;
    if paid <> total then
      raise exception 'Los medios de pago no suman el total de la venta.' using errcode = '22023';
    end if;
    insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
      values (journal.id, income_id, line_no + 1, 0, total, zone.name || ' · ' || seats || ' lugares');
    if financing > 0 then
      select id into strict target_account from public.chart_of_accounts where code = '4.1.05' and is_active and is_postable;
      insert into public.journal_lines (journal_entry_id, account_id, line_order, debit, credit, memo)
        values (journal.id, target_account, line_no + 2, 0, financing, 'Financiación POS');
    end if;
    if cash_total > 0 then
      select s.id into session_id from public.cash_sessions s
        join public.cash_registers r on r.id = s.cash_register_id
        join public.chart_of_accounts c on c.id = r.account_id
        where s.status = 'open' and r.is_active and c.code = '1.1.01'
        order by s.opened_at desc, s.id limit 1 for update of s;
      if session_id is null then raise exception 'Abrí la caja del día antes de cobrar en efectivo.'; end if;
      insert into public.cash_movements (cash_session_id, movement_type, amount, concept, related_account_id, member_id, created_by, journal_entry_id)
        values (session_id, 'income', cash_total, description, income_id, titular.id, actor, journal.id) returning id into movement_id;
    end if;
    update public.journal_entries set status = 'posted', posted_at = now(), posted_by = actor
      where id = journal.id returning * into journal;
    method := case when jsonb_array_length(tenders) > 1 then 'mixto' else tenders#>>'{0,method}' end;
  else
    method := 'sin_cargo';
  end if;

  -- Código secreto del comprobante: 64 caracteres al azar, uno por venta.
  v_ticket := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.event_registrations (event_id, member_id, zone_id, attendees, guests_count, amount_paid,
      payment_status, payment_method, payment_splits, journal_entry_id, status, request_id, registered_by, notes, ticket_code)
    values (ev.id, titular.id, zone.id, clean, seats, total,
      case when total > 0 then 'paid' else 'waived' end, method, tenders, journal.id, 'active', p_request_id, actor,
      description, v_ticket)
    returning * into reg;

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
    values (actor, 'fiesta_lugares_vendidos', 'event_registrations', reg.id,
      jsonb_build_object('event', ev.id, 'zone', zone.id, 'seats', seats, 'total', total, 'method', method, 'tenders', tenders,
        'attendees', clean, 'cashMovement', movement_id));

  return to_jsonb(reg);
end $function$;
REVOKE ALL PRIVILEGES ON FUNCTION "public"."vender_lugares_fiesta"(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_attendees jsonb, p_tenders jsonb, p_total numeric) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."vender_lugares_fiesta"(p_request_id uuid, p_event uuid, p_zone uuid, p_titular uuid, p_attendees jsonb, p_tenders jsonb, p_total numeric) TO "service_role";

-- 030_constraints_indexes.sql
ALTER TABLE "app_private"."family_link_suggestions" ADD CONSTRAINT "family_link_suggestions_pkey" PRIMARY KEY (member_number, principal_number);

ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_pkey" PRIMARY KEY (member_id, due_on);

ALTER TABLE "app_private"."reinstatement_allocations" ADD CONSTRAINT "reinstatement_allocations_pkey" PRIMARY KEY (payment_id, item_id);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_debt_items" ADD CONSTRAINT "reinstatement_debt_items_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_external_receipts" ADD CONSTRAINT "reinstatement_external_receipts_pkey" PRIMARY KEY (method, reference);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_requests" ADD CONSTRAINT "reinstatement_requests_pkey" PRIMARY KEY (request_id);

ALTER TABLE "app_private"."reinstatement_update_months" ADD CONSTRAINT "reinstatement_update_months_pkey" PRIMARY KEY (member_id, period, run_id);

ALTER TABLE "app_private"."reinstatement_update_runs" ADD CONSTRAINT "reinstatement_update_runs_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_voids" ADD CONSTRAINT "reinstatement_voids_pkey" PRIMARY KEY (payment_id);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_pkey" PRIMARY KEY (id);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_request_id_key" UNIQUE (request_id);

ALTER TABLE "app_private"."reinstatement_external_receipts" ADD CONSTRAINT "reinstatement_external_receipts_payment_id_key" UNIQUE (payment_id);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_plan_id_due_on_key" UNIQUE (plan_id, due_on);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_plan_id_number_key" UNIQUE (plan_id, number);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_case_id_key" UNIQUE (case_id);

ALTER TABLE "app_private"."reinstatement_update_runs" ADD CONSTRAINT "reinstatement_update_runs_request_id_key" UNIQUE (request_id);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_event_id_code_key" UNIQUE (event_id, code);

ALTER TABLE "app_private"."family_link_suggestions" ADD CONSTRAINT "family_link_suggestions_method_check" CHECK (method = ANY (ARRAY['misma_baja_y_apellido'::text, 'hermano_misma_baja_y_apellido'::text, 'uno_de_varios_candidatos'::text, 'padron_lila_agosto'::text]));

ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_max_capital_check" CHECK (max_capital > 0::numeric);

ALTER TABLE "app_private"."reinstatement_allocations" ADD CONSTRAINT "reinstatement_allocations_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_discount_check" CHECK (discount >= 0::numeric);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_final_amount_check" CHECK (final_amount >= 0::numeric);

ALTER TABLE "app_private"."reinstatement_debt_items" ADD CONSTRAINT "reinstatement_debt_items_amount_check" CHECK (amount > 0::numeric);

ALTER TABLE "app_private"."reinstatement_debt_items" ADD CONSTRAINT "reinstatement_debt_items_check" CHECK (pending >= 0::numeric AND pending <= amount);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_amount_check" CHECK (amount > 0::numeric AND amount = round(amount, 2));

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_check" CHECK (paid >= 0::numeric AND paid = round(paid, 2) AND paid <= amount);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_number_check" CHECK (number >= 1 AND number <= 24);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_original_amount_check" CHECK (original_amount > 0::numeric);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_status_check" CHECK (status = ANY (ARRAY['active'::text, 'paid'::text, 'revoked'::text]));

ALTER TABLE "app_private"."reinstatement_requests" ADD CONSTRAINT "reinstatement_requests_operation_check" CHECK (operation = ANY (ARRAY['activate'::text, 'installment'::text]));

ALTER TABLE "app_private"."reinstatement_update_months" ADD CONSTRAINT "reinstatement_update_months_period_check" CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'::text);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_capacity_check" CHECK (capacity > 0 AND capacity <= 5000);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_code_check" CHECK (code >= 1 AND code <= 20);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_color_check" CHECK (color ~ '^#[0-9a-fA-F]{6}$'::text);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_name_check" CHECK (length(btrim(name)) >= 1 AND length(btrim(name)) <= 40);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_price_check" CHECK (price >= 0::numeric AND price = round(price, 2));

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_tables_check" CHECK (tables_count >= 0 AND tables_count <= 300 AND (tables_count = 0 OR seats_per_table >= 1 AND seats_per_table <= 50 AND capacity = (tables_count * seats_per_table)));

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_attendees_array" CHECK (jsonb_typeof(attendees) = 'array'::text);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_status_check" CHECK (status = ANY (ARRAY['active'::text, 'revoked'::text]));

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_table_seats_array" CHECK (jsonb_typeof(table_seats) = 'array'::text);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_ticket_code_format" CHECK (ticket_code IS NULL OR ticket_code ~ '^[0-9a-f]{64}$'::text);

ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."gate_installment_clearances" ADD CONSTRAINT "gate_installment_clearances_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES member_payments(id);

ALTER TABLE "app_private"."reinstatement_allocations" ADD CONSTRAINT "reinstatement_allocations_installment_id_fkey" FOREIGN KEY (installment_id) REFERENCES app_private.reinstatement_installments(id);

ALTER TABLE "app_private"."reinstatement_allocations" ADD CONSTRAINT "reinstatement_allocations_item_id_fkey" FOREIGN KEY (item_id) REFERENCES app_private.reinstatement_debt_items(id);

ALTER TABLE "app_private"."reinstatement_allocations" ADD CONSTRAINT "reinstatement_allocations_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES member_payments(id);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_agreement_id_fkey" FOREIGN KEY (agreement_id) REFERENCES inactive_reinstatement_agreements(id);

ALTER TABLE "app_private"."reinstatement_cases" ADD CONSTRAINT "reinstatement_cases_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."reinstatement_debt_items" ADD CONSTRAINT "reinstatement_debt_items_case_id_fkey" FOREIGN KEY (case_id) REFERENCES app_private.reinstatement_cases(id);

ALTER TABLE "app_private"."reinstatement_external_receipts" ADD CONSTRAINT "reinstatement_external_receipts_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES member_payments(id);

ALTER TABLE "app_private"."reinstatement_installments" ADD CONSTRAINT "reinstatement_installments_plan_id_fkey" FOREIGN KEY (plan_id) REFERENCES app_private.reinstatement_plans(id);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_agreement_id_fkey" FOREIGN KEY (agreement_id) REFERENCES inactive_reinstatement_agreements(id);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_case_id_fkey" FOREIGN KEY (case_id) REFERENCES app_private.reinstatement_cases(id);

ALTER TABLE "app_private"."reinstatement_plans" ADD CONSTRAINT "reinstatement_plans_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."reinstatement_requests" ADD CONSTRAINT "reinstatement_requests_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."reinstatement_update_months" ADD CONSTRAINT "reinstatement_update_months_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."reinstatement_update_months" ADD CONSTRAINT "reinstatement_update_months_run_id_fkey" FOREIGN KEY (run_id) REFERENCES app_private.reinstatement_update_runs(id);

ALTER TABLE "app_private"."reinstatement_update_runs" ADD CONSTRAINT "reinstatement_update_runs_entry_id_fkey" FOREIGN KEY (entry_id) REFERENCES member_dues_entries(id);

ALTER TABLE "app_private"."reinstatement_update_runs" ADD CONSTRAINT "reinstatement_update_runs_member_id_fkey" FOREIGN KEY (member_id) REFERENCES members(id);

ALTER TABLE "app_private"."reinstatement_voids" ADD CONSTRAINT "reinstatement_voids_dues_entry_id_fkey" FOREIGN KEY (dues_entry_id) REFERENCES member_dues_entries(id);

ALTER TABLE "app_private"."reinstatement_voids" ADD CONSTRAINT "reinstatement_voids_journal_entry_id_fkey" FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id);

ALTER TABLE "app_private"."reinstatement_voids" ADD CONSTRAINT "reinstatement_voids_payment_id_fkey" FOREIGN KEY (payment_id) REFERENCES member_payments(id);

ALTER TABLE "public"."club_event_zones" ADD CONSTRAINT "club_event_zones_event_id_fkey" FOREIGN KEY (event_id) REFERENCES club_events(id) ON DELETE CASCADE;

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_checked_in_by_fkey" FOREIGN KEY (checked_in_by) REFERENCES profiles(id);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_registered_by_fkey" FOREIGN KEY (registered_by) REFERENCES profiles(id);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_reversal_entry_id_fkey" FOREIGN KEY (reversal_entry_id) REFERENCES journal_entries(id);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_revoked_by_fkey" FOREIGN KEY (revoked_by) REFERENCES profiles(id);

ALTER TABLE "public"."event_registrations" ADD CONSTRAINT "event_registrations_zone_id_fkey" FOREIGN KEY (zone_id) REFERENCES club_event_zones(id) ON DELETE RESTRICT;

CREATE INDEX club_event_zones_event_idx ON public.club_event_zones USING btree (event_id);

CREATE UNIQUE INDEX event_registrations_request_uidx ON public.event_registrations USING btree (request_id) WHERE (request_id IS NOT NULL);

CREATE UNIQUE INDEX event_registrations_ticket_code_uidx ON public.event_registrations USING btree (ticket_code) WHERE (ticket_code IS NOT NULL);

CREATE INDEX event_registrations_zone_active_idx ON public.event_registrations USING btree (zone_id) WHERE (status = 'active'::text);

CREATE INDEX messages_recipient_created_idx ON public.messages USING btree (recipient_key, created_at DESC);

CREATE INDEX messages_sender_created_idx ON public.messages USING btree (sender_key, created_at DESC);

CREATE INDEX family_link_suggestions_principal_idx ON app_private.family_link_suggestions USING btree (principal_number);

CREATE INDEX reinstatement_debt_items_case ON app_private.reinstatement_debt_items USING btree (case_id);

CREATE UNIQUE INDEX reinstatement_one_open_plan ON app_private.reinstatement_plans USING btree (member_id) WHERE (status = 'active'::text);

-- 040_triggers_policies.sql
CREATE TRIGGER colonia_billing_period_guard BEFORE INSERT OR UPDATE OF status, note, concept, enrollment_id, season_id ON colonia_charges FOR EACH ROW EXECUTE FUNCTION app_private.colonia_billing_period_guard();

CREATE TRIGGER reinstatement_source_lock BEFORE INSERT OR DELETE OR UPDATE ON fee_ledger_lines FOR EACH ROW EXECUTE FUNCTION app_private.reinstatement_source_lock();

CREATE TRIGGER reinstatement_agreement_status AFTER UPDATE OF status ON inactive_reinstatement_agreements FOR EACH ROW EXECUTE FUNCTION app_private.reinstatement_agreement_status();

CREATE TRIGGER reinstatement_entry_floor BEFORE INSERT ON member_dues_entries FOR EACH ROW EXECUTE FUNCTION app_private.reinstatement_entry_floor();

CREATE TRIGGER reverse_reinstatement_allocation AFTER INSERT ON member_dues_entries FOR EACH ROW WHEN (new.kind = 'void'::text AND new.source ~~ 'void:%'::text) EXECUTE FUNCTION app_private.reverse_reinstatement_allocation();

CREATE TRIGGER reinstatement_source_lock BEFORE INSERT OR DELETE OR UPDATE ON member_dues_periods FOR EACH ROW EXECUTE FUNCTION app_private.reinstatement_source_lock();

CREATE TRIGGER prevent_parallel_legacy_reinstatement_plan BEFORE INSERT OR UPDATE ON member_payment_plans FOR EACH ROW EXECUTE FUNCTION app_private.prevent_parallel_legacy_reinstatement_plan();

DROP POLICY "access_logs_insert" ON "public"."access_logs";
CREATE POLICY "access_logs_insert" ON "public"."access_logs" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "alert_ack_own" ON "public"."alert_acknowledgements";
CREATE POLICY "alert_ack_own" ON "public"."alert_acknowledgements" AS PERMISSIVE FOR ALL TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access))) WITH CHECK (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "alerts_select_active" ON "public"."alerts";
CREATE POLICY "alerts_select_active" ON "public"."alerts" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((((is_active = true) AND ((ends_at IS NULL) OR (ends_at > now()))) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "alerts_write_staff" ON "public"."alerts";
CREATE POLICY "alerts_write_staff" ON "public"."alerts" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "audit_admin_only" ON "public"."audit_logs";
CREATE POLICY "audit_admin_only" ON "public"."audit_logs" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "canon_payments_access" ON "public"."canon_payments";
CREATE POLICY "canon_payments_access" ON "public"."canon_payments" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access))) WITH CHECK ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)));

DROP POLICY "cash_movements_access" ON "public"."cash_movements";
CREATE POLICY "cash_movements_access" ON "public"."cash_movements" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "cash_registers_select" ON "public"."cash_registers";
CREATE POLICY "cash_registers_select" ON "public"."cash_registers" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "cash_registers_write" ON "public"."cash_registers";
CREATE POLICY "cash_registers_write" ON "public"."cash_registers" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role))) WITH CHECK ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role)));

DROP POLICY "cash_sessions_access" ON "public"."cash_sessions";
CREATE POLICY "cash_sessions_access" ON "public"."cash_sessions" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "coa_select_accounting" ON "public"."chart_of_accounts";
CREATE POLICY "coa_select_accounting" ON "public"."chart_of_accounts" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "coa_write_admin" ON "public"."chart_of_accounts";
CREATE POLICY "coa_write_admin" ON "public"."chart_of_accounts" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role))) WITH CHECK ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role)));

DROP POLICY "claims_select" ON "public"."claims";
CREATE POLICY "claims_select" ON "public"."claims" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "claims_update" ON "public"."claims";
CREATE POLICY "claims_update" ON "public"."claims" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR ( SELECT has_admin_access() AS has_admin_access)));

CREATE POLICY "event_zones_select" ON "public"."club_event_zones" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM club_events e
  WHERE ((e.id = club_event_zones.event_id) AND (e.status = 'published'::event_status))))));

DROP POLICY "events_select_published_or_staff" ON "public"."club_events";
CREATE POLICY "events_select_published_or_staff" ON "public"."club_events" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((status = 'published'::event_status) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "events_write_staff" ON "public"."club_events";
CREATE POLICY "events_write_staff" ON "public"."club_events" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "club_snapshot_load_select" ON "public"."club_snapshot_load";
CREATE POLICY "club_snapshot_load_select" ON "public"."club_snapshot_load" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_club_snapshot_access() AS has_club_snapshot_access));

DROP POLICY "club_snapshot_parts_select" ON "public"."club_snapshot_parts";
CREATE POLICY "club_snapshot_parts_select" ON "public"."club_snapshot_parts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_club_snapshot_access() AS has_club_snapshot_access));

DROP POLICY "club_snapshots_select" ON "public"."club_snapshots";
CREATE POLICY "club_snapshots_select" ON "public"."club_snapshots" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_club_snapshot_access() AS has_club_snapshot_access));

DROP POLICY "club_snapshots_superadmin_write" ON "public"."club_snapshots";
CREATE POLICY "club_snapshots_superadmin_write" ON "public"."club_snapshots" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT user_has_role('superadmin'::text) AS user_has_role)) WITH CHECK (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "concession_spaces_write" ON "public"."concession_spaces";
CREATE POLICY "concession_spaces_write" ON "public"."concession_spaces" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "concessions_select" ON "public"."concessions";
CREATE POLICY "concessions_select" ON "public"."concessions" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR ( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)));

DROP POLICY "concessions_write" ON "public"."concessions";
CREATE POLICY "concessions_write" ON "public"."concessions" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_admin_access() AS has_admin_access) OR ( SELECT has_accounting_access() AS has_accounting_access))) WITH CHECK ((( SELECT has_admin_access() AS has_admin_access) OR ( SELECT has_accounting_access() AS has_accounting_access)));

DROP POLICY "debit_event_cards_select" ON "public"."debit_event_cards";
CREATE POLICY "debit_event_cards_select" ON "public"."debit_event_cards" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT can_read_member_cards() AS can_read_member_cards));

DROP POLICY "debit_listing_cards_select" ON "public"."debit_listing_cards";
CREATE POLICY "debit_listing_cards_select" ON "public"."debit_listing_cards" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT can_read_member_cards() AS can_read_member_cards));

DROP POLICY "debit_listings_delete" ON "public"."debit_listings";
CREATE POLICY "debit_listings_delete" ON "public"."debit_listings" AS PERMISSIVE FOR DELETE TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_listings_insert" ON "public"."debit_listings";
CREATE POLICY "debit_listings_insert" ON "public"."debit_listings" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_listings_select" ON "public"."debit_listings";
CREATE POLICY "debit_listings_select" ON "public"."debit_listings" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_listings_update" ON "public"."debit_listings";
CREATE POLICY "debit_listings_update" ON "public"."debit_listings" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_move_events_insert" ON "public"."debit_move_events";
CREATE POLICY "debit_move_events_insert" ON "public"."debit_move_events" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_move_events_select" ON "public"."debit_move_events";
CREATE POLICY "debit_move_events_select" ON "public"."debit_move_events" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "debit_move_events_update" ON "public"."debit_move_events";
CREATE POLICY "debit_move_events_update" ON "public"."debit_move_events" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "discount_rules_delete" ON "public"."discount_rules";
CREATE POLICY "discount_rules_delete" ON "public"."discount_rules" AS PERMISSIVE FOR DELETE TO "authenticated" USING (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "discount_rules_insert" ON "public"."discount_rules";
CREATE POLICY "discount_rules_insert" ON "public"."discount_rules" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "discount_rules_read" ON "public"."discount_rules";
CREATE POLICY "discount_rules_read" ON "public"."discount_rules" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_accounting_access() AS has_accounting_access) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "discount_rules_update" ON "public"."discount_rules";
CREATE POLICY "discount_rules_update" ON "public"."discount_rules" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (( SELECT user_has_role('superadmin'::text) AS user_has_role)) WITH CHECK (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "employee_logs_insert" ON "public"."employee_activity_logs";
CREATE POLICY "employee_logs_insert" ON "public"."employee_activity_logs" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "employee_logs_select" ON "public"."employee_activity_logs";
CREATE POLICY "employee_logs_select" ON "public"."employee_activity_logs" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_capability('hr.read'::text) AS has_capability) OR (( SELECT has_staff_access() AS has_staff_access) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))));

DROP POLICY "employees_select_staff" ON "public"."employees";
CREATE POLICY "employees_select_staff" ON "public"."employees" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_capability('hr.read'::text) AS has_capability) OR (( SELECT has_staff_access() AS has_staff_access) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))));

DROP POLICY "employees_write_admin" ON "public"."employees";
CREATE POLICY "employees_write_admin" ON "public"."employees" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "event_reg_insert_member" ON "public"."event_registrations";
CREATE POLICY "event_reg_insert_member" ON "public"."event_registrations" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (((zone_id IS NULL) AND (( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = event_registrations.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))))));

DROP POLICY "event_reg_select" ON "public"."event_registrations";
CREATE POLICY "event_reg_select" ON "public"."event_registrations" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = event_registrations.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid)))))));

DROP POLICY "expense_imports_access" ON "public"."expense_imports";
CREATE POLICY "expense_imports_access" ON "public"."expense_imports" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "expenses_access" ON "public"."expenses";
CREATE POLICY "expenses_access" ON "public"."expenses" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_staff_access() AS has_staff_access))) WITH CHECK ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "facilities_write" ON "public"."facilities";
CREATE POLICY "facilities_write" ON "public"."facilities" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "fee_ledger_accounts_pool_read" ON "public"."fee_ledger_accounts";
CREATE POLICY "fee_ledger_accounts_pool_read" ON "public"."fee_ledger_accounts" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT user_has_role('pool_operator'::text) AS user_has_role));

DROP POLICY "fee_ledger_accounts_read" ON "public"."fee_ledger_accounts";
CREATE POLICY "fee_ledger_accounts_read" ON "public"."fee_ledger_accounts" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access) OR ( SELECT user_has_role('admin_employee'::text) AS user_has_role) OR ( SELECT user_has_role('pool_operator'::text) AS user_has_role)));

DROP POLICY "fee_ledger_accounts_write" ON "public"."fee_ledger_accounts";
CREATE POLICY "fee_ledger_accounts_write" ON "public"."fee_ledger_accounts" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "fee_ledger_lines_pool_read" ON "public"."fee_ledger_lines";
CREATE POLICY "fee_ledger_lines_pool_read" ON "public"."fee_ledger_lines" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT user_has_role('pool_operator'::text) AS user_has_role));

DROP POLICY "fee_ledger_lines_read" ON "public"."fee_ledger_lines";
CREATE POLICY "fee_ledger_lines_read" ON "public"."fee_ledger_lines" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access) OR ( SELECT user_has_role('admin_employee'::text) AS user_has_role) OR ( SELECT user_has_role('pool_operator'::text) AS user_has_role)));

DROP POLICY "fee_ledger_lines_write" ON "public"."fee_ledger_lines";
CREATE POLICY "fee_ledger_lines_write" ON "public"."fee_ledger_lines" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "fee_period_closures_insert" ON "public"."fee_period_closures";
CREATE POLICY "fee_period_closures_insert" ON "public"."fee_period_closures" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "fee_period_closures_select" ON "public"."fee_period_closures";
CREATE POLICY "fee_period_closures_select" ON "public"."fee_period_closures" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "fee_period_closures_update" ON "public"."fee_period_closures";
CREATE POLICY "fee_period_closures_update" ON "public"."fee_period_closures" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "fiscal_documents_access" ON "public"."fiscal_documents";
CREATE POLICY "fiscal_documents_access" ON "public"."fiscal_documents" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "fiscal_select" ON "public"."fiscal_periods";
CREATE POLICY "fiscal_select" ON "public"."fiscal_periods" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "fiscal_write_admin" ON "public"."fiscal_periods";
CREATE POLICY "fiscal_write_admin" ON "public"."fiscal_periods" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role))) WITH CHECK ((( SELECT has_admin_access() AS has_admin_access) OR (( SELECT "current_role"() AS "current_role") = 'accountant'::app_role)));

DROP POLICY "fixed_discounts_delete" ON "public"."fixed_discounts";
CREATE POLICY "fixed_discounts_delete" ON "public"."fixed_discounts" AS PERMISSIVE FOR DELETE TO "authenticated" USING (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "fixed_discounts_insert" ON "public"."fixed_discounts";
CREATE POLICY "fixed_discounts_insert" ON "public"."fixed_discounts" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "fixed_discounts_read" ON "public"."fixed_discounts";
CREATE POLICY "fixed_discounts_read" ON "public"."fixed_discounts" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_accounting_access() AS has_accounting_access) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "fixed_discounts_update" ON "public"."fixed_discounts";
CREATE POLICY "fixed_discounts_update" ON "public"."fixed_discounts" AS PERMISSIVE FOR UPDATE TO "authenticated" USING (( SELECT user_has_role('superadmin'::text) AS user_has_role)) WITH CHECK (( SELECT user_has_role('superadmin'::text) AS user_has_role));

DROP POLICY "fixed_exp_access" ON "public"."fixed_expenses";
CREATE POLICY "fixed_exp_access" ON "public"."fixed_expenses" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "galicia_access" ON "public"."galicia_debits";
CREATE POLICY "galicia_access" ON "public"."galicia_debits" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "group_account_lines_write" ON "public"."group_account_lines";
CREATE POLICY "group_account_lines_write" ON "public"."group_account_lines" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_capability('payments.read'::text) AS has_capability) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))) WITH CHECK ((( SELECT has_capability('payments.read'::text) AS has_capability) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "group_accounts_write" ON "public"."group_accounts";
CREATE POLICY "group_accounts_write" ON "public"."group_accounts" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_capability('payments.read'::text) AS has_capability) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))) WITH CHECK ((( SELECT has_capability('payments.read'::text) AS has_capability) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "guest_passes_select" ON "public"."guest_passes";
CREATE POLICY "guest_passes_select" ON "public"."guest_passes" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (host_member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "guest_passes_write" ON "public"."guest_passes";
CREATE POLICY "guest_passes_write" ON "public"."guest_passes" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (host_member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (host_member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "interest_generators_access" ON "public"."interest_generators";
CREATE POLICY "interest_generators_access" ON "public"."interest_generators" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "interest_run_entries_access" ON "public"."interest_run_entries";
CREATE POLICY "interest_run_entries_access" ON "public"."interest_run_entries" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "interest_runs_access" ON "public"."interest_runs";
CREATE POLICY "interest_runs_access" ON "public"."interest_runs" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_capability('dues.liquidate'::text) AS has_capability)) WITH CHECK (( SELECT has_capability('dues.liquidate'::text) AS has_capability));

DROP POLICY "journal_insert" ON "public"."journal_entries";
CREATE POLICY "journal_insert" ON "public"."journal_entries" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "journal_select" ON "public"."journal_entries";
CREATE POLICY "journal_select" ON "public"."journal_entries" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "journal_update" ON "public"."journal_entries";
CREATE POLICY "journal_update" ON "public"."journal_entries" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "journal_lines_select" ON "public"."journal_lines";
CREATE POLICY "journal_lines_select" ON "public"."journal_lines" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "journal_lines_write" ON "public"."journal_lines";
CREATE POLICY "journal_lines_write" ON "public"."journal_lines" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "lila_deuda_anterior_read" ON "public"."lila_deuda_anterior";
CREATE POLICY "lila_deuda_anterior_read" ON "public"."lila_deuda_anterior" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_staff_access() AS has_staff_access) OR (member_number IN ( SELECT m.member_number
   FROM members m
  WHERE (m.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "lila_grupo_familiar_read" ON "public"."lila_grupo_familiar";
CREATE POLICY "lila_grupo_familiar_read" ON "public"."lila_grupo_familiar" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_staff_access() AS has_staff_access) OR (member_number IN ( SELECT m.member_number
   FROM members m
  WHERE (m.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "adherents_select" ON "public"."member_adherents";
CREATE POLICY "adherents_select" ON "public"."member_adherents" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = member_adherents.member_id) AND ((m.profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access))))));

DROP POLICY "adherents_write_staff" ON "public"."member_adherents";
CREATE POLICY "adherents_write_staff" ON "public"."member_adherents" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "member_card_vault_select" ON "public"."member_card_vault";
CREATE POLICY "member_card_vault_select" ON "public"."member_card_vault" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT can_read_member_cards() AS can_read_member_cards));

DROP POLICY "member_dues_entries_read" ON "public"."member_dues_entries";
CREATE POLICY "member_dues_entries_read" ON "public"."member_dues_entries" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_staff_access() AS has_staff_access) OR ( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_capability('payments.read'::text) AS has_capability) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = member_dues_entries.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid)))))));

DROP POLICY "member_payment_plans_read" ON "public"."member_payment_plans";
CREATE POLICY "member_payment_plans_read" ON "public"."member_payment_plans" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((( SELECT has_staff_access() AS has_staff_access) OR (member_id IN ( SELECT m.id
   FROM members m
  WHERE (m.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "member_payment_plans_write" ON "public"."member_payment_plans";
CREATE POLICY "member_payment_plans_write" ON "public"."member_payment_plans" AS PERMISSIVE FOR ALL TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "member_payments_delete" ON "public"."member_payments";
CREATE POLICY "member_payments_delete" ON "public"."member_payments" AS PERMISSIVE FOR DELETE TO PUBLIC USING (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "member_payments_insert" ON "public"."member_payments";
CREATE POLICY "member_payments_insert" ON "public"."member_payments" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "member_payments_update" ON "public"."member_payments";
CREATE POLICY "member_payments_update" ON "public"."member_payments" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))) WITH CHECK (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "members_update_accounting" ON "public"."members";
CREATE POLICY "members_update_accounting" ON "public"."members" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk)))) WITH CHECK (((( SELECT has_accounting_access() AS has_accounting_access) OR ( SELECT has_admin_access() AS has_admin_access)) AND (NOT ( SELECT is_cashier_desk() AS is_cashier_desk))));

DROP POLICY "membership_applications_delete" ON "public"."membership_applications";
CREATE POLICY "membership_applications_delete" ON "public"."membership_applications" AS PERMISSIVE FOR DELETE TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "membership_applications_insert" ON "public"."membership_applications";
CREATE POLICY "membership_applications_insert" ON "public"."membership_applications" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (profile_id = ( SELECT auth.uid() AS uid)) OR (profile_id IS NULL)));

DROP POLICY "membership_applications_select" ON "public"."membership_applications";
CREATE POLICY "membership_applications_select" ON "public"."membership_applications" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (profile_id = ( SELECT auth.uid() AS uid))));

DROP POLICY "membership_applications_update" ON "public"."membership_applications";
CREATE POLICY "membership_applications_update" ON "public"."membership_applications" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "messages_select" ON "public"."messages";
CREATE POLICY "messages_select" ON "public"."messages" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (sender_key = (( SELECT auth.uid() AS uid))::text) OR (recipient_key = (( SELECT auth.uid() AS uid))::text) OR (recipient_key = 'all'::text) OR (recipient_key IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid)))) OR (sender_key IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid)))) OR ((recipient_key = 'ops'::text) AND ( SELECT has_staff_access() AS has_staff_access))));

DROP POLICY "messages_update" ON "public"."messages";
CREATE POLICY "messages_update" ON "public"."messages" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (recipient_key = (( SELECT auth.uid() AS uid))::text) OR (recipient_key IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (recipient_key = (( SELECT auth.uid() AS uid))::text) OR (recipient_key IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "mp_intents_select" ON "public"."mp_intents";
CREATE POLICY "mp_intents_select" ON "public"."mp_intents" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = mp_intents.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid)))))));

DROP POLICY "mp_receipt_jobs_staff_select" ON "public"."mp_receipt_jobs";
CREATE POLICY "mp_receipt_jobs_staff_select" ON "public"."mp_receipt_jobs" AS PERMISSIVE FOR SELECT TO "authenticated" USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "news_select" ON "public"."news_posts";
CREATE POLICY "news_select" ON "public"."news_posts" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((is_published = true) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "news_write" ON "public"."news_posts";
CREATE POLICY "news_write" ON "public"."news_posts" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "notifications_own" ON "public"."notifications";
CREATE POLICY "notifications_own" ON "public"."notifications" AS PERMISSIVE FOR ALL TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_admin_access() AS has_admin_access))) WITH CHECK (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_admin_access() AS has_admin_access)));

DROP POLICY "other_incomes_access" ON "public"."other_incomes";
CREATE POLICY "other_incomes_access" ON "public"."other_incomes" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "payment_order_lines_access" ON "public"."payment_order_lines";
CREATE POLICY "payment_order_lines_access" ON "public"."payment_order_lines" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "payment_order_payments_access" ON "public"."payment_order_payments";
CREATE POLICY "payment_order_payments_access" ON "public"."payment_order_payments" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "payment_orders_access" ON "public"."payment_orders";
CREATE POLICY "payment_orders_access" ON "public"."payment_orders" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "portal_access_requests_delete" ON "public"."portal_access_requests";
CREATE POLICY "portal_access_requests_delete" ON "public"."portal_access_requests" AS PERMISSIVE FOR DELETE TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "portal_access_requests_insert" ON "public"."portal_access_requests";
CREATE POLICY "portal_access_requests_insert" ON "public"."portal_access_requests" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (profile_id IS NULL)));

DROP POLICY "portal_access_requests_select" ON "public"."portal_access_requests";
CREATE POLICY "portal_access_requests_select" ON "public"."portal_access_requests" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "portal_access_requests_update" ON "public"."portal_access_requests";
CREATE POLICY "portal_access_requests_update" ON "public"."portal_access_requests" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "profile_authorizations_select" ON "public"."profile_authorizations";
CREATE POLICY "profile_authorizations_select" ON "public"."profile_authorizations" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "profile_authorizations_write" ON "public"."profile_authorizations";
CREATE POLICY "profile_authorizations_write" ON "public"."profile_authorizations" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "profile_identifiers_select" ON "public"."profile_identifiers";
CREATE POLICY "profile_identifiers_select" ON "public"."profile_identifiers" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "profile_identifiers_write" ON "public"."profile_identifiers";
CREATE POLICY "profile_identifiers_write" ON "public"."profile_identifiers" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "profile_roles_select" ON "public"."profile_roles";
CREATE POLICY "profile_roles_select" ON "public"."profile_roles" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((profile_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "profile_roles_write" ON "public"."profile_roles";
CREATE POLICY "profile_roles_write" ON "public"."profile_roles" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "profiles_select_own_or_staff" ON "public"."profiles";
CREATE POLICY "profiles_select_own_or_staff" ON "public"."profiles" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_staff_access() AS has_staff_access)));

DROP POLICY "profiles_update_own" ON "public"."profiles";
CREATE POLICY "profiles_update_own" ON "public"."profiles" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_admin_access() AS has_admin_access)));

DROP POLICY "waitlist_select" ON "public"."reservation_waitlist";
CREATE POLICY "waitlist_select" ON "public"."reservation_waitlist" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "waitlist_write" ON "public"."reservation_waitlist";
CREATE POLICY "waitlist_write" ON "public"."reservation_waitlist" AS PERMISSIVE FOR ALL TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid)))))) WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = reservation_waitlist.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "reservations_delete" ON "public"."reservations";
CREATE POLICY "reservations_delete" ON "public"."reservations" AS PERMISSIVE FOR DELETE TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "reservations_insert" ON "public"."reservations";
CREATE POLICY "reservations_insert" ON "public"."reservations" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = reservations.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "reservations_select" ON "public"."reservations";
CREATE POLICY "reservations_select" ON "public"."reservations" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (EXISTS ( SELECT 1
   FROM members m
  WHERE ((m.id = reservations.member_id) AND (m.profile_id = ( SELECT auth.uid() AS uid))))) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "reservations_update" ON "public"."reservations";
CREATE POLICY "reservations_update" ON "public"."reservations" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "retenciones_access" ON "public"."retenciones";
CREATE POLICY "retenciones_access" ON "public"."retenciones" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "socio_cuotas_select_staff" ON "public"."socio_cuotas";
CREATE POLICY "socio_cuotas_select_staff" ON "public"."socio_cuotas" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "socio_cuotas_write_admin" ON "public"."socio_cuotas";
CREATE POLICY "socio_cuotas_write_admin" ON "public"."socio_cuotas" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "socios_select_staff" ON "public"."socios";
CREATE POLICY "socios_select_staff" ON "public"."socios" AS PERMISSIVE FOR SELECT TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "socios_write_admin" ON "public"."socios";
CREATE POLICY "socios_write_admin" ON "public"."socios" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_admin_access() AS has_admin_access)) WITH CHECK (( SELECT has_admin_access() AS has_admin_access));

DROP POLICY "supplier_entries_access" ON "public"."supplier_entries";
CREATE POLICY "supplier_entries_access" ON "public"."supplier_entries" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "supplier_payment_imports_access" ON "public"."supplier_payment_imports";
CREATE POLICY "supplier_payment_imports_access" ON "public"."supplier_payment_imports" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "suppliers_access" ON "public"."suppliers";
CREATE POLICY "suppliers_access" ON "public"."suppliers" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

DROP POLICY "survey_resp_select" ON "public"."survey_responses";
CREATE POLICY "survey_resp_select" ON "public"."survey_responses" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((( SELECT has_staff_access() AS has_staff_access) OR (member_number IN ( SELECT members.member_number
   FROM members
  WHERE (members.profile_id = ( SELECT auth.uid() AS uid))))));

DROP POLICY "surveys_write" ON "public"."surveys";
CREATE POLICY "surveys_write" ON "public"."surveys" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_staff_access() AS has_staff_access)) WITH CHECK (( SELECT has_staff_access() AS has_staff_access));

DROP POLICY "unidentified_access" ON "public"."unidentified_collections";
CREATE POLICY "unidentified_access" ON "public"."unidentified_collections" AS PERMISSIVE FOR ALL TO PUBLIC USING (( SELECT has_accounting_access() AS has_accounting_access)) WITH CHECK (( SELECT has_accounting_access() AS has_accounting_access));

-- 050_existing_acl_and_relation_grants.sql
REVOKE ALL PRIVILEGES ON FUNCTION "public"."record_pool_canon"(p_amount numeric, p_concept text, p_member_id uuid, p_date date, p_method text, p_bank_journal text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."record_pool_canon"(p_amount numeric, p_concept text, p_member_id uuid, p_date date, p_method text, p_bank_journal text) TO "service_role";

REVOKE ALL PRIVILEGES ON FUNCTION "public"."recuperar_titular_migracion"(p_member_id uuid, p_action text, p_reason text, p_evidence text, p_expected_balance numeric, p_expected_updated_at timestamp with time zone, p_request_id text) FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT EXECUTE ON FUNCTION "public"."recuperar_titular_migracion"(p_member_id uuid, p_action text, p_reason text, p_evidence text, p_expected_balance numeric, p_expected_updated_at timestamp with time zone, p_request_id text) TO "authenticated";
GRANT EXECUTE ON FUNCTION "public"."recuperar_titular_migracion"(p_member_id uuid, p_action text, p_reason text, p_evidence text, p_expected_balance numeric, p_expected_updated_at timestamp with time zone, p_request_id text) TO "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."family_link_suggestions" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."gate_installment_clearances" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_allocations" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_cases" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_debt_items" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_external_receipts" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_installments" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_plans" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_requests" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_update_months" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_update_runs" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "app_private"."reinstatement_voids" FROM PUBLIC, "anon", "authenticated", "service_role";

REVOKE ALL PRIVILEGES ON TABLE "public"."club_event_zones" FROM PUBLIC, "anon", "authenticated", "service_role";
GRANT SELECT ON TABLE "public"."club_event_zones" TO "anon";
GRANT SELECT ON TABLE "public"."club_event_zones" TO "authenticated";
GRANT DELETE, INSERT, MAINTAIN, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE "public"."club_event_zones" TO "service_role";

NOTIFY pgrst, 'reload schema';
COMMIT;

