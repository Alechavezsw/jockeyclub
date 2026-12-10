-- Ajuste exclusivo de partidas históricas sin período, individual y auditable.
create schema if not exists app_private;

create or replace function app_private.purge_eligible_line(l public.fee_ledger_lines)
returns boolean language sql immutable set search_path='' as $$
  select l.line_date is null and l.pending > 0
    and (coalesce(l.source,'') like 'connect_admin_reconciliation%'
      or lower(coalesce(l.type_label,'')) like '%ajuste administrativo%')
    and lower(concat_ws(' ', l.type_label,l.source,l.description,l.id)) !~ 'tenis|reclasific|contraajuste|sin ingreso|imputed'
    and lower(coalesce(l.type_label,'')) !~ 'recargo|cuota|pago|abono';
$$;

-- Reutiliza el criterio mensual del historial: aplica cada pago a sus meses
-- nombrados y conserva los remanentes de capital y recargo. Un crédito
-- anterior o un pago mixto sin distribución impide inferir nuevas cuotas.
create or replace function app_private.purge_history_reserve(m public.members, history jsonb, gap numeric)
returns numeric language plpgsql stable set search_path='' as $$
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
end $$;

create or replace function app_private.historical_purge_quote(m public.members)
returns jsonb language plpgsql stable set search_path='' as $$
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
end $$;

create or replace function app_private.require_historical_purge_operator()
returns void language plpgsql stable set search_path='' as $$
begin
  if auth.uid() is null or (public.user_has_role('superadmin') or public.user_has_role('accountant')
    or public.current_role() in ('superadmin','accountant')) is not true then
    raise exception 'Solo Contaduría o Superadministración pueden ajustar saldos históricos.' using errcode='42501';
  end if;
end $$;

create or replace function public.preparar_purga_historica(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare m public.members;
begin
  perform app_private.require_historical_purge_operator();
  select * into strict m from public.members where id=p_member_id;
  return app_private.historical_purge_quote(m) - 'lines';
end $$;

create or replace function public.purgar_saldo_historico(p_member_id uuid,p_amount numeric,p_version text,p_reason text,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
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
end $$;

revoke all on function app_private.purge_eligible_line(public.fee_ledger_lines),
  app_private.purge_history_reserve(public.members,jsonb,numeric),app_private.historical_purge_quote(public.members),
  app_private.require_historical_purge_operator() from public,anon,authenticated;
revoke all on function public.preparar_purga_historica(uuid),public.purgar_saldo_historico(uuid,numeric,text,text,uuid)
  from public,anon;
grant execute on function public.preparar_purga_historica(uuid),public.purgar_saldo_historico(uuid,numeric,text,text,uuid)
  to authenticated;
