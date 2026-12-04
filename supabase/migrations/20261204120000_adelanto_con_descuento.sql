-- Adelanto con descuento de mostrador.
-- Si el socio está al día, el efectivo solo no alcanza el capital del mes.
-- El descuento completa ese capital: el mes queda pago y la liquidación no lo genera.

do $patch$
declare
  def text;
begin
  select pg_get_functiondef('public.registrar_cobro(uuid,numeric,jsonb,text)'::regprocedure)
    into def;

  if strpos(def, 'case when v_old > 0 then v_discount else 0') = 0 then
    return;
  end if;

  def := replace(
    def,
    'p_importe + case when v_old > 0 then v_discount else 0 end',
    'p_importe + v_discount'
  );

  execute def;
end
$patch$;
