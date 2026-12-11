// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useMemberDirectorySearch } from './useMemberDirectorySearch';
import MemberLookupPanel from '../components/admin/MemberLookupPanel';
import { repos } from '../data/bootstrap';
import { publishMemberDataChange } from '../data/memberDataEvents';

vi.mock('../data/bootstrap', () => ({ repos: { peekMembersDirectory: vi.fn(), searchMembersDirectory: vi.fn(), invalidateMemberSearchCache: vi.fn() } }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true }));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it('busca también fuera de las primeras 80 fichas y conserva el resultado por teléfono', async () => {
  const loaded = Array.from({ length: 80 }, (_, n) => ({ memberId: String(1000+n), name: 'Persona '+n, status: 'active' }));
  repos.searchMembersDirectory.mockResolvedValue([{ memberId: '901', name: 'Persona remota', status: 'active' }]);
  render(<MemberLookupPanel members={loaded} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '2645551234' } });
  expect(await screen.findByText('Persona remota')).toBeTruthy();
  expect(repos.searchMembersDirectory).toHaveBeenCalledTimes(1);
});

function Results({ query, scope }) {
  const { rows, error, refresh } = useMemberDirectorySearch(query, scope);
  return <div>{error || rows.map(row => row.name).join(', ')}<button onClick={refresh}>Actualizar</button></div>;
}

it('cancela la solicitud anterior y descarta su respuesta al cambiar de búsqueda o padrón', async () => {
  let deliver;
  repos.searchMembersDirectory.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }))
    .mockResolvedValueOnce([{ name: 'Segunda ficha' }]);
  const { rerender } = render(<Results query="1234" scope="operational" />);
  await waitFor(() => expect(repos.searchMembersDirectory).toHaveBeenCalledTimes(1));
  const first = repos.searchMembersDirectory.mock.calls[0][1];
  rerender(<Results query="5678" scope="reactivate" />);
  expect(first.signal.aborted).toBe(true);
  expect(await screen.findByText('Segunda ficha')).toBeTruthy();
  await act(async () => deliver([{ name: 'Primera ficha' }]));
  expect(screen.queryByText('Primera ficha')).toBeNull();
  expect(repos.searchMembersDirectory.mock.calls[1][1].scope).toBe('reactivate');
});

it('usa el resultado guardado para la misma consulta y alcance sin esperar otra solicitud', async () => {
  repos.peekMembersDirectory.mockReturnValue([{ name: 'Ficha conocida' }]);
  render(<Results query="7712" scope="reactivate" />);
  expect(await screen.findByText('Ficha conocida')).toBeTruthy();
  expect(repos.peekMembersDirectory).toHaveBeenCalledWith('7712',{ scope:'reactivate',limit:40 });
  expect(repos.searchMembersDirectory).not.toHaveBeenCalled();
});

it('relee una búsqueda abierta sin cambiar el texto después de una corrección externa', async () => {
  repos.searchMembersDirectory.mockResolvedValueOnce([{ name: 'Fernando - 583000' }])
    .mockResolvedValueOnce([{ name: 'Fernando - 574000' }]);
  render(<Results query="12811" scope="operational" />);
  expect(await screen.findByText('Fernando - 583000')).toBeTruthy();
  await act(async () => {
    publishMemberDataChange('members', { new: { id: 'fernando', member_number: '12811' } });
  });
  expect(await screen.findByText('Fernando - 574000')).toBeTruthy();
  expect(repos.searchMembersDirectory).toHaveBeenCalledTimes(2);
});

it('Actualizar invalida la caché antes de repetir la búsqueda', async () => {
  repos.peekMembersDirectory.mockReturnValueOnce([{ name: 'Copia anterior' }]);
  repos.searchMembersDirectory.mockResolvedValue([{ name: 'Ficha actual' }]);
  render(<Results query="12811" scope="operational" />);
  expect(await screen.findByText('Copia anterior')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Actualizar' }));
  expect(repos.invalidateMemberSearchCache).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Ficha actual')).toBeTruthy();
});
