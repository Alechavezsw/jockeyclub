import { familyPrincipalOf, isFamilyDependent, memberNumberOf } from '../domain/members/households';
import { isSupabaseConfigured } from '../lib/supabase';
import { getGateMember } from './repos/access';

/** La lista local sirve para buscar. Cada lectura vuelve a consultar la ficha y su titular. */
export async function hydrateGateMember(seed, roster = [], read = isSupabaseConfigured ? getGateMember : null) {
  const number = seed?.memberId;
  const cached = roster.find(row => row.memberId === number);
  const member = read ? await read(number) : (cached || (seed?.status ? seed : null));
  if (!member) return { member: null, gateMembers: [] };
  const current = [member];
  if (isFamilyDependent(member)) {
    const key = familyPrincipalOf(member);
    const holder = read ? await read(key) : roster.find(row => memberNumberOf(row) === key);
    if (!holder) throw new Error('Titular sin verificar');
    current.push(holder);
  }
  const numbers = new Set(current.map(memberNumberOf));
  return { member, gateMembers: [...current, ...roster.filter(row => !numbers.has(memberNumberOf(row)))] };
}

/** Combina la lectura de puerta con la ficha usada para el apto y el canon. */
export function withGateHolder(roster, holder) {
  if (!holder) return roster;
  const previous = roster.find(row => String(row.memberId) === String(holder.memberId));
  const current = previous ? { ...previous,
    gateSocialPeriods: holder.gateSocialPeriods,
    verifiedGateAdmissionExceptions: holder.verifiedGateAdmissionExceptions || [],
    status: holder.status ?? previous.status,
    bajaFecha: holder.bajaFecha ?? previous.bajaFecha,
    tier: holder.tier ?? previous.tier,
    cuotaCategories: holder.cuotaCategories ?? previous.cuotaCategories,
    outstandingBalance: holder.outstandingBalance ?? previous.outstandingBalance,
    commissionHousehold: holder.commissionHousehold ?? previous.commissionHousehold,
  } : holder;
  return [current, ...roster.filter(row => row !== previous)];
}
