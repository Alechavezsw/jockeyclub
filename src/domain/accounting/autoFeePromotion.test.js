// @vitest-environment node
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

// Ejecuta el orquestador real sin iniciar Deno.serve ni conectarse a Supabase.
const source = readFileSync(new URL('../../../supabase/functions/auto-fee-liquidation/index.ts', import.meta.url), 'utf8');
const start = source.indexOf('async function promoteAvailable(');
const end = source.indexOf('\nDeno.serve(', start);
const promoteAvailable = runInNewContext(`${stripTypeScriptTypes(source.slice(start, end))}\npromoteAvailable`);

function client(periods, results) {
  const rpc = vi.fn(async (name, args) => {
    const result = results[args.p_period_id];
    return name === 'get_fee_period_promotion_preview'
      ? { data: result.preview || { revision: `revision-${args.p_period_id}`, canPromote: true }, error: null }
      : result.response;
  });
  const from = vi.fn(() => ({ select: () => ({ eq: async () => ({ data: periods, error: null }) }) }));
  return { rpc, from };
}

describe('cron de promoción de cuotas', () => {
  it('no cobra cargos de un cierre que otro cliente ya reclamó ni de un mes no disponible', async () => {
    const periods = ['claimed', 'accepted', 'future'].map(id => ({ id, pack: { availableAt: id === 'future' ? '2026-12-12' : '2026-12-01' } }));
    const db = client(periods, {
      claimed: { response: { data: { applied: false, alreadyProcessed: true,
        period: { id: 'claimed', status: 'processed', pack: { charges: [{ memberId: 'OLD' }] } } }, error: null } },
      accepted: { response: { data: { applied: true, alreadyProcessed: false,
        balances: [{ memberId: 'NEW' }, { memberId: 'SKIPPED' }],
        period: { id: 'accepted', status: 'processed', pack: { charges: [{ memberId: 'NEW' }, { memberId: 'NEW' }] } } }, error: null } },
    });
    expect(await promoteAvailable(db, '2026-12-11')).toEqual({ promoted: 1, periodIds: ['accepted'], charges: 2, deltasApplied: 1 });
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual([
      'get_fee_period_promotion_preview', 'promote_fee_period_atomic',
      'get_fee_period_promotion_preview', 'promote_fee_period_atomic',
    ]);
    expect(db.from).toHaveBeenCalledExactlyOnceWith('fee_period_closures');
  });

  it('un conflicto de revisión no dispara saldos ni escrituras separadas', async () => {
    const db = client([{ id: 'changed', pack: { availableAt: '2026-12-01' } }], {
      changed: { response: { data: null, error: { message: 'La cuenta cambió' } } },
    });
    await expect(promoteAvailable(db, '2026-12-11')).rejects.toThrow('La cuenta cambió');
    expect(db.rpc).toHaveBeenCalledTimes(2);
    expect(db.rpc).toHaveBeenLastCalledWith('promote_fee_period_atomic', {
      p_period_id: 'changed', p_expected_revision: 'revision-changed',
    });
  });
});
