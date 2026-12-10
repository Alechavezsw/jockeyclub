// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ConcessionsTab from './ConcessionsTab';
import { DEFAULT_CONCESSIONS } from '../../domain/concessions/concessions';

const receipt = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../domain/concessions/exportCanonReceiptPdf', () => ({ downloadCanonReceiptPdf: receipt }));
vi.mock('../../lib/supabase', () => ({ supabase: null, isSupabaseConfigured: true }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const paddle = { ...DEFAULT_CONCESSIONS.find((c) => c.id === 'conc-paddle'), monthlyFee: 0 };
const kelita = {
  ...DEFAULT_CONCESSIONS.find((c) => c.id === 'conc-kelita'),
  monthlyFee: 545000,
  startDate: '2026-10-01',
};
const payments = [
  { id: 'p1', concessionId: 'conc-paddle', period: '2026-11', amount: 1085940, method: 'transfer', date: '2026-11-12', recordedAt: '2026-11-12T19:13:17Z' },
];

function openCanon(recordCanonPayment) {
  render(
    <MemoryRouter>
      <ConcessionsTab
        concessions={[paddle, kelita]}
        canonPayments={payments}
        recordCanonPayment={recordCanonPayment}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('Paddle', { selector: '.conc-row strong, .conc-row *' }).closest('button') || screen.getAllByText('Paddle')[0]);
  fireEvent.click(screen.getByRole('button', { name: 'Canon' }));
  return document.querySelector('.conc-canon-card');
}

const submitButton = () => screen.getByRole('button', { name: /Cobrar y descargar boleto|Registrando/ });

it('un doble clic en «Cobrar» registra un solo cobro y el botón queda bloqueado mientras tanto', async () => {
  let finish;
  const record = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
  const form = openCanon(record);
  fireEvent.change(within(form).getByPlaceholderText('0'), { target: { value: '1.225.000' } });
  expect(within(form).getByText('$ 1.225.000', { exact: false })).toBeTruthy();

  fireEvent.click(submitButton());
  fireEvent.click(submitButton());
  fireEvent.submit(form);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0][0]).toMatchObject({ concessionId: 'conc-paddle', amount: 1225000 });
  expect(submitButton().disabled).toBe(true);
  expect(submitButton().textContent).toContain('Registrando');

  finish({ id: 'new', concessionId: 'conc-paddle', period: record.mock.calls[0][0].period, amount: 1225000, receipt: 'CAN-12345678' });
  await screen.findByText(/Cobro registrado/);
  expect(screen.getByText(/Boleto CAN-12345678/)).toBeTruthy();
  expect(receipt).toHaveBeenCalledTimes(1);
});

it('un error técnico de la base se explica en el formulario, sin el mensaje crudo', async () => {
  const record = vi.fn(async () => { throw new Error('invalid input syntax for type uuid: "cp-1796940151581-vb4"'); });
  const form = openCanon(record);
  fireEvent.change(within(form).getByPlaceholderText('0'), { target: { value: '1225000' } });
  fireEvent.click(submitButton());
  const alert = await within(form).findByRole('alert');
  expect(alert.textContent).toMatch(/No se guardó nada/);
  expect(document.body.textContent).not.toMatch(/invalid input syntax/);
  await waitFor(() => expect(submitButton().disabled).toBe(false));
});

it('al cambiar de concesión no arrastra el importe de la anterior', () => {
  const form = openCanon(vi.fn());
  fireEvent.change(within(form).getByPlaceholderText('0'), { target: { value: '1225000' } });
  fireEvent.click(screen.getAllByText('La Kelita')[0]);
  const next = document.querySelector('.conc-canon-card');
  expect(next.querySelector('.conc-money-input input').value).toBe('545.000');
});

it('avisa si el período elegido ya tiene un cobro y muestra los últimos cobros', () => {
  const form = openCanon(vi.fn());
  fireEvent.change(form.querySelector('input[type="month"]'), { target: { value: '2026-11' } });
  expect(within(form).getByRole('status').textContent).toMatch(/Noviembre 2026 ya tiene un cobro/);
  const recent = document.querySelector('.conc-canon-recent');
  expect(recent.textContent).toMatch(/Noviembre 2026/);
  expect(recent.textContent).toMatch(/1\.085\.940/);
});
