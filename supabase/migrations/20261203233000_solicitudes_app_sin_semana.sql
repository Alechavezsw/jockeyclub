-- Un pedido pendiente sigue abierto hasta que se resuelve. No vence a la semana.

create or replace function public.submit_portal_access_request(
  p_full_name text,
  p_document_number text default null,
  p_member_number text default null,
  p_phone text default null,
  p_email text default null,
  p_reason public.portal_access_reason default 'first_access',
  p_member_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  existing uuid;
  doc_digits text := regexp_replace(coalesce(p_document_number, ''), '\D', '', 'g');
  member_digits text := regexp_replace(coalesce(p_member_number, ''), '\D', '', 'g');
  mail text := lower(trim(coalesce(p_email, '')));
  v_by_number uuid;
  v_by_doc uuid;
  v_by_mail uuid;
  v_number_count int := 0;
  v_doc_count int := 0;
  v_mail_count int := 0;
begin
  if length(trim(coalesce(p_full_name, ''))) < 3 then
    raise exception 'Nombre requerido';
  end if;

  if member_digits <> '' then
    select count(*) into v_number_count
    from public.members m
    where regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g') = member_digits;
    if v_number_count = 1 then
      select m.id into v_by_number
      from public.members m
      where regexp_replace(coalesce(m.member_number, ''), '\D', '', 'g') = member_digits;
    elsif v_number_count > 1 then
      raise exception 'Conflicto de identidad: el número de socio no es único.';
    end if;
  end if;

  if char_length(doc_digits) >= 7 then
    select count(*) into v_doc_count
    from public.members m
    where m.status::text = 'active'
      and regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g') = doc_digits;
    if v_doc_count = 1 then
      select m.id into v_by_doc
      from public.members m
      where m.status::text = 'active'
        and regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g') = doc_digits;
    elsif v_doc_count > 1 then
      raise exception 'Conflicto de identidad: el DNI está en más de una ficha activa.';
    end if;
  end if;

  if mail <> '' then
    select count(*) into v_mail_count
    from public.members m
    where lower(trim(coalesce(m.email, ''))) = mail;
    if v_mail_count = 1 then
      select m.id into v_by_mail
      from public.members m
      where lower(trim(coalesce(m.email, ''))) = mail;
    elsif v_mail_count > 1 then
      raise exception 'Conflicto de identidad: el correo está en más de una ficha.';
    end if;
  end if;

  if v_by_number is not null and v_by_doc is not null and v_by_number <> v_by_doc then
    raise exception 'Conflicto de identidad: el número de socio y el DNI no son de la misma ficha.';
  end if;
  if v_by_number is not null and v_by_mail is not null and v_by_number <> v_by_mail then
    raise exception 'Conflicto de identidad: el correo pertenece a otra ficha.';
  end if;
  if v_by_doc is not null and v_by_mail is not null and v_by_doc <> v_by_mail then
    raise exception 'Conflicto de identidad: el correo y el DNI no son de la misma ficha.';
  end if;
  if p_member_id is not null and v_by_doc is not null and p_member_id <> v_by_doc then
    raise exception 'Conflicto de identidad: el DNI no es el de la ficha indicada.';
  end if;
  if p_member_id is not null and v_by_mail is not null and p_member_id <> v_by_mail then
    raise exception 'Conflicto de identidad: el correo no es el de la ficha indicada.';
  end if;

  select r.id
    into existing
  from public.portal_access_requests r
  where r.status = 'pending'
    and (
      (p_member_id is not null and r.member_id = p_member_id)
      or (
        member_digits <> ''
        and regexp_replace(coalesce(r.member_number, ''), '\D', '', 'g') = member_digits
      )
      or (
        char_length(doc_digits) >= 6
        and regexp_replace(coalesce(r.document_number, ''), '\D', '', 'g') = doc_digits
      )
    )
  order by r.created_at desc
  limit 1;

  if existing is not null then
    update public.portal_access_requests
    set
      full_name = trim(p_full_name),
      document_number = coalesce(nullif(trim(coalesce(p_document_number, '')), ''), document_number),
      member_number = coalesce(nullif(trim(coalesce(p_member_number, '')), ''), member_number),
      phone = coalesce(nullif(trim(coalesce(p_phone, '')), ''), phone),
      email = coalesce(nullif(trim(coalesce(p_email, '')), ''), email),
      reason = coalesce(p_reason, reason),
      member_id = coalesce(p_member_id, member_id)
    where id = existing;
    return existing;
  end if;

  insert into public.portal_access_requests (
    full_name, document_number, member_number, phone, email, reason, member_id, status
  ) values (
    trim(p_full_name),
    nullif(trim(coalesce(p_document_number, '')), ''),
    nullif(trim(coalesce(p_member_number, '')), ''),
    nullif(trim(coalesce(p_phone, '')), ''),
    nullif(trim(coalesce(p_email, '')), ''),
    coalesce(p_reason, 'first_access'),
    coalesce(p_member_id, v_by_number, v_by_doc, v_by_mail),
    'pending'
  )
  returning id into existing;

  return existing;
end;
$$;

notify pgrst, 'reload schema';

