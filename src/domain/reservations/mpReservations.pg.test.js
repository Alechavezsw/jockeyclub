import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const sql = name => readFileSync(new URL('../../../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
const member = randomUUID(), other = randomUUID();
let db;
const query = (text, args) => db.pool.query(text, args);
const scalar = async (text, args) => Object.values((await query(text, args)).rows[0])[0];
const quote = (id, payer = member) => scalar('select public.mp_reservation_balance_quote($1,$2)', [payer,id]);
const apply = (id, amount) => scalar("select public.apply_mp_approved_payment($1,$2,'approved',$3)", [id,'TEST-'+id,amount]);
const cash = id => scalar("select public.completar_pago_reserva($1,'efectivo')", [id]);
async function intent(booking, amount, payer = member, concept = 'Resto reserva') {
  const id = randomUUID();
  await query(`insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,concept,meta)
    values($1,$2,$3,'booking','pending',$4,'ARS',$5,$6)`,[id,payer,payer===member?'A':'B',amount,concept,{booking,channel:'online'}]);
  return id;
}
const slot = {facilityId:'salon',date:'2026-12-20',time:'18:00',status:'confirmed',estimatedPrice:60000,depositAmount:30000};
async function reservation(meta = {estimatedPrice:60000,chargedPrice:30000,paymentMethod:'efectivo'}) {
  return scalar(`insert into public.reservations(facility_id,member_id,member_number,member_name,reservation_date,time_slot,meta)
    values('salon',$1,'A','Titular A','2026-12-20','18:00',$2) returning id`,[member,meta]);
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label:'jockey-reservas-mp' });
  await query(readFileSync(new URL('../payments/fixtures/mpCombinedAtomicSchema.sql',import.meta.url),'utf8'));
  const ops = sql('20260726150000_ops_modules');
  await query(ops.slice(ops.indexOf('create table if not exists public.facilities'),ops.indexOf('create table if not exists public.reservation_waitlist')));
  await query(sql('20261103160000_reservation_slot_unique'));
  await query(`alter table public.members add full_name text default 'Socio de prueba';
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '00000000-0000-4000-8000-000000000001'::uuid $$;
    create function public.has_staff_access() returns boolean language sql as $$select true$$;
    create function public.member_is_operational(m public.members) returns boolean language sql as $$select m.status='active'$$;
    create function public.member_is_dues_exempt(m public.members) returns boolean language sql as $$select false$$;
    insert into public.chart_of_accounts(code,name) values('4.1.02','Reservas e Instalaciones'),('1.1.01','Caja');
    insert into public.facilities(id,name) values('salon','Salón');`);
  await query('insert into public.members(id,member_number,outstanding_balance) values($1,\'A\',70000),($2,\'B\',70000)',[member,other]);
  await query(sql('20261205144000_mp_combined_atomic_apply').match(/execute \$apply\$([\s\S]*?)\$apply\$/)[1]);
  const caja = sql('20261118230000_pago_pos_tarjetas_a_cobrar');
  await query(caja.slice(caja.indexOf('create or replace function public.completar_pago_reserva')));
  await query(sql('20261205161000_mp_reserva_saldo'));
},180000);
beforeEach(async () => {
  await query('truncate public.reservations,public.mp_intents,public.journal_lines,public.journal_entries,public.audit_logs');
});
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); },180000);

describe('Reservas, Caja y acreditación de Mercado Pago', () => {
  it('aplica el saldo a la misma reserva una sola vez, también si llegan dos avisos simultáneos', async () => {
    const id = await reservation(), payment = await intent(await quote(id),30000);
    const result = await Promise.all([apply(payment,30000), apply(payment,30000)]);
    expect(result.filter(x => x.applied)).toHaveLength(1);
    expect(result.find(x => x.applied).reservation_id).toBe(id);
    expect(await scalar('select meta from public.reservations where id=$1',[id])).toMatchObject({paidInFull:true,chargedPrice:60000,balanceMpIntentId:payment});
    expect(await scalar('select count(*)::int from public.reservations')).toBe(1);
    const lines = await query('select code,credit::float,debit::float from public.journal_lines join public.chart_of_accounts on account_id=chart_of_accounts.id order by code');
    expect(lines.rows).toEqual([{code:'1.1.08',debit:30000,credit:0},{code:'4.1.02',debit:0,credit:30000}]);
    expect((await cash(id)).already).toBe(true);
    expect(await scalar('select count(*)::int from public.member_payments')).toBe(0);
    expect(await scalar('select outstanding_balance::float from public.members where id=$1',[member])).toBe(70000);
  });
  it.each(['caja','cambio','cancelada','otro socio'])('conserva el pago aprobado en conciliación ante %s', async caso => {
    const id = await reservation(), payment = await intent(await quote(id),30000);
    if (caso==='caja') await cash(id);
    if (caso==='cambio') await query(`update public.reservations set meta=meta||'{"chargedPrice":35000}'`);
    if (caso==='cancelada') await query("update public.reservations set status='cancelled'");
    if (caso==='otro socio') await query("update public.reservations set member_id=$1,member_number='B'",[other]);
    for (let n=0;n<2;n++) expect((await apply(payment,30000)).reconciliationPending).toBe(true);
    expect((await query('select status,applied_at,provider_payment_id from public.mp_intents where id=$1',[payment])).rows[0])
      .toEqual({status:'approved',applied_at:null,provider_payment_id:'TEST-'+payment});
    expect(await scalar('select count(*)::int from public.audit_logs where entity_id=$1',[payment])).toBe(1);
    expect(await scalar('select count(*)::int from public.journal_entries where source_id=$1',[payment])).toBe(0);
    if (caso==='cambio') {
      await expect(quote(id)).rejects.toThrow(/conciliación/);
      await expect(cash(id)).rejects.toThrow(/conciliación/);
    }
  });
  it('dos señas simultáneas por un turno conservan al titular que lo obtuvo', async () => {
    const ids = await Promise.all([intent(slot,30000,member,'Seña'),intent(slot,30000,other,'Seña')]);
    const results = await Promise.all(ids.map(id => apply(id,30000)));
    expect(results.filter(r=>r.applied)).toHaveLength(1);
    expect(results.filter(r=>r.reconciliationPending)).toHaveLength(1);
    const winner = results.findIndex(r=>r.applied);
    expect((await query("select member_id,meta->>'mpIntentId' as intent from public.reservations")).rows)
      .toEqual([{member_id:[member,other][winner],intent:ids[winner]}]);
    expect(await scalar('select count(*)::int from public.journal_entries')).toBe(1);
  });
  it('una orden de resto histórica que perdió el identificador nunca abre otro turno', async () => {
    await reservation();
    const payment = await intent(slot,30000);
    expect((await apply(payment,30000)).reconciliationPending).toBe(true);
    expect(await scalar("select coalesce(meta->>'paidInFull','false') from public.reservations")).toBe('false');
    expect(await scalar('select count(*)::int from public.journal_entries')).toBe(0);
  });
  it('preserva centavos, distingue una seña anotada a cuenta y comprueba el titular y el permiso de cotización', async () => {
    const id = await reservation({estimatedPrice:60000.01,paymentMethod:'cuenta_corriente',depositAmount:30000});
    expect((await quote(id)).amount).toBe(60000.01);
    await expect(quote(id,other)).rejects.toThrow(/no corresponde/);
    await query(`update public.reservations set meta=meta||'{"chargedPrice":60000}'`);
    expect((await quote(id)).amount).toBe(0.01);
    expect((await cash(id)).balance).toBe(0.01);
    expect(await scalar("select has_function_privilege('authenticated','public.mp_reservation_balance_quote(uuid,uuid)','execute')")).toBe(false);
  });
});
