-- Contabilizar sólo lo efectivamente cobrado, en la cuenta del medio elegido.
create or replace function pg_temp.reserva_edit(def text, anterior text, nuevo text)
returns text language plpgsql as $$
begin
  if strpos(def,anterior)=0 then raise exception 'Revisar la versión de la cobranza de reservas: %',anterior; end if;
  return replace(def,anterior,nuevo);
end $$;

do $migration$
declare
  d text:=pg_get_functiondef('public.registrar_cobro_inicial_reserva(uuid)'::regprocedure);
  b text:=pg_get_functiondef('public.completar_pago_reserva(uuid,text)'::regprocedure);
  q text:=pg_get_functiondef('public.mp_reservation_deposit_quote(uuid,text,date,text,boolean)'::regprocedure);
begin
  d:=pg_temp.reserva_edit(d,'  v_method := lower(', $rule$  if v_row.status is distinct from 'confirmed' then
    raise exception 'El cobro requiere una reserva confirmada.';
  end if;
  v_method := lower($rule$);
  d:=pg_temp.reserva_edit(d,'case when v_total > 0 then round(v_total * 0.5, 2) else 0 end','0');
  d:=pg_temp.reserva_edit(d,'if v_amount <= 0.01 then','if v_amount <= 0 then');
  d:=pg_temp.reserva_edit(d,'v_amount + 0.5 >= v_total','v_amount >= v_total');
  d:=regexp_replace(d,$match$v_debit := case\s+when v_method in \('transferencia', 'transfer'\) then coalesce\(v_bank, v_cash\)\s+else v_cash\s+end;$match$,
    $normalized$v_debit := case when v_method in ('transferencia', 'transfer') then coalesce(v_bank, v_cash) else v_cash end;$normalized$);
  d:=pg_temp.reserva_edit(d,$old$v_debit := case when v_method in ('transferencia', 'transfer') then coalesce(v_bank, v_cash) else v_cash end;$old$,
    $rule$case
    when v_method in ('transferencia','transfer') then v_debit:=v_bank;
    when v_method in ('tarjeta','pos','card','debito','credito','pago pos') then
      select id into v_debit from public.chart_of_accounts where code='1.1.09' and is_active and is_postable;
    when v_method in ('efectivo','caja') then v_debit:=v_cash;
    else raise exception 'Medio de cobro de reserva no reconocido.';
  end case;$rule$);
  d:=pg_temp.reserva_edit(d,$old$case when v_method in ('transferencia', 'transfer') then 'Banco' else 'Caja' end$old$,
    $rule$case when v_debit=v_bank then 'Banco' when v_debit=v_cash then 'Caja' else 'Tarjetas a cobrar' end$rule$);
  b:=pg_temp.reserva_edit(b,$old$v_method := 'efectivo';$old$,$rule$raise exception 'Medio de cobro de reserva no reconocido.';$rule$);
  b:=pg_temp.reserva_edit(b,$old$if v_row.status = 'cancelled' then$old$,$rule$if v_row.status is distinct from 'confirmed' or coalesce(v_row.meta->>'rentalWaived','') in ('true','t','1') then$rule$);
  b:=replace(b,'La reserva está anulada.','Se requiere una reserva confirmada con alquiler a cobrar.');
  b:=pg_temp.reserva_edit(b,$old$if v_method in ('transferencia', 'mercadopago') then$old$,$rule$if v_method='mercadopago' then
    select id into v_debit from public.chart_of_accounts where code='1.1.08' and is_active and is_postable;
    v_memo:='Mercado Pago';
  elsif v_method='transferencia' then$rule$);
  b:=pg_temp.reserva_edit(b,'coalesce(v_bank, v_cash)','v_bank');
  b:=pg_temp.reserva_edit(b,'coalesce(v_cards, v_cash)','v_cards');
  q:=pg_temp.reserva_edit(q,$old$round((f->>'defaultPrice')::numeric)$old$,$rule$round((f->>'defaultPrice')::numeric,2)$rule$);
  execute q;
  execute d;
  execute b;
end $migration$;
