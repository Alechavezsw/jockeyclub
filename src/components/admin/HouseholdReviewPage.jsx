import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canChangeHouseholdTitularidad } from '../../domain/auth/roles';
import HouseholdIntegrityPanel from './HouseholdIntegrityPanel';
import FamilyReinstatementAudit from './FamilyReinstatementAudit';

export default function HouseholdReviewPage({ members = [], setMembers = null }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [linksOpen, setLinksOpen] = useState(false);
  const canCorrect = canChangeHouseholdTitularidad(user);

  useEffect(() => {
    if (!linksOpen || rows) return undefined;
    if (!isSupabaseConfigured) {
      setRows(Array.isArray(members) ? members : []);
      return undefined;
    }
    let live = true;
    repos.listMembers({ scope: 'all' })
      .then((list) => {
        if (live) setRows(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        if (live) setError(err?.message || 'No se pudo leer el padrón completo.');
      });
    return () => {
      live = false;
    };
  }, [linksOpen, rows, members]);

  const openProfile = (memberNumber) => {
    if (memberNumber) navigate(`/panel/members/${memberNumber}`);
  };

  const onCorrected = ({ id, principal, groupName }) => {
    const patch = { familyPrincipalNumber: principal, familyGroupName: groupName };
    const refresh = (list) => list?.map((row) => (
      row.id === id ? { ...row, ...patch, meta: { ...row.meta, ...patch } } : row
    )) ?? list;
    setRows(refresh);
    setMembers?.(refresh);
  };

  if (linksOpen || !canCorrect) {
    return (
      <div className="household-review-page">
        {canCorrect ? (
          <button type="button" className="btn btn-secondary btn-sm household-review-back" onClick={() => setLinksOpen(false)}>
            Volver a la revisión
          </button>
        ) : null}
        <HouseholdIntegrityPanel
          members={Array.isArray(rows) ? rows : []}
          loading={rows == null && !error}
          error={error}
          complete={Array.isArray(rows)}
          onOpenProfile={openProfile}
        />
      </div>
    );
  }

  return (
    <div className="household-review-page">
      <FamilyReinstatementAudit
        onOpenProfile={openProfile}
        onCorrected={onCorrected}
        onOpenLinks={() => setLinksOpen(true)}
      />
    </div>
  );
}
