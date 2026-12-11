import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemberDataEvents } from './memberDataEvents';

const holder = { id: 'holder-id', memberId: '12811' };
const another = { id: 'another-id', memberId: '11891' };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('revisión compartida de fichas y cuentas', () => {
  it('agrupa filas de una transacción y avisa sólo la cuenta afectada', async () => {
    const events = createMemberDataEvents();
    const seen = vi.fn();
    events.subscribe(seen);
    events.publish('member_dues_periods', { new: { member_id: holder.id } });
    events.publish('fee_ledger_lines', { new: { member_number: '012811' } });
    events.publish('members', { new: { id: holder.id, member_number: holder.memberId } });
    expect(events.getRevision(holder)).toBe(0);
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(events.getRevision(holder)).toBe(1);
    expect(events.getRevision(another)).toBe(0);
  });

  it('un cambio de titular avisa al hogar anterior y al nuevo', async () => {
    const events = createMemberDataEvents();
    events.publish('members', {
      old: { id: 'child-id', member_number: '12816', meta: { familyPrincipalNumber: '12811' } },
      new: { id: 'child-id', member_number: '12816', meta: { familyPrincipalNumber: '11891' } },
    });
    await vi.advanceTimersByTimeAsync(150);
    expect(events.getRevision(holder)).toBe(1);
    expect(events.getRevision(another)).toBe(1);
    expect(events.getRevision({ id: 'third', memberId: '10' })).toBe(0);
  });

  it('un borrado sin identidad completa y volver a la pestaña refrescan todas las cuentas', async () => {
    const events = createMemberDataEvents();
    events.publish('fee_ledger_lines', { old: { id: 'line-removed' } });
    await vi.advanceTimersByTimeAsync(150);
    expect(events.getRevision(holder)).toBe(1);
    expect(events.getRevision(another)).toBe(1);
    events.publish('refresh');
    await vi.advanceTimersByTimeAsync(150);
    expect(events.getRevision(holder)).toBe(2);
    expect(events.getRevision(another)).toBe(2);
  });

  it('el integrante relee el acuerdo del titular aunque el aviso sólo traiga UUID', async () => {
    const events = createMemberDataEvents();
    const dependent = { id: 'child-id', memberId: '12816', familyPrincipalNumber: '12811' };
    events.publish('member_payment_plans', { new: { member_id: holder.id } });
    await vi.advanceTimersByTimeAsync(150);
    expect(events.getRevision(dependent)).toBe(1);
    expect(events.getRevision(another)).toBe(0);
  });

  it('no posterga indefinidamente los cambios continuos y permite desuscribirse', async () => {
    const events = createMemberDataEvents();
    const seen = vi.fn();
    const unsubscribe = events.subscribe(seen);
    events.publish('members', { new: { id: holder.id } });
    await vi.advanceTimersByTimeAsync(100);
    events.publish('members', { new: { id: holder.id } });
    await vi.advanceTimersByTimeAsync(50);
    expect(seen).toHaveBeenCalledTimes(1);
    unsubscribe();
    events.publish('members', { new: { id: holder.id } });
    await vi.advanceTimersByTimeAsync(150);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(events.getRevision(holder)).toBe(2);
  });
});
