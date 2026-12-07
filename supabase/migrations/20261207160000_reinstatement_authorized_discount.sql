-- Discount authorized at reinstatement: one transaction, no payment or cash receipt.
-- Reuses the installed audited accounting adjustment and lifecycle RPCs.
create or replace function public.confirmar_reactivacion_padron(p_member_id uuid,p_reason text,p_meta jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
  m public.members;
  entry jsonb := p_meta->'lastLifecycle';
  cut numeric := coalesce((p_meta->>'reactivateDiscount')::numeric,0);
  doc text := btrim(coalesce(p_meta->>'reactivateDiscountDetail',''));
  request_key text := entry->>'requestId';
  before_balance numeric;
  after_balance numeric;
  aux numeric;
  result jsonb;
  agreement public.inactive_reinstatement_agreements;
begin
  if auth.uid() is null or not coalesce(public.can_operate_inactive_reinstatement(),false)
    or entry->>'action' is distinct from 'activate' then
    raise exception 'Falta autorización de reincorporación.' using errcode='42501';
  end if;
  if cut = 0 then
    return public.cambiar_estado_socio(p_member_id,'active',p_reason,p_meta);
  end if;
  if cut < 0 or cut <> round(cut,2) or length(doc) not between 8 and 1000
    or not coalesce(public.user_has_role('superadmin') or public.current_role()='superadmin',false)
    or request_key is null or request_key !~ '^[A-Za-z0-9._:-]{8,80}$' then
    raise exception 'El descuento requiere superadministración y respaldo documental.' using errcode='42501';
  end if;
  select * into strict m from public.members where id=p_member_id for update;
  -- An already completed request never creates a second adjustment.
  if m.meta#>>'{lastLifecycle,requestId}'=request_key and public.member_is_operational(m,public.club_today()) then
    return public.cambiar_estado_socio(p_member_id,'active',p_reason,p_meta);
  end if;
  if public.member_is_operational(m,public.club_today()) or public.member_is_dues_exempt(m)
    or coalesce(nullif(m.meta->>'familyPrincipalNumber',''),m.member_number)<>m.member_number
    or coalesce(m.meta->>'historicalDuplicate','false')='true'
    or (nullif(m.meta->>'canonicalMemberNumber','') is not null and m.meta->>'canonicalMemberNumber'<>m.member_number)
    or m.status::text is distinct from entry->>'expectedStatus'
    or nullif(m.meta->>'bajaFecha','') is distinct from nullif(entry->>'expectedBaja','')
    or nullif(m.meta->>'bajaRegistradaAt','') is distinct from nullif(entry->>'expectedBajaAt','')
    or coalesce(nullif(entry->>'expectedPrincipal',''),m.member_number)<>m.member_number then
    raise exception 'La ficha cambió o no es un titular inactivo elegible.';
  end if;
  before_balance := public.member_dues_balance(m.id);
  after_balance := round(before_balance-cut,2);
  if before_balance is distinct from (entry->>'expectedBalance')::numeric
    or before_balance is distinct from m.outstanding_balance
    or cut > before_balance or after_balance is distinct from (p_meta->>'reactivateMonto')::numeric then
    raise exception 'El saldo cambió o el descuento supera la deuda.';
  end if;
  -- Do not allocate a social discount across tennis, other service balances,
  -- active frozen agreements or unclassified open auxiliary concepts.
  if exists(select 1 from public.member_dues_entries e where e.member_id=m.id
     and e.charge_scope is not null and e.charge_scope<>'cuota_social'
     group by e.charge_scope having abs(sum(e.amount))>0.009)
    or exists(select 1 from public.member_dues_frozen_agreements f where f.member_id=m.id and f.status='active')
    or exists(select 1 from public.fee_ledger_lines l where l.member_number=m.member_number and l.pending>0.009
      and not (l.type_label ~* '^Cuota [(]SOCIO (INDIVIDUAL|FAMILIAR)' or l.type_label ~* '^Cuota social'
        or l.type_label ~* '^Recargo (histórico de cuota|de Cuota)' or l.type_label='AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)')) then
    raise exception 'Hay conceptos separados o acuerdos vigentes; requiere conciliación antes del descuento.';
  end if;
  select coalesce(round(sum(pending)::numeric,2),0) into aux from public.fee_ledger_lines where member_number=m.member_number;
  if aux is distinct from (entry->>'expectedAuxiliary')::numeric then
    raise exception 'Cambió el auxiliar. Volvé a abrir la ficha.';
  end if;
  if exists(select 1 from public.inactive_reinstatement_agreements a where a.member_id=m.id and a.status in ('aprobado','vigente')) then
    select * into agreement from public.inactive_reinstatement_agreements a
      where a.member_id=m.id and a.status in ('aprobado','vigente') and a.document_ref=doc
        and a.approved_on<=public.club_today()
        and (a.valid_from is null or a.valid_from<=public.club_today()) and (a.valid_to is null or a.valid_to>=public.club_today())
        and a.original_amount=before_balance and a.authorized_amount=after_balance and a.authorized_discount=cut
      order by a.created_at desc limit 1;
    if not found then raise exception 'Existe otro acuerdo vigente. Revisalo antes de autorizar el descuento.'; end if;
  else
    -- The operator explicitly attests to an existing authorization document.
    insert into public.inactive_reinstatement_agreements(member_id,principal_number,reference_code,document_ref,
      approved_on,status,original_amount,authorized_amount,authorized_discount,conditions,valid_from,covered_concept,recorded_by)
    values(m.id,m.member_number,'reincorporacion:'||request_key,doc,public.club_today(),'aprobado',
      before_balance,after_balance,cut,'Descuento de deuda social existente y reincorporación autorizados. No modifica cuotas futuras.',
      public.club_today(),'cuota_social',auth.uid()) returning * into agreement;
  end if;
  result := public.regularizar_deuda_administrativa(m.id,-cut,before_balance,aux,
    'Descuento de reincorporación autorizado: '||doc,request_key);
  if (result->>'outstanding_balance')::numeric is distinct from after_balance
    or public.member_dues_balance(m.id) is distinct from after_balance then
    raise exception 'No se verificó el saldo definitivo. Se cancela la operación.';
  end if;
  -- The lifecycle re-reads the real adjusted balance; never retain a stale
  -- monthly quote in reactivateCuotas (it would override the current ledger).
  p_meta := jsonb_set(p_meta-'reactivateCuotas','{lastLifecycle}',
      (entry-'expectedAuxiliary'-'duesQuote')||jsonb_build_object('expectedBalance',after_balance));
  return public.cambiar_estado_socio(p_member_id,'active',p_reason,p_meta);
end;
$$;
revoke all on function public.confirmar_reactivacion_padron(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.confirmar_reactivacion_padron(uuid,text,jsonb) to authenticated;
-- Prevent legacy direct lifecycle callers from recording a discount only in metadata.
do $patch$
declare def text := pg_get_functiondef('app_private.confirmar_vuelta_padron(public.members,jsonb,text,jsonb)'::regprocedure);
  anchor text := '  if vigente then';
begin
  if (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 then raise exception 'Revisar circuito de reincorporación instalado'; end if;
  execute replace(def,anchor,$guard$
  if coalesce((solicitud->>'reactivateDiscount')::numeric,0)<>0 then
    if not exists(select 1 from public.member_dues_entries e where e.member_id=anterior.id
         and e.source='regularizacion:'||clave and e.amount=-(solicitud->>'reactivateDiscount')::numeric)
       or anterior.outstanding_balance is distinct from (solicitud->>'reactivateMonto')::numeric
       or solicitud ? 'reactivateCuotas' then
      raise exception 'El descuento debe aplicarse al saldo real antes de reincorporar.';
    end if;
  end if;
$guard$||anchor);
end;
$patch$;
notify pgrst,'reload schema';
