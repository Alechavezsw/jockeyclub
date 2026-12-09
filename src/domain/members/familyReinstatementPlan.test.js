import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ordinaryDuesMember, familyPlanPaymentError } from './familyReinstatementPlan';
import { choicesForCollection, collectionPeriodChoices, collectionTennisPeriodChoices } from './dues';
import { collectionPreview, duesCollectionGate, payMemberDues, recordDuesCollection } from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';

vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: false, supabase: null }));

const MEMBER_ID = '10000000-0000-4000-8000-000000000001';
const PLAN_ID = '10000000-0000-4000-8000-000000000002';
const NOW = new Date('2026-12-05T12:00:00-03:00');
const line = (date, pending, extra = {}) => ({ id: `${date || 'unallocated'}:${extra.type || 'social'}`, date, type: 'Cuota (SOCIO FAMILIAR)', amount: pending, pending, collected: 0, ...extra });
const plan = (extra = {}) => ({
  id: PLAN_ID, memberId: MEMBER_ID, status: 'active', originalAmount: 110000,
  outstandingAmount: 110000, remainingFinanced: 110000, accountBalance: 180000,
  unallocatedFinanced: 40000, coveredPeriods: [{ dueOn: '2026-11-10', amount: 70000, pending: 70000 }],
  ledgerSources: [{ id: '2026-11-01:social', pending: 70000 }, { id: 'unallocated:AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', pending: 40000 }],
  installments: [{ id: '10000000-0000-4000-8000-000000000003', number: 1, dueOn: '2026-12-20', amount: 110000, paid: 0, pending: 110000 }],
  ...extra,
});
const member = (extra = {}) => ({
  id: MEMBER_ID, memberId: 'fixture-family-plan', name: 'Cuenta de prueba', status: 'active',
  tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 180000,
  unpaidCapital: 180000, nextDueDate: '2026-12-10', paymentHistory: [],
  feeLedgerLines: [line('2026-11-01', 70000), line('2026-12-01', 70000),
    line(null, 40000, { type: 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', source: 'connect_admin_reconciliation_20261123' })],
  duesOpenPeriods: [
    { dueOn: '2026-11-10', capital: 70000, capitalOpen: 70000, lateBase: 70000 },
    { dueOn: '2026-12-10', capital: 70000, capitalOpen: 70000, lateBase: 70000 },
  ],
  familyReinstatementPlan: plan(), ...extra,
});

beforeEach(() => setRuntimeTierCatalog([
  { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true },
  { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, isActive: true },
]));
afterEach(() => setRuntimeTierCatalog(null));

describe('plan formal y cuotas ordinarias', () => {
  it('excluye originales financiados y conserva la cuota nueva sin alterar la cuenta ni fingir pagos', () => {
    const original = member();
    const snapshot = structuredClone(original);
    const view = ordinaryDuesMember(original);
    expect(view.outstandingBalance).toBe(70000);
    expect(view.feeLedgerLines.map(row => row.pending)).toEqual([0, 70000, 0]);
    expect(view.feeLedgerLines.map(row => row.collected)).toEqual([0, 0, 0]);
    expect(collectionPeriodChoices(original, NOW, { chargeScope: 'social' })).toEqual([
      expect.objectContaining({ dueOn: '2026-12-10', capital: 70000 }),
    ]);
    expect(collectionPreview(original, NOW, { chargeScope: 'social' }).cash).toBe(70000);
    expect(original).toEqual(snapshot);
    expect(ordinaryDuesMember(view)).toBe(view);
  });

  it('conserva una adición del mismo mes sin inflarla de nuevo a tarifa completa', () => {
    const original = member({
      outstandingBalance: 200000,
      unpaidCapital: 200000,
      familyReinstatementPlan: plan({ accountBalance: 200000 }),
      feeLedgerLines: [line('2026-11-01', 90000), line('2026-12-01', 70000)],
      duesOpenPeriods: [],
    });
    const rows = collectionPeriodChoices(original, NOW, { chargeScope: 'social' });
    expect(rows).toEqual([
      expect.objectContaining({ dueOn: '2026-11-10', capital: 20000, partial: true, applied: 0 }),
      expect.objectContaining({ dueOn: '2026-12-10', capital: 70000 }),
    ]);
    const separateLine = { ...original, feeLedgerLines: [line('2026-11-01', 70000), line('2026-11-15', 20000), line('2026-12-01', 70000)] };
    expect(collectionPeriodChoices(separateLine, NOW, { chargeScope: 'social' })[0]).toMatchObject({ dueOn: '2026-11-10', capital: 20000 });
    expect(rows[0]).toMatchObject({ reinstatementCollectionHold: true, needsReview: true });
    expect(choicesForCollection(original, NOW, { chargeScope: 'social' }).some(row => row.dueOn === '2026-11-10')).toBe(false);
    expect(collectionPreview(original, NOW, { chargeScope: 'social' }).cash).toBe(70000);
    expect(() => collectionPreview(original, NOW, { chargeScope: 'social', periodDueOns: ['2026-11-10'] })).toThrow(/conciliar/);
    const paid = recordDuesCollection(original, { method: 'efectivo', amount: 70000, today: NOW,
      chargeScope: 'social', periodDueOns: ['2026-12-10'] });
    expect(paid.member.outstandingBalance).toBe(130000);
    expect(paid.member.duesOpenPeriods).toEqual([expect.objectContaining({ dueOn: '2026-11-10', capitalOpen: 90000 })]);
    const implicit = payMemberDues(original, { method: 'efectivo', today: NOW, chargeScope: 'social' });
    expect(implicit.payment.amount).toBe(70000);
    expect(implicit.member.outstandingBalance).toBe(130000);
    expect(() => payMemberDues(original, { method: 'efectivo', amount: 90000, today: NOW, chargeScope: 'social' })).toThrow(/supera/);
    const heldOnly = { ...original, outstandingBalance: 130000, unpaidCapital: 130000, nextDueDate: '2026-11-10',
      familyReinstatementPlan: plan({ accountBalance: 130000 }), feeLedgerLines: [line('2026-11-01', 90000)] };
    expect(() => payMemberDues(heldOnly, { method: 'efectivo', today: NOW, chargeScope: 'social' })).toThrow(/No hay saldo/);
  });

  it('no vuelve a ofrecer corte, fecha vieja, histórico o acuerdo congelado cubiertos por el plan', () => {
    const original = member({
      outstandingBalance: 110000, unpaidCapital: 110000, nextDueDate: '2026-11-10',
      familyReinstatementPlan: plan({ accountBalance: 110000 }),
      feeLedgerLines: [line('2026-11-01', 70000)],
      duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000, capitalOpen: 70000 }],
      frozenDuesAgreement: { status: 'active', periods: [{ dueOn: '2026-11-10', capitalAuthorized: 70000, capitalOpen: 70000 }] },
      duesPaymentPlan: { status: 'active', installments: [{ dueOn: '2026-11-10', capital: 70000, payable: 70000, paid: 0 }] },
      duesPeriodAdjustments: [{ id: 'fixture-adjustment', dueOn: '2026-11-10', action: 'set', capital: 70000 }],
      lilaDeudaCorte: { capital: 110000, total: 110000 },
      accessinHistory: [['fixture-family-plan', '2026-11-01', 'Cuota', 'Noviembre del 2026', 70000]],
    });
    expect(collectionPeriodChoices(original, NOW, { chargeScope: 'social' })).toEqual([]);
    expect(collectionPreview(original, NOW, { chargeScope: 'social' }).cash).toBe(0);
    expect(duesCollectionGate(original, { amount: 110000, paidOn: NOW }).blocked).toBe(true);
  });

  it('preserva el abono de tenis aunque todo el capital social esté financiado', () => {
    const original = member({
      cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'], outstandingBalance: 122000,
      familyReinstatementPlan: plan({ accountBalance: 122000 }),
      feeLedgerLines: [line('2026-11-01', 70000), line('2026-12-01', 12000, { type: 'Cuota (ABONO TENIS)' })],
      duesOpenPeriods: [],
    });
    const view = ordinaryDuesMember(original);
    expect(view.feeLedgerLines[1].pending).toBe(12000);
    expect(collectionTennisPeriodChoices(view, NOW).reduce((sum, row) => sum + row.capital, 0)).toBe(12000);
    expect(collectionPeriodChoices(original, NOW, { chargeScope: 'social' })).toEqual([]);
  });

  it('conserva fuera del cobro los recargos históricos incluidos, sin quitar los de la cuota nueva', () => {
    const original = member({ outstandingBalance: 194000,
      familyReinstatementPlan: plan({ remainingFinanced: 117000, accountBalance: 194000, unallocatedFinanced: 47000,
        ledgerSources: [...plan().ledgerSources, { id: '2026-11-11:Recargo de Cuota', pending: 7000 }] }),
      feeLedgerLines: [line('2026-11-01', 70000), line('2026-11-11', 7000, { type: 'Recargo de Cuota' }),
        line('2026-12-01', 70000), line('2026-12-11', 7000, { type: 'Recargo de Cuota' }),
        line(null, 40000, { type: 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', source: 'connect_admin_reconciliation_20261123' })],
    });
    const view = ordinaryDuesMember(original);
    expect(view.feeLedgerLines.map(row => row.pending)).toEqual([0, 0, 70000, 7000, 0]);
    expect(view.duesOpenPeriods[0]).toMatchObject({ capitalOpen: 0, lateBase: 0 });
    expect(collectionPeriodChoices(original, new Date('2026-12-15T12:00:00-03:00'), { chargeScope: 'social' })).toEqual([
      expect.objectContaining({ dueOn: '2026-12-10', capital: 70000, surcharge: 7000, payable: 77000 }),
    ]);
  });

  it('sólo descuenta fuentes capturadas y conserva un ajuste y recargo nuevos aunque estén antes en el libro', () => {
    const original = member({ outstandingBalance: 195000, familyReinstatementPlan: plan({ accountBalance: 195000 }),
      feeLedgerLines: [
        line(null, 10000, { id: 'new-adjustment', type: 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', source: 'connect_admin_reconciliation_20261123' }),
        line('2026-11-11', 5000, { id: 'new-surcharge', type: 'Recargo de Cuota' }),
        ...member().feeLedgerLines,
      ],
    });
    const projected = ordinaryDuesMember(original);
    expect(projected.outstandingBalance).toBe(85000);
    expect(projected.feeLedgerLines.map(row => row.pending)).toEqual([10000, 5000, 0, 70000, 0]);
    const noAuxiliary = member({ outstandingBalance: 150000,
      familyReinstatementPlan: plan({ remainingFinanced: 110000, accountBalance: 150000, ledgerSources: [] }),
      feeLedgerLines: [line(null, 40000, { id: 'created-after-plan', type: 'AJUSTE ADMINISTRATIVO (CONCILIACIÓN CONNECT)', source: 'connect_admin_reconciliation_20261123' })],
    });
    expect(ordinaryDuesMember(noAuxiliary).feeLedgerLines[0].pending).toBe(40000);
  });

  it('no proyecta otro titular ni un convenio pagado o revocado', () => {
    for (const state of [
      plan({ memberId: '20000000-0000-4000-8000-000000000001' }),
      plan({ status: 'paid' }), plan({ status: 'revoked' }),
    ]) {
      const original = member({ familyReinstatementPlan: state });
      expect(ordinaryDuesMember(original)).toBe(original);
    }
  });

  it('el pago total confirmado o plan saldado no reabre un corte histórico con la cuenta en cero', () => {
    const clear = member({ outstandingBalance: 0, unpaidCapital: 0, feeLedgerLines: [], duesOpenPeriods: [],
      nextDueDate: '2027-01-10', lilaDeudaCorte: { total: 110000, capital: 110000 }, familyReinstatementPlan: null,
      meta: { reincorporationRequestId: '10000000-0000-4000-8000-000000000098' } });
    expect(collectionPeriodChoices(clear, NOW, { chargeScope: 'social' })).toEqual([]);
    const paidPlan = { ...clear, meta: {}, familyReinstatementPlan: plan({ status: 'paid', remainingFinanced: 0 }) };
    expect(collectionPeriodChoices(paidPlan, NOW, { chargeScope: 'social' })).toEqual([]);
  });

  it('pagar una cuota nueva conserva el saldo financiado en la cuenta real', () => {
    const original = member();
    const result = recordDuesCollection(original, {
      method: 'efectivo', amount: 70000, today: NOW, chargeScope: 'social',
      periodDueOns: ['2026-12-10'], familyReinstatementPlan: original.familyReinstatementPlan,
    });
    expect(result.payment.amount).toBe(70000);
    expect(result.member.outstandingBalance).toBe(110000);
    expect(result.member.duesOpenPeriods).toEqual([expect.objectContaining({ dueOn: '2026-11-10', capitalOpen: 70000 })]);
    expect(result.member.unpaidCapital).toBe(110000);
    expect(result.payment.imputations).toEqual([expect.objectContaining({ dueOn: '2026-12-10', capital: 70000 })]);
    expect(original.outstandingBalance).toBe(180000);
  });

  it('un débito ordinario no salda el plan ni consume su capital', () => {
    const result = payMemberDues(member(), { method: 'debito', amount: 70000, today: NOW, periodDueOns: ['2026-12-10'], chargeScope: 'social' });
    expect(result.member.outstandingBalance).toBe(110000);
    expect(result.member.duesOpenPeriods).toEqual([expect.objectContaining({ dueOn: '2026-11-10', capitalOpen: 70000 })]);
    expect(result.fullyPaid).toBe(false);
  });

  it('usa el saldo real del snapshot al aplicar el cobro contra una ficha cacheada vieja', () => {
    const currentPlan = plan();
    const stale = member({ outstandingBalance: 0, familyReinstatementPlan: null });
    const result = recordDuesCollection(stale, { method: 'efectivo', amount: 70000, today: NOW, chargeScope: 'social',
      periodDueOns: ['2026-12-10'], familyReinstatementPlan: currentPlan });
    expect(result.member.outstandingBalance).toBe(110000);
    expect(result.payment.balanceBefore).toBe(180000);
    expect(stale.outstandingBalance).toBe(0);
  });
});

describe('validación del pago real del plan', () => {
  const installment = plan().installments[0];
  it('exige importe pendiente y verificación antes de registrar efectivo, transferencia o POS', () => {
    expect(familyPlanPaymentError({ installment, amount: 1, method: 'efectivo' })).toMatch(/verificado/);
    expect(familyPlanPaymentError({ installment, amount: 120000, method: 'efectivo', verified: true })).toMatch(/superar/);
    expect(familyPlanPaymentError({ installment, amount: 20000, method: 'transferencia', verified: true })).toMatch(/referencia/);
    expect(familyPlanPaymentError({ installment, amount: 20000, method: 'pos', verified: true, reference: 'POS-FICTICIO' })).toBe('');
  });
  it('MP usa el número de operación y deja la acreditación al servidor', () => {
    expect(familyPlanPaymentError({ installment, amount: 20000, method: 'mercadopago', reference: '123456789', verified: false })).toBe('');
    expect(familyPlanPaymentError({ installment, amount: 20000, method: 'mercadopago', reference: 'aprobado', verified: true })).toMatch(/número de operación/);
  });
});
