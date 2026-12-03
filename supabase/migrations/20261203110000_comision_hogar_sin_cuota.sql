-- Comisión y su grupo familiar no abonan cuota social.
-- El canon de pileta se exime en la app (quoteHouseholdPoolSeason).

create or replace function public.member_household_has_commission(m public.members)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.members c
    where (
      coalesce(c.tier::text, '') ~* '^comision$'
      or coalesce(c.meta->>'cuotaCategories', '') ~* 'comision'
    )
    and coalesce(nullif(c.meta->>'familyPrincipalNumber', ''), c.member_number::text)
      = coalesce(nullif(m.meta->>'familyPrincipalNumber', ''), m.member_number::text)
  );
$$;

revoke all on function public.member_household_has_commission(public.members) from public, anon;
grant execute on function public.member_household_has_commission(public.members) to authenticated, service_role;

create or replace function public.member_is_dues_exempt(m public.members)
returns boolean
language sql
stable
as $$
  select
    coalesce(m.tier::text, '') ~* '(vitalicio|fundador|^comision$)'
    or coalesce(m.meta->>'cuotaCategories', '') ~* '(vitalicio|fundador|comision)'
    or public.member_household_has_commission(m)
    or (
      coalesce(m.meta->>'cuotaCategories', '') ~* 'pileta \(no socio\)|pileta_no_socio'
      and coalesce(m.meta->>'cuotaCategories', '') !~* 'socio familiar|socio individual|grupo familiar|fundador|vitalicio|comision|amet|turf'
    )
    or (
      coalesce(m.tier::text, '') ~* '^pileta_no_socio$'
      and coalesce(m.meta->>'cuotaCategories', '') !~* 'socio familiar|socio individual|grupo familiar|fundador|vitalicio|comision|amet|turf'
    )
    or (
      coalesce(m.meta->>'cuotaCategories', '') ~* 'colonia \(no socio\)|colonia_no_socio'
      and coalesce(m.meta->>'cuotaCategories', '') !~* 'socio familiar|socio individual|grupo familiar|fundador|vitalicio|comision|amet|turf'
    )
    or (
      coalesce(m.tier::text, '') ~* '^colonia_no_socio$'
      and coalesce(m.meta->>'cuotaCategories', '') !~* 'socio familiar|socio individual|grupo familiar|fundador|vitalicio|comision|amet|turf'
    );
$$;

comment on function public.member_is_dues_exempt(public.members) is
  'Vitalicio, fundador, comisión, el grupo familiar de comisión, pileta no socio y colonia no socio (sin otra categoría que liquide) no abonan cuota social.';

insert into public.member_dues_entries (member_id, amount, kind, source)
select m.id,
  -round(m.outstanding_balance, 2),
  'ajuste_categoria',
  'exempt:comision-hogar:' || m.id::text
from public.members m
where m.outstanding_balance <> 0
  and public.member_household_has_commission(m)
  and not public.member_has_tennis_abono(m)
on conflict (source) where source <> '' do nothing;

update public.member_dues_periods p
set capital_open = 0
from public.members m
where p.member_id = m.id
  and p.capital_open > 0
  and public.member_household_has_commission(m)
  and not public.member_has_tennis_abono(m);

update public.members m
set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('unpaidCapital', 0),
    updated_at = now()
where public.member_household_has_commission(m)
  and not public.member_has_tennis_abono(m)
  and (
    m.outstanding_balance <> 0
    or coalesce((m.meta->>'unpaidCapital')::numeric, 0) <> 0
  );
