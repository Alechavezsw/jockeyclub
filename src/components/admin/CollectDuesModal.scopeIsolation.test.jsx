// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

// Staging de frontend: solo datos sintéticos y ninguna conexión a Supabase.
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));
vi.mock('../../data/storage', () => ({
  uploadDuesReceipt: vi.fn(),
  signedDuesReceiptUrl: vi.fn(async () => null),
}));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));
vi.mock('../MercadoPagoCheckout', () => ({
  default: ({ kind, amount, chargeScope, chargeBreakdown, creditApplied, disabled }) => (
    <div data-testid="mp-combined-props"
      data-disabled={String(disabled)}
      data-kind={kind}
      data-amount={String(amount)}
      data-scope={String(chargeScope)}
      data-credit={String(creditApplied)}
      data-breakdown={JSON.stringify(chargeBreakdown || null)} />
  ),
}));

function fixture() {
  const dueOn = `${new Date().toISOString().slice(0, 7)}-10`;
  return {
    memberId: 'test-scope-social-tenis',
    memberNumber: 'test-scope-social-tenis',
    name: 'Socio sintético con cuota y tenis',
    status: 'active',
    tier: 'socio_familiar',
    cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
    outstandingBalance: 82000,
    nextDueDate: dueOn,
    duesOpenPeriods: [{ dueOn, capital: 82000, capitalOpen: 82000, lateBase: 0 }],
    feeLedgerLines: [
      { date: `${dueOn.slice(0, 7)}-01`, type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
      { date: `${dueOn.slice(0, 7)}-01`, type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 },
    ],
    paymentHistory: [],
  };
}

const fmt = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;
const periods = () => {
  const inputs = screen.getAllByRole('checkbox');
  const social = inputs.find((input) => /Cuota social/i.test(input.closest('label')?.textContent || ''));
  const tennis = inputs.find((input) => /Abono tenis/i.test(input.closest('label')?.textContent || ''));
  return { social, tennis };
};

beforeEach(() => {
  setRuntimeTierCatalog([
    { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
    { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, sortOrder: 2 },
  ]);
});
afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
});

describe('Caja: varios conceptos, una operación y un recibo', () => {
  it('por defecto selecciona social y tenis; se pueden cobrar juntos', async () => {
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    const { social, tennis } = periods();
    expect(social).toBeDefined();
    expect(tennis).toBeDefined();
    expect(social.checked).toBe(true);
    expect(tennis.checked).toBe(true);
    fireEvent.click(tennis);
    await waitFor(() => {
      expect(tennis.checked).toBe(false);
      expect(social.checked).toBe(true);
    });
  });

  it.each([12000, 24000])('cobra $%i de tenis del auxiliar aunque falte la categoría y la cuota esté paga', async (pending) => {
    const member = fixture();
    member.cuotaCategories = ['SOCIO FAMILIAR'];
    member.outstandingBalance = pending;
    member.feeLedgerLines[0].collected = 70000;
    member.feeLedgerLines[0].pending = 0;
    Object.assign(member.feeLedgerLines[1], { amount: pending, pending });
    member.duesOpenPeriods = [{ dueOn: member.nextDueDate, capital: 70000 + pending, capitalOpen: pending }];

    const onConfirm = vi.fn();
    render(<CollectDuesModal member={member} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt} />);
    await screen.findByText(/^Meses del recibo$/i);
    expect(screen.queryByText(/Tenis pendiente de revisión/)).toBeNull();
    expect(screen.queryByText(/^Al día$/i)).toBeNull();
    const cobrar = screen.getByRole('button', { name: /Acreditar efectivo/i });
    expect(cobrar.disabled).toBe(false);
    fireEvent.click(cobrar);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ amount: pending, chargeScope: 'abono_tenis', periodDueOns: [member.nextDueDate] });
  });

  it('permite separar la cuota del abono documentado aunque falte la categoría de tenis', async () => {
    const member = fixture();
    member.cuotaCategories = ['SOCIO FAMILIAR'];
    const onConfirm = vi.fn();
    render(<CollectDuesModal member={member} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt} />);
    await screen.findByText(/^Meses del recibo$/i);
    expect(screen.queryByText(/Tenis pendiente de revisión/)).toBeNull();
    fireEvent.click(periods().tennis);
    fireEvent.click(screen.getByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const payment = onConfirm.mock.calls[0][0];
    expect(payment.chargeScope).toBe('social');
    expect(payment.amount - (payment.surcharge || 0)).toBe(70000);
    expect(payment.tennisPeriodDueOns).toBeUndefined();
  });

  it('envía un único cobro con el total y el desglose de conceptos', async () => {
    const onConfirm = vi.fn(async () => {});
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(screen.getByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const payload = onConfirm.mock.calls[0][0];
    expect(payload.amount).toBe(82000);
    expect(payload.chargeScope).toBe('all');
    expect(payload.periodDueOns).toEqual([`${new Date().toISOString().slice(0, 7)}-10`]);
    expect(payload.tennisPeriodDueOns).toEqual([`${new Date().toISOString().slice(0, 7)}-10`]);
  });

  it('envía a Mercado Pago un QR único de $82.000 con cuota y tenis desglosados', async () => {
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(screen.getByRole('radio', { name: /^MP$/i }));
    const data = screen.getByTestId('mp-combined-props');
    expect(data.dataset.kind).toBe('dues');
    expect(data.dataset.scope).toBe('social_tenis');
    expect(data.dataset.amount).toBe('82000');
    expect(data.dataset.credit).toBe('0');
    const quote = JSON.parse(data.dataset.breakdown);
    expect(quote.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'cuota_social', capital: 70000 }),
      expect.objectContaining({ scope: 'abono_tenis', capital: 12000, surcharge: 0 }),
    ]));
    expect(quote.items).toHaveLength(2);
  });

  it('envía el QR de tenis con su período y sin mora ni crédito social', async () => {
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(periods().social);
    fireEvent.click(screen.getByRole('radio', { name: /^MP$/i }));
    const checkout = screen.getByTestId('mp-combined-props');
    expect(checkout.dataset).toMatchObject({scope:'abono_tenis', amount:'12000', credit:'0', disabled:'false'});
    expect(JSON.parse(checkout.dataset.breakdown).items).toEqual([
      {scope:'abono_tenis', dueOn:fixture().nextDueDate, capital:12000, surcharge:0},
    ]);
  });

  it('permite generar el QR deportivo de un vitalicio', async () => {
    const member = fixture();
    member.tier = 'vitalicio';
    member.cuotaCategories = ['VITALICIO','ABONO TENIS'];
    member.outstandingBalance = 12000;
    member.feeLedgerLines[0].pending = 0;
    member.duesOpenPeriods = [];
    render(<CollectDuesModal member={member} onClose={() => {}} onConfirm={async () => {}} formatCurrency={fmt} />);
    fireEvent.click(await screen.findByRole('radio', { name: /^MP$/i }));
    await waitFor(() => expect(screen.getByTestId('mp-combined-props').dataset).toMatchObject({
      scope:'abono_tenis', amount:'12000', disabled:'false',
    }));
  });

  it('al registrar tenis envía solo abono_tenis y su período', async () => {
    const onConfirm = vi.fn(async () => {});
    render(<CollectDuesModal
      member={fixture()} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt}
    />);
    await screen.findByText(/^Meses del recibo$/i);
    fireEvent.click(periods().social);
    fireEvent.click(screen.getByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    const payment = onConfirm.mock.calls[0][0];
    expect(payment.chargeScope).toBe('abono_tenis');
    expect(payment.tennisPeriodDueOns).toBeUndefined();
    expect(payment.periodDueOns).toEqual([`${new Date().toISOString().slice(0, 7)}-10`]);
  });

  it('el escritorio de tenis conserva al integrante dueño del cargo sin traer la cuota social del titular', async () => {
    const principal = { ...fixture(), memberId: '7000', memberNumber: '7000', name: 'Titular sintético', cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 70000, feeLedgerLines: [fixture().feeLedgerLines[0]] };
    const child = { ...fixture(), memberId: '7001', memberNumber: '7001', name: 'Integrante sintético', familyPrincipalNumber: '7000', tier: 'familiar', tennisBillingOwner: 'member', cuotaCategories: ['ABONO TENIS'], outstandingBalance: 12000, feeLedgerLines: [fixture().feeLedgerLines[1]], duesOpenPeriods: [] };
    const onConfirm = vi.fn();
    render(<CollectDuesModal member={child} members={[principal, child]} chargeScope="abono_tenis" onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt} />);
    fireEvent.click(await screen.findByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ amount: 12000, chargeScope: 'abono_tenis', feeLedgerLines: child.feeLedgerLines });
    expect(screen.queryByText('Titular sintético')).toBeNull();
    expect(principal.outstandingBalance).toBe(70000);
  });
});

it('Caja no muestra ni cobra los $259.000 sin período de la cuenta de prueba', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-09T15:00:00-03:00'));
  try {
    const member = { ...fixture(), cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 469000,
      nextDueDate: '2026-10-10', duesOpenPeriods: ['10','11','12'].map(month => ({
        dueOn: `2026-${month}-10`, capital: 70000, capitalOpen: 70000, lateBase: 70000,
      })), feeLedgerLines: [
        ...['10','11','12'].map(month => ({ date: `2026-${month}-01`, type: 'Cuota (SOCIO FAMILIAR)',
          amount: 70000, pending: 70000, collected: 0 })),
        { type: 'Ajuste administrativo', source: 'connect_admin_reconciliation_20261123', amount: 259000, pending: 259000 },
      ] };
    const onConfirm = vi.fn(async () => {});
    render(<CollectDuesModal member={member} onClose={() => {}} onConfirm={onConfirm} formatCurrency={fmt} />);
    await screen.findByText(/^Meses del recibo$/i);
    expect(screen.queryByText(/Saldo histórico pendiente de conciliación/i)).toBeNull();
    expect(screen.queryByText(/No es una cuota\. No entra en este cobro/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Acreditar efectivo/i }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm.mock.calls[0][0]).toMatchObject({
      amount: 224000, periodDueOns: ['2026-10-10', '2026-11-10', '2026-12-10'],
    });
    expect(member.outstandingBalance).toBe(469000);
  } finally { vi.useRealTimers(); }
});
