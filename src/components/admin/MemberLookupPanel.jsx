import { startTransition, useMemo, useState } from 'react';
import { Loader2, Search, X } from 'lucide-react';
import { memberNumberOf } from '../../domain/members/households';
import { useMemberDirectorySearch } from '../../hooks/useMemberDirectorySearch';
import { buildMemberLookupIndex, directoryQueryReady, MEMBER_LOOKUP_CAP, searchMemberLookup } from './memberLookup';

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
  const shown = query.trim();
  const ready = directoryQueryReady(text.trim());
  const index = useMemo(() => buildMemberLookupIndex(members), [members]);
  const { rows: remoteRows, busy, error } = useMemberDirectorySearch(shown);
  const hits = useMemo(() => searchMemberLookup(index, remoteRows, shown), [index, remoteRows, shown]);

  const current = text.trim() === shown;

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
              if (e.key === 'Enter' && text.trim() === shown && hits[0]) {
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
            'Escribí al menos 2 letras o 2 dígitos.'
          ) : !current || (busy && !hits.length) ? (
            <span className="member-lookup-status">
              <Loader2 size={14} className="spin" aria-hidden="true" /> Buscando…
            </span>
          ) : error ? (
            <span role="status">{error}{hits.length ? ' Mostrando coincidencias locales.' : ''}</span>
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

      {current && hits.length > 0 ? (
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
