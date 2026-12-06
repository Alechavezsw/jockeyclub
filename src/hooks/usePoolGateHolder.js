import { useCallback, useEffect, useState } from 'react';
import { getGateMember } from '../data/repos/access';
import { familyPrincipalOf } from '../domain/members/households';
import { isSupabaseConfigured } from '../lib/supabase';

/** Consultar al titular elegido evita consultar todo el padrón al escribir en el buscador. */
export function usePoolGateHolder(member, revision) {
  const number = member && (familyPrincipalOf(member) || member.memberId);
  const [snapshot, setSnapshot] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!number || !isSupabaseConfigured) return undefined;
    let active = true;
    getGateMember(number).then(holder => {
      if (!holder) throw new Error('No se encontró el titular del grupo.');
      if (active) setSnapshot({ number, revision, attempt, holder });
    }).catch(() => {
      if (active) setSnapshot({ number, revision, attempt, error: true });
    });
    window.addEventListener('focus', retry);
    return () => { active = false; window.removeEventListener('focus', retry); };
  }, [number, revision, attempt, retry]);
  const current = number && snapshot?.number === number && snapshot.revision === revision && snapshot.attempt === attempt ? snapshot : null;
  return { holder: current?.holder, ready: !isSupabaseConfigured || Boolean(current?.holder), error: current?.error, retry };
}
