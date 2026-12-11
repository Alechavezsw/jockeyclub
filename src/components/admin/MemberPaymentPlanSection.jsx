import { useEffect, useState } from 'react';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import { collectionPeriodChoices, isDuesExemptMember } from '../../domain/members/dues';
import { isFamilyDependent } from '../../domain/members/households';
import { memberCreditBalance } from '../../domain/members/memberPayments';
import { duesMonthLabel } from '../../domain/members/duesImputations';
import { applyCreditToPlan, draftPaymentPlan } from '../../domain/members/paymentPlan';
import { useMemberDataRevision } from '../../hooks/useMemberDataRevision';

function blankRow() {
  return {
    key: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    month: '',
    amount: '',
    label: '',
    linked: true,
  };
}

export default function MemberPaymentPlanSection({
  member,
  ledgerLines = [],
  agreement = null,
  corte = null,
  adjustments = null,
  formatCurrency,
  selfService = false,
  onCollect,
  reloadToken = 0,
}) {
  const memberRevision = useMemberDataRevision(member);
  const [plan, setPlan] = useState(undefined);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState(() => [blankRow()]);
  const [origin, setOrigin] = useState('connect');

  useEffect(() => {
    if (!member?.id || !isSupabaseConfigured || typeof repos.listMemberPaymentPlan !== 'function') {
      setPlan(null);
      return undefined;
    }
    let live = true;
    setPlan(undefined);
    repos.listMemberPaymentPlan(member.id)
      .then((row) => { if (live) { setPlan(row || null); setError(''); } })
      .catch((err) => {
        if (!live) return;
        setPlan(null);
        setError(err?.message || 'No se pudo leer el plan.');
      });
    return () => { live = false; };
  }, [member?.id, member?.updatedAt, memberRevision, reloadToken]);

  if (!member) return null;
  if (isDuesExemptMember(member)) {
    return <p className="mp-balance-hint">No abona cuota social. Esta ficha no lleva plan de pagos.</p>;
  }
  if (isFamilyDependent(member)) {
    return <p className="mp-balance-hint">El plan de pagos se arma en la ficha del titular. Esta cuota no se cobra acá.</p>;
  }

  const priced = {
    ...member,
    feeLedgerLines: ledgerLines,
    frozenDuesAgreement: agreement,
    lilaDeudaCorte: corte,
    duesPeriodAdjustments: adjustments || member.duesPeriodAdjustments || [],
  };
  const choices = collectionPeriodChoices(priced, new Date())
    .filter((row) => row.kind !== 'advance' && row.chargeScope !== 'abono_tenis');
  const credit = memberCreditBalance(priced);
  const view = plan ? applyCreditToPlan(plan, credit) : null;

  const save = async () => {
    const written = rows.flatMap((row) => {
      const amount = Number(String(row.amount).replace(',', '.'));
      if (!(amount > 0)) return [];
      const month = String(row.month || '').slice(0, 7);
      const dueOn = /^\d{4}-\d{2}$/.test(month) ? `${month}-10` : '';
      if (!dueOn) return [];
      return [{
        dueOn,
        label: row.linked
          ? (duesMonthLabel(dueOn) || dueOn)
          : (String(row.label || '').trim() || duesMonthLabel(dueOn) || dueOn),
        amount,
        linkedToDues: Boolean(row.linked),
      }];
    });
    const draft = draftPaymentPlan(written, { origin });
    if (!draft) {
      setError('Cargá el importe de cada cuota. Si está vinculada, elegí el mes de la cuota social.');
      return;
    }
    if (!isSupabaseConfigured) {
      setError('El plan se guarda en Connect.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const saved = await repos.saveMemberPaymentPlan(member.id, draft);
      setPlan(saved);
      setRows([blankRow()]);
    } catch (err) {
      setError(err?.message || 'No se pudo guardar el plan.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mp-moves-wrap">
      <p className="mp-balance-hint" style={{ marginBottom: '0.75rem' }}>
        La tarifa de cada cuota se carga a mano. Si está vinculada a una cuota social, el cobro usa ese importe y no la tarifa del catálogo. Si no está vinculada, no mueve la cuota social.
      </p>
      {!selfService ? (
        <div style={{ display: 'grid', gap: '0.45rem', marginBottom: '0.75rem' }}>
          {rows.map((row) => (
            <div key={row.key} style={{ display: 'grid', gridTemplateColumns: '9rem 8rem 1fr auto', gap: '0.4rem', alignItems: 'center' }}>
              <input
                className="form-input"
                type="month"
                value={row.month}
                aria-label="Mes"
                onChange={(event) => setRows((curr) => curr.map((item) => (
                  item.key === row.key ? { ...item, month: event.target.value } : item
                )))}
              />
              <input
                className="form-input"
                type="number"
                min="0"
                step="1"
                placeholder="Importe"
                value={row.amount}
                aria-label="Importe"
                onChange={(event) => setRows((curr) => curr.map((item) => (
                  item.key === row.key ? { ...item, amount: event.target.value } : item
                )))}
              />
              {row.linked ? (
                <span className="mp-balance-hint">Vinculada a la cuota social de ese mes</span>
              ) : (
                <input
                  className="form-input"
                  placeholder="Concepto, si no es cuota social"
                  value={row.label}
                  aria-label="Concepto"
                  onChange={(event) => setRows((curr) => curr.map((item) => (
                    item.key === row.key ? { ...item, label: event.target.value } : item
                  )))}
                />
              )}
              <label className="mp-balance-hint" style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={row.linked}
                  onChange={(event) => setRows((curr) => curr.map((item) => (
                    item.key === row.key ? { ...item, linked: event.target.checked } : item
                  )))}
                />
                Cuota social
              </label>
            </div>
          ))}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setRows((curr) => [...curr, blankRow()])}>
              Agregar cuota
            </button>
            <button
              type="button"
              className={`btn btn-secondary btn-sm${origin === 'previo' ? ' is-on' : ''}`}
              disabled={busy}
              onClick={() => setOrigin((value) => (value === 'previo' ? 'connect' : 'previo'))}
            >
              {origin === 'previo' ? 'Ya estaba vigente' : 'Plan nuevo'}
            </button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={save}>
              Guardar plan
            </button>
            {plan?.status === 'active' && typeof onCollect === 'function' ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onCollect}>
                Cobrar
              </button>
            ) : null}
          </div>
          {choices.length ? (
            <p className="mp-balance-hint">
              Cuotas sociales abiertas para vincular: {choices.map((row) => row.label || row.dueOn).join(', ')}.
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="mp-collect-flash">{error}</p> : null}
      {plan === undefined ? <p className="mp-balance-hint">Leyendo el plan…</p> : null}
      {view ? (
        <table className="mp-moves">
          <caption>{plan.status === 'closed' ? 'Plan saldado' : 'Plan de pagos'}</caption>
          <thead>
            <tr>
              <th>Cuota</th>
              <th>Vínculo</th>
              <th className="is-num">Importe</th>
              <th className="is-num">Pagado</th>
              <th className="is-num">Saldo a favor</th>
              <th className="is-num">A cobrar</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row) => (
              <tr key={row.dueOn} className={row.open > 0.009 ? 'is-open' : ''}>
                <td>{row.label}</td>
                <td>{row.linkedToDues === false ? 'No mueve la cuota social' : 'Cuota social'}</td>
                <td className="is-num">{formatCurrency(row.payable)}</td>
                <td className="is-num">{formatCurrency(row.paid)}</td>
                <td className="is-num">{row.fromCredit > 0.009 ? formatCurrency(row.fromCredit) : ''}</td>
                <td className="is-num">{formatCurrency(row.cash)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : plan === null ? (
        <p className="mp-balance-hint">Esta ficha todavía no tiene plan de pagos.</p>
      ) : null}
      {view && credit > 0.009 ? (
        <p className="mp-balance-hint" style={{ marginTop: '0.55rem' }}>
          Saldo a favor {formatCurrency(credit)}. En el próximo cobro se descuentan {formatCurrency(view.creditUsed)}. Queda a cobrar {formatCurrency(view.cash)}.
        </p>
      ) : null}
    </div>
  );
}
