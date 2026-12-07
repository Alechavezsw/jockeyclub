/** Ejecuta el guard real en un PostgreSQL descartable con un liquidador mínimo de prueba. */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

let db;
const query = (sql, params) => db.pool.query(sql, params);
const guard = readFileSync(new URL('../../../supabase/migrations/20261207120000_social_billing_exclusion_guard.sql', import.meta.url), 'utf8');
const uid = '11111111-1111-4111-8111-111111111111';
async function asRole(role, fn) {
  const c = await db.pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('test.uid',$1,true),set_config('test.role',$2,true)", [uid, role]);
    const result = await fn(c);
    await c.query('commit');
    return result;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally { c.release(); }
}
const delta = (id, amount, addOnOnly = false) => ({ memberId: id, amount, addOnOnly });
const apply = (c, rows) => c.query('select public.apply_member_balance_deltas($1::jsonb)', [JSON.stringify(rows)]);
async function snapshot() {
  const r = await query('select member_number, outstanding_balance::float, meta from public.members order by member_number');
  const e = await query('select member_number,amount::float from public.test_entries order by member_number,amount');
  return { members: r.rows, entries: e.rows };
}
beforeAll(async () => {
  db = await startEmbeddedPostgres({label:'social-billing-exclusion'});
  await query(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema auth;
    create schema app_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select 'authenticated'::text$$;
    create function public.current_role() returns text language sql stable as $$select current_setting('test.role',true)$$;
    create function public.user_has_role(p text) returns boolean language sql stable as $$select public.current_role()=p$$;
    create table public.members(member_number text primary key, outstanding_balance numeric not null, meta jsonb not null default '{}'::jsonb);
    create table public.test_entries(member_number text, amount numeric);
    insert into public.members values ('A',70000,'{"socialBillingExcluded":true}'), ('B',-70000,'{"socialBillingExcluded":true}'), ('C',0,'{}');
    create function public.member_delta_is_add_on_only(p_deltas jsonb,p_member_number text)
    returns boolean language sql stable as $$
      select coalesce((select bool_and(coalesce(lower(e->>'addOnOnly'),'') in ('true','t','1'))
      from jsonb_array_elements(coalesce(p_deltas,'[]'::jsonb)) e where e->>'memberId'=p_member_number),false)
    $$;
    create function public.apply_member_balance_deltas(p_deltas jsonb) returns void language plpgsql security definer set search_path to 'public' as $function$
    begin
      if coalesce(public.current_role(),'') not in ('superadmin','admin') then
        raise exception 'Sin permiso para imputar cuotas';
      end if;
      insert into public.test_entries select e->>'memberId',(e->>'amount')::numeric from jsonb_array_elements(p_deltas) e;
    end;
    $function$;
  `.replace("        raise exception 'Sin permiso para imputar cuotas';\n      end if;", "    raise exception 'Sin permiso para imputar cuotas';\n  end if;"));
  await query(guard);
  await query(guard); // idempotencia de la migración
},180000);
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); },180000);
describe('guard de exclusión social', () => {
  it('rechaza lote social obsoleto completo sin cambiar saldo ni movimientos', async () => {
    const before = await snapshot();
    await expect(asRole('admin', c => apply(c,[delta('C',70000),delta('A',70000)]))).rejects.toThrow(/titular excluido/);
    expect(await snapshot()).toEqual(before);
  });
  it('permite adicionales y cuotas de socios normales, no cambia saldos por el guard', async () => {
    const before = await snapshot();
    await asRole('admin', c => apply(c,[delta('A',12000,true),delta('C',70000)]));
    const after = await snapshot();
    expect(after.members).toEqual(before.members);
    expect(after.entries).toEqual([{member_number:'A',amount:12000},{member_number:'C',amount:70000}]);
  });
  it('un guardado de ficha incompleto conserva la marca y los créditos', async () => {
    await asRole('socio', c => c.query("update public.members set meta='{}' where member_number='B'"));
    const r = await query("select outstanding_balance::float,meta from public.members where member_number='B'");
    expect(r.rows[0]).toEqual({outstanding_balance:-70000,meta:{socialBillingExcluded:true}});
  });
  it('un usuario común no puede cambiar la marca y el superadmin sí', async () => {
    const before = await snapshot();
    await expect(asRole('socio', c => c.query("update public.members set meta='{\"socialBillingExcluded\":false}' where member_number='A'"))).rejects.toThrow(/superadministrador/);
    expect(await snapshot()).toEqual(before);
    await asRole('superadmin', c => c.query("update public.members set meta='{\"socialBillingExcluded\":false}' where member_number='A'"));
    const r = await query("select outstanding_balance::float,meta from public.members where member_number='A'");
    const from = (await query("select to_char(date_trunc('month', now() at time zone 'America/Argentina/Buenos_Aires') + interval '1 month', 'YYYY-MM') as ym")).rows[0].ym;
    expect(r.rows[0]).toEqual({outstanding_balance:70000,meta:{socialBillingExcluded:false,socialBillingResumeFrom:from}});
    const beforeRelease = await snapshot();
    const prior = (await query("select to_char(now() at time zone 'America/Argentina/Buenos_Aires', 'YYYY-MM') as ym")).rows[0].ym;
    await expect(asRole('admin', c => apply(c,[{...delta('A',70000),periods:[{dueOn:prior+'-10'}]}]))).rejects.toThrow(/titular excluido/);
    await expect(asRole('admin', c => apply(c,[delta('A',70000)]))).rejects.toThrow(/titular excluido/);
    expect(await snapshot()).toEqual(beforeRelease);
    await asRole('admin', c => apply(c,[{...delta('A',70000),periods:[{dueOn:from+'-10'}]}]));
    await expect(asRole('superadmin', c => c.query("update public.members set meta=meta || $1::jsonb where member_number='A'", [JSON.stringify({socialBillingResumeFrom:'2020-01'})]))).rejects.toThrow(/período de retorno/);
    await asRole('socio', c => c.query("update public.members set meta='{}' where member_number='A'"));
    expect((await query("select meta from public.members where member_number='A'")).rows[0].meta).toMatchObject({socialBillingExcluded:false,socialBillingResumeFrom:from});
  });
});
