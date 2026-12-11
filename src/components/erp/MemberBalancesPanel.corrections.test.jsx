// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import MemberBalancesPanel from './MemberBalancesPanel';

vi.mock('../SnapshotGate', () => ({ default: ({ children }) => children }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../hooks/useMemberDataRevision', () => ({ useMemberDataRevision: () => 0 }));
vi.mock('../../data/repos', () => ({ listGroupAccountLedger: vi.fn(), listMemberAccountSupport: vi.fn() }));

const holder = {
  id: '40000000-0000-4000-8000-000000000001', memberId: '99101', name: 'Titular de prueba',
  status: 'active', tier: 'socio_familiar', outstandingBalance: 120000,
};
const dependent = {
  id: '40000000-0000-4000-8000-000000000002', memberId: '99102', name: 'Adherente de prueba',
  status: 'active', tier: 'adherente', familyPrincipalNumber: holder.memberId, outstandingBalance: 0,
};

afterEach(cleanup);

describe('correcciones desde Saldos', () => {
  it('abre la corrección canónica del titular sin crear una entrada local', () => {
    const onCorrectMember = vi.fn();
    const onUpsertEntry = vi.fn();
    render(<MemberBalancesPanel members={[holder, dependent]} onCorrectMember={onCorrectMember} onUpsertEntry={onUpsertEntry} />);
    fireEvent.click(screen.getByRole('button', { name: `Corregir deuda de ${holder.name}` }));
    expect(onCorrectMember).toHaveBeenCalledExactlyOnceWith(holder);
    expect(onUpsertEntry).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: `Corregir deuda de ${dependent.name}` })).toBeNull();
    expect(screen.queryByText('Crear nueva entrada')).toBeNull();
  });

  it.each([{ consultOnly: true, onCorrectMember: vi.fn() }, {}])('oculta la escritura para una consulta o sin autorización: %j', (props) => {
    render(<MemberBalancesPanel {...props} members={[holder]} />);
    expect(screen.queryByRole('button', { name: /Corregir deuda/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `Resumen de cuenta de ${holder.name}` }));
    expect(screen.queryByRole('button', { name: /Corregir deuda/ })).toBeNull();
  });

  it('usa el saldo recién confirmado aunque el resumen ya esté abierto', () => {
    const onCorrectMember = vi.fn();
    const { rerender } = render(<MemberBalancesPanel members={[holder]} onCorrectMember={onCorrectMember} />);
    fireEvent.click(screen.getByRole('button', { name: `Resumen de cuenta de ${holder.name}` }));
    const fresh = { ...holder, outstandingBalance: 0, unpaidCapital: 0, duesOpenPeriods: [] };
    rerender(<MemberBalancesPanel members={[fresh]} onCorrectMember={onCorrectMember} />);
    fireEvent.click(screen.getByRole('button', { name: /Corregir deuda/ }));
    expect(onCorrectMember).toHaveBeenCalledExactlyOnceWith(fresh);
    expect(screen.getByText(/^Saldo:/).textContent).toMatch(/0,00/);
  });
});
