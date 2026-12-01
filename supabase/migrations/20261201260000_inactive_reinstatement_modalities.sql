-- Modalidades de reincorporación. No escribe saldos, cuotas, pagos ni convenios de socios activos.

alter table public.inactive_debt_plan
  add column if not exists modality text not null default 'revision';

alter table public.inactive_debt_plan
  drop constraint if exists inactive_debt_plan_modality;

alter table public.inactive_debt_plan
  add constraint inactive_debt_plan_modality
  check (modality in ('ordinaria', 'acuerdo', 'revision'));

alter table public.inactive_reinstatement_agreements
  add column if not exists document_ref text,
  add column if not exists covered_periods text[] not null default '{}',
  add column if not exists covered_concept text not null default 'cuota_social',
  add column if not exists recorded_by uuid;

drop function if exists public.list_inactive_debt_plan(text, text);

create function public.list_inactive_debt_plan(
  p_klass text default null,
  p_number text default null
)
returns table (
  member_id uuid,
  member_number text,
  klass text,
  month_count integer,
  original_capital numeric,
  original_surcharge numeric,
  simulated_capital numeric,
  credits_applied numeric,
  simulated_total numeric,
  blocked_amount numeric,
  block_reason text,
  flags text[],
  periods jsonb,
  modality text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  want text := nullif(upper(btrim(coalesce(p_klass, ''))), '');
  num text := nullif(ltrim(regexp_replace(coalesce(p_number, ''), '\D', '', 'g'), '0'), '');
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la deuda histórica de inactivos.' using errcode = '42501';
  end if;
  return query
  select d.member_id, d.member_number, d.klass, d.month_count,
    d.original_capital, d.original_surcharge, d.simulated_capital,
    d.credits_applied, d.simulated_total, d.blocked_amount,
    d.block_reason, d.flags, d.periods, d.modality
  from public.inactive_debt_plan d
  where (want is null or d.klass = want)
    and (num is null or d.member_number = num)
  order by d.member_number;
end;
$$;

drop function if exists public.inactive_debt_plan_summary();

create function public.inactive_debt_plan_summary()
returns table (
  klass text,
  socios bigint,
  meses bigint,
  historico numeric,
  simulado numeric,
  bloqueado numeric,
  recargo numeric
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la deuda histórica de inactivos.' using errcode = '42501';
  end if;
  return query
  select d.klass, count(*)::bigint, coalesce(sum(d.month_count), 0)::bigint,
    coalesce(round(sum(d.original_capital), 2), 0)::numeric,
    coalesce(round(sum(d.simulated_total), 2), 0)::numeric,
    coalesce(round(sum(d.blocked_amount), 2), 0)::numeric,
    coalesce(round(sum(d.original_surcharge), 2), 0)::numeric
  from public.inactive_debt_plan d
  group by d.klass
  order by d.klass;
end;
$$;

revoke all on function public.list_inactive_debt_plan(text, text) from public, anon;
revoke all on function public.inactive_debt_plan_summary() from public, anon;
grant execute on function public.list_inactive_debt_plan(text, text) to authenticated, service_role;
grant execute on function public.inactive_debt_plan_summary() to authenticated, service_role;

drop function if exists public.register_inactive_reinstatement_agreement(uuid, text, text, numeric);
drop function if exists public.register_inactive_reinstatement_agreement(uuid, text, text, numeric, text, date, text, text[], text);

create function public.register_inactive_reinstatement_agreement(
  p_member_id uuid,
  p_reference text,
  p_status text default 'pendiente',
  p_authorized_amount numeric default null,
  p_document_ref text default null,
  p_approved_on date default null,
  p_conditions text default null,
  p_covered_periods text[] default null,
  p_principal_number text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member public.members;
  v_id uuid;
  v_status text := lower(btrim(coalesce(p_status, 'pendiente')));
  v_reference text := btrim(coalesce(p_reference, ''));
  v_document text := nullif(btrim(coalesce(p_document_ref, '')), '');
  v_conditions text := btrim(coalesce(p_conditions, ''));
  v_periods text[] := coalesce(p_covered_periods, '{}');
  v_existing_status text;
  v_existing_amount numeric;
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para acuerdos de reincorporación.' using errcode = '42501';
  end if;
  if v_reference = '' then
    raise exception 'El acuerdo necesita la referencia del acta.' using errcode = '22023';
  end if;
  if v_status not in ('pendiente', 'aprobado', 'vigente', 'cumplido', 'incumplido', 'revocado', 'vencido') then
    raise exception 'Estado de acuerdo desconocido.' using errcode = '22023';
  end if;
  select * into v_member from public.members where id = p_member_id;
  if not found then
    raise exception 'Socio inexistente.' using errcode = 'P0002';
  end if;
  if public.member_is_operational(v_member, current_date) then
    raise exception 'Un socio operativo no entra en los acuerdos de reincorporación.' using errcode = '42501';
  end if;
  if v_status in ('aprobado', 'vigente') then
    if v_document is null or lower(v_document) = lower(v_reference) or p_approved_on is null then
      raise exception 'El acta sola no autoriza el acuerdo. Falta el respaldo documental.' using errcode = '22023';
    end if;
    if coalesce(cardinality(v_periods), 0) = 0
      and (p_authorized_amount is null or v_conditions = '') then
      raise exception 'Un importe global necesita las condiciones documentadas.' using errcode = '22023';
    end if;
  end if;
  select status, authorized_amount
    into v_existing_status, v_existing_amount
  from public.inactive_reinstatement_agreements
  where member_id = p_member_id and reference_code = v_reference;
  if v_existing_status in ('aprobado', 'vigente')
    and v_status in ('aprobado', 'vigente')
    and v_existing_amount is distinct from p_authorized_amount then
    raise exception 'No se pisa el importe de un acuerdo vigente.' using errcode = '23505';
  end if;
  insert into public.inactive_reinstatement_agreements (
    member_id, principal_number, reference_code, approved_on, status,
    authorized_amount, conditions, document_ref, covered_periods, recorded_by
  ) values (
    p_member_id, nullif(btrim(coalesce(p_principal_number, '')), ''), v_reference,
    p_approved_on, v_status, p_authorized_amount, v_conditions, v_document, v_periods, auth.uid()
  )
  on conflict (member_id, reference_code) do update
    set status = excluded.status,
        approved_on = excluded.approved_on,
        authorized_amount = excluded.authorized_amount,
        conditions = excluded.conditions,
        document_ref = excluded.document_ref,
        covered_periods = excluded.covered_periods,
        principal_number = excluded.principal_number,
        recorded_by = auth.uid()
  returning id into v_id;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(),
    'admin_reinstatement_agreement',
    'member',
    p_member_id,
    jsonb_build_object(
      'reference', v_reference,
      'status', v_status,
      'previous_status', v_existing_status,
      'agreement_id', v_id
    )
  );
  return v_id;
end;
$$;

revoke all on function public.register_inactive_reinstatement_agreement(uuid, text, text, numeric, text, date, text, text[], text) from public, anon;
grant execute on function public.register_inactive_reinstatement_agreement(uuid, text, text, numeric, text, date, text, text[], text) to authenticated, service_role;

create or replace function public.choose_inactive_reinstatement(
  p_member_id uuid,
  p_modality text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_modality text := lower(btrim(coalesce(p_modality, '')));
begin
  if not public.can_operate_inactive_reinstatement() then
    raise exception 'Sin permiso para la reincorporación.' using errcode = '42501';
  end if;
  if v_modality not in ('ordinaria', 'acuerdo', 'revision') then
    raise exception 'Modalidad desconocida.' using errcode = '22023';
  end if;
  if v_modality = 'ordinaria' and not exists (
    select 1 from public.inactive_debt_plan d
    where d.member_id = p_member_id
      and d.month_count > 0
      and d.simulated_total > 0
      and d.klass not in ('D', 'E')
      and not ('contradictory_category' = any (d.flags))
  ) then
    raise exception 'No hay meses comprobados para la modalidad ordinaria.' using errcode = '22023';
  end if;
  if v_modality = 'acuerdo' and not exists (
    select 1 from public.inactive_reinstatement_agreements a
    where a.member_id = p_member_id
      and a.status in ('aprobado', 'vigente')
      and length(btrim(coalesce(a.document_ref, ''))) > 0
      and lower(btrim(a.document_ref)) <> lower(btrim(a.reference_code))
      and a.approved_on is not null
      and (
        coalesce(cardinality(a.covered_periods), 0) > 0
        or (a.authorized_amount is not null and length(btrim(coalesce(a.conditions, ''))) > 0)
      )
  ) then
    raise exception 'El acuerdo no tiene respaldo documental.' using errcode = '22023';
  end if;
  update public.inactive_debt_plan
    set modality = v_modality
    where member_id = p_member_id;
  if not found then
    raise exception 'No hay lectura histórica de este socio.' using errcode = 'P0002';
  end if;
  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  values (
    auth.uid(),
    'admin_reinstatement_modality',
    'member',
    p_member_id,
    jsonb_build_object('modality', v_modality, 'posts', false)
  );
  return v_modality;
end;
$$;

revoke all on function public.choose_inactive_reinstatement(uuid, text) from public, anon;
grant execute on function public.choose_inactive_reinstatement(uuid, text) to authenticated, service_role;

-- El saldo coincide con el capital más el recargo histórico. El recargo no se actualiza.
update public.inactive_debt_plan
set klass = 'A',
    block_reason = '',
    flags = array['surcharge_explained']
where member_number in (
  '8412', '10068', '12936', '11245', '9168', '7864', '12416', '12624', '12580', '10953', '10957'
)
  and block_reason = 'Los meses comprobados no explican todo el saldo.';

update public.inactive_debt_plan
set block_reason = 'Saldo acumulado. La cuenta corriente lo separa en un tramo de marzo de 2025 a julio de 2026 y una cuota de agosto de 2026. No se convierte en una cuota.'
where member_number = '101398' and klass = 'B';

update public.inactive_debt_plan
set block_reason = 'La cuota de febrero de 2026 queda en revisión: la ficha es individual y a la vez grupo familiar. El movimiento de natación está pago y no es cuota social.'
where member_number = '7732' and klass = 'B';

update public.inactive_debt_plan
set block_reason = 'No es una cuota de abril ni un concepto de tenis. En la cuenta corriente es saldo anterior al 31 de diciembre de 2025.'
where member_number = '11131' and klass = 'B';

update public.inactive_debt_plan
set block_reason = 'Sin movimientos en la cuenta corriente detallada y sin titular verificable.'
where member_number in ('4025', '111682', '111683', '12982') and klass = 'D';
