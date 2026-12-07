-- One-step administrative correction of an individually verified migration error.
-- Existing recover/finish remain unchanged. No member is modified on installation.
do $migration$
declare
  d text := pg_get_functiondef('public.recuperar_titular_migracion(uuid,text,text,text,numeric,timestamptz,text)'::regprocedure);
  a text;
  b text;
begin
  if position('family_migration_recover_resume' in d)>0 then return; end if;
  a := $a$p_action not in ('recover','finish')$a$;
  b := $b$p_action not in ('recover','finish','recover_and_resume')$b$;
  if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'Recovery action anchor missing'; end if;
  d:=replace(d,a,b);
  a := $a$v_action := case p_action when 'recover' then 'family_migration_recover' else 'family_migration_finish' end;$a$;
  b := $b$v_action := case p_action when 'recover' then 'family_migration_recover' when 'recover_and_resume' then 'family_migration_recover_resume' else 'family_migration_finish' end;$b$;
  if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'Recovery audit anchor missing'; end if;
  d:=replace(d,a,b);
  a := $a$action in ('family_migration_recover','family_migration_finish')$a$;
  b := $b$action in ('family_migration_recover','family_migration_finish','family_migration_recover_resume')$b$;
  if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'Recovery idempotency anchor missing'; end if;
  d:=replace(d,a,b);
  a := $a$  if p_action='recover' then$a$;
  b := $b$  if p_action in ('recover','recover_and_resume') then$b$;
  if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'Recovery branch anchor missing'; end if;
  d:=replace(d,a,b);
  a := $a$    update public.members set status='active',meta=v_meta where id=p_member_id returning * into v_after;
  else$a$;
  b := $b$    if p_action='recover_and_resume' and (
      lower(coalesce(v_before.meta->>'historicalDuplicate','')) in ('true','t','1')
      or (nullif(v_before.meta->>'canonicalMemberNumber','') is not null and v_before.meta->>'canonicalMemberNumber'<>v_before.member_number)
    ) then raise exception 'La ficha duplicada requiere revisión individual.'; end if;
    update public.members set status='active',meta=v_meta where id=p_member_id returning * into v_after;
    if p_action='recover_and_resume' then
      -- This is a correction of migration, not a settlement or ordinary reinstatement.
      -- The original balance (including debt) remains payable under the normal access rules.
      -- Closing the guard in the same transaction opens future monthly liquidation only.
      update public.members set meta=v_after.meta||jsonb_build_object('socialBillingExcluded',false)
        where id=p_member_id returning * into v_after;
      if coalesce(v_after.meta->>'socialBillingResumeFrom','') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
         or v_after.meta->>'socialBillingResumeFrom'<to_char(date_trunc('month',v_today)+interval '1 month','YYYY-MM')
         or v_after.meta->'socialBillingExcluded' is distinct from 'false'::jsonb then
        raise exception 'Falta protección contra cuotas retroactivas.';
      end if;
    end if;
  else$b$;
  if (length(d)-length(replace(d,a,'')))/length(a)<>1 then raise exception 'Recovery transition anchor missing'; end if;
  d:=replace(d,a,b);
  execute d;
end;
$migration$;
notify pgrst,'reload schema';
