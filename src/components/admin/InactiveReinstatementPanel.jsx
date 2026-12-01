import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { reinstatementOptions } from '../../domain/members/inactiveDebtPlan';

const MODES = [
  ['ordinaria', 'Ordinaria'],
  ['acuerdo', 'Acuerdo especial'],
  ['revision', 'Pendiente de revisión'],
];

function pesos(value) {
  return `$ ${Number(value || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function InactiveReinstatementPanel({ member }) {
  const [plan, setPlan] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reference, setReference] = useState('');
  const [documentRef, setDocumentRef] = useState('');
  const [approvedOn, setApprovedOn] = useState('');
  const [amount, setAmount] = useState('');
  const [conditions, setConditions] = useState('');

  useEffect(() => {
    if (!isSupabaseConfigured || !member?.memberId) return undefined;
    let cancelled = false;
    repos.listInactiveDebtPlan({ memberNumber: member.memberId })
      .then((rows) => {
        if (!cancelled) setPlan(rows?.[0] || null);
      })
      .catch((cause) => {
        if (!cancelled) setError(cause?.message || 'No se pudo leer la deuda histórica.');
      });
    return () => { cancelled = true; };
  }, [member?.memberId]);

  if (!member) return null;
  const balance = Number(member.outstandingBalance) || 0;
  const reading = plan
    ? reinstatementOptions({
      plan: {
        ...plan,
        months: plan.periods || [],
        originalCapital: plan.original_capital,
        originalSurcharge: plan.original_surcharge,
        simulatedCapital: plan.simulated_capital,
        simulatedTotal: plan.simulated_total,
        blockedAmount: plan.blocked_amount,
        creditsApplied: plan.credits_applied,
        monthCount: plan.month_count,
        flags: plan.flags || [],
      },
      balance,
    })
    : null;
  const amounts = reading?.amounts;

  async function choose(modality) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await repos.chooseInactiveReinstatement(member.id, modality);
      setPlan((current) => (current ? { ...current, modality } : current));
      setNotice('Quedó registrada la modalidad. No se generó deuda ni movimiento.');
    } catch (cause) {
      setError(cause?.message || 'No se pudo registrar la modalidad.');
    } finally {
      setBusy(false);
    }
  }

  async function registerAgreement(event) {
    event.preventDefault();
    const status = event.nativeEvent?.submitter?.value === 'aprobado' ? 'aprobado' : 'pendiente';
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await repos.registerInactiveReinstatementAgreement({
        memberId: member.id,
        reference,
        documentRef,
        approvedOn,
        conditions,
        status,
        authorizedAmount: amount === '' ? null : Number(String(amount).replace(/\./g, '').replace(',', '.')),
        principalNumber: member.familyPrincipalNumber || null,
      });
      setNotice(status === 'aprobado'
        ? 'El acuerdo quedó aprobado con el respaldo cargado. El saldo no cambió.'
        : 'El acuerdo quedó pendiente. El saldo no cambió.');
    } catch (cause) {
      setError(cause?.message || 'No se pudo registrar el acuerdo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mp-sheet" aria-label="Reincorporación">
      <h3>Reincorporación</h3>
      <p>La simulación no es deuda exigible. Elegir una modalidad no genera cuota, pago ni asiento.</p>
      {reading?.debtRemains && (!reading.ordinary.available || reading.ordinary.amount == null) ? (
        <p>La simulación en $ 0 no significa que el socio no deba. La deuda histórica sigue en la ficha.</p>
      ) : null}
      {amounts ? (
        <div className="mp-facts">
          <p>Deuda histórica: {pesos(amounts.historicalBalance)}</p>
          <p>Capital de meses comprobados: {pesos(amounts.verifiedMonthlyCapital)}</p>
          <p>Capital actualizado, solo meses comprobados: {pesos(amounts.updatedCapital)}</p>
          <p>Saldos acumulados: {pesos(amounts.accumulated)}</p>
          <p>Restos: {pesos(amounts.partial)}</p>
          <p>Recargos históricos, no se cobran: {pesos(amounts.historicalSurcharge)}</p>
          <p>Créditos aplicados a la simulación: {pesos(amounts.credits)}</p>
          <p>Diferencia sin explicación: {pesos(amounts.unexplained)}</p>
          <p>Meses comprobados: {Number(plan.month_count || 0).toLocaleString('es-AR')}</p>
          {plan.block_reason ? <p>Motivo: {plan.block_reason}</p> : null}
          {member.familyPrincipalNumber ? <p>Grupo familiar, titular Nº {member.familyPrincipalNumber}</p> : null}
        </div>
      ) : (
        <p>No hay una lectura histórica cargada para esta ficha.</p>
      )}
      <p>Acuerdo especial solo se puede elegir cuando el acta tiene un documento distinto y quedó aprobado. Hasta entonces la ficha sigue en revisión.</p>
      <div className="inactive-members-tools" role="group" aria-label="Modalidad de reincorporación">
        {MODES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`btn btn-secondary btn-sm${plan?.modality === id ? ' is-on' : ''}`}
            disabled={busy || (id === 'ordinaria' && !reading?.ordinary.available) || (id === 'acuerdo' && !reading)}
            onClick={() => choose(id)}
          >
            {label}
            {id === 'ordinaria' && reading?.ordinary.available ? ` · ${pesos(reading.ordinary.amount)}` : ''}
          </button>
        ))}
      </div>
      <form onSubmit={registerAgreement}>
        <p>Acuerdo de Comisión Directiva. Queda pendiente si no hay un documento distinto del acta.</p>
        <label>
          Acta
          <input value={reference} onChange={(event) => setReference(event.target.value)} />
        </label>
        <label>
          Respaldo documental
          <input value={documentRef} onChange={(event) => setDocumentRef(event.target.value)} />
        </label>
        <label>
          Fecha de aprobación
          <input type="date" value={approvedOn} onChange={(event) => setApprovedOn(event.target.value)} />
        </label>
        <label>
          Importe autorizado
          <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
        </label>
        <label>
          Condiciones
          <input value={conditions} onChange={(event) => setConditions(event.target.value)} />
        </label>
        <button type="submit" className="btn btn-secondary btn-sm" disabled={busy || !reference.trim()} value="pendiente">
          Registrar acuerdo pendiente
        </button>
        <button
          type="submit"
          className="btn btn-secondary btn-sm"
          disabled={busy || !reference.trim() || !documentRef.trim() || !approvedOn || !conditions.trim() || amount === ''}
          value="aprobado"
        >
          Registrar acuerdo aprobado
        </button>
      </form>
      {notice ? <p>{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
