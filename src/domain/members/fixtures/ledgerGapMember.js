/**
 * Socia con un hueco en el libro: marzo a agosto (desglose LILA), octubre a diciembre
 * liquidados y septiembre sin línea. Datos ficticios con la forma del caso real.
 */
export const OPEN = [
  ['2026-03-10', 30000], ['2026-04-10', 30000], ['2026-05-10', 36000], ['2026-06-10', 36000],
  ['2026-07-10', 36000], ['2026-08-10', 36000], ['2026-10-10', 40000], ['2026-11-10', 40000],
  ['2026-12-10', 40000],
];

export const RECEIPT_DUE_ONS = OPEN.map(([dueOn]) => dueOn);

const line = (id, date, amount, source = 'liquidation', type = 'Cuota (SOCIO INDIVIDUAL)') => ({
  id, accountId: 'fca-test', memberNumber: '90001', date, type, description: '',
  amount, collected: 0, pending: amount, source,
});

export const LEDGER = [
  ...OPEN.slice(0, 6).map(([dueOn, amount]) => line(`lila-${dueOn}`, `${dueOn.slice(0, 7)}-01`, amount, 'lila')),
  ...OPEN.slice(6).map(([dueOn, amount]) => line(`liq-${dueOn}`, `${dueOn.slice(0, 7)}-01`, amount)),
  line('adj', '', 65600, 'connect_admin_reconciliation_20261123', 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)'),
];

/** Ficha del padrón: sin libro, como la recibe `recordDuesCollection` desde la caja. */
export function padronMember() {
  return {
    id: '00000000-0000-4000-8000-000000090001',
    memberId: '90001',
    memberNumber: '90001',
    name: 'Socia Hueco Septiembre',
    category: 'socio_individual',
    tier: 'socio_individual',
    status: 'active',
    outstandingBalance: 389600,
    unpaidCapital: 324000,
    unpaidSurcharges: 19600,
    nextDueDate: null,
    joinedAt: '2024-12-27',
    duesOpenPeriods: OPEN.map(([dueOn, capital]) => ({
      dueOn, capital, lateBase: dueOn >= '2026-10-10' ? capital : 0,
    })),
    paymentHistory: [],
  };
}

export const POS_PLANS = [{
  id: 'mc-6',
  label: 'Mastercard 6 cuotas',
  active: true,
  cardBrand: 'Mastercard',
  installments: 6,
  financingMode: 'issuer_keeps',
  allowOperatorOverride: true,
}];

export const TODAY = new Date('2026-12-10T12:00:00-03:00');

/** Lo que manda el modal: efectivo + Pago POS con la mora en el tramo POS. */
export function mixedPayload(total, surcharge, books = {}) {
  const posAmount = 300000;
  return {
    method: 'mixto',
    amount: total,
    today: TODAY,
    periodDueOns: RECEIPT_DUE_ONS,
    chargeScope: 'social',
    paymentPlans: POS_PLANS,
    ...books,
    paymentSplits: [
      { method: 'efectivo', amount: total - posAmount, capitalAmount: total - posAmount, surchargeAmount: 0 },
      {
        method: 'tarjeta',
        amount: posAmount,
        capitalAmount: posAmount - surcharge,
        surchargeAmount: surcharge,
        paymentPlanId: 'mc-6',
        paymentPlanLabel: 'Mastercard 6 cuotas',
        financingFixed: 54750,
        voucherAmount: posAmount + 54750,
        receiptName: 'Registro administrativo',
        receiptParse: { source: 'manual', amount: posAmount + 54750, reference: 'Registro administrativo' },
      },
    ],
  };
}
