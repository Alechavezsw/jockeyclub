import { useEffect, useRef, useState } from 'react';
import { getPendingHousehold, persistAltaHousehold } from '../../data/repos/members';

export default function PendingFamilyEnrollment({ titular, onComplete }) {
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    setPending(null);
    setError('');
    getPendingHousehold(titular.id)
      .then(row => { if (active) setPending(row); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [titular.id]);

  async function complete() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const rows = await persistAltaHousehold(titular.memberId);
      setPending(null);
      onComplete(rows);
    } catch (err) {
      setError(err.message || 'No se pudo completar el grupo familiar.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  if (!pending && !error) return null;
  return <section aria-label="Alta familiar pendiente">
    {pending && <>
      <p>Falta completar el alta de {pending.integrantes.map(row => row.name).join(', ')}.</p>
      <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={complete}>
        {busy ? 'Guardando…' : 'Completar grupo familiar'}
      </button>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
