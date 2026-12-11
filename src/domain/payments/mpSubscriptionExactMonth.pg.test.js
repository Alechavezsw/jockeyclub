/** SQL nuevo + liquidador, imputador FIFO, cobertura y triggers reales.
 * PostgreSQL descartable, exclusivamente socios y pagos ficticios. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path) => readFileSync(join(root, path), 'utf8');
let ctx;
const query = (text, params) => ctx.pool.query(text, params);

beforeAll(async () => {
  ctx = await startEmbeddedPostgres({ label: 'jockey-subscription-month', poolMax: 4,
    clusterOptions: { initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='], onLog: () => {} } });
  await query(read('src/domain/payments/fixtures/mpCombinedAtomicSchema.sql'));
  await query(`
    alter table public.mp_intents add preapproval_id text;
    alter table public.members add payment_method text;
    alter table public.members add full_name text default 'Socio ficticio';
    alter table public.fee_ledger_lines add description text, add source text;
    create table public.messages(id uuid primary key default gen_random_uuid(),sender_name text,sender_key text,
      recipient_key text,subject text,body text,is_read boolean,meta jsonb);
    create or replace function public.club_today() returns date language sql stable as $$select '2027-01-10'::date$$;
    insert into public.fiscal_periods(starts_on,ends_on) values ('2027-01-01','2027-12-31');
    create table app_private.reinstatement_cases(id uuid,member_id uuid);
    create table public.member_dues_frozen_agreements(id uuid,status text);
    create table public.member_dues_frozen_periods(member_id uuid,due_on date,agreement_id uuid);
    create function public.member_is_dues_exempt(m public.members) returns boolean language sql stable as $$select public.member_id_is_dues_exempt(m.id)$$;
    create function public.member_is_amet_dues(m public.members) returns boolean language sql stable as $$select coalesce((m.meta->>'testAMET')::boolean,false)$$;
    create function public.mp_is_tennis_fee(text) returns boolean language sql immutable as $$select coalesce($1,'') ~* 'tenis'$$;
    create function public.cobro_due_is_frozen(uuid,date) returns boolean language sql stable as $$select false$$;
    create function app_private.reinstatement_remaining(uuid) returns numeric language sql stable as $$select 0::numeric$$;
    create function app_private.reinstatement_period_financed(uuid,date) returns boolean language sql stable as $$select false$$;
    create function app_private.reinstatement_unresolved_hold(uuid) returns boolean language sql stable as $$select false$$;
    create function app_private.social_recovery_tracked(jsonb) returns boolean language sql immutable as $$select false$$;
    create function app_private.social_month_payment_evidence(public.members,date) returns boolean language sql stable as $$select false$$;
    create function app_private.social_recovery_approved_conflict(jsonb,text,jsonb,uuid) returns boolean language sql stable as $$select false$$;
    create function public.cobro_apply_social_advance(uuid,uuid,numeric,jsonb,date) returns numeric language sql as $$select $3$$;
    create function public.cobro_next_due_after_advance(uuid,date) returns date language sql stable as $$select $2$$;
  `);
  // Sólo se simplifican circuitos ajenos a esta prueba (financiación/recupero).
  // El FIFO, pago, asiento, cobertura y proyecciones se ejecutan íntegros.
  const tariff = read('supabase/migrations/20261209221500_cobro_credito_canonico_tarifa_conjunta.sql');
  await query(tariff.slice(tariff.indexOf('create or replace function app_private.caja_social_fee'), tariff.indexOf('create or replace function app_private.caja_current_social_tariff')));
  const operational = read('supabase/migrations/20261123120000_inactive_members_operational_split.sql');
  await query(operational.slice(operational.indexOf('create or replace function public.member_calendar_date'), operational.indexOf('create or replace function public.member_is_reactivatable')));
  await query(read('src/domain/payments/fixtures/mpProductionTriggers.sql'));
  await query('create trigger keep_balance before update on public.members for each row execute function public.keep_member_dues_balance()');
  await query(read('src/domain/payments/fixtures/mpSubscriptionStanding.sql'));
  await query(read('src/domain/payments/fixtures/mpSubscriptionProduction.sql'));
  await query('create trigger post_payment after insert on public.member_payments for each row execute function public.member_payment_posts_dues()');
  await query(read('supabase/migrations/20261211133000_mp_subscription_exact_month.sql'));
  await query(read('supabase/migrations/20261211133100_mp_subscription_silent_reconciliation.sql'));
  await query('create trigger trg_mp_intent_ops_payment_notice after update of applied_at on public.mp_intents for each row execute function public.mp_intent_notify_ops_payment()');
}, 180000);
afterAll(async () => { await stopEmbeddedPostgres(ctx); }, 180000);

let sequence = 0;
async function member({ balance = 70000, capital = 70000, open = capital, due = '2026-12-10', paidAt = '2026-12-11T13:00:00Z',
  month = '2026-12', ledgerPending = open, ledgerCollected = 0, meta = {}, obligation = true, adhesionStatus = 'authorized',
  childMeta = {}, parentMember = null } = {}) {
  sequence += 1;
  const number = `SYNTH-${sequence}`;
  const memberId = crypto.randomUUID(); const adhesionId = crypto.randomUUID(); const intentId = crypto.randomUUID();
  await query('insert into public.members(id,member_number,outstanding_balance,next_due_date,meta) values($1,$2,$3,$4,$5)',
    [memberId, number, balance, due, JSON.stringify(meta)]);
  await query("insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope) values($1,$2,'opening',$3,'cuota_social')", [memberId, balance, `opening-${number}`]);
  if (obligation) await query('insert into public.member_dues_periods values($1,$2,$3,$4,$4)', [memberId, due, capital, open]);
  if (obligation) await query("insert into public.fee_ledger_lines(id,member_number,line_date,type_label,amount,pending,collected,source) values($1,$2,$3,'Cuota (SOCIO FAMILIAR)',$4,$5,$6,'synthetic')", [number, number, `${month}-01`, capital, ledgerPending, ledgerCollected]);
  await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,preapproval_id) values($1,$2,$3,'subscription',$4,70000,'ARS',$5)", [adhesionId, parentMember || memberId, number, adhesionStatus, `pre-${number}`]);
  const payload = { from_subscription: adhesionId, authorized_payment_id: `invoice-${number}`, channel: 'subscription',
    chargeScope: 'cuota_social', periodDueOn: `${month}-10`, providerDebitAt: `${month}-10`, providerPaidAt: paidAt, ...childMeta };
  await query("insert into public.mp_intents(id,member_id,member_number,kind,status,amount,currency,preapproval_id,concept,meta) values($1,$2,$3,'dues','pending',70000,'ARS',$4,'Cuota social',$5)", [intentId, memberId, number, `pre-${number}`, JSON.stringify(payload)]);
  return { memberId, adhesionId, intentId, number, provider: `pay-${number}` };
}

async function approve(x, { notifications = false, provider = x.provider, amount = 70000 } = {}) {
  return (await query("select public.apply_mp_subscription_charge($1,$2,'approved',$3,$4) result", [x.intentId, provider, amount, notifications])).rows[0].result;
}
async function snapshot(x) {
  return (await query(`select jsonb_build_object(
    'balance',(select outstanding_balance from public.members where id=$1),
    'nextDue',(select next_due_date from public.members where id=$1),
    'lastPaymentDate',(select meta->>'lastPaymentDate' from public.members where id=$1),
    'periods',(select coalesce(jsonb_agg(jsonb_build_object('due',due_on,'open',capital_open) order by due_on),'[]') from public.member_dues_periods where member_id=$1),
    'auxPending',(select coalesce(sum(pending),0) from public.fee_ledger_lines where member_number=$3),
    'auxCollected',(select coalesce(sum(collected),0) from public.fee_ledger_lines where member_number=$3),
    'payments',(select count(*) from public.member_payments where member_id=$1),
    'imputations',(select count(*) from public.dues_imputations where member_id=$1),
    'journals',(select count(*) from public.journal_entries where source_id=$2),
    'audits',(select count(*) from public.audit_logs where entity_id=$2),
    'messages',(select count(*) from public.messages where meta->>'mp_intent_id'=$2::text),
    'status',(select status from public.mp_intents where id=$2),
    'applied',(select applied_at is not null from public.mp_intents where id=$2),
    'meta',(select meta from public.mp_intents where id=$2)
  ) result`, [x.memberId, x.intentId, x.number])).rows[0].result;
}

describe('débito mensual exacto con PostgreSQL y cuerpos reales', () => {
  it('sólo service_role puede invocar el liquidador', async () => {
    const r = (await query(`select has_function_privilege('anon','public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean)','execute') anon,
      has_function_privilege('authenticated','public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean)','execute') member,
      has_function_privilege('service_role','public.apply_mp_subscription_charge(uuid,text,text,numeric,boolean)','execute') service`)).rows[0];
    expect(r).toEqual({ anon: false, member: false, service: true });
  });

  it('diciembre exacto 70k: cierra ambos libros, un asiento balanceado y un recibo', async () => {
    const x = await member();
    const results = await Promise.all([approve(x), approve(x)]);
    expect(results.filter((r) => r.applied)).toHaveLength(1);
    expect(await snapshot(x)).toMatchObject({ balance: 0, nextDue: '2027-01-10', lastPaymentDate: '2026-12-11',
      auxPending: 0, auxCollected: 70000, payments: 1, imputations: 1, journals: 1, messages: 0, applied: true,
      periods: [{ due: '2026-12-10', open: 0 }], meta: { suppressPaymentNotifications: true } });
    const lines = (await query('select sum(l.debit)::float debit,sum(l.credit)::float credit from public.journal_lines l join public.journal_entries e on e.id=l.journal_entry_id where e.source_id=$1', [x.intentId])).rows[0];
    expect(lines).toEqual({ debit: 70000, credit: 70000 });
    expect((await query('select surcharge::float from public.dues_imputations where member_id=$1', [x.memberId])).rows[0].surcharge).toBe(0);
  });

  it('el cobro tardío de enero imputa diciembre y registra la fecha real en recibo/asiento', async () => {
    const x = await member({ paidAt: '2027-01-03T01:00:00-03:00' });
    expect(await approve(x)).toMatchObject({ applied: true, periodDueOn: '2026-12-10' });
    const r = (await query("select to_char(p.paid_at,'YYYY-MM-DD') paid,p.period_label, to_char(e.entry_date,'YYYY-MM-DD') journal,p.meta from public.member_payments p join public.journal_entries e on e.id=p.journal_entry_id where p.member_id=$1", [x.memberId])).rows[0];
    expect(r).toMatchObject({ paid: '2027-01-03', period_label: '12/2026', journal: '2027-01-03', meta: { periodDueOns: ['2026-12-10'] } });
    expect((await snapshot(x)).nextDue).toBe('2027-01-10');
  });

  it('respeta el día 18 AMET del período registrado', async () => {
    const x = await member({ due: '2026-12-18', meta: { testAMET: true } });
    expect(await approve(x)).toMatchObject({ applied: true, periodDueOn: '2026-12-18' });
    expect((await snapshot(x)).nextDue).toBe('2027-01-18');
  });

  it.each([
    ['diciembre ya pagado', { balance: 0, open: 0, ledgerCollected: 70000 }, 'period_already_covered'],
    ['parcial previo', { balance: 40000, open: 40000, ledgerCollected: 30000 }, 'period_partial_or_amount_changed'],
    ['saldo cero sin obligación', { balance: 0, obligation: false }, 'missing_or_ambiguous_monthly_obligation'],
    ['saldo desconciliado', { balance: 1 }, 'balance_requires_reconciliation'],
    ['auxiliar parcialmente cobrado', { ledgerPending: 40000, ledgerCollected: 30000 }, 'auxiliary_partial_or_unreconciled'],
    ['adhesión cancelada', { adhesionStatus: 'cancelled' }, 'subscription_not_authorized'],
    ['sin fecha real', { childMeta: { providerPaidAt: null } }, 'missing_or_invalid_provider_dates'],
    ['fecha imposible', { childMeta: { providerPaidAt: '2026-02-30T10:00:00Z' } }, 'missing_or_invalid_provider_dates'],
    ['factura cambió de mes', { childMeta: { providerDebitAt: '2026-11-10' } }, 'invoice_period_changed'],
    ['socio exento', { meta: { syntheticDuesExempt: true } }, 'member_dues_exempt'],
    ['baja efectiva aunque status diga active', { meta: { pendingBaja: false, bajaFecha: '2026-12-01' } }, 'member_not_operational'],
    ['integrante sin titularidad', { meta: { familyPrincipalNumber: 'OTRO-TITULAR' } }, 'member_not_billing_holder'],
  ])('%s queda approved en revisión sin alterar libros', async (_label, args, reason) => {
    const x = await member(args);
    const before = await snapshot(x);
    expect(await approve(x)).toMatchObject({ applied: false, reconciliationPending: true, reason });
    expect(await approve(x)).toMatchObject({ applied: false, reconciliationPending: true, reason });
    const after = await snapshot(x);
    expect(after).toMatchObject({ balance: before.balance, periods: before.periods, auxPending: before.auxPending,
      auxCollected: before.auxCollected, payments: 0, imputations: 0, journals: 0, audits: 1, status: 'approved', applied: false,
      meta: { reconciliationState: 'pending', providerPaymentId: x.provider, providerPaidAmount: 70000 } });
  });

  it('diciembre cubierto y noviembre abierto: no desplaza dinero por FIFO', async () => {
    const x = await member({ open: 0, balance: 70000, ledgerCollected: 70000 });
    await query("insert into public.member_dues_periods values($1,'2026-11-10',70000,70000,70000)", [x.memberId]);
    expect(await approve(x)).toMatchObject({ reconciliationPending: true, reason: 'period_already_covered' });
    expect(await snapshot(x)).toMatchObject({ balance: 70000, payments: 0, periods: [{ due: '2026-11-10', open: 70000 }, { due: '2026-12-10', open: 0 }] });
  });

  it('diciembre abierto con atrasos: conserva todos los meses para revisión explícita', async () => {
    const x = await member({ balance: 140000 });
    await query("insert into public.member_dues_periods values($1,'2026-11-10',70000,70000,70000)", [x.memberId]);
    expect(await approve(x)).toMatchObject({ reconciliationPending: true, reason: 'other_open_periods' });
    expect(await snapshot(x)).toMatchObject({ balance: 140000, payments: 0, journals: 0, auxPending: 70000 });
  });

  it('un provider_payment_id legado no se transfiere ni se acredita dos veces', async () => {
    const x = await member();
    await query('update public.mp_intents set provider_payment_id=$2 where id=$1', [x.adhesionId, x.provider]);
    expect(await approve(x)).toMatchObject({ reconciliationPending: true, reason: 'provider_payment_already_linked' });
    expect(await snapshot(x)).toMatchObject({ payments: 0, journals: 0, balance: 70000, meta: { providerOwnershipConflict: x.adhesionId } });
  });

  it('dos facturas concurrentes con el mismo pago acreditan una sola vez', async () => {
    const x = await member(); const y = await member();
    const responses = await Promise.all([approve(x), approve(y, { provider: x.provider })]);
    expect(responses.filter((r) => r.applied)).toHaveLength(1);
    expect(responses.filter((r) => r.reconciliationPending)).toHaveLength(1);
    const states = await Promise.all([snapshot(x), snapshot(y)]);
    expect(states.reduce((sum, row) => sum + row.payments, 0)).toBe(1);
    expect(states.reduce((sum, row) => sum + row.balance, 0)).toBe(70000);
  });

  it('no reemplaza la identidad de un aprobado que ya espera conciliación', async () => {
    const x = await member({ balance: 0, open: 0, ledgerCollected: 70000 });
    await approve(x);
    await expect(approve(x, { provider: 'otro-pago-aprobado' })).rejects.toThrow(/no puede reemplazar/);
    expect((await snapshot(x)).meta.providerPaymentId).toBe(x.provider);
  });

  it('el período fiscal cerrado retiene el dinero sin crear un asiento', async () => {
    const x = await member({ paidAt: '2027-01-03T12:00:00Z' });
    try {
      await query("update public.fiscal_periods set is_closed=true where starts_on='2027-01-01'");
      expect(await approve(x)).toMatchObject({ reconciliationPending: true, reason: 'payment_fiscal_period_unavailable' });
      expect(await snapshot(x)).toMatchObject({ payments: 0, journals: 0, balance: 70000, auxPending: 70000 });
    } finally {
      await query("update public.fiscal_periods set is_closed=false where starts_on='2027-01-01'");
    }
  });

  it('la ruta genérica no puede saltarse las guardas del hijo recurrente', async () => {
    const x = await member();
    await expect(query("select public.apply_mp_approved_payment($1,$2,'approved',70000)", [x.intentId, x.provider])).rejects.toThrow(/conciliación mensual/);
    expect(await snapshot(x)).toMatchObject({ payments: 0, journals: 0, balance: 70000, status: 'pending' });
  });

  it('una baja programada futura permite el débito y la vía normal conserva el aviso', async () => {
    const x = await member({ meta: { pendingBaja: true, bajaFecha: '2027-02-01' } });
    expect(await approve(x, { notifications: true })).toMatchObject({ applied: true });
    expect(await snapshot(x)).toMatchObject({ payments: 1, messages: 1 });
    expect(await approve(x, { notifications: true })).toMatchObject({ already: true });
    expect((await snapshot(x)).messages).toBe(1);
  });

  it('un flag en metadata sin el contexto validado no apaga el trigger de avisos', async () => {
    const x = await member({ childMeta: { suppressPaymentNotifications: true, subscriptionSettlementVersion: '1',
      subscriptionNotificationPolicy: { source: 'service_reconciliation' } } });
    // Sólo fixture sintético: se prueba el disparador, no se simula dinero real.
    await query('update public.mp_intents set applied_at=now() where id=$1', [x.intentId]);
    expect((await snapshot(x)).messages).toBe(1);
  });

  it('el parámetro true reemplaza un flag de supresión heredado antes de aplicar', async () => {
    const x = await member({ childMeta: { suppressPaymentNotifications: true, subscriptionSettlementVersion: '1',
      subscriptionNotificationPolicy: { source: 'service_reconciliation' } } });
    expect(await approve(x, { notifications: true })).toMatchObject({ applied: true });
    expect(await snapshot(x)).toMatchObject({ messages: 1, meta: { suppressPaymentNotifications: false } });
  });

  it('si una guarda contable falla revierte todo y retiene el aprobado para conciliación', async () => {
    const x = await member({ meta: { lastPaymentDate: 'fecha corrupta' } });
    expect(await approve(x)).toMatchObject({ applied: false, reconciliationPending: true, reason: 'monthly_settlement_guard' });
    expect(await snapshot(x)).toMatchObject({ payments: 0, journals: 0, imputations: 0, balance: 70000,
      auxPending: 70000, auxCollected: 0, periods: [{ due: '2026-12-10', open: 70000 }] });
  });
});
