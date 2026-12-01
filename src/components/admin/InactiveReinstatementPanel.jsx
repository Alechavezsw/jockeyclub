import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { quoteInactiveRegularization, reinstatementOptions } from '../../domain/members/inactiveDebtPlan';
import ReinstatementWizard from './ReinstatementWizard';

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
  const [selected, setSelected] = useState([]);
  const [serverQuote, setServerQuote] = useState(null);
  const [runs, setRuns] = useState([]);
  const [operationKey, setOperationKey] = useState('');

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
    repos.listInactiveReinstatementRuns(member.id)
      .then((rows) => {
        if (!cancelled) setRuns(rows || []);
      })
      .catch(() => {
        if (!cancelled) setRuns([]);
      });
    return () => { cancelled = true; };
  }, [member?.id, member?.memberId]);

  useEffect(() => {
    const verified = (plan?.periods || []).filter((row) => row?.lineKind === 'monthly' && !row.blocked);
    setSelected(verified.map((row) => row.period));
    setServerQuote(null);
  }, [plan?.member_id, plan?.built_at]);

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

  const verified = (plan?.periods || []).filter((row) => row?.lineKind === 'monthly' && !row.blocked);
  const quotePlan = plan ? {
    months: plan.periods || [],
    flags: plan.flags || [],
    klass: plan.klass,
    originalSurcharge: plan.original_surcharge,
    creditsApplied: plan.credits_applied,
  } : null;
  let localQuote = null;
  let localQuoteError = '';
  if (quotePlan && selected.length) {
    try {
      localQuote = quoteInactiveRegularization({
        plan: quotePlan,
        balance,
        selectedPeriods: selected,
      });
    } catch (cause) {
      localQuoteError = cause.message;
    }
  }

  async function simulate(modality) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const quote = await repos.regularizeInactiveMember({
        memberId: member.id,
        periods: selected,
        modality,
        expectedBalance: balance,
        builtAt: plan?.built_at,
        confirm: false,
      });
      setServerQuote(quote);
      setOperationKey(`reinc${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 40));
      setNotice('Simulación del servidor. Todavía no cambia el saldo, no cobra y no reactiva.');
    } catch (cause) {
      setServerQuote(null);
      setError(cause?.message || 'No se pudo simular.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRegularization() {
    if (!serverQuote || !operationKey) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await repos.regularizeInactiveMember({
        memberId: member.id,
        periods: selected,
        modality: serverQuote.modality || 'ordinaria',
        expectedBalance: balance,
        builtAt: plan?.built_at,
        idempotencyKey: operationKey,
        confirm: true,
      });
      setServerQuote(null);
      setRuns(await repos.listInactiveReinstatementRuns(member.id));
      setNotice(`El saldo pasa de ${pesos(result.balance_before)} a ${pesos(result.balance_after)}. El resto histórico es ${pesos(result.residual)}. No se cobró ni se reactivó al socio.`);
    } catch (cause) {
      setError(cause?.message || 'No se pudo confirmar la regularización.');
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
      <ReinstatementWizard member={member} plan={plan} balance={balance} />
      <h3>Detalle de la simulación</h3>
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
      {verified.length ? (
        <div>
          <p>Períodos comprobados. El resto histórico no se condona al regularizar estos meses.</p>
          <ul>
            {verified.map((row) => (
              <li key={row.period}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.includes(row.period)}
                    onChange={(event) => {
                      setServerQuote(null);
                      setSelected((current) => (
                        event.target.checked
                          ? [...current, row.period]
                          : current.filter((period) => period !== row.period)
                      ));
                    }}
                  />
                  {row.period} · capital {pesos(row.capital)} · actualizado {pesos(70000)}
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {localQuote ? (
        <div className="mp-facts">
          <p>Capital original seleccionado: {pesos(localQuote.originalCapital)}</p>
          <p>Capital actualizado: {pesos(localQuote.updatedCapital)}</p>
          <p>Recargos bonificados: {pesos(localQuote.waivedSurcharge)}</p>
          <p>Créditos: {pesos(localQuote.creditsApplied)}</p>
          <p>Importe final de esos períodos: {pesos(localQuote.updatedCapital - localQuote.creditsApplied)}</p>
          <p>Resto histórico pendiente: {pesos(localQuote.residual)}</p>
          <p>Saldo posterior: {pesos(localQuote.balanceAfter)}</p>
        </div>
      ) : null}
      {localQuoteError ? <p>{localQuoteError}</p> : null}
      {serverQuote ? (
        <div className="mp-facts">
          <p>Antes: {pesos(serverQuote.balance_before)}. Después: {pesos(serverQuote.balance_after)}.</p>
          <p>Resto que sigue en la ficha: {pesos(serverQuote.residual)}. Recargo posterior: {pesos(serverQuote.surcharge_after)}.</p>
          <p>Esto no es un cobro y no reincorpora al socio.</p>
        </div>
      ) : null}
      <div className="inactive-members-tools">
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !selected.length} onClick={() => simulate('ordinaria')}>
          Simular regularización
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => simulate('acuerdo')}>
          Simular acuerdo
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !serverQuote || !operationKey} onClick={confirmRegularization}>
          Confirmar regularización
        </button>
      </div>
      {runs.length ? (
        <ul>
          {runs.map((run) => (
            <li key={run.id}>
              {run.modality} · antes {pesos(run.balance_before)} · después {pesos(run.balance_after)} · resto {pesos(run.residual)}
            </li>
          ))}
        </ul>
      ) : null}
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
