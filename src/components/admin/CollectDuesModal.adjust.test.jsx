// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import CollectDuesModal from './CollectDuesModal';
import { setRuntimeTierCatalog } from '../../domain/members/tiers';

const store = vi.hoisted(() => ({ rows: [] }));

vi.mock('../../data/storage', () => ({
  uploadDuesReceipt: vi.fn(),
  signedDuesReceiptUrl: vi.fn(async () => null),
}));
vi.mock('../../data/parseDuesReceipt', () => ({ parseDuesReceipt: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
vi.mock('../../data/repos', () => ({
  getFamilyReinstatementPlan: vi.fn(async () => null),
  getMember: vi.fn(async () => null),
  getMemberByNumber: vi.fn(async () => null),
  listFeeLedgerLinesByMemberNumber: vi.fn(async () => []),
  listDuesPeriodAdjustments: vi.fn(async () => store.rows),
  ajustarCuotaPeriodo: vi.fn(async ({ dueOn, action, capital, reason }) => {
    const row = {
      id: `adj-${store.rows.length + 1}`,
      dueOn,
      action,
      capital,
      reason,
      createdByName: 'Ana Admin',
      createdAt: new Date().toISOString(),
    };
    store.rows = [...store.rows, row];
    return row;
  }),
  anularAjusteCuotaPeriodo: vi.fn(async () => null),
}));

const member = {
  id: 'db-1',
  memberId: '100001',
  memberNumber: '100001',
  name: 'Socio Prueba',
  tier: 'socio_familiar',
  status: 'active',
  outstandingBalance: 140000,
  nextDueDate: '2026-10-10',
  paymentHistory: [],
};

const money = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;

beforeEach(() => {
  store.rows = [];
  vi.clearAllMocks();
  setRuntimeTierCatalog([
    { id: 'socio_familiar', name: 'SOCIO FAMILIAR', monthlyDues: 70000, sortOrder: 1 },
  ]);
});

afterEach(() => {
  cleanup();
  setRuntimeTierCatalog(null);
});

describe('Cobrar cuota · ajuste administrativo', () => {
  it('un usuario que no es administrador no ve el ajuste', async () => {
    render(
      <CollectDuesModal member={member} onClose={() => {}} onConfirm={async () => {}} formatCurrency={money} canAdjustDues={false} />,
    );
    await screen.findByText(/^Meses del recibo$/i);
    expect(screen.queryByRole('button', { name: /Corregir meses y montos/i })).toBeNull();
  });

  it('el cobro no ofrece corregir meses y montos', async () => {
    render(
      <CollectDuesModal member={member} onClose={() => {}} onConfirm={async () => {}} formatCurrency={money} />,
    );
    await screen.findByText(/^Meses del recibo$/i);
    expect(screen.queryByRole('button', { name: /Corregir meses y montos/i })).toBeNull();
  });
});
