import { useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import PoolTab from '../components/admin/PoolTab';
import { DEFAULT_POOL_SETTINGS } from '../domain/pool/poolAccess';

/**
 * Página de pileta — mismo criterio que /acceso: pantalla propia, sin chrome del panel.
 */
export default function PoolControlView({
  members = [],
  setMembers,
  updateMember = null,
  formatCurrency,
  recordPoolCanon,
  recordPoolSeasonSale,
  recordPoolGuestSale,
  onUpsertMemberAccountEntry = null,
  cashSessions = [],
  cashRegisters = [],
  onOpenDayCash,
  dayCashOpen = null,
  onRefreshDayCash,
  poolAccesses = [],
  setPoolAccesses,
  setEntryLogs,
  poolSettings = DEFAULT_POOL_SETTINGS,
  setPoolSettings,
  onSendMessage = null,
  paymentPlans = [],
}) {
  const navigate = useNavigate();

  return (
    <div className="pool-gate">
      <header className="pool-gate-header">
        <div className="pool-gate-brand">
          <img className="club-mark" src="/escudo-connect-384.webp" alt="Jockey Club" />
          <div>
            <div className="serif-font pool-gate-title">Pileta</div>
            <div className="pool-gate-sub">Sede Rivadavia · Canon de temporada, apto y puerta</div>
            <div className="pool-lanes" aria-hidden="true"><i /><i /><i /><i /></div>
          </div>
        </div>
        <div className="pool-gate-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => navigate('/panel/pool_day')}
          >
            Ingresos de hoy
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => navigate('/panel/dashboard')}
          >
            <ArrowLeft size={14} /> Panel
          </button>
        </div>
      </header>
      <PoolTab
        members={members}
        setMembers={setMembers}
        updateMember={updateMember}
        formatCurrency={formatCurrency}
        recordPoolCanon={recordPoolCanon}
        recordPoolSeasonSale={recordPoolSeasonSale}
        recordPoolGuestSale={recordPoolGuestSale}
        onUpsertMemberAccountEntry={onUpsertMemberAccountEntry}
        cashSessions={cashSessions}
        cashRegisters={cashRegisters}
        onOpenDayCash={onOpenDayCash}
        dayCashOpen={dayCashOpen}
        onRefreshDayCash={onRefreshDayCash}
        poolAccesses={poolAccesses}
        setPoolAccesses={setPoolAccesses}
        onSendMessage={onSendMessage}
        setEntryLogs={setEntryLogs}
        poolSettings={poolSettings}
        setPoolSettings={setPoolSettings}
        paymentPlans={paymentPlans}
      />
    </div>
  );
}
