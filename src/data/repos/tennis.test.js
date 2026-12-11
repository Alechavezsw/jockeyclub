import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), range: vi.fn(), invalidate: vi.fn(), publish: vi.fn() }));
vi.mock('./shared', () => ({ sb: () => ({ rpc: mocks.rpc }), isUuid: value => /^[0-9a-f-]{36}$/.test(String(value)) }));
vi.mock('./members', () => ({ invalidateMemberSearchCache: mocks.invalidate }));
vi.mock('../memberDataEvents', () => ({ publishMemberDataChange: mocks.publish }));
import { enrollTennisMember, listTennisMemberAccounts } from './tennis';

const memberDbId = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { vi.resetAllMocks(); mocks.rpc.mockReturnValue({ range: mocks.range }); });

describe('alta de tenis: respuesta canónica del servidor', () => {
  it('conserva ceros y listas vacías, sin sobrescribir comprobantes ni el grupo', async () => {
    mocks.rpc.mockResolvedValue({ data: {
      member: { id: memberDbId, member_number: 'TEST-7', full_name: 'Socio de prueba', status: 'active', tier: 'socio_individual', outstanding_balance: '0.00', meta: { cuotaCategories: ['ABONO TENIS'], feeLedgerLines: [{ pending: 12000 }] } },
      feeLedgerLines: [], amount: '0', alreadyEnrolled: true, createdCharge: false,
    }, error: null });
    const result = await enrollTennisMember({ memberDbId, idempotencyKey: 'tennis:one-request' });
    expect(mocks.rpc).toHaveBeenCalledWith('enroll_tennis_member', { p_member_id: memberDbId, p_idempotency_key: 'tennis:one-request' });
    expect(result.member).toMatchObject({ id: memberDbId, outstandingBalance: 0, feeLedgerLines: [], cuotaCategories: ['ABONO TENIS'] });
    expect(result.member).not.toHaveProperty('paymentHistory');
    expect(result.member).not.toHaveProperty('adherents');
    expect(result).toMatchObject({ amount: 0, alreadyEnrolled: true, createdCharge: false });
    expect(mocks.invalidate).toHaveBeenCalledTimes(1);
    expect(mocks.publish).toHaveBeenCalledWith('members', { new: expect.objectContaining({ id: memberDbId }) });
  });

  it('mantiene los dos conceptos recibidos y no confunde un error con un alta', async () => {
    const member = { id: memberDbId, member_number: 'TEST-7', full_name: 'Socio de prueba', status: 'active', tier: 'socio_individual', outstanding_balance: '52000', meta: { cuotaCategories: ['SOCIO INDIVIDUAL', 'ABONO TENIS'] } };
    mocks.rpc.mockResolvedValueOnce({ data: { member, amount: 12000, createdCharge: true, feeLedgerLines: [
      { id: 'social', member_number: 'TEST-7', type_label: 'Cuota (SOCIO INDIVIDUAL)', line_date: '2026-12-01', amount: '40000', pending: '40000', collected: '0' },
      { id: 'tennis', member_number: 'TEST-7', type_label: 'Cuota (ABONO TENIS)', line_date: '2026-12-01', amount: '12000', pending: '12000', collected: '0' },
    ] }, error: null });
    const saved = await enrollTennisMember({ memberDbId, idempotencyKey: 'tennis:new' });
    expect(saved.member.feeLedgerLines).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'social', pending: 40000, type: 'Cuota (SOCIO INDIVIDUAL)' }),
      expect.objectContaining({ id: 'tennis', pending: 12000, collected: 0, memberNumber: 'TEST-7' }),
    ]));
    mocks.publish.mockClear();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'Sin permiso para agregar socios a tenis', code: '42501' } });
    await expect(enrollTennisMember({ memberDbId, idempotencyKey: 'tennis:denied' })).rejects.toThrow(/Sin permiso/);
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});

describe('padrón de tenis desde el auxiliar', () => {
  it('conserva la cuenta personal, las líneas saldadas y una respuesta vacía confirmada', async () => {
    mocks.range.mockResolvedValueOnce({ data: [{
      member_id: memberDbId, member_number: '7001', tennis_billing_owner: 'member',
      fee_ledger_lines: [{ id: 'tennis-paid', member_number: '7001', line_date: '2026-12-01', type_label: 'Cuota (ABONO TENIS)', amount: '12000', pending: '0', collected: '12000' }],
    }], error: null });
    expect(await listTennisMemberAccounts()).toEqual([{
      memberDbId, memberNumber: '7001', tennisBillingOwner: 'member',
      feeLedgerLines: [expect.objectContaining({ id: 'tennis-paid', date: '2026-12-01', pending: 0, collected: 12000, type: 'Cuota (ABONO TENIS)' })],
    }]);
    expect(mocks.rpc).toHaveBeenCalledWith('list_tennis_member_accounts');
    mocks.range.mockResolvedValueOnce({ data: [], error: null });
    expect(await listTennisMemberAccounts()).toEqual([]);
  });

  it('rechaza errores y respuestas incompletas sin convertirlas en saldo cero', async () => {
    mocks.range.mockResolvedValueOnce({ data: null, error: { message: 'Sin permiso', code: '42501' } });
    await expect(listTennisMemberAccounts()).rejects.toThrow(/Sin permiso/);
    mocks.range.mockResolvedValueOnce({ data: null, error: null });
    await expect(listTennisMemberAccounts()).rejects.toThrow(/verificar/);
    mocks.range.mockResolvedValueOnce({ data: [{ member_id: memberDbId, member_number: '7001' }], error: null });
    await expect(listTennisMemberAccounts()).rejects.toThrow(/incompleta/);
  });

  it('recorre todas las páginas y no devuelve un padrón truncado por el límite API', async () => {
    const rows = Array.from({ length: 501 }, (_, index) => ({ member_id: `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`, member_number: String(7000 + index), tennis_billing_owner: null, fee_ledger_lines: [] }));
    mocks.range.mockResolvedValueOnce({ data: rows.slice(0, 500), error: null })
      .mockResolvedValueOnce({ data: rows.slice(500), error: null });
    const result = await listTennisMemberAccounts();
    expect(result).toHaveLength(501);
    expect(result.at(-1).memberNumber).toBe('7500');
    expect(mocks.range.mock.calls).toEqual([[0, 499], [500, 999]]);
  });
});
