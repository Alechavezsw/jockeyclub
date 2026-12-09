// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PoolTab from './PoolTab';
import { listHouseholdByPrincipal, listHouseholdPoolPasses } from '../../data/repos';
const connection = vi.hoisted(() => ({ online: false }));
import PoolEntranceView from '../../views/PoolEntranceView';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { fullName: 'Caja' }, role: 'admin' }),
}));

vi.mock('../../lib/supabase', () => ({
  get isSupabaseConfigured() { return connection.online; },
  supabase: null,
}));

vi.mock('../../data/repos/access', () => ({
  getGateMember: vi.fn(async memberId => ({ memberId, gateSocialPeriods: [] })),
}));

vi.mock('../../data/repos', () => ({
  peekMembersDirectory: vi.fn(() => null),
  listMembersGateIndex: vi.fn(async () => []),
  searchMembersDirectory: vi.fn(async () => []),
  getMemberByNumber: vi.fn(async () => null),
  attachPoolMedicalMarks: vi.fn(async () => []),
  listHouseholdByPrincipal: vi.fn(async () => []),
  listHouseholdPoolPasses: vi.fn(async () => []),
  listPoolAccesses: vi.fn(async () => []),
  getPoolGuestTariff: vi.fn(async () => ({enabled:false,reason:'Invitados deshabilitados'})),
  getPoolSaleReceipt: vi.fn(),
}));

vi.mock('../../domain/members/exportPaymentReceiptPdf', () => ({
  downloadPaymentReceiptPdf: vi.fn(async () => {}),
}));
vi.mock('../../domain/payments/deliverPaymentReceipt', () => ({
  deliverPaymentReceipt: vi.fn(async () => {}),
}));

function person(memberId, name, birthDate, principal = '10809') {
  return {
    memberId,
    name,
    birthDate,
    status: 'active',
    tier: 'socio_familiar',
    familyPrincipalNumber: principal,
    outstandingBalance: 0,
    nextDueDate: '2026-12-10',
  };
}

const household = [
  person('10809', 'Matias Juan Espejo Costa', '1970-01-15', '10809'),
  person('8954', 'Gilberto Costa', '1975-03-01'),
  person('1058', 'Cristina Hermelinda Mosqueira', '1980-04-01'),
  person('3922', 'Franco Gilberto Espejo', '1985-05-01'),
  person('6109', 'Cira Amada Costa', '1990-06-01'),
  person('7843', 'Emma Guadalupe Espejo', '1995-07-01'),
  person('8435', 'Alicia Romero', '2000-08-01'),
];

const formatCurrency = (n) => `$ ${Number(n).toLocaleString('es-AR')}`;

function checkbox(name) {
  return screen.getByRole('checkbox', { name: `Cobrar derecho a pileta de ${name}` });
}

afterEach(() => {
  cleanup();
  connection.online = false;
  vi.clearAllMocks();
});

describe('grupo familiar de pileta', () => {
  it('cobra el canon con apto y confirma la asistencia en la puerta por separado', async () => {
    const member = {
      ...person('980777', 'Socia de prueba', '1990-01-01', '980777'),
      outstandingBalance: 12000, nextDueDate: '2025-01-10',
      duesOpenPeriods: [{ dueOn: '2025-01-10', capital: 12000, chargeScope: 'abono_tenis' }],
      id: '22222222-2222-4222-8222-222222222222', poolMedicalExpiresAt: '2099-03-31',
    };
    const savePasses = vi.fn();
    const saveLogs = vi.fn();
    const charge = vi.fn(async () => ({
      journalEntry: { id: '33333333-3333-4333-8333-333333333333' },
      movement: { id: '44444444-4444-4444-8444-444444444444' },
    }));
    const props = { members: [member], formatCurrency, setPoolAccesses: savePasses, setEntryLogs: saveLogs };
    const desk = render(<MemoryRouter><PoolTab {...props} poolAccesses={[]} dayCashOpen recordPoolCanon={charge} /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar socio de pileta' }), { target: { value: member.memberId } });
    fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
    fireEvent.click(screen.getByRole('button', { name: /Cobrar.*90.000/ }));
    await waitFor(() => expect(downloadPaymentReceiptPdf).toHaveBeenCalled());
    expect(charge).toHaveBeenCalledTimes(1);
    const passes = savePasses.mock.lastCall[0];
    expect(passes[0]).toMatchObject({ entered: false, payment: { amount: 90000 } });
    expect(saveLogs).not.toHaveBeenCalled();
    desk.unmount();

    render(<MemoryRouter><PoolEntranceView {...props} poolAccesses={passes} /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar socio' }), { target: { value: member.memberId } });
    fireEvent.click(screen.getByRole('button', { name: /Socia de prueba/ }));
    expect(screen.getByText('PUEDE INGRESAR')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Habilitar ingreso' }));
    expect(savePasses.mock.lastCall[0][0]).toMatchObject({ entered: true, payment: { amount: 0 } });
    expect(saveLogs.mock.lastCall[0]([])[0].activity).toBe('Ingreso pileta');
    expect(charge).toHaveBeenCalledTimes(1);
  });

  it('Entrada recupera los cuatro pagos anteriores del hogar y habilita al quinto con apto', async () => {
    connection.online = true;
    const family = Array.from({length:5}, (_, i) => ({
      ...person(String(980300+i), 'Persona de pileta '+i, '1990-01-01', '980300'),
      poolMedicalStatus:'approved', poolMedicalExpiresAt:'2099-03-31', poolMedicalTalonario:'22',
    }));
    listHouseholdByPrincipal.mockResolvedValueOnce(family);
    const now = new Date().toISOString().slice(0,10);
    listHouseholdPoolPasses.mockResolvedValueOnce(family.slice(0,4).map(m => ({
      id:'pase-'+m.memberId, memberId:m.memberId, date:now, status:'active', kind:'member',
      payment:{scope:'season',amount:90000},
    })));
    const savePasses = vi.fn();
    render(<MemoryRouter><PoolEntranceView members={family} formatCurrency={formatCurrency}
      poolAccesses={[]} setPoolAccesses={savePasses} /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox',{name:'Buscar socio'}),{target:{value:'980304'}});
    fireEvent.click(screen.getByRole('button',{name:/Persona de pileta 4/}));
    expect(await screen.findByText('PUEDE INGRESAR')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Habilitar ingreso'}));
    expect(savePasses.mock.lastCall[0][0]).toMatchObject({memberId:'980304',entered:true,payment:{amount:0}});
  });

  it.each(['respuesta perdida','ya acreditado'])('Caja conectada ante %s', async scenario => {
    connection.online = true;
    const member = { ...person('980600','Titular de prueba','1981-05-01','980600'),
      id: '22222222-2222-4222-8222-222222222222', outstandingBalance: 12000 };
    const pass = { id:'pase', memberId:member.memberId, journalEntryId:'asiento', payment:{amount:90000,method:'efectivo'} };
    const response = { passes:[pass], tenders:[{method:'efectivo',amount:90000}],
      journal:{id:'asiento',date:'2026-12-09',concept:'Derecho a pileta temporada'} };
    const sale = vi.fn().mockRejectedValueOnce(scenario === 'respuesta perdida' ? Error('Respuesta perdida')
      : Object.assign(Error('Ya tiene pase'), {cause:{code:'JC001'}})).mockResolvedValue(response);
    const legacy = vi.fn(), merge = vi.fn();
    render(<MemoryRouter><PoolTab members={[member]} dayCashOpen formatCurrency={formatCurrency}
      poolAccesses={[]} setPoolAccesses={merge} recordPoolCanon={legacy} recordPoolSeasonSale={sale} /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox',{name:'Buscar socio de pileta'}),{target:{value:member.memberId}});
    fireEvent.click(screen.getByRole('button',{name:/Titular de prueba/}));
    const button = await screen.findByRole('button',{name:/Cobrar.*90.000/});
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toMatch(/perdida|tiene pase/);
    expect(legacy).not.toHaveBeenCalled();
    expect(downloadPaymentReceiptPdf).not.toHaveBeenCalled();
    if (scenario === 'ya acreditado') {
      expect(listHouseholdPoolPasses).toHaveBeenCalledWith([member],expect.objectContaining({close:expect.any(String)}));
      return;
    }
    fireEvent.click(button);
    await waitFor(() => expect(downloadPaymentReceiptPdf).toHaveBeenCalledTimes(1));
    expect(sale.mock.calls[0][0]).toMatchObject({numbers:[member.memberId],total:90000,reviewedBalance:12000});
    expect(sale.mock.calls[1][0]).toEqual(sale.mock.calls[0][0]);
    expect(merge.mock.lastCall[0]([{id:'otro'}])).toEqual([pass,{id:'otro'}]);
    expect(downloadPaymentReceiptPdf.mock.lastCall[0].payment.id).toBe('asiento');
  });

  it('permite desmarcar y elegir otro adulto por nombre sin cambiar los demás', () => {
    render(
      <MemoryRouter>
        <PoolTab
          members={household}
          formatCurrency={formatCurrency}
          dayCashOpen
          poolAccesses={[]}
          paymentPlans={[]}
        />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar socio de pileta' }), {
      target: { value: '7843' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Emma Guadalupe Espejo/ }));

    const emma = checkbox('Emma Guadalupe Espejo');
    const cira = checkbox('Cira Amada Costa');
    const alicia = checkbox('Alicia Romero');
    const matias = checkbox('Matias Juan Espejo Costa');

    expect(emma.disabled).toBe(true);
    expect(cira.checked || cira.disabled).toBe(true);
    expect(alicia.checked || alicia.disabled).toBe(true);
    expect(emma.checked).toBe(false);
    expect(matias.checked).toBe(true);
    expect(screen.getByText(/0 abonados · 4 seleccionados · máximo 4/)).toBeTruthy();
    expect(screen.queryByText(/Tope 4 personas por grupo/)).toBeNull();

    fireEvent.click(matias);
    expect(emma.disabled).toBe(false);
    fireEvent.click(emma.closest('label').querySelector('strong'));

    expect(emma.checked).toBe(true);
    expect(matias.checked).toBe(false);
    expect(screen.getByRole('button', { name: /Cobrar 4/ }).textContent).toContain('360.000');
  });
  it('el QR sigue a los familiares marcados aunque la búsqueda abra otra ficha', () => {
    const members = [person('980100','Titular ficticio','1980-01-01','980100'),
      person('980101','Familiar mayor','2002-01-01','980100'), person('980102','Familiar menor','2009-01-01','980100')];
    render(<MemoryRouter><PoolTab members={members} formatCurrency={formatCurrency} dayCashOpen
      poolAccesses={[]} paymentPlans={[]} /></MemoryRouter>);
    fireEvent.change(screen.getByRole('textbox',{name:'Buscar socio de pileta'}),{target:{value:'980102'}});
    fireEvent.click(screen.getByRole('button',{name:/Familiar menor/}));
    fireEvent.click(checkbox('Familiar menor'));
    fireEvent.click(screen.getByRole('radio',{name:'MP'}));
    expect(screen.getByRole('button',{name:/Cobrar.*180.000.*QR/})).toBeTruthy();
    expect(screen.getByText(/Pileta · N.º 980100, N.º 980101/)).toBeTruthy();
  });

});
