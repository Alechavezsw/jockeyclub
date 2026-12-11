import { describe, expect, it } from 'vitest';
import { subscriptionAdminAllowed, subscriptionAdminRequest, subscriptionPreparationQuote } from '../../../supabase/functions/_shared/mpSubscriptionAdmin.js';

describe('operaciones administrativas de suscripciones', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  it('la consulta no habilita pagos al personal sin permiso de cobro', () => {
    expect(subscriptionAdminAllowed('subscription_inspect', { staff: true })).toBe(true);
    expect(subscriptionAdminAllowed('subscription_reconcile', { staff: true })).toBe(false);
    expect(subscriptionAdminAllowed('subscription_reconcile', { staff: true, collect: true })).toBe(true);
    expect(subscriptionAdminAllowed('subscription_inspect', { staff: false, collect: true })).toBe(false);
  });

  it('una selección vacía nunca se convierte en una conciliación masiva', () => {
    expect(() => subscriptionAdminRequest({ action: 'subscription_reconcile', intentIds: [] })).toThrow('Seleccioná');
    expect(subscriptionAdminRequest({ action: 'subscription_inspect' }).intentIds).toEqual([]);
  });

  it('no permite que el cliente decida el monto, la autorización ni los avisos', () => {
    expect(subscriptionAdminRequest({
      action: 'subscription_reconcile', intentIds: [id, id.toUpperCase()],
      amount: 1, status: 'approved', notifications: true, actorId: id,
    })).toEqual({ action: 'subscription_reconcile', intentIds: [id], period: undefined });
  });

  it('rechaza identificadores, lotes y períodos inválidos antes de consultar el proveedor', () => {
    expect(() => subscriptionAdminRequest({ action: 'subscription_inspect', intentIds: ['todo'] })).toThrow();
    expect(() => subscriptionAdminRequest({ action: 'subscription_inspect', intentIds: Array(51).fill(id) })).toThrow();
    expect(() => subscriptionAdminRequest({ action: 'subscription_inspect', period: '2026-13' })).toThrow();
    expect(() => subscriptionAdminRequest({ action: 'charge', intentIds: [id] })).toThrow();
    expect(subscriptionAdminRequest({ action: 'subscription_inspect', period: '2026-12' }).period).toBe('2026-12');
  });

  const preparation = {
    member: { status: 'active', tier: 'socio_familiar', member_number: '99990001', outstanding_balance: 70000 },
    tariffs: [{ id: 'socio_familiar', isActive: true, monthlyDues: 70000 }],
    periods: [{ due_on: '2026-12-10', capital_open: 70000 }],
    ledger: [{ line_date: '2026-12-01', type_label: 'Cuota (SOCIO FAMILIAR)', pending: 70000 }],
    covered: false, period: '2026-12',
  };

  it('prepara solo la cuota íntegra del mes con tarifa y libros concordantes', () => {
    expect(subscriptionPreparationQuote(preparation)).toEqual({ amount: 70000, period: '2026-12', dueOn: '2026-12-10' });
    expect(() => subscriptionPreparationQuote({ ...preparation, covered: true })).toThrow('cubierto');
    expect(() => subscriptionPreparationQuote({ ...preparation, covered: null })).toThrow('cubierto');
    expect(() => subscriptionPreparationQuote({ ...preparation, tariffs: [] })).toThrow('tarifa');
  });

  it('no habilita dobles cuotas, parciales, otros servicios ni deuda de otro mes', () => {
    expect(() => subscriptionPreparationQuote({ ...preparation, periods: [{ due_on: '2026-11-10', capital_open: 70000 }] })).toThrow('única');
    expect(() => subscriptionPreparationQuote({ ...preparation, periods: [{ due_on: '2026-12-10', capital_open: 20000 }] })).toThrow('única');
    expect(() => subscriptionPreparationQuote({ ...preparation, ledger: [{ line_date: '2026-12-01', type_label: 'Tenis', pending: 70000 }] })).toThrow('única');
    expect(() => subscriptionPreparationQuote({ ...preparation, member: { ...preparation.member, meta: { familyPrincipalNumber: '99990002' } } })).toThrow('titular');
  });
});
