// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { repos } from '../data/bootstrap';
import { useFamilyReinstatementPlan } from './useFamilyReinstatementPlan';
import { publishMemberDataChange } from '../data/memberDataEvents';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../data/bootstrap', () => ({ repos: { getFamilyReinstatementPlan: vi.fn() } }));
const member = { id: '30000000-0000-4000-8000-000000000001', outstandingBalance: 90000 };
const plan = { id: '30000000-0000-4000-8000-000000000002', memberId: member.id, status: 'active', accountBalance: 90000, remainingFinanced: 60000, installments: [] };
beforeEach(() => repos.getFamilyReinstatementPlan.mockResolvedValue(plan));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('lectura del convenio', () => {
  it('conserva el convenio de la misma instantánea que el saldo, sin otra consulta', async () => {
    const { result, rerender } = renderHook(({ account }) => useFamilyReinstatementPlan(account), {
      initialProps: { account: { ...member, financialRevision: 'v1', familyReinstatementPlan: plan } },
    });
    expect(result.current).toMatchObject({ ready: true, plan });
    await act(async () => {});
    expect(repos.getFamilyReinstatementPlan).not.toHaveBeenCalled();
    rerender({ account: { ...member, financialRevision: 'v2', familyReinstatementPlan: null } });
    expect(result.current.plan).toBeNull();
    expect(result.current.ready).toBe(true);
    expect(repos.getFamilyReinstatementPlan).not.toHaveBeenCalled();
  });

  it('descarta una consulta anterior si llega una instantánea completa mientras se lee', async () => {
    let finish;
    repos.getFamilyReinstatementPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ account }) => useFamilyReinstatementPlan(account), {
      initialProps: { account: member },
    });
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    rerender({ account: { ...member, financialRevision: 'v1', familyReinstatementPlan: null } });
    await act(async () => finish(plan));
    expect(result.current.plan).toBeNull();
    expect(result.current.ready).toBe(true);
  });

  it('distingue plan inexistente de lectura fallida, bloquea hasta reintentar', async () => {
    repos.getFamilyReinstatementPlan.mockRejectedValueOnce(new Error('Consulta interrumpida'));
    const { result } = renderHook(() => useFamilyReinstatementPlan(member));
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(result.current.error).toBe('Consulta interrumpida'));
    expect(result.current.ready).toBe(false);
    repos.getFamilyReinstatementPlan.mockResolvedValueOnce(null);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.plan).toBeNull();
    expect(result.current.error).toBe('');
  });
  it('no reutiliza saldo de un snapshot anterior tras cobrar una cuota nueva', async () => {
    const { result, rerender } = renderHook(({ account }) => useFamilyReinstatementPlan(account), { initialProps: { account: member } });
    await waitFor(() => expect(result.current.ready).toBe(true));
    let finish;
    repos.getFamilyReinstatementPlan.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    rerender({ account: { ...member, outstandingBalance: 60000 } });
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(repos.getFamilyReinstatementPlan).toHaveBeenCalledTimes(2));
    await act(async () => finish({ ...plan, accountBalance: 60000 }));
    expect(result.current.plan.accountBalance).toBe(60000);
  });
  it('no muestra el plan del socio anterior al cambiar de ficha', async () => {
    const { result, rerender } = renderHook(({ account }) => useFamilyReinstatementPlan(account), { initialProps: { account: member } });
    await waitFor(() => expect(result.current.ready).toBe(true));
    repos.getFamilyReinstatementPlan.mockResolvedValueOnce(null);
    rerender({ account: { id: '30000000-0000-4000-8000-000000000003' } });
    expect(result.current.plan).toBeNull();
    expect(result.current.ready).toBe(false);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.plan).toBeNull();
  });
  it('relee un convenio modificado con el mismo saldo y reconoce su eliminación', async () => {
    const { result } = renderHook(() => useFamilyReinstatementPlan(member));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const previousReads = repos.getFamilyReinstatementPlan.mock.calls.length;
    repos.getFamilyReinstatementPlan.mockResolvedValue(null);
    publishMemberDataChange('member_payment_plans', { old: { member_id: member.id } });
    await waitFor(() => expect(repos.getFamilyReinstatementPlan.mock.calls.length).toBeGreaterThan(previousReads));
    await waitFor(() => expect(result.current.plan).toBeNull());
    expect(result.current.ready).toBe(true);
  });
});
