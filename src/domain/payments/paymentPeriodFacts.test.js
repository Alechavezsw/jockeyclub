import { describe, expect, it } from 'vitest';
import { mpReceiptCopy } from '../members/mpPaymentReceipt';
import { paymentReceiptEmailCopy } from '../members/paymentReceiptEmail';
import { paymentPeriodLabel } from '../members/exportPaymentReceiptPdf';
import { paymentReceiptShareTargets } from '../members/duesReceiptDelivery';
import {
  coveredPeriodKeys,
  displayPeriodLabel,
  periodLabelCoversMonth,
} from './paymentPeriodFacts';

describe('etiqueta de período para recibo, mail, portal y reportes', () => {
  it('entiende el formato histórico y el nombre en español sin usar la fecha de pago', () => {
    expect(displayPeriodLabel('10/2026')).toBe('Octubre de 2026');
    expect(displayPeriodLabel('10/2026, 11/2026')).toBe('Octubre de 2026 y Noviembre de 2026');
    expect(displayPeriodLabel('2026-11')).toBe('Noviembre de 2026');
    expect(displayPeriodLabel('Octubre de 2026 (parcial)')).toBe('Octubre de 2026 (parcial)');
    expect(displayPeriodLabel('')).toBe('');
    expect(periodLabelCoversMonth('11/2026, 12/2026', 2026, 12)).toBe(true);
    expect(periodLabelCoversMonth('Noviembre de 2026 y Diciembre de 2026', 2026, 11)).toBe(true);
    expect(periodLabelCoversMonth('Octubre de 2026', 2026, 11)).toBe(false);
  });

  it('el recibo, el mail y el portal muestran el mes abonado', () => {
    expect(paymentPeriodLabel({ period: '10/2026', date: '2026-11-16' })).toBe('Octubre de 2026');
    const mail = mpReceiptCopy({
      name: 'Natalia',
      amount: 154000,
      receiptNumber: 'MP-9220ada5',
      date: '16 de noviembre de 2026',
      period: '10/2026, 11/2026',
    });
    expect(mail.text).toContain('Período: Octubre de 2026 y Noviembre de 2026');
    expect(mail.text).toContain('Fecha: 16 de noviembre de 2026');
    expect(mail.text).not.toContain('Período: 16 de noviembre');
    const caja = paymentReceiptEmailCopy({
      name: 'Ana',
      amount: 77000,
      receiptNumber: 'RC-1',
      date: '22 de noviembre de 2026',
      period: '2026-10',
    });
    expect(caja.text).toContain('Período: Octubre de 2026');
    const share = paymentReceiptShareTargets(
      { name: 'Ana', phone: '2645550101', email: 'ana@ejemplo.com' },
      { amount: 77000, concept: 'Cuota social', date: '2026-11-22', period: '10/2026' },
    );
    expect(share.message).toContain('Período: Octubre de 2026');
    expect(share.message).not.toContain('Período: 22');
  });

  it('los meses estructurados quedan aparte del texto', () => {
    expect(coveredPeriodKeys({
      meta: { coveredPeriods: [{ year: 2026, month: 8 }, { year: 2026, month: 11 }] },
    })).toEqual(['2026-08', '2026-11']);
  });
});
