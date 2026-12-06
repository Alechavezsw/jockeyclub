import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, Wallet } from 'lucide-react';
import PaymentMethodTiles, { POOL_METHOD_TILES } from '../PaymentMethodTiles';
import MercadoPagoCheckout from '../MercadoPagoCheckout';
import ColoniaAccountCheckout from '../ColoniaAccountCheckout';
import ColoniaFamilyQr from './ColoniaFamilyQr';
import { buildColoniaFamilyReceipt, downloadColoniaEnrollmentReceipt } from '../../domain/colonia/coloniaReceipt';
import { quoteColoniaOpenDue } from '../../domain/colonia/coloniaLate';
import ColoniaPosFields from '../admin/ColoniaPosFields';
import { CLUB_BANK_ACCOUNTS } from '../../domain/members/clubBanks';
import { repos } from '../../data/bootstrap';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  COLONIA_SEASON_2026_2027,
  coloniaMethodLabel,
} from '../../domain/colonia/coloniaConstants';
import {
  buildColoniaPaymentDraft,
  coloniaMercadoPagoAdapterSpec,
  coloniaMethodUsesBank,
  coloniaMethodUsesCard,
  quoteColoniaPos,
} from '../../domain/colonia/coloniaPayments';
import {
  coloniaSourceLabel,
  coloniaStatusLabel,
} from '../../domain/colonia/coloniaPortal';
import { coloniaCollectableScopes, coloniaConceptsForScope, summarizeColoniaAccount } from '../../domain/colonia/coloniaLedger';
import { seasonTariffAmounts, planAmountFor } from '../../domain/colonia/coloniaTariffs';
import { canCollectColonia } from '../../domain/auth/roles';

function money(n) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(Number(n) || 0);
}

/**
 * Caja → Colonia. Cobros solo a colonia_payments (COA 4.1.06).
 * No usa registrar_cobro de cuota social.
 */
export default function ColoniaCashPanel({ roles = [], role, operatorName = '', paymentPlans = [] }) {
  const canCollect = canCollectColonia({ roles, role });
  const [seasons, setSeasons] = useState([]);
  const [seasonId, setSeasonId] = useState(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState(null);
  const [held, setHeld] = useState(null);
  const [family, setFamily] = useState(null);
  const [charges, setCharges] = useState([]);
  const [payments, setPayments] = useState([]);
  const [busy, setBusy] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [accountError, setAccountError] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [method, setMethod] = useState('efectivo');
  const [payScope, setPayScope] = useState(null);
  const [amount, setAmount] = useState('');
  const [ref, setRef] = useState('');
  const [bankId, setBankId] = useState(CLUB_BANK_ACCOUNTS[0]?.id || 'macro');
  const posRef = useRef(null);

  const accountRequest = useRef(0);
  const [tariffs, setTariffs] = useState([]);
  const mpSpec = coloniaMercadoPagoAdapterSpec();
  const account = useMemo(
    () => summarizeColoniaAccount({ charges, payments }),
    [charges, payments],
  );
  const scopes = useMemo(
    () => coloniaCollectableScopes({ charges, payments }),
    [charges, payments],
  );

  useEffect(() => {
    if (!isSupabaseConfigured) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const catalog = await repos.coloniaPortalCatalog();
        const rows = catalog.seasons;
        if (!cancelled) setTariffs(catalog.tariffs || []);
        if (cancelled) return;
        setSeasons(rows || []);
        setSeasonId(rows?.[0]?.id || null);
      } catch (err) {
        if (!cancelled) setError(err?.message || 'No se pudo cargar Colonia.');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!seasonId || query.trim().length < 2) {
      setResults([]);
      setSearched(false);
      return undefined;
    }
    let cancelled = false;
    const handle = setTimeout(async () => {
      setSearching(true);
      setError('');
      try {
        const rows = await repos.searchColoniaEnrollments({ seasonId, query });
        if (!cancelled) {
          setResults(rows || []);
          setSearched(true);
        }
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Búsqueda fallida.');
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [query, seasonId]);

  async function selectEnrollment(row) {
    const request = ++accountRequest.current;
    setAmount('');
    setRef('');
    setSelected(row);
    setFamily(null);
    setHeld(null);
    setMsg('');
    setError('');
    setAccountError('Cargando cuenta…');
    setCharges([]);
    setPayments([]);
    setPayScope(null);
    try {
      const [c, p, order, reconciliation] = await Promise.all([
        repos.listColoniaCharges(row.id),
        repos.listColoniaPayments(row.id),
        repos.coloniaFamilyForEnrollment(row.id),
        canCollect ? repos.coloniaCashReconciliation(row.id) : Promise.resolve(null),
      ]);
      const plan = String(row.plan_key || row.planKey || '');
      const kind = row.student?.member_kind || row.student?.memberKind || 'socio';
      const nextCharges = !reconciliation && plan === 'cuota'
        ? await repos.syncColoniaMonthlyCuotas({
          enrollmentId: row.id,
          charges: c || [],
          season: seasons.find((item) => item.id === row.season_id) || COLONIA_SEASON_2026_2027,
          amount: planAmountFor(seasonTariffAmounts(tariffs, row.season_id), kind, 'cuota'),
        })
        : (c || []);
      if (request !== accountRequest.current) return;
      setAccountError('');
      setCharges(nextCharges || []);
      setPayments(p || []);
      setFamily(order);
      setHeld(reconciliation);
      setAmount(String(quoteColoniaOpenDue({charges:nextCharges, payments:p, season:seasons.find((s) => s.id === row.season_id), planKey:plan}).payable || ''));
    } catch (err) {
      if (request !== accountRequest.current) return;
      setAccountError(err?.message || 'No se pudo abrir la cuenta de Colonia.');
    }
  }

  const due = quoteColoniaOpenDue({charges, payments, season:seasons.find((s) => s.id === selected?.season_id),
    planKey:selected?.plan_key});
  function chooseScope(scope, value) {
    setPayScope(scope);
    setAmount(String(value + (scope === 'inscripcion' ? 0 : due.interest)));
  }

  async function collect() {
    if (!selected || !canCollect) return;
    if (accountError) {
      setError('No se puede cobrar: la cuenta no se pudo verificar.');
      return;
    }
    setBusy(true);
    setError('');
    setMsg('');
    try {
      let pos = null;
      if (coloniaMethodUsesCard(method)) {
        const cur = posRef.current;
        const quoted = quoteColoniaPos({
          amount: Number(amount),
          plans: cur?.plans || paymentPlans,
          planId: cur?.planId,
          percent: cur?.percent,
          fixedAmount: cur?.fixed,
          confirmed: cur?.confirmed === true,
        });
        if (!quoted.ok) {
          setError(quoted.message);
          setBusy(false);
          return;
        }
        pos = quoted.meta;
      }
      const draft = buildColoniaPaymentDraft({
        enrollmentId: selected.id,
        seasonId: selected.season_id,
        studentId: selected.student_id,
        guardianId: selected.guardian_id,
        method,
        amount: Number(amount),
        operatorConfirmed: coloniaMethodUsesCard(method),
        externalReference: ref,
        bankId,
        operatorName,
        idempotencyKey: `caja:${selected.id}:${method}:${payScope || 'todo'}:${amount}:${ref || payments[0]?.id || 'inicio'}`,
      });
      const res = await repos.coloniaRecordPayment({
        enrollmentId: draft.enrollmentId,
        method: draft.method,
        amount: draft.amount,
        status: draft.status,
        externalReference: draft.externalReference,
        idempotencyKey: draft.idempotencyKey,
        operatorName,
        appliesTo: coloniaConceptsForScope(payScope, {interest:payScope === 'inscripcion' ? 0 : due.interest}),
        interest: payScope === 'inscripcion' ? 0 : due.interest,
        bankId: draft.bankId,
        pos,
      });
      setMsg(draft.status === 'confirmed'
        ? (res?.cash_movement_id
          ? `Pago Colonia acreditado (${coloniaMethodLabel(draft.method)}). Entró a la caja del día y al asiento. No imputa cuota social.`
          : `Pago Colonia acreditado (${coloniaMethodLabel(draft.method)}). Quedó el asiento de Colonia. No imputa cuota social.`)
        : `Pago Colonia pendiente (${coloniaMethodLabel(draft.method)}). Entra al asiento cuando se confirme. No imputa cuota social.`);
      await selectEnrollment(selected);
      if (res?.duplicate) setMsg((m) => `${m} Operación idempotente: no se duplicó.`);
    } catch (err) {
      setError(err?.message || err?.details?.[0]?.message || 'No se pudo cobrar.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmPending(paymentId) {
    setBusy(true);
    try {
      await repos.coloniaConfirmPayment(paymentId, operatorName);
      setMsg('Pago confirmado en Colonia.');
      if (selected) await selectEnrollment(selected);
    } catch (err) {
      setError(err?.message || 'No se pudo confirmar.');
    } finally {
      setBusy(false);
    }
  }

  if (!isSupabaseConfigured) {
    return <p className="muted">Colonia requiere cloud.</p>;
  }

  return (
    <div className="colonia-cash-panel">
      <header>
        <h3><Wallet size={18} /> Colonia · Caja</h3>
        <p className="muted">
          Ingresos COA 4.1.06 · {COLONIA_SEASON_2026_2027.code}. Independiente de cuota social.
          Mercado Pago Colonia: {mpSpec.status}.
        </p>
      </header>

      {error ? <p className="alert alert-danger" role="alert">{error}</p> : null}
      {msg ? <p className="alert alert-ok" role="status">{msg}</p> : null}

      <form className="colonia-cash-search" onSubmit={(e) => e.preventDefault()}>
        <select value={seasonId || ''} onChange={(e) => setSeasonId(e.target.value)}>
          {seasons.map((s) => (
            <option key={s.id} value={s.id}>{s.name || s.code}</option>
          ))}
        </select>
        <input
          placeholder="Alumno, responsable, DNI o Nº socio"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={searching}>
          {searching ? <Loader2 className="spin" size={14} /> : <Search size={14} />}
          {' '}
          Buscar
        </button>
      </form>

      {searching ? <p className="muted">Buscando inscriptos…</p> : null}
      {searched && !searching && !results.length ? <p className="muted">Ningún inscripto coincide.</p> : null}

      <ul className="colonia-cash-results">
        {results.map((row) => (
          <li key={row.id}>
            <button type="button" className="btn btn-ghost" onClick={() => selectEnrollment(row)}>
              <strong>{row.student?.full_name}</strong>
              {' · '}
              {row.student?.member_kind === 'socio' ? 'Socio' : 'No socio'}
              {' · '}
              {coloniaStatusLabel(row.status)}
              {' · '}
              {coloniaSourceLabel(row.source)}
              {' · '}
              Resp. {row.guardian?.full_name}
            </button>
          </li>
        ))}
      </ul>

      {selected ? (
        <div className="colonia-cash-detail">
          <h4>{selected.student?.full_name}</h4>
          <p className="muted">
            Plan {selected.plan_key} · {coloniaStatusLabel(selected.status)} · origen {coloniaSourceLabel(selected.source)}
          </p>
          {accountError ? (
            <p className="alert alert-danger" role="alert">
              {accountError} El saldo no se muestra en cero por este error.
              <button type="button" className="btn btn-sm" onClick={() => selectEnrollment(selected)}>Reintentar</button>
            </p>
          ) : (
            <>
              <p>
                Cargos {money(account.totalContracted)} · Cobrado {money(account.totalCollected)} · Saldo {money(account.balanceDue)}
                {account.pendingConfirmation > 0 ? ` · Pendiente verificación ${money(account.pendingConfirmation)}` : ''}
              </p>
              <p className="muted">
                Abierto: inscripción {money(scopes.inscriptionOpen)} · mes/plan {money(scopes.planOpen)}.
                Se cobran por separado o juntos, en la misma cuenta Colonia.
              </p>
            </>
          )}

          {family && !accountError && <section aria-label="Operación familiar de Colonia">
            <p>Cobro familiar · {family.items.map(item => item.name).join(', ')} · {money(family.amount)}</p>
            {family.state === 'open' && family.method === 'mercadopago' && canCollect && !held && <MercadoPagoCheckout
              key={family.id} kind="colonia" mode="qr" amount={family.amount}
              enrollmentId={family.primaryId} coloniaFamilyId={family.id} coloniaScope={family.scope}
              onFamilyReleased={() => selectEnrollment(selected)} label="Abrir QR familiar" onApproved={() => selectEnrollment(selected)} />}
            {family.state === 'posted' && <button className="btn btn-sm" type="button" onClick={async () => {
              try { await downloadColoniaEnrollmentReceipt(buildColoniaFamilyReceipt(family)); }
              catch (err) { setError(err.message); }
            }}>Comprobante familiar</button>}
            {family.state === 'review' && !held && <p role="status">Pago familiar en conciliación administrativa.</p>}
          </section>}
          {held ? (
            <div role="status">
              <p>Mercado Pago recibió {money(held.amount)}. Administración está conciliando la operación {held.providerPaymentId || held.id}.</p>
              <button type="button" className="btn btn-sm" onClick={() => selectEnrollment(selected)}>Actualizar estado</button>
            </div>
          ) : canCollect ? (
            <div className="colonia-cash-form">
              <PaymentMethodTiles
                methods={POOL_METHOD_TILES}
                value={method}
                onChange={(id) => setMethod(id)}
                disabled={busy}
                ariaLabel="Método de pago de Colonia en caja"
              />
              {coloniaMethodUsesBank(method) ? (
                <label>Alias
                  <select value={bankId} onChange={(e) => setBankId(e.target.value)}>
                    {CLUB_BANK_ACCOUNTS.map((bank) => (
                      <option key={bank.id} value={bank.id}>{bank.alias || bank.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <div className="colonia-pay-scopes" role="group" aria-label="Cobro separable">
                {scopes.canPayInscription ? (
                  <button type="button" className="btn btn-sm" disabled={busy || Boolean(accountError)} aria-pressed={payScope === 'inscripcion'} onClick={() => chooseScope('inscripcion', scopes.inscriptionOpen)}>
                    {`Inscripción · ${money(scopes.inscriptionOpen)}`}
                  </button>
                ) : null}
                {scopes.canPayPlan ? (
                  <button type="button" className="btn btn-sm" disabled={busy || Boolean(accountError)} aria-pressed={payScope === 'plan'} onClick={() => chooseScope('plan', scopes.planOpen)}>
                    {`Mes/plan · ${money(scopes.planOpen + due.interest)}`}
                  </button>
                ) : null}
                {scopes.canPayAll ? (
                  <button type="button" className="btn btn-sm primary" disabled={busy || Boolean(accountError)} aria-pressed={payScope === 'todo'} onClick={() => chooseScope('todo', scopes.totalOpen)}>
                    {`Todo · ${money(scopes.totalOpen + due.interest)}`}
                  </button>
                ) : null}
              </div>
              <label>Importe</label>
              <input value={amount} onChange={(e) => { setAmount(e.target.value); setPayScope(null); }} />
              {coloniaMethodUsesBank(method) ? (
                <label>Referencia
                  <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Nº de operación" />
                </label>
              ) : null}
              {coloniaMethodUsesCard(method) ? (
                <ColoniaPosFields
                  amount={Number(amount) || 0}
                  plans={paymentPlans}
                  disabled={busy}
                  sessionRef={posRef}
                />
              ) : null}
              {method === 'mercadopago' && !accountError && !['open','review'].includes(family?.state) &&
                <ColoniaFamilyQr key={selected.id + (payScope || 'todo')} enrollmentId={selected.id}
                  scope={payScope || 'todo'} onApproved={() => selectEnrollment(selected)} />}
              {method === 'mercadopago' && !accountError && !['open','review'].includes(family?.state) &&
                <ColoniaAccountCheckout key={selected.id + (payScope || 'todo') + payments.length} enrollmentId={selected.id}
                  scope={payScope || 'todo'} mode="qr" onApproved={() => selectEnrollment(selected)} />}
              {method === 'mercadopago' ? <MercadoPagoCheckout kind="colonia" mode="qr" amount={Number(amount) || 0}
                enrollmentId={selected.id} coloniaScope={payScope || 'todo'} disabled={busy || Boolean(accountError)}
                onApproved={() => { void selectEnrollment(selected); }} /> : <button type="button" className="btn btn-primary" disabled={busy || Boolean(accountError)} onClick={collect}>
                Registrar cobro Colonia
              </button>}
            </div>
          ) : (
            <p className="muted">Tu rol no puede cobrar Colonia.</p>
          )}

          <h5>Pagos</h5>
          <ul>
            {payments.map((p) => (
              <li key={p.id}>
                {coloniaMethodLabel(p.method)} · {money(p.amount)} · {p.status === 'pending' ? 'Por comprobar' : p.status === 'confirmed' ? 'Acreditado' : p.status}
                {p.external_reference ? ` · ref. ${p.external_reference}` : ''}
                {p.status === 'confirmed' && p.meta?.accountReceiptId && <button type="button" className="btn btn-sm" onClick={async () => {
                  try { await downloadPaymentReceiptPdf(await repos.coloniaAccountReceipt(p.meta.accountReceiptId)); }
                  catch (err) { setError(err.message || 'No se pudo recuperar el comprobante conjunto.'); }
                }}>Comprobante conjunto</button>}
                {p.status === 'pending' && canCollect && !held && p.method !== 'mercadopago' ? (
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => confirmPending(p.id)}>
                    Completar pago
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
