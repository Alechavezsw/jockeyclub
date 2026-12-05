import { collectionPeriodChoices, collectionTennisPeriodChoices } from '../members/dues';
import {
  duesOpenPeriodsFromFeeLedger,
  tennisLedgerByDueOn,
} from '../members/duesCollectObligations';
import { collectionPreview } from '../members/memberPayments';
import { normalizeMpCombinedCharge } from '../../../supabase/functions/_shared/mpCombinedCharge.js';
import { money } from '../money';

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
