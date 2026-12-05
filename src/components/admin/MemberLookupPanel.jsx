import { startTransition, useEffect, useMemo, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { memberNumberOf } from '../../domain/members/households';
import { peekMembersDirectory, searchMembersDirectory } from '../../data/repos';
import { isSupabaseConfigured } from '../../lib/supabase';
import { buildMemberLookupIndex, directoryQueryReady, MEMBER_LOOKUP_CAP, searchMemberLookup } from './memberLookup';

const REMOTE_LIMIT = 40;

const moneyFormat = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 0,
});

function formatArs(amount) {
  return moneyFormat.format(Number(amount) || 0);
}

export default function MemberLookupPanel({
  members = [],
  onOpenProfile,
  onOpenPadron,
  autoFocus = true,
  inputId = 'member-lookup-input',
  className = '',
}) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState({ query: '', rows: [] });
  const [busy, setBusy] = useState(false);
  const shown = query.trim();
  const ready = directoryQueryReady(text.trim());
  const index = useMemo(() => buildMemberLookupIndex(members), [members]);
  const localPadron = index.count >= 80;

  const hits = useMemo(() => {
    const remoteRows = remote.query === shown ? remote.rows : [];
    return searchMemberLookup(index, remoteRows, shown);
  }, [index, remote, shown]);

  useEffect(() => {
    const raw = query.trim();
    if (!directoryQueryReady(raw) || !isSupabaseConfigured || localPadron) {
      setRemote({ query: raw, rows: [] });
      setBusy(false);
      return undefined;
    }
    const cached = peekMembersDirectory(raw, { limit: REMOTE_LIMIT });
    if (cached) {
      setRemote({ query: raw, rows: cached });
      setBusy(false);
      return undefined;
    }
    const digits = raw.replace(/\D/g, '');
    const delay = digits.length >= 3 && !/[a-z]/i.test(raw) ? 0 : 60;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setBusy(true);
      searchMembersDirectory(raw, { limit: REMOTE_LIMIT, signal: ctrl.signal })
        .then((rows) => {
          if (ctrl.signal.aborted) return;
          setRemote({ query: raw, rows: rows || [] });
          setBusy(false);
        })
        .catch((err) => {
          if (ctrl.signal.aborted || err?.name === 'AbortError') return;
          setRemote({ query: raw, rows: [] });
          setBusy(false);
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, localPadron]);

  function openHit(member) {
    const id = member?.memberId;
    if (!id || typeof onOpenProfile !== 'function') return;
    onOpenProfile(id);
  }

  return (
    <article className={`member-lookup${className ? ` ${className}` : ''}`}>
      <div className="members-search-hero">
        <label className="members-search-label" htmlFor={inputId}>
          Buscar socio
        </label>
        <div className="members-search-field">
          <Search size={20} aria-hidden="true" className="members-search-icon" />
          <input
            id={inputId}
            type="search"
            className="members-search-input"
            placeholder="Nombre, Nº, DNI o teléfono"
            value={text}
            onChange={(e) => {
              const value = e.target.value;
              setText(value);
              startTransition(() => setQuery(value));
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[0]) {
                e.preventDefault();
                openHit(hits[0]);
              }
            }}
            autoFocus={autoFocus}
            autoComplete="off"
            enterKeyHint="search"
          />
          {text ? (
            <button
              type="button"
              className="members-search-clear"
              onClick={() => {
                setText('');
                startTransition(() => setQuery(''));
              }}
              aria-label="Limpiar búsqueda"
            >
              <X size={16} />
            </button>
          ) : null}
        </div>
        <p className="members-search-hint">
          {!ready ? (
            'Escribí al menos 2 letras o 3 dígitos.'
          ) : busy && !hits.length ? (
            <span className="member-lookup-status">
              <Loader2 size={14} className="spin" aria-hidden="true" /> Buscando…
            </span>
          ) : !hits.length ? (
            'Sin coincidencias.'
          ) : hits.length >= MEMBER_LOOKUP_CAP ? (
            'Seguí escribiendo para afinar.'
          ) : (
            `${hits.length.toLocaleString('es-AR')} socio${hits.length === 1 ? '' : 's'}`
          )}
        </p>
        {typeof onOpenPadron === 'function' ? (
          <button type="button" className="member-lookup-padron" onClick={onOpenPadron}>
            Ver el padrón completo
          </button>
        ) : null}
      </div>

      {hits.length > 0 ? (
        <ul className="payment-receipts-hits">
          {hits.map((row) => {
            const nro = memberNumberOf(row) || row.memberId;
            const doc = row.documentNumber || row.dni || '';
            const balance = Math.max(0, Number(row.outstandingBalance) || 0);
            return (
              <li key={String(row.memberId)}>
                <button type="button" className="payment-receipts-hit" onClick={() => openHit(row)}>
                  <span className="payment-receipts-hit-main">
                    <strong>{row.name || row.fullName}</strong>
                    <small>
                      Nº {nro}
                      {doc ? ` · DNI ${doc}` : ''}
                    </small>
                  </span>
                  <span className={`member-lookup-balance${balance > 0 ? ' is-debt' : ' is-ok'}`}>
                    {balance > 0 ? formatArs(balance) : 'Al día'}
                  </span>
                  <span className="payment-receipts-hit-cta">Abrir ficha</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </article>
  );
}
