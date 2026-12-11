import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cobroPeriods, payTennisAbono, recordTennisAbonoCollection } from './memberPayments';
import { setRuntimeTierCatalog } from './tiers';

beforeEach(() => setRuntimeTierCatalog([
  { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, isActive: true },
  { id: 'abono_tenis', name: 'ABONO TENIS', monthlyDues: 12000, isActive: true },
]));
afterEach(() => setRuntimeTierCatalog(null));

describe('cobro del abono personal de un integrante', () => {
  it('imputa tenis en su cuenta y conserva la cuota social del titular', () => {
    const principal = { memberId: '7000', name: 'Titular sintético', status: 'active', tier: 'socio_familiar', outstandingBalance: 70000, cuotaCategories: ['SOCIO FAMILIAR'], paymentHistory: [] };
    const child = { memberId: '7001', name: 'Integrante sintético', status: 'active', tier: 'familiar', familyPrincipalNumber: '7000', outstandingBalance: 12000, cuotaCategories: ['ABONO TENIS'], tennisBillingOwner: 'member', nextDueDate: '2026-12-10', paymentHistory: [], feeLedgerLines: [
      { id: 'personal-tennis', date: '2026-12-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 },
    ] };
    const result = recordTennisAbonoCollection(child, { method: 'efectivo', amount: 12000, today: new Date('2026-12-11T12:00:00-03:00'), members: [principal, child], monthlyAmount: 12000, periodDueOns: ['2026-12-10'] });
    expect(result.member.memberId).toBe('7001');
    expect(result.payment).toMatchObject({ amount: 12000, chargeScope: 'abono_tenis', surcharge: 0 });
    expect(result.member.outstandingBalance).toBe(0);
    expect(result.journalEntry).toMatchObject({ memberId: '7001' });
    expect(result.journalEntry.lines).toContainEqual({ account: 'Abonos de Tenis', type: 'credit', amount: 12000 });
    expect(principal.outstandingBalance).toBe(70000);
    expect(principal.paymentHistory).toEqual([]);
  });

  it('usa el libro hidratado para un cargo documentado sin categoría y conserva las líneas sociales', () => {
    const member = { memberId: '7002', name: 'Cuenta con cargo registrado', status: 'active', tier: 'socio_familiar', cuotaCategories: ['SOCIO FAMILIAR'], outstandingBalance: 82000, feeLedgerLines: [], paymentHistory: [] };
    const feeLedgerLines = [
      { id: 'social', date: '2026-12-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
      { id: 'tennis', date: '2026-12-01', type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 },
    ];
    const result = recordTennisAbonoCollection(member, { method: 'efectivo', amount: 12000, today: new Date('2026-12-11T12:00:00-03:00'), feeLedgerLines, periodDueOns: ['2026-12-10'] });
    expect(result.member.memberId).toBe('7002');
    expect(result.member.outstandingBalance).toBe(70000);
    expect(result.member.feeLedgerLines).toEqual(feeLedgerLines);
    expect(result.payment).toMatchObject({ amount: 12000, surcharge: 0, chargeScope: 'abono_tenis' });
    expect(() => recordTennisAbonoCollection(member, { amount: 12000, monthlyAmount: 12000, today: new Date('2026-12-11T12:00:00-03:00'), periodDueOns: ['2026-12-10'] })).toThrow(/No hay abono/);
  });
});

describe('pagos parciales de tenis sobre obligaciones emitidas', () => {
  const member = (months = ['2026-12']) => ({
    memberId: '7003', name: 'Parcial sintético', status: 'active', tier: 'socio_familiar',
    cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'], creditBalance: 3000,
    outstandingBalance: 70000 + months.length * 12000, nextDueDate: '2026-11-10',
    duesOpenPeriods: [{ dueOn: '2026-11-10', capital: 70000, capitalOpen: 70000 }],
    paymentHistory: [], feeLedgerLines: [
      { id: 'social-pending', date: '2026-11-01', type: 'Cuota (SOCIO FAMILIAR)', amount: 70000, pending: 70000, collected: 0 },
      ...months.map(month => ({ id: `tennis-${month}`, date: `${month}-01`, type: 'Cuota (ABONO TENIS)', amount: 12000, pending: 12000, collected: 0 })),
    ],
  });
  const today = new Date('2026-12-11T12:00:00-03:00');

  it('aplicar $5.000 a un abono de $12.000 deja $7.000 y conserva cuota social, vencimiento y crédito', () => {
    const before = member();
    const result = payTennisAbono(before, { method: 'a_cuenta', amount: 5000, today, periodDueOns: ['2026-12-10'] });
    expect(result.payment).toMatchObject({ amount: 5000, quota: 5000, surcharge: 0, periodDueOns: ['2026-12-10'] });
    expect(result.payment.imputations).toEqual([expect.objectContaining({ dueOn: '2026-12-10', capital: 5000, capitalOpen: 7000, surcharge: 0 })]);
    expect(result.member.outstandingBalance).toBe(77000);
    expect(result.member.nextDueDate).toBe(before.nextDueDate);
    expect(result.member.duesOpenPeriods).toEqual(before.duesOpenPeriods);
    expect(result.member.creditBalance).toBe(3000);
    expect(result.fullyPaid).toBe(false);
    // El schedule se envía con la obligación original; el RPC devuelve su remanente.
    expect(result.member.feeLedgerLines).toEqual(before.feeLedgerLines);
    expect(cobroPeriods(result.member, result.payment)).toMatchObject({
      quota: 5000, dueOns: ['2026-12-10'], schedule: [expect.objectContaining({ dueOn: '2026-12-10', capital: 12000 })],
    });
  });

  it('aplica $15.000 en orden: $12.000 al primer mes y $3.000 al segundo, que conserva $9.000', () => {
    const before = member(['2026-11', '2026-12']);
    const result = payTennisAbono(before, { method: 'a_cuenta', amount: 15000, today, periodDueOns: ['2026-12-10', '2026-11-10'] });
    expect(result.payment.imputations).toEqual([
      expect.objectContaining({ dueOn: '2026-11-10', capital: 12000, capitalOpen: 0 }),
      expect.objectContaining({ dueOn: '2026-12-10', capital: 3000, capitalOpen: 9000 }),
    ]);
    expect(result.payment.periodDueOns).toEqual(['2026-11-10', '2026-12-10']);
    expect(result.payment.quota).toBe(15000);
    expect(result.member.outstandingBalance).toBe(79000);
    expect(result.member.duesOpenPeriods).toEqual(before.duesOpenPeriods);
    expect(result.member.creditBalance).toBe(3000);
  });

  it('excluye del recibo meses no alcanzados y rechaza sobrepagos también a cuenta', () => {
    const before = member(['2026-11', '2026-12']);
    const result = payTennisAbono(before, { method: 'a_cuenta', amount: 5000, today, periodDueOns: ['2026-12-10', '2026-11-10'] });
    expect(result.payment.periodDueOns).toEqual(['2026-11-10']);
    expect(result.payment.imputations).toHaveLength(1);
    for (const method of ['a_cuenta', 'efectivo']) {
      expect(() => payTennisAbono(before, { method, amount: 24000.01, today, periodDueOns: ['2026-11-10', '2026-12-10'] })).toThrow(/supera el abono/);
    }
  });
});
