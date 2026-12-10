import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote, Landmark, QrCode, CreditCard, Copy, Check, Split, WalletCards, Wallet,
} from 'lucide-react';
import { CLUB_BANK_ACCOUNTS } from '../domain/members/clubBanks';
import { MIXED_DUES_METHODS } from '../domain/members/memberPayments';
import { buildCardFinancingMeta, computePosFinancing } from '../domain/members/posFinancing';
import { activePaymentPlans, paymentPlanIsInterestFree } from '../domain/system/paymentPlans';

/** Misma lista, orden y textos que el cobro de cuota (CollectDuesModal). */
export const DUES_METHOD_TILES = [
  { id: 'efectivo', label: 'Efectivo', icon: Banknote, hint: 'Caja general' },
  { id: 'a_cuenta', label: 'A cuenta', icon: Wallet, hint: 'Parcial · queda a favor si sobra' },
  { id: 'transferencia', label: 'Transfer.', icon: Landmark, hint: 'Banco del club + comprobante' },
  { id: 'tarjeta', label: 'Pago POS', icon: CreditCard, hint: 'Terminal + voucher' },
  { id: 'debito', label: 'Débito', icon: WalletCards, hint: 'Sin recargo · con comprobante' },
  { id: 'mixto', label: 'Mixto', icon: Split, hint: 'Efectivo + transferencia + POS' },
  { id: 'mercadopago', label: 'MP', icon: QrCode, hint: 'QR de mostrador' },
];

const MIX_OPTIONS = [
  ...MIXED_DUES_METHODS.map((id) => ({
    id,
    label: id === 'efectivo' ? 'Efectivo' : id === 'transferencia' ? 'Transferencia' : 'Pago POS',
  })),
  { id: 'debito', label: 'Débito' },
];

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function newMixLine(method, amount) {
  return {
    key: `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    amount: amount === '' || amount == null ? '' : String(amount),
    bankId: CLUB_BANK_ACCOUNTS[0]?.id || '',
    planId: '',
  };
}

function CopyBtn({ value }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setOk(true);
          setTimeout(() => setOk(false), 1500);
        } catch {
          /* el portapapeles puede estar cerrado */
        }
      }}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '0.2rem 0.45rem' }}
      title="Copiar"
      aria-label="Copiar al portapapeles"
    >
      {ok ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      {ok ? 'OK' : 'Copiar'}
    </button>
  );
}

/**
 * Medios y formulario de cobro, iguales al de una cuota.
 * El derecho a pileta sigue siendo un importe cerrado: A cuenta y Mixto
 * tienen que sumar ese importe.
 */
export default function CollectMethodForm({
  amount = 0,
  formatCurrency,
  disabled = false,
  paymentPlans = [],
  onDraft,
  mercadoPago = null,
  seasonSale = false,
  ariaLabel = 'Método de pago',
  conceptLabel = 'El derecho a pileta',
}) {
  const moneyLabel = typeof formatCurrency === 'function' ? formatCurrency : (value) => String(value ?? 0);
  const due = money(amount);
  const plans = useMemo(
    () => activePaymentPlans(paymentPlans?.length ? paymentPlans : undefined),
    [paymentPlans],
  );
  const [method, setMethod] = useState('efectivo');
  const [bankId, setBankId] = useState(CLUB_BANK_ACCOUNTS[0]?.id || '');
  const [planId, setPlanId] = useState('');
  const [financingPercent, setFinancingPercent] = useState('');
  const [financingFixed, setFinancingFixed] = useState('');
  const [confirmPosTotal, setConfirmPosTotal] = useState(false);
  const [onAccountInput, setOnAccountInput] = useState('');
  const [mixLines, setMixLines] = useState(() => [
    newMixLine('efectivo', ''),
    newMixLine('transferencia', ''),
  ]);

  useEffect(() => {
    if (!seasonSale && !planId && plans[0]) setPlanId(plans[0].id);
  }, [plans, planId, seasonSale]);

  const selectedBank = CLUB_BANK_ACCOUNTS.find((row) => row.id === bankId) || CLUB_BANK_ACCOUNTS[0] || null;
  const selectedPlan = plans.find((row) => row.id === planId) || null;
  const posPreview = useMemo(() => {
    if (method !== 'tarjeta' || !selectedPlan || !(due > 0)) return null;
    try {
      return computePosFinancing({
        socialAmount: due,
        financingBase: due,
        surchargeAmount: 0,
        plan: selectedPlan,
        percent: financingPercent === '' ? null : financingPercent,
        fixedAmount: financingFixed === '' ? null : financingFixed,
      });
    } catch {
      return null;
    }
  }, [method, selectedPlan, due, financingPercent, financingFixed]);

  useEffect(() => {
    setConfirmPosTotal(false);
  }, [due]);

  const mixedCards = useMemo(() => {
    const result = new Map();
    if (!seasonSale) return result;
    for (const row of mixLines) {
      if (row.method !== 'tarjeta' || !row.planId || !(Number(row.amount) > 0)) continue;
      const plan = plans.find(item => item.id === row.planId);
      if (!plan) continue;
      try {
        result.set(row.key, buildCardFinancingMeta(computePosFinancing({
          socialAmount: money(row.amount), financingBase: money(row.amount), plan,
        })));
      } catch { /* El operador debe volver a elegir un plan vigente. */ }
    }
    return result;
  }, [seasonSale, mixLines, plans]);

  const onAccountAmount = money(onAccountInput);
  const mixTotal = money(mixLines.reduce((sum, row) => sum + (Number(row.amount) || 0), 0));
  const onDraftRef = useRef(onDraft);
  onDraftRef.current = onDraft;

  useEffect(() => {
    const hint = DUES_METHOD_TILES.find((row) => row.id === method)?.hint || '';
    let ready = due > 0 && method !== 'mercadopago';
    let blockReason = '';
    let rpcMethod = method;
    let splits = null;
    if (method === 'a_cuenta') {
      rpcMethod = 'efectivo';
      if (Math.abs(onAccountAmount - due) > 0.01) {
        ready = false;
        blockReason = onAccountAmount > 0
          ? `${conceptLabel} se cobra entero. El importe tiene que ser el total.`
          : '';
      }
    }
    if (method === 'mixto') {
      const lines = mixLines
        .map((row) => ({
          method: row.method,
          amount: money(row.amount),
          bankId: row.bankId,
          planId: row.planId || (seasonSale ? '' : plans[0]?.id) || '',
          ...(seasonSale && mixedCards.has(row.key) ? { cardFinancing: mixedCards.get(row.key) } : {}),
          paymentPlanLabel: row.method === 'tarjeta'
            ? (plans.find((plan) => plan.id === (row.planId || (seasonSale ? '' : plans[0]?.id)))?.label || null)
            : null,
        }))
        .filter((row) => row.amount > 0.009);
      if (seasonSale && mixLines.some(row => {
        if (row.method !== 'tarjeta' || !row.planId || !(Number(row.amount) > 0)) return false;
        const card = mixedCards.get(row.key);
        return !card || (card.financingAmount > 0 && row.confirmedVoucher !== card.voucherTotal);
      })) {
        ready = false;
        blockReason = 'Confirmá el cupón de cada tramo de tarjeta.';
      }
      splits = lines;
      rpcMethod = 'mixto';
      if (Math.abs(mixTotal - due) > 0.01 || lines.length < 2) {
        ready = false;
        blockReason = lines.length ? 'La suma del mixto tiene que ser el total.' : '';
      }
    }
    if (seasonSale && method === 'tarjeta' && planId && !posPreview) {
      ready = false;
      blockReason = 'Revisá el plan de tarjeta.';
    }
    if (method === 'tarjeta' && posPreview?.financingAmount > 0.009 && !confirmPosTotal) {
      ready = false;
      blockReason = 'Confirmá el total del cupón.';
    }
    onDraftRef.current?.({
      method,
      hint,
      bankId,
      planId,
      ready,
      blockReason,
      rpcMethod,
      splits,
      confirmPosTotal,
      cardFinancing: method === 'tarjeta' && posPreview ? buildCardFinancingMeta(posPreview) : null,
    });
  }, [
    method, bankId, planId, due, onAccountAmount, mixTotal, mixLines,
    posPreview, confirmPosTotal, plans, seasonSale, mixedCards, conceptLabel,
  ]);

  const pickMethod = (id) => {
    setMethod(id);
    if (id === 'a_cuenta' && onAccountInput === '' && due > 0) {
      setOnAccountInput(String(due));
    }
    if (id === 'mixto' && due > 0) {
      const half = money(due / 2);
      const rest = money(due - half);
      setMixLines([
        newMixLine('efectivo', half),
        newMixLine('transferencia', rest),
      ]);
    }
  };

  const patchMix = (key, patch) => {
    setMixLines((prev) => prev.map((row) => (row.key === key ? { ...row, confirmedVoucher: null, ...patch } : row)));
  };

  return (
    <div className="pay-method-block">
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.75rem', marginBottom: '0.45rem' }}>
        <p style={{ margin: 0, fontSize: '0.72rem', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-gold)', fontWeight: 600 }}>
          Método
        </p>
        <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-muted)', lineHeight: 1.2 }}>
          {DUES_METHOD_TILES.find((row) => row.id === method)?.hint || ''}
        </p>
      </div>
      <div className="collect-methods-grid" role="radiogroup" aria-label={ariaLabel}>
        {DUES_METHOD_TILES.map((item) => {
          const Icon = item.icon;
          const on = method === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={on}
              title={item.hint}
              disabled={disabled}
              className={`collect-method-tile${on ? ' is-on' : ''}`}
              onClick={() => pickMethod(item.id)}
            >
              <Icon size={15} aria-hidden="true" strokeWidth={2.1} />
              <span className="collect-method-tile__label">{item.label}</span>
            </button>
          );
        })}
      </div>

      {method === 'efectivo' ? (
        <div style={{ padding: '0.9rem', borderRadius: 10, border: '1px solid var(--border-glass)', marginBottom: '1rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
            Confirme el cobro en efectivo. Se registrará en <strong style={{ color: 'var(--text-gold)' }}>Caja General</strong>.
          </p>
        </div>
      ) : null}

      {method === 'a_cuenta' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', padding: '0.9rem', borderRadius: 10, border: '1px solid var(--border-glass)', marginBottom: '1rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
            El socio entrega un importe a cuenta. Entra en <strong style={{ color: 'var(--text-gold)' }}>Caja General</strong>.
            {conceptLabel} se cobra entero: el importe tiene que ser el total.
          </p>
          <label className="form-group" style={{ marginBottom: 0 }}>
            <span className="form-label">Importe entregado *</span>
            <input
              className="form-input"
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={onAccountInput}
              disabled={disabled}
              onChange={(event) => setOnAccountInput(event.target.value)}
              placeholder={due > 0 ? `Total ${moneyLabel(due)}` : '0'}
            />
          </label>
        </div>
      ) : null}

      {(method === 'transferencia' || method === 'debito') ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
          {method === 'debito' ? (
            <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
              Registrá un débito ya ejecutado. Acredita en el banco o alias elegido.
            </p>
          ) : null}
          {CLUB_BANK_ACCOUNTS.length > 1 ? (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Alias</label>
              <select
                className="form-input"
                value={bankId}
                disabled={disabled}
                onChange={(event) => setBankId(event.target.value)}
              >
                {CLUB_BANK_ACCOUNTS.map((bank) => (
                  <option key={bank.id} value={bank.id}>{bank.alias || bank.name}</option>
                ))}
              </select>
            </div>
          ) : null}
          {selectedBank?.alias ? (
            <div style={{ padding: '0.85rem', borderRadius: 10, border: '1px solid var(--border-glass)', background: 'rgba(255,255,255,0.02)' }}>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span>Alias: <code style={{ color: 'var(--text-primary)' }}>{selectedBank.alias}</code></span>
                <CopyBtn value={selectedBank.alias} />
              </div>
            </div>
          ) : null}
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '0.85rem 1rem',
              borderRadius: 10,
              border: '1px dashed var(--border-glass)',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
              fontSize: '0.88rem',
            }}
          >
            Adjuntar imagen o PDF del comprobante
            <input type="file" accept="image/*,.pdf,application/pdf" disabled={disabled} style={{ display: 'none' }} />
          </label>
        </div>
      ) : null}

      {method === 'tarjeta' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
            Se registra en <strong style={{ color: 'var(--text-gold)' }}>Tarjetas a cobrar</strong>.
            La financiación es del cupón POS y no se mezcla con la mora del 10&nbsp;%.
          </p>
          <div
            style={{
              padding: '0.85rem',
              borderRadius: 10,
              border: '1px solid var(--border-glass)',
              background: 'rgba(255,255,255,0.02)',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.65rem',
            }}
          >
            <strong style={{ color: 'var(--text-gold)', fontSize: '0.85rem' }}>Financiación con tarjeta</strong>
            {plans.length ? (
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label className="form-label">Plan POS *</label>
                <select
                  className="form-input"
                  value={planId}
                  disabled={disabled}
                  onChange={(event) => {
                    setPlanId(event.target.value);
                    setFinancingPercent('');
                    setFinancingFixed('');
                    setConfirmPosTotal(false);
                  }}
                >
                  {seasonSale && <option value="">Sin financiación</option>}
                  {plans.map((plan) => (
                    <option key={plan.id} value={plan.id}>
                      {plan.label}
                      {plan.installments > 1 && !/cuotas/i.test(plan.label) ? ` · ${plan.installments} cuotas` : ''}
                      {paymentPlanIsInterestFree(plan) && !/sin inter[eé]s/i.test(plan.label) ? ' · sin interés' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                No hay planes activos. El superadmin los carga en Configuración.
              </p>
            )}
            {selectedPlan ? (
              <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                Modalidad del plan:{' '}
                <strong style={{ color: 'var(--text-primary)' }}>
                  {selectedPlan.financingMode === 'club_keeps' ? 'A · club percibe financiación' : 'B · emisor retiene'}
                </strong>
                {' '}(no la cambia el operador de caja).
              </p>
            ) : null}
            {paymentPlanIsInterestFree(selectedPlan) ? (
              <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                Sin interés. El cupón es el importe de este cobro.
              </p>
            ) : null}
            {selectedPlan?.allowOperatorOverride && (selectedPlan.installments || 1) > 1 && !paymentPlanIsInterestFree(selectedPlan) ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
                <label className="form-group" style={{ margin: 0 }}>
                  <span className="form-label">% financiación</span>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={financingPercent}
                    disabled={disabled}
                    placeholder={selectedPlan.financingPercent != null ? String(selectedPlan.financingPercent) : '0'}
                    onChange={(event) => {
                      setFinancingPercent(event.target.value);
                      if (event.target.value !== '') setFinancingFixed('');
                      setConfirmPosTotal(false);
                    }}
                  />
                </label>
                <label className="form-group" style={{ margin: 0 }}>
                  <span className="form-label">Importe fijo</span>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={financingFixed}
                    disabled={disabled}
                    placeholder={selectedPlan.financingFixed != null ? String(selectedPlan.financingFixed) : '0'}
                    onChange={(event) => {
                      setFinancingFixed(event.target.value);
                      if (event.target.value !== '') setFinancingPercent('');
                      setConfirmPosTotal(false);
                    }}
                  />
                </label>
              </div>
            ) : null}
            {posPreview ? (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'grid', gap: 4 }}>
                <div>Capital imputado a cuota: <strong style={{ color: 'var(--text-primary)' }}>{moneyLabel(posPreview.base)}</strong></div>
                <div>Financiación tarjeta: <strong style={{ color: 'var(--text-primary)' }}>{moneyLabel(posPreview.financingAmount)}</strong></div>
                <div>Total cupón: <strong style={{ color: 'var(--emerald-accent)' }}>{moneyLabel(posPreview.voucherTotal)}</strong></div>
                {posPreview.installments > 1 ? (
                  <div>
                    Cuota tarjeta est. ({posPreview.installments}):{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>{moneyLabel(posPreview.installmentAmount)}</strong>
                  </div>
                ) : null}
              </div>
            ) : null}
            {posPreview?.financingAmount > 0.009 ? (
              <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: '0.82rem', color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={confirmPosTotal}
                  disabled={disabled}
                  onChange={(event) => setConfirmPosTotal(event.target.checked)}
                  style={{ marginTop: 2 }}
                />
                <span>
                  Confirmo el total del cupón {moneyLabel(posPreview.voucherTotal)}
                  {' '}(capital + financiación de tarjeta).
                </span>
              </label>
            ) : null}
          </div>
        </div>
      ) : null}

      {method === 'mixto' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem', marginBottom: '1rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
            Combiná medios. La suma debe ser {moneyLabel(due)}.
            QR Mercado Pago one-shot no entra en el mixto. En Pago POS el cupón DATA puede ser mayor al imputado.
          </p>
          {mixLines.map((line, index) => (
            <div
              key={line.key}
              style={{
                padding: '0.85rem',
                borderRadius: 10,
                border: '1px solid var(--border-glass)',
                display: 'flex',
                flexDirection: 'column',
                gap: '0.55rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <strong style={{ color: 'var(--text-gold)', fontSize: '0.82rem' }}>Medio {index + 1}</strong>
                {mixLines.length > 2 ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={disabled}
                    onClick={() => setMixLines((prev) => prev.filter((row) => row.key !== line.key))}
                  >
                    Quitar
                  </button>
                ) : null}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.5rem' }}>
                <label className="form-group" style={{ margin: 0 }}>
                  <span className="form-label">Medio</span>
                  <select
                    className="form-input"
                    value={line.method}
                    disabled={disabled}
                    onChange={(event) => patchMix(line.key, { method: event.target.value })}
                  >
                    {MIX_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>{opt.label}</option>
                    ))}
                  </select>
                </label>
                <label className="form-group" style={{ margin: 0 }}>
                  <span className="form-label">Importe</span>
                  <input
                    className="form-input"
                    type="number"
                    min="0"
                    step="0.01"
                    value={line.amount}
                    disabled={disabled}
                    onChange={(event) => patchMix(line.key, { amount: event.target.value })}
                  />
                </label>
              </div>
              {seasonSale && line.method === 'tarjeta' && <>
                <label>Plan POS
                  <select value={line.planId} disabled={disabled} onChange={e => patchMix(line.key, { planId: e.target.value })}>
                    <option value="">Sin financiación</option>
                    {plans.map(plan => <option key={plan.id} value={plan.id}>{plan.label}</option>)}
                  </select>
                </label>
                {mixedCards.get(line.key)?.financingAmount > 0 && <label>
                  <input type="checkbox" disabled={disabled}
                    checked={line.confirmedVoucher === mixedCards.get(line.key).voucherTotal}
                    onChange={e => patchMix(line.key, { confirmedVoucher: e.target.checked ? mixedCards.get(line.key).voucherTotal : null })} />
                  Confirmo el cupón de {moneyLabel(mixedCards.get(line.key).voucherTotal)}
                </label>}
              </>}
              {line.method === 'transferencia' || line.method === 'debito' ? (
                <label className="form-group" style={{ margin: 0 }}>
                  <span className="form-label">Alias</span>
                  <select
                    className="form-input"
                    value={line.bankId}
                    disabled={disabled}
                    onChange={(event) => patchMix(line.key, { bankId: event.target.value })}
                  >
                    {CLUB_BANK_ACCOUNTS.map((bank) => (
                      <option key={bank.id} value={bank.id}>{bank.alias || bank.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
          ))}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={disabled}
              onClick={() => setMixLines((prev) => [...prev, newMixLine('efectivo', '')])}
            >
              Agregar medio
            </button>
            <span style={{
              fontSize: '0.85rem',
              color: Math.abs(mixTotal - due) > 0.009 ? '#ef4444' : 'var(--emerald-accent)',
            }}>
              Suma {moneyLabel(mixTotal)}
              {Math.abs(mixTotal - due) > 0.009 ? ` · falta ${moneyLabel(due - mixTotal)}` : ' · ok'}
            </span>
          </div>
        </div>
      ) : null}

      {method === 'mercadopago' ? (
        <div style={{ marginBottom: '1rem' }}>{mercadoPago}</div>
      ) : null}
    </div>
  );
}
