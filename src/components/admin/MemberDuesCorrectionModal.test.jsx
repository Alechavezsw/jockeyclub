// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import MemberDuesCorrectionModal from './MemberDuesCorrectionModal';

const events = vi.hoisted(() => ({ revision: 0 }));
vi.mock('../../hooks/useMemberDataRevision', () => ({ useMemberDataRevision: () => events.revision }));

const member = { id: 'correction-member', memberId: '99900777', name: 'Socio de prueba' };
const makeState = (extra = {}) => ({ memberId: member.id, memberNumber: member.memberId, member,
  revision: 'account-v1', balance: 140000, auxiliaryBalance: 140000, unallocatedTotal: 0,
  unallocatedLines: [], coveredDueOns: ['2026-10-10'], dueDay: 10,
  periods: ['2026-11-10', '2026-12-10'].map(dueOn => ({ dueOn, capital: 70000, capitalOpen: 70000, amountMode: 'tariff' })),
  permissions: { canCorrect: true, canSetBalance: true }, paymentPlan: null, frozenAgreement: null, ...extra,
});
const quote = { paidAt: '2026-12-11', method: 'efectivo', periods: [
  { dueOn: '2026-11-10', capital: 60000, surcharge: 0, total: 60000 },
  { dueOn: '2026-12-10', capital: 65000, surcharge: 0, total: 65000 },
], total: 125000, capital: 125000, surcharge: 0 };
function makeApi() {
  return {
    getMemberDuesCorrectionState: vi.fn(async () => makeState()),
    previewMemberDuesCorrection: vi.fn(async ({ changes }) => ({ memberId: member.id, revision: 'preview-v1', sourceRevision: 'account-v1',
      canApply: true, blockers: [], warnings: [], before: { balance: 140000 }, after: { balance: 140000 },
      changes, collectionQuote: quote, effects: { balanceDelta: 0, unallocatedTransferred: 0, paymentsChanged: 0 },
    })),
    applyMemberDuesCorrection: vi.fn(async () => ({ applied: true, correctionId: 'correction-1', state: makeState(), collectionQuote: quote })),
  };
}
beforeEach(() => {
  events.revision = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

async function writeDraft() {
  fireEvent.change(await screen.findByLabelText('Motivo de la corrección'), { target: { value: 'Importes confirmados por administración' } });
  fireEvent.change(screen.getByLabelText(/Importe de Noviembre/), { target: { value: '60.000' } });
  fireEvent.change(screen.getByLabelText(/Tratamiento de Noviembre/), { target: { value: 'fixed' } });
  fireEvent.change(screen.getByLabelText(/Importe de Diciembre/), { target: { value: '65.000' } });
  fireEvent.change(screen.getByLabelText(/Tratamiento de Diciembre/), { target: { value: 'fixed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar corrección' }));
  return screen.findByRole('button', { name: 'Confirmar corrección' });
}

describe('corrección integral de deuda', () => {
  it('revisa todos los cambios sin escribir y confirma una sola operación atómica', async () => {
    const api = makeApi(); const onApplied = vi.fn();
    const preview = api.previewMemberDuesCorrection.getMockImplementation();
    api.previewMemberDuesCorrection.mockImplementation(async payload => ({ ...await preview(payload),
      changes: { ...payload.changes, paymentPlan: { action: 'keep', value: { status: 'active', installments: [] } } },
    }));
    render(<MemberDuesCorrectionModal member={member} api={api} onApplied={onApplied} formatCurrency={String} />);
    const confirm = await writeDraft();
    expect(api.applyMemberDuesCorrection).not.toHaveBeenCalled();
    const changes = api.previewMemberDuesCorrection.mock.calls[0][0].changes;
    expect(changes.periods).toEqual([
      { dueOn: '2026-11-10', action: 'set', capital: 60000, amountMode: 'fixed' },
      { dueOn: '2026-12-10', action: 'set', capital: 65000, amountMode: 'fixed' },
    ]);
    expect(within(screen.getByRole('region', { name: 'Resultado de la corrección' })).getByText('125000')).toBeTruthy();
    fireEvent.click(confirm);
    await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
    expect(api.applyMemberDuesCorrection).toHaveBeenCalledExactlyOnceWith({ memberId: member.id, changes,
      expectedRevision: 'preview-v1', requestId: expect.any(String) });
    expect(screen.queryByRole('button', { name: 'Confirmar corrección' })).toBeNull();
  });

  it('al editar después de revisar exige un nuevo preview', async () => {
    const api = makeApi();
    render(<MemberDuesCorrectionModal member={member} api={api} />);
    await writeDraft();
    fireEvent.change(screen.getByLabelText(/Importe de Diciembre/), { target: { value: '64.000' } });
    expect(screen.queryByRole('button', { name: 'Confirmar corrección' })).toBeNull();
    expect(api.applyMemberDuesCorrection).not.toHaveBeenCalled();
  });

  it('bloquea una revisión vieja y conserva el borrador al actualizar la cuenta', async () => {
    const api = makeApi();
    const view = render(<MemberDuesCorrectionModal member={member} api={api} />);
    await writeDraft();
    events.revision += 1;
    view.rerender(<MemberDuesCorrectionModal member={member} api={api} />);
    await screen.findByText(/La cuenta recibió cambios/);
    expect(screen.queryByRole('button', { name: 'Confirmar corrección' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Revisar corrección' }).disabled).toBe(true);
    api.getMemberDuesCorrectionState.mockResolvedValue(makeState({ revision: 'account-v2', balance: 130000 }));
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar cuenta' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar corrección' }).disabled).toBe(false));
    expect(screen.getByLabelText(/Importe de Noviembre/).value).toBe('60.000');
    expect(screen.getByLabelText('Motivo de la corrección').value).toContain('Importes confirmados');
    expect(api.applyMemberDuesCorrection).not.toHaveBeenCalled();
  });

  it('rechaza un preview que detectó movimientos más recientes en servidor', async () => {
    const api = makeApi();
    const preview = api.previewMemberDuesCorrection.getMockImplementation();
    api.previewMemberDuesCorrection.mockImplementation(async payload => ({ ...await preview(payload), revision: 'preview-v2', sourceRevision: 'account-v2' }));
    render(<MemberDuesCorrectionModal member={member} api={api} />);
    fireEvent.change(await screen.findByLabelText('Motivo de la corrección'), { target: { value: 'Corrección documentada' } });
    fireEvent.change(screen.getByLabelText(/Importe de Noviembre/), { target: { value: '60000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Revisar corrección' }));
    await screen.findByText(/cambió durante la revisión/);
    expect(screen.queryByRole('button', { name: 'Confirmar corrección' })).toBeNull();
  });

  it('al actualizar descarta la reapertura de un mes recién pagado y conserva los otros cambios', async () => {
    const api = makeApi();
    const view = render(<MemberDuesCorrectionModal member={member} api={api} />);
    await writeDraft();
    events.revision += 1;
    view.rerender(<MemberDuesCorrectionModal member={member} api={api} />);
    const next = makeState({ revision: 'account-v2', coveredDueOns: ['2026-10-10', '2026-11-10'], periods: [
      { dueOn: '2026-11-10', capital: 70000, capitalOpen: 0, covered: true },
      { dueOn: '2026-12-10', capital: 70000, capitalOpen: 70000 },
    ] });
    api.getMemberDuesCorrectionState.mockResolvedValue(next);
    const preview = api.previewMemberDuesCorrection.getMockImplementation();
    api.previewMemberDuesCorrection.mockImplementation(async payload => ({ ...await preview(payload), revision: 'preview-v2', sourceRevision: 'account-v2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Actualizar cuenta' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar corrección' }).disabled).toBe(false));
    expect(screen.getByLabelText(/Importe de Noviembre/).disabled).toBe(true);
    expect(screen.getByLabelText(/Importe de Diciembre/).value).toBe('65.000');
    fireEvent.click(screen.getByRole('button', { name: 'Revisar corrección' }));
    await screen.findByRole('button', { name: 'Confirmar corrección' });
    expect(api.previewMemberDuesCorrection.mock.calls.at(-1)[0].changes.periods)
      .toEqual([{ dueOn: '2026-12-10', action: 'set', capital: 65000, amountMode: 'fixed' }]);
  });

  it('reintenta un fallo de conexión con la misma clave y no duplica la corrección', async () => {
    const api = makeApi();
    api.applyMemberDuesCorrection.mockRejectedValueOnce(new Error('Se perdió la conexión.'));
    render(<MemberDuesCorrectionModal member={member} api={api} />);
    fireEvent.click(await writeDraft());
    await screen.findByText('Se perdió la conexión.');
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar corrección' }));
    await screen.findByText('Corrección guardada y validada para el cobro.');
    expect(api.applyMemberDuesCorrection).toHaveBeenCalledTimes(2);
    expect(api.applyMemberDuesCorrection.mock.calls[0][0]).toEqual(api.applyMemberDuesCorrection.mock.calls[1][0]);
  });

  it('respeta permisos del servidor y no agrega un mes ya saldado', async () => {
    const api = makeApi();
    api.getMemberDuesCorrectionState.mockResolvedValue(makeState({ permissions: { canCorrect: true, canSetBalance: false } }));
    render(<MemberDuesCorrectionModal member={member} api={api} />);
    await screen.findByLabelText('Motivo de la corrección');
    expect(screen.queryByLabelText('Autorizar un nuevo saldo total de cuenta')).toBeNull();
    fireEvent.change(screen.getByLabelText('Agregar desde el mes'), { target: { value: '2026-10' } });
    fireEvent.change(screen.getByLabelText('Importe de los meses nuevos'), { target: { value: '40.000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar meses' }));
    await screen.findByText(/El rango incluye un mes saldado/);
    expect(screen.queryByLabelText(/Importe de Octubre/)).toBeNull();
    expect(api.previewMemberDuesCorrection).not.toHaveBeenCalled();
  });
});
