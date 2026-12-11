// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const frozenAgreementSql = read('../../../supabase/migrations/20261126120000_frozen_historical_dues_agreement.sql');
const correctionsSql = read('../../../supabase/migrations/20261211160000_atomic_dues_corrections.sql');
const promotionSql = read('../../../supabase/migrations/20261211160200_atomic_fee_period_promotion.sql');
// Estas regresiones ejecutan el motor vigente que comparte Caja con la vista
// previa de correcciones. El fixture de esta suite no monta el editor completo.
const quoteEngineSql = [
  'app_private.caja_social_period_quote_values',
  'app_private.caja_social_period_quote',
  'app_private.caja_period_surcharge_values',
  'public.cobro_period_surcharge_open',
].map(name => {
  const start = correctionsSql.indexOf(`create or replace function ${name}(`);
  if (start < 0) throw new Error(`Falta el motor de cotización ${name}`);
  return correctionsSql.slice(start, correctionsSql.indexOf('$$;', start) + 3);
}).join('\n');
const canonicalPathStart = promotionSql.indexOf('create or replace function app_private.caja_use_canonical_path(');
if (canonicalPathStart < 0) throw new Error('Falta la selección del circuito canónico de Caja');
const canonicalPathSql = promotionSql.slice(canonicalPathStart, promotionSql.indexOf('$$;', canonicalPathStart) + 3);
let cluster; let client; let seq = 0;
const query = (sql, params) => client.query(sql, params);
const plan = (id = 'one', mode = 'issuer_keeps') => ({ id, label: id, installments: id === 'one' ? 1 : 12,
  financingMode: mode, active: true, allowOperatorOverride: true });

async function member({ capital = 70000, tennis = 0, credit = 0, balance = capital + tennis, due = '2026-11-10',
  pending = capital, late = pending, noPeriods = false, noLedger = false, meta = {} } = {}) {
  const id = `11111111-1111-4111-8111-${String(++seq).padStart(12, '0')}`;
  const number = `CAJA-TEST-${seq}`;
  await query("insert into members(id,member_number,outstanding_balance,next_due_date,meta) values($1,$2,$3,$4,$5)",
    [id, number, balance, due, { creditBalance: credit, ...meta }]);
  await query("insert into member_dues_entries(member_id,amount,kind,source) values($1,$2,'opening',$3)", [id, balance, `opening:${id}`]);
  if (!noPeriods) await query('insert into member_dues_periods values($1,$2,$3,$4,$5)', [id, due, capital + tennis, pending + tennis, late]);
  if (!noLedger) {
    await query("insert into fee_ledger_lines(id,member_number,line_date,type_label,amount,pending,collected) values($1,$2,$3,'Cuota (SOCIO FAMILIAR)',$4,$5,$6)",
      [`social:${id}`, number, `${due.slice(0, 7)}-01`, capital, pending, capital - pending]);
    if (tennis) await query("insert into fee_ledger_lines(id,member_number,line_date,type_label,amount,pending) values($1,$2,$3,'Cuota (ABONO TENIS)',$4,$4)",
      [`tennis:${id}`, number, `${due.slice(0, 7)}-01`, tennis]);
  }
  return id;
}

function form({ credit = 10000, discount = 5000, tennis = 0, capital = 70000, surcharge = 7000,
  scheduleCapital = capital, due = '2026-11-10', method = 'mixto', pos = true, fixed = 0, mode = 'one' } = {}) {
  const quota = capital + tennis; const amount = quota + surcharge - credit - discount;
  const base = Math.max(0, quota - credit - discount); const netSurcharge = amount - base;
  const value = { method, paidAt: '2026-12-09', quota, surcharge, creditApplied: credit, discount,
    discountDetail: discount ? 'Bonificación autorizada de prueba' : null,
    chargeScope: tennis ? 'all' : 'social', socialAmount: tennis ? capital + surcharge : null, tennisAmount: tennis || null,
    dueOns: [due], tennisPeriodDueOns: tennis ? [due] : [], schedule: [{ dueOn: due, capital: scheduleCapital, lateBase: surcharge > 0 ? scheduleCapital : 0 }],
    financingBase: base, surchargeAmount: netSurcharge, receiptNumber: `TEST-${seq}` };
  if (method === 'mixto') {
    const cash = Math.min(20000, base);
    value.paymentSplits = [{ method: 'efectivo', amount: cash, capitalAmount: cash, surchargeAmount: 0 },
      { method: pos ? 'tarjeta' : 'transferencia', amount: amount - cash, capitalAmount: base - cash,
        surchargeAmount: netSurcharge, ...(pos ? { paymentPlanId: mode, financingFixed: fixed, voucherAmount: amount - cash + fixed } : { bankId: 'macro' }),
        receiptParse: { source: 'manual', reference: `TEST-${seq}`, amount: amount - cash + fixed } }];
  } else if (method === 'tarjeta') {
    Object.assign(value, { paymentPlanId: mode, financingFixed: fixed, voucherAmount: amount + fixed,
      receiptParse: { source: 'manual', reference: `TEST-${seq}`, amount: amount + fixed } });
  }
  return value;
}

const amountOf = f => f.quota + f.surcharge - f.creditApplied - f.discount;
async function collect(id, f, { key = `cobro:${id}:${++seq}`, pos = f.method === 'tarjeta' || f.paymentSplits?.some(s => s.method === 'tarjeta') } = {}) {
  const sql = pos ? 'select registrar_cobro_pos($1,$2,$3,$4,null) r' : 'select registrar_cobro($1,$2,$3,$4) r';
  return (await query(sql, [id, amountOf(f), f, key])).rows[0].r;
}
async function state(id) {
  return (await query(`select jsonb_build_object(
    'payments',(select count(*) from member_payments where member_id=$1),
    'journals',(select count(*) from journal_entries e join member_payments p on p.id=e.source_id where p.member_id=$1 and e.source_module='cuotas'),
    'balance',(select outstanding_balance from members where id=$1),
    'credit',(select (meta->>'creditBalance')::numeric from members where id=$1),
    'open',(select coalesce(sum(capital_open),0) from member_dues_periods where member_id=$1),
    'capital',(select coalesce(sum(capital),0) from dues_imputations where member_id=$1 and voided_at is null),
    'surcharge',(select coalesce(sum(surcharge),0) from dues_imputations where member_id=$1 and voided_at is null)) s`, [id])).rows[0].s;
}
async function journal(paymentId, module = 'cuotas') {
  const { rows } = await query(`select a.name,l.debit::float8 debit,l.credit::float8 credit from journal_lines l
    join journal_entries e on e.id=l.journal_entry_id join chart_of_accounts a on a.id=l.account_id
    where e.source_id=$1 and e.source_module=$2 order by l.line_order`, [paymentId, module]);
  expect(rows.reduce((n, l) => n + l.debit - l.credit, 0)).toBeCloseTo(0, 2);
  return rows;
}

describe('Caja: crédito persistido, tarifa vigente y operación única con funciones reales', () => {
  beforeAll(async () => {
    cluster = await startEmbeddedPostgres({ label: 'caja-credit-tariff', clusterOptions: {
      initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='],
    } });
    client = await cluster.pool.connect();
    await query(read('../payments/fixtures/mpCombinedAtomicSchema.sql'));
    await query(`create schema auth;
      create function auth.uid() returns uuid language sql stable as $$select 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid$$;
      create function public.has_capability(text) returns boolean language sql stable as $$select coalesce(current_setting('fixture.allowed',true),'true')<>'false'$$;
      create function public.user_has_role(text) returns boolean language sql stable as $$select coalesce(current_setting('fixture.allowed',true),'true')<>'false'$$;
      create or replace function public.club_today() returns date language sql stable as $$select date '2026-12-09'$$;
      create function public.member_is_dues_exempt(public.members) returns boolean language sql stable as $$select false$$;
      create function app_private.reinstatement_remaining(uuid) returns numeric language sql stable as $$select 0::numeric$$;
      create function app_private.social_recovery_tracked(jsonb) returns boolean language sql stable as $$select false$$;
      create function app_private.social_recovery_period_blocked(jsonb,date) returns boolean language sql stable as $$select false$$;
      create function app_private.assert_reinstatement_collection(uuid,jsonb) returns void language plpgsql as $$begin return;end$$;
      create function app_private.gate_social_periods(public.members) returns table(due_on date,capital numeric) language sql stable as $$select null::date,0::numeric where false$$;
      create function app_private.acreditacion_mp_del_recibo(public.member_payments) returns uuid language sql stable as $$select null::uuid$$;
      create table app_private.reinstatement_cases(id uuid,member_id uuid);
      create table app_private.reinstatement_allocations(payment_id uuid,installment_id uuid);
      create table public.inactive_reinstatement_periods(member_id uuid,period text);
      create table public.dues_period_adjustments(member_id uuid,due_on date,action text,capital numeric,voided_at timestamptz,applied_payment_ids uuid[] default '{}');
      create table app_private.caja_detalle_imputado(payment_id uuid primary key,auxiliares jsonb,periodos jsonb);
      create table public.app_settings(key text primary key,value jsonb);
      insert into public.app_settings values('member_tiers','[{"id":"socio_familiar","monthlyDues":70000,"isActive":true}]');
      alter table public.journal_entries add reference text,add created_by uuid,add posted_by uuid;
      alter table public.audit_logs add actor_id uuid;
      alter table public.members add tier text default 'socio_familiar';
      alter table public.dues_imputations add created_at timestamptz default now();
      alter table public.fee_ledger_lines add description text,add source text,add date_label text,add member_name text,add dni text;
      create unique index fixture_journal_by_payment on public.journal_entries(source_module,source_id) where voided_at is null;
      create unique index fixture_payment_key on public.member_payments((meta->>'idempotencyKey'));
      insert into public.chart_of_accounts(code,name) values ('1.1.01','Caja General'),('1.1.02','Banco Macro'),
        ('1.1.09','Tarjetas a cobrar'),('4.1.07','Abonos de Tenis'),('4.1.08','Ingresos por financiación tarjetas');
      create function public.member_social_month_fully_covered(uuid,text) returns boolean language sql stable as $$select false$$;
      create function public.payment_plans_catalog() returns jsonb language sql stable as $$select '${JSON.stringify([plan(), plan('issuer'), plan('club', 'club_keeps')])}'::jsonb$$;
    `);
    // Esquema oficial del convenio; se excluyen las políticas y la carga puntual
    // de la migración. Todos los socios de esta suite son fixtures locales.
    await query(frozenAgreementSql.slice(
      frozenAgreementSql.indexOf('create table if not exists public.member_dues_frozen_agreements'),
      frozenAgreementSql.indexOf('alter table public.member_dues_frozen_agreements enable row level security'),
    ));
    await query(read('./fixtures/cajaCreditTariffProductionFunctions.sql'));
    await query(`create trigger fixture_member_balance before update on members for each row execute function keep_member_dues_balance();
      create trigger fixture_payment_posts after insert on member_payments for each row execute function member_payment_posts_dues()`);
  }, 60000);
  afterAll(async () => { client?.release(); if (cluster) await stopEmbeddedPostgres(cluster); });

  it('reproduce ambos defectos de producción antes del parche, sin dejar un pago parcial', async () => {
    const id = await member({ credit: 10000 });
    await expect(collect(id, form())).rejects.toThrow('cuota enviada no coincide');
    expect(await state(id)).toMatchObject({ balance: 70000, credit: 10000, payments: 0, journals: 0 });
    const old = await member({ capital: 60000, tennis: 12000 });
    await expect(collect(old, form({ credit: 0, discount: 0, tennis: 12000 }))).rejects.toThrow('saldo seleccionado de cuota_social cambió');
    expect(await state(old)).toMatchObject({ balance: 72000, payments: 0, journals: 0 });
    await query(read('../../../supabase/migrations/20261209221500_cobro_credito_canonico_tarifa_conjunta.sql'));
    await query(read('../../../supabase/migrations/20261210123000_excluir_saldo_historico_de_caja.sql'));
    await query(quoteEngineSql);
    await query(canonicalPathSql);
  });


  it.each([false,true])('cobra tres cuotas por 224000 sin imputar los 259000 sin mes (apertura previa=%s)', async hasOpening => {
    const id = await member({balance:469000,due:'2026-10-10',noPeriods:!hasOpening});
    const number=(await query('select member_number from members where id=$1',[id])).rows[0].member_number;
    for (const due of ['2026-11-10','2026-12-10']) {
      if (hasOpening) await query('insert into member_dues_periods values($1,$2,70000,70000,70000)',[id,due]);
      await query("insert into fee_ledger_lines(id,member_number,line_date,type_label,amount,pending,collected) values($1,$2,$3,'Cuota (SOCIO FAMILIAR)',70000,70000,0)",[due+':'+id,number,due.slice(0,7)+'-01']);
    }
    await query("insert into fee_ledger_lines(id,member_number,type_label,amount,pending,collected,source) values($1,$2,'Ajuste administrativo',259000,259000,0,'connect_admin_reconciliation_20261123')",['history:'+id,number]);
    if (hasOpening) await query("insert into member_dues_periods values($1,'1900-01-10',259000,259000,0)",[id]);
    const f=form({credit:0,discount:0,capital:210000,surcharge:14000,method:'efectivo',due:'2026-10-10'});
    f.dueOns=['2026-10-10','2026-11-10','2026-12-10'];
    f.schedule=f.dueOns.map(dueOn=>({dueOn,capital:70000,lateBase:70000}));
    f.nextDueDate='2027-01-10';
    const result=await collect(id,f);
    expect(result.imputations.map(i=>[i.dueOn,i.capital,i.surcharge])).toEqual([
      ['2026-10-10',70000,7000],['2026-11-10',70000,7000],['2026-12-10',70000,0]]);
    expect(await state(id)).toMatchObject({balance:259000,capital:210000,surcharge:14000,payments:1});
    const {rows}=await query("select pending::float8 pending from fee_ledger_lines where id=$1",['history:'+id]);
    expect(rows[0].pending).toBe(259000);
    const opening=(await query("select capital_open::float8 open from member_dues_periods where member_id=$1 and due_on='1900-01-10'",[id])).rows;
    expect(opening).toEqual(hasOpening?[{open:259000}]:[]);
  });

  it('cobra ocho períodos congelados por 574000 sin recargo ni duplicación y conserva abril saldado', async () => {
    // El contrato del acuerdo se prueba con identidades sintéticas. No decide
    // qué meses corresponden a una ficha real ni modifica datos de producción.
    await query('begin');
    let id;
    try {
      await query(`create or replace function public.club_today() returns date language sql stable
        as $$select date '2026-12-11'$$;
        create function public.current_role() returns text language sql stable
        as $$select 'accountant'::text$$;`);
      // Autorización, vista y guardas oficiales, sin ejecutar la carga de socios
      // ni los parches dinámicos incluidos al final de la migración.
      await query(frozenAgreementSql.slice(
        frozenAgreementSql.indexOf('create or replace function public.can_manage_frozen_dues_agreement'),
        frozenAgreementSql.indexOf('create or replace function public.revoke_frozen_dues_agreement'),
      ));
      const periods = [
        ['2026-05-10', 70000], ['2026-06-10', 70000], ['2026-07-10', 70000],
        ['2026-08-10', 70000], ['2026-09-10', 70000], ['2026-10-10', 77000],
        ['2026-11-10', 77000], ['2026-12-10', 70000],
      ];
      const total = periods.reduce((sum, [, capital]) => sum + capital, 0);
      expect(total).toBe(574000);
      id = await member({ balance: total, due: periods[0][0], noPeriods: true, noLedger: true,
        meta: { duesCoveredThrough: '2026-04' } });
      const number = (await query('select member_number from members where id=$1', [id])).rows[0].member_number;
      for (const [due, capital] of periods) {
        // Base de mora positiva: la ausencia de recargo debe provenir del
        // convenio activo, no de borrar la base o de usar un medio exento.
        await query('insert into member_dues_periods values($1,$2,$3,$3,$3)', [id, due, capital]);
        await query(`insert into fee_ledger_lines(id,member_number,line_date,type_label,amount,pending,collected,source)
          values($1,$2,$3,'Cuota (SOCIO FAMILIAR)',$4,$4,0,'documented_agreement_fixture')`,
        [`frozen:${id}:${due}`, number, due, capital]);
      }
      const authorized = periods.map(([dueOn, capital]) => ({ dueOn, capital }));
      const agreementId = (await query('select authorize_frozen_dues_agreement($1,$2,$3) id',
        [id, JSON.stringify(authorized), 'Acuerdo final de prueba local, sin actualización ni recargo'])).rows[0].id;
      expect(agreementId).toBeTruthy();
      expect(await state(id)).toMatchObject({ balance: total, open: total, payments: 0, capital: 0, surcharge: 0 });
      expect((await query("select member_social_month_fully_covered($1,'2026-04') covered", [id])).rows[0].covered).toBe(true);
      const quotes = (await query(`select app_private.caja_social_period_quote(member_id,due_on) quote,
        cobro_period_surcharge_open(member_id,due_on,late_base,capital_open,club_today())::float8 surcharge
        from member_dues_periods where member_id=$1 order by due_on`, [id])).rows;
      expect(quotes).toHaveLength(8);
      expect(quotes.map(row => row.quote.capital)).toEqual(periods.map(([, capital]) => capital));
      expect(quotes.every(row => row.quote.repriced === false && row.surcharge === 0)).toBe(true);

      const f = {
        method: 'efectivo', paidAt: '2026-12-11', chargeScope: 'social',
        dueOns: periods.map(([due]) => due),
        schedule: periods.map(([dueOn, capital]) => ({ dueOn, capital, lateBase: 0, surcharge: 0, frozenHistorical: true })),
        quota: total, surcharge: 0, creditApplied: 0, discount: 0,
        nextDueDate: '2027-01-10', receiptNumber: `TEST-FROZEN-${seq}`,
      };
      await query('savepoint paid_april_charge');
      await expect(collect(id, { ...f, dueOns: ['2026-04-10'], quota: 70000,
        schedule: [{ dueOn: '2026-04-10', capital: 70000, lateBase: 0 }] }))
        .rejects.toThrow(/ya está pago|ya está cubierta/);
      await query('rollback to savepoint paid_april_charge');
      await query('release savepoint paid_april_charge');
      await query('savepoint invalid_frozen_charge');
      await expect(collect(id, { ...f, surcharge: 21000 })).rejects.toThrow(/no admite recargo|capital autorizado/);
      await query('rollback to savepoint invalid_frozen_charge');
      await query('release savepoint invalid_frozen_charge');
      expect(await state(id)).toMatchObject({ balance: total, open: total, payments: 0 });

      const key = `cobro:${id}:frozen-eight-periods`;
      const result = await collect(id, f, { key });
      expect(result).toMatchObject({ idempotent: false, outstandingBalance: 0,
        payment: { amount: total, paid_at: '2026-12-11', meta: { quota: total, surcharge: 0 } } });
      expect(result.imputations.map(row => [row.dueOn, row.capital, row.surcharge, row.capitalOpen])).toEqual(
        periods.map(([due, capital]) => [due, capital, 0, 0]),
      );
      expect(result.imputations).toHaveLength(8);
      expect(result.imputations.map(row => row.dueOn)).not.toContain('2026-04-10');
      expect((await query(`select count(*)::int count from dues_imputations
        where member_id=$1 and due_on=date '2026-04-10'`, [id])).rows[0].count).toBe(0);
      expect(await state(id)).toMatchObject({ balance: 0, open: 0, capital: total, surcharge: 0, payments: 1, credit: 0 });
      const auxiliary = (await query(`select line_date::text due,amount::float8 amount,
        collected::float8 collected,pending::float8 pending from fee_ledger_lines
        where member_number=$1 order by line_date`, [number])).rows;
      expect(auxiliary).toEqual(periods.map(([due, capital]) => ({ due, amount: capital, collected: capital, pending: 0 })));
      expect((await query('select sum(amount)::float8 balance from member_dues_entries where member_id=$1', [id])).rows[0].balance).toBe(0);
      expect((await query(`select count(*)::int count from member_dues_periods
        where member_id=$1 and due_on<=date '1900-01-10'`, [id])).rows[0].count).toBe(0);
      expect((await query(`select original_amount::float8 original,remaining_amount::float8 remaining,paid_amount::float8 paid
        from member_dues_frozen_agreement_balances where id=$1`, [agreementId])).rows[0])
        .toEqual({ original: total, remaining: 0, paid: total });

      const replay = await collect(id, f, { key });
      expect(replay).toMatchObject({ idempotent: true, outstandingBalance: 0, payment: { id: result.payment.id } });
      expect(replay.imputations).toEqual(result.imputations);
      expect(await state(id)).toMatchObject({ balance: 0, open: 0, capital: total, surcharge: 0, payments: 1 });
    } finally {
      await query('rollback');
    }
    expect((await query('select count(*)::int count from members where id=$1', [id])).rows[0].count).toBe(0);
  });

  it.each([{ method: 'mixto', pos: true }, { method: 'tarjeta', pos: true }, { method: 'mixto', pos: false }, { method: 'efectivo', pos: false }])(
    'aplica crédito y descuento una vez con $method POS=$pos', async ({ method, pos }) => {
      const id = await member({ credit: 10000 });
      const result = await collect(id, form({ method, pos }));
      expect(await state(id)).toMatchObject({ balance: 0, open: 0, credit: 0, capital: 70000, surcharge: 7000, payments: 1, journals: 1 });
      expect(result.financialState).toMatchObject({ creditBalance: 0, unpaidCapital: 0, duesOpenPeriods: [] });
      expect(result.journal.entry.id).toBeTruthy();
      expect(result.payment.meta.creditConsumption).toMatchObject({ explicitBefore: 10000, explicitApplied: 10000, explicitAfter: 0, negativeApplied: 0 });
      const lines = await journal(result.payment.id);
      expect(lines).toContainEqual({ name: 'Cuotas Sociales', debit: 0, credit: 77000 });
      expect(lines).toContainEqual({ name: 'Cuotas Sociales Cobradas por Adelantado', debit: 10000, credit: 0 });
      expect(lines).toContainEqual({ name: 'Descuentos sobre cuotas', debit: 5000, credit: 0 });
    },
  );

  it.each(['issuer', 'club'])('conserva financiación y una sola operación en modo %s', async mode => {
    const id = await member({ credit: 10000 });
    const result = await collect(id, form({ method: 'tarjeta', fixed: 1200, mode }));
    expect(result.payment.meta.cardFinancing.financingAmount).toBe(1200);
    expect(result.payment.meta.cardFinancing.receiptVoucher).toBe(63200);
    const lines = await journal(result.payment.id);
    expect(lines.find(l => l.name === 'Tarjetas a cobrar').debit).toBe(mode === 'club' ? 63200 : 62000);
    expect(lines.filter(l => l.name === 'Ingresos por financiación tarjetas')).toHaveLength(mode === 'club' ? 1 : 0);
  });

  it('registra el mixto parcial de 332000 con financiación aparte y conserva diciembre pendiente por 36000', async () => {
    // Todo ocurre en el PostgreSQL descartable. El rollback también restaura los
    // catálogos y la fecha del fixture para los demás casos de esta suite.
    await query('begin');
    try {
      await query(`create or replace function public.club_today() returns date language sql stable
        as $$select date '2026-12-10'$$;
        update app_settings set value=value||'[{"id":"socio_individual","monthlyDues":40000,"isActive":true}]'::jsonb
          where key='member_tiers';
        create or replace function public.payment_plans_catalog() returns jsonb language sql stable
          as $$select value from public.app_settings where key='paymentPlans'$$;`);
      await query('insert into app_settings(key,value) values($1,$2)', ['paymentPlans', JSON.stringify([
        { ...plan('mastercard-6'), cardBrand: 'Mastercard', installments: 6 },
      ])]);
      const id = await member({ capital: 324000, balance: 389600, due: '2026-03-10', noPeriods: true, noLedger: true });
      await query("update members set tier='socio_individual' where id=$1", [id]);
      const number = (await query('select member_number from members where id=$1', [id])).rows[0].member_number;
      const periods = [
        ['2026-03-10', 30000, 0], ['2026-04-10', 30000, 0],
        ['2026-05-10', 36000, 0], ['2026-06-10', 36000, 0],
        ['2026-07-10', 36000, 0], ['2026-08-10', 36000, 0],
        ['2026-10-10', 40000, 40000], ['2026-11-10', 40000, 40000], ['2026-12-10', 40000, 40000],
      ];
      for (const [due, capital, late] of periods) {
        await query('insert into member_dues_periods values($1,$2,$3,$3,$4)', [id, due, capital, late]);
        await query(`insert into fee_ledger_lines(id,member_number,line_date,type_label,amount,pending,collected,source)
          values($1,$2,$3,'Cuota (SOCIO INDIVIDUAL)',$4,$4,0,$5)`,
        [`social:${id}:${due}`, number, due, capital, capital < 40000 ? 'lila-reconciled-fixture' : 'liquidation']);
      }
      await query(`insert into fee_ledger_lines(id,member_number,type_label,amount,pending,collected,source)
        values($1,$2,'Ajuste administrativo sin mes',65600,65600,0,'connect_admin_reconciliation_20261123')`,
      [`history:${id}`, number]);
      const quoted = (await query(`select app_private.caja_social_period_quote(member_id,due_on) q
        from member_dues_periods where member_id=$1 order by due_on`, [id])).rows.map(row => row.q);
      expect(quoted.map(row => row.capital)).toEqual(Array(9).fill(40000));
      expect(quoted.map(row => row.repriced)).toEqual([true, true, true, true, true, true, false, false, false]);

      const f = {
        method: 'mixto', paidAt: '2026-12-09', paidAtReason: 'Pago recibido el día anterior; registro administrativo',
        chargeScope: 'social', dueOns: periods.map(([due]) => due),
        // Payload real de cobroPeriods: conserva el libro histórico; el servidor
        // reconstruye la tarifa vigente y no cobra mora del mes aún no vencido.
        schedule: periods.map(([dueOn, capital, lateBase]) => ({
          dueOn, capital, lateBase: dueOn === '2026-12-10' ? 0 : lateBase,
        })),
        quota: 324000, surcharge: 8000, creditApplied: 0, discount: 0,
        financingBase: 324000, surchargeAmount: 8000, receiptNumber: `TEST-PARCIAL-${seq}`,
        paymentSplits: [
          { method: 'efectivo', amount: 32000, capitalAmount: 32000, surchargeAmount: 0 },
          { method: 'tarjeta', amount: 300000, capitalAmount: 292000, surchargeAmount: 8000,
            paymentPlanId: 'mastercard-6', financingFixed: 54750, voucherAmount: 354750,
            receiptParse: { source: 'manual', reference: 'FIXTURE-POS-PARCIAL', amount: 354750 } },
        ],
      };
      const key = `cobro:${id}:parcial-mixto`;
      const result = await collect(id, f, { key });
      expect(result).toMatchObject({ authorized: true, idempotent: false,
        payment: { amount: 332000, paid_at: '2026-12-09', meta: {
          quota: 324000, surcharge: 8000, creditApplied: 0, paidAtReason: f.paidAtReason,
        } },
      });
      expect(Number(result.payment.meta.discount || 0)).toBe(0);
      expect(result.imputations.map(row => [row.dueOn, row.capital, row.surcharge])).toEqual(
        periods.map(([due], index) => [due, index === 8 ? 4000 : 40000, index === 6 || index === 7 ? 4000 : 0]),
      );
      expect(result.payment.meta.paymentSplits[1]).toMatchObject({
        amount: 300000, capitalAmount: 292000, surchargeAmount: 8000,
        cardFinancing: { mode: 'issuer_keeps', installments: 6, financingBase: 292000,
          surchargeAmount: 8000, financingAmount: 54750, receiptVoucher: 354750 },
      });
      expect(Number(result.payment.meta.paymentSplits[1].voucherAmount)).toBe(354750);
      expect(result.financialState).toMatchObject({ unpaidCapital: 36000,
        duesOpenPeriods: [{ dueOn: '2026-12-10', capital: 40000, capitalOpen: 36000, lateBase: 36000 }],
      });
      expect(result.financialState.duesTariffRemainders).toEqual([expect.objectContaining({
        dueOn: '2026-12-10', capitalOpen: 36000, historicalCapitalOpen: 36000,
      })]);
      expect(await state(id)).toMatchObject({ balance: 101600, credit: 0, open: 36000,
        capital: 324000, surcharge: 8000, payments: 1, journals: 1 });
      expect(Number((await query('select pending from fee_ledger_lines where id=$1', [`history:${id}`])).rows[0].pending)).toBe(65600);
      expect(result.journal.entry.entry_date).toBe('2026-12-09');
      expect(await journal(result.payment.id)).toEqual([
        { name: 'Caja General', debit: 32000, credit: 0 },
        { name: 'Tarjetas a cobrar', debit: 300000, credit: 0 },
        { name: 'Cuotas Sociales', debit: 0, credit: 332000 },
      ]);
      const replay = await collect(id, f, { key });
      expect(replay).toMatchObject({ idempotent: true, payment: { id: result.payment.id },
        journal: { entry: { id: result.journal.entry.id } } });
      expect(await state(id)).toMatchObject({ open: 36000, payments: 1, journals: 1 });
    } finally {
      await query('rollback');
    }
  });

  it('paga social a tarifa vigente y tenis en un recibo, cancelando sólo el capital histórico del libro', async () => {
    const id = await member({ capital: 60000, tennis: 12000 });
    const result = await collect(id, form({ credit: 0, discount: 0, tennis: 12000 }));
    expect(await state(id)).toMatchObject({ balance: 0, open: 0, capital: 70000, surcharge: 7000, payments: 1, journals: 1 });
    const social = result.financialState.feeLedgerLines.find(l => l.type_label.includes('SOCIO'));
    expect(social).toMatchObject({ amount: 60000, collected: 60000, pending: 0 });
    const lines = await journal(result.payment.id);
    expect(lines).toContainEqual({ name: 'Cuotas Sociales', debit: 0, credit: 77000 });
    expect(lines).toContainEqual({ name: 'Abonos de Tenis', debit: 0, credit: 12000 });
  });

  it('combina revalorización, crédito y descuento sin asientos o saldos ficticios', async () => {
    const id = await member({ capital: 60000, tennis: 12000, credit: 10000 });
    const result = await collect(id, form({ tennis: 12000 }));
    expect(result.payment.amount).toBe(74000);
    expect(await state(id)).toMatchObject({ balance: 0, credit: 0, open: 0, payments: 1, journals: 1 });
    await journal(result.payment.id);
  });

  it('social parcial50 de histórico60→70 deja20 exigible y10 histórico, luego cierra sin recrear un mes', async () => {
    const id = await member({ capital: 60000 });
    const first = await collect(id, form({ credit: 0, discount: 0, capital: 50000, scheduleCapital: 70000, surcharge: 0, method: 'efectivo' }));
    expect(first.financialState.duesTariffRemainders).toEqual([expect.objectContaining({ capitalOpen: 20000, historicalCapitalOpen: 10000, periodCapitalOpen: 20000, sourcePaymentId: first.payment.id })]);
    expect(first.outstandingBalance).toBe(10000);
    const secondForm = form({ credit: 0, discount: 0, capital: 20000, scheduleCapital: 20000, surcharge: 2000, method: 'efectivo' });
    const second = await collect(id, secondForm);
    expect(second.outstandingBalance).toBe(0);
    expect(second.financialState.duesTariffRemainders).toEqual([]);
    expect(await state(id)).toMatchObject({ capital: 70000, open: 0, balance: 0 });
    await expect(collect(id, secondForm)).rejects.toThrow(/pago|cubierta|cerrado/);
  });

  it('prueba remanente social20 + tenis12 = período32 aun cobrando sólo50 social', async () => {
    const id = await member({ capital: 60000, tennis: 12000 });
    const result = await collect(id, form({ credit: 0, discount: 0, capital: 50000, scheduleCapital: 70000, surcharge: 0, method: 'efectivo' }));
    expect(result.financialState.duesTariffRemainders).toEqual([expect.objectContaining({ capitalOpen: 20000, historicalCapitalOpen: 10000, periodCapitalOpen: 32000, tennisCapitalOpen: 12000 })]);
    expect(result.imputations[0].capitalOpen).toBe(32000);
    const second = await collect(id, form({ credit: 0, discount: 0, capital: 20000, scheduleCapital: 20000, surcharge: 2000, tennis: 12000 }));
    expect(second.financialState.duesTariffRemainders).toEqual([]);
    expect(second.outstandingBalance).toBe(0);
  });

  it('con libro0 conserva el remanente exigible y sólo cancela el auxiliar original', async () => {
    const id = await member({ capital: 60000 });
    const first = await collect(id, form({ credit: 0, discount: 0, capital: 65000, scheduleCapital: 70000, surcharge: 0, method: 'efectivo' }));
    expect(first.outstandingBalance).toBe(0);
    expect(first.financialState.duesTariffRemainders[0]).toMatchObject({ capitalOpen: 5000, historicalCapitalOpen: 0 });
    const second = await collect(id, form({ credit: 0, discount: 0, capital: 5000, surcharge: 500, method: 'efectivo' }));
    expect(second.outstandingBalance).toBe(0);
    expect(second.financialState.duesOpenPeriods).toEqual([]);
  });

  it.each([5000, 12000])('conserva resto social20 al cobrar después sólo tenis por %i', async tennisAmount => {
    const id = await member({ capital: 60000, tennis: 12000 });
    await collect(id, form({ credit: 0, discount: 0, capital: 50000, scheduleCapital: 70000, surcharge: 0, method: 'efectivo' }));
    const tennis = await collect(id, { ...form({ credit: 0, discount: 0, capital: 0, tennis: tennisAmount,
      surcharge: 0, method: 'efectivo' }), chargeScope: 'abono_tenis', socialAmount: 0, schedule: [] });
    expect(tennis.financialState.duesTariffRemainders).toEqual([expect.objectContaining({ capitalOpen: 20000,
      historicalCapitalOpen: 10000, periodCapitalOpen: 32000 - tennisAmount, tennisCapitalOpen: 12000 - tennisAmount,
      sourcePaymentId: tennis.payment.id })]);
    expect(tennis.imputations[0]).toMatchObject({ capital: 0, surcharge: 0, capitalOpen: 32000 - tennisAmount });
    expect((await query("select member_social_month_fully_covered($1,'2026-11') covered", [id])).rows[0].covered).toBe(false);
    const final = await collect(id, form({ credit: 0, discount: 0, capital: 20000, surcharge: 2000, method: 'efectivo' }));
    expect(final.financialState.duesTariffRemainders).toEqual([]);
    expect(final.outstandingBalance).toBe(12000 - tennisAmount);
    expect(await state(id)).toMatchObject({ capital: 70000, open: 12000 - tennisAmount, balance: 12000 - tennisAmount });
  });

  it.each([5000, 12000])('pagar primero tenis por%i no impide cobrar social íntegro a tarifa70', async tennisAmount => {
    const id = await member({ capital: 60000, tennis: 12000 });
    await collect(id, { ...form({ credit: 0, discount: 0, capital: 0, tennis: tennisAmount,
      surcharge: 0, method: 'efectivo' }), chargeScope: 'abono_tenis', socialAmount: 0, schedule: [] });
    await expect(collect(id, form({ credit: 0, discount: 0, capital: 82000, surcharge: 0, method: 'efectivo' })))
      .rejects.toThrow(/tenis pedido|tenis ya está regularizado/);
    const result = await collect(id, form({ credit: 0, discount: 0, capital: 70000, surcharge: 7000, method: 'efectivo' }));
    expect(result.payment.meta.quota).toBe(70000);
    expect(result.outstandingBalance).toBe(12000 - tennisAmount);
    expect(result.financialState.feeLedgerLines.find(l => l.type_label.includes('SOCIO'))).toMatchObject({ amount: 60000, pending: 0, collected: 60000 });
    expect(await state(id)).toMatchObject({ capital: 70000, open: 12000 - tennisAmount, balance: 12000 - tennisAmount });
  });

  it('no revaloriza una cuota ya parcial y respeta su capital histórico restante', async () => {
    const id = await member({ capital: 60000, pending: 30000, balance: 42000, tennis: 12000 });
    const result = await collect(id, form({ credit: 0, discount: 0, capital: 30000, surcharge: 3000, tennis: 12000 }));
    expect(result.payment.meta.quota).toBe(42000);
    expect(result.outstandingBalance).toBe(0);
  });

  it.each([{ method: 'efectivo', due: '2026-12-10' }, { method: 'debito', due: '2026-11-10' }])(
    'no anticipa mora abierta para $method en $due', async ({ method, due }) => {
      const id = await member({ capital: 60000, due });
      const result = await collect(id, { ...form({ credit: 0, discount: 0, capital: 50000, scheduleCapital: 70000,
        surcharge: 0, method, due }), bankId: 'macro' });
      expect(result.imputations[0]).toMatchObject({ capitalOpen: 20000, surchargeOpen: 0 });
      if (due === '2026-12-10') {
        expect(Number((await query("select cobro_period_surcharge_open($1,$2,20000,20000,'2026-12-11') v", [id, due])).rows[0].v)).toBe(2000);
      }
    },
  );

  it.each([{ balance: -100000, credit: 0, applied: 70000, external: 0, left: -30000 },
    { balance: -30000, credit: 0, applied: 30000, external: 40000, left: 0 },
    { balance: 0, credit: 100000, applied: 70000, external: 0, left: 0 }])(
    'consume crédito sólo en un anticipo válido completo sin fabricar ingreso externo ($external)', async ({ balance, credit, applied, external, left }) => {
      const id = await member({ capital: 0, balance, credit, noPeriods: true, noLedger: true });
      const result = await collect(id, form({ credit: applied, discount: 0, capital: 70000, surcharge: 0, due: '2027-01-10', method: 'efectivo' }));
      expect(result.payment.amount).toBe(external);
      expect(result.outstandingBalance).toBe(left);
      expect(result.financialState.creditBalance).toBe(credit ? 30000 : 0);
      expect(result.imputations[0]).toMatchObject({ capital: 70000, capitalOpen: 0 });
      const lines = await journal(result.payment.id);
      expect(lines.filter(l => l.name === 'Caja General').reduce((s, l) => s + l.debit, 0)).toBe(external);
      expect(lines).toContainEqual({ name: 'Cuotas Sociales Cobradas por Adelantado', debit: applied, credit: 0 });
    },
  );

  it('reintenta con snapshot y rechaza cambiar descuento/crédito con la misma clave', async () => {
    const id = await member({ credit: 12000 }); const f = form(); const key = `cobro:${id}:replay`;
    const first = await collect(id, f, { key }); const replay = await collect(id, f, { key });
    expect(replay.payment.id).toBe(first.payment.id);
    expect(replay.journal.entry.id).toBe(first.journal.entry.id);
    expect(replay.idempotent).toBe(true);
    await expect(collect(id, { ...f, creditApplied: 11000, discount: 4000 }, { key })).rejects.toThrow('reintento cambió');
    expect(await state(id)).toMatchObject({ credit: 2000, payments: 1, journals: 1 });
  });

  it('rechaza atómicamente crédito inventado, monto negativo y cupón inválido', async () => {
    const missing = await member({ balance: 60000, credit: 0 });
    await expect(collect(missing, form())).rejects.toThrow('saldo a favor');
    const id = await member({ credit: 10000 });
    await expect(collect(id, form({ credit: -1 }))).rejects.toThrow('saldo a favor');
    const invalid = form(); invalid.paymentSplits[1].voucherAmount += 2;
    await expect(collect(id, invalid)).rejects.toThrow();
    expect(await state(id)).toMatchObject({ balance: 70000, credit: 10000, payments: 0, journals: 0, open: 70000 });
  });

  it('no aplica el crédito a un anticipo adicional que no fue seleccionado', async () => {
    const id = await member({ capital: 0, balance: -150000, noPeriods: true, noLedger: true });
    const f = form({ credit: 140000, discount: 0, capital: 140000, surcharge: 0, due: '2027-01-10', method: 'efectivo' });
    f.schedule = [{ dueOn: '2027-01-10', capital: 70000, lateBase: 0 },
      { dueOn: '2027-02-10', capital: 70000, lateBase: 0 }];
    await expect(collect(id, f)).rejects.toThrow('meses futuros completos');
    expect(await state(id)).toMatchObject({ balance: -150000, open: 0, payments: 0, journals: 0 });
  });

  it('no pierde la guarda de permisos ni la de mes regularizado', async () => {
    const id = await member({ credit: 10000 });
    await query("select set_config('fixture.allowed','false',false)");
    await expect(collect(id, form())).rejects.toThrow('Sin permiso');
    await query("select set_config('fixture.allowed','true',false)");
    const cleared = await member({ capital: 60000, credit: 10000, meta: { feeLedgerAdminReconcile: [{ period: '2026-11', amount: 60000, status: 'regularizado' }] } });
    await expect(collect(cleared, form())).rejects.toThrow(/cubierta|cero|pago/);
    expect(await state(cleared)).toMatchObject({ payments: 0, journals: 0 });
  });

  it('anula exactamente el crédito y el histórico, preserva crédito posterior y devuelve reverso único', async () => {
    const id = await member({ capital: 60000, tennis: 12000, credit: 10000 });
    const result = await collect(id, form({ tennis: 12000 }));
    await query("update members set meta=jsonb_set(meta,'{creditBalance}','3000') where id=$1", [id]);
    const response = (await query("select solicitar_anulacion_cobros(array[$1::uuid],'Anulación autorizada de prueba') r", [result.payment.id])).rows[0].r;
    expect(await state(id)).toMatchObject({ balance: 72000, credit: 13000, open: 72000, capital: 0 });
    expect(response.operations[result.payment.id].financialState.creditBalance).toBe(13000);
    expect(response.operations[result.payment.id].journal.entry.source_module).toBe('anulacion_cuotas');
    const inverse = await journal(result.payment.id, 'anulacion_cuotas');
    expect(inverse).toContainEqual({ name: 'Cuotas Sociales Cobradas por Adelantado', debit: 0, credit: 10000 });
    await expect(query("select revert_dues_payment($1,'Anulación repetida de prueba')", [result.payment.id])).rejects.toThrow('ya está anulado');
  });

  it('anular un anticipo de crédito0efectivo repone el saldo original y quita sólo su período', async () => {
    const id = await member({ capital: 0, balance: -100000, noPeriods: true, noLedger: true });
    const result = await collect(id, form({ credit: 70000, discount: 0, capital: 70000, surcharge: 0, due: '2027-01-10', method: 'efectivo' }));
    await query("select revert_dues_payment($1,'Anulación autorizada de prueba')", [result.payment.id]);
    expect(await state(id)).toMatchObject({ balance: -100000, open: 0, capital: 0 });
    expect((await query('select count(*)::int n from member_dues_periods where member_id=$1', [id])).rows[0].n).toBe(0);
    await journal(result.payment.id, 'anulacion_cuotas');
  });
});
