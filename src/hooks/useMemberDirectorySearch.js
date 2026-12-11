import { useEffect, useState } from 'react';
import { repos } from '../data/bootstrap';
import { isSupabaseConfigured } from '../lib/supabase';
import { useMemberDataRevision } from './useMemberDataRevision';

const EMPTY = [];
const IDLE = { rows: EMPTY, busy: false, error: '' };
const PENDING = { ...IDLE, busy: true };

export function useMemberDirectorySearch(text, scope = 'operational', enabled = true, limit = 40) {
  const query = text.trim();
  const ready = enabled && isSupabaseConfigured && query.length >= 2;
  const dataRevision = useMemberDataRevision();
  const [revision, setRevision] = useState(0);
  const refresh = () => {
    repos.invalidateMemberSearchCache?.();
    setRevision(value => value + 1);
  };
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!ready) return undefined;
    const options = { scope, limit };
    const cached = repos.peekMembersDirectory(query, options);
    if (cached) {
      setResult({ query, scope, limit, revision, dataRevision, rows: cached, busy: false, error: '' });
      return undefined;
    }
    const controller = new AbortController();
    const delay = /^[\d.\s-]+$/.test(query) && query.replace(/\D/g, '').length >= 3 ? 0 : 80;
    const timer = setTimeout(async () => {
      try {
        const rows = await repos.searchMembersDirectory(query, { ...options, signal: controller.signal });
        if (!controller.signal.aborted) setResult({ query, scope, limit, revision, dataRevision, rows, busy: false, error: '' });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ query, scope, limit, revision, dataRevision, ...IDLE, error: error.message || 'No se pudo buscar en el padrón.' });
      }
    }, delay);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, scope, ready, revision, dataRevision, limit]);

  const current = result?.query === query && result.scope === scope && result.limit === limit && result.revision === revision && result.dataRevision === dataRevision;
  return { ...(ready ? (current ? result : PENDING) : IDLE), refresh };
}
