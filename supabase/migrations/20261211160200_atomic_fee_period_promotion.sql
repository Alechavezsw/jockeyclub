-- Promover un cierre es una sola operación. No carga ni corrige socios reales.
begin;

create table if not exists app_private.fee_period_promotions (
  id uuid primary key default gen_random_uuid(),
  period_id text not null references public.fee_period_closures(id),
  revision text not null,
  actor_id uuid,
  source text not null,
  effects jsonb not null,
  created_at timestamptz not null default now(),
  unique(period_id,revision)
);
revoke all on app_private.fee_period_promotions from public,anon,authenticated;

create or replace function app_private.can_promote_fee_period()
returns boolean language sql stable set search_path='' as $$
  select coalesce(auth.role(),'')='service_role' or (
    auth.uid() is not null and (public.has_capability('dues.liquidate') or public.has_admin_access()));
$$;

create or replace function app_private.fee_category_key(value text)
returns text language sql immutable set search_path='' as $$
  select regexp_replace(translate(lower(coalesce(value,'')),'áéíóúüñ','aeiouun'),'[^a-z0-9]','','g');
$$;

-- El resumen del acuerdo puede ser leído por su titular aunque el libro
-- auxiliar siga reservado al personal. Sólo devuelve el importe social propio.
create or replace function app_private.frozen_social_period_open(mid uuid,due date)
returns numeric language plpgsql stable security definer set search_path='' as $$
declare m public.members; opened numeric; social_count integer; social_pending numeric; tennis_pending numeric;
begin
  select * into m from public.members where id=mid;
  if not found or not coalesce(
    session_user in ('postgres','supabase_admin') or auth.role()='service_role'
    or public.has_staff_access() or (auth.uid() is not null and m.profile_id=auth.uid()),false) then
    raise insufficient_privilege using message='Sin acceso al resumen del acuerdo.';
  end if;
  select coalesce(d.capital_open,0) into opened from public.member_dues_periods d
    where d.member_id=mid and d.due_on=due;
  opened:=coalesce(opened,0);
  select count(*) filter(where app_private.caja_social_fee(l)),
    coalesce(sum(greatest(coalesce(l.pending,0),0)) filter(where app_private.caja_social_fee(l)),0),
    coalesce(sum(greatest(coalesce(l.pending,0),0)) filter(where public.mp_is_tennis_fee(l.type_label)),0)
    into social_count,social_pending,tennis_pending
    from public.fee_ledger_lines l where l.member_number=m.member_number
      and to_char(l.line_date,'YYYY-MM')=to_char(due,'YYYY-MM');
  if social_count>0 and abs(social_pending+tennis_pending-opened)<0.01 then return social_pending; end if;
  -- Sin un desglose conciliado se conserva el cálculo previo del acuerdo.
  return opened;
end $$;
revoke all on function app_private.frozen_social_period_open(uuid,date) from public,anon;
grant execute on function app_private.frozen_social_period_open(uuid,date) to authenticated,service_role;

create or replace view public.member_dues_frozen_agreement_balances
with (security_invoker = true) as
select a.id,a.member_id,a.status,a.original_amount,a.no_repricing,a.no_surcharge,
  a.authorized_by,a.authorized_by_label,a.authorized_at,a.note,
  coalesce(periods.remaining_amount,0) as remaining_amount,
  greatest(0,round(a.original_amount-coalesce(periods.remaining_amount,0),2)) as paid_amount,
  coalesce(periods.periods,'[]'::jsonb) as periods
from public.member_dues_frozen_agreements a
left join lateral (
  select round(coalesce(sum(x.social_open),0),2) as remaining_amount,
    coalesce(jsonb_agg(jsonb_build_object('dueOn',to_char(x.due_on,'YYYY-MM-DD'),
      'capitalAuthorized',x.capital_authorized,'capitalOpen',x.social_open) order by x.due_on),'[]'::jsonb) as periods
  from (
    select p.due_on,p.capital_authorized,app_private.frozen_social_period_open(p.member_id,p.due_on) as social_open
    from public.member_dues_frozen_periods p where p.agreement_id=a.id
  ) x
) periods on true;

-- La cotización ya comprobó que el período combina ambos conceptos. El cobro
-- social debe usar el mismo circuito separado incluso si no cambia la tarifa.
create or replace function app_private.caja_use_canonical_path(mid uuid,form jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,public as $$
declare d text; q jsonb;
begin
  if coalesce((form->>'creditApplied')::numeric,0)>0
    or coalesce((form->>'tennisAmount')::numeric,0)>0
    or lower(coalesce(form->>'chargeScope','')) in ('abono_tenis','addon','tenis') then return true; end if;
  for d in select value from jsonb_array_elements_text(coalesce(form->'dueOns','[]')) loop
    q:=app_private.caja_social_period_quote(mid,d::date);
    if coalesce((q->>'repriced')::boolean,false) or coalesce((q->>'verifiedRemainder')::boolean,false)
      or coalesce((q->>'tennisIncluded')::boolean,false) then return true; end if;
  end loop;
  return false;
end $$;

-- Incluye el estado financiero, no sólo la fecha del cierre. Un cobro o una
-- corrección entre preview y confirmación obliga a volver a preparar el lote.
create or replace function app_private.fee_period_promotion_revision(p public.fee_period_closures)
returns text language sql stable set search_path='' as $$
  with targets as (
    select m.* from public.members m where m.member_number in (
      select c->>'memberId' from jsonb_array_elements(coalesce(p.pack->'charges','[]')) c
    )
  )
  select md5(jsonb_build_object('closure',to_jsonb(p),'today',public.club_today(),
    'members',coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from targets t),'[]'),
    'periods',coalesce((select jsonb_agg(to_jsonb(d) order by d.member_id,d.due_on)
      from public.member_dues_periods d join targets t on t.id=d.member_id),'[]'),
    'entries',coalesce((select jsonb_agg(to_jsonb(e) order by e.id)
      from public.member_dues_entries e join targets t on t.id=e.member_id),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(v) order by v.id)
      from public.member_payments v join targets t on t.id=v.member_id),'[]'),
    'imputations',coalesce((select jsonb_agg(to_jsonb(i) order by i.id)
      from public.dues_imputations i join targets t on t.id=i.member_id),'[]'),
    'auxiliary',coalesce((select jsonb_agg(to_jsonb(l) order by l.id)
      from public.fee_ledger_lines l join targets t on t.member_number=l.member_number),'[]'),
    'plans',coalesce((select jsonb_agg(to_jsonb(q) order by q.member_id)
      from public.member_payment_plans q join targets t on t.id=q.member_id),'[]'),
    'agreements',coalesce((select jsonb_agg(to_jsonb(a) order by a.id)
      from public.member_dues_frozen_agreements a join targets t on t.id=a.member_id),'[]'),
    'frozenPeriods',coalesce((select jsonb_agg(to_jsonb(f) order by f.agreement_id,f.due_on)
      from public.member_dues_frozen_periods f join targets t on t.id=f.member_id),'[]'),
    'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'categories',a.fee_categories,'active',a.is_active) order by a.id)
      from public.fee_ledger_accounts a),'[]'))::text);
$$;

create or replace function app_private.fee_period_promotion_plan(p public.fee_period_closures)
returns jsonb language plpgsql stable set search_path='' as $$
declare c jsonb; m public.members; due date; ym text:=to_char(make_date(p.year,p.month,1),'YYYY-MM');
  tier text; amount numeric; account text; skip_reason text; is_tennis boolean; social_exists boolean;
  fixed boolean; installment jsonb; plan_count integer; advance numeric; planned text[]:='{}'; seen text[]:='{}';
  charges jsonb:='[]'; skipped jsonb:='[]'; key text; label text; blocked text[]:='{}';
  prior_open numeric; prior_aux numeric;
begin
  if jsonb_typeof(p.pack->'charges') is distinct from 'array' then
    raise exception 'La liquidación no guarda cargos verificables por socio.' using errcode='22023'; end if;
  for c in select value from jsonb_array_elements(p.pack->'charges') loop
    if jsonb_typeof(c) is distinct from 'object' or coalesce(c->>'memberId','')='' or
      jsonb_typeof(c->'addAmount') is distinct from 'number' then
      raise exception 'Hay un cargo sin socio o importe válido.' using errcode='22023'; end if;
    amount:=(c->>'addAmount')::numeric;
    if amount<0 or amount>10000000 or amount<>round(amount,2) then
      raise exception 'El cargo de liquidación no es válido.' using errcode='22023'; end if;
    if amount=0 then continue; end if;
    select * into strict m from public.members where member_number=c->>'memberId';
    tier:=lower(coalesce(nullif(c->>'tierId',''),''));
    if tier='' or coalesce(c->>'dueOn','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then
      raise exception 'Cada cargo necesita categoría y vencimiento.' using errcode='22023'; end if;
    due:=(c->>'dueOn')::date;
    if to_char(due,'YYYY-MM')<>ym then raise exception 'El cargo corresponde a otro mes.' using errcode='22023'; end if;
    key:=m.id::text||':'||tier;
    if key=any(seen) then raise exception 'El lote repite socio y concepto.' using errcode='22023'; end if;
    seen:=array_append(seen,key); skip_reason:=null; fixed:=false; installment:=null;
    is_tennis:=tier='abono_tenis';
    if m.id::text=any(blocked) then skip_reason:='needs_reconciliation';
    elsif m.status::text<>'active' then skip_reason:='inactive';
    elsif coalesce(m.meta->>'duesFreeThrough','') ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
      and ym<=m.meta->>'duesFreeThrough' then skip_reason:='dues_free';
    elsif not is_tennis then
      if coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number then skip_reason:='dependent';
      elsif public.member_is_dues_exempt(m) then skip_reason:='exempt';
      elsif exists(select 1 from public.member_payment_plans q cross join lateral jsonb_array_elements(q.installments) i
        where q.member_id=m.id and q.status in ('active','closed') and coalesce((i->>'linkedToDues')::boolean,true)
          and left(i->>'dueOn',7)=ym and (i->>'payable')::numeric>0
          and coalesce((i->>'paid')::numeric,0)>=(i->>'payable')::numeric-0.009) then skip_reason:='plan_paid';
      elsif m.meta->'socialBillingExcluded'='true'::jsonb or (
        m.meta ? 'socialBillingResumeFrom' and (coalesce(m.meta->>'socialBillingResumeFrom','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
          or ym<m.meta->>'socialBillingResumeFrom')) then skip_reason:='social_excluded';
      elsif public.member_social_month_fully_covered(m.id,ym) then skip_reason:='covered';
      elsif public.cobro_due_is_frozen(m.id,due) then skip_reason:='frozen';
      else
        select exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number
          and to_char(l.line_date,'YYYY-MM')=ym and app_private.caja_social_fee(l))
          or exists(select 1 from public.member_dues_periods d where d.member_id=m.id
            and to_char(d.due_on,'YYYY-MM')=ym and d.capital>0 and not exists(
              select 1 from public.fee_ledger_lines l where l.member_number=m.member_number
                and to_char(l.line_date,'YYYY-MM')=ym and public.mp_is_tennis_fee(l.type_label)))
          into social_exists;
        if social_exists then skip_reason:='existing_obligation'; end if;
      end if;
    elsif exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number
      and to_char(l.line_date,'YYYY-MM')=ym and public.mp_is_tennis_fee(l.type_label)) then skip_reason:='existing_addon';
    end if;
    if skip_reason is null and not is_tennis then
      select count(*),jsonb_agg(i)->0 into plan_count,installment
        from public.member_payment_plans q cross join lateral jsonb_array_elements(q.installments) i
        where q.member_id=m.id and q.status='active' and coalesce((i->>'linkedToDues')::boolean,true)
          and left(i->>'dueOn',7)=ym and (i->>'payable')::numeric>coalesce((i->>'paid')::numeric,0)+0.009;
      if plan_count>1 then raise exception 'El plan del socio % repite el mes.',m.member_number using errcode='22023'; end if;
      if plan_count=1 then
        if m.id::text=any(planned) or tier like 'interes_%' then skip_reason:='included_in_plan';
        else
          if app_private.recovery_social_credit(m)>0.009 then
            skip_reason:='needs_reconciliation'; blocked:=array_append(blocked,m.id::text);
          end if;
          select coalesce(sum(i.capital),0) into advance from public.dues_imputations i
            join public.member_payments pay on pay.id=i.payment_id
            where i.member_id=m.id and to_char(i.due_on,'YYYY-MM')=ym and i.kind='adelanto' and i.voided_at is null
              and coalesce(pay.meta->>'status','paid') not in ('void','voided','cancelled','refunded');
          if advance>coalesce((installment->>'paid')::numeric,0)+0.009 then
            skip_reason:='needs_reconciliation'; blocked:=array_append(blocked,m.id::text);
          end if;
          amount:=(installment->>'payable')::numeric-coalesce((installment->>'paid')::numeric,0)+advance;
          due:=(installment->>'dueOn')::date; fixed:=true; planned:=array_append(planned,m.id::text);
          select coalesce(sum(d.capital_open),0) into prior_open from public.member_dues_periods d
            where d.member_id=m.id and to_char(d.due_on,'YYYY-MM')=ym;
          select coalesce(sum(greatest(coalesce(l.pending,0),0)),0) into prior_aux from public.fee_ledger_lines l
            where l.member_number=m.member_number and to_char(l.line_date,'YYYY-MM')=ym
              and (app_private.caja_social_fee(l) or public.mp_is_tennis_fee(l.type_label));
          if abs(prior_open-prior_aux)>0.009 then
            skip_reason:='needs_reconciliation'; blocked:=array_append(blocked,m.id::text);
          end if;
        end if;
      end if;
    end if;
    if skip_reason is not null then
      skipped:=skipped||jsonb_build_array(jsonb_build_object('memberId',m.id,'memberNumber',m.member_number,'tierId',tier,'reason',skip_reason));
      continue;
    end if;
    if amount<=0 or amount>10000000 or amount<>round(amount,2) then
      raise exception 'El importe final del plan no es válido.' using errcode='22023'; end if;
    if exists(select 1 from public.member_dues_entries e where e.member_id=m.id and e.source='liquidacion:'||m.member_number||':'||due::text) then
      raise exception 'El socio % ya tiene una imputación previa para este mes. No se duplicará.',m.member_number using errcode='22023'; end if;
    label:=coalesce(nullif(c->>'category',''),tier); account:=null;
    select a.id into account from public.fee_ledger_accounts a where a.is_active and exists(
      select 1 from unnest(a.fee_categories) cat where app_private.fee_category_key(cat) in (
        app_private.fee_category_key(label),app_private.fee_category_key(tier))) order by a.id limit 1;
    if account is null then raise exception 'Falta cuenta auxiliar para la categoría %.',label using errcode='22023'; end if;
    charges:=charges||jsonb_build_array(jsonb_build_object('memberId',m.member_number,'memberDbId',m.id,
      'memberName',m.full_name,'dni',m.document_number,'tierId',tier,'category',label,'dueOn',due,
      'addAmount',amount,'accountId',account,'fixed',fixed));
  end loop;
  -- Si una cuenta necesita conciliación, tampoco se procesa otro concepto de
  -- esa misma cuenta que haya aparecido antes en el lote.
  for c in select value from jsonb_array_elements(charges) x where x->>'memberDbId'=any(blocked) loop
    skipped:=skipped||jsonb_build_array(jsonb_build_object('memberId',c->>'memberDbId',
      'memberNumber',c->>'memberId','tierId',c->>'tierId','reason','needs_reconciliation'));
  end loop;
  select coalesce(jsonb_agg(x),'[]') into charges from jsonb_array_elements(charges) x where not(x->>'memberDbId'=any(blocked));
  if exists(select 1 from jsonb_array_elements(charges) x group by x->>'memberId' having count(distinct x->>'dueOn')>1) then
    raise exception 'Un socio tiene más de un vencimiento en el mismo lote. Revisá su calendario.' using errcode='22023'; end if;
  return jsonb_build_object('charges',charges,'skipped',skipped,'amount',coalesce((select sum((x->>'addAmount')::numeric) from jsonb_array_elements(charges) x),0));
end $$;

create or replace function public.get_fee_period_promotion_preview(p_period_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare p public.fee_period_closures; projection jsonb; available date;
begin
  if not coalesce(app_private.can_promote_fee_period(),false) then raise insufficient_privilege using message='Sin permiso para procesar cuotas.'; end if;
  select * into strict p from public.fee_period_closures where id=p_period_id;
  if p.status='processed' then return jsonb_build_object('periodId',p.id,'alreadyProcessed',true,'canPromote',false,'period',to_jsonb(p)); end if;
  if p.status<>'pending' or p.year*12+p.month<2026*12+11 then raise exception 'Solo se procesa un pendiente de Connect.' using errcode='22023'; end if;
  if coalesce(p.pack->>'availableAt','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$' then raise exception 'Falta la fecha de disponibilidad.' using errcode='22023'; end if;
  available:=(p.pack->>'availableAt')::date;
  projection:=app_private.fee_period_promotion_plan(p);
  return jsonb_build_object('periodId',p.id,'revision',app_private.fee_period_promotion_revision(p),
    'availableAt',available,'canPromote',available<=public.club_today() and make_date(p.year,p.month,1)<=public.club_today(),
    'period',to_jsonb(p),'amount',projection->'amount','chargeCount',jsonb_array_length(projection->'charges'),
    'skipped',projection->'skipped');
end $$;

create or replace function app_private.fee_period_live_result(p public.fee_period_closures)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('period',to_jsonb(p),
    'balances',coalesce((select jsonb_agg(jsonb_build_object('memberId',m.member_number,'memberDbId',m.id,
      'outstandingBalance',m.outstanding_balance,'meta',m.meta,'updatedAt',m.updated_at,'nextDueDate',m.next_due_date)
      order by m.id) from public.members m where m.member_number in (
        select c->>'memberId' from jsonb_array_elements(coalesce(p.pack->'requestedCharges',p.pack->'charges','[]')) c)),'[]'),
    'accountBalances',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'balance',a.balance) order by a.id)
      from public.fee_ledger_accounts a where a.id in (
        select l.account_id from public.fee_ledger_lines l where l.id like 'fll-%-'||p.id||'-%')),'[]'));
$$;

create or replace function public.promote_fee_period_atomic(p_period_id text,p_expected_revision text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.fee_period_closures; projection jsonb; charges jsonb; deltas jsonb; grouped record;
  c jsonb; before_open numeric; after_open numeric; remaining_open numeric; advance_left numeric;
  pending numeric; collected numeric; line_id text; source_key text; entry_id uuid; mid uuid;
  saved_plan jsonb; fixed_open numeric; agreement public.member_dues_frozen_agreements;
  promotion_id uuid:=gen_random_uuid(); revision text; result jsonb; applied_amount numeric:=0;
  saved_pack jsonb; prior_accounts jsonb; applied_lines jsonb; applied_concepts jsonb;
begin
  if not coalesce(app_private.can_promote_fee_period(),false) then raise insufficient_privilege using message='Sin permiso para procesar cuotas.'; end if;
  select * into strict p from public.fee_period_closures where id=p_period_id for update;
  -- Las fichas se bloquean siempre en orden UUID, igual que las demás fuentes
  -- financieras. Dos clientes no pueden reclamar ni cobrar el mismo lote a medias.
  perform 1 from public.members m where m.member_number in (
    select x->>'memberId' from jsonb_array_elements(coalesce(p.pack->'charges','[]')) x
  ) order by m.id for update;
  if p.status='processed' then
    return app_private.fee_period_live_result(p)||jsonb_build_object('applied',false,'alreadyProcessed',true,'skipped','[]'::jsonb);
  end if;
  if p.status<>'pending' or p.year*12+p.month<2026*12+11 then raise exception 'Solo se procesa un pendiente de Connect.' using errcode='22023'; end if;
  if coalesce(p.pack->>'availableAt','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])-[0-9]{2}$'
    or (p.pack->>'availableAt')::date>public.club_today() or make_date(p.year,p.month,1)>public.club_today() then
    raise exception 'La liquidación todavía no está disponible.' using errcode='22023'; end if;
  revision:=app_private.fee_period_promotion_revision(p);
  if nullif(p_expected_revision,'') is null or p_expected_revision is distinct from revision then
    raise exception 'El cierre o una cuenta cambió desde la revisión. Volvé a preparar la liquidación.' using errcode='40001'; end if;
  projection:=app_private.fee_period_promotion_plan(p); charges:=projection->'charges';
  perform 1 from public.fee_ledger_accounts a where a.id in (
    select x->>'accountId' from jsonb_array_elements(charges) x) order by a.id for update;
  select coalesce(jsonb_object_agg(m.id::text,jsonb_build_object(
    'open',coalesce((select d.capital_open from public.member_dues_periods d where d.member_id=m.id and d.due_on=(t.due_on)::date),0),
    'payments',md5(coalesce((select jsonb_agg(to_jsonb(v) order by v.id) from public.member_payments v where v.member_id=m.id),'[]')::text),
    'imputations',md5(coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.dues_imputations i where i.member_id=m.id),'[]')::text))), '{}')
    into prior_accounts from (select distinct x->>'memberDbId' member_id,x->>'dueOn' due_on from jsonb_array_elements(charges) x) t
      join public.members m on m.id=t.member_id::uuid;
  select coalesce(jsonb_agg(jsonb_build_object('memberId',g.member_number,'amount',g.amount,'addOnOnly',g.addon_only,
    'periods',jsonb_build_array(jsonb_build_object('dueOn',g.due_on,'capital',g.amount,'lateBase',g.late_base,'tennisCapital',g.tennis)))),'[]')
    into deltas from (
      select x->>'memberId' member_number,x->>'dueOn' due_on,sum((x->>'addAmount')::numeric) amount,
        sum(case when x->>'tierId' in ('socio_familiar','socio_individual') and not (x->>'fixed')::boolean then (x->>'addAmount')::numeric else 0 end) late_base,
        sum(case when x->>'tierId'='abono_tenis' then (x->>'addAmount')::numeric else 0 end) tennis,
        bool_and(x->>'tierId'='abono_tenis') addon_only
      from jsonb_array_elements(charges) x group by x->>'memberId',x->>'dueOn'
    ) g;
  -- Una sola llamada por cierre conserva la lógica vigente de crédito y evita
  -- reconstruir sus tablas de trabajo para cada socio del padrón.
  if jsonb_array_length(deltas)>0 then perform app_private.apply_fee_period_balance_deltas(deltas); end if;
  for grouped in select x->>'memberId' member_number,(x->>'memberDbId')::uuid member_id,
    (x->>'dueOn')::date due_on,sum((x->>'addAmount')::numeric) amount,
    sum(case when x->>'tierId' in ('socio_familiar','socio_individual') and not (x->>'fixed')::boolean then (x->>'addAmount')::numeric else 0 end) late_base,
    sum(case when x->>'tierId'='abono_tenis' then (x->>'addAmount')::numeric else 0 end) tennis,
    bool_and(x->>'tierId'='abono_tenis') addon_only,bool_or((x->>'fixed')::boolean) fixed,jsonb_agg(x) charges
    from jsonb_array_elements(charges) x group by x->>'memberId',x->>'memberDbId',x->>'dueOn' order by x->>'memberDbId'
  loop
    mid:=grouped.member_id;
    before_open:=(prior_accounts#>>array[mid::text,'open'])::numeric;
    source_key:='liquidacion:'||grouped.member_number||':'||grouped.due_on::text;
    select id into entry_id from public.member_dues_entries where member_id=mid and source=source_key;
    if entry_id is null then raise exception 'No se pudo verificar el cargo del socio %. Se revirtió el cierre.',grouped.member_number using errcode='40001'; end if;
    -- La fuente distingue una nueva generación autorizada después de reabrir.
    -- Las llamadas libres a apply_member_balance_deltas quedan retiradas abajo.
    update public.member_dues_entries set source=source_key||':period:'||p.id||':'||promotion_id::text where id=entry_id;
    select capital_open into after_open from public.member_dues_periods where member_id=mid and due_on=grouped.due_on;
    if after_open is null or after_open<before_open or after_open-before_open>grouped.amount+0.009 then
      raise exception 'La obligación del socio % no coincide con el cargo. Se revirtió el cierre.',grouped.member_number using errcode='40001'; end if;
    remaining_open:=after_open-before_open;
    select coalesce(sum(i.capital),0) into advance_left from public.dues_imputations i join public.member_payments pay on pay.id=i.payment_id
      where i.member_id=mid and i.due_on=grouped.due_on and i.kind='adelanto' and i.voided_at is null
        and coalesce(pay.meta->>'status','paid') not in ('void','voided','cancelled','refunded');
    -- El crédito social no reduce el abono deportivo. Los cobrados del auxiliar
    -- sólo se respaldan con una imputación de un pago que ya existe.
    for c in select value from jsonb_array_elements(grouped.charges) x
      order by case when x->>'tierId'='abono_tenis' then 0 else 1 end,x->>'tierId'
    loop
      pending:=least((c->>'addAmount')::numeric,remaining_open); remaining_open:=remaining_open-pending;
      collected:=case when c->>'tierId'='abono_tenis' then 0 else least((c->>'addAmount')::numeric-pending,advance_left) end;
      advance_left:=advance_left-collected;
      line_id:='fll-'||(c->>'accountId')||'-'||p.id||'-'||grouped.member_number||'-'||(c->>'tierId');
      insert into public.fee_ledger_lines(id,account_id,member_number,member_name,dni,line_date,date_label,
        type_label,description,amount,pending,collected,source)
      values(line_id,c->>'accountId',grouped.member_number,coalesce(c->>'memberName',''),coalesce(c->>'dni',''),
        make_date(p.year,p.month,1),to_char(make_date(p.year,p.month,1),'YYYY-MM'),
        case when (c->>'fixed')::boolean then 'Cuota social (plan autorizado)' else 'Cuota ('||(c->>'category')||')' end,
        'Liquidación mensual '||to_char(make_date(p.year,p.month,1),'YYYY-MM'),(c->>'addAmount')::numeric,pending,collected,'liquidation');
      update public.fee_ledger_accounts set balance=balance+(c->>'addAmount')::numeric where id=c->>'accountId';
    end loop;
    if grouped.fixed then
      select coalesce(sum(l.pending),0) into fixed_open from public.fee_ledger_lines l
        where l.member_number=grouped.member_number and to_char(l.line_date,'YYYY-MM')=to_char(grouped.due_on,'YYYY-MM')
          and app_private.caja_social_fee(l);
      if fixed_open>0.009 then
        select * into agreement from public.member_dues_frozen_agreements where member_id=mid and status='active' for update;
        if not found then
          insert into public.member_dues_frozen_agreements(member_id,original_amount,authorized_by,authorized_by_label,note)
          values(mid,0,auth.uid(),'Plan autorizado · liquidación mensual',
            'Activación del calendario previamente autorizado; cierre '||p.id) returning * into agreement;
        end if;
        if exists(select 1 from public.member_dues_frozen_periods f where f.agreement_id=agreement.id and f.due_on=grouped.due_on) then
          raise exception 'El mes del plan ya está incorporado al acuerdo. Actualizá la liquidación.' using errcode='40001'; end if;
        insert into public.member_dues_frozen_periods(agreement_id,member_id,due_on,capital_authorized)
          values(agreement.id,mid,grouped.due_on,fixed_open);
        update public.member_dues_frozen_agreements set original_amount=original_amount+fixed_open where id=agreement.id;
        update public.members set meta=coalesce(meta,'{}')||jsonb_build_object('frozenDuesAgreement',(
          select to_jsonb(a) from public.member_dues_frozen_agreement_balances a where a.id=agreement.id
        )) where id=mid;
        select to_jsonb(q) into saved_plan from public.member_payment_plans q where q.member_id=mid;
        insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
          values(auth.uid(),'payment_plan_period_activated','members',mid,jsonb_build_object('periodId',p.id,
            'promotionId',promotion_id,'dueOn',grouped.due_on,'capital',fixed_open,'agreementId',agreement.id,'plan',saved_plan));
      end if;
    end if;
    perform app_private.caja_refresh_financial_state(mid);
    if prior_accounts#>>array[mid::text,'payments'] is distinct from (select md5(coalesce(jsonb_agg(to_jsonb(v) order by v.id),'[]')::text) from public.member_payments v where v.member_id=mid)
      or prior_accounts#>>array[mid::text,'imputations'] is distinct from (select md5(coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]')::text) from public.dues_imputations i where i.member_id=mid) then
      raise exception 'La liquidación no puede modificar comprobantes ni imputaciones.' using errcode='40001'; end if;
    applied_amount:=applied_amount+grouped.amount;
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('identifier',g.tier||':'||g.unit::text,'tierId',g.tier,
    'name',g.label,'holders',g.holders,'unit',g.unit,'total',g.total) order by g.label,g.unit),'[]'),
    coalesce(jsonb_agg(jsonb_build_object('id',g.tier||':'||g.unit::text,'tierId',g.tier,
    'label',g.label,'holders',g.holders,'amount',g.unit,'total',g.total) order by g.label,g.unit),'[]')
    into applied_lines,applied_concepts from (
      select x->>'tierId' tier,x->>'category' label,(x->>'addAmount')::numeric unit,
        count(*) holders,sum((x->>'addAmount')::numeric) total
      from jsonb_array_elements(charges) x group by x->>'tierId',x->>'category',(x->>'addAmount')::numeric
    ) g;
  saved_pack:=coalesce(p.pack,'{}')||jsonb_build_object('requestedCharges',p.pack->'charges','charges',charges,
    'concepts',applied_concepts,'requestedConcepts',p.pack->'concepts',
    'total',applied_amount,'processedAt',public.club_today(),'promotionId',promotion_id,'promotionRevision',revision,
    'promotionSkipped',projection->'skipped','history',coalesce(p.pack->'history','[]')||jsonb_build_array(
      jsonb_build_object('type','processed_atomic','at',now(),'amount',applied_amount,'byId',auth.uid(),
        'by',case when auth.role()='service_role' then 'Cron de liquidación' else 'Liquidación de Connect' end)));
  update public.fee_period_closures set status='processed',amount=applied_amount,lines=applied_lines,pack=saved_pack where id=p.id returning * into p;
  result:=app_private.fee_period_live_result(p)||jsonb_build_object('applied',true,'alreadyProcessed',false,
    'promotionId',promotion_id,'skipped',projection->'skipped');
  insert into app_private.fee_period_promotions(id,period_id,revision,actor_id,source,effects)
    values(promotion_id,p.id,revision,auth.uid(),case when auth.role()='service_role' then 'cron' else 'app' end,
      jsonb_build_object('amount',applied_amount,'charges',jsonb_array_length(charges),'skipped',projection->'skipped'));
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,payload)
    values(auth.uid(),'fee_period_promoted_atomic','fee_period_closures',null,
      jsonb_build_object('periodId',p.id,'promotionId',promotion_id,'revision',revision,'amount',applied_amount,'skipped',projection->'skipped'));
  return result;
end $$;

create or replace function app_private.require_atomic_fee_period_promotion()
returns trigger language plpgsql set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status='processed' and old.pack ? 'promotionId'
    and new.status is distinct from old.status then
    raise exception 'Este cierre tiene cuotas y acuerdos conciliados. Usá Corregir deuda para rectificar la cuenta de cada socio.' using errcode='42501';
  end if;
  if new.status='processed' and (tg_op='INSERT' or old.status<>'processed')
    and current_user not in ('postgres','supabase_admin') then
    raise exception 'La liquidación se procesa completa mediante promote_fee_period_atomic.' using errcode='42501';
  end if;
  return new;
end $$;
drop trigger if exists require_atomic_fee_period_promotion on public.fee_period_closures;
create trigger require_atomic_fee_period_promotion before insert or update of status on public.fee_period_closures
  for each row execute function app_private.require_atomic_fee_period_promotion();

-- Mantiene la imputación actual de crédito/adelantos sin duplicar sus reglas.
-- El endpoint antiguo sigue atendiendo la restitución de órdenes sin períodos;
-- un lote mensual sólo entra por la promoción completa.
do $copy$
declare definition text;
begin
  if to_regprocedure('app_private.apply_fee_period_balance_deltas(jsonb)') is null then
    definition:=pg_get_functiondef('public.apply_member_balance_deltas(jsonb)'::regprocedure);
    if position('FUNCTION public.apply_member_balance_deltas(' in definition)=0 then
      raise exception 'No se pudo identificar la imputación vigente de cuotas.';
    end if;
    execute replace(definition,'FUNCTION public.apply_member_balance_deltas(',
      'FUNCTION app_private.apply_fee_period_balance_deltas(');
  end if;
end $copy$;
revoke all on function app_private.apply_fee_period_balance_deltas(jsonb) from public,anon,authenticated,service_role;
create or replace function public.apply_member_balance_deltas(p_deltas jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  if jsonb_typeof(p_deltas) is distinct from 'array' then raise exception 'El lote no es válido.' using errcode='22023'; end if;
  if exists(select 1 from jsonb_array_elements(p_deltas) d where jsonb_typeof(d->'periods')='array'
    and jsonb_array_length(d->'periods')>0) then
    raise exception 'Los cargos mensuales se procesan junto con el cierre y su auxiliar.' using errcode='42501'; end if;
  perform app_private.apply_fee_period_balance_deltas(p_deltas);
end $$;
revoke all on function app_private.fee_period_promotion_revision(public.fee_period_closures) from public,anon,authenticated,service_role;
revoke all on function app_private.fee_period_promotion_plan(public.fee_period_closures) from public,anon,authenticated,service_role;
revoke all on function app_private.fee_period_live_result(public.fee_period_closures) from public,anon,authenticated,service_role;
revoke all on function public.get_fee_period_promotion_preview(text) from public,anon;
revoke all on function public.promote_fee_period_atomic(text,text) from public,anon;
grant execute on function public.get_fee_period_promotion_preview(text),public.promote_fee_period_atomic(text,text) to authenticated,service_role;
notify pgrst,'reload schema';
commit;
