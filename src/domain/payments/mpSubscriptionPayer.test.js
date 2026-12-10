import { describe, expect, it } from 'vitest';
import {
  adhesionRestartReason,
  normalizePayerEmail,
  payerEmailProblem,
} from '../../../supabase/functions/_shared/mpSubscriptionPayer.js';

describe('payerEmailProblem', () => {
  it('acepta casillas reales', () => {
    expect(payerEmailProblem('Socio@Gmail.com')).toBe('');
    expect(payerEmailProblem('socio@hotmail.com.ar')).toBe('');
    expect(payerEmailProblem('socio@empresa.com.ar')).toBe('');
  });

  it('marca dominios mal escritos con la corrección', () => {
    expect(payerEmailProblem('socio@gmail.con')).toMatch(/gmail\.com/);
    expect(payerEmailProblem('socio@hotmial.com')).toMatch(/hotmail\.com/);
  });

  it('rechaza vacío, mal formado e internos del club', () => {
    expect(payerEmailProblem('')).not.toBe('');
    expect(payerEmailProblem('socio@gmail')).not.toBe('');
    expect(payerEmailProblem('10012@jockeyclubsj.com')).not.toBe('');
    expect(payerEmailProblem('x@lila-jockey.local')).not.toBe('');
  });

  it('normaliza mayúsculas y espacios', () => {
    expect(normalizePayerEmail('  A@B.COM ')).toBe('a@b.com');
  });
});

describe('adhesionRestartReason', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const base = {
    status: 'pending',
    payer_email: 'socio@gmail.com',
    preapproval_id: 'pre1',
    init_point: 'https://mp/init',
    created_at: '2026-12-01T12:00:00Z',
  };

  it('no reemplaza una adhesión pendiente con el mismo mail', () => {
    expect(adhesionRestartReason(base, { payerEmail: 'SOCIO@gmail.com', now })).toBe('');
  });

  it('reemplaza si el socio pide otro mail', () => {
    expect(adhesionRestartReason(base, { payerEmail: 'otro@gmail.com', now })).toBe('otro-mail');
  });

  it('reemplaza si el socio pide empezar de nuevo', () => {
    expect(adhesionRestartReason(base, { restart: true, now })).toBe('reintento');
  });

  it('libera la adhesión que Mercado Pago nunca creó', () => {
    const stuck = { ...base, preapproval_id: null, init_point: null };
    expect(adhesionRestartReason(stuck, { now })).toBe('sin-enlace');
  });

  it('espera a la que se está creando ahora', () => {
    const fresh = { ...base, preapproval_id: null, init_point: null, created_at: '2026-12-10T11:59:30Z' };
    expect(adhesionRestartReason(fresh, { now })).toBe('');
  });

  it('nunca toca una adhesión autorizada', () => {
    const active = { ...base, status: 'authorized' };
    expect(adhesionRestartReason(active, { payerEmail: 'otro@gmail.com', restart: true, now })).toBe('');
  });
});
