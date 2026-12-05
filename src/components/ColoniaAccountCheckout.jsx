import { useState } from 'react';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { accountCheckoutChoices } from '../domain/payments/portalCombinedCheckout';
import { coloniaAccountStudents } from '../data/repos/colonia';
import MercadoPagoCheckout from './MercadoPagoCheckout';

const pesos = new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:2});
const subtotal = rows => rows.reduce((cents,row) => cents + Math.round((row.capital+row.surcharge)*100),0)/100;

export default function ColoniaAccountCheckout({member,enrollmentId,coloniaAmount,scope='todo',mode='redirect',onApproved}) {
  const [family,setFamily] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [ids,setIds] = useState([enrollmentId]);
  const payer = member || family?.member;
  const standing = useMemberDuesStanding(payer,{syncStanding:false});
  const [includeSocial,setIncludeSocial] = useState(false);
  const [includeTennis,setIncludeTennis] = useState(false);

  async function loadFamily() {
    setBusy(true);
    setError('');
    try {
      const data = await coloniaAccountStudents(member?.id || null,enrollmentId,scope);
      if (!data?.students?.some(row=>row.id===enrollmentId)) throw new Error('No hay una cuenta habilitada para combinar con esta inscripción.');
      setFamily(data);
    } catch (err) { setError(err.message || 'No se pudo consultar la cuenta familiar.'); }
    finally { setBusy(false); }
  }

  const lookup = label => <button type="button" className="btn btn-sm" disabled={busy} onClick={loadFamily}>{label}</button>;
  if (mode==='qr' && !family) return <div>{lookup('Sumar cuota o tenis del titular al QR')}{error && <p role="alert">{error}</p>}</div>;
  if (standing.pending || standing.loading || !payer?.id) return null;
  const {social,tennis,credit} = accountCheckoutChoices(standing.member || payer);
  if (!social.length && !tennis.length) return mode==='qr' ? <p>El titular no tiene cuota ni tenis disponibles para este cobro.</p> : null;
  const items = [...(includeSocial ? social : []),...(includeTennis ? tennis : [])];
  const applied = includeSocial && social.length ? credit : 0;
  const colony = family ? family.students.filter(row=>ids.includes(row.id)).reduce((sum,row)=>sum+Math.round(Number(row.amount)*100),0)/100 : coloniaAmount;
  const amount = Math.round((colony+subtotal(items)-applied)*100)/100;
  return <fieldset>
    <legend>{mode==='qr' ? 'Cobro conjunto de '+payer.name+' · Socio '+payer.memberId : 'Sumar otros conceptos al pago de Colonia'}</legend>
    {social.length>0 && <label><input type="checkbox" checked={includeSocial} onChange={e=>setIncludeSocial(e.target.checked)} />
      Cuota social · {pesos.format(subtotal(social))}</label>}
    {tennis.length>0 && <label><input type="checkbox" checked={includeTennis} onChange={e=>setIncludeTennis(e.target.checked)} />
      Abono de tenis · {pesos.format(subtotal(tennis))}</label>}
    {items.length>0 && <>
      {!family && lookup('Ver hermanos con saldo')}
      {family?.students.map(row=><label key={row.id}><input type="checkbox" checked={ids.includes(row.id)}
        disabled={row.id===enrollmentId || (!ids.includes(row.id) && ids.length>=4)}
        onChange={e=>setIds(e.target.checked ? [...ids,row.id] : ids.filter(id=>id!==row.id))} />
        {row.name} · {pesos.format(row.amount)}</label>)}
      {error && <p role="alert">{error}</p>}
      <p>Colonia {pesos.format(colony)}{applied>0 ? ' · Crédito social aplicado '+pesos.format(applied) : ''}</p>
      <MercadoPagoCheckout key={JSON.stringify([ids,scope,items,amount])} kind="dues" mode={mode} amount={amount} memberNumber={payer.memberId}
        enrollmentId={enrollmentId} enrollmentIds={ids.length>1 ? ids : null} coloniaScope={scope}
        chargeScope="cuenta_colonia" chargeBreakdown={{items,coloniaAmount:colony}} creditApplied={applied}
        label={(mode==='qr' ? 'Generar QR por ' : 'Pagar todo junto · ')+pesos.format(amount)} onApproved={onApproved} />
    </>}
  </fieldset>;
}
