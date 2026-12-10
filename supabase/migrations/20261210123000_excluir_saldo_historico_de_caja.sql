-- Los ajustes históricos sin período son partidas de auditoría, no cuotas.
-- No reescribe cuentas, pagos, tarifas ni permisos. Sólo protege la imputación
-- de nuevas operaciones con meses explícitos.
do $patch$
declare body text; old text; replacement text;
begin
  body:=pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure);
  old:='  v_discount numeric := 0;';
  if position(old in body)=0 then raise exception 'Cambió la declaración del cobro.'; end if;
  body:=replace(body,old,old||E'\n  v_isolate_unassigned_history boolean := false;');
  old:='  v_old := coalesce(v_member.outstanding_balance, 0);';
  replacement:=old||$r$
  -- CAJA_SOLO_MESES_V1: no dejar que el saldo de apertura absorba una cuota.
  v_isolate_unassigned_history := cardinality(v_months)>0 and exists (
    select 1 from public.fee_ledger_lines f
    where f.member_number=v_member.member_number and f.line_date is null and f.pending>0.009
      and (lower(coalesce(f.source,'')) like 'connect_admin_reconciliation%'
        or lower(coalesce(f.type_label,'')) like '%ajuste administrativo%')
      and lower(concat_ws(' ',f.type_label,f.source,f.description)) !~ 'tenis|reclasific|contraajuste|sin ingreso|imputed'
      and lower(coalesce(f.type_label,'')) !~ 'recargo|inter[eé]s|cuota|pago|abono'
  );
  if v_isolate_unassigned_history and '1900-01'=any(v_months) then
    raise exception 'Seleccioná cuotas con mes identificado.';
  end if;
$r$;
  if position(old in body)=0 then raise exception 'Cambió la lectura de saldo.'; end if;
  body:=replace(body,old,replacement);
  old:='    if coalesce(v_baked, 0) <= 0.01';
  if position(old in body)=0 then raise exception 'Cambió el control de mora embebida.'; end if;
  body:=replace(body,old,'    if not v_isolate_unassigned_history and coalesce(v_baked, 0) <= 0.01');
  old:='    if v_left > 0 and abs(v_left - v_baked) > 0.01 then';
  if position(old in body)=0 then raise exception 'Cambió el período de apertura.'; end if;
  body:=replace(body,old,'    if not v_isolate_unassigned_history and v_left > 0 and abs(v_left - v_baked) > 0.01 then');
  old:='            if v_from < v_declared::date';
  if position(old in body)=0 then raise exception 'Cambió la actualización de vencimiento.'; end if;
  body:=replace(body,old,'            if (not v_isolate_unassigned_history or v_from>date ''1900-01-10'') and v_from < v_declared::date');
  old:='          or due_on <= date ''1900-01-10''';
  if position(old in body)=0 then raise exception 'Cambió la selección de imputaciones.'; end if;
  body:=replace(body,old,'          or (not v_isolate_unassigned_history and due_on <= date ''1900-01-10'')');
  execute body;
end $patch$;
notify pgrst, 'reload schema';
