-- Una sola instantánea de lectura para ficha, Caja, consulta, portal y exportaciones.
-- La instantánea mantiene RLS; el portal recibe una proyección de sus cuotas.
-- Consultar esta RPC nunca corrige datos ni registra cobros.
begin;

-- El socio no lee el auxiliar contable por RLS. Esta proyección devuelve sólo
-- las columnas necesarias para calcular sus cuotas, sin abrir SELECT al libro.
-- Clasificar antes de ocultar texto evita transformar un contraajuste o una
-- nota de saldo en una cuota por haber quitado su descripción.
create or replace function public.get_member_dues_ledger_projection(p_member_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $projection$
declare target public.members; principal text; result jsonb; actor uuid:=auth.uid();
begin
  if actor is null then raise exception 'Sin permiso para consultar esta cuenta.' using errcode='42501'; end if;
  select * into target from public.members where id=p_member_id;
  if not found then raise exception 'Sin permiso para consultar esta cuenta.' using errcode='42501'; end if;
  principal:=coalesce(nullif(target.meta->>'familyPrincipalNumber',''),target.member_number);
  if not coalesce(public.has_staff_access(),false) and not exists (
    select 1 from public.members own where own.profile_id=actor and (
      own.id=target.id or own.member_number=principal or own.meta->>'familyPrincipalNumber'=principal
    )
  ) then raise exception 'Sin permiso para consultar esta cuenta.' using errcode='42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',id,'member_number',target.member_number,
    'line_date',case when scope='unallocated' then null else line_date end,
    'type_label',case scope when 'social' then 'Cuota social' when 'tennis' then 'Abono tenis'
      when 'surcharge' then 'Recargo cuota social'
      else 'Ajuste administrativo sin mes' end,
    'amount',amount,'collected',collected,'pending',pending,
    'source','member_financial_projection:'||scope,'financial_scope',scope
  ) order by line_date,id),'[]'::jsonb) into result
  from (
    select f.id,f.line_date,f.amount,f.collected,f.pending,
      case
        when f.line_date>date '1900-01-10'
          and (coalesce(f.type_label,'') ~* '\mrecargo\M'
            or (coalesce(f.description,'') !~* '\msin recargo\M' and
              (coalesce(f.description,'') ~* '^\s*recargo\M'
                or (coalesce(f.description,'') ~* '\mrecargo\M'
                  and coalesce(f.description,'') !~* '\mcuota\M'))))
          and concat_ws(' ',f.type_label,f.description,f.source)
            !~* '(tenis|pileta|colonia|reserva|inscrip|contraajuste|reclasific|sin ingreso)'
          and exists(select 1 from public.fee_ledger_lines social
            where social.member_number=f.member_number
              and date_trunc('month',social.line_date)=date_trunc('month',f.line_date)
              and app_private.caja_social_fee(social)) then 'surcharge'
        when f.line_date>date '1900-01-10' and app_private.caja_social_fee(f) then 'social'
        when f.line_date>date '1900-01-10' and public.mp_is_tennis_fee(f.type_label) then 'tennis'
        when app_private.dues_correction_unallocated(f) then 'unallocated'
      end scope
    from public.fee_ledger_lines f where f.member_number=target.member_number
  ) lines where scope is not null;
  return result;
end
$projection$;

revoke all on function public.get_member_dues_ledger_projection(uuid) from public,anon;
grant execute on function public.get_member_dues_ledger_projection(uuid) to authenticated;

create or replace function public.get_member_financial_snapshot(p_member_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $function$
  with snapshot as (
    select jsonb_build_object(
      'member', to_jsonb(m) || jsonb_build_object('member_adherents',
        coalesce((select jsonb_agg(to_jsonb(a) order by a.id)
          from public.member_adherents a where a.member_id=m.id), '[]'::jsonb)),
      'payments', coalesce((select jsonb_agg(
        to_jsonb(p) || jsonb_build_object(
          'recorded_by_name', (select coalesce(nullif(pr.full_name,''),pr.email)
            from public.profiles pr where pr.id=p.recorded_by),
          'imputations', coalesce((select jsonb_agg(to_jsonb(i) order by i.due_on,i.id)
            from public.dues_imputations i where i.payment_id=p.id and i.member_id=m.id
              and i.voided_at is null), '[]'::jsonb))
        order by p.paid_at desc,p.id)
        from public.member_payments p where p.member_id=m.id), '[]'::jsonb),
      'feeLedgerLines', case when public.has_staff_access() and ledger.lines is not null
        then ledger.lines else public.get_member_dues_ledger_projection(m.id) end,
      'feeLedgerScope', case when public.has_staff_access() and ledger.lines is not null
        then 'full' else 'dues_projection' end,
      'duesPeriodAdjustments', coalesce((select jsonb_agg(to_jsonb(a) order by a.due_on,a.created_at,a.id)
        from public.dues_period_adjustments a where a.member_id=m.id), '[]'::jsonb),
      'frozenAgreement', (select to_jsonb(a) from public.member_dues_frozen_agreement_balances a
        where a.member_id=m.id and a.status='active'),
      'paymentPlan', (select to_jsonb(p) from public.member_payment_plans p where p.member_id=m.id),
      'familyReinstatementPlan', public.consultar_plan_reincorporacion(m.id),
      'settledSocialDueOns', coalesce((select jsonb_agg(due_on order by due_on)
        from public.settled_social_due_dates(m.id) as due_on), '[]'::jsonb)
    ) as data
    from public.members m
    left join lateral (
      select jsonb_agg(to_jsonb(f) order by f.line_date,f.id) lines
      from public.fee_ledger_lines f where f.member_number=m.member_number
    ) ledger on true
    where m.id=p_member_id
  )
  select data || jsonb_build_object('revision',md5(data::text),'readAt',statement_timestamp())
  from snapshot;
$function$;

revoke all on function public.get_member_financial_snapshot(uuid) from public, anon;
grant execute on function public.get_member_financial_snapshot(uuid) to authenticated, service_role;

comment on function public.get_member_financial_snapshot(uuid) is
  'Cuenta del socio en una sola lectura consistente y bajo RLS; no modifica datos.';

notify pgrst, 'reload schema';
commit;
