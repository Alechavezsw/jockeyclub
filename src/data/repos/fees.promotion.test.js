import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getFeePeriodPromotionPreview, promoteFeePeriodAtomic } from './fees.js';

const m = vi.hoisted(() => ({ rpc: vi.fn(), publish: vi.fn() }));
vi.mock('./shared.js', () => ({ sb: () => ({ rpc: m.rpc }), audit: vi.fn() }));
vi.mock('../memberDataEvents.js', () => ({ publishMemberDataChange: m.publish }));
const period = { id: 'fp-2026-12', year: 2026, month: 12, status: 'processed', amount: 0,
  lines: [], pack: { total: 0, charges: [], concepts: [], promotionId: 'confirmation' } };
beforeEach(() => { vi.clearAllMocks(); });

describe('repositorio de promoción completa de cuotas', () => {
  it('la vista previa conserva su revisión y las cuentas omitidas sin anunciar una escritura', async () => {
    m.rpc.mockResolvedValue({ data: { periodId: period.id, period: { ...period, status: 'pending' },
      revision: 'current', canPromote: true, amount: 0, skipped: [{ memberNumber: 'TEST', reason: 'covered' }] }, error: null });
    expect(await getFeePeriodPromotionPreview(period.id)).toMatchObject({ revision: 'current', amount: 0, skipped: [{ reason: 'covered' }] });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('get_fee_period_promotion_preview', { p_period_id: period.id });
    expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([false, true])('aplica o relee el cierre confirmado y publica una sola revisión; reintento=%s', async alreadyProcessed => {
    m.rpc.mockResolvedValue({ data: { applied: !alreadyProcessed, alreadyProcessed, period,
      balances: [{ memberId: 'TEST', outstandingBalance: 0 }], accountBalances: [] }, error: null });
    const result = await promoteFeePeriodAtomic({ periodId: period.id, expectedRevision: 'current' });
    expect(result).toMatchObject({ period: { status: 'processed', amount: 0 }, balances: [{ outstandingBalance: 0 }] });
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('promote_fee_period_atomic', { p_period_id: period.id, p_expected_revision: 'current' });
    expect(m.publish).toHaveBeenCalledExactlyOnceWith('fee_period_closures', { new: { id: period.id } });
  });

  it('un conflicto no publica ni reintenta una escritura con cargos del cliente', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { code: '40001', message: 'La cuenta cambió. Revisá de nuevo.' } });
    await expect(promoteFeePeriodAtomic({ periodId: period.id, expectedRevision: 'old' })).rejects.toThrow(/cuenta cambió/);
    expect(m.rpc).toHaveBeenCalledTimes(1); expect(m.publish).not.toHaveBeenCalled();
  });

  it.each([
    { applied: true, period: { ...period, id: 'different' }, balances: [], accountBalances: [] },
    { applied: true, period: { ...period, status: 'pending' }, balances: [], accountBalances: [] },
    { applied: true, period, balances: [] },
  ])('no anuncia una confirmación incompleta o de otro cierre', async value => {
    m.rpc.mockResolvedValue({ data: value, error: null });
    await expect(promoteFeePeriodAtomic({ periodId: period.id, expectedRevision: 'current' })).rejects.toThrow(/verificar el cierre/);
    expect(m.publish).not.toHaveBeenCalled();
  });
});
