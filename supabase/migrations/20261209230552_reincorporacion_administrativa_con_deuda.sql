-- Reutiliza la revisión, los bloqueos del grupo y la confirmación atómica existente.
-- La autorización de superadministración se consume en esta reincorporación.
do $migration$
declare
  definition text;
  change record;
begin
  definition := pg_get_functiondef('public.preparar_reincorporacion_familiar(uuid)'::regprocedure);
  if position('canReinstateWithOpenDebt' in definition) = 0 then
    if cardinality(string_to_array(definition,'''canDiscount'',not active and')) <> 2 then
      raise exception 'No se reconoce la preparación de reincorporación.';
    end if;
    execute replace(definition, '''canDiscount'',not active and',
      $new$'canReinstateWithOpenDebt',not active and (public.user_has_role('superadmin') or public.current_role()::text='superadmin'),
   'canDiscount',not active and$new$);
  end if;

  definition := pg_get_functiondef('public.confirmar_reincorporacion_familiar(jsonb)'::regprocedure);
  if position('canReinstateWithOpenDebt' in definition) > 0 then return; end if;
  for change in select * from (values
    ($old$modes not in ('pay','plan')$old$, $new$modes not in ('pay','plan','administrative')$new$),
    ($old$if not updating and coalesce((preview->'update'->>'available')$old$,
     $new$if modes <> 'administrative' and not updating and coalesce((preview->'update'->>'available')$new$),
    ($old$ if activation_only then
   if not coalesce$old$,
     $new$ if modes='administrative' then
   if not coalesce((preview->>'canReinstateWithOpenDebt')::boolean,false) then
     raise exception 'La reincorporación con deuda pendiente requiere superadministración.' using errcode='42501';
   end if;
   if activation_only or updating or cut<>0 or before_balance<=0 or preview->'plan'->>'status'='active'
      or nullif(p_payload->'payment','null'::jsonb) is not null
      or nullif(p_payload->'plan','null'::jsonb) is not null then
     raise exception 'La regularización administrativa conserva la deuda exigible y requiere un titular inactivo con saldo pendiente.' using errcode='22023';
   end if;
 end if;
 if activation_only then
   if not coalesce$new$),
    ($old$   insert into app_private.reinstatement_cases($old$,
     $new$   if modes <> 'administrative' then
   insert into app_private.reinstatement_cases($new$),
    ($old$   if payment_amount>0 then payment_result:=$old$,
     $new$   end if;
   if payment_amount>0 then payment_result:=$new$),
    ($old$if modes='pay' then update public.inactive_reinstatement_agreements$old$,
     $new$if modes in ('pay','administrative') then update public.inactive_reinstatement_agreements$new$),
    ($old$'balanceAfter',public.member_dues_balance(m.id),$old$,
     $new$'resolution',modes,'balanceAfter',public.member_dues_balance(m.id),$new$)
  ) as changes(original,replacement) loop
    if cardinality(string_to_array(definition,change.original)) <> 2 then
      raise exception 'No se reconoce la sección de confirmación: %', left(change.original,80);
    end if;
    definition := replace(definition,change.original,change.replacement);
  end loop;
  execute definition;
end $migration$;
