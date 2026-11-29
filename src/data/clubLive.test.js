import { describe, expect, it } from 'vitest';
import { clubLiveBucket, pullClubLiveBucket } from './clubLive';

describe('clubLive', () => {
  it('agrupa la pileta, la caja y la cuota del socio', () => {
    expect(clubLiveBucket('pool_accesses')).toBe('pool');
    expect(clubLiveBucket('cash_movements')).toBe('cash');
    expect(clubLiveBucket('member_payments')).toBe('own');
    expect(clubLiveBucket('messages')).toBeNull();
  });

  it('relee solo el bloque pedido', async () => {
    const repos = {
      listPoolAccesses: async () => [{ id: 'a' }],
      listCashSessions: async () => {
        throw new Error('no debería pedir caja');
      },
    };
    const patch = await pullClubLiveBucket('pool', { repos });
    expect(patch.poolAccesses).toEqual([{ id: 'a' }]);
  });

  it('al socio le deja sus turnos y la ocupación, sin el listado de administración', async () => {
    const repos = {
      listReservations: async (query) => {
        if (!query?.memberNumber) throw new Error('pidió el padrón de turnos');
        return [{ id: 'propia', memberId: '10' }];
      },
      listReservationOccupancy: async () => [{ id: 'ajena' }, { id: 'propia', memberId: '' }],
      listWaitlist: async () => {
        throw new Error('no debería pedir la lista de espera');
      },
    };
    const patch = await pullClubLiveBucket('bookings', { repos, memberNumber: '10', today: '2026-11-29' });
    expect(patch.reservations).toEqual([
      { id: 'ajena' },
      { id: 'propia', memberId: '10' },
    ]);
    expect(patch.waitlist).toBeUndefined();
  });
});
