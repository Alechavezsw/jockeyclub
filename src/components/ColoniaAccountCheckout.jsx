import { useState } from 'react';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import { coloniaAccountChoices } from '../domain/payments/portalCombinedCheckout';
import MercadoPagoCheckout from './MercadoPagoCheckout';

const pesos = new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:2});
const subtotal = rows => rows.reduce((cents,row) => cents + Math.round((row.capital+row.surcharge)*100),0)/100;

export default function ColoniaAccountCheckout({member,enrollmentId,coloniaAmount,onApproved}) {
  const standing = useMemberDuesStanding(member,{syncStanding:false});
  const [includeSocial,setIncludeSocial] = useState(false);
  const [includeTennis,setIncludeTennis] = useState(false);
  if (standing.pending || !member?.id) return null;
  const {social,tennis,credit} = coloniaAccountChoices(standing.member || member);
  if (!social.length && !tennis.length) return null;
  const items = [...(includeSocial ? social : []),...(includeTennis ? tennis : [])];
  const applied = includeSocial && social.length ? credit : 0;
  const amount = Math.round((coloniaAmount+subtotal(items)-applied)*100)/100;
  return <fieldset>
    <legend>Sumar otros conceptos al pago de Colonia</legend>
    {social.length>0 && <label><input type="checkbox" checked={includeSocial} onChange={e=>setIncludeSocial(e.target.checked)} />
      Cuota social · {pesos.format(subtotal(social))}</label>}
    {tennis.length>0 && <label><input type="checkbox" checked={includeTennis} onChange={e=>setIncludeTennis(e.target.checked)} />
      Abono de tenis · {pesos.format(subtotal(tennis))}</label>}
    {items.length>0 && <>
      <p>Colonia {pesos.format(coloniaAmount)}{applied>0 ? ' · Crédito social aplicado '+pesos.format(applied) : ''}</p>
      <MercadoPagoCheckout key={JSON.stringify([enrollmentId,items,amount])} kind="dues" amount={amount} memberNumber={member.memberId}
        enrollmentId={enrollmentId} chargeScope="cuenta_colonia" chargeBreakdown={{items,coloniaAmount}} creditApplied={applied}
        label={`Pagar todo junto · ${pesos.format(amount)}`} onApproved={onApproved} />
    </>}
  </fieldset>;
}
