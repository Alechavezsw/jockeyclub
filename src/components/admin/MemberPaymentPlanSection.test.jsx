// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MemberPaymentPlanSection from './MemberPaymentPlanSection';
import { repos } from '../../data/bootstrap';
import { publishMemberDataChange } from '../../data/memberDataEvents';

const correction = vi.hoisted(() => ({ props: null }));

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: { listMemberPaymentPlan: vi.fn(), saveMemberPaymentPlan: vi.fn() } }));
vi.mock('./MemberDuesCorrectionModal', () => ({ default: props => {
  correction.props = props;
  return <p>Editor integral de deuda</p>;
} }));

const member = { id: 'member-plan-fixture', memberId: '99900555', name: 'Socia de prueba', status: 'active', tier: 'socio_individual' };
const plan = { id: 'plan-fixture', status: 'active', origin: 'previo', installments: [
  { dueOn: '2026-08-10', label: 'Agosto 2026', capital: 40000, payable: 40000, paid: 0, linkedToDues: true },
] };

beforeEach(() => { repos.listMemberPaymentPlan.mockResolvedValue(plan); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it('refresca el plan del mismo socio y conserva el borrador de administración', async () => {
  render(<MemberPaymentPlanSection member={member} formatCurrency={String} canEdit />);
  await screen.findByText('Agosto 2026');
  fireEvent.change(screen.getByLabelText('Mes'), { target: { value: '2027-01' } });
  fireEvent.change(screen.getByLabelText('Importe'), { target: { value: '40000' } });
  repos.listMemberPaymentPlan.mockResolvedValue({ ...plan, installments: [...plan.installments,
    { dueOn: '2026-09-10', label: 'Septiembre 2026', capital: 40000, payable: 40000, paid: 0, linkedToDues: true },
  ] });
  publishMemberDataChange('member_payment_plans', { new: { member_id: member.id } });
  await screen.findByText('Septiembre 2026');
  expect(screen.getByLabelText('Mes').value).toBe('2027-01');
  expect(screen.getByLabelText('Importe').value).toBe('40000');
  repos.listMemberPaymentPlan.mockResolvedValue(null);
  publishMemberDataChange('member_payment_plans', { old: { member_id: member.id } });
  await screen.findByText('Esta ficha todavía no tiene plan de pagos.');
  expect(screen.queryByRole('table')).toBeNull();
  await waitFor(() => expect(repos.listMemberPaymentPlan).toHaveBeenCalledTimes(3));
});

it('revisa el plan junto con la deuda y no hace una escritura directa del plan', async () => {
  render(<MemberPaymentPlanSection member={member} formatCurrency={String} canEdit />);
  await screen.findByText('Agosto 2026');
  fireEvent.change(screen.getByLabelText('Mes'), { target: { value: '2026-09' } });
  fireEvent.change(screen.getByLabelText('Importe'), { target: { value: '40.000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar plan y deuda' }));
  expect(screen.getByText('Editor integral de deuda')).toBeTruthy();
  expect(correction.props.member.id).toBe(member.id);
  expect(correction.props.initialChanges.paymentPlan).toMatchObject({ action: 'replace', value: {
    installments: [{ dueOn: '2026-09-10', payable: 40000, paid: 0, linkedToDues: true }],
  } });
  expect(repos.saveMemberPaymentPlan).not.toHaveBeenCalled();
});

it('un perfil sin permiso sólo consulta el plan', async () => {
  render(<MemberPaymentPlanSection member={member} formatCurrency={String} />);
  await screen.findByText('Agosto 2026');
  expect(screen.queryByRole('button', { name: 'Revisar plan y deuda' })).toBeNull();
  expect(screen.queryByLabelText('Mes')).toBeNull();
});

it('un plan ausente confirmado por la lectura final no recupera el plan anterior de la respuesta', async () => {
  render(<MemberPaymentPlanSection member={member} formatCurrency={String} canEdit />);
  await screen.findByText('Agosto 2026');
  fireEvent.change(screen.getByLabelText('Mes'), { target: { value: '2026-09' } });
  fireEvent.change(screen.getByLabelText('Importe'), { target: { value: '40000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar plan y deuda' }));
  await act(async () => correction.props.onApplied({ state: { member: { ...member, duesPaymentPlan: null }, paymentPlan: plan } }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.getByText('Esta ficha todavía no tiene plan de pagos.')).toBeTruthy();
});
