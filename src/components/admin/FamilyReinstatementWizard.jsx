import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, FileDown, RefreshCw } from 'lucide-react';
import { repos } from '../../data/bootstrap';
import { formatISODateLongAR, todayISODateAR } from '../../lib/arDate';
import { downloadPaymentReceiptPdf } from '../../domain/members/exportPaymentReceiptPdf';
import { downloadReinstatementUpdatePdf, UPDATE_STATUS, updatePeriodLabel, updateTotals } from '../../domain/accounting/exportReinstatementUpdatePdf';
import ReinstatementFamilyRecovery, { FamilyMemberSearch } from './ReinstatementFamilyRecovery';
import './FamilyReinstatementWizard.css';

const ARS = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const moneyLabel = value => ARS.format(Number(value) || 0);
const round = value => Math.round((Number(value) || 0) * 100) / 100;
const METHODS = { efectivo: 'Efectivo', transferencia: 'Transferencia', pos: 'Tarjeta / POS', mercadopago: 'Mercado Pago' };
const PLAN_STATUS = { active: 'vigente', paid: 'saldado', revoked: 'revocado' };
const MONTH_NAMES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
const MANUAL_REASON = 'Meses impagos seleccionados por Administración para reincorporación.';
const periodKey = (year,index) => `${year}-${String(index+1).padStart(2,'0')}`;
const STEPS = [
  ['update', 'Actualización de deuda'], ['family', 'Grupo familiar'], ['discount', 'Descuento'],
  ['settlement', 'Pago o plan'], ['review', 'Revisión final'],
];

function freshForm() {
  return { updateDebt: false, householdIds: [], links: [], promote: false, discount: '', discountReason: '', resolution: 'pay',
    downPayment: '', method: '', verified: false, reference: '',
    count: '3', firstDueOn: todayISODateAR(), dates: {}, planReference: '',
    conditions: 'Sin intereses adicionales. Según los vencimientos acordados.', reason: '' };
}

function amountInput(raw) {
  if (raw === '') return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && Math.abs(value * 100 - Math.round(value * 100)) < 0.000001
    ? round(value) : NaN;
}

function validDate(raw) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [year, month, day] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function monthAfter(day, offset) {
  if (!validDate(day)) return '';
  const [year, month, date] = day.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + offset, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(date, lastDay)).padStart(2, '0')}`;
}

function scheduleFor(total, count, firstDueOn, dates) {
  const length = Number(count);
  if (!Number.isInteger(length) || length < 1 || length > 24 || !Number.isFinite(total) || total <= 0 || !validDate(firstDueOn)) return [];
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / length);
  const remainder = cents % length;
  return Array.from({ length }, (_, index) => ({
    dueOn: dates[index] ?? monthAfter(firstDueOn, index),
    amount: (base + (index < remainder ? 1 : 0)) / 100,
  }));
}

function staleAccount(error) {
  return error?.code === '40001' || error?.cause?.code === '40001'
    || /snapshot|saldo.*cambi|cuenta.*cambi|ficha.*cambi|grupo.*cambi|volv[eé] a consultar/i.test([error?.message, error?.cause?.message].filter(Boolean).join(' '));
}

function isOperational(person) {
  return typeof person?.operational === 'boolean' ? person.operational : person?.status === 'active';
}

function canReturn(person) {
  return person?.eligible === true && (person.reactivatable === true || !isOperational(person));
}

function validCategoryCorrection(correction) {
  return correction && ['fromTier', 'toTier', 'fromLabel', 'toLabel', 'reason'].every(key =>
    typeof correction[key] === 'string' && correction[key].trim())
    && correction.fromTier !== correction.toTier;
}

function categoryCorrectionText(correction, confirmed = false) {
  return `${confirmed ? 'Categoría corregida' : 'Categoría al confirmar'}: ${correction.fromLabel} → ${correction.toLabel}.`;
}

function updateRowsValid(update, balance) {
  if (!Array.isArray(update.rows) || !update.rows.length) return false;
  const nonnegative = ['originalCapital', 'originalSurcharge', 'originalTotal', 'capital', 'surcharge', 'total'];
  const cents = value => Math.round(value * 100);
  const isAmount = value => typeof value === 'number' && Number.isFinite(value)
    && Math.abs(value * 100 - cents(value)) < 0.000001;
  const amountsValid = ['capitalTotal', 'surchargeTotal', 'unallocatedBalance', 'creditsPreserved'].every(key => isAmount(update[key]) && update[key] >= 0)
    && isAmount(balance) && isAmount(update.balanceAfter) && isAmount(update.adjustment)
    && update.rows.every(row => row && nonnegative.every(key => isAmount(row[key]) && row[key] >= 0)
      && isAmount(row.adjustment)
      && (row.status === 'unallocated'
        ? row.period == null && row.dueOn == null
        : Object.hasOwn(UPDATE_STATUS, row.status) && /^\d{4}-(0[1-9]|1[0-2])$/.test(row.period)
          && validDate(row.dueOn) && row.dueOn.slice(0, 7) === row.period));
  if (!amountsValid) return false;
  const monthly = update.rows.filter(row => row.status !== 'unallocated');
  const unallocated = update.rows.filter(row => row.status === 'unallocated');
  const sum = (rows, key) => rows.reduce((total, row) => total + cents(row[key]), 0);
  // Comprobación del contrato recibido; los importes mostrados y enviados siguen
  // siendo los del servidor, sin valorizar cuotas o recargos en el navegador.
  return update.rows.every(row => cents(row.originalTotal) === cents(row.originalCapital) + cents(row.originalSurcharge)
      && cents(row.total) === cents(row.capital) + cents(row.surcharge)
      && cents(row.adjustment) === cents(row.total) - cents(row.originalTotal))
    && unallocated.every(row => cents(row.adjustment) === 0)
    && sum(monthly, 'capital') === cents(update.capitalTotal)
    && sum(monthly, 'surcharge') === cents(update.surchargeTotal)
    && sum(unallocated, 'total') === cents(update.unallocatedBalance)
    && sum(monthly, 'adjustment') === cents(update.adjustment)
    && cents(update.balanceAfter) === cents(balance) + cents(update.adjustment)
    && cents(update.balanceAfter) === cents(update.capitalTotal) + cents(update.surchargeTotal)
      + cents(update.unallocatedBalance) - cents(update.creditsPreserved);
}

function accountPreview(data, requestedId) {
  if (!data?.member?.id || typeof data.snapshot !== 'string' || !data.snapshot.trim() || !Array.isArray(data.household)
      || data.balance == null || data.balance === '' || !Number.isFinite(Number(data.balance))
      || (data.update?.available && (data.update.balanceAfter == null || !Number.isFinite(Number(data.update.balanceAfter))))
      || (data.requestedMemberId ? data.requestedMemberId !== requestedId : data.member.id !== requestedId)) {
    throw new Error('No se pudo verificar la cuenta y el grupo. Volvé a consultar la actualización de deuda.');
  }
  if (data.update?.available && !updateRowsValid(data.update, data.balance)) {
    throw new Error('No se pudo verificar el desglose mensual de la actualización. Volvé a consultar antes de aplicarla.');
  }
  if ([data.member, ...data.household].some(person => person?.categoryCorrection != null
    && !validCategoryCorrection(person.categoryCorrection))) {
    throw new Error('No se pudo verificar la corrección de categoría del grupo. Volvé a consultar antes de confirmar.');
  }
  if (data.needsFamilyReview != null && typeof data.needsFamilyReview !== 'boolean') {
    throw new Error('No se pudo verificar el vínculo familiar. Volvé a consultar antes de continuar.');
  }
  return data;
}

function UpdateDownload({ preview, applied = false, disabled = false, resolvePreview = null, label = 'Descargar actualización en PDF' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true); setError('');
    try {
      const data = resolvePreview ? await resolvePreview() : preview;
      if (!data) return;
      const update = updateRowsValid(data.update || {}, data.balance) ? data.update
        : { available: false, reason: data.update?.reason || 'No hay una actualización documentada para aplicar.' };
      await downloadReinstatementUpdatePdf({ member: data.member, balance: Number(data.balance), update, applied });
    } catch (err) {
      setError(err?.message || 'No se pudo descargar la actualización. Podés reintentar.');
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className="btn btn-secondary btn-sm" disabled={busy || disabled} onClick={download}>
      <FileDown size={15} aria-hidden="true" />{busy ? 'Preparando PDF…' : label}
    </button>
    {error && <p role="alert" className="family-reinstatement-error">{error}</p>}
  </>;
}

function DebtUpdateBreakdown({ preview, showDownload = true }) {
  const { update } = preview;
  const monthly = update.rows.filter(row => row.status !== 'unallocated');
  const unallocated = update.rows.filter(row => row.status === 'unallocated');
  return <div className="family-update">
    {showDownload && <UpdateDownload preview={preview} />}
    {monthly.length > 0 && <div className="family-update-block"><table className="family-reinstatement-table">
      <caption>Propuesta de actualización por mes</caption>
      <thead><tr><th scope="col">Período</th><th scope="col" className="is-num">Pendiente anterior</th>
        <th scope="col" className="is-num">Capital propuesto</th><th scope="col" className="is-num">Recargo propuesto</th>
        <th scope="col" className="is-num">Total propuesto</th><th scope="col">Detalle</th></tr></thead>
      <tbody>{monthly.map((row, index) => <tr key={`${row.period}-${index}`}>
        <th scope="row">{updatePeriodLabel(row.period)}</th>
        <td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Pendiente anterior" />{moneyLabel(row.originalTotal)}<p className="family-reinstatement-note">
          Capital: {moneyLabel(row.originalCapital)}<br />Recargo: {moneyLabel(row.originalSurcharge)}
        </p></td><td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Capital propuesto" />{moneyLabel(row.capital)}</td>
        <td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Recargo propuesto" />{moneyLabel(row.surcharge)}</td><td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Total propuesto" />{moneyLabel(row.total)}</td>
        <td className="family-update-detail">{row.source === 'manual' ? 'Cuota agregada' : UPDATE_STATUS[row.status]}{row.reason && <p className="family-reinstatement-note">{row.reason}</p>}</td>
      </tr>)}</tbody>
    </table></div>}
    {unallocated.length > 0 && <div className="family-update-block"><table className="family-reinstatement-table">
      <caption>Saldo histórico sin período</caption>
      <thead><tr><th scope="col">Concepto</th><th scope="col" className="is-num">Pendiente anterior</th>
        <th scope="col" className="is-num">Pendiente conservado</th></tr></thead>
      <tbody>{unallocated.map((row, index) => <tr key={index}><th scope="row">Saldo pendiente de conciliación
        {row.reason && <p className="family-reinstatement-note">{row.reason}</p>}
        {row.originalSurcharge > 0 && <p className="family-reinstatement-note">Capital registrado: {moneyLabel(row.originalCapital)}.
          {' '}Recargo histórico registrado: {moneyLabel(row.originalSurcharge)}.</p>}</th>
        <td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Pendiente anterior" />{moneyLabel(row.originalTotal)}</td><td className="is-num"><span className="family-update-label" aria-hidden="true" data-label="Pendiente conservado" />{moneyLabel(row.total)}</td>
      </tr>)}</tbody>
    </table></div>}
    <dl className="family-reinstatement-totals">
      {updateTotals(update).map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{moneyLabel(value)}</dd></Fragment>)}
    </dl>
    {update.creditsPreserved > 0 && <p className="family-reinstatement-note">El total actualizado conserva el crédito ya registrado; no se descuenta nuevamente al pagar.</p>}
  </div>;
}

/** El grupo vuelve al padrón únicamente cuando el servidor confirma la operación completa. */
function FamilyReinstatementSession({ member, onCompleted, onCancel, onBusyChange, canReviewFamily }) {
  const uid = useId();
  const [accountId, setAccountId] = useState(member.id);
  const [step, setStep] = useState('start');
  const [preview, setPreview] = useState(null);
  const [form, setForm] = useState(freshForm);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [review, setReview] = useState(null);
  const [result, setResult] = useState(null);
  const [receiptBusy, setReceiptBusy] = useState(false);
  const [receiptError, setReceiptError] = useState('');
  const [manualYear, setManualYear] = useState(() => todayISODateAR().slice(0,4));
  const [manualPeriods, setManualPeriods] = useState([]);
  const [manualCapital, setManualCapital] = useState('');
  const [manualUseIncluded, setManualUseIncluded] = useState(true);
  const [manualIncluded, setManualIncluded] = useState('');
  const [manualReason, setManualReason] = useState('');
  const attempt = useRef(null);
  const epoch = useRef(0);
  const inFlight = useRef(false);
  const busyCallback = useRef(onBusyChange);

  useEffect(() => { busyCallback.current = onBusyChange; }, [onBusyChange]);
  useEffect(() => { onBusyChange?.(Boolean(busy)); }, [busy, onBusyChange]);
  useEffect(() => () => { epoch.current += 1; busyCallback.current?.(false); }, []);

  function edit(patch, invalidatePayment = false) {
    attempt.current = null;
    setReview(null);
    setError('');
    setForm(previous => ({ ...previous,
      ...(previous.resolution === 'administrative' && ('updateDebt' in patch || 'discount' in patch) ? { resolution: 'pay' } : {}),
      ...patch, ...(invalidatePayment ? { verified: false } : {}) }));
  }

  async function refresh({ afterChange = false, targetId = accountId } = {}) {
    if (!member?.id || inFlight.current) return;
    inFlight.current = true;
    const requestEpoch = ++epoch.current;
    const changingHolder = Boolean(preview) && targetId !== accountId;
    setBusy('prepare'); setError(''); setReview(null);
    if (!changingHolder) setPreview(null);
    setResult(null);
    attempt.current = null;
    try {
      const data = accountPreview(await repos.prepareFamilyReinstatement(targetId), targetId);
      if (requestEpoch !== epoch.current) return;
      const principal = data.household.find(person => person.id === data.member.id);
      if (!principal) throw new Error('La consulta no identifica al titular de la cuenta familiar.');
      const requested = data.household.find(person => person.id === member.id);
      const selected = [principal.id];
      if (requested && requested.id !== principal.id && canReturn(requested)) selected.push(requested.id);
      if (targetId !== member.id && (data.member.id !== targetId || data.needsFamilyReview)) {
        throw new Error('La ficha elegida también es integrante. Elegí la ficha del titular.');
      }
      setAccountId(targetId);
      setPreview(data);
      if (afterChange || changingHolder || data.snapshot !== preview?.snapshot || preview?.update?.manualAdditions?.length) {
        setManualYear(todayISODateAR().slice(0,4)); setManualPeriods([]); setManualCapital('');
        setManualUseIncluded(true); setManualIncluded(''); setManualReason('');
        setForm({ ...freshForm(), householdIds: selected, updateDebt: data.update?.available === true && !data.activationOnly,
          resolution: data.activationOnly ? 'keep' : 'pay' });
      }
      setStep('update');
      setNotice(afterChange ? 'La cuenta o el grupo cambió. Consultamos la información actual: revisá nuevamente los pasos antes de confirmar.'
        : targetId !== member.id ? `Revisá la cuenta del titular y sumá a ${member.name} desde Grupo familiar.` : '');
    } catch (err) {
      if (requestEpoch === epoch.current) {
        setStep(changingHolder ? 'update' : 'start');
        setError(err?.message || 'No se pudo consultar la cuenta familiar.');
      }
    } finally {
      if (requestEpoch === epoch.current) { inFlight.current = false; setBusy(''); }
    }
  }

  const manualAdditions = preview?.update?.manualAdditions || [];
  const manualDefault = preview?.member?.categoryCorrection?.toTier === 'socio_familiar'
    || preview?.member?.tier === 'socio_familiar' ? 70000 : 40000;
  const manualRate = Number(manualCapital || manualDefault);
  const availableIncluded = round((preview?.update?.rows || []).filter(row => row.status === 'unallocated')
    .reduce((sum,row) => sum + Number(row.originalCapital || 0),0));
  // La baja limita la reconstrucción automática, no los meses expresamente
  // seleccionados por Administración para el acuerdo de reincorporación.
  const quoteToday = preview?.manualMonthLimits?.today || todayISODateAR();
  const currentMonth = quoteToday.slice(0,7);
  const baja = preview?.manualMonthLimits?.baja
    || (preview?.member?.id===member.id ? String(member.bajaFecha || member.meta?.bajaFecha || '').slice(0,10) : '');
  const existingPeriods = new Set((preview?.update?.rows || []).map(row => row.period).filter(Boolean));
  function monthUnavailable(period) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || period<'1901-01' || period>currentMonth) return 'Futuro';
    if (existingPeriods.has(period)) return 'Registrado';
    return '';
  }
  const isAfterBaja = period => Boolean(baja && period+'-10'>baja && period!==currentMonth);
  const selectedMonths = [...new Set(manualPeriods)].filter(period=>!monthUnavailable(period)).sort();
  const yearPeriods = MONTH_NAMES.map((_,index)=>periodKey(manualYear,index)).filter(period=>!monthUnavailable(period));
  const maxIncluded = round(Math.min(availableIncluded,selectedMonths.length*manualRate));
  const includedTotal = manualUseIncluded
    ? (manualIncluded.trim()==='' ? maxIncluded : amountInput(manualIncluded)) : 0;
  const canAddManual = selectedMonths.length>0 && manualAdditions.length+selectedMonths.length<=60
    && [40000,70000].includes(manualRate) && Number.isFinite(includedTotal)
    && includedTotal>=0 && includedTotal<=maxIncluded
    && (manualReason.trim()==='' || manualReason.trim().length>=8);
  function toggleMonth(period) {
    setManualIncluded('');
    setManualPeriods(previous=>previous.includes(period)
      ? previous.filter(value=>value!==period) : [...previous,period]);
  }
  function selectYearMonths(select) {
    setManualIncluded('');
    setManualPeriods(previous=>select
      ? [...new Set([...previous,...yearPeriods])] : previous.filter(period=>!period.startsWith(manualYear+'-')));
  }
  const selectedSurcharge = round(selectedMonths.filter(period=>period>='2026-10' && period+'-10'<quoteToday).length*manualRate*0.1);
  const estimatedBalance = round((preview?.update?.available ? Number(preview.update.balanceAfter) : Number(preview?.balance || 0))
    + selectedMonths.length*manualRate + selectedSurcharge - (Number.isFinite(includedTotal)?includedTotal:0));
  function additionsForSelection() {
    // El servidor vuelve a verificar cada mes y la distribución del saldo previo.
    let remaining=round(includedTotal);
    return [...manualAdditions,...selectedMonths.map(period=>{
      const included=round(Math.min(manualRate,remaining));
      remaining=round(remaining-included);
      return { period, capital:manualRate, included,
        reason:manualReason.trim() || MANUAL_REASON,
        ...(isAfterBaja(period) ? {afterBaja:true} : {}) };
    })];
  }
  function addSelectedMonths() {
    if (!canAddManual) return;
    return quoteManual(additionsForSelection());
  }
  function recalculateUpdate() {
    if (selectedMonths.length && !canAddManual) {
      setError('Revisá el importe incluido, la cantidad de meses o la nota antes de recalcular.');
      return;
    }
    return quoteManual(selectedMonths.length ? additionsForSelection() : manualAdditions,{allowNewSnapshot:true});
  }
  async function quoteManual(additions,{allowNewSnapshot=false}={}) {
    if (inFlight.current || !preview) return;
    inFlight.current=true; const requestEpoch=++epoch.current;
    setBusy('manual'); setError('');
    try {
      const data=accountPreview(additions.length
        ? await repos.quoteReinstatementAddedMonths(accountId,additions)
        : await repos.prepareFamilyReinstatement(accountId),accountId);
      if (requestEpoch!==epoch.current) return;
      if (data.member.id!==preview.member.id) throw new Error('Cambió el titular. Volvé a abrir la reincorporación.');
      const changed=data.snapshot!==preview.snapshot;
      if (changed && !allowNewSnapshot) throw new Error('La cuenta cambió. Recalculá la actualización antes de continuar.');
      setPreview(data);
      if (changed) {
        const principal=data.household.find(person=>person.id===data.member.id);
        if (!principal) throw new Error('La consulta no identifica al titular.');
        const requested=data.household.find(person=>person.id===member.id);
        const householdIds=[principal.id];
        if (requested && requested.id!==principal.id && canReturn(requested)) householdIds.push(requested.id);
        setForm({...freshForm(),householdIds,updateDebt:data.update?.available===true && !data.activationOnly,
          resolution:data.activationOnly?'keep':'pay'});
        setNotice('La cuenta se actualizó. Revisá el nuevo total antes de confirmar.');
        attempt.current=null;setReview(null);
      } else {
        edit({ updateDebt: additions.length>0 || data.update?.available===true }, true);
      }
      setManualPeriods([]); setManualIncluded(''); setManualReason('');
      return data;
    } catch(err) {
      if (requestEpoch===epoch.current) setError(err?.message || 'No se pudo agregar la cuota. Revisá el período.');
    } finally {
      if (requestEpoch===epoch.current) { inFlight.current=false; setBusy(''); }
    }
  }

  const activationOnly = preview?.activationOnly === true;
  const needsFamilyReview = preview?.needsFamilyReview === true;
  const canUpdate = preview?.update?.available === true && !activationOnly && !needsFamilyReview;
  const baseBalance = round(form.updateDebt && canUpdate ? preview?.update?.balanceAfter : preview?.balance);
  const discount = amountInput(form.discount);
  const discountValid = Number.isFinite(discount) && discount <= Math.max(baseBalance, 0)
    && (discount === 0 || (preview?.canDiscount && !activationOnly && form.discountReason.trim().length >= 8));
  const finalBalance = round(baseBalance - (Number.isFinite(discount) ? discount : 0));
  const debt = Math.max(finalBalance, 0);
  const downPayment = amountInput(form.downPayment);
  const isPlan = form.resolution === 'plan' && !activationOnly && debt > 0;
  const keepingAccount = activationOnly && preview?.canActivateWithoutPayment === true;
  const administrative = form.resolution === 'administrative';
  const preservesBalance = keepingAccount || administrative;
  const paymentAmount = preservesBalance ? 0 : isPlan ? downPayment : debt;
  const remainder = isPlan ? round(debt - downPayment) : 0;
  const schedule = scheduleFor(remainder, form.count, form.firstDueOn, form.dates);
  const household = [...(preview?.household || []), ...form.links];
  const principalId = preview?.member?.id;
  const selectedPeople = household.filter(person => form.householdIds.includes(person.id));
  const selectionValid = Boolean(principalId && form.householdIds.includes(principalId)
    && (accountId === member.id || form.householdIds.includes(member.id))
    && selectedPeople.length === form.householdIds.length
    && selectedPeople.every(person => person.id === principalId
      ? (activationOnly || canReturn(person))
      : person.staged || canReturn(person))
    && (!activationOnly || selectedPeople.some(person => canReturn(person))));
  const blockers = Array.isArray(preview?.blockers) ? preview.blockers.filter(Boolean) : [];
  const visibleBlockers = needsFamilyReview ? blockers.filter(message => !message.includes('Revisión vínculos')) : blockers;
  const hasExistingPlan = preview?.plan?.status === 'active';
  const paymentValid = paymentAmount === 0 || (Number.isFinite(paymentAmount) && paymentAmount > 0
    && Object.hasOwn(METHODS, form.method) && (form.method === 'mercadopago' || form.verified)
    && (form.method === 'efectivo' || form.reference.trim().length >= 3));
  const scheduleValid = schedule.length > 0 && schedule.every((installment, index) =>
    installment.amount > 0 && validDate(installment.dueOn) && installment.dueOn >= todayISODateAR()
      && (index === 0 || installment.dueOn > schedule[index - 1].dueOn))
    && Math.round(schedule.reduce((sum, installment) => sum + installment.amount, 0) * 100) === Math.round(remainder * 100);
  const planValid = !isPlan || (!hasExistingPlan && Number.isFinite(downPayment) && downPayment >= 0 && downPayment < debt
    && scheduleValid && form.planReference.trim().length >= 8 && form.conditions.trim().length >= 8);
  const administrativeAllowed = preview?.canReinstateWithOpenDebt === true && !activationOnly
    && !hasExistingPlan && !manualAdditions.length && Number(preview.balance) > 0;
  const resolutionValid = administrative ? administrativeAllowed && !form.updateDebt && discount === 0 : activationOnly ? keepingAccount : debt <= 0 || form.resolution === 'pay' || (form.resolution === 'plan' && debt > 0);
  const canReview = Boolean(preview && !needsFamilyReview && !blockers.length && selectionValid && discountValid && resolutionValid
    && paymentValid && planValid && form.reason.trim().length >= 8);

  function go(next) { setError(''); setStep(next); }

  function prepareReview() {
    if (!canReview) { setError('Revisá el grupo, los importes y la documentación del pago o acuerdo.'); return; }
    attempt.current ??= crypto.randomUUID();
    const payload = {
      memberId: principalId, requestId: attempt.current, snapshot: preview.snapshot,
      expectedBalance: Number(preview.balance), householdIds: [...form.householdIds],
      ...(form.promote || form.links.length ? { familyDraft: { promote: form.promote,
        links: form.links.map(({ id, reason, version, historyVersion }) => ({ id, reason, version, historyVersion })) } } : {}),
      updateDebt: canUpdate && form.updateDebt,
      ...(manualAdditions.length ? { manualAdditions, manualQuoteHash: preview.update.manualQuoteHash } : {}),
      discount: { amount: discount, reason: discount > 0 ? form.discountReason.trim() : '' },
      resolution: administrative ? 'administrative' : isPlan ? 'plan' : 'pay',
      payment: paymentAmount > 0 ? {
        method: form.method, amount: round(paymentAmount), verified: form.method === 'mercadopago' ? false : form.verified,
        reference: form.reference.trim(),
      } : null,
      plan: isPlan ? { installments: schedule.map(row => ({ ...row })),
        documentReference: form.planReference.trim(), conditions: form.conditions.trim() } : null,
      reason: form.reason.trim(),
    };
    setReview({ payload, people: selectedPeople.map(person => ({ ...person })), finalBalance });
    go('review');
  }

  async function confirm() {
    if (!review || inFlight.current || step !== 'review') return;
    inFlight.current = true;
    const requestEpoch = epoch.current;
    setBusy('confirm'); setError('');
    let refreshAfter = false;
    try {
      const saved = await repos.confirmFamilyReinstatement(review.payload);
      if (requestEpoch !== epoch.current) return;
      if (saved?.operational !== true || saved.memberId !== review.payload.memberId || !Array.isArray(saved.householdIds)) {
        throw new Error('El servidor no confirmó el resultado completo. Reintentá la misma confirmación para verificarlo.');
      }
      setResult(saved); setStep('done'); setNotice('');
      try { await onCompleted?.(saved); } catch {
        if (requestEpoch === epoch.current) setNotice('Reincorporación confirmada; actualizá la vista para consultar el padrón. La operación ya quedó registrada.');
      }
    } catch (err) {
      if (requestEpoch !== epoch.current) return;
      if (staleAccount(err)) refreshAfter = true;
      else setError(err?.message || 'No se pudo verificar la operación. Podés reintentar esta misma confirmación.');
    } finally {
      if (requestEpoch === epoch.current) { inFlight.current = false; setBusy(''); }
    }
    if (refreshAfter && requestEpoch === epoch.current) await refresh({ afterChange: true });
  }

  async function downloadReceipt() {
    if (!result?.payment || receiptBusy) return;
    setReceiptBusy(true); setReceiptError('');
    try {
      await downloadPaymentReceiptPdf({ member: { ...preview.member, memberId: preview.member.memberNumber }, payment: result.payment });
    } catch (err) {
      setReceiptError(`La reincorporación y el pago ya están confirmados. ${err?.message || 'No se pudo descargar el recibo; podés reintentar la descarga.'}`);
    } finally { setReceiptBusy(false); }
  }

  const busyNow = Boolean(busy);
  const stepIndex = STEPS.findIndex(([key]) => key === step);
  const confirmLabel = administrative ? 'Confirmar reincorporación administrativa' : review?.payload.plan ? 'Confirmar plan y reincorporar grupo'
    : review?.payload.payment ? 'Cobrar y reincorporar grupo' : 'Reincorporar grupo familiar';
  const paymentChecks = {
    efectivo: 'Confirmo que recibí el efectivo', transferencia: 'Confirmo que la transferencia está acreditada',
    pos: 'Confirmo que el cupón POS está aprobado',
  };
  const confirmedCorrections = Array.isArray(result?.categoryCorrections)
    ? result.categoryCorrections.filter(correction => validCategoryCorrection(correction)
      && result.householdIds.includes(correction.memberId)) : [];

  if (!member?.id) return null;
  return <section className="family-reinstatement" aria-labelledby={`${uid}-title`} aria-busy={busyNow}>
    <h4 id={`${uid}-title`}>Reincorporación del grupo familiar</h4>
    {step !== 'start' && step !== 'done' && <ol className="family-reinstatement-steps" aria-label="Pasos de reincorporación">
      {STEPS.map(([key, label], index) => <li key={key} aria-current={key === step ? 'step' : undefined}
        className={index < stepIndex ? 'is-complete' : ''}><span aria-hidden="true">{index + 1}</span>{label}</li>)}
    </ol>}
    {notice && <p className="family-reinstatement-note" role="status">{notice}</p>}
    {error && step!=='update' && <p className="family-reinstatement-error" role="alert">{error}</p>}
    {busy === 'prepare' && <p role="status">Consultando saldo, actualización y grupo familiar…</p>}

    {step === 'start' && <>
      <p>El mismo trámite permite reincorporar socios individuales y grupos familiares, respetando su categoría. Primero revisá la deuda y después elegí quiénes vuelven al padrón.</p>
      <button type="button" className="btn btn-emerald" onClick={() => refresh()} disabled={busyNow}>
        <RefreshCw size={15} aria-hidden="true" /> Actualización de deuda
      </button>
    </>}

    {preview && step === 'update' && <>
      <h5>Actualización de deuda</h5>
      {accountId !== member.id && <button type="button" className="btn btn-secondary btn-sm" disabled={busyNow}
        onClick={() => refresh({ targetId: member.id })}>Cambiar titular elegido</button>}
      <p>{needsFamilyReview ? 'Ficha a revisar' : 'Cuenta del titular'}: <strong>{preview.member.name} · Nº {preview.member.memberNumber}</strong></p>
      <dl className="family-reinstatement-totals"><dt>Saldo actual</dt><dd>{moneyLabel(preview.balance)}</dd></dl>
      {activationOnly && !needsFamilyReview ? <p className="family-reinstatement-note">El titular ya está activo. Se conserva su cuenta y se revisa el regreso de los integrantes seleccionados.</p>
        : canUpdate ? <>
          <p className="family-reinstatement-note">Los meses comprobados se actualizan según la regla vigente. Las cuotas adicionales permiten elegir $70.000 o $40.000. Desde octubre de 2026, el mes vencido lleva el 10 %; los meses parciales conservan su remanente y los saldados siguen en cero.</p>
          <DebtUpdateBreakdown preview={preview} showDownload={false} />
          <label className="family-reinstatement-choice"><input type="checkbox" checked={form.updateDebt}
            onChange={event => edit({ updateDebt: event.target.checked }, true)} disabled={busyNow || manualAdditions.length>0} />
            <span>Aplicar actualización de deuda documentada</span></label>
          <p className="family-reinstatement-note">{form.updateDebt
            ? 'La propuesta seleccionada se aplica al confirmar el trámite completo. Consultar o recalcular no modifica la cuenta.'
            : 'La propuesta no está seleccionada. El trámite continúa con el saldo actual de la cuenta.'}</p>
          {preview.update.reason && <p className="family-reinstatement-note">{preview.update.reason}</p>}
        </> : <>
          {preview.update && updateRowsValid(preview.update, preview.balance) && <DebtUpdateBreakdown preview={preview} showDownload={false} />}
          <p className="family-reinstatement-note">{preview.update?.reason || 'No hay una actualización documentada para aplicar. Se conserva el saldo actual.'}</p>
        </>}
      {!activationOnly && !needsFamilyReview && !visibleBlockers.length
        && ['socio_individual','socio_familiar'].includes(preview.member.tier) && <>
        <fieldset className="family-reinstatement-payment" disabled={busyNow}>
          <legend>Agregar cuotas pendientes</legend>
          <div className="family-reinstatement-fields">
            <label className="form-group"><span className="form-label">Año</span>
              <input className="form-input" type="number" min="1901" max={currentMonth.slice(0,4)} step="1"
                value={manualYear} onChange={event=>setManualYear(event.target.value)}
                onBlur={()=>{if(!/^\d{4}$/.test(manualYear)||manualYear<'1901'||manualYear>currentMonth.slice(0,4))setManualYear(currentMonth.slice(0,4));}} /></label>
            <label className="form-group"><span className="form-label">Valor de cuota</span>
              <select className="form-input" value={manualCapital || String(manualDefault)}
                onChange={event=>{setManualCapital(event.target.value);setManualIncluded('');}}>
                <option value="70000">Familiar · $70.000</option><option value="40000">Individual · $40.000</option>
              </select></label>
          </div>
          <p className="family-reinstatement-note">Marcá los meses que querés incluir en la reincorporación. Los registrados y futuros no se agregan dos veces.{baja && ` Baja: ${formatISODateLongAR(baja)}. También podés marcar meses posteriores por acuerdo administrativo.`}</p>
          <div className="family-manual-months" role="group" aria-label="Meses de la cuota">
            {MONTH_NAMES.map((name,index)=>{
              const period=periodKey(manualYear,index);
              const unavailable=monthUnavailable(period);
              const disabled=Boolean(unavailable);
              return <label key={period} className={`family-manual-month${manualPeriods.includes(period)?' is-selected':''}${disabled?' is-disabled':''}`}>
                <input type="checkbox" checked={manualPeriods.includes(period) && !disabled} disabled={disabled}
                  onChange={()=>toggleMonth(period)} aria-label={`${name} de ${manualYear}`} />
                <span>{name}{unavailable ? <small>{unavailable}</small> : isAfterBaja(period) ? <small>Por acuerdo</small> : null}</span>
              </label>;
            })}
          </div>
          <div className="family-recovery-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={()=>selectYearMonths(true)}
              disabled={!yearPeriods.length || !/^\d{4}$/.test(manualYear) || manualYear<'1901'}>Marcar disponibles del año</button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={()=>{setManualPeriods([]);setManualIncluded('');}}
              disabled={!selectedMonths.length}>Limpiar selección</button>
          </div>
          {selectedMonths.length>0 && <>
            <p><strong>{selectedMonths.length} {selectedMonths.length===1?'mes seleccionado':'meses seleccionados'}</strong>
              {' · '}Capital {moneyLabel(selectedMonths.length*manualRate)}</p>
            <p className="family-reinstatement-note">{selectedMonths.map(updatePeriodLabel).join(' · ')}</p>
            <dl className="family-reinstatement-totals">
              <dt>Recargos de la selección</dt><dd>{moneyLabel(selectedSurcharge)}</dd>
              <dt>Nuevo total estimado</dt><dd>{moneyLabel(estimatedBalance)}</dd>
            </dl>
            <p className="family-reinstatement-note">El total definitivo se verifica al recalcular o descargar.</p>
            {availableIncluded>0 && <div className="family-manual-included">
              <label className="family-reinstatement-choice"><input type="checkbox" checked={manualUseIncluded}
                onChange={event=>{setManualUseIncluded(event.target.checked);setManualIncluded('');}} />
                <span>Aplicar importe ya incluido en la cuenta: <strong>{moneyLabel(includedTotal)}</strong><br />
                  <small>Desmarcá si los meses son deuda nueva, para no imputar saldo previo.</small></span></label>
              {manualUseIncluded && <details><summary>Editar importe incluido (opcional)</summary>
                <label className="form-group"><span className="form-label">Importe incluido entre los meses seleccionados ($)</span>
                  <input className="form-input" type="number" min="0" max={maxIncluded} step="0.01"
                    value={manualIncluded} onChange={event=>setManualIncluded(event.target.value)} placeholder={String(maxIncluded)} />
                </label></details>}
            </div>}
            <details><summary>Agregar una nota (opcional)</summary>
              <label className="form-group"><span className="form-label">Respaldo de las cuotas agregadas</span>
                <input className="form-input" maxLength={1000} value={manualReason}
                  onChange={event=>setManualReason(event.target.value)} placeholder="Motivo o antecedente" /></label>
              {manualReason.trim() && manualReason.trim().length<8 && <p className="family-reinstatement-note">Usá al menos 8 caracteres, o dejá la nota vacía.</p>}
            </details>
          </>}
          <p className="family-reinstatement-note">Al agregar, confirmás los meses elegidos para el acuerdo. Los meses durante la baja no se generan automáticamente. Todavía no se modifica la cuenta.</p>
          <button type="button" className="btn btn-emerald" disabled={!canAddManual || busyNow} onClick={addSelectedMonths}>
            {busy==='manual' ? 'Verificando…' : `Agregar ${selectedMonths.length||''} ${selectedMonths.length===1?'cuota':'cuotas'}`.replace(/  /g,' ')}</button>
          {manualAdditions.length>0 && <ul className="family-reinstatement-review-people">{manualAdditions.map(row=>
            <li key={row.period}>{updatePeriodLabel(row.period)} · {moneyLabel(row.capital)}
              {' '}<button type="button" className="btn btn-secondary btn-sm" disabled={busyNow}
                onClick={()=>quoteManual(manualAdditions.filter(item=>item.period!==row.period))}>Quitar {updatePeriodLabel(row.period)}</button></li>)}</ul>}
        </fieldset></>}
      {visibleBlockers.length > 0 && <div className="family-reinstatement-error" role="alert"><strong>Antes de continuar</strong><ul>{visibleBlockers.map((blocker, index) => <li key={index}>{blocker}</li>)}</ul></div>}
      {needsFamilyReview && <div className="family-reinstatement-note" role="note" aria-label="Revisión del vínculo familiar">
        <strong>Primero identificá al titular del grupo</strong>
        {canReviewFamily ? <FamilyMemberSearch label="Buscar titular por número, nombre o DNI"
          exclude={[member.id]} onPick={person => refresh({ targetId: person.id })} /> :
          <p>Administración puede identificar al titular en este trámite.</p>}
      </div>}
      <div className="family-reinstatement-actions">
        {preview.update && <UpdateDownload disabled={busyNow} preview={preview}
          resolvePreview={selectedMonths.length ? recalculateUpdate : null}/>}
        <button type="button" className="btn btn-secondary" onClick={recalculateUpdate} disabled={busyNow}>Recalcular actualización</button>
        <button type="button" className="btn btn-emerald" onClick={() => go('family')} disabled={busyNow || selectedMonths.length>0 || needsFamilyReview || blockers.length > 0}>Reincorporar grupo familiar</button></div>
      {error && <p className="family-reinstatement-error" role="alert">{error}</p>}
      {error && selectedMonths.length>0 && preview.update && <div className="family-recovery-actions">
        <span className="family-reinstatement-note">La selección no pudo verificarse. Podés descargar el cálculo anterior sin esos meses:</span>
        <UpdateDownload preview={preview} disabled={busyNow} label="Descargar cálculo anterior en PDF"/>
      </div>}
      {selectedMonths.length>0 && <p className="family-reinstatement-note">Recalcular o descargar el PDF verifica y agrega la selección. No registra un pago.</p>}
    </>}

    {preview && step === 'family' && <>
      <h5>Elegí quiénes se reincorporan</h5>
      <p>La cuota social del grupo corresponde a la cuenta del titular. Elegí los integrantes habilitados para reincorporar.</p>
      {household.some(person => person.eligible && person.categoryCorrection) && <p className="family-reinstatement-note">
        Las categorías indicadas se corrigen al confirmar este trámite.
      </p>}
      <fieldset className="family-reinstatement-household" disabled={busyNow}><legend>Integrantes del grupo</legend>
        {household.map(person => {
          const principal = person.id === principalId;
          const active = isOperational(person);
          const disabled = principal || person.staged || !canReturn(person);
          return <Fragment key={person.id}><label className={`family-reinstatement-person${disabled ? ' is-fixed' : ''}`}>
            <input type="checkbox" checked={form.householdIds.includes(person.id)} disabled={disabled}
              onChange={event => edit({ householdIds: event.target.checked
                ? [...form.householdIds, person.id] : form.householdIds.filter(id => id !== person.id) })} />
            <span><strong>{person.name} · Nº {person.memberNumber}</strong>
              <small>{principal ? 'Titular de la cuenta' : 'Integrante'} · {person.pendingBaja && person.reactivatable
                ? 'Baja programada a cancelar' : active ? 'Ya está activo' : person.eligible ? 'Disponible para reincorporar' : 'Requiere revisión'}</small>
              {person.staged && <small>Vínculo pendiente · {person.toLabel} · {person.reason}</small>}
              {!person.eligible && person.reason && <small>{person.reason}</small>}
              {person.eligible && person.categoryCorrection && <><small>{categoryCorrectionText(person.categoryCorrection)}</small>
                <small>{person.categoryCorrection.reason}</small></>}
              <small>Saldo propio: {moneyLabel(person.balance)}</small></span></label>
            {person.staged && <button type="button" className="btn btn-secondary btn-sm" onClick={e => {
              e.preventDefault();
              edit({ links: form.links.filter(link => link.id !== person.id), householdIds: form.householdIds.filter(id => id !== person.id) });
            }}>Quitar del trámite</button>}
          </Fragment>;
        })}
      </fieldset>
      {canReviewFamily && <ReinstatementFamilyRecovery member={preview.member} household={household}
        checking={busyNow} onCheckingChange={checking => setBusy(checking ? 'family' : '')}
        promote={form.promote} onPromote={promote => edit({ promote })}
        initialNumber={accountId !== member.id ? member.memberId : ''}
        onAdd={person => edit({ links: [...form.links, { ...person, staged: true }], householdIds: [...form.householdIds, person.id] })} />}
      {!selectionValid && <p className="family-reinstatement-note">Revisá la selección: debe incluir el titular y al menos una ficha apta para reincorporar.</p>}
      <div className="family-reinstatement-actions"><button type="button" className="btn btn-secondary" onClick={() => go('update')} disabled={busyNow}>Atrás</button>
        <button type="button" className="btn btn-emerald" onClick={() => go('discount')} disabled={busyNow || !selectionValid}>Continuar al descuento</button></div>
    </>}

    {preview && step === 'discount' && <>
      <h5>Descuento autorizado</h5>
      <dl className="family-reinstatement-totals"><dt>Deuda revisada</dt><dd>{moneyLabel(baseBalance)}</dd></dl>
      <label className="form-group"><span className="form-label">Descuento autorizado ($)</span>
        <input className="form-input" type="number" min="0" max={Math.max(baseBalance, 0)} step="0.01" inputMode="decimal"
          value={form.discount} onChange={event => edit({ discount: event.target.value }, true)}
          disabled={busyNow || !preview.canDiscount || activationOnly} placeholder="0" /></label>
      {(!preview.canDiscount || activationOnly) && <p className="family-reinstatement-note">Este trámite conserva la deuda sin aplicar descuentos.</p>}
      {discount > 0 && <label className="form-group"><span className="form-label">Respaldo del descuento</span>
        <input className="form-input" value={form.discountReason} minLength={8} maxLength={1000}
          onChange={event => edit({ discountReason: event.target.value })} disabled={busyNow} placeholder="Acta, expediente o autorización administrativa" /></label>}
      {!discountValid && <p className="family-reinstatement-error" role="alert">El descuento debe estar entre cero y la deuda, con hasta dos decimales y respaldo de al menos 8 caracteres.</p>}
      <dl className="family-reinstatement-totals is-total"><dt>Saldo después del descuento</dt><dd>{moneyLabel(finalBalance)}</dd></dl>
      <div className="family-reinstatement-actions"><button type="button" className="btn btn-secondary" onClick={() => go('family')} disabled={busyNow}>Atrás</button>
        <button type="button" className="btn btn-emerald" onClick={() => go('settlement')} disabled={busyNow || !discountValid}>Continuar al pago o plan</button></div>
    </>}

    {preview && step === 'settlement' && <>
      <h5>Pago o plan de la deuda</h5>
      <dl className="family-reinstatement-totals is-total"><dt>Saldo revisado</dt><dd>{moneyLabel(finalBalance)}</dd></dl>
      {activationOnly ? <p className="family-reinstatement-note">{keepingAccount
        ? 'El titular conserva su cuenta y su acuerdo vigente. La reincorporación de estos integrantes no requiere un nuevo pago.'
        : 'El titular necesita regularizar su cuenta antes de reincorporar integrantes.'}</p>
        : debt <= 0 ? <p className="family-reinstatement-note">La cuenta no requiere un cobro. Podés revisar el grupo y confirmar la reincorporación.</p>
          : <fieldset className="family-reinstatement-options" disabled={busyNow}><legend>Cómo se regulariza</legend>
            <label className="family-reinstatement-choice"><input type="radio" name={`${uid}-resolution`} checked={form.resolution === 'pay'}
              onChange={() => edit({ resolution: 'pay' }, true)} />Pagar toda la deuda</label>
            <label className="family-reinstatement-choice"><input type="radio" name={`${uid}-resolution`} checked={form.resolution === 'plan'}
              onChange={() => edit({ resolution: 'plan' }, true)} disabled={hasExistingPlan} />Acordar un plan de pagos</label>
            {administrativeAllowed && <label className="family-reinstatement-choice"><input type="radio" name={`${uid}-resolution`} checked={administrative}
              onChange={() => edit({ resolution: 'administrative', updateDebt: false, discount: '', discountReason: '' }, true)} />
              Regularización administrativa con deuda pendiente · conservar {moneyLabel(preview.balance)}</label>}
          </fieldset>}
      {hasExistingPlan && <p className="family-reinstatement-note">Plan registrado: {PLAN_STATUS[preview.plan.status] || preview.plan.status} · pendiente {moneyLabel(preview.plan.outstandingAmount)}. Se conserva hasta que la cuenta sea regularizada.</p>}

      {isPlan && <div className="family-reinstatement-plan">
        <div className="family-reinstatement-fields">
          <label className="form-group"><span className="form-label">Entrega inicial ($), opcional</span><input className="form-input" type="number" min="0" max={debt} step="0.01"
            inputMode="decimal" value={form.downPayment} onChange={event => edit({ downPayment: event.target.value }, true)} disabled={busyNow} placeholder="0" /></label>
          <label className="form-group"><span className="form-label">Cantidad de cuotas</span><input className="form-input" type="number" min="1" max="24" step="1"
            value={form.count} onChange={event => edit({ count: event.target.value, dates: {} })} disabled={busyNow} /></label>
          <label className="form-group"><span className="form-label">Primer vencimiento</span><input className="form-input" type="date" min={todayISODateAR()}
            value={form.firstDueOn} onChange={event => edit({ firstDueOn: event.target.value, dates: {} })} disabled={busyNow} /></label>
        </div>
        <p>Saldo a financiar: <strong>{moneyLabel(remainder)}</strong>. Sin intereses adicionales.</p>
        {schedule.length > 0 && <div className="family-reinstatement-scroll"><table className="family-reinstatement-table"><caption>Cronograma del acuerdo</caption>
          <thead><tr><th scope="col">Cuota</th><th scope="col">Vencimiento</th><th scope="col">Importe</th></tr></thead>
          <tbody>{schedule.map((installment, index) => <tr key={index}><th scope="row">{index + 1}</th>
            <td><input className="form-input" aria-label={`Vencimiento de cuota ${index + 1}`} type="date" min={todayISODateAR()}
              value={installment.dueOn} onChange={event => edit({ dates: { ...form.dates, [index]: event.target.value } })} disabled={busyNow} /></td>
            <td className="is-num">{moneyLabel(installment.amount)}</td></tr>)}</tbody></table></div>}
        {!planValid && <p className="family-reinstatement-note">El plan requiere cuotas positivas, fechas futuras o de hoy en orden, y una referencia del acuerdo. La entrega inicial debe ser menor que la deuda.</p>}
        <label className="form-group"><span className="form-label">Referencia del acuerdo</span><input className="form-input" value={form.planReference} minLength={8} maxLength={1000}
          onChange={event => edit({ planReference: event.target.value })} disabled={busyNow} placeholder="Acta, expediente o acuerdo firmado" /></label>
        <label className="form-group"><span className="form-label">Condiciones del acuerdo</span><textarea className="form-input" rows={2} value={form.conditions} minLength={8} maxLength={2000}
          onChange={event => edit({ conditions: event.target.value })} disabled={busyNow} /></label>
      </div>}

      {paymentAmount > 0 && <fieldset className="family-reinstatement-payment" disabled={busyNow}>
        <legend>{isPlan ? 'Pago de la entrega inicial' : 'Pago de la deuda'}</legend>
        <p>Importe a registrar: <strong>{moneyLabel(paymentAmount)}</strong></p>
        <label className="form-group"><span className="form-label">Medio de pago</span><select className="form-input" value={form.method}
          onChange={event => edit({ method: event.target.value, reference: '', verified: false })}>
          <option value="">Elegí el medio</option>{Object.entries(METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        {form.method && <label className="form-group"><span className="form-label">{form.method === 'pos' ? 'Número de cupón POS'
          : form.method === 'mercadopago' ? 'Número de operación de Mercado Pago' : 'Referencia del comprobante'}{form.method === 'efectivo' ? ' (opcional)' : ''}</span>
          <input className="form-input" value={form.reference} onChange={event => edit({ reference: event.target.value }, true)}
            inputMode={form.method === 'mercadopago' ? 'numeric' : undefined} maxLength={1000} /></label>}
        {form.method === 'mercadopago' && <p className="family-reinstatement-note">La operación debe figurar aprobada en Connect. La acreditación se verifica al confirmar.</p>}
        {form.method && form.method !== 'mercadopago' && <label className="family-reinstatement-choice"><input type="checkbox" checked={form.verified}
          onChange={event => edit({ verified: event.target.checked })} />{paymentChecks[form.method]}</label>}
      </fieldset>}
      <label className="form-group"><span className="form-label">Motivo de reincorporación</span><textarea className="form-input" value={form.reason} rows={2} minLength={8} maxLength={2000}
        onChange={event => edit({ reason: event.target.value })} disabled={busyNow} placeholder="Solicitud del socio y respaldo de la regularización" /></label>
      <div className="family-reinstatement-actions"><button type="button" className="btn btn-secondary" onClick={() => go('discount')} disabled={busyNow}>Atrás</button>
        <button type="button" className="btn btn-emerald" onClick={prepareReview} disabled={busyNow || !canReview}>Revisar y confirmar</button></div>
    </>}

    {step === 'review' && review && <>
      <h5>Revisá la operación completa</h5>
      <ul className="family-reinstatement-review-people">{review.people.map(person => <li key={person.id}>
        <strong>{person.name} · Nº {person.memberNumber}</strong>{person.pendingBaja && person.reactivatable
          ? ' · cancela la baja programada' : isOperational(person) ? ' · conserva su estado activo' : ' · vuelve al padrón'}
        {person.categoryCorrection && <p className="family-reinstatement-note">{categoryCorrectionText(person.categoryCorrection)} {person.categoryCorrection.reason}</p>}
      </li>)}</ul>
      {review.payload.familyDraft?.promote && <p>{preview.member.name} pasará a Socio Familiar (Titular).</p>}
      {review.people.filter(person => person.staged).map(person => <p key={person.id}>Se vinculará a {person.name} como {person.toLabel}. Motivo: {person.reason}</p>)}
      {administrative && <p>Regularización administrativa. La deuda queda pendiente a cargo del titular.</p>}
      {review.payload.updateDebt && <DebtUpdateBreakdown preview={preview} />}
      <dl className="family-reinstatement-totals">
        <dt>Saldo actual de la cuenta</dt><dd>{moneyLabel(review.payload.expectedBalance)}</dd>
        <dt>Actualización de deuda</dt><dd>{review.payload.updateDebt ? moneyLabel(preview.update.adjustment) : 'Sin actualización'}</dd>
        <dt>Descuento autorizado</dt><dd>{moneyLabel(review.payload.discount.amount)}</dd>
        <dt>Saldo después de la regularización</dt><dd>{moneyLabel(review.finalBalance)}</dd>
        <dt>Pago a registrar</dt><dd>{moneyLabel(review.payload.payment?.amount || 0)}{review.payload.payment ? ` · ${METHODS[review.payload.payment.method]}` : ''}</dd>
        <dt>{review.payload.plan ? 'Deuda incluida en el plan' : preservesBalance ? 'Saldo que conserva la cuenta' : 'Saldo después del pago'}</dt>
        <dd>{moneyLabel(review.payload.plan ? remainder : preservesBalance ? review.finalBalance : Math.min(review.finalBalance, 0))}</dd>
      </dl>
      {review.payload.discount.amount > 0 && <p>Respaldo del descuento: {review.payload.discount.reason}</p>}
      {review.payload.payment?.reference && <p>Comprobante: {review.payload.payment.reference}</p>}
      {review.payload.plan && <>
        <p><strong>Acuerdo:</strong> {review.payload.plan.documentReference}</p>
        <p>{review.payload.plan.conditions}</p>
        <div className="family-reinstatement-scroll"><table className="family-reinstatement-table"><caption>Cuotas acordadas</caption>
          <thead><tr><th scope="col">Cuota</th><th scope="col">Vencimiento</th><th scope="col">Importe</th></tr></thead>
          <tbody>{review.payload.plan.installments.map((installment, index) => <tr key={index}><td>{index + 1}</td>
            <td>{formatISODateLongAR(installment.dueOn)}</td><td className="is-num">{moneyLabel(installment.amount)}</td></tr>)}</tbody></table></div>
      </>}
      <p>Motivo: {review.payload.reason}</p>
      <p className="family-reinstatement-note">La confirmación registra la regularización elegida y reincorpora a las personas seleccionadas en una sola operación.</p>
      <div className="family-reinstatement-actions"><button type="button" className="btn btn-secondary" onClick={() => go('settlement')} disabled={busyNow}>Volver a editar</button>
        <button type="button" className="btn btn-emerald" onClick={confirm} disabled={busyNow}>{busy === 'confirm' ? 'Confirmando operación…' : confirmLabel}</button></div>
    </>}

    {step === 'done' && result && <div className="family-reinstatement-result" role="status">
      <h5><CheckCircle2 size={19} aria-hidden="true" /> Grupo reincorporado</h5>
      <p>Las personas seleccionadas ya están en el circuito operativo. {result.alreadyApplied ? 'Se verificó la operación que ya estaba registrada.' : ''}</p>
      <dl className="family-reinstatement-totals"><dt>Saldo anterior</dt><dd>{moneyLabel(result.balanceBefore)}</dd>
        <dt>Saldo actual</dt><dd>{moneyLabel(result.balanceAfter)}</dd>
        {result.payment && <><dt>Pago registrado</dt><dd>{moneyLabel(result.payment.amount)}</dd><dt>Recibo</dt><dd>{result.payment.receiptNumber || result.payment.id}</dd></>}
      </dl>
      {result.familyChanges?.length > 0 && <p>Se confirmaron los cambios de grupo y categoría incluidos en este trámite.</p>}
      {confirmedCorrections.length > 0 && <>
        <h5>Categorías familiares confirmadas</h5>
        <ul className="family-reinstatement-review-people">{confirmedCorrections.map(correction =>
          <li key={correction.memberId}>Nº {correction.memberNumber} · {categoryCorrectionText(correction, true)}</li>)}</ul>
      </>}
      {result.plan && <>
        <p><strong>Plan {PLAN_STATUS[result.plan.status] || result.plan.status}</strong> · pendiente {moneyLabel(result.plan.outstandingAmount)}</p>
        <div className="family-reinstatement-scroll"><table className="family-reinstatement-table"><caption>Plan registrado</caption>
          <thead><tr><th scope="col">Cuota</th><th scope="col">Vencimiento</th><th scope="col">Importe</th><th scope="col">Pendiente</th></tr></thead>
          <tbody>{(result.plan.installments || []).map((installment, index) => <tr key={installment.id || index}><td>{installment.number || index + 1}</td>
            <td>{formatISODateLongAR(installment.dueOn)}</td><td className="is-num">{moneyLabel(installment.amount)}</td><td className="is-num">{moneyLabel(installment.pending)}</td></tr>)}</tbody></table></div>
      </>}
      {result.debtUpdate && review?.payload.updateDebt && updateRowsValid(result.debtUpdate, preview.balance) &&
        <UpdateDownload preview={{ ...preview, update: result.debtUpdate }} applied />}
      {receiptError && <p className="family-reinstatement-error" role="alert">{receiptError}</p>}
      {result.payment && <button type="button" className="btn btn-secondary" onClick={downloadReceipt} disabled={receiptBusy}>
        <FileDown size={15} aria-hidden="true" />{receiptBusy ? 'Preparando recibo…' : 'Descargar recibo'}
      </button>}
      <p className="family-reinstatement-note">El desglose anterior corresponde a la consulta previa. Este resultado refleja la operación confirmada.</p>
      <button type="button" className="btn btn-emerald" onClick={onCancel} disabled={busyNow}>Cerrar</button>
    </div>}
    {step !== 'done' && onCancel && <div className="family-reinstatement-cancel"><button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busyNow}>Cancelar trámite</button></div>}
  </section>;
}

/** Una selección nueva crea un trámite nuevo; las respuestas de la anterior se descartan. */
export default function FamilyReinstatementWizard(props) {
  return props.member?.id ? <FamilyReinstatementSession key={props.member.id} {...props} /> : null;
}
