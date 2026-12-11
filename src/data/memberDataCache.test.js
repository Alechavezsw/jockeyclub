import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invalidateMembersListCache, searchMembersDirectory } from './repos/members';
import { publishMemberDataChange } from './memberDataEvents';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { rpc: mock.rpc } }));

const oldRow = { id: 'member-12811', member_number: '12811', full_name: 'Fernando Ripalta',
  status: 'active', tier: 'socio_familiar', outstanding_balance: 583000 };

beforeEach(() => { vi.useFakeTimers(); invalidateMembersListCache(); mock.rpc.mockReset(); });
afterEach(() => { invalidateMembersListCache(); vi.useRealTimers(); });

it('el aviso remoto invalida también resultados de búsqueda que todavía no vencieron', async () => {
  mock.rpc.mockResolvedValueOnce({ data: [oldRow], error: null })
    .mockResolvedValueOnce({ data: [{ ...oldRow, outstanding_balance: 574000 }], error: null });
  expect((await searchMembersDirectory('12811'))[0].outstandingBalance).toBe(583000);
  expect((await searchMembersDirectory('12811'))[0].outstandingBalance).toBe(583000);
  expect(mock.rpc).toHaveBeenCalledTimes(1);
  publishMemberDataChange('members', { new: { id: oldRow.id, member_number: oldRow.member_number } });
  await vi.advanceTimersByTimeAsync(150);
  expect((await searchMembersDirectory('12811'))[0].outstandingBalance).toBe(574000);
  expect(mock.rpc).toHaveBeenCalledTimes(2);
});

it('la invalidación local del padrón no deja una copia vieja en el buscador', async () => {
  mock.rpc.mockResolvedValueOnce({ data: [oldRow], error: null })
    .mockResolvedValueOnce({ data: [{ ...oldRow, outstanding_balance: 574000 }], error: null });
  await searchMembersDirectory('12811');
  invalidateMembersListCache();
  expect((await searchMembersDirectory('12811'))[0].outstandingBalance).toBe(574000);
  expect(mock.rpc).toHaveBeenCalledTimes(2);
});
