import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, Wallet, FileDown, RefreshCw, CheckCircle2 } from 'lucide-react';
import './ColoniaCashPanel.css';
import PaymentMethodTiles, { POOL_METHOD_TILES } from '../PaymentMethodTiles';
import MercadoPagoCheckout from '../MercadoPagoCheckout';
import ColoniaAccountCheckout from '../ColoniaAccountCheckout';
import ColoniaFamilyQr from './ColoniaFamilyQr';
import { buildColoniaFamilyReceipt, buildColoniaPaidReceiptFromEnrollment, coloniaPlanLabel, downloadColoniaEnrollmentReceipt } from '../../domain/colonia/coloniaReceipt';
import { quoteColoniaOpenDue, coloniaCuotaInterest } from '../../domain/colonia/coloniaLate';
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
  coloniaMethodUsesBank,
  coloniaMethodUsesCard,
  quoteColoniaPos,
} from '../../domain/colonia/coloniaPayments';
import {
  coloniaSourceLabel,
  coloniaStatusLabel,
} from '../../domain/colonia/coloniaPortal';
import { coloniaCollectableScopes, coloniaConceptsForScope, summarizeColoniaAccount, allocateColoniaPayments, moneyArs } from '../../domain/colonia/coloniaLedger';
import { seasonTariffAmounts, planAmountFor } from '../../domain/colonia/coloniaTariffs';
import { canCollectColonia } from '../../domain/auth/roles';

function money(n) {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 2,
  }).format(Number(n) || 0);
}

/**
 * Caja → Colonia. Cobros solo a colonia_payments (COA 4.1.06).
 * No usa registrar_cobro de cuota social.
 */
export default function ColoniaCashPanel({ roles = [], role, operatorName = '', paymentPlans = [], initialEnrollment = null, onAccountChanged }) {
  const canCollect = canCollectColonia({ roles, role });
  const [seasons, setSeasons] = useState([]);
  const [seasonId, setSeasonId] = useState(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState(null);
  const [accountLoading,setAccountLoading]=useState(false);
  const [qrMode,setQrMode]=useState('individual');
  const collecting=useRef(false);
  const openedInitial=useRef(null);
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
        setSeasonId(rows?.find(s=>s.id===initialEnrollment?.season_id)?.id || rows?.[0]?.id || null);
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

  async function selectEnrollment(row, {keepNotice=false}={}) {
    const request = ++accountRequest.current;
    setAmount('');
    setRef('');
    setSelected(row);
    setFamily(null);
    setHeld(null);
    if(!keepNotice) setMsg('');
    setError('');
    setAccountLoading(true);
    setAccountError('');
    setCharges([]);
    setPayments([]);
    setPayScope('todo');
    setQrMode('individual');
    try {
      const [c, p, order, reconciliation, fresh] = await Promise.all([
        repos.listColoniaCharges(row.id),
        repos.listColoniaPayments(row.id),
        repos.coloniaFamilyForEnrollment(row.id),
        canCollect ? repos.coloniaCashReconciliation(row.id) : Promise.resolve(null),
        repos.getColoniaEnrollment(row.id),
      ]);
      const plan = String(row.plan_key || row.planKey || '');
      const kind = row.student?.member_kind || row.student?.memberKind || 'socio';
      if(!fresh?.id) throw new Error('No se pudo verificar la inscripción.');
      const nextCharges = canCollect && fresh.status!=='cancelada' && !reconciliation && plan === 'cuota'
        ? await repos.syncColoniaMonthlyCuotas({
          enrollmentId: row.id,
          charges: c || [],
          season: seasons.find((item) => item.id === row.season_id) || COLONIA_SEASON_2026_2027,
          amount: planAmountFor(seasonTariffAmounts(tariffs, row.season_id), kind, 'cuota'),
        })
        : (c || []);
      if (request !== accountRequest.current) return;
      setAccountError('');
      setSelected(fresh);
      setResults(prev=>prev.map(item=>item.id===fresh.id?fresh:item));
      setCharges(nextCharges || []);
      setPayments(p || []);
      setFamily(order);
      setHeld(reconciliation);
      setAmount(String(quoteColoniaOpenDue({charges:nextCharges, payments:p, season:seasons.find((s) => s.id === row.season_id), planKey:plan, enrolledOn:fresh.created_at || fresh.createdAt}).payable || ''));
    } catch (err) {
      if (request !== accountRequest.current) return;
      setAccountError(err?.message || 'No se pudo abrir la cuenta de Colonia.');
    } finally {
      if(request===accountRequest.current) setAccountLoading(false);
    }
  }

  useEffect(()=>{
    if(initialEnrollment?.id && seasonId && openedInitial.current!==initialEnrollment.id){
      openedInitial.current=initialEnrollment.id;
      void selectEnrollment(initialEnrollment);
    }
  },[initialEnrollment?.id,seasonId]);

  async function refreshAfterPayment(){
    if(!selected) return;
    await selectEnrollment(selected,{keepNotice:true});
    try { await onAccountChanged?.(); } catch { setError('Pago registrado. No se pudo refrescar el listado general; volvé a abrirlo.'); }
  }
  async function downloadReceipt(payment){
    try {
      const receipt=buildColoniaPaidReceiptFromEnrollment({enrollment:selected,charges,payments,paymentId:payment.id});
      if(!receipt) throw new Error('No se pudo recuperar este comprobante.');
      if(receipt.accountReceiptId) await downloadPaymentReceiptPdf(await repos.coloniaAccountReceipt(receipt.accountReceiptId));
      else if(receipt.familyId) await downloadColoniaEnrollmentReceipt(buildColoniaFamilyReceipt(await repos.coloniaFamilyForEnrollment(selected.id,receipt.familyId)));
      else await downloadColoniaEnrollmentReceipt(receipt);
    }catch(err){setError(err.message || 'No se pudo descargar el comprobante.');}
  }

  const due = quoteColoniaOpenDue({charges, payments, season:seasons.find((s) => s.id === selected?.season_id),
    planKey:selected?.plan_key, enrolledOn:selected?.created_at || selected?.createdAt});
  function chooseScope(scope, value) {
    setPayScope(scope);
    setAmount(String(value + (scope === 'inscripcion' ? 0 : due.interest)));
  }

  const maxPayable=payScope==='inscripcion'?due.inscription:payScope==='plan'?due.cuota+due.other+due.interest:due.payable;
  const validAmount=Number.isFinite(Number(amount)) && Number(amount)>0 && Number(amount)<=maxPayable+0.009;
  const ready=Boolean(selected && !accountLoading && !accountError);
  const canCharge=ready && canCollect && selected.status!=='cancelada' && !held && !['open','review'].includes(family?.state) && due.payable>0;
  const allocation=useMemo(()=>allocateColoniaPayments({charges,payments}),[charges,payments]);

  async function collect() {
    if (!canCharge || !validAmount || collecting.current) return;
    if (accountError) {
      setError('No se puede cobrar: la cuenta no se pudo verificar.');
      return;
    }
    collecting.current=true;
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
      let left=moneyArs(amount), interest=0;
      for(const row of scopes.rows){
        if(row.concept==='colonia_interes'||row.open<=0||left<=0) continue;
        if(payScope==='inscripcion' && row.concept!=='colonia_inscripcion') continue;
        if(payScope==='plan' && row.concept==='colonia_inscripcion') continue;
        const surcharge=row.concept==='colonia_cuota' && selected.plan_key==='cuota'?coloniaCuotaInterest(row.open,row.month,undefined,seasons.find(s=>s.id===selected.season_id),selected.created_at || selected.createdAt):0;
        const full=moneyArs(row.open+surcharge);
        if(surcharge>0 && left<full-0.009) throw new Error('La cuota vencida debe cobrarse completa con su recargo.');
        interest=moneyArs(interest+surcharge);
        left=moneyArs(Math.max(0,left-full));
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
        appliesTo: coloniaConceptsForScope(payScope, {interest}),
        interest,
        bankId: draft.bankId,
        pos,
      });
      setMsg(draft.status === 'confirmed'
        ? (res?.cash_movement_id
          ? `Pago Colonia acreditado (${coloniaMethodLabel(draft.method)}). Entró a la caja del día y al asiento. No imputa cuota social.`
          : `Pago Colonia acreditado (${coloniaMethodLabel(draft.method)}). Quedó el asiento de Colonia. No imputa cuota social.`)
        : `Pago Colonia pendiente (${coloniaMethodLabel(draft.method)}). Entra al asiento cuando se confirme. No imputa cuota social.`);
      await refreshAfterPayment();
      if (res?.duplicate) setMsg((m) => `${m} Operación idempotente: no se duplicó.`);
    } catch (err) {
      setError(err?.message || err?.details?.[0]?.message || 'No se pudo cobrar.');
    } finally {
      collecting.current=false;
      setBusy(false);
    }
  }

  async function confirmPending(paymentId) {
    if(!ready || held || collecting.current || !canCollect) return;
    collecting.current=true;
    setBusy(true);
    try {
      await repos.coloniaConfirmPayment(paymentId, operatorName);
      setMsg('Pago confirmado en Colonia.');
      await refreshAfterPayment();
    } catch (err) {
      setError(err?.message || 'No se pudo confirmar.');
    } finally {
      collecting.current=false;
      setBusy(false);
    }
  }

  if (!isSupabaseConfigured) {
    return <p className="muted">Colonia requiere cloud.</p>;
  }

  return (
    <div className="colonia-desk">
      {!initialEnrollment && <header className="colonia-desk-title"><h3><Wallet size={20}/> Cobranza de Colonia</h3><p>Buscá un alumno y consultá su cuenta.</p></header>}
      {error && <p className="alert alert-danger" role="alert">{error}</p>}
      {msg && <p className="alert alert-ok" role="status">{msg}</p>}
      {!initialEnrollment && <>
        <div className="colonia-desk-search">
          <label>Temporada<select value={seasonId||''} disabled={busy} onChange={e=>{accountRequest.current++;setSeasonId(e.target.value);setSelected(null);setAccountLoading(false);setQuery('');setResults([]);}}>
            {seasons.map(s=><option key={s.id} value={s.id}>{s.name||s.code}</option>)}</select></label>
          <label>Buscar alumno<div className="colonia-desk-input"><Search size={18}/><input placeholder="Alumno, responsable, DNI o Nº socio" value={query} disabled={busy} onChange={e=>setQuery(e.target.value)}/></div></label>
        </div>
        {searching && <p className="muted"><Loader2 size={14}/> Buscando…</p>}
        {searched && !searching && !results.length && <p className="muted">No se encontraron inscripciones.</p>}
        {results.length>0 && <div className="colonia-desk-results">{results.map(row=><button key={row.id} type="button" className={selected?.id===row.id?'is-selected':''} disabled={busy} onClick={()=>selectEnrollment(row)}>
          <strong>{row.student?.full_name}</strong><small>{row.guardian?.full_name||'Sin responsable'} · {coloniaPlanLabel(row.plan_key)} · {coloniaStatusLabel(row.status)}</small>
        </button>)}</div>}
      </>}
      {selected && <div className="colonia-desk-account">
        <header className="colonia-desk-title"><div><h4>{selected.student?.full_name}</h4><p>{coloniaPlanLabel(selected.plan_key)} · {selected.guardian?.full_name||'Sin responsable'} · {coloniaStatusLabel(selected.status)}</p></div>
          <button type="button" className="btn btn-sm" disabled={busy||accountLoading} onClick={()=>selectEnrollment(selected,{keepNotice:true})}><RefreshCw size={14}/> Actualizar</button></header>
        {accountLoading ? <p className="muted">Verificando cuenta…</p> : accountError ? <p role="alert" className="alert alert-danger">{accountError} <button className="btn btn-sm" onClick={()=>selectEnrollment(selected)}>Reintentar</button></p> : <>
          <div className="colonia-desk-summary">
            <div><span>Cargos registrados</span><strong>{money(account.totalContracted)}</strong></div>
            <div><span>Pagos acreditados</span><strong>{money(account.totalCollected)}</strong></div>
            <div><span>{account.balanceDue<0?'Saldo a favor':'Saldo pendiente'}</span><strong>{money(Math.abs(account.balanceDue))}</strong></div>
          </div>
          {account.pendingConfirmation>0 && <p className="muted">En verificación: {money(account.pendingConfirmation)}. No cuenta como pago acreditado.</p>}
          {account.isSettled && !held && <p className="colonia-desk-paid"><CheckCircle2 size={17}/> Cuenta al día</p>}
          <section className="colonia-desk-section"><h5>Detalle de la cuenta</h5>
            {allocation.length===0 && <p className="muted">Sin cargos registrados.</p>}
            {allocation.map((row,i)=><div className="colonia-desk-row" key={row.id||i}><div><strong>{row.label}</strong><small>{row.month||'Sin período'}</small></div><div><strong>{money(row.amount)}</strong><small>{row.open>0?'Pendiente '+money(row.open):'Pagado'}</small></div></div>)}
          </section>
          {family && <section className="colonia-desk-section" aria-label="Operación familiar de Colonia">
            <p>Operación familiar · {family.items.map(item=>item.name).join(', ')} · {money(family.amount)}</p>
            {family.state==='open' && family.method==='mercadopago' && canCollect && !held && <MercadoPagoCheckout key={family.id} kind="colonia" mode="qr" amount={family.amount} enrollmentId={family.primaryId} coloniaFamilyId={family.id} coloniaScope={family.scope} onFamilyReleased={refreshAfterPayment} label="Abrir QR familiar" onApproved={refreshAfterPayment}/>}
            {family.state==='posted' && <button type="button" className="btn btn-sm" onClick={async()=>{try{await downloadColoniaEnrollmentReceipt(buildColoniaFamilyReceipt(family));}catch(err){setError(err.message);}}}>Comprobante familiar</button>}
            {family.state==='review' && !held && <p role="status">Pago familiar en conciliación administrativa.</p>}
          </section>}
          {held ? <div role="status" className="colonia-desk-section"><p>Mercado Pago recibió {money(held.amount)}. Administración está conciliando la operación {held.providerPaymentId||held.id}.</p><button type="button" className="btn btn-sm" onClick={refreshAfterPayment}>Actualizar estado</button></div> : null}
          {canCharge && <section className="colonia-desk-section colonia-desk-payment">
            <h5>Registrar un pago</h5><label>1. Concepto</label>
            <div className="colonia-desk-scopes" role="group" aria-label="Cobro separable">
              {due.inscription>0 && <button type="button" disabled={busy} aria-pressed={payScope==='inscripcion'} onClick={()=>chooseScope('inscripcion',due.inscription)}>Inscripción<strong>{money(due.inscription)}</strong></button>}
              {due.cuota+due.other>0 && <button type="button" disabled={busy} aria-pressed={payScope==='plan'} onClick={()=>chooseScope('plan',due.cuota+due.other)}>Cuotas / plan<strong>{money(due.cuota+due.other+due.interest)}</strong></button>}
              <button type="button" disabled={busy} aria-pressed={payScope==='todo'} onClick={()=>chooseScope('todo',due.capital)}>Todo lo pendiente<strong>{money(due.payable)}</strong></button>
            </div>
            {due.interest>0 && <p className="muted">Recargo de Colonia: {money(due.interest)} (según cuotas vencidas).</p>}
            <label>2. Importe a cobrar<input type="number" min="0.01" step="0.01" max={maxPayable} value={amount} disabled={busy} onChange={e=>setAmount(e.target.value)}/></label>
            <label>3. Medio de pago</label><PaymentMethodTiles methods={POOL_METHOD_TILES} value={method} onChange={setMethod} disabled={busy} ariaLabel="Método de pago de Colonia en caja"/>
            {coloniaMethodUsesBank(method) && <div className="colonia-desk-search"><label>Cuenta bancaria<select value={bankId} disabled={busy} onChange={e=>setBankId(e.target.value)}>{CLUB_BANK_ACCOUNTS.map(b=><option key={b.id} value={b.id}>{b.alias||b.name}</option>)}</select></label><label>Referencia<input value={ref} disabled={busy} onChange={e=>setRef(e.target.value)} placeholder="Nº de operación"/></label></div>}
            {coloniaMethodUsesCard(method) && <ColoniaPosFields amount={Number(amount)||0} plans={paymentPlans} disabled={busy} sessionRef={posRef}/>}
            {method==='mercadopago' ? <>
              <label>Modalidad QR<select value={qrMode} disabled={busy} onChange={e=>setQrMode(e.target.value)}><option value="individual">Solo este alumno</option><option value="family">Grupo de Colonia</option><option value="account">Cuenta completa del socio</option></select></label>
              {qrMode==='individual' && <MercadoPagoCheckout kind="colonia" mode="qr" amount={Number(amount)||0} enrollmentId={selected.id} coloniaScope={payScope||'todo'} disabled={busy||!validAmount} onApproved={refreshAfterPayment}/>}
              {qrMode==='family' && <ColoniaFamilyQr key={selected.id+(payScope||'todo')} enrollmentId={selected.id} scope={payScope||'todo'} onApproved={refreshAfterPayment}/>}
              {qrMode==='account' && <ColoniaAccountCheckout key={selected.id+(payScope||'todo')+payments.length} enrollmentId={selected.id} scope={payScope||'todo'} mode="qr" onApproved={refreshAfterPayment}/>}
            </> : <button type="button" className="btn btn-primary colonia-desk-confirm" disabled={busy||!validAmount} onClick={collect}>{busy?'Registrando…':'Registrar cobro · '+money(amount)}</button>}
          </section>}
          <section className="colonia-desk-section"><h5>Historial de pagos</h5>
            {!payments.length && <p className="muted">Todavía no hay pagos registrados.</p>}
            {payments.map(p=><div className="colonia-desk-row" key={p.id}><div><strong>{coloniaMethodLabel(p.method)} · {money(p.amount)}</strong><small>{p.status==='confirmed'?'Acreditado':p.status==='pending'?'Por comprobar':p.status}{p.external_reference?' · Ref. '+p.external_reference:''}</small><small>{p.confirmed_at||p.created_at?new Date(p.confirmed_at||p.created_at).toLocaleString('es-AR',{timeZone:'America/Argentina/San_Juan'}):''}</small></div>
            {p.status==='confirmed' && <button type="button" className="btn btn-sm" disabled={busy} onClick={()=>downloadReceipt(p)}><FileDown size={15}/> PDF del pago</button>}
            {p.status==='pending' && canCollect && !held && p.method!=='mercadopago' && <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={()=>confirmPending(p.id)}>Completar pago</button>}</div>)}
          </section>
        </>}
      </div>}
    </div>
  );
}
