import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';

function digits(value) {
  return String(value || '').replace(/\D/g, '').replace(/^0+/, '');
}

function fold(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function line(groupName, principal) {
  const name = groupName || 'Sin grupo';
  return principal ? `${name} · titular Nº ${principal}` : name;
}

/** Corte LILA del 3 de noviembre, al lado del grupo que tiene la ficha. No lo pisa. */
export default function GrupoCorte({ memberNumber, fichaPrincipal, fichaGroup }) {
  const [row, setRow] = useState(undefined);

  useEffect(() => {
    const key = String(memberNumber || '').trim();
    if (!key || !isSupabaseConfigured) {
      setRow(null);
      return undefined;
    }
    let live = true;
    setRow(undefined);
    repos.getLilaGrupoFamiliar(key)
      .then((data) => { if (live) setRow(data); })
      .catch(() => { if (live) setRow(null); });
    return () => { live = false; };
  }, [memberNumber]);

  const fichaNum = digits(fichaPrincipal);
  const lilaNum = digits(row?.principalNumber);
  const sameNumber = fichaNum === lilaNum;
  const sameName = fold(fichaGroup) === fold(row?.groupName);
  const compared = row !== undefined;
  const mismatch = compared && row && (!sameNumber || !sameName);
  const missing = compared && !row;

  return (
    <div className="deuda-corte" style={{ marginBottom: '0.65rem' }}>
      <div>
        <div className="mp-balance-label">Grupo anterior</div>
        <div className="mp-balance-value" style={{ fontSize: '0.95rem' }}>
          {row === undefined ? '…' : line(row?.groupName, row?.principalNumber)}
        </div>
        <div className="mp-balance-hint">
          {row?.fechaBaja ? `Baja LILA ${String(row.fechaBaja).slice(0, 10)}` : 'Corte 3 nov 2026'}
          {row?.activo ? ` · ${row.activo}` : ''}
        </div>
      </div>
      <div>
        <div className="mp-balance-label">Grupo de la ficha</div>
        <div className="mp-balance-value" style={{ fontSize: '0.95rem' }}>
          {line(fichaGroup, fichaNum)}
        </div>
        <div className="mp-balance-hint">
          {missing
            ? 'Ese número no está en el listado del corte'
            : (mismatch ? 'No coincide con el corte' : (compared ? 'Coincide con el corte' : '…'))}
        </div>
      </div>
    </div>
  );
}
