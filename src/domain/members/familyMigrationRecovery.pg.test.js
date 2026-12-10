/** PostgreSQL descartable: ejecuta el RPC y el guard de la rama; nunca producción. */
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
const sql = name => readFileSync(new URL('../../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
let db;
const query = (q,p) => db.pool.query(q,p);
const id = n => '11111111-1111-4111-8111-'+String(n).padStart(12,'0');
const actor = id(999);
async function asRole(role,fn) {
  const c=await db.pool.connect();
  try {
    await c.query('begin');
    await c.query("select set_config('test.uid',$1,true),set_config('test.role',$2,true)",[actor,role]);
    const r=await fn(c); await c.query('commit'); return r;
  } catch(e) { await c.query('rollback'); throw e; } finally {c.release();}
}
async function fixture(n,balance=0,extra={}) {
  const member=id(n), child=id(n+1000), number=String(n);
  await query("insert into public.members(id,member_number,full_name,status,tier,outstanding_balance,meta) values($1,$2,'Titular prueba','inactive','socio_individual',$3,$4),($5,$6,'Integrante prueba','active','grupo_familiar_familiar',0,$7)",[member,number,balance,{familyPrincipalNumber:number,...extra},child,String(n+1000),{familyPrincipalNumber:number}]);
  await query("insert into public.member_dues_entries values($1,$2)",[member,balance]);
  await query("insert into public.lila_grupo_familiar(member_number) values($1)",[number]);
  return member;
}
async function state(member) {
  return (await query("select id,status,tier,outstanding_balance::float as balance,meta,updated_at::text as version from public.members where id=$1",[member])).rows[0];
}
async function operate(member,action,key,role='superadmin',expected) {
  const s=expected||await state(member);
  return asRole(role,async c=>(await c.query("select public.recuperar_titular_migracion($1,$2,$3,$4,$5,$6,$7) as result",[member,action,'Corrección aprobada de prueba','Referencia documental de prueba',s.balance,s.version,key])).rows[0].result);
}
beforeAll(async()=>{
  db=await startEmbeddedPostgres({label:'family-migration-recovery'});
  await query(`
    do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
    do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
    create schema auth; create schema app_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create function auth.role() returns text language sql stable as $$select 'authenticated'::text$$;
    create function public.current_role() returns text language sql stable as $$select current_setting('test.role',true)$$;
    create function public.user_has_role(p text) returns boolean language sql stable as $$select public.current_role()=p$$;
    create function public.can_operate_inactive_reinstatement() returns boolean language sql stable as $$select public.current_role() in ('admin','superadmin')$$;
    create function public.club_today() returns date language sql stable as $$select (now() at time zone 'America/Argentina/Buenos_Aires')::date$$;
    create table public.members(id uuid primary key,member_number text unique,full_name text,status text,tier text,outstanding_balance numeric not null,meta jsonb not null default '{}'::jsonb,updated_at timestamptz not null default clock_timestamp());
    create table public.member_dues_entries(member_id uuid,amount numeric);
    create table public.lila_grupo_familiar(member_number text,fecha_baja date,motivo_baja text);
    create table public.audit_logs(actor_id uuid,action text,entity_type text,entity_id uuid,payload jsonb,created_at timestamptz default now());
    create table public.inactive_reinstatement_agreements(member_id uuid,status text,document_ref text,reference_code text,valid_from date,valid_to date);
    create function public.member_is_operational(m public.members,d date) returns boolean language sql stable as $$select m.status='active' and nullif(m.meta->>'bajaFecha','') is null$$;
    create function public.member_dues_balance(mid uuid) returns numeric language sql stable as $$select coalesce(sum(amount),0) from public.member_dues_entries where member_id=mid$$;
    create function public.member_delta_is_add_on_only(p_deltas jsonb,p_member_number text) returns boolean language sql stable as $$select false$$;
    create function public.apply_member_balance_deltas(p_deltas jsonb) returns void language plpgsql as $function$
begin
  if auth.uid() is null then
    raise exception 'Sin permiso para imputar cuotas';
  end if;
end;
$function$;
    create function public.test_touch_member() returns trigger language plpgsql as $$begin new.updated_at:=clock_timestamp(); new.outstanding_balance:=public.member_dues_balance(new.id); return new;end$$;
    create trigger test_touch before update on public.members for each row execute function public.test_touch_member();
  `);
  await query(sql('20261207120000_social_billing_exclusion_guard'));
  await query(sql('20261207123000_family_principal_migration_recovery'));
},180000);
afterAll(async()=>{if(db)await stopEmbeddedPostgres(db);},180000);
describe('recuperación familiar por migración',()=>{
  it('recupera sin deuda nueva, protege el crédito y cierra desde el próximo mes',async()=>{
    const member=await fixture(1,-70000);
    const before=await state(member);
    const result=await operate(member,'recover','recover-case-01');
    expect(result).toMatchObject({status:'active',balance_before:-70000,balance_after:-70000,active_dependents:1,social_billing_excluded:true,payments_created:0});
    expect((await state(member)).tier).toBe(before.tier);
    expect((await state(id(1001))).status).toBe('active');
    expect(await operate(member,'recover','recover-case-01')).toMatchObject({already_applied:true});
    const finished=await operate(member,'finish','finish-case-01');
    expect(finished).toMatchObject({balance_after:-70000,social_billing_excluded:false});
    expect(finished.resume_from).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    expect((await query('select count(*)::int n from public.member_dues_entries where member_id=$1',[member])).rows[0].n).toBe(1);
  });
  it('rechaza al operador sin permiso y las bajas documentadas',async()=>{
    const member=await fixture(2,0,{bajaMotivo:'Baja voluntaria documentada'});
    await expect(operate(member,'recover','recover-case-02','admin')).rejects.toThrow(/superadministración/);
    await expect(operate(member,'recover','recover-case-02')).rejects.toThrow(/antecedentes de baja/);
    expect((await state(member)).status).toBe('inactive');
  });
  it('exige acuerdo para cerrar con deuda positiva, sin trasladarla ni borrarla',async()=>{
    const member=await fixture(3,140000);
    await operate(member,'recover','recover-case-03');
    await expect(operate(member,'finish','finish-case-03')).rejects.toThrow(/acuerdo vigente/);
    expect((await state(member)).balance).toBe(140000);
    await query("insert into public.inactive_reinstatement_agreements(member_id,status,document_ref,reference_code) values($1,'vigente','acta de prueba','REF-1')",[member]);
    expect(await operate(member,'finish','finish-case-03')).toMatchObject({status:'active',balance_after:140000,social_billing_excluded:false});
  });
  it('rechaza versiones obsoletas y no lista bajas documentadas',async()=>{
    const member=await fixture(4,0);
    const stale=await state(member);
    await query("update public.members set meta=meta || '{\"note\":\"actualizada\"}' where id=$1",[member]);
    await expect(operate(member,'recover','recover-case-04','superadmin',stale)).rejects.toThrow(/ficha o el saldo cambió/);
    const rows=await asRole('superadmin',async c=>(await c.query('select * from public.list_family_migration_recovery_candidates()')).rows);
    expect(rows.some(r=>r.id===member&&r.operation==='recover')).toBe(true);
    expect(rows.some(r=>r.id===id(2))).toBe(false);
    await expect(asRole('admin',c=>c.query('select * from public.list_family_migration_recovery_candidates()'))).rejects.toThrow(/Sin permiso/);
  });
});
