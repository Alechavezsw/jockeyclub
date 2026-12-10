/** PostgreSQL descartable: autoriza POS y publica el asiento con las funciones
 * reales vigentes. El cobrador y los meses se sustituyen por fixtures sintéticos;
 * no se conecta a Supabase, no hay datos personales ni cobros externos.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';
import { validatePaymentSplits } from './memberPayments.js';

// El mismo plan ficticio que carga fixture_plans, del lado de la caja.
const PLANS_FOR_DESK = [{ id: 'issuer-12', label: 'Visa 12 ficticia', installments: 12,
  financingMode: 'issuer_keeps', allowOperatorOverride: true, active: true }];

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const originalSql = read('../../../supabase/migrations/20261121180000_pos_financing_server_authority.sql');
const migration = read('../../../supabase/migrations/20261209185414_pos_descuento_base_neta.sql');
const sourceFunction = name => originalSql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`, 'i'))?.[0];
const ADMIN = '11111111-1111-4111-8111-000000000001';
const BLOCKED = '11111111-1111-4111-8111-000000000002';
const uid = n => `22222222-2222-4222-8222-${String(n).padStart(12, '0')}`;
const months = Array.from({ length: 8 }, (_, i) => `2026-${String(i + 5).padStart(2, '0')}-10`);
let db;
let nextMember = 10;
const query = (sql, params) => db.pool.query(sql, params);

async function fixture({ capital = 560000, surcharge = 14000, tennis = 0 } = {}) {
  const id = uid(nextMember++);
  await query('insert into members(id,tennis) values($1,$2)', [id, tennis]);
  for (let i = 0; i < months.length; i += 1) {
    await query('insert into fixture_dues values($1,$2,$3,$4,false)', [
      id, months[i], capital / months.length, i === 5 || i === 6 ? surcharge / 2 : 0,
    ]);
  }
  return id;
}

function form(overrides = {}) {
  return {
    method: 'tarjeta', dueOns: months, quota: 560000, surcharge: 14000,
    discount: 64000, discountDetail: 'Descuento administrativo autorizado',
    financingBase: 496000, surchargeAmount: 14000,
    paymentPlanId: 'issuer-12', financingFixed: 92704.75,
    voucherAmount: 602704.76,
    receiptParse: { amount: 602704.76, reference: 'FICTICIO-POS-1496319' },
    paidAt: '2026-12-09', ...overrides,
  };
}

async function collect(member, payload = form(), { amount = 510000, key = `cobro:${member}`, actor = ADMIN, journal = null } = {}) {
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query("select set_config('test.uid',$1,true)", [actor || '']);
    const result = (await client.query('select registrar_cobro_pos($1,$2,$3::jsonb,$4,$5::jsonb) as result', [
      member, amount, JSON.stringify(payload), key, journal == null ? null : JSON.stringify(journal),
    ])).rows[0].result;
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function state(member) {
  return (await query(`select
    (select count(*)::int from member_payments where member_id=$1) as payments,
    (select count(*)::int from dues_imputations where member_id=$1) as imputations,
    (select count(*)::int from fixture_dues where member_id=$1 and paid) as covered,
    (select count(*)::int from journal_entries e join member_payments p on p.id=e.source_id where p.member_id=$1) as journals`, [member])).rows[0];
}

async function lines(paymentId) {
  return (await query(`select a.name,l.debit::float,l.credit::float from journal_lines l
    join chart_of_accounts a on a.id=l.account_id join journal_entries e on e.id=l.journal_entry_id
    where e.source_id=$1 order by l.line_order`, [paymentId])).rows;
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'jockey-pos-discount',
    clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='] } });
  await query(`
    create schema auth;
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.uid',true),'')::uuid $$;
    create function has_capability(text) returns boolean language sql stable as $$
      select auth.uid()='${ADMIN}'::uuid $$;
    create function club_today() returns date language sql stable as $$ select date '2026-12-09' $$;
    create table members(id uuid primary key,tennis numeric not null default 0);
    create table fixture_dues(member_id uuid,due_on date,capital numeric,surcharge numeric,paid boolean,primary key(member_id,due_on));
    create table member_payments(id uuid primary key default gen_random_uuid(),member_id uuid,amount numeric,
      method text,recorded_by uuid,meta jsonb not null,paid_at date default '2026-12-09');
    create unique index fixture_payment_key on member_payments((meta->>'idempotencyKey'));
    create table dues_imputations(id uuid default gen_random_uuid(),payment_id uuid,member_id uuid,
      due_on date,capital numeric,surcharge numeric,voided_at timestamptz);
    create table fiscal_periods(id uuid primary key default gen_random_uuid(),is_closed boolean,starts_on date);
    insert into fiscal_periods(is_closed,starts_on) values(false,'2026-01-01');
    create table chart_of_accounts(id uuid primary key default gen_random_uuid(),name text,is_active boolean default true,level int default 1);
    insert into chart_of_accounts(name) values('Tarjetas a cobrar'),('Cuotas Sociales'),('Descuentos sobre cuotas'),
      ('Ingresos por financiación tarjetas'),('Caja General'),('Banco Macro'),('Mercado Pago'),('Abonos de Tenis'),
      ('Cuotas Sociales Cobradas por Adelantado');
    create table journal_entries(id uuid primary key default gen_random_uuid(),fiscal_period_id uuid,
      entry_date date,concept text,reference text,status text,source_module text,source_id uuid,
      created_by uuid,posted_at timestamptz,posted_by uuid,voided_at timestamptz);
    create unique index fixture_journal_payment on journal_entries(source_module,source_id) where voided_at is null;
    create table journal_lines(id uuid default gen_random_uuid(),journal_entry_id uuid,account_id uuid,
      line_order int,debit numeric,credit numeric,memo text);
    create table audit_logs(actor_id uuid,action text,entity_type text,entity_id uuid,payload jsonb);
    create table fixture_plans(plan jsonb);
    insert into fixture_plans values
      ('{"id":"issuer-12","label":"Visa 12 ficticia","installments":12,"financingMode":"issuer_keeps","allowOperatorOverride":true,"active":true}'),
      ('{"id":"club-12","label":"Club 12 ficticia","installments":12,"financingMode":"club_keeps","allowOperatorOverride":true,"active":true}'),
      ('{"id":"percent-12","label":"10 por ciento ficticio","installments":12,"financingMode":"issuer_keeps","financingPercent":10,"allowOperatorOverride":false,"active":true}'),
      ('{"id":"inactive","label":"Plan inactivo","installments":12,"active":false}');
    create function payment_plans_catalog() returns jsonb language sql stable as $$
      select jsonb_agg(plan) from fixture_plans $$;

    -- El fixture imputa sólo meses existentes. Quota/mora canónicos salen de esos
    -- meses, independientemente de los importes que envíe el navegador.
    create function registrar_cobro(p_member_id uuid,p_importe numeric,p_periodos jsonb,p_idempotency_key text)
    returns jsonb language plpgsql as $$
    declare p member_payments; cap numeric; sur numeric; ten numeric; disc numeric;
    begin
      select * into p from member_payments where meta->>'idempotencyKey'=p_idempotency_key;
      if found then return jsonb_build_object('payment',to_jsonb(p),'idempotent',true); end if;
      if p_importe<=0 then raise exception 'Importe inválido'; end if;
      disc:=coalesce((p_periodos->>'discount')::numeric,0);
      if disc<0 or (disc>0 and length(coalesce(p_periodos->>'discountDetail',''))<3) then
        raise exception 'Descuento inválido'; end if;
      select sum(capital),sum(surcharge) into cap,sur from fixture_dues where member_id=p_member_id and not paid;
      if cap is null then raise exception 'Meses ya cubiertos'; end if;
      select tennis into ten from members where id=p_member_id;
      insert into member_payments(member_id,amount,method,recorded_by,meta) values(
        p_member_id,p_importe,p_periodos->>'method',auth.uid(),
        p_periodos||jsonb_build_object('idempotencyKey',p_idempotency_key,'quota',cap+ten,'surcharge',sur,
          'periodDueOns',p_periodos->'dueOns','chargeBreakdown',jsonb_build_object('tennisAmount',ten))) returning * into p;
      insert into dues_imputations(payment_id,member_id,due_on,capital,surcharge)
        select p.id,p_member_id,due_on,capital,surcharge from fixture_dues where member_id=p_member_id and not paid;
      update fixture_dues set paid=true where member_id=p_member_id;
      return jsonb_build_object('payment',to_jsonb(p),'idempotent',false);
    end $$;
  `);
  for (const name of ['coa_id_by_name', 'pos_normalize_due_ons', 'post_cuotas_journal_for_payment']) {
    expect(sourceFunction(name)).toBeTruthy();
    await query(sourceFunction(name));
  }
  await query(read('./fixtures/posDiscountProductionFunctions.sql'));
  const baseline = await fixture();
  await expect(collect(baseline)).rejects.toThrow(/base financiable.*capital imputado/i);
  expect(await state(baseline)).toEqual({ payments: 0, imputations: 0, covered: 0, journals: 0 });
  await query(migration);
  await query(migration); // aplicar otra vez no altera la función ni duplica guardas
}, 180000);

afterAll(async () => { if (db) await stopEmbeddedPostgres(db); }, 180000);

describe('descuento antes de financiación POS, con asiento atómico', () => {
  it('510.000 al club, descuento64.000, cupón real602.704,76 y ocho meses brutos intactos', async () => {
    const m = await fixture();
    const result = await collect(m);
    expect(result).toMatchObject({ authorized: true, idempotent: false, payment: { amount: 510000 } });
    expect(result.cardFinancing).toMatchObject({
      mode: 'issuer_keeps', baseAmount: 496000, financingBase: 496000, surchargeAmount: 14000,
      financingAmount: 92704.75, voucherTotal: 602704.75, receiptVoucher: 602704.76,
      voucherRoundingAdjustment: 0.01, authorizedByServer: true,
    });
    expect(result.payment.meta).toMatchObject({ quota: 560000, surcharge: 14000, discount: 64000,
      financingBase: 496000, surchargeAmount: 14000, voucherAmount: 602704.76 });
    expect(await state(m)).toEqual({ payments: 1, imputations: 8, covered: 8, journals: 1 });
    const imps = (await query('select capital::float,surcharge::float from dues_imputations where member_id=$1 order by due_on', [m])).rows;
    expect(imps.map(row => row.capital)).toEqual(Array(8).fill(70000));
    expect(imps.map(row => row.surcharge)).toEqual([0, 0, 0, 0, 0, 7000, 7000, 0]);
    expect(await lines(result.payment.id)).toEqual([
      { name: 'Tarjetas a cobrar', debit: 510000, credit: 0 },
      { name: 'Descuentos sobre cuotas', debit: 64000, credit: 0 },
      { name: 'Cuotas Sociales', debit: 0, credit: 574000 },
    ]);
  });

  it('modo club conserva descuento y contabiliza financiación por separado', async () => {
    const m = await fixture();
    const result = await collect(m, form({ paymentPlanId: 'club-12', voucherAmount: 602704.75,
      receiptParse: { amount: 602704.75, reference: 'FICTICIO-A' } }));
    expect(result.cardFinancing.mode).toBe('club_keeps');
    expect(await lines(result.payment.id)).toEqual([
      { name: 'Tarjetas a cobrar', debit: 602704.75, credit: 0 },
      { name: 'Descuentos sobre cuotas', debit: 64000, credit: 0 },
      { name: 'Cuotas Sociales', debit: 0, credit: 574000 },
      { name: 'Ingresos por financiación tarjetas', debit: 0, credit: 92704.75 },
    ]);
  });

  it('sin descuento conserva la base y el asiento previos', async () => {
    const m = await fixture();
    const result = await collect(m, form({ discount: 0, financingBase: 560000, voucherAmount: 666704.75,
      receiptParse: { amount: 666704.75, reference: 'FICTICIO-SIN-DESCUENTO' } }), { amount: 574000 });
    expect(result.cardFinancing).toMatchObject({ financingBase: 560000, financingAmount: 92704.75,
      voucherTotal: 666704.75, voucherRoundingAdjustment: 0 });
    expect(await lines(result.payment.id)).toEqual([
      { name: 'Tarjetas a cobrar', debit: 574000, credit: 0 },
      { name: 'Cuotas Sociales', debit: 0, credit: 574000 },
    ]);
  });

  it('porcentaje se aplica al capital neto, sin financiar la mora', async () => {
    const m = await fixture();
    const result = await collect(m, form({ paymentPlanId: 'percent-12', financingFixed: null,
      voucherAmount: 559600, receiptParse: { amount: 559600, reference: 'FICTICIO-PORCENTAJE' } }));
    expect(result.cardFinancing).toMatchObject({ financingBase: 496000, surchargeAmount: 14000,
      financingAmount: 49600, voucherTotal: 559600, percent: 10 });
  });

  it('descuento que supera capital reduce sólo el remanente de mora del cupón', async () => {
    const m = await fixture({ capital: 10000, surcharge: 2000 });
    const result = await collect(m, form({ quota: 10000, surcharge: 2000, discount: 11000,
      financingBase: 0, surchargeAmount: 1000, financingFixed: 0, voucherAmount: 1000,
      receiptParse: { amount: 1000, reference: 'FICTICIO-TOPE' } }), { amount: 1000 });
    expect(result.cardFinancing).toMatchObject({ financingBase: 0, surchargeAmount: 1000,
      financingAmount: 0, voucherTotal: 1000 });
    expect(result.payment.meta).toMatchObject({ quota: 10000, surcharge: 2000, discount: 11000 });
  });

  it.each([0.02, -0.02])('rechaza diferencia de %s, con rollback de pago, meses y asiento', async delta => {
    const m = await fixture();
    const amount = Math.round((602704.75 + delta) * 100) / 100;
    await expect(collect(m, form({ voucherAmount: amount, receiptParse: { amount, reference: 'FICTICIO-DIFERENCIA' } })))
      .rejects.toThrow(/cupón.*no coincide/i);
    expect(await state(m)).toEqual({ payments: 0, imputations: 0, covered: 0, journals: 0 });
  });

  it('acepta un centavo inferior y preserva comprobante sobre declarado calculado', async () => {
    const m = await fixture();
    const result = await collect(m, form({ voucherAmount: 602704.75,
      receiptParse: { amount: 602704.74, reference: 'FICTICIO-REDONDEO' } }));
    expect(result.payment.meta.voucherAmount).toBe(602704.74);
    expect(result.cardFinancing).toMatchObject({ receiptVoucher: 602704.74,
      voucherTotal: 602704.75, financingAmount: 92704.75, voucherRoundingAdjustment: -0.01 });
  });

  it.each([
    [{ financingBase: 560000 }, 'base financiable'],
    [{ quota: 496000 }, 'capital bruto'],
    [{ surcharge: 0 }, 'mora bruta'],
    [{ surchargeAmount: 0 }, 'mora neta'],
    [{ discount: 574001 }, 'superar'],
    [{ paymentPlanId: 'inactive' }, 'vigente'],
    [{ journalAccount: 'Caja General' }, 'cuenta contable'],
    [{ cardFinancing: { mode: 'club_keeps', financingAmount: 92704.75, voucherTotal: 602704.75 } }, 'modalidad'],
    [{ cardFinancing: { mode: 'issuer_keeps', financingAmount: 100, voucherTotal: 602704.75 } }, 'importes'],
  ])('rechaza payload falsificado %j sin acreditar', async (changes, message) => {
    const m = await fixture();
    await expect(collect(m, form(changes))).rejects.toThrow(new RegExp(message, 'i'));
    expect(await state(m)).toEqual({ payments: 0, imputations: 0, covered: 0, journals: 0 });
  });

  it('sesión, permisos y líneas contables arbitrarias siguen bloqueados', async () => {
    const m = await fixture();
    await expect(collect(m, form(), { actor: null })).rejects.toThrow(/logueado/i);
    await expect(collect(m, form(), { actor: BLOCKED })).rejects.toThrow(/permiso/i);
    await expect(collect(m, form(), { journal: { lines: [{ account: 'Caja General', type: 'debit', amount: 510000 }] } }))
      .rejects.toThrow(/líneas.*cliente/i);
    expect(await state(m)).toEqual({ payments: 0, imputations: 0, covered: 0, journals: 0 });
  });

  it('mismo reintento conserva cupón/asiento y descuento alterado falla', async () => {
    const m = await fixture();
    const first = await collect(m);
    const retry = await collect(m);
    expect(retry).toMatchObject({ idempotent: true, payment: first.payment, cardFinancing: first.cardFinancing });
    expect(retry.journal.entry.id).toBe(first.journal.entry.id);
    for (const patch of [{ discount: 63000 }, { financingBase: 497000 },
      { quota: 561000 }, { receiptParse: { amount: 602704.76, reference: 'FICTICIO-OTRO' } }]) {
      await expect(collect(m, form(patch))).rejects.toThrow(/idempotencia/i);
    }
    expect(await state(m)).toEqual({ payments: 1, imputations: 8, covered: 8, journals: 1 });
    expect((await query('select meta from member_payments where id=$1', [first.payment.id])).rows[0].meta)
      .toEqual(first.payment.meta);
  });

  it('un asiento anulado no se repone silenciosamente en un reintento', async () => {
    const m = await fixture();
    const first = await collect(m);
    await query('update journal_entries set voided_at=now() where source_id=$1', [first.payment.id]);
    await expect(collect(m)).rejects.toThrow(/no tiene asiento contable original/i);
    expect(await state(m)).toEqual({ payments: 1, imputations: 8, covered: 8, journals: 1 });
  });

  it('mixto usa capital y mora netos en tramos y genera un solo asiento', async () => {
    const m = await fixture();
    // cobroPeriods envía base/mora netas agregadas, sin plan ni cupón global:
    // cada tramo POS conserva su plan y comprobante propios.
    const result = await collect(m, form({ method: 'mixto', paymentPlanId: null,
      financingFixed: null, voucherAmount: null, receiptParse: null, cardFinancing: null,
      paymentSplits: [
      { method: 'efectivo', amount: 100000, capitalAmount: 100000, surchargeAmount: 0 },
      { method: 'tarjeta', amount: 410000, capitalAmount: 396000, surchargeAmount: 14000,
        paymentPlanId: 'issuer-12', financingFixed: 92704.75, voucherAmount: 502704.76,
        receiptParse: { amount: 502704.76, reference: 'FICTICIO-MIXTO' } },
    ] }));
    expect(result.payment.meta.paymentSplits[1]).toMatchObject({ amount: 410000, voucherAmount: '502704.76',
      cardFinancing: { financingBase: 396000, surchargeAmount: 14000, financingAmount: 92704.75,
        voucherTotal: 502704.75, receiptVoucher: 502704.76, voucherRoundingAdjustment: 0.01 } });
    expect(await lines(result.payment.id)).toEqual([
      { name: 'Caja General', debit: 100000, credit: 0 },
      { name: 'Tarjetas a cobrar', debit: 410000, credit: 0 },
      { name: 'Descuentos sobre cuotas', debit: 64000, credit: 0 },
      { name: 'Cuotas Sociales', debit: 0, credit: 574000 },
    ]);
  });

  it('mixto armado por la caja: el fijo cargado en el tramo POS llega a la autorización', async () => {
    const m = await fixture();
    // Los tramos salen de validatePaymentSplits, como los manda la caja (el fijo como texto
    // del input). Antes el tramo perdía financingFixed y el servidor cotizaba sin financiación.
    const { splits } = validatePaymentSplits([
      { method: 'efectivo', amount: 100000, capitalAmount: 100000, surchargeAmount: 0 },
      { method: 'tarjeta', amount: 410000, capitalAmount: 396000, surchargeAmount: 14000,
        paymentPlanId: 'issuer-12', financingFixed: '92704.75', voucherAmount: 502704.75,
        receiptName: 'FICTICIO-MIXTO-CAJA',
        receiptParse: { source: 'manual', amount: 502704.75, reference: 'FICTICIO-MIXTO-CAJA' } },
    ], 510000, { plans: PLANS_FOR_DESK, capital: 496000, surcharge: 14000 });
    const result = await collect(m, form({ method: 'mixto', paymentPlanId: null,
      financingFixed: null, voucherAmount: null, receiptParse: null, cardFinancing: null,
      paymentSplits: splits }));
    expect(result.payment.meta.paymentSplits[1].cardFinancing).toMatchObject({
      financingBase: 396000, surchargeAmount: 14000, financingAmount: 92704.75, voucherTotal: 502704.75,
    });
  });

  it('social y tenis con descuento y crédito conserva una operación y dos ingresos por concepto', async () => {
    const m = await fixture({ capital: 70000, surcharge: 7000, tennis: 12000 });
    const result = await collect(m, form({ quota: 82000, surcharge: 7000, socialAmount: 77000, tennisAmount: 12000,
      creditApplied: 20000, discount: 5000, financingBase: 57000, surchargeAmount: 7000,
      financingFixed: 1000, voucherAmount: 65000, receiptParse: { amount: 65000, reference: 'FICTICIO-COMBINADO' } }), { amount: 64000 });
    expect(result.cardFinancing).toMatchObject({ financingBase: 57000, surchargeAmount: 7000, voucherTotal: 65000 });
    expect(await lines(result.payment.id)).toEqual([
      { name: 'Tarjetas a cobrar', debit: 64000, credit: 0 },
      { name: 'Descuentos sobre cuotas', debit: 5000, credit: 0 },
      { name: 'Cuotas Sociales', debit: 0, credit: 77000 },
      { name: 'Cuotas Sociales Cobradas por Adelantado', debit: 20000, credit: 0 },
      { name: 'Abonos de Tenis', debit: 0, credit: 12000 },
    ]);
    expect(await state(m)).toEqual({ payments: 1, imputations: 8, covered: 8, journals: 1 });
  });
});
