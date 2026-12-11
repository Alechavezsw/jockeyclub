// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import DashboardView from './DashboardView';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { repos } from '../data/bootstrap';
import { publishMemberDataChange } from '../data/memberDataEvents';
import { setRuntimeTierCatalog } from '../domain/members/tiers';

const changes = vi.hoisted(() => ({ revision: 0 }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../hooks/useMemberDuesStanding', () => ({ useMemberDuesStanding: vi.fn() }));
vi.mock('../hooks/useMemberDataRevision', () => ({ useMemberDataRevision: () => changes.revision }));
vi.mock('../hooks/useSedeWeather', () => ({ useSedeWeather: () => ({ weather: null, status: 'error' }) }));
vi.mock('../data/bootstrap', () => ({ repos: { listHouseholdByPrincipal: vi.fn() } }));
vi.mock('../data/memberDataEvents', async importOriginal => ({ ...await importOriginal(), publishMemberDataChange: vi.fn() }));
vi.mock('../components/VirtualCard', () => ({ default: ({ member }) => (
  <div data-testid={`card-${member.memberId}`} data-name={member.name} data-balance={member.outstandingBalance} />
) }));

const member = { id: '70000000-0000-4000-8000-000000000001', memberId: '99900231', name: 'Socio de prueba',
  tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], status: 'active',
  outstandingBalance: 574000, updatedAt: '2026-12-11T12:00:00Z' };
const dependent = { id: '70000000-0000-4000-8000-000000000002', memberId: '99900232', name: 'Integrante de prueba',
  familyPrincipalNumber: member.memberId, tier: 'socio_familiar_adherente', status: 'active', outstandingBalance: 0 };
const props = { member, reservations: [], latestNews: [], setCurrentView: vi.fn() };

beforeEach(() => {
  changes.revision = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000 }]);
  repos.listHouseholdByPrincipal.mockResolvedValue([member, dependent]);
  useMemberDuesStanding.mockReturnValue({ member, pending: false, behind: true, lateLabel: '3 meses',
    summary: { outstanding: 574000, nextAmount: 231000, quota: 210000, surcharge: 21000,
      unallocated: 364000, monthsBehind: 3, dueDay: 10,
      debtMonths: ['2026-10-10', '2026-11-10', '2026-12-10'].map(dueOn => ({ dueOn, capital: 70000, interest: 7000 })) } });
});
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

describe('cuenta y grupo actualizados en el inicio del socio', () => {
  it('ofrece reintentar si no pudo leer el estado de cuenta', async () => {
    useMemberDuesStanding.mockReturnValue({ member, summary: {}, pending: true, behind: false, error: 'Consulta interrumpida' });
    render(<DashboardView {...props} />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Tarjeta' })).toHaveLength(2));
    expect(screen.getByRole('alert').textContent).toContain('No se pudo actualizar el estado de cuenta');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(publishMemberDataChange).toHaveBeenCalledWith('refresh');
  });

  it('distingue el saldo registrado de lo que corresponde a cuotas', async () => {
    render(<DashboardView {...props} />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Tarjeta' })).toHaveLength(2));
    expect(screen.getByText('Saldo de cuenta').parentElement.textContent).toContain('574.000');
    expect(screen.getAllByText('Cuotas para pagar')[0].parentElement.textContent).toContain('231.000');
  });

  it('refresca el grupo por revisión y mantiene abierta la credencial seleccionada con los datos nuevos', async () => {
    const { rerender } = render(<DashboardView {...props} />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Tarjeta' })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole('button', { name: 'Tarjeta' })[1]);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByTestId(`card-${dependent.memberId}`).dataset.name).toBe(dependent.name);
    repos.listHouseholdByPrincipal.mockResolvedValue([member, { ...dependent, name: 'Integrante actualizado' }]);
    changes.revision += 1;
    rerender(<DashboardView {...props} />);
    await waitFor(() => expect(screen.getByTestId(`card-${dependent.memberId}`).dataset.name).toBe('Integrante actualizado'));
    expect(repos.listHouseholdByPrincipal).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
