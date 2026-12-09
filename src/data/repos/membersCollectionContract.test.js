import { afterEach, describe, expect, it, vi } from 'vitest';
import { memberFromRow, paymentFromRow } from '../mappers';
import { registrarCobro, registrarCobroPos, revertDuesPayment } from './members';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { rpc: mock.rpc } }));

const memberId = '11111111-1111-4111-8111-111111111111';
const paymentId = '22222222-2222-4222-8222-222222222222';
const journal = { entry: { id: '33333333-3333-4333-8333-333333333333', status: 'posted' }, lines: [] };
const financialState = { creditBalance: 0, duesTariffRemainders: [], duesOpenPeriods: [], unpaidCapital: 0 };
const payment = {
  id: paymentId, member_id: memberId, amount: 62000, method: 'mixto', paid_at: '2026-12-09',
  meta: { quota: '70000', surcharge: '7000', creditApplied: '10000', discount: '5000',
    balanceRemaining: 0, creditLeftover: 0, periodDueOns: ['2026-11-10'] },
};
const response = { payment, outstandingBalance: 0, nextDueDate: '2027-01-10',
  financialState, journal, imputations: [{ dueOn: '2026-11-10', capital: 70000, surcharge: 7000 }],
  idempotent: true, authorized: true };

afterEach(() => vi.resetAllMocks());

describe('contrato de cobro: importes y estado financiero del servidor', () => {
  it.each([
    ['registrar_cobro', registrarCobro],
    ['registrar_cobro_pos', registrarCobroPos],
  ])('%s conserva crédito, cuota, snapshot y asiento canónicos', async (rpc, collect) => {
    mock.rpc.mockResolvedValue({ data: response, error: null });
    const result = await collect({ memberId, amount: 62000, periods: {}, idempotencyKey: 'cobro:test:credit' });
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.rpc.mock.calls[0][0]).toBe(rpc);
    expect(result.payment).toMatchObject({ amount: 62000, quota: 70000, surcharge: 7000,
      creditApplied: 10000, discount: 5000, creditLeftover: 0 });
    expect(result.financialState).toEqual(financialState);
    expect(result.journal).toEqual(journal);
    expect(result.idempotent).toBe(true);
    expect(result.imputations).toEqual(response.imputations);
  });

  it('la recarga conserva el crédito del recibo y el crédito restante real de la ficha', () => {
    const reloadedPayment = paymentFromRow(payment);
    const reloadedMember = memberFromRow({ id: memberId, member_number: 'TEST-CREDITO',
      tier: 'socio_familiar', outstanding_balance: 0, meta: financialState }, [reloadedPayment]);
    expect(reloadedPayment).toMatchObject({ quota: 70000, creditApplied: 10000, amount: 62000 });
    expect(reloadedMember.creditBalance).toBe(0);
    expect(reloadedMember.meta.creditBalance).toBe(0);
    expect(reloadedMember.duesOpenPeriods).toEqual([]);
  });

  it('conserva ceros canónicos y no inventa cuota o crédito en recibos históricos sin esos campos', () => {
    const zero = paymentFromRow({ ...payment, meta: { quota: 0, creditApplied: 0 } });
    expect(zero).toMatchObject({ quota: 0, creditApplied: 0 });
    const legacy = paymentFromRow({ ...payment, meta: {} });
    expect(Object.hasOwn(legacy, 'quota')).toBe(false);
    expect(Object.hasOwn(legacy, 'creditApplied')).toBe(false);
  });

  it.each([registrarCobro, registrarCobroPos])('admite respuestas previas sin reemplazar el estado por uno vacío', async (collect) => {
    mock.rpc.mockResolvedValue({ data: { ...response, financialState: undefined }, error: null });
    const result = await collect({ memberId, amount: 62000, periods: {}, idempotencyKey: 'cobro:test:legacy' });
    expect(result.financialState).toBeNull();
    expect(result.outstandingBalance).toBe(0);
  });

  it('la anulación permite recuperar estado y reverso canónicos sin cambiar el contrato numérico previo', async () => {
    const operation = { outstandingBalance: 70000, financialState: { ...financialState, creditBalance: 10000 },
      nextDueDate: '2026-11-10', lastPaymentDate: null, journal };
    mock.rpc.mockResolvedValue({ data: { status: 'voided', balances: { [paymentId]: 70000 },
      operations: { [paymentId]: operation } }, error: null });
    expect(await revertDuesPayment(paymentId, 'Anulación autorizada')).toBe(70000);
    expect(await revertDuesPayment(paymentId, 'Anulación autorizada', { withFinancialState: true })).toEqual(operation);
    expect(mock.rpc.mock.calls[1][0]).toBe('solicitar_anulacion_cobros');
  });

  it('una anulación pendiente de conciliación no se presenta como estado financiero restaurado', async () => {
    mock.rpc.mockResolvedValue({ data: { status: 'pending_review', count: 1 }, error: null });
    const result = await revertDuesPayment(paymentId, 'Pedido de revisión', { withFinancialState: true });
    expect(result.reviewPending).toBe(true);
    expect(result.financialState).toBeUndefined();
  });
});
