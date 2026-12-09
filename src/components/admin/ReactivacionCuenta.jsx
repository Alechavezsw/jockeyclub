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

function money(value) {
  return ARS.format(Number(value) || 0);
}

/**
 * Grupo y deuda de esta ficha, cada uno en su tabla.
 * Si es integrante, la cuenta de la titular va aparte y no se cobra acá.
 */
export default function ReactivacionCuenta({ member, lista, movimientos = null }) {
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
  const deudaPropia = dependiente ? pack?.deudaIntegrante : pack?.deudaTitular;
  const saldoPropio = Number(member?.outstandingBalance) || 0;
  const saldoTitularFicha = Number(pack?.ficha?.outstandingBalance);
  const saldoTitularLista = Number(titular?.outstandingBalance);
  const saldoTitular = Number.isFinite(saldoTitularFicha)
    ? saldoTitularFicha
    : (Number.isFinite(saldoTitularLista) ? saldoTitularLista : 0);
  const saldoActual = lista ? money(saldoPropio) : '…';
  const nombreGrupo = fichaGroup;
  const grupoCorte = [String(grupo?.groupName || '').trim(), corteTitular ? `titular Nº ${corteTitular}` : ''].filter(Boolean).join(' · ');
  const grupoConnect = [nombreGrupo, dependiente && principal ? `titular Nº ${principal}` : '', dependiente && titular?.name ? titular.name : ''].filter(Boolean).join(' · ');
  const deudaHint = pack === undefined
    ? '…'
    : (deudaPropia?.total > 0.009
      ? ['Corte 3 nov 2026', deudaPropia.periodos ? `${deudaPropia.periodos} períodos` : ''].filter(Boolean).join(' · ')
      : (deudaPropia
        ? 'Sin deuda al corte 3 nov 2026'
        : 'Este número no tiene deuda en el corte'));
  const titularActiva = titular?.status === 'active' ? 'Sigue activa' : 'No está activa';
  const ledger = Array.isArray(movimientos) ? movimientos : [];
  const abiertos = ledger.filter((row) => Number(row.pending) > 0.009);
  const cerrados = ledger.filter((row) => !(Number(row.pending) > 0.009)).slice(-8);
  const filas = [...abiertos, ...cerrados];

  return (
    <div className="mp-moves-wrap" style={{ marginBottom: '0.75rem' }}>
      <table className="mp-moves">
        <caption>Grupo</caption>
        <thead>
          <tr>
            <th>Origen</th>
            <th>Grupo</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>Corte 3 nov</th>
            <td>{pack === undefined ? '…' : (grupoCorte || 'Sin grupo')}</td>
          </tr>
          <tr>
            <th>Connect</th>
            <td>{pack === undefined ? '…' : (grupoConnect || 'Sin grupo en la ficha')}</td>
          </tr>
        </tbody>
      </table>
      <table className="mp-moves" style={{ marginTop: '0.75rem' }}>
        <caption>Deuda</caption>
        <thead>
          <tr>
            <th>Origen</th>
            <th className="is-num">Importe</th>
            <th>Detalle</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>Corte 3 nov</th>
            <td className="is-num">{pack === undefined ? '…' : money(deudaPropia?.total || 0)}</td>
            <td>{deudaHint}</td>
          </tr>
          <tr>
            <th>Connect</th>
            <td className="is-num">{money(saldoPropio)}</td>
            <td>Saldo vigente de esta ficha, con sus pagos y ajustes registrados.</td>
          </tr>
          <tr>
            <th>Referencia de cuenta</th>
            <td className="is-num">{saldoActual}</td>
            <td>{dependiente && !(saldoPropio > 0.01) ? 'En esta ficha no hay cuota. La de la titular no se cobra acá.' : 'El antecedente histórico no se agrega al saldo actual. Reincorporar no registra un cobro.'}</td>
          </tr>
        </tbody>
      </table>
      {dependiente ? (
        <table className="mp-moves" style={{ marginTop: '0.75rem' }}>
          <caption>Cuenta de la titular, no se cobra acá</caption>
          <thead>
            <tr>
              <th>Origen</th>
              <th className="is-num">Importe</th>
              <th>Detalle</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>Corte 3 nov</th>
              <td className="is-num">{pack === undefined ? '…' : money(pack?.deudaTitular?.total || 0)}</td>
              <td>{`Titular Nº ${principal}`}</td>
            </tr>
            <tr>
              <th>Connect</th>
              <td className="is-num">{pack === undefined ? '…' : money(saldoTitular)}</td>
              <td>{titular?.name ? `${titular.name}. ${titularActiva}.` : titularActiva}</td>
            </tr>
          </tbody>
        </table>
      ) : null}
      <table className="mp-moves" style={{ marginTop: '0.75rem' }}>
        <caption>Movimientos de esta baja</caption>
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Movimiento</th>
            <th className="is-num">Importe</th>
            <th className="is-num">Cobrado</th>
            <th className="is-num">Pendiente</th>
          </tr>
        </thead>
        <tbody>
          {!lista ? (
            <tr><td colSpan={5}>Leyendo los movimientos…</td></tr>
          ) : filas.length ? filas.map((row) => (
            <tr key={row.id || `${row.date}-${row.type}-${row.amount}`} className={Number(row.pending) > 0.009 ? 'is-open' : ''}>
              <td>{row.dateLabel || String(row.date || '').slice(0, 10)}</td>
              <td>{[row.type, row.description].filter(Boolean).join(' · ') || 'Movimiento'}</td>
              <td className="is-num">{money(row.amount || 0)}</td>
              <td className="is-num">{money(row.collected || 0)}</td>
              <td className="is-num">{money(row.pending || 0)}</td>
            </tr>
          )) : (
            <tr><td colSpan={5}>Esta baja no tiene movimientos de cuota.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
