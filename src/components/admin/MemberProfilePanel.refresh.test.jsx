// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MemberProfilePanel from './MemberProfilePanel';
import { repos } from '../../data/bootstrap';
import { publishMemberDataChange } from '../../data/memberDataEvents';
import { downloadMemberFichaPdf } from '../../domain/members/exportMemberFichaPdf';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/bootstrap', () => ({ repos: {
  getMember: vi.fn(), getLilaDeudaAnterior: vi.fn(), getLilaGrupoFamiliar: vi.fn(), listHouseholdByPrincipal: vi.fn(),
  listFeeLedgerLinesByMemberNumber: vi.fn(), listFrozenDuesAgreement: vi.fn(), listMemberPaymentPlan: vi.fn(),
  listDuesPeriodAdjustments: vi.fn(), listSettledSocialDueOns: vi.fn(), getFamilyReinstatementPlan: vi.fn(),
} }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ roles: [], role: 'secretaria', user: null }), useOptionalAuth: () => null }));
vi.mock('../../hooks/usePoolGateHolder', () => ({ usePoolGateHolder: () => ({ ready: true, holder: null }) }));
vi.mock('../../hooks/useFamilyReinstatementPlan', () => ({ useFamilyReinstatementPlan: () => ({ ready: true, plan: null }) }));
vi.mock('../../hooks/useSnapshots', () => ({ default: () => ({ version: 0 }) }));
vi.mock('../../domain/members/exportMemberFichaPdf', () => ({ downloadMemberFichaPdf: vi.fn() }));

const member = { id: 'profile-fixture', memberId: '99900555', name: 'Socio de prueba', status: 'active', tier: 'socio_familiar',
  cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 583000 };
const periods = ['2026-10-10', '2026-11-10', '2026-12-10'].map(dueOn => ({ dueOn, capital: 70000, lateBase: 70000 }));
const fresh = { ...member, outstandingBalance: 574000, unpaidCapital: 210000, duesOpenPeriods: periods,
  paymentHistory: [], phone: '2640000000', meta: {} };
const ledger = [...periods.map((period, index) => ({ id: `period-${index}`, date: period.dueOn, type: 'Cuota', amount: 70000, pending: 70000, collected: 0 })),
  { id: 'historical', type: 'Ajuste administrativo', amount: 364000, pending: 364000, collected: 0 }];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
  setRuntimeTierCatalog([{ id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true }]);
  repos.getMember.mockResolvedValue(fresh);
  repos.getLilaDeudaAnterior.mockResolvedValue(null);
  repos.getLilaGrupoFamiliar.mockResolvedValue(null);
  repos.listHouseholdByPrincipal.mockResolvedValue([]);
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue(ledger);
  repos.listFrozenDuesAgreement.mockResolvedValue(null);
  repos.listMemberPaymentPlan.mockResolvedValue(null);
  repos.listDuesPeriodAdjustments.mockResolvedValue([]);
  repos.listSettledSocialDueOns.mockResolvedValue([]);
  repos.getFamilyReinstatementPlan.mockResolvedValue(null);
});
afterEach(() => { cleanup(); delete Element.prototype.scrollIntoView; delete repos.getMemberFinancialSnapshot; vi.resetAllMocks(); vi.useRealTimers(); setRuntimeTierCatalog(null); });

function openProfile() {
  render(<MemoryRouter><MemberProfilePanel member={member} members={[member]} onBack={vi.fn()}
    updateMember={vi.fn()} formatCurrency={String} /></MemoryRouter>);
}

it('lee todos los libros de una misma snapshot y no usa la lectura fragmentada cuando está disponible', async () => {
  repos.getMemberFinancialSnapshot = vi.fn(async () => ({ ...fresh, feeLedgerLines: ledger,
    duesPeriodAdjustments: [], frozenDuesAgreement: null, duesPaymentPlan: null, settledSocialDueOns: [],
    familyReinstatementPlan: null, financialRevision: 'snapshot-v1' }));
  openProfile();
  await waitFor(() => expect(document.querySelector('.mp-balance-value').textContent).toBe('574000'));
  expect(repos.getMemberFinancialSnapshot).toHaveBeenCalledWith(member.id);
  expect(repos.getMember).not.toHaveBeenCalled();
  expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Descargar ficha PDF' }));
  await waitFor(() => expect(downloadMemberFichaPdf).toHaveBeenCalledOnce());
  expect(repos.getFamilyReinstatementPlan).not.toHaveBeenCalled();
});

it('un fallo de snapshot se muestra sin recuperar cuotas de una lectura parcial', async () => {
  repos.getMemberFinancialSnapshot = vi.fn(async () => { throw new Error('No se pudo verificar la cuenta completa.'); });
  openProfile();
  await screen.findByText('No se pudo verificar la cuenta completa.');
  expect(repos.getMember).not.toHaveBeenCalled();
  expect(repos.listFeeLedgerLinesByMemberNumber).not.toHaveBeenCalled();
});

it('muestra saldo oficial y cuotas documentadas separados y refresca la misma ficha sin borrar la edición', async () => {
  openProfile();
  await waitFor(() => expect(document.querySelector('.mp-balance-value').textContent).toBe('574000'));
  const account = screen.getByLabelText('Estado de cuota y pileta');
  expect(within(account).getByText('Saldo de cuenta')).toBeTruthy();
  expect(within(account).getByText('3 meses documentados · Cuotas a cobrar 231000')).toBeTruthy();
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Secciones del perfil' })).getByRole('button', { name: 'Editar' }));
  fireEvent.change(screen.getByDisplayValue(member.name), { target: { value: 'Borrador en curso' } });
  repos.getMember.mockResolvedValue({ ...fresh, outstandingBalance: 565000, phone: '2641111111',
    meta: { cuotasLedgerStatus: 'Conciliado administrativamente: corrección nueva' } });
  publishMemberDataChange('members', { new: { id: member.id } });
  await waitFor(() => expect(document.querySelector('.mp-balance-value').textContent).toBe('565000'));
  expect(screen.getByDisplayValue('Borrador en curso')).toBeTruthy();
  expect(screen.getByText(/corrección nueva/)).toBeTruthy();
  expect(repos.getMember).toHaveBeenCalledTimes(2);
});

it('al descargar vuelve a consultar la ficha y exporta vacíos y null actuales', async () => {
  openProfile();
  const button = screen.getByRole('button', { name: 'Descargar ficha PDF' });
  await waitFor(() => expect(button.disabled).toBe(false));
  repos.getMember.mockResolvedValue({ ...fresh, outstandingBalance: 0, duesOpenPeriods: [], unpaidCapital: 0 });
  repos.listFeeLedgerLinesByMemberNumber.mockResolvedValue([]);
  fireEvent.click(button);
  await waitFor(() => expect(downloadMemberFichaPdf).toHaveBeenCalledOnce());
  expect(downloadMemberFichaPdf.mock.calls[0][0]).toMatchObject({
    outstandingBalance: 0, duesOpenPeriods: [], feeLedgerLines: [], frozenDuesAgreement: null, duesPaymentPlan: null,
  });
  expect(repos.getMember).toHaveBeenCalledTimes(2);
});
