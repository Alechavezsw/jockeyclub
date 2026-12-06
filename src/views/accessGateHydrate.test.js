import { describe, expect, it, vi } from 'vitest';
import { hydrateGateMember } from '../data/gateStanding';
import { clubEntryGate } from '../domain/pool/seasonDuesGate';

describe('hydrateGateMember', () => {
  it('usa el padrón de demostración cuando no hay servidor', async () => {
    const seed = { memberId: '10927', name: 'María' };
    const roster = [{
      memberId: '10927',
      name: 'María Sol',
      status: 'active',
      unpaidCapital: 0,
      outstandingBalance: 0,
      nextDueDate: '2026-12-10',
    }];
    const { member, gateMembers } = await hydrateGateMember(seed, roster);
    expect(member.name).toBe('María Sol');
    expect(member.unpaidCapital).toBe(0);
    expect(gateMembers.some((m) => m.memberId === '10927')).toBe(true);
  });

  it('incluye al titular del grupo familiar desde el roster', async () => {
    const seed = {
      memberId: '200',
      name: 'Hijo',
      status: 'active',
      unpaidCapital: 0,
      meta: { familyPrincipalNumber: '100' },
      category: 'adherente',
    };
    const roster = [
      seed,
      {
        memberId: '100',
        name: 'Titular',
        status: 'active',
        unpaidCapital: 70000,
        outstandingBalance: 70000,
      },
    ];
    const { gateMembers } = await hydrateGateMember(seed, roster);
    expect(gateMembers.some((m) => m.memberId === '100' && m.unpaidCapital === 70000)).toBe(true);
  });

  it('un pago acreditado al titular habilita el siguiente intento del adherente', async () => {
    const child = { memberId: '12', status: 'active', familyPrincipalNumber: '10', tier: 'socio_familiar' };
    const previous = { memberId: '10', status: 'active', tier: 'socio_familiar', nextDueDate: '2026-12-10', outstandingBalance: 70000, gateSocialPeriods: [{ dueOn: '2026-12-10', capital: 70000 }] };
    let holder = previous;
    const read = vi.fn(async number => number === '12' ? child : holder);
    async function gate() {
      const { member, gateMembers } = await hydrateGateMember(child, [child, previous], read);
      return clubEntryGate(member, { today: '2026-12-11', members: gateMembers });
    }
    expect((await gate()).blocked).toBe(true);
    holder = { ...holder, outstandingBalance: 19000, gateSocialPeriods: [{ dueOn: '2026-12-10', capital: 7000 }] };
    expect((await gate()).blocked).toBe(true);
    holder = { ...holder, outstandingBalance: 12000, gateSocialPeriods: [] };
    expect((await gate()).blocked).toBe(false);
    expect(read).toHaveBeenCalledTimes(6);
    await expect(hydrateGateMember(child, [child, previous], async n => n === '12' ? child : null)).rejects.toThrow(/titular/i);
  });
});
