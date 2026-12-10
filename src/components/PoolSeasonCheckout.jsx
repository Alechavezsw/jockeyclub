import { useMemo, useState } from 'react';
import { myPoolSeasonQuote } from '../data/repos/profiles';
import { accountCheckoutChoices } from '../domain/payments/portalCombinedCheckout';
import { useMemberDuesStanding } from '../hooks/useMemberDuesStanding';
import MercadoPagoCheckout from './MercadoPagoCheckout';

const pesos = new Intl.NumberFormat('es-AR', {style: 'currency', currency: 'ARS', maximumFractionDigits: 2});
const total = items => items.reduce((sum, item) => sum + Math.round((item.capital + item.surcharge) * 100), 0) / 100;

export function PoolDeskCheckout({payer, ...props}) {
  const standing = useMemberDuesStanding(payer, {syncStanding: false});
  return <PoolSeasonCheckout member={standing.member || payer} mode="qr" {...props} choicesReady={!standing.pending && !standing.loading} />;
}

export default function PoolSeasonCheckout({member, poolNumbers, poolAmount, mode = 'redirect', choicesReady = true, requireSocial = false, onApproved, disabled}) {
  const [socialIncluded, setSocial] = useState(requireSocial);
  const [tennisIncluded, setTennis] = useState(false);
  const [portalQuote, setPortalQuote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const desk = mode === 'qr';
  const {social, tennis, credit} = useMemo(() => accountCheckoutChoices(choicesReady ? member : null), [choicesReady, member]);
  const items = [...(socialIncluded ? social : []), ...(tennisIncluded ? tennis : [])];
  const account = items.length > 0;
  const applied = socialIncluded && social.length ? credit : 0;
  const season = desk ? poolAmount : portalQuote?.amount;
  const numbers = desk ? poolNumbers : portalQuote?.people.map(person => person.number);
  const amount = Math.round((Number(season) + total(items) - applied) * 100) / 100;
  async function consult() {
    setBusy(true);
    setError('');
    try {
      setPortalQuote(await myPoolSeasonQuote(items));
    } catch (err) {
      setPortalQuote(null);
      setError(err.message || 'No se pudo consultar el derecho a pileta.');
    } finally {
      setBusy(false);
    }
  }
  if (!member?.memberId) return null;
  return <fieldset disabled={disabled || busy}>
    <legend>Derecho a pileta de temporada</legend>
    {social.length > 0 && <label><input type="checkbox" checked={socialIncluded} disabled={requireSocial}
      onChange={e => {setSocial(e.target.checked); setPortalQuote(null); setError('');}} /> Sumar cuota social · {pesos.format(total(social))}</label>}
    {tennis.length > 0 && <label><input type="checkbox" checked={tennisIncluded}
      onChange={e => {setTennis(e.target.checked); setPortalQuote(null); setError('');}} /> Sumar tenis · {pesos.format(total(tennis))}</label>}
    {!desk && !portalQuote && <button type="button" className="btn btn-sm" onClick={consult}>Consultar mi pase de temporada</button>}
    {error && <p role="alert">{error}</p>}
    {requireSocial && choicesReady && !social.length && <p>Revisá los períodos vencidos del titular en Caja.</p>}
    {season > 0 && (!requireSocial || (choicesReady && social.length > 0)) && <>
      <p>Pileta · {numbers.map(n => 'N.º '+n).join(', ')} · {pesos.format(season)}</p>
      {applied > 0 && <p>Crédito aplicado a cuota social · {pesos.format(applied)}</p>}
      <MercadoPagoCheckout key={JSON.stringify([numbers, items, applied, amount])}
        kind={account ? 'dues' : 'pool'} mode={mode} amount={amount} memberNumber={member.memberId}
        poolNumbers={numbers} chargeScope={account ? 'cuenta_pileta' : null}
        chargeBreakdown={account ? {items, poolAmount: season} : null} creditApplied={applied}
        disabled={disabled} onApproved={async next => {await onApproved?.(next); setPortalQuote(null);}} />
    </>}
  </fieldset>;
}
