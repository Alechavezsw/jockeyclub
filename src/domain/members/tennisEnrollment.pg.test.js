// @vitest-environment node
/** La migración real corre en PostgreSQL descartable, con RLS y roles de portal. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startEmbeddedPostgres, stopEmbeddedPostgres } from '../../test/embeddedPostgresHarness.js';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = name => read(`../../../supabase/migrations/${name}.sql`);
const enrollmentSql = migration('20261211150318_tenis_portal_y_altas');
const enrollmentChargeSql = migration('20261211154149_tenis_alta_marca_cargo_inicial');
const readPermissionsSql = migration('20261211155853_tenis_lectura_permisos_existentes');
const admin = { id: randomUUID(), role: 'superadmin' };
const reader = { id: randomUUID(), role: 'accountant' };
const cashier = { id: randomUUID(), role: 'cashier' };
const tariff = [{ id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, isActive: true }];
let db;
let sequence = 0;
const query = (sql, values) => db.pool.query(sql, values);

async function asActor(actor, callback, role = 'authenticated') {
  if (actor?.id) {
    await query('insert into public.profiles(id,role) values($1,$2) on conflict(id) do nothing',
      [actor.id, actor.role || 'member']);
    if (actor.additionalRoles?.length) await query(`insert into public.profile_roles(profile_id,role_key)
      select $1,unnest($2::text[]) on conflict(profile_id,role_key) do nothing`, [actor.id, actor.additionalRoles]);
  }
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local role ${role === 'anon' ? 'anon' : 'authenticated'}`);
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [actor?.id || '']);
    const result = await callback(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

const enroll = (member, { actor = admin, key = `tennis-test:${randomUUID()}` } = {}) =>
  asActor(actor, async client => (await client.query('select public.enroll_tennis_member($1,$2) as result',
    [member.id, key])).rows[0].result);
const ledger = (member, actor = { id: member.profile_id }) =>
  asActor(actor, async client => (await client.query('select * from public.list_member_fee_ledger_lines($1)',
    [member.member_number])).rows);
const tennisAccounts = (actor = reader) => asActor(actor,
  async client => (await client.query('select * from public.list_tennis_member_accounts()')).rows);

async function member({ social = 40000, socialPending = social, credit = 0, tennis = null,
  withPeriod = true, due = '2026-12-10', status = 'active', tier = 'socio_individual', meta = {}, disciplines = [] } = {}) {
  const id = randomUUID();
  const number = `TENIS-TEST-${++sequence}`;
  const owner = randomUUID();
  await query(`insert into public.members(id,profile_id,member_number,full_name,document_number,tier,status,
      next_due_date,overdue_since,meta,disciplines,card_number,credential_token)
    values($1,$2,$3,'Socio de prueba','90000000',$4,$5,'2027-01-10','2026-11-10',$6,$7,'private-card','private-token')`,
  [id, owner, number, tier, status, { cuotaCategories: ['SOCIO INDIVIDUAL'], creditBalance: credit, ...meta }, disciplines]);
  if (socialPending) await query(`insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values($1,$2,'opening',$3,'cuota_social')`, [id, socialPending, `social:${id}`]);
  if (credit) await query(`insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
    values($1,$2,'opening',$3,'cuota_social')`, [id, -credit, `credit:${id}`]);
  if (social) await query(`insert into public.fee_ledger_lines(id,account_id,member_number,line_date,type_label,amount,collected,pending)
    values($1,'fca-social',$2,'2026-12-01','Cuota (SOCIO INDIVIDUAL)',$3,$4,$5)`,
  [`social:${id}`, number, social, social - socialPending, socialPending]);
  if (tennis) {
    await query(`insert into public.fee_ledger_lines(id,account_id,member_number,line_date,type_label,amount,collected,pending)
      values($1,'fca-abono_tenis',$2,'2026-12-01','Cuota (ABONO TENIS)',12000,$3,$4)`,
    [`tennis:${id}`, number, 12000 - tennis.pending, tennis.pending]);
    if (tennis.pending) await query(`insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values($1,$2,'opening',$3,'abono_tenis')`, [id, tennis.pending, `tennis:${id}`]);
  }
  if (withPeriod) await query(`insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base)
    values($1,$2,$3,$4,$5)`, [id, due, social + (tennis ? 12000 : 0), socialPending + (tennis?.pending || 0), socialPending]);
  await query('update public.members set updated_at=now() where id=$1', [id]);
  return (await query('select * from public.members where id=$1', [id])).rows[0];
}

async function state(id) {
  return (await query(`select jsonb_build_object(
    'member',(select to_jsonb(m) from public.members m where m.id=$1),
    'entries',(select coalesce(jsonb_agg(to_jsonb(e) order by e.source),'[]'::jsonb) from public.member_dues_entries e where e.member_id=$1),
    'periods',(select coalesce(jsonb_agg(to_jsonb(p) order by p.due_on),'[]'::jsonb) from public.member_dues_periods p where p.member_id=$1),
    'lines',(select coalesce(jsonb_agg(to_jsonb(l) order by l.id),'[]'::jsonb) from public.fee_ledger_lines l
      where l.member_number=(select member_number from public.members where id=$1)),
    'audits',(select count(*) from public.audit_logs where entity_id=$1),
    'payments',(select count(*) from public.member_payments where member_id=$1)
  ) as result`, [id])).rows[0].result;
}

beforeAll(async () => {
  db = await startEmbeddedPostgres({ label: 'tennis-enrollment', poolMax: 4, clusterOptions: {
    initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-c', 'unix_socket_directories='],
  } });
  await query(read('../payments/fixtures/mpCombinedAtomicSchema.sql'));
  await query(`
    alter table public.members add profile_id uuid, add full_name text, add document_number text,
      add tier text default 'socio_individual', add disciplines text[] default '{}',
      add card_number text, add credential_token text;
    alter table public.fee_ledger_lines add member_name text default '', add dni text default '',
      add date_label text default '', add description text default '', add source text default 'manual';
    alter table public.audit_logs add actor_id uuid, add created_at timestamptz default now();
    create table public.app_settings(key text primary key,value jsonb not null);
    create table public.fee_period_closures(id text primary key,year integer not null,month integer not null,
      status text not null,pack jsonb,unique(year,month));
    create table public.fee_ledger_accounts(id text primary key,name text,balance numeric default 0,
      is_active boolean default true,updated_at timestamptz default now());
    insert into public.fee_ledger_accounts(id,name) values('fca-social','Social'),('fca-abono_tenis','Abonos de tenis');
    alter table public.fee_ledger_lines add constraint test_fee_account_fk foreign key(account_id)
      references public.fee_ledger_accounts(id);
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create or replace function public.club_today() returns date language sql stable as $$ select date '2026-12-11' $$;
    grant usage on schema auth to authenticated;
  `);
  await query(read('./fixtures/tennisPermissionFunctions.sql'));
  await query(`
    alter table public.fee_ledger_lines enable row level security;
    create policy staff_ledger on public.fee_ledger_lines for select to authenticated
      using(public.has_accounting_access() or public.has_admin_access()
        or public.user_has_role('admin_employee') or public.user_has_role('pool_operator'));
    create policy liquidator_ledger on public.fee_ledger_lines for all to authenticated
      using(public.has_capability('dues.liquidate')) with check(public.has_capability('dues.liquidate'));
    grant select on public.fee_ledger_lines to authenticated;
    alter table public.members enable row level security;
    create policy own_member on public.members for select to authenticated
      using(profile_id=auth.uid() or public.has_staff_access());
    grant select on public.members to authenticated;
  `);
  await query('insert into public.app_settings(key,value) values($1,$2)', ['member_tiers', JSON.stringify(tariff)]);
  const operational = migration('20261123120000_inactive_members_operational_split');
  await query(operational.slice(operational.indexOf('create or replace function public.member_calendar_date'),
    operational.indexOf('create or replace function public.member_is_reactivatable')));
  const tennisHelper = migration('20261117120000_exempt_members_pay_tennis_abono');
  await query(tennisHelper.slice(tennisHelper.indexOf('create or replace function public.member_has_tennis_abono'),
    tennisHelper.indexOf('create or replace function public.member_delta_is_add_on_only')));
  const mp = migration('20261205144000_mp_combined_atomic_apply');
  await query(mp.slice(mp.indexOf('create or replace function public.mp_is_tennis_fee'),
    mp.indexOf('create or replace function public.mp_tennis_checkout_quote')));
  await query(read('../payments/fixtures/mpProductionTriggers.sql'));
  await query(`create trigger test_member_balance before insert or update on public.members
    for each row execute function public.keep_member_dues_balance()`);
  await query(enrollmentSql);
  await query(enrollmentChargeSql);
  await query(readPermissionsSql);
}, 120000);
afterAll(async () => { if (db) await stopEmbeddedPostgres(db); }, 60000);

describe('Portal: lectura autorizada del auxiliar de cuotas', () => {
  it('el socio ve su detalle vigente y los ceros pagados aunque la tabla siga reservada al personal', async () => {
    const own = await member({ socialPending: 0, tennis: { pending: 12000 } });
    const hidden = await asActor({ id: own.profile_id }, client => client.query('select * from public.fee_ledger_lines'));
    expect(hidden.rows).toEqual([]);
    const lines = await ledger(own);
    expect(lines.map(line => [line.type_label, Number(line.pending)])).toEqual([
      ['Cuota (SOCIO INDIVIDUAL)', 0], ['Cuota (ABONO TENIS)', 12000],
    ]);
    expect(lines.every(line => line.member_number === own.member_number)).toBe(true);
  });

  it('no amplía acceso a otro socio o familiar y permite consultar a Contaduría', async () => {
    const principal = await member();
    const dependent = await member({ meta: { familyPrincipalNumber: principal.member_number } });
    await expect(ledger(dependent, { id: principal.profile_id })).rejects.toHaveProperty('code', '42501');
    expect(await ledger(dependent, reader)).toHaveLength(1);
    await expect(ledger(principal, { id: randomUUID() })).rejects.toHaveProperty('code', '42501');
  });

  it('requiere sesión y no concede acceso al esquema privado previo ni a anónimos', async () => {
    const own = await member();
    await expect(ledger(own, { role: 'superadmin' })).rejects.toHaveProperty('code', '42501');
    await expect(asActor(null, client => client.query('select * from public.list_member_fee_ledger_lines($1)',
      [own.member_number]), 'anon')).rejects.toHaveProperty('code', '42501');
    const grants = (await query(`select
      has_schema_privilege('authenticated','app_private','usage') as broad_private,
      has_schema_privilege('authenticated','member_api_private','usage') as guarded_private,
      has_function_privilege('anon','public.enroll_tennis_member(uuid,text)','execute') as anonymous_enrollment,
      (select prosecdef from pg_proc where oid='public.list_member_fee_ledger_lines(text)'::regprocedure) as public_definer`)).rows[0];
    expect(grants).toEqual({ broad_private: false, guarded_private: true, anonymous_enrollment: false, public_definer: false });
  });
});

describe('Padrón de tenis: cuentas vigentes respaldadas por el auxiliar', () => {
  it.each(['superadmin', 'admin', 'admin_employee', 'accountant', 'cashier', 'gate_operator', 'pool_operator'])(
    'el rol real %s conserva acceso al auxiliar sin un permiso members.read ficticio', async role => {
      const own = await member({ tennis: { pending: 12000 } });
      const actor = { id: randomUUID(), role };
      const checks = await asActor(actor, async client => (await client.query(`select
        public.has_capability('members.read') as invented_permission,
        public.has_staff_access() as staff,
        (select count(*)::int from public.fee_ledger_lines where member_number=$1) as table_lines`,
      [own.member_number])).rows[0]);
      expect(checks).toEqual({ invented_permission: false, staff: true, table_lines: 2 });
      expect(await ledger(own, actor)).toHaveLength(2);
      expect((await tennisAccounts(actor)).map(account => account.member_id)).toContain(own.id);
    },
  );

  it('respeta un rol adicional activo y su revocación igual que las políticas del auxiliar', async () => {
    const own = await member({ tennis: { pending: 12000 } });
    const actor = { id: randomUUID(), role: 'member', additionalRoles: ['accountant'] };
    expect(await ledger(own, actor)).toHaveLength(2);
    expect((await tennisAccounts(actor)).map(account => account.member_id)).toContain(own.id);
    await query('update public.profile_roles set revoked_at=now() where profile_id=$1', [actor.id]);
    await expect(ledger(own, actor)).rejects.toHaveProperty('code', '42501');
    await expect(tennisAccounts(actor)).rejects.toHaveProperty('code', '42501');
  });

  it('incluye cargos pendientes y pagados sin categoría, y una suscripción sin cargos', async () => {
    const pending = await member({ tennis: { pending: 3500 }, meta: { tennisBillingOwner: 'member' } });
    const paid = await member({ tennis: { pending: 0 } });
    const subscribed = await member({ social: 0, withPeriod: false, meta: { cuotaCategories: ['ABONO TENIS'] } });
    const accounts = await tennisAccounts();
    const byId = new Map(accounts.map(account => [account.member_id, account]));
    expect(byId.get(pending.id)).toEqual({ member_id: pending.id, member_number: pending.member_number,
      tennis_billing_owner: 'member', fee_ledger_lines: [expect.objectContaining({ pending: 3500, collected: 8500 })] });
    expect(byId.get(paid.id)).toMatchObject({ member_number: paid.member_number,
      fee_ledger_lines: [expect.objectContaining({ pending: 0, collected: 12000 })] });
    expect(byId.get(subscribed.id)).toMatchObject({ member_number: subscribed.member_number, fee_ledger_lines: [] });
    expect(byId.get(pending.id).fee_ledger_lines.every(line => line.type_label === 'Cuota (ABONO TENIS)')).toBe(true);
  });

  it('excluye socios no operativos y una reserva de cancha sin abono', async () => {
    const inactive = await member({ status: 'inactive', tennis: { pending: 12000 } });
    const suspended = await member({ status: 'suspended', meta: { cuotaCategories: ['ABONO TENIS'] } });
    const discharged = await member({ tennis: { pending: 12000 }, meta: { bajaFecha: '2026-12-10' } });
    const court = await member({ social: 0, withPeriod: false });
    await query(`insert into public.fee_ledger_lines(id,account_id,member_number,line_date,type_label,amount,pending)
      values($1,'fca-abono_tenis',$2,'2026-12-01','Reserva cancha tenis',5000,5000)`, [`court:${court.id}`, court.member_number]);
    const listedIds = (await tennisAccounts()).map(account => account.member_id);
    for (const hidden of [inactive, suspended, discharged, court]) expect(listedIds).not.toContain(hidden.id);
  });

  it.each([
    ['socio', { id: randomUUID() }],
    ['personal general', { id: randomUUID(), role: 'staff' }],
    ['Recursos Humanos', { id: randomUUID(), role: 'hr' }],
    ['docente', { id: randomUUID(), role: 'teacher' }],
    ['sin sesión', { role: 'superadmin' }],
  ])('deniega el padrón a %s también al llamar al auxiliar privado', async (_label, actor) => {
    const other = await member();
    await expect(tennisAccounts(actor)).rejects.toHaveProperty('code', '42501');
    await expect(ledger(other, actor)).rejects.toHaveProperty('code', '42501');
    await expect(asActor(actor, client => client.query('select * from member_api_private.list_tennis_member_accounts()')))
      .rejects.toHaveProperty('code', '42501');
  });

  it('no permite invocar el padrón anónimamente y el wrapper público sigue siendo invoker', async () => {
    await expect(asActor(null, client => client.query('select * from public.list_tennis_member_accounts()'), 'anon'))
      .rejects.toHaveProperty('code', '42501');
    const grants = (await query(`select
      has_function_privilege('anon','public.list_tennis_member_accounts()','execute') as anonymous,
      has_function_privilege('authenticated','public.list_tennis_member_accounts()','execute') as authenticated,
      (select prosecdef from pg_proc where oid='public.list_tennis_member_accounts()'::regprocedure) as public_definer`)).rows[0];
    expect(grants).toEqual({ anonymous: false, authenticated: true, public_definer: false });
  });
});

describe('Alta de tenis: libro propio, permisos e idempotencia', () => {
  it('agrega el abono vigente sin modificar crédito, vínculos, fecha social ni base de mora', async () => {
    const own = await member({ credit: 5000, due: '2026-12-15', disciplines: ['Hockey'], meta: {
      familyPrincipalNumber: 'PRINCIPAL-TEST', familyGroupName: 'Familia de prueba',
      paidMonths: ['2026-11'], administrativeDecision: { reference: 'TEST-ONLY', approved: true },
    } });
    const before = await state(own.id);
    const accountBefore = Number((await query("select balance from public.fee_ledger_accounts where id='fca-abono_tenis'")).rows[0].balance);
    const result = await enroll(own);
    const after = await state(own.id);
    expect(result).toMatchObject({ amount: 12000, pendingAmount: 12000, periodDueOn: '2026-12-10',
      createdCharge: true, alreadyEnrolled: false, idempotent: false });
    expect(result.member).not.toHaveProperty('card_number');
    expect(result.member).not.toHaveProperty('credential_token');
    expect(result.member.meta).toMatchObject({ familyPrincipalNumber: 'PRINCIPAL-TEST', familyGroupName: 'Familia de prueba',
      creditBalance: 5000, paidMonths: ['2026-11'], administrativeDecision: { reference: 'TEST-ONLY', approved: true },
      cuotaCategories: ['SOCIO INDIVIDUAL', 'ABONO TENIS'], tennisBillingOwner: 'member',
      tennisEnrollment: { period: '2026-12', createdCharge: true } });
    expect(result.member.disciplines).toEqual(['Hockey', 'Tenis']);
    expect(after.member.outstanding_balance).toBe(before.member.outstanding_balance + 12000);
    expect(after.member.next_due_date).toBe(before.member.next_due_date);
    expect(after.member.overdue_since).toBe(before.member.overdue_since);
    expect(after.periods).toEqual([{ member_id: own.id, due_on: '2026-12-15', capital: 52000, capital_open: 52000, late_base: 40000 }]);
    expect(after.entries.filter(entry => entry.charge_scope === 'cuota_social')).toEqual(before.entries);
    expect(after.entries.filter(entry => entry.charge_scope === 'abono_tenis')).toEqual([
      expect.objectContaining({ amount: 12000, kind: 'debt', source: `tennis-enrollment:${own.id}:2026-12` }),
    ]);
    expect(result.feeLedgerLines).toHaveLength(2);
    expect(result.feeLedgerLines.find(line => line.type_label === 'Cuota (ABONO TENIS)')).toMatchObject({
      account_id: 'fca-abono_tenis', member_number: own.member_number, amount: 12000, pending: 12000,
      collected: 0, line_date: '2026-12-01', source: 'tennis_enrollment',
    });
    expect(after).toMatchObject({ audits: 1, payments: 0 });
    expect((await query('select count(*)::int as count from public.journal_entries')).rows[0].count).toBe(0);
    expect(Number((await query("select balance from public.fee_ledger_accounts where id='fca-abono_tenis'")).rows[0].balance)).toBe(accountBefore + 12000);
  });

  it.each([
    ['solo lectura', reader], ['cajero', cashier], ['socio', { id: randomUUID() }], ['sin sesión', { role: 'superadmin' }],
  ])('rechaza un alta de %s sin modificar la ficha ni el libro', async (_label, actor) => {
    const own = await member();
    const before = await state(own.id);
    await expect(enroll(own, { actor })).rejects.toHaveProperty('code', '42501');
    expect(await state(own.id)).toEqual(before);
  });

  it.each([true, false])('dos altas simultáneas con igual solicitud=%s crean un solo abono', async sameKey => {
    const own = await member({ social: 0, withPeriod: false });
    const key = `concurrent:${randomUUID()}`;
    const results = await Promise.all([
      enroll(own, { key }), enroll(own, { key: sameKey ? key : `other:${randomUUID()}` }),
    ]);
    expect(results.filter(result => result.createdCharge)).toHaveLength(1);
    expect(results.reduce((total, result) => total + result.amount, 0)).toBe(12000);
    const after = await state(own.id);
    expect(after).toMatchObject({ audits: sameKey ? 1 : 2, payments: 0, member: { outstanding_balance: 12000 } });
    expect(after.lines).toHaveLength(1);
    expect(after.entries).toHaveLength(1);
    expect(after.periods).toEqual([{ member_id: own.id, due_on: '2026-12-10', capital: 12000, capital_open: 12000, late_base: 0 }]);
    expect(after.member.meta.cuotaCategories.filter(category => category === 'ABONO TENIS')).toHaveLength(1);
    expect(after.member.meta.tennisEnrollment).toMatchObject({ period: '2026-12', createdCharge: true });
    expect(after.member.disciplines).toEqual(['Tenis']);
  });

  it('un reintento devuelve el estado posterior al pago y no reutiliza la solicitud para otra ficha', async () => {
    const own = await member({ social: 0, withPeriod: false });
    const other = await member({ social: 0, withPeriod: false });
    const key = `retry:${randomUUID()}`;
    await enroll(own, { key });
    await query("update public.fee_ledger_lines set pending=0,collected=12000 where member_number=$1", [own.member_number]);
    await query(`insert into public.member_dues_entries(member_id,amount,kind,source,charge_scope)
      values($1,-12000,'payment',$2,'abono_tenis')`, [own.id, `test-payment:${own.id}`]);
    await query('update public.member_dues_periods set capital_open=0 where member_id=$1', [own.id]);
    const replay = await enroll(own, { key });
    expect(replay).toMatchObject({ idempotent: true, createdCharge: false, amount: 0, pendingAmount: 0,
      member: { outstanding_balance: 0, meta: { tennisEnrollment: { period: '2026-12', createdCharge: true } } } });
    expect(replay.feeLedgerLines[0].pending).toBe(0);
    expect((await state(own.id)).audits).toBe(1);
    const otherBefore = await state(other.id);
    await expect(enroll(other, { key })).rejects.toThrow(/otro socio/);
    expect(await state(other.id)).toEqual(otherBefore);
  });

  it('un abono del mes ya pagado permite completar la categoría sin generar otra deuda', async () => {
    const own = await member({ socialPending: 0, tennis: { pending: 0 }, disciplines: ['Tenis'] });
    const before = await state(own.id);
    const result = await enroll(own);
    const after = await state(own.id);
    expect(result).toMatchObject({ alreadyEnrolled: true, createdCharge: false, amount: 0, pendingAmount: 0 });
    expect(result.member.meta.tennisEnrollment).toMatchObject({ period: '2026-12', createdCharge: false });
    expect(after.entries).toEqual(before.entries);
    expect(after.periods).toEqual(before.periods);
    expect(after.lines).toEqual(before.lines);
    expect(after.member.disciplines).toEqual(['Tenis']);
  });

  it('un abono parcial conserva el remanente y no vuelve a liquidar la tarifa entera', async () => {
    const own = await member({ socialPending: 0, tennis: { pending: 3500 } });
    const before = await state(own.id);
    const result = await enroll(own);
    const after = await state(own.id);
    expect(result).toMatchObject({ alreadyEnrolled: true, createdCharge: false, amount: 0, pendingAmount: 3500 });
    expect(after.entries).toEqual(before.entries);
    expect(after.periods).toEqual(before.periods);
    expect(after.lines).toEqual(before.lines);
    expect(after.member.outstanding_balance).toBe(3500);
  });

  it('una categoría de tenis vigente sin deuda documentada no inventa el mes al volver a agregarla', async () => {
    const own = await member({ social: 0, withPeriod: false, meta: { cuotaCategories: ['ABONO TENIS'] } });
    const result = await enroll(own);
    expect(result).toMatchObject({ alreadyEnrolled: true, createdCharge: false, amount: 0, pendingAmount: 0, feeLedgerLines: [] });
    expect(result.member.meta.tennisEnrollment).toMatchObject({ period: '2026-12', createdCharge: false });
    expect(await state(own.id)).toMatchObject({ entries: [], periods: [], lines: [], member: { outstanding_balance: 0 } });
  });

  it('un alta anterior sin nuevo cargo conserva su período y no marca el mes actual como liquidado', async () => {
    const previous = { period: '2026-11', createdCharge: true, idempotencyKey: 'previous-enrollment',
      at: '2026-11-05T12:00:00-03:00', by: admin.id };
    const own = await member({ social: 0, withPeriod: false, meta: {
      cuotaCategories: ['ABONO TENIS'], tennisEnrollment: previous,
    } });
    const result = await enroll(own);
    expect(result).toMatchObject({ createdCharge: false, amount: 0, alreadyEnrolled: true });
    expect(result.member.meta.tennisEnrollment).toEqual(previous);
    expect(await state(own.id)).toMatchObject({ entries: [], periods: [], lines: [] });
  });

  it('una re-alta con cargo nuevo marca ese período y conserva la marca anterior en auditoría', async () => {
    const previous = { period: '2026-11', createdCharge: true, idempotencyKey: 'previous-enrollment' };
    const own = await member({ social: 0, withPeriod: false, meta: { tennisEnrollment: previous } });
    const result = await enroll(own);
    expect(result).toMatchObject({ createdCharge: true, amount: 12000,
      member: { meta: { tennisEnrollment: { period: '2026-12', createdCharge: true } } } });
    const audit = (await query("select payload#>'{before,meta,tennisEnrollment}' as previous from public.audit_logs where entity_id=$1 and action='tennis.enroll'", [own.id])).rows[0];
    expect(audit.previous).toEqual(previous);
    expect((await state(own.id)).entries).toHaveLength(1);
  });

  it('rechaza el abono propio ya incluido en una liquidación pendiente sin dejar cambios parciales', async () => {
    const own = await member();
    const before = await state(own.id);
    const pack = { charges: [{ memberId: own.member_number, tierId: 'abono_tenis', addAmount: 12000 }] };
    const periodId = `pending:${randomUUID()}`;
    await query('insert into public.fee_period_closures(id,year,month,status,pack) values($1,2026,12,\'pending\',$2)', [periodId, pack]);
    const balance = (await query("select balance from public.fee_ledger_accounts where id='fca-abono_tenis'")).rows[0].balance;
    try {
      await expect(enroll(own)).rejects.toThrow(/ya está incluido en una liquidación pendiente/);
      expect(await state(own.id)).toEqual(before);
      expect((await query('select pack from public.fee_period_closures where id=$1', [periodId])).rows[0].pack).toEqual(pack);
      expect((await query("select balance from public.fee_ledger_accounts where id='fca-abono_tenis'")).rows[0].balance).toBe(balance);
    } finally {
      await query('delete from public.fee_period_closures where id=$1', [periodId]);
    }
  });

  it.each([
    ['otra cuenta', { memberId: 'OTRA-CUENTA' }],
    ['cuota social', { tierId: 'socio_individual' }],
    ['otro mes', {}, { month: 11 }],
    ['otro año', {}, { year: 2027 }],
    ['importe cero', { addAmount: 0 }],
    ['importe negativo', { addAmount: -12000 }],
    ['borrador', {}, { status: 'draft' }],
    ['procesada', {}, { status: 'processed' }],
  ])('no bloquea el alta por un paquete que corresponde a %s', async (_label, changes, periodChanges = {}) => {
    const own = await member();
    const period = { year: 2026, month: 12, status: 'pending', ...periodChanges };
    const pack = { charges: [{ memberId: own.member_number, tierId: 'abono_tenis', addAmount: 12000, ...changes }] };
    const periodId = `pending:${randomUUID()}`;
    await query('insert into public.fee_period_closures(id,year,month,status,pack) values($1,$2,$3,$4,$5)',
      [periodId, period.year, period.month, period.status, pack]);
    try {
      expect(await enroll(own)).toMatchObject({ createdCharge: true, amount: 12000,
        member: { meta: { tennisEnrollment: { period: '2026-12', createdCharge: true } } } });
      expect((await query('select pack from public.fee_period_closures where id=$1', [periodId])).rows[0].pack).toEqual(pack);
    } finally {
      await query('delete from public.fee_period_closures where id=$1', [periodId]);
    }
  });

  it('un reingreso sin cargo nuevo conserva su categoría aunque el paquete mensual esté pendiente', async () => {
    const own = await member({ social: 0, withPeriod: false, meta: { cuotaCategories: ['ABONO TENIS'] } });
    const periodId = `pending:${randomUUID()}`;
    await query('insert into public.fee_period_closures(id,year,month,status,pack) values($1,2026,12,\'pending\',$2)',
      [periodId, { charges: [{ memberId: own.member_number, tierId: 'abono_tenis', addAmount: 12000 }] }]);
    try {
      expect(await enroll(own)).toMatchObject({ createdCharge: false, amount: 0, alreadyEnrolled: true });
      expect(await state(own.id)).toMatchObject({ lines: [], entries: [], periods: [] });
    } finally {
      await query('delete from public.fee_period_closures where id=$1', [periodId]);
    }
  });

  it.each([
    { chargeScope: 'abono_tenis', addonPeriodDueOns: ['2026-12-10'] },
    { chargeScope: 'social_tenis', chargeBreakdown: { items: [{ scope: 'abono_tenis', dueOn: '2026-12-10', capital: 12000 }] } },
  ])('respeta un recibo vigente por tenis aunque el auxiliar no esté en la ficha', async meta => {
    const own = await member({ social: 0, withPeriod: false });
    await query(`insert into public.member_payments(member_id,amount,paid_at,concept,meta)
      values($1,12000,'2026-12-05','Abono tenis',$2)`, [own.id, meta]);
    const result = await enroll(own);
    expect(result).toMatchObject({ alreadyEnrolled: true, createdCharge: false, amount: 0, pendingAmount: 0 });
    expect(await state(own.id)).toMatchObject({ entries: [], periods: [], lines: [], payments: 1 });
  });

  it('el integrante exento recibe su propio abono y conserva intacta la cuota y el crédito del titular', async () => {
    const principal = await member({ social: 70000, credit: 10000 });
    const dependent = await member({ social: 0, withPeriod: false, tier: 'grupo_familiar', meta: {
      familyPrincipalNumber: principal.member_number, familyGroupName: 'Hogar de prueba', syntheticDuesExempt: true,
      cuotaCategories: ['GRUPO FAMILIAR'],
    } });
    const principalBefore = await state(principal.id);
    const result = await enroll(dependent);
    expect(result.member.meta).toMatchObject({ familyPrincipalNumber: principal.member_number,
      cuotaCategories: ['GRUPO FAMILIAR', 'ABONO TENIS'], tennisBillingOwner: 'member' });
    expect(result.member.outstanding_balance).toBe(12000);
    expect(result.feeLedgerLines).toEqual([expect.objectContaining({ member_number: dependent.member_number, pending: 12000 })]);
    expect(await state(principal.id)).toEqual(principalBefore);
  });

  it('si la cuota previa solo tiene auxiliar, agrega tenis sin reconstruir períodos sociales', async () => {
    const own = await member({ withPeriod: false });
    const result = await enroll(own);
    expect(result).toMatchObject({ createdCharge: true, amount: 12000, member: { outstanding_balance: 52000 } });
    expect((await state(own.id)).periods).toEqual([]);
  });

  it.each([
    ['ausente', []], ['inactiva', [{ ...tariff[0], isActive: false }]],
    ['cero', [{ ...tariff[0], monthlyDues: 0 }]], ['duplicada', [tariff[0], tariff[0]]],
  ])('una tarifa %s bloquea el alta sin dejar cambios parciales', async (_label, value) => {
    const own = await member();
    const before = await state(own.id);
    await query("update public.app_settings set value=$1 where key='member_tiers'", [JSON.stringify(value)]);
    try {
      await expect(enroll(own)).rejects.toThrow(/tarifa activa/);
      expect(await state(own.id)).toEqual(before);
    } finally {
      await query("update public.app_settings set value=$1 where key='member_tiers'", [JSON.stringify(tariff)]);
    }
  });

  it('una cuenta contable inactiva bloquea el alta antes de modificar al socio', async () => {
    const own = await member();
    const before = await state(own.id);
    await query("update public.fee_ledger_accounts set is_active=false where id='fca-abono_tenis'");
    try {
      await expect(enroll(own)).rejects.toThrow(/cuenta.*no está disponible/);
      expect(await state(own.id)).toEqual(before);
    } finally {
      await query("update public.fee_ledger_accounts set is_active=true where id='fca-abono_tenis'");
    }
  });

  it('un fallo al insertar el auxiliar revierte también el movimiento contable y el alta', async () => {
    const own = await member();
    const before = await state(own.id);
    const restriction = (await query(`select format(
      'alter table public.fee_ledger_lines add constraint tennis_test_reject_new_line check(member_number <> %L or type_label <> %L) not valid',
      $1::text, 'Cuota (ABONO TENIS)') as sql`, [own.member_number])).rows[0].sql;
    await query(restriction);
    try {
      await expect(enroll(own)).rejects.toHaveProperty('code', '23514');
      expect(await state(own.id)).toEqual(before);
    } finally {
      await query('alter table public.fee_ledger_lines drop constraint tennis_test_reject_new_line');
    }
  });

  it.each([
    { status: 'inactive' }, { status: 'suspended' },
    { meta: { bajaFecha: '2026-12-10' } }, { tier: 'no_socio_pileta' }, { tier: 'no_socio_colonia' },
  ])('rechaza fichas que requieren alta o reincorporación: %j', async options => {
    const own = await member(options);
    const before = await state(own.id);
    await expect(enroll(own)).rejects.toHaveProperty('code', '22023');
    expect(await state(own.id)).toEqual(before);
  });

  it('no suma tenis sobre un período cuyo desglose social requiere conciliación', async () => {
    const own = await member();
    await query('update public.member_dues_periods set capital_open=50000 where member_id=$1', [own.id]);
    const before = await state(own.id);
    await expect(enroll(own)).rejects.toThrow(/desglose/);
    expect(await state(own.id)).toEqual(before);
  });

  it('más de un vencimiento del mismo mes exige conciliación antes del alta', async () => {
    const own = await member();
    await query(`insert into public.member_dues_periods(member_id,due_on,capital,capital_open,late_base)
      values($1,'2026-12-15',1000,1000,1000)`, [own.id]);
    const before = await state(own.id);
    await expect(enroll(own)).rejects.toThrow(/más de un vencimiento/);
    expect(await state(own.id)).toEqual(before);
  });
});

describe('Alta y cobro de tenis en la ficha del integrante', () => {
  const collector = { id: randomUUID(), role: 'cashier' };
  const payload = (amount, method = 'efectivo') => ({
    method, paidAt: '2026-12-11', concept: 'Abono tenis · diciembre 2026',
    chargeScope: 'abono_tenis', dueOns: ['2026-12-10'],
    // Representa el cronograma completo que puede enviar un pago parcial.
    // El capital efectivamente imputado debe salir del importe y del libro.
    schedule: [{ dueOn: '2026-12-10', capital: 12000, lateBase: 0 }],
    quota: amount, surcharge: 0, skipSurcharge: true, creditApplied: 0, discount: 0,
    ...(method === 'tarjeta' ? { paymentPlanId: 'tennis-one', financingBase: amount,
      surchargeAmount: 0, voucherAmount: amount,
      receiptParse: { source: 'manual', reference: 'TEST-POS-TENNIS', amount } } : {}),
  });
  const collect = (own, amount, { method = 'efectivo', key = `cobro:${own.member_number}:${randomUUID()}`, changes = {} } = {}) =>
    asActor(collector, async client => (await client.query(method === 'tarjeta'
      ? 'select public.registrar_cobro_pos($1,$2,$3,$4,null) as result'
      : 'select public.registrar_cobro($1,$2,$3,$4) as result', [own.id, amount, { ...payload(amount, method), ...changes }, key])).rows[0].result);

  beforeAll(async () => {
    await query(`
      create function app_private.reinstatement_remaining(uuid) returns numeric language sql stable as $$ select 0::numeric $$;
      create function app_private.social_recovery_tracked(jsonb) returns boolean language sql stable as $$ select false $$;
      create function app_private.social_recovery_period_blocked(jsonb,date) returns boolean language sql stable as $$ select false $$;
      create function app_private.assert_reinstatement_collection(uuid,jsonb) returns void language plpgsql as $$ begin return; end $$;
      create function app_private.gate_social_periods(public.members) returns table(due_on date,capital numeric)
        language sql stable as $$ select null::date,0::numeric where false $$;
      create function app_private.acreditacion_mp_del_recibo(public.member_payments) returns uuid language sql stable as $$ select null::uuid $$;
      create table app_private.reinstatement_cases(id uuid,member_id uuid);
      create table app_private.reinstatement_allocations(payment_id uuid,installment_id uuid);
      create table public.inactive_reinstatement_periods(member_id uuid,period text);
      create table public.dues_period_adjustments(member_id uuid,due_on date,action text,capital numeric,
        voided_at timestamptz,applied_payment_ids uuid[] default '{}');
      create table app_private.caja_detalle_imputado(payment_id uuid primary key,auxiliares jsonb,periodos jsonb);
      alter table public.journal_entries add reference text,add created_by uuid,add posted_by uuid;
      alter table public.dues_imputations add created_at timestamptz default now();
      create unique index tennis_test_journal_payment on public.journal_entries(source_module,source_id) where voided_at is null;
      create unique index tennis_test_payment_key on public.member_payments((meta->>'idempotencyKey'));
      insert into public.chart_of_accounts(code,name) values ('1.1.01','Caja General'),('1.1.02','Banco Macro'),
        ('1.1.09','Tarjetas a cobrar'),('4.1.07','Abonos de Tenis'),('4.1.08','Ingresos por financiación tarjetas');
      create function public.payment_plans_catalog() returns jsonb language sql stable as
        $$ select '[{"id":"tennis-one","label":"Una cuota","installments":1,"active":true,"financingMode":"issuer_keeps"}]'::jsonb $$;
    `);
    const exemptions = migration('20261203110000_comision_hogar_sin_cuota');
    await query(exemptions.slice(0, exemptions.indexOf('insert into public.member_dues_entries')));
    const exemptIds = migration('20261020140000_dues_exempt_is_rule');
    await query(exemptIds.slice(0, exemptIds.indexOf('create or replace function public.zero_exempt_member_dues')));
    const frozen = migration('20261126120000_frozen_historical_dues_agreement');
    await query(frozen.slice(frozen.indexOf('create table if not exists public.member_dues_frozen_agreements'),
      frozen.indexOf('alter table public.member_dues_frozen_agreements enable row level security')));
    // Snapshot de funciones instaladas del 09/12 + los parches posteriores de main.
    // La imputación, POS, saldo y asiento usan sus cuerpos reales, sin reemplazarlos.
    await query(read('./fixtures/cajaCreditTariffProductionFunctions.sql'));
    await query(migration('20261209221500_cobro_credito_canonico_tarifa_conjunta'));
    await query(migration('20261210123000_excluir_saldo_historico_de_caja'));
    // Aplicar el parche nuevo después de reconstruir la versión de main.
    await query(enrollmentSql);
    await query(enrollmentChargeSql);
    await query(readPermissionsSql);
    await query(`create trigger tennis_test_payment_posts after insert on public.member_payments
      for each row execute function public.member_payment_posts_dues();
      revoke all on function public.registrar_cobro(uuid,numeric,jsonb,text) from public,anon;
      revoke all on function public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb) from public,anon;
      grant execute on function public.registrar_cobro(uuid,numeric,jsonb,text) to authenticated;
      grant execute on function public.registrar_cobro_pos(uuid,numeric,jsonb,text,jsonb) to authenticated;`);
  });

  it.each([
    ['socio_familiar', 'efectivo'], ['socio_familiar', 'tarjeta'], ['comision', 'efectivo'],
  ])('cobra al integrante de %s por %s sin redirigir recibo, deuda ni asiento al titular', async (principalTier, method) => {
    const principal = await member({ social: principalTier === 'comision' ? 0 : 70000,
      credit: 10000, tier: principalTier, withPeriod: principalTier !== 'comision' });
    const dependent = await member({ social: 0, withPeriod: false, tier: 'grupo_familiar', meta: {
      familyPrincipalNumber: principal.member_number, familyGroupName: 'Familia de prueba', cuotaCategories: ['GRUPO FAMILIAR'],
    } });
    const principalBefore = await state(principal.id);
    const enrollment = await enroll(dependent);
    expect(enrollment.createdCharge).toBe(true);
    const key = `cobro:${dependent.member_number}:${randomUUID()}`;
    const paid = await collect(dependent, 12000, { method, key });
    expect(paid).toMatchObject({ outstandingBalance: 0, payment: { member_id: dependent.id, amount: 12000,
      meta: { chargeScope: 'abono_tenis', surcharge: 0, addonPeriodDueOns: ['2026-12-10'] } } });
    expect(paid.payment.meta).not.toHaveProperty('periodDueOns');
    expect(paid.payment.meta.chargeBreakdown.items).toEqual([
      expect.objectContaining({ scope: 'abono_tenis', capital: 12000, surcharge: 0 }),
    ]);
    const after = await state(dependent.id);
    expect(after).toMatchObject({ payments: 1, member: { outstanding_balance: 0, next_due_date: '2027-01-10' } });
    expect(after.member.meta).not.toHaveProperty('lastPaymentDate');
    expect(after.lines[0]).toMatchObject({ member_number: dependent.member_number, collected: 12000, pending: 0 });
    expect(after.periods[0]).toMatchObject({ member_id: dependent.id, capital_open: 0, late_base: 0 });
    const accounts = (await query(`select a.code,l.debit::float8 as debit,l.credit::float8 as credit
      from public.journal_lines l join public.chart_of_accounts a on a.id=l.account_id
      join public.journal_entries e on e.id=l.journal_entry_id where e.source_id=$1 order by l.line_order`,
    [paid.payment.id])).rows;
    expect(accounts).toEqual([{ code: method === 'tarjeta' ? '1.1.09' : '1.1.01', debit: 12000, credit: 0 },
      { code: '4.1.07', debit: 0, credit: 12000 }]);
    const retry = await collect(dependent, 12000, { method, key });
    expect(retry).toMatchObject({ idempotent: true, payment: { id: paid.payment.id } });
    if (method === 'tarjeta') {
      await expect(collect(dependent, 12000, { method, key, changes: { dueOns: ['2026-11-10'] } }))
        .rejects.toThrow(/datos financieros/);
      await expect(collect(dependent, 12000, { method, key, changes: { chargeScope: 'social' } }))
        .rejects.toThrow(/datos financieros/);
      await expect(collect(dependent, 12000, { method, key, changes: { paymentPlanId: 'otro-plan' } }))
        .rejects.toThrow(/datos financieros/);
      await expect(query('select public.assert_pos_idempotent_snapshot($1,$2,$3,$4)', [paid.payment, 12000,
        dependent.id, { ...payload(12000, method), dueOns: ['2026-11-10'] }])).rejects.toThrow(/períodos no coinciden/);
      await expect(query('select public.assert_pos_idempotent_snapshot($1,$2,$3,$4)', [paid.payment, 12000,
        dependent.id, { ...payload(12000, method), chargeScope: 'social' }])).rejects.toThrow(/concepto no coincide/);
    }
    expect((await state(dependent.id)).payments).toBe(1);
    expect(await state(principal.id)).toEqual(principalBefore);
    expect((await ledger(dependent))[0].pending).toBe('0');
  });

  it('5.000 a cuenta dejan 7.000 en libro, auxiliar y período; el segundo cobro salda solo tenis', async () => {
    const principal = await member({ social: 70000, credit: 10000 });
    const dependent = await member({ social: 0, withPeriod: false, tier: 'grupo_familiar', meta: {
      familyPrincipalNumber: principal.member_number, cuotaCategories: ['GRUPO FAMILIAR'],
    } });
    const principalBefore = await state(principal.id);
    await enroll(dependent);
    const first = await collect(dependent, 5000, { method: 'a_cuenta' });
    expect(first).toMatchObject({ outstandingBalance: 7000, payment: { member_id: dependent.id, amount: 5000 } });
    let after = await state(dependent.id);
    expect(after).toMatchObject({ member: { outstanding_balance: 7000 }, payments: 1 });
    expect(after.lines[0]).toMatchObject({ pending: 7000, collected: 5000 });
    expect(after.periods[0]).toMatchObject({ capital_open: 7000, late_base: 0 });
    expect(after.entries.reduce((total, entry) => total + entry.amount, 0)).toBe(7000);
    expect(first.payment.meta.chargeBreakdown.items).toEqual([
      expect.objectContaining({ scope: 'abono_tenis', capital: 5000, surcharge: 0 }),
    ]);
    await collect(dependent, 7000, { method: 'a_cuenta' });
    after = await state(dependent.id);
    expect(after).toMatchObject({ member: { outstanding_balance: 0 }, payments: 2 });
    expect(after.lines[0]).toMatchObject({ pending: 0, collected: 12000 });
    expect(after.periods[0]).toMatchObject({ capital_open: 0, late_base: 0 });
    expect(after.entries.reduce((total, entry) => total + entry.amount, 0)).toBe(0);
    await expect(collect(dependent, 12000)).rejects.toThrow(/ya no tiene saldo/);
    expect(await state(dependent.id)).toEqual(after);
    expect(await state(principal.id)).toEqual(principalBefore);
  });

  it('la guarda de reintento social sigue exigiendo los mismos meses, socio e importe', async () => {
    const id = randomUUID();
    const original = { member_id: id, amount: 40000, method: 'tarjeta', meta: {
      chargeScope: 'social', periodDueOns: ['2026-12-10'], quota: 40000, surcharge: 0, paymentPlanId: 'tennis-one',
    } };
    const request = { chargeScope: 'social', dueOns: ['2026-12-10'], method: 'tarjeta', quota: 40000,
      surcharge: 0, paymentPlanId: 'tennis-one' };
    const assertSnapshot = (value, amount = 40000, memberId = id) =>
      query('select public.assert_pos_idempotent_snapshot($1,$2,$3,$4)', [original, amount, memberId, value]);
    await expect(assertSnapshot(request)).resolves.toBeDefined();
    await expect(assertSnapshot({ ...request, dueOns: ['2026-11-10'] })).rejects.toThrow(/períodos no coinciden/);
    await expect(assertSnapshot(request, 39000)).rejects.toThrow(/importe no coincide/);
    await expect(assertSnapshot(request, 40000, randomUUID())).rejects.toThrow(/socio no coincide/);
  });
});
