import { afterEach, describe, expect, it, vi } from 'vitest';
import { getInactiveDebtPlan } from './members.js';

const mock = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: { rpc: mock.rpc } }));

const memberId = '11111111-1111-4111-8111-111111111111';
const plan = {
  member_id: memberId,
  member_number: '90001',
  klass: 'B',
  original_capital: 480000,
  original_surcharge: 20000,
  flags: ['accumulated', 'contradictory_category'],
  periods: [{ period: '2026-05', capital: 90000, blocked: true, complete: false, lineKind: 'accumulated' }],
};

afterEach(() => vi.resetAllMocks());

describe('desglose histórico de una ficha inactiva', () => {
  it('consulta únicamente el número solicitado y conserva importes, bloqueos y evidencia', async () => {
    mock.rpc.mockResolvedValue({ data: [plan], error: null });
    expect(await getInactiveDebtPlan('090.001', memberId)).toBe(plan);
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith('list_inactive_debt_plan', { p_klass: null, p_number: '90001' });
  });

  it('no consulta todo el padrón cuando no hay un número válido', async () => {
    for (const number of ['', null, 'sin número', '000']) {
      expect(await getInactiveDebtPlan(number, memberId)).toBeNull();
    }
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('devuelve ausencia de antecedente sin inventar períodos', async () => {
    mock.rpc.mockResolvedValue({ data: [], error: null });
    expect(await getInactiveDebtPlan('90001', memberId)).toBeNull();
  });

  it.each([
    { ...plan, member_number: '90002' },
    { ...plan, member_id: '22222222-2222-4222-8222-222222222222' },
  ])('rechaza evidencia de otra identidad', async otherPlan => {
    mock.rpc.mockResolvedValue({ data: [otherPlan], error: null });
    await expect(getInactiveDebtPlan('90001', memberId)).rejects.toThrow('no corresponde a la ficha seleccionada');
  });

  it('rechaza una respuesta que devuelve más de una ficha', async () => {
    mock.rpc.mockResolvedValue({ data: [plan, { ...plan, member_number: '90002' }], error: null });
    await expect(getInactiveDebtPlan('90001', memberId)).rejects.toThrow('No se pudo verificar');
  });

  it('conserva los errores de permisos para que la pantalla permita reintentar', async () => {
    mock.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'Sin permiso para la deuda histórica de inactivos.' } });
    await expect(getInactiveDebtPlan('90001', memberId)).rejects.toThrow('Sin permiso');
  });
});
