-- Fecha de baja documental del listado LILA al 2026-11-03.
-- Solo fichas inactivas, con DNI coincidente, sin fecha válida y sin contradicción entre fuentes.
-- No cambia estado, saldo, categoría ni grupo.

do $$
declare
  v_audit int;
  v_updated int;
begin
  create temporary table lila_baja_20261103 (
    num text primary key,
    fecha date not null,
    dni text not null,
    motivo text not null,
    fuentes text not null
  ) on commit drop;

  insert into lila_baja_20261103 (num, fecha, dni, motivo, fuentes) values
  ('7932', date '2026-09-22', '52887064', 'baja x morosidad', 'listado+altas_bajas'),
  ('11524', date '2026-10-05', '38077315', 'baja x mora', 'listado+altas_bajas'),
  ('9456', date '2026-09-21', '45802347', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('12443', date '2026-09-29', '50188294', 'socio moroso', 'listado+altas_bajas'),
  ('6259', date '2026-09-29', '45965756', 'baja x morosidad', 'listado+altas_bajas'),
  ('4218', date '2026-09-29', '50329109', 'socio moroso', 'listado+altas_bajas'),
  ('12528', date '2026-06-01', '47814752', 'Baja social', 'listado+altas_bajas'),
  ('3076', date '2026-09-21', '48913707', 'baja x morosidad con mas de 6 meses', 'listado+altas_bajas'),
  ('12936', date '2026-10-29', '36033107', 'Baja por Morosidad', 'listado+altas_bajas'),
  ('1068', date '2026-09-24', '42821059', 'socio moroso con mas de 6 meses', 'listado+altas_bajas'),
  ('13085', date '2026-09-22', '168654036', 'Baja Familiar (por mora)', 'listado+altas_bajas'),
  ('2151', date '2026-09-25', '29889162', 'BAJA X MORA', 'listado+altas_bajas'),
  ('1351', date '2026-09-21', '10999477', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('6261', date '2026-09-09', '42858483', 'Desvinculación del grupo familiar x cumplir la mayoría de edad.', 'listado+altas_bajas'),
  ('1833', date '2026-09-22', '6048127', 'baja x morosidad', 'listado+altas_bajas'),
  ('100694', date '2026-10-22', '33629492', 'baja x mora', 'listado+altas_bajas'),
  ('8545', date '2026-09-21', '31510937', 'baja x morosidad con mas de 6 meses', 'listado+altas_bajas'),
  ('13083', date '2026-09-22', '40591906', 'Baja Familiar (por mora)', 'listado+altas_bajas'),
  ('12810', date '2026-09-22', '6726709', 'Baja sin certificados de estudios', 'listado+altas_bajas'),
  ('3168', date '2026-09-21', '13122112', 'Baja x morosidad con mas de 6 meses', 'listado+altas_bajas'),
  ('4397', date '2026-09-21', '59401791', 'baja x morosidad con mas de 6 meses', 'listado+altas_bajas'),
  ('4685', date '2026-09-21', '54564723', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('11466', date '2025-10-07', '54564479', 'baja total 07/10/25', 'listado'),
  ('6812', date '2026-10-08', '22943798', 'baja x mora', 'listado+altas_bajas'),
  ('11521', date '2026-10-05', '57450199', 'baja x mora', 'listado+altas_bajas'),
  ('9570', date '2026-09-21', '52069820', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('11654', date '2026-09-25', '44062288', 'Baja Familiar (por mora)', 'listado+altas_bajas'),
  ('11655', date '2026-09-25', '50735417', 'Baja Familiar (por mora)', 'listado+altas_bajas'),
  ('9049', date '2026-10-08', '49351954', 'baja x mora', 'listado+altas_bajas'),
  ('5247', date '2026-09-22', '11761808', 'baja x mora + de 6 meses', 'listado+altas_bajas'),
  ('5574', date '2026-09-21', '47285878', 'baja x morosidad con mas de 6 meses', 'listado+altas_bajas'),
  ('4304', date '2026-09-22', '50573480', 'baja x morosidad', 'listado+altas_bajas'),
  ('11774', date '2025-12-26', '20302526', 'BAJA  POR   EL TITULAR', 'listado'),
  ('3976', date '2026-09-29', '32627552', 'baja x mora', 'listado+altas_bajas'),
  ('11464', date '2025-10-07', '30092164', 'baja total 07/10/25', 'listado'),
  ('11522', date '2026-10-05', '56440656', 'baja x mora', 'listado+altas_bajas'),
  ('12497', date '2026-10-29', '31125988', 'Baja por Morosidad', 'listado+altas_bajas'),
  ('12871', date '2026-10-01', '56216382', 'BAJA X MORA', 'listado+altas_bajas'),
  ('12872', date '2026-10-01', '59845128', 'BAJA X MORA', 'listado+altas_bajas'),
  ('5278', date '2026-10-22', '22011792', 'baja x mora- cuenta actualizada', 'listado+altas_bajas'),
  ('5479', date '2026-09-22', '25938291', 'baja x morosidad', 'listado+altas_bajas'),
  ('10993', date '2026-10-21', '22000325', 'Baja x mora - cuenta actualizada!', 'listado+altas_bajas'),
  ('11338', date '2026-09-21', '5995878', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('99582', date '2026-10-01', '35508513', 'BAJA X MORA', 'listado+altas_bajas'),
  ('4534', date '2026-09-21', '8563263', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('6153', date '2026-09-28', '7945375', 'baja del grupo familiart- por pediod de la socia con nota', 'listado+altas_bajas'),
  ('4983', date '2026-09-22', '4196556', 'baja x morosidad', 'listado+altas_bajas'),
  ('11523', date '2026-10-05', '59664528', 'baja x mora', 'listado+altas_bajas'),
  ('13086', date '2026-09-22', '22111349', 'Baja Familiar (por mora)', 'listado+altas_bajas'),
  ('5080', date '2026-09-21', '26791381', 'baja x mora de mas 6 meses', 'listado+altas_bajas'),
  ('11465', date '2025-10-07', '57647538', 'baja total 07/10/25', 'listado'),
  ('12870', date '2026-10-01', '57141406', 'BAJA X MORA', 'listado+altas_bajas'),
  ('6211', date '2026-09-29', '55551272', 'socio moroso', 'listado+altas_bajas'),
  ('7551', date '2026-09-22', '12579884', 'baja x mora + de 6 meses', 'listado+altas_bajas'),
  ('3861', date '2026-09-25', '56217929', 'BAJA X MORA', 'listado+altas_bajas'),
  ('4931', date '2026-09-25', '13494084', 'BAJA X MORA', 'listado+altas_bajas'),
  ('13084', date '2026-09-22', '13165761', 'Baja Familiar (por mora)', 'listado+altas_bajas');

  insert into public.audit_logs (actor_id, action, entity_type, entity_id, payload)
  select null,
    'admin_baja_fecha_lila_20261103',
    'member',
    m.id,
    jsonb_build_object(
      'member_number', m.member_number,
      'previous_bajaFecha', nullif(m.meta->>'bajaFecha', ''),
      'bajaFecha', s.fecha,
      'motivo', s.motivo,
      'fuentes', s.fuentes,
      'document', s.dni,
      'status_unchanged', m.status,
      'balance_unchanged', m.outstanding_balance
    )
  from public.members m
  join lila_baja_20261103 s
    on ltrim(regexp_replace(m.member_number, '\D', '', 'g'), '0') = s.num
  where m.status = 'inactive'
    and public.member_calendar_date(m.meta->>'bajaFecha') is null
    and ltrim(regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g'), '0') = s.dni
    and s.fecha <= current_date
    and (
      select count(*)
      from public.members other
      where ltrim(regexp_replace(other.member_number, '\D', '', 'g'), '0') = s.num
    ) = 1
    and m.outstanding_balance = public.member_dues_balance(m.id);
  get diagnostics v_audit = row_count;

  update public.members m
  set meta = jsonb_set(coalesce(m.meta, '{}'::jsonb), '{bajaFecha}', to_jsonb(s.fecha::text), true)
  from lila_baja_20261103 s
  where ltrim(regexp_replace(m.member_number, '\D', '', 'g'), '0') = s.num
    and m.status = 'inactive'
    and public.member_calendar_date(m.meta->>'bajaFecha') is null
    and ltrim(regexp_replace(coalesce(m.document_number, ''), '\D', '', 'g'), '0') = s.dni
    and s.fecha <= current_date
    and (
      select count(*)
      from public.members other
      where ltrim(regexp_replace(other.member_number, '\D', '', 'g'), '0') = s.num
    ) = 1
    and m.outstanding_balance = public.member_dues_balance(m.id);
  get diagnostics v_updated = row_count;

  if v_audit is distinct from v_updated or v_updated not in (0, 57) then
    raise exception 'Fechas de baja LILA: auditoría % y fichas %. Se esperaban 57 o una repetición en cero.', v_audit, v_updated;
  end if;
end $$;
