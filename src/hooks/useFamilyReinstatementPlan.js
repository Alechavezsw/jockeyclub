import { useCallback, useEffect, useState } from 'react';
import { repos } from '../data/bootstrap';
import { isSupabaseConfigured } from '../lib/supabase';
import { useMemberDataRevision } from './useMemberDataRevision';
import { publishMemberDataChange } from '../data/memberDataEvents';

/** A failed read is different from a confirmed absence of a financing plan. */
export function useFamilyReinstatementPlan(member, { enabled = true, reloadToken = 0 } = {}) {
  const memberRevision = useMemberDataRevision(member);
  const memberId = member?.id || '';
  const hasSnapshot = Boolean(member?.financialRevision)
    && Object.hasOwn(member, 'familyReinstatementPlan');
  const fingerprint = JSON.stringify([memberId, member?.outstandingBalance, member?.updatedAt,
    member?.lastPaymentDate, member?.paymentHistory?.length, member?.paymentHistory?.[0]?.id]);
  const [version, setVersion] = useState(0);
  const requestKey = JSON.stringify([fingerprint, memberRevision, version, reloadToken]);
  const [result, setResult] = useState({ memberId: '', plan: null, error: '', loading: false });
  const reload = useCallback(() => {
    if (hasSnapshot) publishMemberDataChange('members', { new: { id: memberId } });
    else setVersion(value => value + 1);
  }, [hasSnapshot, memberId, setVersion]);
  useEffect(() => {
    if (!enabled || !memberId || !isSupabaseConfigured || hasSnapshot) return undefined;
    let live = true;
    Promise.resolve().then(() => {
      if (typeof repos.getFamilyReinstatementPlan !== 'function') {
        throw new Error('No está disponible la consulta del plan de reincorporación.');
      }
      return repos.getFamilyReinstatementPlan(memberId);
    }).then(plan => {
      if (live) setResult({ memberId, requestKey, plan: plan || null, error: '', loading: false });
    }).catch(error => {
      if (live) setResult({ memberId, requestKey, plan: null, error: error?.message || 'No se pudo verificar el plan de reincorporación.', loading: false });
    });
    return () => { live = false; };
  }, [enabled, memberId, requestKey, hasSnapshot]);
  if (!enabled || !memberId || !isSupabaseConfigured) return { plan: null, error: '', loading: false, ready: true, reload };
  if (hasSnapshot) return { plan: member.familyReinstatementPlan, error: '', loading: false, ready: true, reload };
  if (result.memberId !== memberId || result.requestKey !== requestKey) return { plan: null, error: '', loading: true, ready: false, reload };
  return { ...result, ready: !result.loading && !result.error, reload };
}
