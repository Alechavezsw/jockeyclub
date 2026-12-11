-- Contrato de permisos leído de Connect el 11/12/2026, sin datos personales.
-- Las funciones son las instaladas; el catálogo solo contiene permisos reales.
create type public.app_role as enum(
  'member','staff','cashier','accountant','admin','superadmin','gate_operator',
  'admin_employee','hr','teacher','pool_operator'
);
create table public.profiles(id uuid primary key,role public.app_role not null);
create table public.profile_roles(profile_id uuid,role_key text,revoked_at timestamptz,
  primary key(profile_id,role_key));
create table public.role_capabilities(capability text,role_key text,primary key(capability,role_key));
insert into public.role_capabilities(capability,role_key)
select capability,unnest(roles) from (values
  ('staff.access',array['accountant','admin','admin_employee','cashier','gate_operator','hr','pool_operator','staff','superadmin']),
  ('members.write',array['admin','admin_employee','superadmin']),
  ('payments.collect',array['accountant','admin','admin_employee','cashier','gate_operator','pool_operator','superadmin']),
  ('dues.liquidate',array['accountant','superadmin'])
) contract(capability,roles);

CREATE OR REPLACE FUNCTION public.has_capability(p_capability text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.role_capabilities rc
    where rc.capability = p_capability
      and (
        exists (
          select 1
          from public.profile_roles pr
          where pr.profile_id = auth.uid()
            and pr.revoked_at is null
            and lower(pr.role_key) = rc.role_key
        )
        or exists (
          select 1
          from public.profiles p
          where p.id = auth.uid()
            and p.role::text = rc.role_key
        )
      )
  );
$function$;


CREATE OR REPLACE FUNCTION public.role_rank(role_key text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case lower(coalesce(role_key, 'member'))
    when 'superadmin' then 60
    when 'admin' then 50
    when 'accountant' then 40
    when 'cashier' then 32
    when 'gate_operator' then 31
    when 'pool_operator' then 30
    when 'admin_employee' then 25
    when 'hr' then 23
    when 'staff' then 20
    when 'teacher' then 15
    when 'member' then 10
    else 0
  end;
$function$;


CREATE OR REPLACE FUNCTION public."current_role"()
 RETURNS app_role
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (
      select pr.role_key::public.app_role
      from public.profile_roles pr
      where pr.profile_id = auth.uid()
        and pr.revoked_at is null
        and public.role_rank(pr.role_key) > 0
      order by public.role_rank(pr.role_key) desc
      limit 1
    ),
    (select role from public.profiles where id = auth.uid()),
    'member'::public.app_role
  );
$function$;


CREATE OR REPLACE FUNCTION public.user_has_role(p_role text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profile_roles pr
    where pr.profile_id = auth.uid()
      and pr.revoked_at is null
      and lower(pr.role_key) = lower(p_role)
  )
  or exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role::text = lower(p_role)
  );
$function$;


CREATE OR REPLACE FUNCTION public.has_admin_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_role() in ('admin', 'superadmin', 'admin_employee')
    or public.user_has_role('admin')
    or public.user_has_role('superadmin')
    or public.user_has_role('admin_employee');
$function$;


CREATE OR REPLACE FUNCTION public.has_accounting_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.current_role() in ('accountant', 'superadmin', 'admin', 'cashier', 'gate_operator')
    or public.user_has_role('accountant')
    or public.user_has_role('superadmin')
    or public.user_has_role('admin')
    or public.user_has_role('cashier')
    or public.user_has_role('gate_operator');
$function$;


CREATE OR REPLACE FUNCTION public.has_staff_access()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select public.has_capability('staff.access');
$function$;

