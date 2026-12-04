import { describe, expect, it } from 'vitest';
import {
  applyCreditToPlan,
  applyMemberPaymentPlan,
  draftPaymentPlan,
  settlePaymentPlan,
} from './paymentPlan';

const manual = [
  { dueOn: '2026-10-10', label: 'Octubre de 2026', amount: 50000, linkedToDues: true },
  { dueOn: '2026-11-10', label: 'Noviembre de 2026', amount: 50000, linkedToDues: true },
  { dueOn: '2026-12-10', label: 'Diciembre de 2026', amount: 40000, linkedToDues: false },
];

const social = [
  { dueOn: '2026-10-10', label: 'Octubre de 2026', capital: 70000, surcharge: 7000, payable: 77000, kind: 'overdue' },
  { dueOn: '2026-11-10', label: 'Noviembre de 2026', capital: 70000, surcharge: 7000, payable: 77000, kind: 'overdue' },
  { dueOn: '2026-12-10', label: 'Diciembre de 2026', capital: 70000, surcharge: 0, payable: 70000, kind: 'upcoming' },
];

describe('plan de pagos', () => {
  it('guarda la tarifa escrita y no le suma el 10 %', () => {
    const plan = draftPaymentPlan(manual, { origin: 'previo' });
    expect(plan.installments.map((row) => [row.label, row.payable, row.surcharge, row.linkedToDues])).toEqual([
      ['Octubre de 2026', 50000, 0, true],
      ['Noviembre de 2026', 50000, 0, true],
      ['Diciembre de 2026', 40000, 0, false],
    ]);
    expect(plan.note).toMatch(/antes de Connect/);
  });

  it('el saldo a favor descuenta primero las cuotas vinculadas', () => {
    const view = applyCreditToPlan(draftPaymentPlan(manual), 60000);
    expect(view.rows[0].fromCredit).toBe(50000);
    expect(view.rows[0].cash).toBe(0);
    expect(view.rows[1].fromCredit).toBe(10000);
    expect(view.rows[1].cash).toBe(40000);
    expect(view.rows[2].cash).toBe(40000);
  });

  it('la cuota vinculada reemplaza la tarifa social y la que no está vinculada no la toca', () => {
    const offered = applyMemberPaymentPlan(
      { duesPaymentPlan: draftPaymentPlan(manual) },
      social,
    );
    expect(offered.map((row) => [row.dueOn, row.payable, row.surcharge])).toEqual([
      ['2026-10-10', 50000, 0],
      ['2026-11-10', 50000, 0],
      ['2026-12-10', 70000, 0],
    ]);
  });

  it('un cobro de cuota social baja solo la cuota vinculada', () => {
    const plan = draftPaymentPlan(manual);
    const next = settlePaymentPlan(plan, [
      { dueOn: '2026-10-10', capital: 20000, surcharge: 0 },
      { dueOn: '2026-12-10', capital: 40000, surcharge: 0 },
    ]);
    expect(next.installments[0].paid).toBe(20000);
    expect(next.installments[2].paid).toBe(0);
    expect(next.status).toBe('active');
  });

  it('una cuota vinculada ya saldada no se vuelve a ofrecer', () => {
    const plan = settlePaymentPlan(draftPaymentPlan(manual), [
      { dueOn: '2026-10-10', capital: 50000, surcharge: 0 },
    ]);
    const offered = applyMemberPaymentPlan({ duesPaymentPlan: plan }, social);
    expect(offered.map((row) => row.dueOn)).toEqual(['2026-11-10', '2026-12-10']);
    expect(offered[0].payable).toBe(50000);
  });
});
