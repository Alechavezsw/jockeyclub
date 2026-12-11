import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMemberDuesCorrection, getMemberDuesCorrectionState, previewMemberDuesCorrection } from './duesCorrections';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), publish: vi.fn() }));
vi.mock('./shared.js', () => ({ sb: () => ({ rpc: mocks.rpc }) }));
vi.mock('../memberDataEvents.js', () => ({ publishMemberDataChange: mocks.publish }));
const memberId = 'c0000000-0000-4000-8000-000000000001';
const changes = { version: 1, reason: 'Conciliación autorizada de cuotas', periods: [
  { dueOn: '2026-07-10', action: 'set', capital: 40000, amountMode: 'fixed' },
  { dueOn: '2026-08-10', action: 'set', capital: 40000, amountMode: 'fixed' },
] };
const state = { memberId, memberNumber: '91001', revision: 'rev-after', balance: 80000,
  member: { id: memberId, member_number: '91001', outstanding_balance: 80000, meta: {} } };

beforeEach(() => { mocks.rpc.mockReset(); mocks.publish.mockReset(); });

describe('rectificación financiera completa', () => {
  it('lee el estado vigente del editor sin modificarlo', async () => {
    mocks.rpc.mockResolvedValue({ data: state, error: null });
    expect(await getMemberDuesCorrectionState(memberId)).toMatchObject({
      revision: 'rev-after', member: { id: memberId, memberId: '91001', outstandingBalance: 80000 },
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_member_dues_correction_state', { p_member_id: memberId });
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('no vacía las relaciones que el resultado parcial no consultó', async () => {
    mocks.rpc.mockResolvedValue({ data: state, error: null });
    const result = await getMemberDuesCorrectionState(memberId);
    expect(Object.hasOwn(result.member, 'paymentHistory')).toBe(false);
    expect(Object.hasOwn(result.member, 'adherents')).toBe(false);
    const existing = { paymentHistory: [{ id: 'existing-payment' }], adherents: [{ id: 'existing-relative' }] };
    expect({ ...existing, ...result.member }).toMatchObject(existing);
  });

  it('no publica como aplicada una respuesta de otra cuenta', async () => {
    mocks.rpc.mockResolvedValue({ data: { applied: true, correctionId: 'confirmed',
      state: { ...state, memberId: 'different-member' } }, error: null });
    await expect(applyMemberDuesCorrection({ memberId, changes, expectedRevision: 'r', requestId: 'q' }))
      .rejects.toThrow(/para este socio/);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('revisa todos los meses en una lectura y no publica una confirmación', async () => {
    mocks.rpc.mockResolvedValue({ data: { revision: 'rev-before', canApply: true, collectionQuote: { total: 80000 } }, error: null });
    expect(await previewMemberDuesCorrection({ memberId, changes })).toMatchObject({
      revision: 'rev-before', canApply: true, collectionQuote: { total: 80000 },
    });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('preview_member_dues_correction', {
      p_member_id: memberId, p_changes: changes,
    });
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it.each([false, true])('guarda una sola operación y refresca sus consumidores; reintento=%s', async (idempotent) => {
    const requestId = 'c0000000-0000-4000-8000-000000000002';
    mocks.rpc.mockResolvedValue({ data: { applied: !idempotent, idempotent, correctionId: requestId, state }, error: null });
    const result = await applyMemberDuesCorrection({ memberId, changes, expectedRevision: 'rev-before', requestId });
    expect(result.member.outstandingBalance).toBe(80000);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('apply_member_dues_correction', {
      p_member_id: memberId, p_changes: changes, p_expected_revision: 'rev-before', p_request_id: requestId,
    });
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith('members', { new: {
      id: memberId, member_number: '91001', meta: {},
    } });
  });

  it('un cambio concurrente deja el borrador sin anunciar éxito ni reintentar escrituras', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'La cuenta cambió. Revisá de nuevo.', code: '40001' } });
    await expect(applyMemberDuesCorrection({ memberId, changes, expectedRevision: 'old', requestId: 'request' }))
      .rejects.toThrow(/cuenta cambió/);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it('exige una revisión y una clave antes de cualquier escritura', async () => {
    await expect(applyMemberDuesCorrection({ memberId, changes })).rejects.toThrow(/Revisá/);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('una respuesta incompleta no se presenta como corrección confirmada', async () => {
    mocks.rpc.mockResolvedValue({ data: { applied: false }, error: null });
    await expect(applyMemberDuesCorrection({ memberId, changes, expectedRevision: 'r', requestId: 'q' }))
      .rejects.toThrow(/no devolvió un resultado confirmado/);
    expect(mocks.publish).not.toHaveBeenCalled();
  });
});
