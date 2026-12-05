-- Cambio de criterio: una única operación con imputación contable separada.
-- Reemplaza el bloqueo del 05/12/2026 (aplicado previamente). No altera
-- cobros, saldos, recibos, ni asientos históricos.
-- Antes de aplicar: ensayar con PostgreSQL aislado y cobros sintéticos.
do $migration$
declare
  v_sql text;
  v_pos text;
  old_guard constant text := $oldguard$  -- Regla general: cuotas sociales en una operación; demás prestaciones en otra.
  -- No se mezclan cuota+tenis ni se usan cobrar_cuota para Colonia/pileta/reservas.
  if jsonb_typeof(p_periodos) = 'object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope', ''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones','actividad','actividades','otros','otro') then
      raise exception 'La cuota social y las demás prestaciones deben cobrarse por separado.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric, 0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric, 0) > 0.009 then
      raise exception 'Cuota social y abono de tenis requieren recibos e imputaciones independientes.';
    end if;
    if jsonb_typeof(p_periodos->'tennisPeriodDueOns') = 'array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns') > 0
       and lower(btrim(coalesce(p_periodos->>'chargeScope', 'social'))) not in
           ('abono_tenis','addon','tenis') then
      raise exception 'No mezclar períodos de cuota social con tenis en un mismo cobro.';
    end if;
  end if;

$oldguard$;
  new_guard constant text := $newguard$  -- Cuota social y tenis se cobran juntos con dos destinos contables.
  -- Otros servicios siguen en sus módulos hasta habilitar el pago agrupador.
  if jsonb_typeof(p_periodos)='object' then
    if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) in
      ('colonia','pileta','reserva','reservas','concesion','concesiones',
       'actividad','actividades','otros','otro') then
      raise exception 'Este servicio necesita su imputación de origen, no un cobro social.';
    end if;
    if coalesce(nullif(p_periodos->>'socialAmount','')::numeric,0)>0.009
       and coalesce(nullif(p_periodos->>'tennisAmount','')::numeric,0)>0.009 then
      if lower(btrim(coalesce(p_periodos->>'chargeScope',''))) not in
         ('all','social_tenis') then
        raise exception 'Un cobro conjunto requiere identificar ambos conceptos.';
      end if;
      if jsonb_typeof(p_periodos->'tennisPeriodDueOns') is distinct from 'array'
         or jsonb_array_length(p_periodos->'tennisPeriodDueOns')=0 then
        raise exception 'Falta desglosar los meses de tenis del cobro único.';
      end if;
      if abs(round(
        (p_periodos->>'socialAmount')::numeric
        + (p_periodos->>'tennisAmount')::numeric
        - p_importe
        - coalesce(nullif(p_periodos->>'discount','')::numeric,0)
        - coalesce(nullif(p_periodos->>'creditApplied','')::numeric,0)
      ,2))>0.01 then
        raise exception 'El total del cobro debe coincidir con social y tenis.';
      end if;
    elsif jsonb_typeof(p_periodos->'tennisPeriodDueOns')='array'
       and jsonb_array_length(p_periodos->'tennisPeriodDueOns')>0
       and lower(btrim(coalesce(p_periodos->>'chargeScope','social'))) not in
          ('abono_tenis','addon','tenis') then
      raise exception 'La cuota social y tenis requieren un desglose conjunto.';
    end if;
  end if;

$newguard$;
  old_meta constant text := $oldmeta$  v_meta := coalesce(v_meta, '{}'::jsonb) || public.cobro_periodos_pos_meta(p_periodos);$oldmeta$;
  new_meta constant text := $newmeta$  v_meta := coalesce(v_meta, '{}'::jsonb) || public.cobro_periodos_pos_meta(p_periodos)
    || jsonb_strip_nulls(jsonb_build_object(
      'chargeScope', nullif(p_periodos->>'chargeScope', ''),
      'socialAmount', nullif(p_periodos->>'socialAmount','')::numeric,
      'tennisAmount', nullif(p_periodos->>'tennisAmount','')::numeric,
      'addonPeriodDueOns', p_periodos->'tennisPeriodDueOns'
    ));$newmeta$;
  old_fee constant text := $oldfee$  if cardinality(v_months) > 0 then
    for v_line in
      select id, pending
      from public.fee_ledger_lines
      where member_number = v_member.member_number::text
        and pending > 0
        and to_char(line_date, 'YYYY-MM') = any (v_months)
      order by line_date, id
      for update
    loop
      exit when v_cover <= 0;
      v_take := least(v_line.pending, v_cover);
      update public.fee_ledger_lines
      set collected = collected + v_take,
          pending = pending - v_take,
          collected_at = v_paid,
          collected_at_label = to_char(v_paid, 'DD/MM/YYYY')
      where id = v_line.id;
      v_cover := round(v_cover - v_take, 2);
    end loop;
  end if;$oldfee$;
  new_fee constant text := $newfee$  if cardinality(v_months) > 0 then
    if coalesce(nullif(p_periodos->>'socialAmount', '')::numeric,0) > 0.009
       and coalesce(nullif(p_periodos->>'tennisAmount', '')::numeric,0) > 0.009 then
      -- Una operación, dos conceptos. El cargo social y su mora no incluyen tenis.
      -- El auxiliar social refleja capital, no la mora cobrada.
      v_cover := round(greatest(0,
        (p_periodos->>'socialAmount')::numeric - v_surcharge_paid),2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and (type_label ilike '%SOCIO%' or upper(type_label)='CUOTA SOCIAL')
          and type_label not ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
      v_cover := round((p_periodos->>'tennisAmount')::numeric,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    elsif lower(coalesce(p_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
      -- Solo tenis: se aplica únicamente al auxiliar deportivo.
      v_cover := round(p_importe,2);
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
          and type_label ilike '%TENIS%'
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    else
      -- Compatibilidad: cobros de un solo concepto existentes mantienen su circuito.
      for v_line in
        select id,pending from public.fee_ledger_lines
        where member_number=v_member.member_number::text and pending>0
          and to_char(line_date,'YYYY-MM')=any(v_months)
        order by line_date,id for update
      loop
        exit when v_cover <= 0;
        v_take := least(v_line.pending,v_cover);
        update public.fee_ledger_lines
        set collected=collected+v_take,pending=pending-v_take,
            collected_at=v_paid,collected_at_label=to_char(v_paid,'DD/MM/YYYY')
        where id=v_line.id;
        v_cover := round(v_cover-v_take,2);
      end loop;
    end if;
  end if;$newfee$;
  old_pos constant text := $oldpos$  perform set_config('jockey.internal_cuotas_journal', '1', true);$oldpos$;
  new_pos constant text := $newpos$  -- Contabilización del mismo pago en dos haberes (solo una entrada bancaria).
  if coalesce(nullif(v_periodos->>'socialAmount','')::numeric,0) > 0.009
     and coalesce(nullif(v_periodos->>'tennisAmount','')::numeric,0) > 0.009 then
    if not exists (
      select 1 from jsonb_array_elements(v_lines) j
      where j->>'account'='Cuotas Sociales' and j->>'type'='credit'
        and coalesce((j->>'amount')::numeric,0) >=
            coalesce((v_periodos->>'tennisAmount')::numeric,0)
    ) then
      raise exception 'No se pudo separar el asiento de cuota social y tenis.';
    end if;
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales'
                  and j.value->>'type'='credit'
           then jsonb_set(j.value,'{amount}',
             to_jsonb(round((j.value->>'amount')::numeric -
               (v_periodos->>'tennisAmount')::numeric,2)))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account','Abonos de Tenis','type','credit',
                         'amount',round((v_periodos->>'tennisAmount')::numeric,2)));
  elsif lower(coalesce(v_periodos->>'chargeScope','')) in ('abono_tenis','tenis','addon') then
    -- Tenis por sí solo usa el mismo ingreso y su cuenta propia.
    select coalesce(jsonb_agg(
      case when j.value->>'account'='Cuotas Sociales' and j.value->>'type'='credit'
           then jsonb_set(j.value,'{account}',to_jsonb('Abonos de Tenis'::text))
           else j.value end order by j.ordinality), '[]'::jsonb)
      into v_lines from jsonb_array_elements(v_lines) with ordinality j(value,ordinality);
  end if;

  perform set_config('jockey.internal_cuotas_journal', '1', true);$newpos$;
begin
  select pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure)
    into strict v_sql;
  select pg_get_functiondef('public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb)'::regprocedure)
    into strict v_pos;
  if strpos(v_sql, 'Un cobro único puede contener cuota social y tenis') > 0
     and strpos(v_pos, 'Contabilización del mismo pago en dos haberes') > 0 then
    raise notice 'Cobro único con contabilidad separada ya aplicado';
    return;
  end if;
  if md5(v_sql) <> '7a74a1157c025bf5ff1d48db36377796'
     or md5(v_pos) <> '0d8d2485d578b73a4f41186d7e0573cf'
     or strpos(v_sql,old_guard)=0 or strpos(v_sql,old_meta)=0
     or strpos(v_sql,old_fee)=0 or strpos(v_pos,old_pos)=0 then
    raise exception 'Función de cobros cambió: revisar y revalidar antes de alterar';
  end if;
  v_sql := replace(replace(replace(v_sql,old_guard,new_guard),
                        old_meta,new_meta),old_fee,new_fee);
  v_pos := replace(v_pos,old_pos,new_pos);
  execute v_sql;
  execute v_pos;
  if strpos(pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure),
            'Un cobro único puede contener cuota social y tenis')=0
     or strpos(pg_get_functiondef('public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb)'::regprocedure),
            'Contabilización del mismo pago en dos haberes')=0 then
    raise exception 'Postcondición: falta separación contable en backend';
  end if;
end
$migration$;
