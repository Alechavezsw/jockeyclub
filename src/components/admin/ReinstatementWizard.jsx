import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { quoteInactiveRegularization } from '../../domain/members/inactiveDebtPlan';
import { collectGate, nextSocialDue, reinstatementGate } from '../../domain/members/reinstatementCircuit';

const STEPS = ['Identidad', 'Grupo', 'Deuda', 'Regularización', 'Cobro', 'Confirmación', 'Resultado'];
const METHODS = [
  ['efectivo', 'Efectivo'],
  ['transferencia', 'Transferencia verificada'],
  ['debito', 'Débito'],
  ['credito', 'Crédito'],
  ['pos', 'POS'],
  ['mercadopago', 'Mercado Pago aprobado'],
];

function pesos(value) {
  return `$ ${Number(value || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export default function ReinstatementWizard({ member, plan, balance = 0 }) {
  const [step, setStep] = useState(0);
  const [household, setHousehold] = useState([]);
  const [selectedPeople, setSelectedPeople] = useState(() => member?.id ? [member.id] : []);
  const [selectedPeriods, setSelectedPeriods] = useState([]);
  const [method, setMethod] = useState('efectivo');
  const [amount, setAmount] = useState('');
  const [verified, setVerified] = useState(false);
  const [externalStatus, setExternalStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const verifiedMonths = (plan?.periods || []).filter((row) => row?.lineKind === 'monthly' && !row.blocked);
  const quotePlan = plan ? {
    months: plan.periods || [],
    flags: plan.flags || [],
    klass: plan.klass,
    originalSurcharge: plan.original_surcharge,
    creditsApplied: plan.credits_applied,
  } : null;
  let quote = null;
  let quoteError = '';
  if (quotePlan && selectedPeriods.length) {
    try {
      quote = quoteInactiveRegularization({ plan: quotePlan, balance, selectedPeriods });
    } catch (cause) {
      quoteError = cause.message;
    }
  }
  const gate = reinstatementGate({
    nonMember: plan?.klass === 'E',
    balance: quote ? quote.balanceAfter : balance,
    agreementLive: plan?.modality === 'acuerdo',
    hasEconomicDecision: Boolean(plan?.klass === 'A' || plan?.modality === 'acuerdo' || (plan?.month_count > 0)),
  });
  const payGate = collectGate({
    method,
    verified: method === 'transferencia' ? verified : true,
    externalStatus: method === 'mercadopago' ? externalStatus : '',
    amount: Number(String(amount).replace(',', '.')) || 0,
    balance,
  });

  useEffect(() => {
    setSelectedPeriods(verifiedMonths.map((row) => row.period));
  }, [plan?.member_id, plan?.built_at]);

  useEffect(() => {
    const principal = member?.familyPrincipalNumber || member?.memberId;
    if (!principal || typeof repos.listHouseholdHistory !== 'function') return undefined;
    let cancelled = false;
    repos.listHouseholdHistory(principal)
      .then((rows) => { if (!cancelled) setHousehold(rows || []); })
      .catch(() => { if (!cancelled) setHousehold([]); });
    return () => { cancelled = true; };
  }, [member?.familyPrincipalNumber, member?.memberId]);

  async function collect() {
    setBusy(true);
    setError('');
    try {
      const paid = await repos.collectReinstatement({
        memberId: member.id,
        amount: Number(String(amount).replace(',', '.')),
        method,
        idempotencyKey: `reincpay${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 40),
        verified: method !== 'transferencia' || verified,
        externalStatus: method === 'mercadopago' ? externalStatus : null,
      });
      setResult(paid);
      setStep(6);
    } catch (cause) {
      setError(cause?.message || 'No se pudo registrar el cobro.');
    } finally {
      setBusy(false);
    }
  }

  async function reactivate() {
    setBusy(true);
    setError('');
    try {
      const done = await repos.confirmReinstatement({
        memberId: member.id,
        householdIds: selectedPeople.length ? selectedPeople : [member.id],
        idempotencyKey: `reincact${crypto.randomUUID().replace(/-/g, '')}`.slice(0, 40),
      });
      setResult(done);
      setStep(6);
    } catch (cause) {
      setError(cause?.message || 'No se pudo reincorporar.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mp-sheet" aria-label="Asistente de reincorporación">
      <h3>Reincorporación</h3>
      <p>Paso {step + 1} de 7 · {STEPS[step]}. No es un cobro ordinario ni reactiva sola.</p>
      <div className="inactive-members-tools">
        {STEPS.map((label, index) => (
          <button key={label} type="button" className={`btn btn-secondary btn-sm${index === step ? ' is-on' : ''}`} onClick={() => setStep(index)}>
            {index + 1}. {label}
          </button>
        ))}
      </div>

      {step === 0 ? (
        <div className="mp-facts">
          <p>Nº {member?.memberId || '—'}</p>
          <p>Categoría: {member?.tier || '—'}</p>
          <p>Antigüedad: {member?.yearsActive ?? '—'} años</p>
          <p>Baja: {member?.bajaFecha || member?.meta?.bajaFecha || 'Sin fecha'}</p>
        </div>
      ) : null}

      {step === 1 ? (
        <div>
          <p>Se reincorpora solo quien quede marcado. La familia no vuelve entera sola.</p>
          <ul>
            {(household.length ? household : [member]).filter(Boolean).map((row) => {
              const id = row.id || member.id;
              return (
                <li key={id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selectedPeople.includes(id)}
                      onChange={(event) => setSelectedPeople((current) => (
                        event.target.checked ? [...current, id] : current.filter((item) => item !== id)
                      ))}
                    />
                    Nº {row.memberId || row.member_number || member.memberId} · {row.status || member.status || '—'}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {step === 2 ? (
        <div className="mp-facts">
          <p>Deuda histórica: {pesos(balance)}</p>
          <p>Meses comprobados: {verifiedMonths.length}</p>
          <p>Créditos de la simulación: {pesos(plan?.credits_applied)}</p>
          <p>Recargos históricos: {pesos(plan?.original_surcharge)}</p>
          {plan?.block_reason ? <p>{plan.block_reason}</p> : null}
        </div>
      ) : null}

      {step === 3 ? (
        <div>
          <ul>
            {verifiedMonths.map((row) => (
              <li key={row.period}>
                <label>
                  <input
                    type="checkbox"
                    checked={selectedPeriods.includes(row.period)}
                    onChange={(event) => setSelectedPeriods((current) => (
                      event.target.checked ? [...current, row.period] : current.filter((period) => period !== row.period)
                    ))}
                  />
                  {row.period} · {pesos(row.capital)} → {pesos(70000)}
                </label>
              </li>
            ))}
          </ul>
          {quote ? (
            <div className="mp-facts">
              <p>Saldo anterior: {pesos(quote.balanceBefore)}</p>
              <p>Ajuste: {pesos(quote.adjustment)}</p>
              <p>Saldo posterior: {pesos(quote.balanceAfter)}</p>
              <p>Resto histórico: {pesos(quote.residual)}. Regularizar una parte no cancela ese resto.</p>
            </div>
          ) : null}
          {quoteError ? <p>{quoteError}</p> : null}
          <p>Un acuerdo sin documento distinto del acta no alcanza. La confirmación de la regularización sigue en el paso del servidor y no emite recibo.</p>
        </div>
      ) : null}

      {step === 4 ? (
        <div>
          <label>
            Medio
            <select value={method} onChange={(event) => setMethod(event.target.value)}>
              {METHODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label>
            Importe recibido
            <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </label>
          {method === 'transferencia' ? (
            <label>
              <input type="checkbox" checked={verified} onChange={(event) => setVerified(event.target.checked)} />
              La transferencia ya está verificada
            </label>
          ) : null}
          {method === 'mercadopago' ? (
            <label>
              Estado
              <input value={externalStatus} onChange={(event) => setExternalStatus(event.target.value)} placeholder="approved" />
            </label>
          ) : null}
          <p>Saldo restante estimado: {pesos(Math.max(0, balance - (Number(String(amount).replace(',', '.')) || 0)))}</p>
          {payGate.ok ? null : <p>{payGate.reason}</p>}
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !payGate.ok} onClick={collect}>
            Registrar cobro
          </button>
          <p>Una condonación no se cobra acá. Una regularización sin dinero no emite recibo.</p>
        </div>
      ) : null}

      {step === 5 ? (
        <div className="mp-facts">
          <p>{gate.ok ? 'La base puede evaluar la reincorporación.' : gate.reason}</p>
          <p>Integrantes marcados: {selectedPeople.length}</p>
          <p>Próximo vencimiento estimado: {nextSocialDue(new Date().toISOString().slice(0, 10), selectedPeriods)}</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !gate.ok} onClick={reactivate}>
            Confirmar reincorporación
          </button>
        </div>
      ) : null}

      {step === 6 ? (
        <div className="mp-facts">
          {result ? (
            <>
              <p>{result.already_applied ? 'Esa operación ya estaba registrada.' : 'Operación registrada.'}</p>
              {result.receipt_number ? <p>Recibo: {result.receipt_number}</p> : <p>Sin recibo: no hubo un cobro nuevo.</p>}
              {result.balance_after != null ? <p>Saldo pendiente: {pesos(result.balance_after)}</p> : null}
              {result.balance_at != null ? <p>Saldo al reincorporar: {pesos(result.balance_at)}</p> : null}
              {result.next_due ? <p>Próximo vencimiento: {result.next_due}</p> : null}
              <p>El acceso social sigue la categoría. No se habilitan colonia, tenis ni pileta por esta sola operación.</p>
            </>
          ) : <p>Todavía no hay un resultado. El cobro y la reactivación se confirman en los pasos anteriores.</p>}
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
