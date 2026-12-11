-- members.read no existe en el catálogo de permisos. Usar exactamente la
-- unión de las políticas SELECT/ALL vigentes de fee_ledger_lines, manteniendo
-- la consulta de la cuenta propia. No crear permisos ni ampliar staff.access.
create or replace function member_api_private.list_member_fee_ledger_lines(p_member_number text)
returns setof public.fee_ledger_lines
language plpgsql stable security definer set search_path = ''
as $read_ledger$
declare
  v_number text := btrim(coalesce(p_member_number, ''));
begin
  if auth.uid() is null then
    raise exception 'Tenés que iniciar sesión para consultar la cuenta.' using errcode = '42501';
  end if;
  if v_number = '' or length(v_number) > 80 or not exists (
    select 1 from public.members m
    where m.member_number = v_number and (
      m.profile_id = auth.uid()
      or public.has_accounting_access()
      or public.has_admin_access()
      or public.user_has_role('admin_employee')
      or public.user_has_role('pool_operator')
      or public.has_capability('dues.liquidate')
    )
  ) then
    raise exception 'No tenés permiso para consultar esta cuenta.' using errcode = '42501';
  end if;
  return query select f.* from public.fee_ledger_lines f
    where f.member_number = v_number order by f.line_date, f.id;
end;
$read_ledger$;

create or replace function member_api_private.list_tennis_member_accounts()
returns table(member_id uuid, member_number text, tennis_billing_owner text, fee_ledger_lines jsonb)
language plpgsql stable security definer set search_path = ''
as $tennis_accounts$
begin
  if auth.uid() is null or not coalesce((
    public.has_accounting_access()
    or public.has_admin_access()
    or public.user_has_role('admin_employee')
    or public.user_has_role('pool_operator')
    or public.has_capability('dues.liquidate')
  ), false) then
    raise exception 'No tenés permiso para consultar el padrón de tenis.' using errcode = '42501';
  end if;
  return query
  select m.id, m.member_number, m.meta->>'tennisBillingOwner', coalesce(f.lines, '[]'::jsonb)
  from public.members m
  left join lateral (
    select jsonb_agg(to_jsonb(l) order by l.line_date, l.id) lines
    from public.fee_ledger_lines l
    where l.member_number = m.member_number and public.mp_is_tennis_fee(l.type_label)
  ) f on true
  where public.member_is_operational(m, public.club_today())
    and (public.member_has_tennis_abono(m) or jsonb_array_length(coalesce(f.lines, '[]'::jsonb)) > 0)
  order by m.member_number;
end;
$tennis_accounts$;

notify pgrst, 'reload schema';
