// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import ReactivacionCuenta from './ReactivacionCuenta';

const ledger = vi.hoisted(() => ({
  lines: [],
  deuda: null,
  grupo: null,
  titular: null,
  hogar: [],
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'u-1', fullName: 'Ana Admin', email: 'ana@club.test' },
    role: 'admin',
    roles: ['admin'],
  }),
}));

vi.mock('../../lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: null,
}));

vi.mock('../../data/bootstrap', () => ({
  repos: {
    getLilaDeudaAnterior: vi.fn(async (number) => {
      const key = String(number || '').replace(/\D/g, '').replace(/^0+/, '');
      if (key === '8611') return ledger.deuda;
      return null;
    }),
    getLilaGrupoFamiliar: vi.fn(async () => ledger.grupo),
    listHouseholdByPrincipal: vi.fn(async () => ledger.hogar),
    getMemberByNumber: vi.fn(async () => ledger.titular),
    listDuesPeriodAdjustments: vi.fn(async () => []),
    listFeeLedgerLinesByMemberNumber: vi.fn(async () => ledger.lines),
    listFrozenDuesAgreement: vi.fn(async () => null),
    coloniaListForMember: vi.fn(async () => ({ enrollments: [] })),
  },
}));

function tableByCaption(caption) {
  const node = screen.getByText(caption, { selector: 'caption' });
  return node.closest('table');
}

afterEach(() => {
  cleanup();
  ledger.lines = [];
  ledger.deuda = null;
  ledger.grupo = null;
  ledger.titular = null;
  ledger.hogar = [];
});

describe('Reactivar separa grupo y deuda', () => {
  it('el integrante ve el grupo en una tabla y la deuda de la titular en otra', async () => {
    ledger.deuda = { total: 257000, capital: 240000, periodos: 4 };
    ledger.grupo = { groupName: '', principalNumber: '', fechaBaja: '2026-09-21' };
    ledger.titular = {
      memberId: '8611',
      name: 'Graciela Ma Stieglitz',
      status: 'active',
      outstandingBalance: 257000,
    };
    ledger.hogar = [ledger.titular];

    render(
      <ReactivacionCuenta
        member={{
          memberId: '2232',
          name: 'Agustín Nicolas Ticle Alaniz',
          familyPrincipalNumber: '8611',
          familyGroupName: 'GF - Ticle Stieglitz',
          outstandingBalance: 0,
        }}
        propia={0}
        lista
      />,
    );

    const grupoTable = tableByCaption('Grupo');
    const deudaTable = tableByCaption('Deuda');
    await within(grupoTable).findByText(/GF - Ticle Stieglitz/);

    const titularTable = tableByCaption('Cuenta de la titular, no se cobra acá');

    expect(grupoTable).not.toBe(deudaTable);
    expect(deudaTable).not.toBe(titularTable);
    expect(within(grupoTable).getByText('Corte 3 nov').closest('tr').textContent).toContain('Sin grupo');
    expect(within(grupoTable).getByText('Connect').closest('tr').textContent).toContain('GF - Ticle Stieglitz');
    expect(within(grupoTable).getByText('Connect').closest('tr').textContent).toContain('8611');

    const corte = within(deudaTable).getByText('Corte 3 nov').closest('tr').textContent;
    const connect = within(deudaTable).getByText('Connect').closest('tr').textContent;
    const cobra = within(deudaTable).getByText('Referencia de cuenta').closest('tr').textContent;
    expect(corte).toContain('0,00');
    expect(corte).toContain('Este número no tiene deuda en el corte');
    expect(connect).toContain('0,00');
    expect(cobra).toContain('0,00');
    expect(cobra).toContain('no se cobra acá');
    expect(deudaTable.textContent).not.toContain('257.000');
    expect(grupoTable.textContent).not.toContain('257.000');

    const titularCorte = within(titularTable).getByText('Corte 3 nov').closest('tr').textContent;
    const titularConnect = within(titularTable).getByText('Connect').closest('tr').textContent;
    expect(titularCorte).toContain('257.000');
    expect(titularCorte).toContain('8611');
    expect(titularConnect).toContain('257.000');
    expect(titularConnect).toContain('Graciela');
  });
});

describe('Reactivar muestra los movimientos de la baja', () => {
  it('trae fecha, importe, cobrado y pendiente, y no esconde el pendiente viejo', async () => {
    ledger.lines = [
      {
        id: 'may',
        date: '2026-05-10',
        dateLabel: '10/05/2026',
        type: 'Cuota social',
        description: 'Mayo de 2026',
        amount: 70000,
        collected: 0,
        pending: 70000,
      },
      ...Array.from({ length: 20 }, (_, index) => ({
        id: `paid-${index}`,
        date: '2026-01-10',
        dateLabel: `pago ${index}`,
        type: 'Cuota social',
        description: 'Cobro ya cerrado',
        amount: 1000,
        collected: 1000,
        pending: 0,
      })),
      {
        id: 'jun',
        date: '2026-06-10',
        dateLabel: '10/06/2026',
        type: 'Cuota social',
        description: 'Junio de 2026',
        amount: 77000,
        collected: 70000,
        pending: 7000,
      },
    ];

    render(
      <ReactivacionCuenta
        member={{
          memberId: '111580',
          name: 'Chaparro Vargas Valentin',
          status: 'inactive',
          outstandingBalance: 0,
        }}
        propia={0}
        lista
        movimientos={ledger.lines}
      />,
    );

    const table = (await screen.findByText('Movimientos de esta baja', { selector: 'caption' })).closest('table');
    expect(within(table).getByText('Fecha')).toBeTruthy();
    expect(within(table).getByText('Pendiente')).toBeTruthy();

    const mayo = within(table).getByText('10/05/2026').closest('tr').textContent;
    expect(mayo).toContain('Mayo de 2026');
    expect(mayo).toContain('70.000');
    expect(mayo).toContain('0');

    const junio = within(table).getByText('10/06/2026').closest('tr').textContent;
    expect(junio).toContain('Junio de 2026');
    expect(junio).toContain('77.000');
    expect(junio).toContain('7.000');

    expect(screen.queryByText(/Mayo de 2026 · .*Junio de 2026/)).toBeNull();
    expect(screen.queryByText('pago 0')).toBeNull();
    expect(screen.getByText('pago 19')).toBeTruthy();
  });
});
