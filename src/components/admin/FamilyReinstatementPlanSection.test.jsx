// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FamilyReinstatementPlanSection from './FamilyReinstatementPlanSection';
import { repos } from '../../data/bootstrap';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  collectFamilyReinstatementInstallment: vi.fn(), listMemberPayments: vi.fn(), getMember: vi.fn(),
} }));
vi.mock('../../domain/members/exportPaymentReceiptPdf', () => ({ downloadPaymentReceiptPdf: vi.fn() }));

const member = { id: '40000000-0000-4000-8000-000000000001', memberId: '99900100', name: 'Cuenta de prueba' };
const plan = { id: '40000000-0000-4000-8000-000000000002', memberId: member.id, status: 'active',
  outstandingAmount: 90000, remainingFinanced: 90000, overdueAmount: 0, nextDueOn: '2026-12-20',
  installments: [
    { id: '40000000-0000-4000-8000-000000000003', number: 1, dueOn: '2026-12-20', amount: 30000, paid: 0, pending: 30000 },
    { id: '40000000-0000-4000-8000-000000000004', number: 2, dueOn: '2027-01-20', amount: 60000, paid: 0, pending: 60000 },
  ],
};
const payment = { id: '40000000-0000-4000-8000-000000000005', receiptNumber: 'REC-PRUEBA-001', amount: 30000 };
const state = () => ({ plan, loading: false, error: '', ready: true, reload: vi.fn() });
beforeEach(() => {
  repos.collectFamilyReinstatementInstallment.mockResolvedValue({ payment, plan, balanceAfter: 60000, alreadyApplied: false });
  repos.getMember.mockResolvedValue(member);
  repos.listMemberPayments.mockResolvedValue([{ ...payment, date: '2026-12-09', method: 'efectivo' }]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('calendario y cobro real del convenio', () => {
  it('muestra calendario de sólo lectura en portal y nunca ofrece cobrarlo a un integrante', () => {
    const view = render(<FamilyReinstatementPlanSection member={member} planState={state()} selfService canCollect />);
    expect(screen.getByRole('region', { name: 'Calendario del plan' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cobrar cuota 1' })).toBeNull();
    view.rerender(<FamilyReinstatementPlanSection member={{ ...member, id: '40000000-0000-4000-8000-000000000099' }} planState={state()} canCollect />);
    expect(screen.queryByRole('button', { name: 'Cobrar cuota 1' })).toBeNull();
    expect(screen.getByText(/Convenio de la cuenta del titular/)).toBeTruthy();
  });
  it('cobra sólo una cuota con verificación y conserva recibo tras error de refresco', async () => {
    const planState = state();
    const onPaid = vi.fn().mockRejectedValue(new Error('Recarga interrumpida'));
    const view = render(<FamilyReinstatementPlanSection member={member} planState={planState} canCollect onPaid={onPaid} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar cuota 1' }));
    expect(screen.getByRole('button', { name: 'Registrar cuota cobrada' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Confirmo que recibí el efectivo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cuota cobrada' }));
    await screen.findByText(/Cobro registrado/);
    expect(repos.collectFamilyReinstatementInstallment).toHaveBeenCalledOnce();
    expect(repos.collectFamilyReinstatementInstallment.mock.calls[0][0]).toMatchObject({
      memberId: member.id, planId: plan.id, installmentId: plan.installments[0].id,
      expectedPending: 30000, payment: { method: 'efectivo', amount: 30000, verified: true },
    });
    await screen.findByText(/El cobro quedó registrado/);
    view.rerender(<FamilyReinstatementPlanSection member={member} planState={{ ...planState, ready: false, error: 'No se pudo actualizar el plan' }} canCollect onPaid={onPaid} />);
    expect(screen.getByText(/REC-PRUEBA-001/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cobrar cuota 1' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Descargar recibo' }));
    await waitFor(() => expect(downloadPaymentReceiptPdf).toHaveBeenCalledOnce());
    expect(downloadPaymentReceiptPdf.mock.calls[0][0].payment).toMatchObject({ id: payment.id, date: '2026-12-09' });
    expect(repos.collectFamilyReinstatementInstallment).toHaveBeenCalledOnce();
  });
  it('reintenta una respuesta incierta con el mismo identificador y MP no acepta verificación manual', async () => {
    repos.collectFamilyReinstatementInstallment.mockRejectedValueOnce(new Error('Respuesta interrumpida'));
    render(<FamilyReinstatementPlanSection member={member} planState={state()} canCollect />);
    fireEvent.click(screen.getByRole('button', { name: 'Cobrar cuota 1' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Medio de pago' }), { target: { value: 'mercadopago' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Número de operación de Mercado Pago' }), { target: { value: '123456789' } });
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cuota cobrada' }));
    await screen.findByText('Respuesta interrumpida');
    const first = repos.collectFamilyReinstatementInstallment.mock.calls[0][0];
    fireEvent.click(screen.getByRole('button', { name: 'Registrar cuota cobrada' }));
    await screen.findByText(/Cobro registrado/);
    expect(repos.collectFamilyReinstatementInstallment.mock.calls[1][0]).toEqual(first);
    expect(first.payment).toEqual({ method: 'mercadopago', amount: 30000, reference: '123456789', verified: false });
  });
});
