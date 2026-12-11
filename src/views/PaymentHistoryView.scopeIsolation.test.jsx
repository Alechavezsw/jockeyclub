// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PaymentHistoryView from './PaymentHistoryView';
import { setRuntimeTierCatalog } from '../domain/members/tiers';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { publishMemberDataChange } from '../data/memberDataEvents';

vi.mock('../hooks/useMemberDuesStanding', () => ({ useMemberDuesStanding: vi.fn() }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../data/memberDataEvents', async importOriginal => ({ ...await importOriginal(), publishMemberDataChange: vi.fn() }));
vi.mock('../components/MercadoPagoCheckout', () => ({
  default: ({ kind, amount, member, memberNumber, schedule, chargeScope, chargeBreakdown, creditApplied, disabled, onApproved }) => (
    <div data-testid={chargeScope === 'social_tenis' ? 'checkout-combined' : chargeScope === 'abono_tenis' ? 'checkout-tennis' : `checkout-${kind}`}
      data-amount={String(amount)}
      data-disabled={String(Boolean(disabled))}
      data-schedule={JSON.stringify(schedule || [])}
      data-scope={String(chargeScope || '')}
      data-credit={String(creditApplied || 0)}
      data-member-id={member?.id || ''}
      data-member-number={memberNumber || ''}
      data-breakdown={JSON.stringify(chargeBreakdown || null)}>
      <button type="button" onClick={() => onApproved?.()}>Acreditar prueba {chargeScope || kind}</button>
    </div>
  ),
}));

const dueOn = '2026-12-10';
function fixture({ socialPending = 70000, tennisPending = 12000, includeLedger = true } = {}) {
  const lines = [
    { id: 'fixture-social', memberNumber: 'fixture-portal', type: 'Cuota (SOCIO FAMILIAR)', date: '2026-12-01',
      amount: 70000, pending: socialPending, collected: 70000 - socialPending },
    { id: 'fixture-tennis', memberNumber: 'fixture-portal', type: 'Cuota (ABONO TENIS)', date: '2026-12-01',
      amount: 12000, pending: tennisPending, collected: 12000 - tennisPending },
  ];
  const amount = socialPending + tennisPending;
  return {
    id: 'fixture-portal-db-id',
    memberId: 'fixture-portal',
    name: 'Socio ficticio',
    tier: 'socio_familiar',
    status: 'active',
    cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
    outstandingBalance: amount,
    nextDueDate: dueOn,
    duesOpenPeriods: [{ dueOn, capital: 82000, capitalOpen: amount, lateBase: 0 }],
    ...(includeLedger ? { feeLedgerLines: lines } : {}),
    paymentHistory: [],
  };
}

function standin(member, { summary = {}, ...standing } = {}) {
  const amount = Number(member.outstandingBalance) || 0;
  useMemberDuesStanding.mockReturnValue({
    member, history: [], loading: false, pending: false, behind: false, lateLabel: '',
    ...standing,
    summary: {
      monthsBehind: 0, outstanding: amount, nextAmount: amount, quota: amount,
      dueDay: 10, chargeDue: dueOn, nextDue: dueOn, nextAccountDue: dueOn,
      debtMonths: [{ dueOn, capital: amount, capitalOpen: amount, payable: amount }],
      totalPaid: 0, paymentsCount: 0, lastPayment: null,
      ...summary,
    },
  });
  render(<PaymentHistoryView member={member} user={{ id: 'fixture-user' }} setCurrentView={() => {}} />);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-05T12:00:00-03:00'));
  setRuntimeTierCatalog([
    { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, sortOrder: 2 },
  ]);
});
afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('Portal del socio: cobrar solo cuota social', () => {
  it('explica un fallo de lectura y permite reintentar manteniendo el cobro bloqueado', () => {
    standin(fixture(), { pending: true, error: 'Consulta interrumpida' });
    expect(screen.getByRole('alert').textContent).toContain('No se pudo actualizar el estado de cuenta');
    expect(screen.getByTestId('checkout-dues').dataset.disabled).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(publishMemberDataChange).toHaveBeenCalledWith('refresh');
  });

  it('muestra el saldo de cuenta completo y conserva el QR de las cuotas documentadas', () => {
    vi.setSystemTime(new Date('2026-12-11T12:00:00-03:00'));
    const dueOns = ['2026-10-10', '2026-11-10', '2026-12-10'];
    const current = { ...fixture({ tennisPending: 0 }), cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 574000, nextDueDate: dueOns[0],
      duesOpenPeriods: dueOns.map(dueOn => ({ dueOn, capital: 70000, capitalOpen: 70000, lateBase: 70000 })),
      feeLedgerLines: [
        ...dueOns.map(dueOn => ({ date: dueOn, type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, collected: 0, pending: 70000 })),
        { type: 'Ajuste administrativo', amount: 364000, pending: 364000 },
      ] };
    standin(current, { behind: true, lateLabel: '3 meses', summary: {
      nextAmount: 231000, quota: 210000, surcharge: 21000, unallocated: 364000, monthsBehind: 3,
      chargeDue: dueOns[0], nextDue: dueOns[0], nextAccountDue: dueOns[0],
      debtMonths: dueOns.map(dueOn => ({ dueOn, capital: 70000, interest: 7000 })),
    } });
    expect(screen.getByText('Saldo de cuenta').closest('article').textContent).toContain('574.000');
    expect(screen.getByText('Cuotas para pagar').closest('article').textContent).toContain('231.000');
    expect(screen.getByTestId('checkout-dues').dataset.amount).toBe('231000');
    expect(JSON.parse(screen.getByTestId('checkout-dues').dataset.schedule).map(row => row.dueOn)).toEqual(dueOns);
  });

  it('un importe de cuota explícitamente cero no ofrece cobrar el saldo sin mes', () => {
    const current = { ...fixture({ tennisPending: 0 }), cuotaCategories: ['SOCIO FAMILIAR'],
      outstandingBalance: 120000, duesOpenPeriods: [], feeLedgerLines: [] };
    standin(current, { behind: true, summary: {
      nextAmount: 0, quota: 0, chargeDue: null, debtMonths: [], unallocated: 120000,
    } });
    expect(screen.getByText('Saldo de cuenta', { selector: 'span' }).closest('article').textContent).toContain('120.000');
    expect(screen.getByText('Cuotas para pagar').closest('article').textContent).toContain('Sin cuota abierta');
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
    expect(screen.queryByText('Pago a cuenta')).toBeNull();
  });

  it('mantiene visible un adicional del mes financiado y no lo incluye en el QR ordinario', () => {
    const current = fixture({ tennisPending: 0 });
    current.cuotaCategories = ['SOCIO FAMILIAR'];
    current.outstandingBalance = 160000;
    current.feeLedgerLines = [
      { id: 'fixture-original', date: '2026-11-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
      { id: 'fixture-added', date: '2026-11-15', type: 'Cuota (SOCIO FAMILIAR)', amount: 20000, pending: 20000, collected: 0 },
      { id: 'fixture-current', date: '2026-12-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
    ];
    current.duesOpenPeriods = [];
    current.familyReinstatementPlan = { id: 'fixture-formal-plan', memberId: current.id, status: 'active',
      accountBalance: 160000, outstandingAmount: 70000, remainingFinanced: 70000,
      coveredPeriods: [{ dueOn: '2026-11-10', amount: 70000, pending: 70000 }],
      ledgerSources: [{ id: 'fixture-original', pending: 70000 }], installments: [], unallocatedFinanced: 0 };
    standin(current);
    expect(screen.getByText(/20.000.*pendientes de conciliación/)).toBeTruthy();
    const qr = screen.getByTestId('checkout-dues');
    expect(qr.dataset.amount).toBe('70000');
    expect(JSON.parse(qr.dataset.schedule)).toEqual([expect.objectContaining({ dueOn, capital: 70000 })]);
  });

  it('desglosa $82.000: QR y adhesión social son $70.000, no incluyen tenis', () => {
    standin(fixture());
    const qr = screen.getByTestId('checkout-dues');
    expect(qr.dataset.amount).toBe('70000');
    const schedule = JSON.parse(qr.dataset.schedule);
    // En el período sintético (todavía sin vencer) lateBase puede ser 0:
    // lo que protege esta prueba es no sumar el abono de tenis al cronograma social.
    expect(schedule).toEqual([expect.objectContaining({ dueOn, capital: 70000 })]);
    const combined = screen.getByTestId('checkout-combined');
    expect(combined.dataset.amount).toBe('82000');
    expect(combined.dataset.scope).toBe('social_tenis');
    expect(JSON.parse(combined.dataset.breakdown).items).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'cuota_social', capital: 70000 }),
      expect.objectContaining({ scope: 'abono_tenis', capital: 12000 }),
    ]));
    // La adhesión se habilita recién cuando pague la cuota social.
    expect(screen.queryByTestId('checkout-subscription')).toBeNull();
  });

  it('si solo quedan $12.000 de tenis, no ofrece QR de cuota social', () => {
    standin(fixture({ socialPending: 0 }));
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
    expect(screen.queryByTestId('checkout-combined')).toBeNull();
    const checkout = screen.getByTestId('checkout-tennis');
    expect(checkout.dataset.amount).toBe('12000');
    expect(checkout.dataset.memberId).toBe('fixture-portal-db-id');
    expect(JSON.parse(checkout.dataset.breakdown).items).toEqual([
      { scope: 'abono_tenis', dueOn, capital: 12000, surcharge: 0 },
    ]);
    // La tarifa de adhesión sería social, pero el servidor desplegado aún
    // bloquea por saldo global. No dar un botón que fallará.
    expect(screen.queryByTestId('checkout-subscription')).toBeNull();
    expect(screen.getByText(/la adhesión todavía verifica el saldo global/i)).toBeTruthy();
    expect(screen.getByLabelText('Estado del abono de tenis').textContent).toContain('12.000');
  });

  it('permite pagar tenis respaldado por el libro aunque falte la etiqueta de categoría', () => {
    const current = fixture({ socialPending: 0 });
    current.cuotaCategories = ['SOCIO FAMILIAR'];
    standin(current);
    expect(screen.getByTestId('checkout-tennis').dataset.amount).toBe('12000');
    expect(screen.getByLabelText('Estado del abono de tenis').textContent).toContain('12.000');
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
  });

  it('al acreditar tenis solicita un refresco de ficha, historial y auxiliar del mismo socio', () => {
    const current = fixture({ socialPending: 0 });
    standin(current);
    fireEvent.click(screen.getByRole('button', { name: 'Acreditar prueba abono_tenis' }));
    expect(publishMemberDataChange).toHaveBeenCalledExactlyOnceWith('member_payments', {
      new: { member_id: current.id, member_number: current.memberId },
    });
    expect(screen.getByText(/Pago del abono de tenis acreditado/)).toBeTruthy();
  });

  it('el integrante conserva su ficha y credencial al pagar su propio abono', () => {
    const current = { ...fixture({ socialPending: 0 }), tier: 'grupo_familiar',
      cuotaCategories: ['GRUPO FAMILIAR', 'ABONO TENIS'], familyPrincipalNumber: 'otra-credencial',
      meta: { familyPrincipalNumber: 'otra-credencial', tennisBillingOwner: 'member' } };
    standin(current);
    const checkout = screen.getByTestId('checkout-tennis');
    expect(checkout.dataset.memberId).toBe(current.id);
    expect(checkout.dataset.memberNumber).toBe(current.memberId);
    expect(checkout.dataset.amount).toBe('12000');
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
  });

  it('un abono saldado muestra al día y no ofrece volver a pagarlo', () => {
    standin(fixture({ socialPending: 0, tennisPending: 0 }));
    expect(screen.getByLabelText('Estado del abono de tenis').textContent).toContain('Al día');
    expect(screen.queryByTestId('checkout-tennis')).toBeNull();
    expect(screen.queryByTestId('checkout-combined')).toBeNull();
  });

  it('exento de cuota social puede pagar el abono y ve sólo los meses ya liquidados de tenis', () => {
    const member = fixture({socialPending:0});
    member.tier='vitalicio';
    member.feeLedgerLines.push(
      {type:'Reserva cancha tenis',date:'2026-11-01',pending:5000},
      {type:'Cuota (ABONO TENIS)',date:'2027-01-01',pending:12000},
    );
    standin(member);
    const tennis=screen.getByTestId('checkout-tennis');
    expect(tennis.dataset.amount).toBe('12000');
    expect(JSON.parse(tennis.dataset.breakdown).items).toHaveLength(1);
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
    expect(screen.queryByTestId('checkout-combined')).toBeNull();
  });

  it('después del día 10, tenis pendiente no pone en mora la cuota social pagada', () => {
    vi.setSystemTime(new Date('2026-12-14T12:00:00-03:00'));
    standin(fixture({ socialPending: 0 }));
    expect(screen.getAllByText(/^Al día$/i).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
  });

  it('un pago parcial de social y el tenis juntos ofrece un único QR de $42.000', () => {
    standin(fixture({ socialPending: 30000 }));
    expect(screen.getByTestId('checkout-combined').dataset.amount).toBe('42000');
    const quote = JSON.parse(screen.getByTestId('checkout-combined').dataset.breakdown);
    expect(quote.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'cuota_social', capital: 30000 }),
      expect.objectContaining({ scope: 'abono_tenis', capital: 12000 }),
    ]));
  });

  it('si falta el libro por concepto, bloquea el pago y no inventa importes', () => {
    standin(fixture({ includeLedger: false }));
    expect(screen.getByRole('alert').textContent).toMatch(/falta el desglose/i);
    expect(screen.queryByTestId('checkout-dues')).toBeNull();
  });
});
