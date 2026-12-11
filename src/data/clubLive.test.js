import { describe, expect, it } from 'vitest';
import { JOURNAL_PATCH_LIMIT, MEMBER_LIVE_TABLES, applyJournalPatch, clubLiveBucket, clubLiveTables, pullClubLiveBucket } from './clubLive';

describe('clubLive', () => {
  it('libro, períodos, ajustes y acuerdos avisan a las fichas y al portal', () => {
    for (const table of ['fee_ledger_lines', 'member_dues_periods', 'member_payment_plans',
      'member_dues_frozen_agreements', 'member_dues_frozen_periods', 'dues_period_adjustments']) {
      expect(MEMBER_LIVE_TABLES).toContain(table);
      expect(clubLiveTables()).toContain(table);
      expect(clubLiveBucket(table)).toBe('own');
    }
  });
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

  it('con asientos avisados relee sólo esos, no el libro entero', async () => {
    const asked = [];
    const repos = {
      listJournalEntries: async () => { throw new Error('releyó el libro entero'); },
      listJournalEntriesByIds: async (ids) => { asked.push(ids); return [{ id: 'b', date: '2026-12-10' }]; },
    };
    const patch = await pullClubLiveBucket('journal', { repos, journalIds: ['b', 'b', 'gone'] });
    expect(asked).toEqual([['b', 'gone']]);
    expect(patch.journalPatch).toEqual({ ids: ['b', 'gone'], entries: [{ id: 'b', date: '2026-12-10' }] });
  });

  it('sin asientos avisados, o con demasiados, relee el libro entero', async () => {
    const repos = {
      listJournalEntries: async () => [{ id: 'x' }],
      listJournalEntriesByIds: async () => { throw new Error('no debía pedir por id'); },
    };
    expect(await pullClubLiveBucket('journal', { repos, journalIds: null })).toEqual({ journalEntries: [{ id: 'x' }] });
    const many = Array.from({ length: JOURNAL_PATCH_LIMIT + 1 }, (_, i) => 'id' + i);
    expect(await pullClubLiveBucket('journal', { repos, journalIds: many })).toEqual({ journalEntries: [{ id: 'x' }] });
  });

  it('aplica el parche: reemplaza, agrega, quita y respeta el orden por fecha', () => {
    const prev = [
      { id: 'c', date: '2026-12-09', concept: 'viejo' },
      { id: 'a', date: '2026-12-08' },
      { id: 'gone', date: '2026-12-07' },
      { id: 'z', date: '2026-12-01' },
    ];
    const next = applyJournalPatch(prev, {
      ids: ['c', 'gone', 'new'],
      entries: [{ id: 'c', date: '2026-12-09', concept: 'anulado' }, { id: 'new', date: '2026-12-10' }],
    });
    expect(next.map((e) => e.id)).toEqual(['new', 'c', 'a', 'z']);
    expect(next.find((e) => e.id === 'c').concept).toBe('anulado');
    expect(applyJournalPatch(null, { ids: ['n'], entries: [{ id: 'n', date: '2026-12-10' }] })).toEqual([{ id: 'n', date: '2026-12-10' }]);
  });
});
