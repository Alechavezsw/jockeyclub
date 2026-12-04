import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';

const ARS = new Intl.NumberFormat('es-AR', {
  style: 'currency',
  currency: 'ARS',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function digits(value) {
  return String(value || '').replace(/\D/g, '').replace(/^0+/, '');
}

function day(value) {
  const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

function money(value) {
  return ARS.format(Number(value) || 0);
}

/**
 * Una sola cuenta: la del titular. El integrante se reactiva sin llevarse esa cuota.
 * El grupo que queda es el de la ficha.
 */
export default function ReactivacionCuenta({ member, propia, lista }) {
  const [pack, setPack] = useState(undefined);
  const memberNumber = digits(member?.memberId);
  const principal = digits(member?.familyPrincipalNumber || member?.meta?.familyPrincipalNumber) || memberNumber;
  const fichaGroup = String(member?.familyGroupName || member?.meta?.familyGroupName || '').trim();
  const dependiente = Boolean(principal && memberNumber && principal !== memberNumber);

  useEffect(() => {
    if (!memberNumber || !isSupabaseConfigured) {
      setPack(null);
      return undefined;
    }
    let live = true;
    setPack(undefined);
    const deudaPropia = dependiente
      ? repos.getLilaDeudaAnterior(memberNumber)
      : Promise.resolve(null);
    Promise.all([
      repos.listHouseholdByPrincipal(principal).catch(() => []),
      repos.getMemberByNumber(principal).catch(() => null),
      repos.getLilaDeudaAnterior(principal).catch(() => null),
      deudaPropia.catch(() => null),
      repos.getLilaGrupoFamiliar(memberNumber).catch(() => null),
    ]).then(([people, ficha, deudaTitular, deudaIntegrante, grupo]) => {
      if (live) setPack({ people: people || [], ficha, deudaTitular, deudaIntegrante, grupo });
    }).catch(() => {
      if (live) setPack(null);
    });
    return () => { live = false; };
  }, [memberNumber, principal, dependiente]);

  const titular = (pack?.people || []).find((row) => digits(row.memberId) === principal) || null;
  const grupo = pack?.grupo;
  const corteTitular = digits(grupo?.principalNumber);
  const corteDistinto = Boolean(corteTitular) && corteTitular !== principal;
  const deuda = dependiente ? pack?.deudaTitular : (pack?.deudaTitular || pack?.deudaIntegrante);
  const saldoFicha = Number(pack?.ficha?.outstandingBalance);
  const saldoLista = Number(titular?.outstandingBalance);
  const actualizacionTitular = dependiente
    ? (Number.isFinite(saldoFicha) ? saldoFicha : (Number.isFinite(saldoLista) ? saldoLista : 0))
    : Math.max(Number(propia) || 0, Number.isFinite(saldoFicha) ? saldoFicha : 0, Number.isFinite(saldoLista) ? saldoLista : 0);
  const propiaLista = lista ? money(propia) : '…';
  const titularActiva = titular?.status === 'active' ? ', que sigue activa' : '';
  const cuentaHint = dependiente
    ? `Saldo en Connect de la titular Nº ${principal}${titularActiva}. Esta ficha: ${propiaLista}.`
    : 'Saldo en Connect. Desde el corte se lee de acá.';
  const bajaDia = day(grupo?.fechaBaja);
  const nombreGrupo = fichaGroup;
  const grupoCorte = [String(grupo?.groupName || '').trim(), corteTitular ? `titular Nº ${corteTitular}` : ''].filter(Boolean).join(' · ');
  const grupoConnect = [nombreGrupo, dependiente && principal ? `titular Nº ${principal}` : '', dependiente && titular?.name ? titular.name : ''].filter(Boolean).join(' · ');
  const grupoLinea = grupoCorte || grupoConnect || 'Sin grupo en el corte ni en Connect';
  const corteHint = grupoCorte && !grupoConnect
    ? 'Ese grupo está en el corte. Connect todavía no lo tiene en la ficha.'
    : (!grupoCorte && grupoConnect
      ? `El corte no dejó grupo${bajaDia ? ` (baja ${bajaDia})` : ''}. En Connect está el de la ficha.`
      : (corteDistinto
        ? `En Connect el titular es Nº ${principal}. Desde el corte, el grupo se lee de Connect.`
        : 'Desde el corte, el grupo se lee de Connect.'));
  const deudaHint = pack === undefined
    ? '…'
    : (deuda?.total > 0.009
      ? ['Corte 3 nov 2026', deuda.periodos ? `${deuda.periodos} períodos` : '', dependiente ? `titular Nº ${principal}` : ''].filter(Boolean).join(' · ')
      : (deuda
        ? 'Sin deuda al corte 3 nov 2026'
        : 'Ese número no tiene deuda en el corte'));

  return (
    <div style={{ marginBottom: '0.65rem' }}>
      <div className="mp-balance-label">Grupo familiar</div>
      <div className="mp-balance-value" style={{ fontSize: '0.95rem' }}>
        {pack === undefined ? '…' : grupoLinea}
      </div>
      <div className="mp-balance-hint" style={{ marginBottom: '0.55rem' }}>
        {corteHint}
      </div>

      <div className="deuda-corte">
        <div>
          <div className="mp-balance-label">{dependiente ? 'Deuda del corte, titular' : 'Deuda del corte'}</div>
          <div className="mp-balance-value">
            {pack === undefined ? '…' : money(deuda?.total || 0)}
          </div>
          <div className="mp-balance-hint">
            {deudaHint}
          </div>
        </div>
        <div>
          <div className="mp-balance-label">{dependiente ? 'Saldo en Connect, titular' : 'Saldo en Connect'}</div>
          <div className="mp-balance-value">
            {pack === undefined ? '…' : money(actualizacionTitular)}
          </div>
          <div className="mp-balance-hint">{cuentaHint}</div>
        </div>
      </div>
    </div>
  );
}
