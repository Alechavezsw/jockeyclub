/** Lectura de la adhesión y de sus débitos. Nunca autoriza ni cobra en Mercado Pago. */
import { hydrateSubscriptionPayment } from './mpSubscriptionPayment.js';

const PAGE = 50;
const MAX_PAGES = 40;
const REVIEWABLE = ['pending', 'in_process', 'authorized', 'approved', 'rejected'];

function lower(value) {
  return String(value || '').trim().toLowerCase();
}

function textId(value) {
  return String(value || '').trim();
}

function failure(error, fallback) {
  const message = error instanceof Error ? error.message : String(error?.message || fallback);
  return message.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[correo oculto]').slice(0, 300);
}

function money(value) {
  const amount = Number(value);
  return value != null && Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
}

function currentPeriod(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit',
  }).formatToParts(now);
  return `${parts.find((part) => part.type === 'year').value}-${parts.find((part) => part.type === 'month').value}`;
}

export async function loadSubscriptionIntents(admin, {
  preapprovalIds = [], intentIds = [], includeClosed = true,
} = {}) {
  const remoteIds = preapprovalIds.map(textId).filter(Boolean);
  const localIds = intentIds.map(textId).filter(Boolean);
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    let query = admin.from('mp_intents')
      .select('id, kind, status, member_id, member_number, preapproval_id, provider_payment_id, amount, external_reference, created_at, applied_at')
      .eq('kind', 'subscription');
    if (!includeClosed) query = query.in('status', REVIEWABLE);
    if (remoteIds.length) query = query.in('preapproval_id', remoteIds);
    if (localIds.length) query = query.in('id', localIds);
    const { data, error } = await query.order('created_at', { ascending: true })
      .order('id', { ascending: true }).range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(error.message || 'No se pudieron consultar las adhesiones.');
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return rows;
  }
  throw new Error('Hay más adhesiones que las que se pueden revisar juntas. Seleccioná un grupo.');
}

/** Respeta la paginación del proveedor y evita omitir débitos de adhesiones antiguas. */
export async function listRemoteSubscriptionCharges(mpGet, preapprovalId) {
  const base = `/authorized_payments/search?preapproval_id=${encodeURIComponent(preapprovalId)}`;
  const rows = [];
  const seen = new Set();
  let offset = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await mpGet(page === 0 ? base : `${base}&offset=${offset}&limit=${PAGE}`);
    const found = Array.isArray(response?.results) ? response.results : [];
    let added = 0;
    for (const item of found) {
      const id = textId(item?.id);
      if (id && !seen.has(id)) {
        rows.push(item);
        seen.add(id);
        added += 1;
      }
    }
    const total = Number(response?.paging?.total ?? response?.total);
    offset += found.length;
    if (!found.length || !Number.isFinite(total) || offset >= total) return rows;
    if (!added) throw new Error('Mercado Pago repitió una página de débitos.');
  }
  throw new Error('No se completó la lectura del historial de débitos.');
}

function paymentSummary(payment, charge = {}) {
  return {
    authorizedPaymentId: textId(charge.id) || null,
    paymentId: textId(payment?.id) || null,
    status: lower(payment?.status) || 'pending',
    statusDetail: textId(payment?.status_detail) || null,
    amount: money(payment?.transaction_amount ?? charge.transaction_amount),
    currency: textId(payment?.currency_id || charge.currency_id) || null,
    debitDate: textId(charge.debit_date) || null,
    approvedAt: textId(payment?.date_approved) || null,
  };
}

/**
 * El caller autentica y autoriza al operador. Este helper sólo usa SELECT,
 * member_social_month_fully_covered (lectura) y el callback mpGet.
 * No retorna correos, tarjetas, enlaces de autorización ni respuestas crudas de MP.
 */
export async function inspectSubscriptions({
  admin, mpGet, preapprovalIds = [], intentIds = [], periodYm, now = new Date(),
}) {
  const period = periodYm || currentPeriod(now);
  if (!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error('Período inválido.');
  const adhesions = await loadSubscriptionIntents(admin, { preapprovalIds, intentIds });
  const results = [];
  for (const adhesion of adhesions) {
    const row = {
      intentId: adhesion.id,
      memberId: adhesion.member_id || null,
      memberNumber: adhesion.member_number || '',
      preapprovalId: textId(adhesion.preapproval_id) || null,
      localStatus: lower(adhesion.status),
      localAmount: money(adhesion.amount),
      remoteStatus: null,
      remoteAmount: null,
      currency: null,
      billingDay: null,
      nextPaymentDate: null,
      monthCovered: null,
      outstandingBalance: null,
      charges: [],
      errors: [],
    };
    results.push(row);
    if (adhesion.member_id) {
      try {
        const [member, coverage] = await Promise.all([
          admin.from('members').select('outstanding_balance').eq('id', adhesion.member_id).maybeSingle(),
          admin.rpc('member_social_month_fully_covered', { p_member_id: adhesion.member_id, p_period_ym: period }),
        ]);
        if (member.error) row.errors.push('No se pudo leer el saldo de Connect.');
        else row.outstandingBalance = money(member.data?.outstanding_balance);
        if (coverage.error) row.errors.push('No se pudo comprobar la cobertura del mes en Connect.');
        else row.monthCovered = coverage.data === true;
      } catch {
        row.errors.push('No se pudo consultar la cuenta de Connect.');
      }
    }
    if (!row.preapprovalId) {
      row.errors.push('La adhesión no tiene una preaprobación de Mercado Pago.');
      row.error = row.errors.join(' ');
      continue;
    }
    try {
      const remote = await mpGet(`/preapproval/${encodeURIComponent(row.preapprovalId)}`);
      if (textId(remote?.id) !== row.preapprovalId || textId(remote?.external_reference) !== textId(adhesion.id)) {
        throw new Error('La preaprobación no corresponde a esta adhesión.');
      }
      row.remoteStatus = lower(remote.status);
      row.remoteAmount = money(remote.auto_recurring?.transaction_amount);
      row.currency = textId(remote.auto_recurring?.currency_id) || null;
      row.billingDay = Number(remote.auto_recurring?.billing_day) || null;
      row.nextPaymentDate = textId(remote.next_payment_date) || null;
      const charges = await listRemoteSubscriptionCharges(mpGet, row.preapprovalId);
      for (const item of charges) {
        const remoteId = textId(item.id);
        try {
          const invoice = await mpGet(`/authorized_payments/${encodeURIComponent(remoteId)}`);
          if (textId(invoice?.id) !== remoteId || textId(invoice?.preapproval_id) !== row.preapprovalId) {
            throw new Error('El débito no corresponde a esta adhesión.');
          }
          const charge = await hydrateSubscriptionPayment({
            mpGet, pay: invoice, remoteId, preapprovalId: row.preapprovalId, intentId: adhesion.id,
          });
          const { data: recorded, error } = await admin.from('mp_intents')
            .select('id, status, applied_at').contains('meta', { authorized_payment_id: remoteId }).maybeSingle();
          const summary = paymentSummary(charge.payment || {}, charge);
          summary.appliedAt = recorded?.applied_at || null;
          summary.applied = Boolean(recorded?.applied_at);
          if (error) summary.error = 'No se pudo comprobar si el débito ya se registró.';
          row.charges.push(summary);
        } catch (error) {
          row.charges.push({ authorizedPaymentId: remoteId, error: failure(error, 'No se pudo leer el débito.') });
        }
      }
      // Algunas adhesiones antiguas guardaron el estado de un pago en la fila padre.
      // Se muestra esa evidencia aparte: jamás se interpreta como autorización.
      if (adhesion.provider_payment_id) {
        try {
          const payment = await mpGet(`/v1/payments/${encodeURIComponent(adhesion.provider_payment_id)}`);
          const reference = textId(payment?.external_reference || payment?.metadata?.intent_id);
          if (textId(payment?.id) !== textId(adhesion.provider_payment_id)
            || ![textId(adhesion.id), textId(adhesion.external_reference)].filter(Boolean).includes(reference)) {
            throw new Error('El pago histórico no corresponde a esta adhesión.');
          }
          row.legacyPayment = paymentSummary(payment);
        } catch (error) {
          row.errors.push(failure(error, 'No se pudo leer el pago histórico.'));
        }
      }
    } catch (error) {
      row.errors.push(failure(error, 'No se pudo consultar Mercado Pago.'));
    }
    if (row.errors.length) row.error = row.errors.join(' ');
  }
  return { ok: true, mode: 'inspect', inspectedAt: now.toISOString(), period, count: results.length, results };
}
