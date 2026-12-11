import { afterEach, describe, expect, it, vi } from 'vitest';
import { listInactivePreview, metaFromListRow } from './members';
import { collectMemberMeta } from '../../domain/members/memberAdminActions';
import { mergeMemberRecord } from '../../domain/members/households';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { from: mock.from } }));

afterEach(() => vi.resetAllMocks());

async function mappedListRow(tennisBillingOwner, extra = {}) {
  const query = {
    select: vi.fn(() => query), or: vi.fn(() => query), order: vi.fn(() => query),
    limit: vi.fn(async () => ({ data: [{ id: 'member', member_number: '102', full_name: 'Integrante',
      status: 'inactive', tier: 'grupo_familiar_familiar', tennis_billing_owner: tennisBillingOwner, ...extra }], error: null })),
  };
  mock.from.mockReturnValue(query);
  const [member] = await listInactivePreview();
  expect(query.select.mock.calls[0][0]).toContain('tennis_billing_owner:meta->>tennisBillingOwner');
  expect(query.select.mock.calls[0][0]).toContain('tennis_enrollment:meta->tennisEnrollment');
  return member;
}

describe('cuenta personal de tenis en padrón y ficha', () => {
  it('la proyección liviana conserva el dueño del abono al guardar o actualizar la ficha', async () => {
    const incoming = await mappedListRow('member');
    expect(incoming.tennisBillingOwner).toBe('member');
    expect(collectMemberMeta(incoming).tennisBillingOwner).toBe('member');
    expect(metaFromListRow({ tennis_billing_owner: 'member' }).tennisBillingOwner).toBe('member');
    const current = { memberId: '102', recordScope: 'full', meta: { preserved: true } };
    const merged = mergeMemberRecord(current, incoming);
    expect(merged.tennisBillingOwner).toBe('member');
    expect(merged.meta).toMatchObject({ preserved: true, tennisBillingOwner: 'member' });
  });

  it('un null confirmado limpia una marca anterior en ambos niveles', async () => {
    const incoming = await mappedListRow(null);
    const current = { memberId: '102', recordScope: 'full', tennisBillingOwner: 'member',
      meta: { tennisBillingOwner: 'member' } };
    const merged = mergeMemberRecord(current, incoming);
    expect(merged.tennisBillingOwner).toBeNull();
    expect(merged.meta.tennisBillingOwner).toBeNull();
    expect(metaFromListRow({ tennis_billing_owner: null, meta: { tennisBillingOwner: 'member' } }).tennisBillingOwner)
      .toBeNull();
  });

  it('una proyección que no consultó el campo no borra una marca ya confirmada', () => {
    const current = { memberId: '102', recordScope: 'full', tennisBillingOwner: 'member',
      meta: { tennisBillingOwner: 'member' } };
    expect(mergeMemberRecord(current, { memberId: '102', recordScope: 'list', name: 'Actualizado' }).tennisBillingOwner)
      .toBe('member');
    expect(Object.hasOwn(metaFromListRow({}), 'tennisBillingOwner')).toBe(false);
  });

  it('el padrón conserva la prueba del abono emitido al hidratar o guardar la ficha', async () => {
    const proof = { period: '2027-01', createdCharge: true, idempotencyKey: 'enrollment-test' };
    const incoming = await mappedListRow('member', { tennis_enrollment: proof });
    expect(incoming.tennisEnrollment).toEqual(proof);
    expect(collectMemberMeta(incoming).tennisEnrollment).toEqual(proof);
    expect(metaFromListRow({ tennis_enrollment: proof }).tennisEnrollment).toEqual(proof);
    const merged = mergeMemberRecord({ memberId: '102', recordScope: 'full', meta: { preserved: true } }, incoming);
    expect(merged.tennisEnrollment).toEqual(proof);
    expect(merged.meta).toMatchObject({ preserved: true, tennisEnrollment: proof });
  });

  it('una prueba vacía confirmada reemplaza el valor viejo; una proyección ausente lo conserva', async () => {
    const proof = { period: '2027-01', createdCharge: true };
    const current = { memberId: '102', recordScope: 'full', tennisEnrollment: proof, meta: { tennisEnrollment: proof } };
    const incoming = await mappedListRow('member', { tennis_enrollment: null, meta: { tennisEnrollment: proof } });
    const cleared = mergeMemberRecord(current, incoming);
    expect(cleared.tennisEnrollment).toBeNull();
    expect(cleared.meta.tennisEnrollment).toBeNull();
    expect(metaFromListRow({ tennis_enrollment: null, meta: { tennisEnrollment: proof } }).tennisEnrollment).toBeNull();
    const omitted = mergeMemberRecord(current, { memberId: '102', recordScope: 'list', name: 'Actualizado' });
    expect(omitted.tennisEnrollment).toEqual(proof);
    expect(Object.hasOwn(metaFromListRow({}), 'tennisEnrollment')).toBe(false);
  });
});
