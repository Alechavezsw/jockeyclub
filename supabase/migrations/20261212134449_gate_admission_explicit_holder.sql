alter table app_private.gate_admission_exceptions drop constraint if exists gate_exception_distinct_people;
create or replace function public.gate_admission_exceptions(p_holder_number text)
returns jsonb
language plpgsql stable security definer set search_path=''
as $function$
begin
  if auth.uid() is null or not coalesce(public.has_staff_access(),false) then
    raise insufficient_privilege using message='Sin permiso para consultar autorizaciones de ingreso.';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'memberId',b.id,'memberNumber',b.member_number,'holderId',h.id,
    'validFrom',e.valid_from,'validThrough',e.valid_through,'periods',e.periods
  ) order by b.member_number),'[]'::jsonb)
  from app_private.gate_admission_exceptions e
  join public.members h on h.id=e.holder_id
  join public.members b on b.id=e.beneficiary_id
  where h.member_number=p_holder_number
    and e.revoked_at is null
    and public.club_today() between e.valid_from and e.valid_through
    and (b.id=h.id or b.meta->>'familyPrincipalNumber'=h.member_number)
    and public.member_is_operational(h) and public.member_is_operational(b));
end
$function$;
revoke all on function public.gate_admission_exceptions(text) from public,anon,authenticated;
grant execute on function public.gate_admission_exceptions(text) to authenticated;
