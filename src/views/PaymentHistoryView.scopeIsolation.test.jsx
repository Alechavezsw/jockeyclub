// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import PaymentHistoryView from './PaymentHistoryView';
import { setRuntimeTierCatalog } from '../domain/members/tiers';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';

vi.mock('../hooks/useMemberDuesStanding', () => ({ useMemberDuesStanding: vi.fn() }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../components/MercadoPagoCheckout', () => ({
  default: ({ kind, amount, schedule, chargeScope, chargeBreakdown, creditApplied }) => (
    <div data-testid={chargeScope === 'social_tenis' ? 'checkout-combined' : chargeScope === 'abono_tenis' ? 'checkout-tennis' : `checkout-${kind}`}
      data-amount={String(amount)}
      data-schedule={JSON.stringify(schedule || [])}
      data-scope={String(chargeScope || '')}
      data-credit={String(creditApplied || 0)}
      data-breakdown={JSON.stringify(chargeBreakdown || null)} />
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

function standin(member) {
  const amount = Number(member.outstandingBalance) || 0;
  useMemberDuesStanding.mockReturnValue({
    member, history: [], loading: false, pending: false, behind: false, lateLabel: '',
    summary: {
      monthsBehind: 0, outstanding: amount, nextAmount: amount, quota: amount,
      dueDay: 10, chargeDue: dueOn, nextDue: dueOn, nextAccountDue: dueOn,
      debtMonths: [{ dueOn, capital: amount, capitalOpen: amount, payable: amount }],
      totalPaid: 0, paymentsCount: 0, lastPayment: null,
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
    expect(JSON.parse(checkout.dataset.breakdown).items).toEqual([
      { scope: 'abono_tenis', dueOn, capital: 12000, surcharge: 0 },
    ]);
    // La tarifa de adhesión sería social, pero el servidor desplegado aún
    // bloquea por saldo global. No dar un botón que fallará.
    expect(screen.queryByTestId('checkout-subscription')).toBeNull();
    expect(screen.getByText(/la adhesión todavía verifica el saldo global/i)).toBeTruthy();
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
