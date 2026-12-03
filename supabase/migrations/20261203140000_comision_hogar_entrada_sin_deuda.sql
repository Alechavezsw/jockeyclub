-- La entrada de pileta y el QR leen un padrón corto.
-- La marca en la ficha alcanza aunque el titular no venga en esa lista.
-- El vencimiento que quedó cargado no es deuda: estos hogares no abonan cuota social.

with homes as (
  select coalesce(nullif(c.meta->>'familyPrincipalNumber', ''), c.member_number) as home
  from public.members c
  where coalesce(c.tier::text, '') ~* '^comision$'
     or coalesce(c.meta->>'cuotaCategories', '') ~* 'comision'
)
update public.members m
set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('commissionHousehold', true),
    next_due_date = case
      when public.member_has_tennis_abono(m) then m.next_due_date
      else null
    end,
    overdue_since = case
      when public.member_has_tennis_abono(m) then m.overdue_since
      else null
    end,
    updated_at = now()
where coalesce(nullif(m.meta->>'familyPrincipalNumber', ''), m.member_number) in (select home from homes);
