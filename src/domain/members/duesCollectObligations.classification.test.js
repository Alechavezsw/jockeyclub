import { describe, expect, it } from 'vitest';
import {
  duesOpenPeriodsFromFeeLedger,
  feeLedgerLineIsSocial,
  feeLedgerLineIsSurcharge,
  feeLedgerLineIsUnassignedAdjustment,
  feeLedgerPendingCapital,
} from './duesCollectObligations';

const pending = { amount: 15000, pending: 15000, collected: 0 };

describe('clasificación de saldo histórico sin mes', () => {
  it.each([
    { type: 'Ajuste administrativo', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo', date: '2026-12-11', source: 'connect_admin_reconciliation_20261211' },
    { type_label: 'Ajuste administrativo', line_date: '2026-12-11', source: 'CONNECT_ADMIN_RECONCILIATION_20261211' },
    { type_label: 'Saldo anterior', line_date: '1900-01-10', source: 'opening' },
    { typeLabel: 'Apertura histórica', lineDate: '1899-12-31', source: 'opening' },
    { type: 'Saldo anterior', date: null, source: 'opening' },
  ])('conserva como saldo sin período una fuente documentada: %j', fields => {
    const line = { ...pending, ...fields };
    expect(feeLedgerLineIsUnassignedAdjustment(line)).toBe(true);
    expect(feeLedgerLineIsSocial(line)).toBe(false);
  });

  it.each([
    { type: 'Ajuste administrativo', date: '2026-12-11', source: 'manual_adjustment' },
    { type: 'Saldo anterior', date: '1900-01-11', source: 'opening' },
    { type: 'Ajuste administrativo', date: '2026-12-11', source: 'connect_admin_reconciliation_imputed_20261211' },
    { type: 'Otro ajuste', date: null, id: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo de pileta', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo de colonia', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo de reserva', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo de inscripción', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Ajuste administrativo de interés', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Contraajuste administrativo', source: 'connect_admin_reconciliation_20261211' },
    { type: 'Reclasificación administrativa', source: 'connect_admin_reconciliation_20261211' },
  ])('no extiende la clasificación a otra fuente o concepto: %j', fields => {
    expect(feeLedgerLineIsUnassignedAdjustment({ ...pending, ...fields })).toBe(false);
  });

  it('preserva una cuota real, incluso si aclara sin recargo, y el recargo auténtico separado', () => {
    const social = { ...pending, type: 'Cuota social', date: '2026-11-01',
      description: 'Cuota autorizada sin recargo', source: 'liquidation' };
    const surcharge = { ...pending, type: 'Recargo', date: '2026-11-01',
      source: 'connect_admin_reconciliation_20261211' };
    expect(feeLedgerLineIsUnassignedAdjustment(social)).toBe(false);
    expect(feeLedgerLineIsSocial(social)).toBe(true);
    expect(feeLedgerLineIsSurcharge(social)).toBe(false);
    expect(feeLedgerLineIsUnassignedAdjustment(surcharge)).toBe(false);
    expect(feeLedgerLineIsSocial(surcharge)).toBe(false);
    expect(feeLedgerLineIsSurcharge(surcharge)).toBe(true);
  });

  it('el saldo fechado y la apertura no generan cuotas ni aumentan el capital mensual cobrable', () => {
    const member = { feeLedgerLines: [
      { ...pending, type: 'Ajuste administrativo', date: '2026-12-11', source: 'connect_admin_reconciliation_20261211' },
      { ...pending, type_label: 'Saldo anterior', line_date: '1900-01-10', source: 'opening' },
      { type: 'Cuota social', date: '2026-11-01', source: 'liquidation', amount: 70000, pending: 70000 },
      { type: 'Recargo', date: '2026-11-01', source: 'liquidation', amount: 7000, pending: 7000 },
    ] };
    expect(feeLedgerPendingCapital(member, { chargeScope: 'social' })).toBe(70000);
    const months = duesOpenPeriodsFromFeeLedger(member);
    expect(months).toHaveLength(1);
    expect(months[0]).toMatchObject({ dueOn: '2026-11-10', capital: 70000, capitalOpen: 70000 });
  });
});
