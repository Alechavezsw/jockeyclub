import { useState } from 'react';
import { Search, X } from 'lucide-react';
import ModalDialog from '../ModalDialog';
import { LILA_FOLDER_URL, searchLilaMember } from '../../domain/assistant/lilaMemberSearch';

export default function LilaArchiveModal({ member, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [found, setFound] = useState(null);

  const look = async () => {
    setBusy(true);
    setError('');
    try {
      setFound(await searchLilaMember({
        memberId: member?.memberId,
        name: member?.name,
      }));
    } catch (err) {
      setError(err?.message || 'No se pudo leer el archivo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      onClose={onClose}
      labelledBy="lila-archive-title"
      contentStyle={{ width: 'min(94vw, 720px)', padding: '1.1rem', background: 'var(--bg-secondary)' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, marginBottom: '0.75rem' }}>
        <div>
          <h4 id="lila-archive-title" className="serif-font" style={{ margin: 0 }}>
            Archivo LILA
          </h4>
          <p style={{ margin: '0.3rem 0 0', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
            Nº {member?.memberId} · {member?.name}
          </p>
          <a href={LILA_FOLDER_URL} target="_blank" rel="noreferrer" style={{ fontSize: '0.75rem' }}>
            Carpeta LILA
          </a>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} aria-label="Cerrar">
          <X size={14} />
        </button>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: '0.75rem' }}>
        <button type="button" className="btn btn-emerald btn-sm" onClick={look} disabled={busy}>
          <Search size={14} aria-hidden /> {busy ? 'Buscando…' : 'Que JEV busque'}
        </button>
      </div>
      {error ? <p className="conc-error" role="alert">{error}</p> : null}
      {found ? (
        <div>
          <p style={{ margin: '0 0 0.45rem', fontSize: '0.8rem' }}>{found.archivo || found.aviso || 'Sin archivo'}</p>
          {found.aviso && found.archivo ? (
            <p style={{ margin: '0 0 0.45rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>{found.aviso}</p>
          ) : null}
          {found.filas?.length ? (
            <div style={{ overflow: 'auto', maxHeight: 280 }}>
              <table className="data-table">
                <thead>
                  <tr>{(found.encabezado || []).map((cell) => <th key={cell}>{cell}</th>)}</tr>
                </thead>
                <tbody>
                  {found.filas.map((row, index) => (
                    <tr key={index}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: '0.82rem' }}>{found.aviso || 'No hay filas de ese número en la carpeta.'}</p>
          )}
        </div>
      ) : null}
    </ModalDialog>
  );
}
