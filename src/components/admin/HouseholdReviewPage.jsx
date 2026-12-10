import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canChangeHouseholdTitularidad, canOperateInactiveReinstatement } from '../../domain/auth/roles';
import HouseholdIntegrityPanel from './HouseholdIntegrityPanel';
import FamilyReinstatementAudit from './FamilyReinstatementAudit';

import FamilyMigrationRecoveryPanel from './FamilyMigrationRecoveryPanel';
import { MemberReactivateModal } from './MemberAdminModals';

export default function HouseholdReviewPage({ members = [], setMembers = null, formatCurrency }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [linksOpen, setLinksOpen] = useState(false);
  const [target, setTarget] = useState(null);
  const [revision, setRevision] = useState(0);
  const canRecover = Boolean(setMembers && isSupabaseConfigured) && (user?.role === 'superadmin' || user?.roles?.some(r => (typeof r === 'string' ? r : r?.roleKey || r?.key) === 'superadmin'));
  const canCorrect = canChangeHouseholdTitularidad(user);

  useEffect(() => {
    if ((!linksOpen && canCorrect) || rows) return undefined;
    setError('');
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
  }, [linksOpen, rows, members, canCorrect]);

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

  const refresh = async () => {
    setRows(null);
    setRevision(n => n + 1);
    if (!setMembers || !isSupabaseConfigured) return;
    try {
      const active = await repos.listMembers({ scope: 'active' });
      setMembers(active);
    } catch {
      setError('La operación quedó registrada. Actualizá la pantalla para recargar el padrón.');
    }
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
      {canRecover && <FamilyMigrationRecoveryPanel formatCurrency={formatCurrency} onChanged={refresh} />}
      {error && <p role="alert">{error}</p>}
      <FamilyReinstatementAudit
        reactivationEpoch={revision}
        onReactivate={setMembers && canOperateInactiveReinstatement(user) ? setTarget : undefined}
        onOpenProfile={openProfile}
        onCorrected={onCorrected}
        onOpenLinks={() => setLinksOpen(true)}
      />
      {target && <MemberReactivateModal open initialMember={target} members={members}
        onClose={() => setTarget(null)} onCompleted={refresh} canReviewFamily={canCorrect} />}
    </div>
  );
}
