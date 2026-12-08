// @vitest-environment jsdom
import React, { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AccessControlView from './AccessControlView';
import AccessLogsTab from '../components/admin/AccessLogsTab';
import { getGateMember, listDeniedGateLogs, verifyMemberCredential } from '../data/repos/access';

vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../data/repos/access', () => ({
  getGateMember: vi.fn(), listDeniedGateLogs: vi.fn(), verifyMemberCredential: vi.fn(),
}));
vi.mock('../lib/qrWasm', () => ({ loadWasmReader: async () => null }));
vi.mock('../components/ColoniaGateDocument', () => ({ default: () => null }));
vi.mock('../lib/arDate', async importOriginal => ({
  ...await importOriginal(),
  todayISODateAR: () => '2026-12-11',
}));

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.useRealTimers(); });
const holder = { id: 'holder', memberId: '3008', tier: 'socio_familiar', status: 'active',
  name: 'Titular de prueba', nextDueDate: '2026-12-10', outstandingBalance: 70000, gateSocialPeriods: [{ dueOn: '2026-12-10', capital: 70000 }] };
const child = { id: 'child', memberId: '3009', tier: 'socio_familiar', status: 'active',
  name: 'Integrante de prueba', familyPrincipalNumber: '3008', documentNumber: '99003009' };

it('registra el rechazo, lo revisa desde ambas pantallas y admite en la siguiente lectura tras el pago', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T15:00:00Z'));
  let latestHolder = holder;
  getGateMember.mockImplementation(async number => number === child.memberId ? child : latestHolder);
  listDeniedGateLogs.mockResolvedValue([]);
  const events = [];
  function Door() {
    const [logs, setLogs] = useState([]);
    return <MemoryRouter><AccessControlView members={[child, holder]} operatorName="Turno de prueba"
      formatCurrency={String} entryLogs={logs} setEntryLogs={update => {
        setLogs(prev => { const next = update(prev); events.push(next[0]); return next; });
      }} /></MemoryRouter>;
  }
  const gate = render(<Door />);
  verifyMemberCredential.mockResolvedValue({ found: true, valid: true });
  const scan = (value = child.documentNumber) => {
    const field = screen.getByLabelText('Buscar socio');
    fireEvent.change(field, { target: { value } });
    fireEvent.submit(field.closest('form'));
  };
  scan();
  await screen.findByText('ACCESO DENEGADO · MORA');
  expect(events[0]).toMatchObject({ memberId: child.memberId, status: 'denied', operator: 'Turno de prueba' });
  fireEvent.click(screen.getByRole('button', { name: /Cerrar/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Revisar accesos denegados' }));
  const check = await screen.findByRole('button', { name: 'Verificar estado actual' });
  latestHolder = { ...holder, outstandingBalance: 12000, gateSocialPeriods: [] };
  fireEvent.click(check);
  await screen.findByText(/Habilitado por cuota social/);
  expect(events).toHaveLength(1);
  vi.setSystemTime(new Date('2026-12-11T15:01:00Z'));
  scan(`JCSJ:${child.memberId}.0123456789ABCDEF`);
  await screen.findByText('ACCESO AUTORIZADO');
  expect(verifyMemberCredential).toHaveBeenCalledWith(child.memberId, '0123456789abcdef');
  expect(events.map(e => e.status)).toEqual(['denied', 'granted']);
  gate.unmount();

  const historical = { ...events[0], id: 'archived', date: '2026-12-09' };
  listDeniedGateLogs.mockImplementation(async day => day === historical.date ? [historical] : []);
  const openMember = vi.fn();
  render(<AccessLogsTab entryLogs={[]} onOpenMember={openMember} />);
  fireEvent.click(screen.getByRole('button', { name: 'Revisar accesos denegados' }));
  fireEvent.change(screen.getByLabelText('Fecha de la lectura'), { target: { value: historical.date } });
  await screen.findByText(/Turno de prueba/);
  await waitFor(() => expect(listDeniedGateLogs).toHaveBeenCalledWith(historical.date));
  fireEvent.click(screen.getByRole('button', { name: 'Abrir ficha' }));
  expect(openMember).toHaveBeenCalledWith(child.memberId);
});

it('Enter durante una consulta lenta o fallida no registra un rechazo de portería', async () => {
  const { repos } = await import('../data/bootstrap');
  let fail;
  const search = vi.spyOn(repos, 'searchMembersDirectory').mockImplementation(
    () => new Promise((_, reject) => { fail = reject; }),
  );
  const log = vi.fn();
  try {
    render(<MemoryRouter><AccessControlView members={[]} entryLogs={[]}
      setEntryLogs={log} formatCurrency={String} /></MemoryRouter>);
    const input = screen.getByLabelText('Buscar socio');
    fireEvent.change(input, { target: { value: 'Apellido de prueba' } });
    fireEvent.submit(input.closest('form'));
    expect(log).not.toHaveBeenCalled();
    await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
    fail(new Error('Sin conexión'));
    await screen.findByText('Sin conexión');
    fireEvent.submit(input.closest('form'));
    expect(log).not.toHaveBeenCalled();
    expect(screen.queryByText('Socio no encontrado')).toBeNull();
  } finally {
    search.mockRestore();
  }
});

it('una consulta 401 del titular renueva la sesión y exige una lectura nueva antes de registrar el ingreso', async () => {
  const context = await import('../context/AuthContext');
  const checkGateSession = vi.fn().mockResolvedValue(true);
  const spy = vi.spyOn(context, 'useOptionalAuth').mockReturnValue({
    role: 'gate_operator', user: { id: 'operadora' }, checkGateSession,
  });
  const events = vi.fn();
  const paidHolder = { ...holder, outstandingBalance: 0, gateSocialPeriods: [] };
  getGateMember.mockResolvedValueOnce(child).mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401 }));
  try {
    render(<MemoryRouter><AccessControlView members={[child, paidHolder]} entryLogs={[]}
      setEntryLogs={events} formatCurrency={String} /></MemoryRouter>);
    const input = screen.getByLabelText('Buscar socio');
    fireEvent.change(input, { target: { value: child.documentNumber } });
    fireEvent.submit(input.closest('form'));
    await screen.findByText('SESIÓN RECUPERADA');
    expect(checkGateSession).toHaveBeenCalledWith(true);
    expect(events).not.toHaveBeenCalled();
    getGateMember.mockResolvedValueOnce(child).mockResolvedValueOnce(paidHolder);
    fireEvent.change(input, { target: { value: child.documentNumber } });
    fireEvent.submit(input.closest('form'));
    await screen.findByText('ACCESO AUTORIZADO');
    expect(events).toHaveBeenCalledTimes(1);
  } finally {
    spy.mockRestore();
  }
});

it('con sesión perdida pausa las lecturas y ofrece entrar con la cuenta operadora', async () => {
  const context = await import('../context/AuthContext');
  const logout = vi.fn();
  const spy = vi.spyOn(context, 'useOptionalAuth').mockReturnValue({
    role: 'gate_operator', user: { id: 'operadora' }, gateSessionIssue: 'login', logout,
  });
  const log = vi.fn();
  try {
    render(<MemoryRouter><AccessControlView members={[child]} entryLogs={[]}
      setEntryLogs={log} formatCurrency={String} /></MemoryRouter>);
    expect(screen.queryByLabelText('Buscar socio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Abrir cámara' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a iniciar sesión' }));
    expect(logout).toHaveBeenCalledOnce();
    expect(log).not.toHaveBeenCalled();
  } finally {
    spy.mockRestore();
  }
});
