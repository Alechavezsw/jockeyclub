-- La auditoría usa entity_type. La primera versión de la función nombraba
-- una columna que no existe y la transacción se revertía antes de tocar saldos.

do $$
declare
  src text;
begin
  src := pg_get_functiondef('public.regularizar_deuda_administrativa(uuid,numeric,numeric,numeric,text,text)'::regprocedure);
  src := replace(
    src,
    '(actor_id, action, entity, entity_id, payload)',
    '(actor_id, action, entity_type, entity_id, payload)'
  );
  execute src;
end $$;

revoke all on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) from public;
revoke all on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) from anon;
grant execute on function public.regularizar_deuda_administrativa(uuid, numeric, numeric, numeric, text, text) to authenticated;
