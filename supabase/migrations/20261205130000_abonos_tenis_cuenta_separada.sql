-- Una sola cobranza puede saldar cuota social y tenis.
-- Los haberes se separan contablemente sin duplicar el ingreso.
-- No reclasifica pagos históricos: requiere conciliación individual.
do $coa$
declare
  existing_code text;
  existing_name text;
begin
  select code into existing_code from public.chart_of_accounts
    where lower(name)=lower('Abonos de Tenis') limit 1;
  if existing_code is not null and existing_code <> '4.1.07' then
    raise exception 'Abonos de Tenis ya existe en %, revisar plan de cuentas antes de crear', existing_code;
  end if;
  select name into existing_name from public.chart_of_accounts
    where code='4.1.07';
  if existing_name is not null and existing_name <> 'Abonos de Tenis' then
    raise exception 'La cuenta 4.1.07 ya corresponde a %, no reemplazar', existing_name;
  end if;
  if existing_name is null then
    insert into public.chart_of_accounts (
      code,name,account_type,parent_id,level,is_postable,is_cash_account,is_active,description
    ) values (
      '4.1.07','Abonos de Tenis','income',
      'aaaaaaaa-0004-0004-0004-000000000001'::uuid,
      3,true,false,true,
      'Ingresos de tenis cobrados individualmente o en una operación con cuota social. Un ingreso real, haberes separados.'
    );
  end if;
end
$coa$;
