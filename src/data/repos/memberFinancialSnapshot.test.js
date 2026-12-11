import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getMemberFinancialSnapshot, memberFinancialSnapshotFromRow } from './memberFinancialSnapshot';
import { feeLedgerLineIsSocial, feeLedgerLineIsTennis, feeLedgerLineIsUnassignedAdjustment } from '../../domain/members/duesCollectObligations';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./shared.js', () => ({ sb: () => ({ rpc: mocks.rpc }) }));
const id = 'c0000000-0000-4000-8000-000000000010';
function snapshot(extra = {}) {
  return {
    revision: 'revision-after-payment', readAt: '2026-12-11T15:00:00Z', feeLedgerScope: 'full',
    payments: [], feeLedgerLines: [], duesPeriodAdjustments: [], settledSocialDueOns: [],
    frozenAgreement: null, paymentPlan: null, familyReinstatementPlan: null,
    ...extra,
    member: { id, member_number: '91010', outstanding_balance: 0, member_adherents: [], meta: {}, ...extra.member },
  };
}

beforeEach(() => mocks.rpc.mockReset());

describe('lectura consistente de la cuenta', () => {
  it('trae saldo, meses, auxiliares e imputaciones desde una sola RPC', async () => {
    mocks.rpc.mockResolvedValue({ error: null, data: snapshot({
      member: { meta: { duesOpenPeriods: [], unpaidCapital: 0, duesCoveredThrough: '2026-12' } },
      payments: [{ id: 'pay-1', member_id: id, amount: 70000, paid_at: '2026-12-11',
        recorded_by_name: 'Operador de prueba',
        imputations: [{ due_on: '2026-12-10', capital: 70000, surcharge: 0, capital_open: 0, surcharge_open: 0 }] }],
      feeLedgerLines: [{ id: 'fee-1', member_number: '91010', line_date: '2026-12-01', amount: 70000, pending: 0, collected: 70000 }],
      settledSocialDueOns: ['2026-12-10'],
    }) });
    const account = await getMemberFinancialSnapshot(id);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_member_financial_snapshot', { p_member_id: id });
    expect(account).toMatchObject({ outstandingBalance: 0, duesOpenPeriods: [], duesPaymentPlan: null,
      frozenDuesAgreement: null, settledSocialDueOns: ['2026-12-10'], financialRevision: 'revision-after-payment' });
    expect(account.paymentHistory[0]).toMatchObject({ amount: 70000, recordedByName: 'Operador de prueba',
      imputations: [{ dueOn: '2026-12-10', capital: 70000, capitalOpen: 0 }] });
    expect(account.feeLedgerLines[0]).toMatchObject({ pending: 0, collected: 70000 });
  });

  it('una ausencia confirmada elimina copias antiguas de convenio y plan', () => {
    const result = memberFinancialSnapshotFromRow(snapshot({ member: { meta: { frozenDuesAgreement: { id: 'old' } } } }));
    expect(result).toMatchObject({ frozenDuesAgreement: null, meta: { frozenDuesAgreement: null },
      duesPaymentPlan: null, paymentHistory: [], feeLedgerLines: [], duesPeriodAdjustments: [] });
  });

  it('preserva los importes y el concepto de la proyección propia sin cuentas contables ni texto privado', () => {
    const result = memberFinancialSnapshotFromRow(snapshot({ feeLedgerScope: 'dues_projection', feeLedgerLines: [
      { id: 'social', financial_scope: 'social', type_label: 'Cuota social', source: 'member_financial_projection:social',
        line_date: '2026-12-01', amount: 70000, collected: 20000, pending: 50000 },
      { id: 'tennis', financial_scope: 'tennis', type_label: 'Abono tenis', source: 'member_financial_projection:tennis',
        line_date: '2026-12-01', amount: 20000, collected: 0, pending: 20000 },
      { id: 'historical', financial_scope: 'unallocated', type_label: 'Ajuste administrativo sin mes', source: 'member_financial_projection:unallocated',
        line_date: null, amount: 15000, collected: 0, pending: 15000 },
    ] }));
    expect(result.feeLedgerScope).toBe('dues_projection');
    const [social, tennis, unallocated] = result.feeLedgerLines;
    expect(social).toMatchObject({ amount: 70000, collected: 20000, pending: 50000, description: '', dni: '', memberName: '' });
    expect(social.accountId).toBeUndefined();
    expect(feeLedgerLineIsSocial(social)).toBe(true);
    expect(feeLedgerLineIsTennis(tennis)).toBe(true);
    expect(feeLedgerLineIsSocial(tennis)).toBe(false);
    expect(feeLedgerLineIsUnassignedAdjustment(unallocated)).toBe(true);
    expect(feeLedgerLineIsSocial(unallocated)).toBe(false);
  });

  it.each(['payments', 'feeLedgerLines', 'feeLedgerScope', 'duesPeriodAdjustments', 'settledSocialDueOns',
    'paymentPlan', 'frozenAgreement', 'familyReinstatementPlan', 'revision', 'readAt'])(
    'rechaza una cuenta incompleta cuando falta %s', key => {
      const raw = snapshot(); delete raw[key];
      expect(() => memberFinancialSnapshotFromRow(raw)).toThrow(/cuenta completa/);
    },
  );

  it('exige también los integrantes de la ficha y no borra vínculos por una relación no leída', () => {
    const raw = snapshot(); delete raw.member.member_adherents;
    expect(() => memberFinancialSnapshotFromRow(raw)).toThrow(/cuenta completa/);
  });

  it('no transforma una respuesta con sólo member en libros vacíos', async () => {
    mocks.rpc.mockResolvedValue({ data: { member: { id, member_number: '91010', outstanding_balance: 70000 } }, error: null });
    await expect(getMemberFinancialSnapshot(id)).rejects.toThrow(/cuenta completa/);
  });

  it('no transforma importes ausentes ni imputaciones no leídas en un cero confirmado', () => {
    expect(() => memberFinancialSnapshotFromRow(snapshot({ feeLedgerLines: [{ id: 'fee-1', amount: 70000, pending: null, collected: 0 }] })))
      .toThrow(/movimientos incompletos/);
    expect(() => memberFinancialSnapshotFromRow(snapshot({ payments: [{ id: 'pay-1', amount: 70000 }] })))
      .toThrow(/movimientos incompletos/);
  });

  it('rechaza una proyección con clasificación desconocida', () => {
    expect(() => memberFinancialSnapshotFromRow(snapshot({ feeLedgerScope: 'dues_projection', feeLedgerLines: [
      { id: 'bad', amount: 70000, pending: 70000, collected: 0, type_label: 'Cuota social', financial_scope: 'unknown' },
    ] }))).toThrow(/desglose de cuotas/);
  });

  it('un fallo no devuelve una cuenta en cero ni intenta lecturas mezcladas', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'Lectura no disponible' } });
    await expect(getMemberFinancialSnapshot(id)).rejects.toThrow(/Lectura no disponible/);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('rechaza un resultado perteneciente a otra ficha', async () => {
    mocks.rpc.mockResolvedValue({ data: snapshot({ member: { id: 'different' } }), error: null });
    await expect(getMemberFinancialSnapshot(id)).rejects.toThrow(/no corresponde/);
  });
});
