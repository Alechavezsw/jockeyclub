import {
  currencyIsArs,
  duesDueOn,
  duesMonthPhrase,
  isSubscriptionAdhesionIntent,
  isUniqueViolation,
  moneyCentsEqual,
  paymentStatus,
  sameMember,
  subscriptionDebitCredits,
} from './mpSettlement.js';

async function loadCharge(admin, remoteId) {
  const { data, error } = await admin
    .from('mp_intents')
    .select('id, applied_at, member_id, amount, meta, status, provider_payment_id')
    .contains('meta', { authorized_payment_id: remoteId })
    .maybeSingle();
  if (error) throw new Error(error.message || 'No se pudo consultar el débito.');
  return data || null;
}

async function loadSubscription(admin, preapprovalId) {
  const { data, error } = await admin
    .from('mp_intents')
    .select('*')
    .eq('preapproval_id', preapprovalId)
    .eq('kind', 'subscription')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message || 'No se pudo consultar la adhesión.');
  return data || null;
}

// Una fecha desconocida nunca equivale a hoy. El mes pertenece a la factura
// recurrente; date_approved sólo indica cuándo ingresó el dinero.
function remoteInstant(value, allowDateOnly = false) {
  const raw = String(value || '').trim();
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  if (!(allowDateOnly && dateOnly)
      && !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(raw)) return null;
  const day = new Date(`${raw.slice(0, 10)}T12:00:00.000Z`);
  const [year, month, date] = raw.slice(0, 10).split('-').map(Number);
  if (Number.isNaN(day.getTime()) || day.getUTCFullYear() !== year
      || day.getUTCMonth() + 1 !== month || day.getUTCDate() !== date) return null;
  const parsed = new Date(dateOnly ? `${raw}T12:00:00-03:00` : raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function chargeDates(pay, payment, subscription) {
  const periodDate = remoteInstant(pay?.debit_date, true);
  const paidDate = remoteInstant(payment.date_approved);
  const due = periodDate ? duesDueOn(periodDate) : null;
  const billingDay = Number(subscription.meta?.billingDay) === 18 ? 18 : 10;
  return {
    periodDate,
    periodDueOn: due ? `${due.slice(0, 8)}${billingDay}` : null,
    providerDebitAt: String(pay?.debit_date || '') || null,
    providerPaidAt: paidDate?.toISOString() || null,
    subscriptionSettlementIssue: !periodDate ? 'missing_or_invalid_debit_date'
      : !paidDate && subscriptionDebitCredits(payment.status) ? 'missing_or_invalid_approval_date' : null,
  };
}

function mismatch(charge, subscription) {
  return Boolean(charge?.member_id) && !sameMember(charge.member_id, subscription?.member_id);
}

/**
 * Débito recurrente. La adhesión no entra acá.
 * Solo un pago approved acredita, y un webhook repetido no genera otro recibo.
 */
export async function settleSubscriptionCharge({
  admin,
  remoteId,
  pay,
  applyCheckoutPayment,
  notifyDebitFailed,
}) {
  const preapprovalId = String(pay?.preapproval_id || '');
  const payment = pay?.payment || {};
  const paymentStatusValue = paymentStatus(payment.status);
  const amount = Number(payment.transaction_amount ?? pay?.transaction_amount ?? 0);
  const currency = String(payment.currency_id || pay?.currency_id || '');
  if (!preapprovalId) return { http: 200, body: { ok: true, ignored: true } };

  let charge = await loadCharge(admin, remoteId);
  if (charge?.applied_at) {
    return { http: 200, body: { ok: true, kind: 'subscription_charge', already: true, applied: false } };
  }
  if (charge?.meta?.reconciliationState === 'pending' && !subscriptionDebitCredits(paymentStatusValue)) {
    return { http: 200, body: { ok: true, kind: 'subscription_charge', applied: false,
      reconciliationPending: true, reason: charge.meta.reconciliationReason } };
  }

  const subscription = await loadSubscription(admin, preapprovalId);
  if (!isSubscriptionAdhesionIntent(subscription)) {
    return { http: 200, body: { ok: true, ignored: true, reason: 'subscription-without-member' } };
  }
  if (mismatch(charge, subscription)) {
    return {
      http: 200,
      body: { ok: false, applied: false, permanent: true, error: 'El débito no corresponde al socio de la suscripción.' },
    };
  }

  const credits = subscriptionDebitCredits(paymentStatusValue);
  if (!credits && payment.id && String(subscription.provider_payment_id || '') === String(payment.id)) {
    return { http: 200, body: { ok: true, kind: 'subscription_charge_failed', applied: false,
      status: paymentStatusValue || 'pending', legacy: true, reason: 'legacy-payment-on-subscription',
      subscriptionId: subscription.id } };
  }
  if (!credits) {
    const { data: exempt, error } = await admin.rpc('member_id_is_dues_exempt', { mid: subscription.member_id });
    if (error) return { http: 500, body: { error: error.message } };
    if (exempt === true) return { http: 200, body: { ok: true, ignored: true, reason: 'exempt' } };
  }
  if (credits && !String(payment.id || '').trim()) {
    return { http: 200, body: { ok: false, applied: false, permanent: true, error: 'El débito aprobado no tiene identificador de pago verificable.' } };
  }
  if (credits && (!currencyIsArs(currency) || !moneyCentsEqual(amount, subscription.amount))) {
    return {
      http: 200,
      body: {
        ok: false,
        applied: false,
        permanent: true,
        error: 'El débito no coincide con el capital de la adhesión.',
      },
    };
  }
  if (credits && !(amount > 0)) {
    return {
      http: 200,
      body: { ok: false, applied: false, permanent: true, error: 'Importe de Mercado Pago inválido.' },
    };
  }
  if (!credits && !(amount > 0)) {
    return {
      http: 200,
      body: { ok: true, kind: 'subscription_charge_open', status: paymentStatusValue || 'pending', applied: false },
    };
  }

  const dates = chargeDates(pay, payment, subscription);
  if (!charge?.id) {
    const inserted = await admin
      .from('mp_intents')
      .insert({
        kind: 'dues',
        status: 'pending',
        member_id: subscription.member_id,
        member_number: subscription.member_number,
        amount,
        currency: currency || 'ARS',
        concept: dates.periodDate ? `Cuota social · ${duesMonthPhrase(dates.periodDate)}` : 'Cuota social · período por conciliar',
        payer_email: subscription.payer_email,
        external_reference: crypto.randomUUID(),
        preapproval_id: preapprovalId,
        meta: {
          from_subscription: subscription.id,
          authorized_payment_id: remoteId,
          channel: 'subscription',
          periodDueOn: dates.periodDueOn,
          providerDebitAt: dates.providerDebitAt,
          providerPaidAt: dates.providerPaidAt,
          subscriptionSettlementIssue: dates.subscriptionSettlementIssue,
          chargeScope: 'cuota_social',
        },
      })
      .select('id, member_id, meta')
      .single();
    if (inserted.error) {
      if (!isUniqueViolation(inserted.error)) {
        return { http: 500, body: { error: inserted.error.message || 'No se pudo anotar el débito.' } };
      }
      charge = await loadCharge(admin, remoteId);
      if (!charge?.id) return { http: 500, body: { error: 'No se pudo anotar el débito.' } };
      if (mismatch(charge, subscription)) {
        return {
          http: 200,
          body: { ok: false, applied: false, permanent: true, error: 'El débito no corresponde al socio de la suscripción.' },
        };
      }
      if (charge.applied_at) {
        return { http: 200, body: { ok: true, kind: 'subscription_charge', already: true, applied: false } };
      }
    } else {
      charge = inserted.data;
    }
  }

  // Un intento rechazado puede cobrar días después. Completar la fecha de
  // aprobación sin cambiar la identidad mensual ni reabrir un pago aplicado.
  if (credits) {
    const changedPeriod = charge.meta?.periodDueOn && dates.periodDueOn
      && charge.meta.periodDueOn.slice(0, 7) !== dates.periodDueOn.slice(0, 7);
    const { error } = await admin.from('mp_intents').update({
      meta: {
        ...(charge.meta || {}),
        providerDebitAt: dates.providerDebitAt,
        providerPaidAt: dates.providerPaidAt,
        periodDueOn: charge.meta?.periodDueOn || dates.periodDueOn,
        subscriptionSettlementIssue: changedPeriod ? 'invoice_period_changed' : dates.subscriptionSettlementIssue,
      },
    }).eq('id', charge.id).is('applied_at', null);
    if (error) return { http: 500, body: { error: error.message || 'No se pudo verificar la fecha del débito.' } };
  }

  if (!credits) {
    const { error } = await admin.rpc('apply_mp_approved_payment', {
      p_intent_id: charge.id,
      p_provider_payment_id: String(payment.id || remoteId),
      p_status: paymentStatusValue || 'pending',
      p_paid_amount: amount,
    });
    if (error) return { http: 500, body: { error: error.message } };
    if (paymentStatusValue === 'rejected' || paymentStatusValue === 'cancelled') {
      const notice = await notifyDebitFailed(subscription, {
        status: paymentStatusValue,
        amount,
      });
      return { http: 200, body: { ok: true, kind: 'subscription_charge_failed', status: paymentStatusValue, applied: false, notice } };
    }
    return {
      http: 200,
      body: { ok: true, kind: 'subscription_charge_open', status: paymentStatusValue || 'pending', applied: false },
    };
  }

  const applied = await applyCheckoutPayment(
    String(charge.id),
    String(payment.id),
    'approved',
    amount,
    currency,
  );
  if (applied?.error) return { http: applied.permanent ? 200 : 500, body: { error: applied.error, ...applied } };
  return { http: 200, body: { ok: true, kind: 'subscription_charge', ...applied } };
}
