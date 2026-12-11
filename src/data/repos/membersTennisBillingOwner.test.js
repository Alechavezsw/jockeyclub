import { afterEach, describe, expect, it, vi } from 'vitest';
import { listInactivePreview, metaFromListRow } from './members';
import { collectMemberMeta } from '../../domain/members/memberAdminActions';
import { mergeMemberRecord } from '../../domain/members/households';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { from: mock.from } }));

afterEach(() => vi.resetAllMocks());

async function mappedListRow(tennisBillingOwner) {
  const query = {
    select: vi.fn(() => query), or: vi.fn(() => query), order: vi.fn(() => query),
    limit: vi.fn(async () => ({ data: [{ id: 'member', member_number: '102', full_name: 'Integrante',
      status: 'inactive', tier: 'grupo_familiar_familiar', tennis_billing_owner: tennisBillingOwner }], error: null })),
  };
  mock.from.mockReturnValue(query);
  const [member] = await listInactivePreview();
  expect(query.select.mock.calls[0][0]).toContain('tennis_billing_owner:meta->>tennisBillingOwner');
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
});
