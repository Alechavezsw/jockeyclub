-- Reincorporación familiar: una confirmación, una deuda y un comprobante real.
-- Los planes financian el capital existente. No crean cuotas sociales futuras.
create schema if not exists app_private;

create table if not exists app_private.reinstatement_requests (
  request_id text primary key,
  member_id uuid not null references public.members(id),
  operation text not null check (operation in ('activate','installment')),
  payload jsonb not null,
  result jsonb not null,
  actor_id uuid not null,
  created_at timestamptz not null default now()
);
create table if not exists app_private.reinstatement_cases (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.members(id),
  request_id text not null unique,
  agreement_id uuid references public.inactive_reinstatement_agreements(id),
  balance_before numeric not null,
  final_amount numeric not null check(final_amount >= 0),
  discount numeric not null check(discount >= 0),
  household_ids uuid[] not null,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create table if not exists app_private.reinstatement_plans (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null unique references app_private.reinstatement_cases(id),
  member_id uuid not null references public.members(id),
  agreement_id uuid not null references public.inactive_reinstatement_agreements(id),
  status text not null default 'active' check(status in ('active','paid','revoked')),
  original_amount numeric not null check(original_amount > 0),
  created_at timestamptz not null default now()
);
create unique index if not exists reinstatement_one_open_plan on app_private.reinstatement_plans(member_id) where status='active';
create table if not exists app_private.reinstatement_installments (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references app_private.reinstatement_plans(id),
  number integer not null check(number between 1 and 24),
  due_on date not null,
  amount numeric not null check(amount>0 and amount=round(amount,2)),
  paid numeric not null default 0 check(paid>=0 and paid=round(paid,2) and paid<=amount),
  unique(plan_id,number), unique(plan_id,due_on)
);
create table if not exists app_private.reinstatement_debt_items (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references app_private.reinstatement_cases(id),
  due_on date,
  amount numeric not null check(amount>0),
  pending numeric not null check(pending>=0 and pending<=amount),
  ledger_sources jsonb not null default '[]',
  period_sources jsonb not null default '[]'
);
create index if not exists reinstatement_debt_items_case on app_private.reinstatement_debt_items(case_id);
create table if not exists app_private.reinstatement_allocations (
  payment_id uuid not null references public.member_payments(id),
  item_id uuid not null references app_private.reinstatement_debt_items(id),
  installment_id uuid references app_private.reinstatement_installments(id),
  amount numeric not null check(amount>0),
  ledger_changes jsonb not null default '[]',
  period_changes jsonb not null default '[]',
  primary key(payment_id,item_id)
);
create table if not exists app_private.reinstatement_external_receipts (
  method text not null,
  reference text not null,
  payment_id uuid not null unique references public.member_payments(id),
  primary key(method,reference)
);
create table if not exists app_private.reinstatement_voids (
 payment_id uuid primary key references public.member_payments(id),
 dues_entry_id uuid not null references public.member_dues_entries(id),
 journal_entry_id uuid not null references public.journal_entries(id),
 created_at timestamptz not null default now()
);
alter table app_private.reinstatement_voids enable row level security;
revoke all on app_private.reinstatement_voids from public,anon,authenticated;
alter table app_private.reinstatement_requests enable row level security;
alter table app_private.reinstatement_cases enable row level security;
alter table app_private.reinstatement_plans enable row level security;
alter table app_private.reinstatement_installments enable row level security;
alter table app_private.reinstatement_debt_items enable row level security;
alter table app_private.reinstatement_allocations enable row level security;
alter table app_private.reinstatement_external_receipts enable row level security;
revoke all on app_private.reinstatement_requests,app_private.reinstatement_cases,app_private.reinstatement_plans,
  app_private.reinstatement_installments,app_private.reinstatement_debt_items,app_private.reinstatement_allocations,
  app_private.reinstatement_external_receipts from public,anon,authenticated;

create or replace function app_private.reinstatement_money(value jsonb, label text)
returns numeric language plpgsql immutable set search_path='' as $$
declare n numeric;
begin
  if jsonb_typeof(value) is distinct from 'number' then raise exception 'Falta un importe válido: %.',label using errcode='22023'; end if;
  n:=(value#>>'{}')::numeric;
  if n<0 or n>10000000000 or n<>round(n,2) then raise exception 'Importe inválido: %.',label using errcode='22023'; end if;
  return n;
end $$;

create or replace function app_private.reinstatement_plan_json(p_member_id uuid)
returns jsonb language sql stable set search_path='' as $$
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
$$;

create or replace function public.consultar_plan_reincorporacion(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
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
end $$;

-- Captura únicamente obligaciones existentes; el remanente sin fecha no se convierte en un mes.
create or replace function app_private.capture_reinstatement_debt(p_case uuid,m public.members,p_amount numeric)
returns void language plpgsql set search_path='' as $$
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
end $$;

-- La aplicación real al origen mantiene capital original y reconoce solo el dinero recibido.
create or replace function app_private.allocate_reinstatement_payment(p_case uuid,p_payment uuid,p_amount numeric,p_installment uuid default null)
returns void language plpgsql set search_path='' as $$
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
end $$;

create or replace function app_private.post_reinstatement_payment(p_member uuid,p_payment jsonb,p_request text,p_case uuid,p_installment uuid default null)
returns jsonb language plpgsql set search_path='' as $$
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
end $$;

create or replace function app_private.reinstatement_block_reason(m public.members, principal text)
returns text language sql stable set search_path='' as $$
 select case
  when coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>principal then 'El socio pertenece a otro grupo.'
  when lower(coalesce(m.meta->>'historicalDuplicate','false')) in ('true','1','t')
    or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
    then 'Ficha histórica duplicada: requiere revisión.'
  when concat_ws(' ',m.meta->>'bajaMotivo',m.meta->>'bajaKind') ~* '(fallec|defunci|difunt)' then 'Baja por fallecimiento.'
  when m.tier ilike '%no_socio%' then 'La ficha no corresponde al circuito social.'
  when m.member_number<>principal and m.outstanding_balance>0.009 then 'El integrante tiene saldo propio: debe conciliarse en su ficha.'
  when m.member_number<>principal and m.tier not like 'grupo_familiar_%' then 'Revisar categoría del integrante antes de reincorporarlo.'
  else null end
$$;

create or replace function app_private.reinstatement_snapshot(p_member_id uuid)
returns text language sql stable set search_path='' as $$
 select md5(jsonb_build_object(
   'member',to_jsonb(m),
   'household',(select jsonb_agg(to_jsonb(h) order by h.id) from public.members h
     where h.id=m.id or h.meta->>'familyPrincipalNumber'=m.member_number),
   'ledger',(select jsonb_agg(to_jsonb(l) order by l.id) from public.fee_ledger_lines l where l.member_number=m.member_number),
   'periods',(select jsonb_agg(to_jsonb(d) order by d.due_on) from public.member_dues_periods d where d.member_id=m.id),
   'history',(select to_jsonb(d) from public.inactive_debt_plan d where d.member_id=m.id),
   'runs',(select jsonb_agg(to_jsonb(r) order by r.id) from public.inactive_reinstatement_runs r where r.member_id=m.id),
   'legacyPlan',(select to_jsonb(p) from public.member_payment_plans p where p.member_id=m.id),
   'plan',app_private.reinstatement_plan_json(m.id),
   'tariffs',(select value from public.app_settings where key='member_tiers'),
   'day',public.club_today()
 )::text) from public.members m where m.id=p_member_id
$$;

create or replace function app_private.reinstatement_financial_blockers(m public.members)
returns text[] language plpgsql stable set search_path='' as $$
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
end $$;

create or replace function public.preparar_reincorporacion_familiar(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare requested public.members; m public.members; h public.members; hist public.inactive_debt_plan;
  roster jsonb:='[]'; problems text[]:='{}'; why text; update_quote jsonb; periods text[]:='{}';
  can_update boolean:=false; update_reason text:='No hay períodos completos verificados para actualizar automáticamente.';
  tariff numeric; current_plan jsonb; active boolean; only_activation boolean; can_without boolean;
begin
 if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false) then
   raise exception 'Sin permiso para preparar la reincorporación.' using errcode='42501'; end if;
 select * into strict requested from public.members where id=p_member_id;
 select * into m from public.members where member_number=coalesce(nullif(requested.meta->>'familyPrincipalNumber',''),requested.member_number);
 if not found then raise exception 'No se encuentra el titular de este grupo. Revisá el vínculo familiar.' using errcode='22023'; end if;
 active:=public.member_is_operational(m,public.club_today()); only_activation:=active;
 current_plan:=app_private.reinstatement_plan_json(m.id);
 for h in select * from public.members where id=m.id or meta->>'familyPrincipalNumber'=m.member_number order by (id=m.id) desc,member_number loop
   why:=app_private.reinstatement_block_reason(h,m.member_number);
   roster:=roster||jsonb_build_array(jsonb_build_object('id',h.id,'memberNumber',h.member_number,'name',h.full_name,
     'status',h.status,'tier',h.tier,'balance',h.outstanding_balance,'principal',h.id=m.id,
     'operational',public.member_is_operational(h,public.club_today()),
     'pendingBaja',coalesce(h.meta->'pendingBaja','false'::jsonb),
     'reactivatable',not public.member_is_operational(h,public.club_today()) or nullif(h.meta->>'bajaFecha','') is not null or coalesce(h.meta->'pendingBaja'='true'::jsonb,false),
     'eligible',why is null,'reason',why));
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
   select * into hist from public.inactive_debt_plan where member_id=m.id;
   select (t->>'monthlyDues')::numeric into tariff from public.app_settings s,
     lateral jsonb_array_elements(case when jsonb_typeof(s.value)='array' then s.value else '[]'::jsonb end)t
     where s.key='member_tiers' and t->>'id'=m.tier and coalesce((t->>'isActive')::boolean,false) limit 1;
   if found and tariff=70000 and hist.member_id is not null and hist.klass not in ('D','E')
      and not ('contradictory_category'=any(coalesce(hist.flags,'{}')))
      and not exists(select 1 from public.inactive_reinstatement_runs r where r.member_id=m.id) then
     select coalesce(array_agg(x->>'period' order by x->>'period'),'{}') into periods
       from jsonb_array_elements(coalesce(hist.periods,'[]'))x
       where x->>'lineKind'='monthly' and coalesce((x->>'blocked')::boolean,false)=false
         and x->>'period' ~ '^[0-9]{4}-(0[1-9]|1[0-2])$';
     if cardinality(periods)>0 then
       begin
         update_quote:=public.regularizar_socio_inactivo(m.id,periods,'ordinaria',m.outstanding_balance,hist.built_at,null,false,null);
         can_update:=true; update_reason:='Períodos verificados a la tarifa vigente, sin duplicar cuotas ni reactivar todavía.';
       exception when sqlstate '22023' or sqlstate '40001' then update_reason:=sqlerrm;
       end;
     end if;
   elsif tariff is distinct from 70000 then
     update_reason:='La tarifa o la categoría requieren revisión: se conserva el saldo vigente y no se aplica la actualización histórica fija.';
   end if;
 end if;
 return jsonb_build_object('requestedMemberId',requested.id,'member',jsonb_build_object('id',m.id,'memberNumber',m.member_number,
   'name',m.full_name,'status',m.status,'tier',m.tier,'balance',m.outstanding_balance,
   'operational',active,'pendingBaja',coalesce(m.meta->'pendingBaja','false'::jsonb),
   'reactivatable',not active or nullif(m.meta->>'bajaFecha','') is not null or coalesce(m.meta->'pendingBaja'='true'::jsonb,false)),
   'household',roster,'snapshot',app_private.reinstatement_snapshot(m.id),'balance',m.outstanding_balance,
   'update',jsonb_build_object('available',can_update,'balanceAfter',coalesce((update_quote->>'balance_after')::numeric,m.outstanding_balance),
      'adjustment',coalesce((update_quote->>'adjustment')::numeric,0),'periods',periods,'reason',update_reason),
   'canDiscount',not active and (public.user_has_role('superadmin') or public.current_role()::text='superadmin'),
   'blockers',to_jsonb(problems),'plan',current_plan,'activationOnly',only_activation,'canActivateWithoutPayment',can_without);
end $$;

create or replace function public.confirmar_reincorporacion_familiar(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.members; h public.members; hist public.inactive_debt_plan; prior app_private.reinstatement_requests;
 request_key text:=p_payload->>'requestId'; selected_id uuid:=(p_payload->>'memberId')::uuid;
 preview jsonb; ids uuid[]; why text; reason text:=btrim(coalesce(p_payload->>'reason',''));
 cut numeric; payment_amount numeric:=0; before_balance numeric; final_amount numeric; financed numeric;
 aux numeric; updating boolean:=coalesce((p_payload->>'updateDebt')::boolean,false); modes text:=p_payload->>'resolution';
 quote jsonb; periods text[]; agreement_id uuid; case_id uuid:=gen_random_uuid(); plan_id uuid; installment jsonb;
 previous_due date; due date; amount numeric; total numeric:=0; n integer:=0; result jsonb; payment_result jsonb;
 document text; activation_only boolean; any_inactive boolean:=false;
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
 if length(reason)<8 or modes not in ('pay','plan') or modes is null then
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
 if activation_only then
   if not coalesce((preview->>'canActivateWithoutPayment')::boolean,false) or modes<>'pay' or updating or cut<>0
     or p_payload->'payment' is not null and p_payload->'payment'<>'null'::jsonb
     or p_payload->'plan' is not null and p_payload->'plan'<>'null'::jsonb then
     raise exception 'El titular ya está activo: se conserva su cuenta y solo vuelven integrantes.' using errcode='22023'; end if;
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
     select * into strict hist from public.inactive_debt_plan where member_id=m.id;
     select array_agg(value) into periods from jsonb_array_elements_text(preview->'update'->'periods');
     quote:=public.regularizar_socio_inactivo(m.id,periods,'ordinaria',m.outstanding_balance,hist.built_at,
       'rf-update:'||md5(request_key),true,null);
     select * into strict m from public.members where id=m.id;
   end if;
   if cut>0 then
     if not coalesce((preview->>'canDiscount')::boolean,false) or length(btrim(coalesce(p_payload->'discount'->>'reason','')))<8 then
       raise exception 'El descuento requiere superadministración y respaldo documental.' using errcode='42501'; end if;
     if cut>greatest(m.outstanding_balance,0) then raise exception 'El descuento supera la deuda.' using errcode='22023'; end if;
     select coalesce(round(sum(pending),2),0) into aux from public.fee_ledger_lines where member_number=m.member_number;
     perform public.regularizar_deuda_administrativa(m.id,-cut,m.outstanding_balance,aux,
       'Reincorporación: '||btrim(p_payload->'discount'->>'reason'),'rf-discount:'||md5(request_key));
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
   insert into app_private.reinstatement_cases(id,member_id,request_id,agreement_id,balance_before,final_amount,discount,household_ids,created_by)
     values(case_id,m.id,request_key,agreement_id,before_balance,final_amount,cut,ids,auth.uid());
   perform app_private.capture_reinstatement_debt(case_id,m,final_amount);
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
   perform public.reincorporar_socio(m.id,ids,request_key);
   if modes='pay' then update public.inactive_reinstatement_agreements set status='cumplido' where id=agreement_id; end if;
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
   'balanceAfter',public.member_dues_balance(m.id),'discount',cut,'payment',payment_result,
   'plan',case when plan_id is not null or activation_only then app_private.reinstatement_plan_json(m.id) else null end,'operational',true);
 insert into app_private.reinstatement_requests(request_id,member_id,operation,payload,result,actor_id)
   values(request_key,m.id,'activate',p_payload,result,auth.uid());
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
   values(auth.uid(),'family_reinstatement_complete','members',m.id,result||jsonb_build_object('requestId',request_key,'reason',reason));
 return result;
end $$;

create or replace function public.cobrar_cuota_plan_reincorporacion(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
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
end $$;

-- El capital financiado conserva sus fuentes. Puerta exige las cuotas pactadas
-- vencidas y las obligaciones sociales nuevas, cada una con su fecha real.
create or replace function app_private.reinstatement_gate_rows(holder public.members)
returns table(due_on date,capital numeric,kind text) language sql stable set search_path='' as $$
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
$$;

create or replace function app_private.gate_admission_periods(holder public.members)
returns table(due_on date,capital numeric) language plpgsql stable set search_path='pg_catalog','public' as $$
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
$$;

create or replace function public.gate_social_standing(p_number text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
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
end $$;

create or replace function app_private.assert_reinstatement_collection(p_member_id uuid,p_rows jsonb)
returns void language plpgsql stable set search_path='' as $$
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
end $$;

create or replace function app_private.reinstatement_remaining(p_member uuid)
returns numeric language sql stable set search_path='' as $$
 select coalesce(sum(i.amount-i.paid),0) from app_private.reinstatement_installments i
 join app_private.reinstatement_plans p on p.id=i.plan_id
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where p.member_id=p_member and p.status='active' and a.status in ('aprobado','vigente')
$$;

create or replace function app_private.reinstatement_period_financed(p_member uuid,p_due date)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from app_private.reinstatement_debt_items d
 join app_private.reinstatement_plans p on p.case_id=d.case_id
 join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where p.member_id=p_member and p.status='active' and a.status in ('aprobado','vigente')
   and d.pending>0.009 and date_trunc('month',d.due_on)=date_trunc('month',p_due))
$$;

create or replace function app_private.reinstatement_unresolved_hold(p_member uuid)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from app_private.reinstatement_debt_items d
 join app_private.reinstatement_cases c on c.id=d.case_id
 left join app_private.reinstatement_plans p on p.case_id=d.case_id
 left join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
 where c.member_id=p_member and d.pending>0.009 and d.due_on is null
   and ((p.id is null and exists(select 1 from app_private.reinstatement_requests r where r.request_id=c.request_id))
     or p.status='revoked' or a.status not in ('aprobado','vigente','cumplido')))
$$;

-- El destino social se toma del recibo. Un scope en una fila no puede convertir
-- una imputación social en tenis. Los débitos sin schedule usan solo el período
-- que ya validó la intención del servidor y su adhesión autorizada.
create or replace function app_private.reinstatement_social_schedule(pay public.member_payments,rows jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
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
end $$;

-- Conservar las funciones vigentes y añadir una guarda acotada al plan formal.
do $patch$
declare def text; needle text; guard text; sig text;
begin
 sig:='public.member_social_standing(uuid)'; def:=pg_get_functiondef(sig::regprocedure);
 if position('-- reinstatement_standing_v1' in def)=0 then
   needle:='  -- recovery_standing_v1:';
   if position(needle in def)=0 then raise exception 'Revisar versión de member_social_standing antes de instalar reincorporación.'; end if;
   guard:=$code$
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
$code$;
   execute replace(def,needle,guard||needle);
 end if;
 foreach sig in array array['public.cobro_assert_due_ons_collectable(uuid,jsonb,jsonb,numeric)',
                           'public.impute_dues_account_payment(uuid,uuid,numeric,jsonb,date,boolean)'] loop
   def:=pg_get_functiondef(sig::regprocedure);
   if position('-- reinstatement_collection_guard_v1' in def)>0 then continue; end if;
   needle:=E'\nbegin\n';
   if position(needle in def)=0 then raise exception 'Revisar función de cobranza %',sig; end if;
   guard:=case when sig like '%cobro_assert%' then $code$
  -- reinstatement_collection_guard_v1
  if coalesce(p_periodos->>'chargeScope','cuota_social') <> 'abono_tenis' then
    perform app_private.assert_reinstatement_collection(p_member_id,p_due_ons);
  end if;
$code$ else $code$
  -- reinstatement_collection_guard_v1
  if app_private.reinstatement_remaining(p_member_id)>0.009 then
    if exists(select 1 from public.member_payments p where p.id=p_payment_id and p.meta->>'chargeScope'='abono_tenis') then return null; end if;
    select app_private.reinstatement_social_schedule(p,p_schedule) into v_schedule from public.member_payments p where p.id=p_payment_id and p.member_id=p_member_id;
    if not found then raise exception 'Falta el recibo de la imputación social.' using errcode='22023'; end if;
  end if;
$code$ end;
   execute overlay(def placing needle||guard from position(needle in def) for length(needle));
 end loop;
 def:=pg_get_functiondef('public.impute_dues_account_payment(uuid,uuid,numeric,jsonb,date,boolean)'::regprocedure);
 if position('-- reinstatement_imputation_sources_v1' in def)=0 then
   needle:='v_old := round(coalesce(v_old, 0), 2);';
   if position(needle in def)=0 then raise exception 'Revisar saldo de imputación antes de instalar reincorporación.'; end if;
   def:=replace(def,needle,needle||E'\n  -- reinstatement_imputation_sources_v1\n  v_old:=greatest(0,v_old-app_private.reinstatement_remaining(p_member_id));');
   needle:='and due_on > date ''1900-01-10''';
   if (length(def)-length(replace(def,needle,'')))/length(needle)<>2 then raise exception 'Revisar selección de obligaciones antes de instalar reincorporación.'; end if;
   def:=replace(def,needle,needle||E'\n    and not app_private.reinstatement_period_financed(p_member_id,due_on)');
   execute def;
 end if;
 def:=pg_get_functiondef('public.member_payment_posts_dues()'::regprocedure);
 if position('-- reinstatement_balance_floor_v1' in def)=0 then
   needle:='  if v_key not like ''cobro:%'' then';
   if position(needle in def)=0 then raise exception 'Revisar asiento del cobro antes de instalar reincorporación.'; end if;
   guard:=$code$
  -- reinstatement_balance_floor_v1
  if app_private.reinstatement_remaining(new.member_id)>0.009 and not coalesce(
    current_setting('app.reinstatement_payment_case',true)=new.meta->>'reinstatementCaseId'
    and exists(select 1 from app_private.reinstatement_cases c where c.id::text=new.meta->>'reinstatementCaseId' and c.member_id=new.member_id),false) then
    v_old:=greatest(0,v_old-app_private.reinstatement_remaining(new.member_id));
    if v_scope in ('','cuota_social') then
      v_schedule:=app_private.reinstatement_social_schedule(new,v_schedule);
    end if;
  end if;
$code$;
   execute replace(def,needle,guard||needle);
 end if;
 def:=pg_get_functiondef('public.assert_social_recovery_checkout(uuid,jsonb,boolean)'::regprocedure);
 if position('-- reinstatement_checkout_guard_v1' in def)=0 then
   needle:=E'\nbegin\n';
   if position(needle in def)=0 then raise exception 'Revisar checkout antes de instalar reincorporación.'; end if;
   guard:=$code$
  -- reinstatement_checkout_guard_v1
  if not coalesce(p_subscription,false) then
    perform app_private.assert_reinstatement_collection(p_member_id,p_items);
  end if;
$code$;
   execute overlay(def placing needle||guard from position(needle in def) for length(needle));
 end if;
 def:=pg_get_functiondef('public.sync_own_dues_standing()'::regprocedure);
 if position('-- reinstatement_surcharge_v1' in def)=0 then
   needle:='and p.due_on < public.club_today()';
   if position(needle in def)=0 then raise exception 'Revisar recargos del portal antes de instalar reincorporación.'; end if;
   def:=replace(def,needle,needle||E'\n      -- reinstatement_surcharge_v1\n      and not app_private.reinstatement_period_financed(m.id,p.due_on)');
   needle:='  update public.members';
   if position(needle in def)=0 then raise exception 'Revisar sincronización de vencimiento antes de instalar reincorporación.'; end if;
   -- El vencimiento del convenio no reemplaza el ancla de liquidación mensual.
   def:=replace(def,needle,E'  if app_private.reinstatement_remaining(m.id)<=0.009 then\n'||needle);
   needle:=E'\n  return jsonb_build_object(\n    ''outstanding'', v_outstanding,';
   if position(needle in def)=0 then raise exception 'Revisar resultado del portal antes de instalar reincorporación.'; end if;
   def:=replace(def,needle,E'\n  end if;\n'||needle);
   execute def;
 end if;
 def:=pg_get_functiondef('public.revert_dues_payment(uuid,text)'::regprocedure);
 if position('-- reinstatement_void_anchor_v1' in def)=0 then
   needle:=E'\n  v_last := nullif';
   if position(needle in def)=0 then raise exception 'Revisar anulación de recibos antes de instalar reincorporación.'; end if;
   guard:=$code$
  -- reinstatement_void_anchor_v1: el origen reabierto no reemplaza el mes social actual.
  if exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then
    v_next:=v_member.next_due_date;
  end if;
$code$;
   def:=replace(def,needle,guard||needle);
   needle:=E'overdue_since = case\n        when coalesce(v_balance, 0)';
   if position(needle in def)=0 then raise exception 'Revisar mora al anular un recibo antes de instalar reincorporación.'; end if;
   def:=replace(def,needle,E'overdue_since = case\n        when exists(select 1 from app_private.reinstatement_allocations a where a.payment_id=p_payment_id and a.installment_id is not null) then v_member.overdue_since\n        when coalesce(v_balance, 0)');
   execute def;
 end if;
end $patch$;

create or replace function app_private.reinstatement_agreement_status()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status not in ('aprobado','vigente','cumplido') then
   update app_private.reinstatement_plans set status='revoked' where agreement_id=new.id and status='active';
 end if;
 return new;
end $$;
drop trigger if exists reinstatement_agreement_status on public.inactive_reinstatement_agreements;
create trigger reinstatement_agreement_status after update of status on public.inactive_reinstatement_agreements
for each row execute function app_private.reinstatement_agreement_status();

-- Última guarda común: ni descuento externo ni otro cobrador puede consumir el
-- capital de un convenio vigente como si fuera saldo social ordinario.
create or replace function app_private.reinstatement_entry_floor()
returns trigger language plpgsql security definer set search_path='' as $$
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
end $$;
drop trigger if exists reinstatement_entry_floor on public.member_dues_entries;
create trigger reinstatement_entry_floor before insert on public.member_dues_entries
for each row execute function app_private.reinstatement_entry_floor();

-- Las importaciones del auxiliar y las liquidaciones toman el mismo bloqueo de
-- ficha que la confirmación; el snapshot no compite con una fuente a medio grabar.
create or replace function app_private.reinstatement_source_lock()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_name='fee_ledger_lines' then
   perform 1 from public.members where member_number=case when tg_op='DELETE' then old.member_number else new.member_number end for update;
 else
   perform 1 from public.members where id=case when tg_op='DELETE' then old.member_id else new.member_id end for update;
 end if;
 return case when tg_op='DELETE' then old else new end;
end $$;
drop trigger if exists reinstatement_source_lock on public.fee_ledger_lines;
create trigger reinstatement_source_lock before insert or update or delete on public.fee_ledger_lines
for each row execute function app_private.reinstatement_source_lock();
drop trigger if exists reinstatement_source_lock on public.member_dues_periods;
create trigger reinstatement_source_lock before insert or update or delete on public.member_dues_periods
for each row execute function app_private.reinstatement_source_lock();

create or replace function app_private.prevent_parallel_legacy_reinstatement_plan()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from app_private.reinstatement_plans p join public.inactive_reinstatement_agreements a on a.id=p.agreement_id
   where p.member_id=new.member_id and p.status='active' and a.status in ('aprobado','vigente')) then
   raise exception 'Esta ficha ya tiene un plan formal de reincorporación. No se puede superponer otro plan.' using errcode='23505'; end if;
 return new;
end $$;
drop trigger if exists prevent_parallel_legacy_reinstatement_plan on public.member_payment_plans;
create trigger prevent_parallel_legacy_reinstatement_plan before insert or update on public.member_payment_plans
for each row execute function app_private.prevent_parallel_legacy_reinstatement_plan();

revoke all on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb),
  public.consultar_plan_reincorporacion(uuid),public.cobrar_cuota_plan_reincorporacion(jsonb) from public,anon,authenticated;
grant execute on function public.preparar_reincorporacion_familiar(uuid),public.confirmar_reincorporacion_familiar(jsonb),
  public.consultar_plan_reincorporacion(uuid),public.cobrar_cuota_plan_reincorporacion(jsonb) to authenticated;
do $permissions$
declare f record;
begin
 for f in select p.oid::regprocedure signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='app_private' and (p.proname like 'reinstatement_%' or p.proname in ('capture_reinstatement_debt',
     'allocate_reinstatement_payment','post_reinstatement_payment','assert_reinstatement_collection','prevent_parallel_legacy_reinstatement_plan'))
 loop execute format('revoke all on function %s from public,anon,authenticated',f.signature); end loop;
end $permissions$;
notify pgrst,'reload schema';

-- La anulación estándar primero marca el recibo y después inserta void:<payment>.
-- Solo esa reversión financiera efectiva reabre el plan; una revisión MP pendiente no lo hace.
create or replace function app_private.reverse_reinstatement_allocation()
returns trigger language plpgsql security definer set search_path='' as $$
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
end $$;
revoke all on function app_private.reverse_reinstatement_allocation() from public,anon,authenticated;
drop trigger if exists reverse_reinstatement_allocation on public.member_dues_entries;
create trigger reverse_reinstatement_allocation after insert on public.member_dues_entries for each row
  when(new.kind='void' and new.source like 'void:%') execute function app_private.reverse_reinstatement_allocation();
