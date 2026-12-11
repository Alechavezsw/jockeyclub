import { afterEach, describe, expect, it, vi } from 'vitest';
import { listFeeLedgerLinesByMemberNumber } from './fees';

const db = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock('./shared', () => ({ sb: () => db, audit: vi.fn() }));

function result(data, error = null) {
  const query = {
    order: vi.fn(() => query),
    range: vi.fn().mockResolvedValue({ data, error }),
  };
  return query;
}

afterEach(() => vi.resetAllMocks());

describe('libro de cuota y tenis con permiso de cuenta propia', () => {
  it('consulta la RPC autorizada y conserva los ceros y el abono pendiente', async () => {
    const query = result([
      { id: 'social', member_number: '9725', type_label: 'Cuota (SOCIO INDIVIDUAL)',
        line_date: '2026-12-01', amount: '40000.00', collected: '40000.00', pending: '0.00' },
      { id: 'tenis', member_number: '9725', type_label: 'Cuota (ABONO TENIS)',
        line_date: '2026-12-01', amount: '12000.00', collected: '0.00', pending: '12000.00' },
    ]);
    db.rpc.mockReturnValue(query);

    const rows = await listFeeLedgerLinesByMemberNumber(' 9725 ');

    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('list_member_fee_ledger_lines', { p_member_number: '9725' });
    expect(db.from).not.toHaveBeenCalled();
    expect(query.range).toHaveBeenCalledWith(0, 499);
    expect(rows).toEqual([
      expect.objectContaining({ id: 'social', memberNumber: '9725', pending: 0, collected: 40000 }),
      expect.objectContaining({ id: 'tenis', date: '2026-12-01', pending: 12000, type: 'Cuota (ABONO TENIS)' }),
    ]);
  });

  it('una lectura vacía confirmada reemplaza cualquier copia anterior', async () => {
    db.rpc.mockReturnValue(result([]));
    expect(await listFeeLedgerLinesByMemberNumber('9725')).toEqual([]);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('un permiso denegado no se convierte en una cuenta sin deuda', async () => {
    db.rpc.mockReturnValue(result(null, { message: 'No podés consultar la cuenta de otro socio.', code: '42501' }));
    await expect(listFeeLedgerLinesByMemberNumber('otro-socio')).rejects.toThrow('No podés consultar la cuenta de otro socio.');
    expect(db.from).not.toHaveBeenCalled();
  });

  it('no pierde meses cuando el socio tiene más de una página de líneas', async () => {
    const first = result(Array.from({ length: 500 }, (_, index) => ({
      id: `line-${index}`, member_number: '9725', type_label: 'Cuota (ABONO TENIS)',
      line_date: '2026-01-01', amount: 12000, pending: 0,
    })));
    const second = result([{ id: 'last', member_number: '9725', type_label: 'Cuota (ABONO TENIS)',
      line_date: '2026-12-01', amount: 12000, pending: 12000 }]);
    db.rpc.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const rows = await listFeeLedgerLinesByMemberNumber('9725');

    expect(rows).toHaveLength(501);
    expect(rows.at(-1)).toMatchObject({ id: 'last', pending: 12000 });
    expect(second.range).toHaveBeenCalledWith(500, 999);
  });
});
