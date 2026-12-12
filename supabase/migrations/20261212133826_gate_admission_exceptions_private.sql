create table if not exists app_private.gate_admission_exceptions (
  id uuid primary key default gen_random_uuid(),
  beneficiary_id uuid not null references public.members(id) on delete cascade,
  holder_id uuid not null references public.members(id) on delete cascade,
  valid_from date not null,
  valid_through date not null,
  periods jsonb not null,
  reason text not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  revoked_at timestamptz,
  constraint gate_exception_distinct_people check (beneficiary_id<>holder_id),
  constraint gate_exception_dates check (valid_through>=valid_from),
  constraint gate_exception_periods_array check (jsonb_typeof(periods)='array' and jsonb_array_length(periods)>0),
  constraint gate_exception_reason check (length(btrim(reason))>=8),
  unique(beneficiary_id,holder_id,valid_from)
);
alter table app_private.gate_admission_exceptions enable row level security;
revoke all on table app_private.gate_admission_exceptions from public, anon, authenticated;
create index if not exists gate_admission_exceptions_holder_idx on app_private.gate_admission_exceptions(holder_id) where revoked_at is null;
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
    and b.meta->>'familyPrincipalNumber'=h.member_number
    and public.member_is_operational(h) and public.member_is_operational(b));
end
$function$;
revoke all on function public.gate_admission_exceptions(text) from public,anon,authenticated;
grant execute on function public.gate_admission_exceptions(text) to authenticated;
