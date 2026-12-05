import { collectionPeriodChoices, collectionTennisPeriodChoices, isDuesExemptMember } from '../members/dues';
import {
  duesOpenPeriodsFromFeeLedger,
  tennisLedgerByDueOn,
} from '../members/duesCollectObligations';
import { collectionPreview } from '../members/memberPayments';
import { isMpTennisFee, MP_TENNIS_SCOPE, normalizeMpCombinedCharge } from '../../../supabase/functions/_shared/mpCombinedCharge.js';
import { money } from '../money';
import { todayAR } from '../../lib/arDate';

/**
 * Cotización de un único pago para cuota social y tenis desde el libro vigente.
 * No crea meses ni recalcula decisiones administrativas. El servidor vuelve a
 * validar todo antes de emitir un QR y al acreditarlo.
 *
 * Si el libro no soporta ambos conceptos, retorna null (no inventar montos).
 */
export function memberCombinedMpCheckout(member, today = new Date()) {
  if (!Array.isArray(member?.feeLedgerLines) || !member.feeLedgerLines.length) return null;
  const socialLedger = duesOpenPeriodsFromFeeLedger(member, { chargeScope: 'social' });
  const tennisLedger = tennisLedgerByDueOn(member);
  if (!socialLedger.length || !tennisLedger.size) return null;

  const socialPendingByMonth = new Map(
    socialLedger.map((row) => [String(row.dueOn).slice(0, 7), money(row.capitalOpen)]),
  );
  const socialChoices = collectionPeriodChoices(member, today, { chargeScope: 'social' })
    .filter((row) => row.fromFeeLedger && !row.needsReview && row.kind !== 'advance');
  const tennisChoices = collectionTennisPeriodChoices(member, today)
    .filter((row) => {
      const check = tennisLedger.get(String(row.dueOn).slice(0, 10));
      return check && Number(check.pending) > 0.01;
    });

  const items = [];
  for (const row of socialChoices) {
    const dueOn = String(row.dueOn).slice(0, 10);
    const pending = socialPendingByMonth.get(dueOn.slice(0, 7)) || 0;
    const capital = money(row.capital);
    if (!(capital > 0.01) || capital > pending + 0.01) return null;
    items.push({ scope: 'cuota_social', dueOn, capital, surcharge: money(row.surcharge || 0) });
  }
  for (const row of tennisChoices) {
    const dueOn = String(row.dueOn).slice(0, 10);
    const pending = Number(tennisLedger.get(dueOn)?.pending) || 0;
    const capital = money(row.capital);
    if (!(capital > 0.01) || capital > pending + 0.01) return null;
    items.push({ scope: 'abono_tenis', dueOn, capital, surcharge: 0 });
  }
  if (!items.some((i) => i.scope === 'cuota_social')
    || !items.some((i) => i.scope === 'abono_tenis')) return null;

  const social = money(items.filter((i) => i.scope === 'cuota_social')
    .reduce((a, i) => a + i.capital + i.surcharge, 0));
  const tennis = money(items.filter((i) => i.scope === 'abono_tenis')
    .reduce((a, i) => a + i.capital, 0));
  const socialCredit = money(Math.max(0, Number(collectionPreview(member, today, {
    chargeScope: 'social',
  }).creditApplied) || 0));
  const creditApplied = money(Math.min(socialCredit, social));
  const amount = money(social + tennis - creditApplied);
  if (!(amount > 0.01)) return null;
  try {
    const quote = normalizeMpCombinedCharge({ items }, { amount, creditApplied });
    return {
      amount: quote.amount,
      quote: { items: quote.items },
      creditApplied,
      social: quote.socialAmount,
      tennis: quote.tennisAmount,
      periods: [...new Set(quote.items.map((row) => row.dueOn))].sort(),
    };
  } catch {
    return null;
  }
}

/** El abono del portal sale del remanente liquidado de cada mes. */
export function memberTennisMpCheckout(member, today = new Date()) {
  const month = todayAR(today).slice(0, 7);
  const lines = member?.feeLedgerLines ?? member?.meta?.feeLedgerLines;
  if (!Array.isArray(lines)) return null;
  const feeLedgerLines = lines.filter((line) => isMpTennisFee(line.type_label || line.typeLabel || line.type));
  const periods = [...tennisLedgerByDueOn({ ...member, feeLedgerLines }).values()]
    .filter((row) => row.pending > 0 && row.dueOn.slice(0, 7) <= month)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn))
    .slice(0, 24);
  if (!periods.length) return null;
  const items = periods.map(({ dueOn, pending }) => ({
    scope: MP_TENNIS_SCOPE, dueOn, capital: pending, surcharge: 0,
  }));
  return { items, amount: money(periods.reduce((sum, row) => sum + row.pending, 0)) };
}


/** Sólo ofrece meses exigibles cuyo capital está respaldado por el auxiliar. */
export function accountCheckoutChoices(member, today = new Date()) {
  const pending = duesOpenPeriodsFromFeeLedger(member || {}, {chargeScope:'social'});
  const byMonth = new Map(pending.map(row => [row.dueOn.slice(0,7),money(row.capitalOpen)]));
  const social = !member || !byMonth.size || isDuesExemptMember(member) ? [] :
    collectionPeriodChoices(member,today,{chargeScope:'social'})
      .filter(row => row.fromFeeLedger && !row.needsReview && row.kind !== 'advance' &&
        row.dueOn.slice(0,7) <= todayAR(today).slice(0,7) && row.capital>0 && money(row.capital)===byMonth.get(row.dueOn.slice(0,7)))
      .map(row => ({scope:'cuota_social',dueOn:row.dueOn,capital:money(row.capital),surcharge:money(row.surcharge || 0)}));
  const tennis = memberTennisMpCheckout(member,today)?.items || [];
  const total = money(social.reduce((sum,row) => sum+row.capital+row.surcharge,0));
  const credit = social.length ? money(Math.min(total,Math.max(0,Number(collectionPreview(member,today,{chargeScope:'social'}).creditApplied) || 0))) : 0;
  return {social, tennis, credit};
}
