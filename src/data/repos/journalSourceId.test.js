import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertJournalEntry } from './accounting.js';
import { insertCanonPayment } from './treasury.js';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), inserted: [] }));
vi.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    rpc: mock.rpc,
    from: mock.from,
    auth: { getUser: async () => ({ data: { user: null } }) },
  },
}));

const PAY_ID = '11111111-2222-4333-8444-555555555555';
const ACCOUNT = '99999999-9999-4999-8999-999999999999';

function tableStub(table) {
  const chain = {
    insert(row) { mock.inserted.push({ table, row }); chain.row = row; return chain; },
    select() { return chain; },
    single: async () => ({ data: { id: chain.row?.id || 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', ...chain.row }, error: null }),
    then(resolve) { return Promise.resolve({ data: null, error: null }).then(resolve); },
  };
  return chain;
}

afterEach(() => {
  vi.resetAllMocks();
  mock.inserted.length = 0;
});

const entry = (sourceId) => ({
  date: '2026-12-10',
  concept: 'Canon concesión Paddle · 2026-12',
  sourceModule: 'concessions',
  sourceId,
  lines: [{ accountId: ACCOUNT, debit: 1, credit: 0 }, { accountId: ACCOUNT, debit: 0, credit: 1 }],
});

describe('origen del asiento (source_id es uuid)', () => {
  it('un id local no rompe el alta: viaja como null; un uuid viaja tal cual', async () => {
    mock.rpc.mockResolvedValue({ data: { entry: { id: PAY_ID, entry_date: '2026-12-10' }, lines: [] }, error: null });
    await insertJournalEntry(entry('cp-1796940151581-vb4'), { createdBy: 'local-user' });
    await insertJournalEntry(entry(PAY_ID));
    const sent = mock.rpc.mock.calls.map(([, args]) => args.p_entry);
    expect(sent.map((e) => e.sourceId)).toEqual([null, PAY_ID]);
    expect(sent[0].createdBy).toBeNull();
  });

  it('sin la función en la base, el alta directa tampoco manda ids locales', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.post_journal_entry' } });
    mock.from.mockImplementation(tableStub);
    await insertJournalEntry(entry('cp-1796940151581-vb4'), { createdBy: 'local-user' }).catch(() => {});
    const header = mock.inserted.find((i) => i.table === 'journal_entries')?.row;
    expect(header).toBeTruthy();
    expect(header.source_id).toBeNull();
    expect(header.created_by).toBeNull();
  });

  it('el pago de canon se guarda con el mismo id que quedó como origen del asiento', async () => {
    mock.from.mockImplementation(tableStub);
    await insertCanonPayment({ id: PAY_ID, concessionId: 'conc', period: '2026-12', amount: 1225000, date: '2026-12-10' });
    const row = mock.inserted.find((i) => i.table === 'canon_payments')?.row;
    expect(row.id).toBe(PAY_ID);
    mock.inserted.length = 0;
    await insertCanonPayment({ id: 'cp-viejo', concessionId: 'conc', period: '2026-12', amount: 1 });
    expect(mock.inserted.find((i) => i.table === 'canon_payments')?.row).not.toHaveProperty('id');
  });
});
